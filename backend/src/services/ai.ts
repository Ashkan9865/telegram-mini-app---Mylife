import { z } from "zod";
import type { Env } from "../types.ts";
import { AppError, parseJsonSafe } from "../lib/errors.ts";
import { addDaysToLocalDate, localDayStartUtcIso, nowIso, toLocalDate } from "../lib/time.ts";
import { round } from "../lib/tradeMath.ts";
import { logEvent } from "../lib/log.ts";
import { MAX_DIGEST_DAYS, buildAiDailyDigest } from "../routes/analytics.ts";
import { aiReportOutputSchema, parseAiDataLevel, type AiDataLevel } from "../lib/aiData.ts";

export const aiAnalyzeRequestSchema = z
  .object({
    days: z.number().int().min(3).max(MAX_DIGEST_DAYS).default(30),
    focus: z.enum(["overview", "trading", "health", "finance"]).default("overview"),
    // Optional per-request override; otherwise the saved setting (default 2).
    data_level: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
    force: z.boolean().default(false),
  })
  .strict();

export const aiDataLevelSchema = z
  .object({
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  })
  .strict();

/** Saved AI data level (app_settings); defaults to 2 = aggregates + tags. */
export async function getAiDataLevel(env: Env): Promise<AiDataLevel> {
  try {
    const row = await env.DB.prepare(
      "SELECT value FROM app_settings WHERE key = 'ai_data_level'"
    ).first<{ value: string }>();
    return parseAiDataLevel(row?.value);
  } catch {
    return 2;
  }
}

export async function setAiDataLevel(env: Env, level: AiDataLevel) {
  await env.DB.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ('ai_data_level', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  )
    .bind(String(level), nowIso())
    .run();
  return { ok: true, level };
}

export interface AiCorrelation {
  domains: string;
  finding: string;
  strength: "weak" | "moderate" | "strong";
  evidence: string;
  sample_size: number;
}

export interface AiActionItem {
  title: string;
  reason: string;
  priority: "high" | "medium" | "low";
}

export interface AiReportOutput {
  headline: string;
  summary: string;
  correlations: AiCorrelation[];
  risk_alerts: string[];
  next_actions: AiActionItem[];
  confidence_note: string;
}

export interface DeterministicStats {
  days_with_data: number;
  sleep_vs_trading: {
    good_sleep_days: number;
    good_sleep_avg_pnl: number | null;
    short_sleep_days: number;
    short_sleep_avg_pnl: number | null;
  };
  stress_vs_trading: {
    low_stress_days: number;
    low_stress_avg_pnl: number | null;
    high_stress_days: number;
    high_stress_avg_pnl: number | null;
  };
  top_mistakes: { mistake: string; count: number; total_pnl_usdt: number }[];
  top_pre_emotions: { emotion: string; trades: number; win_rate_pct: number; total_pnl_usdt: number }[];
  meal_energy_delta_avg: number | null;
  high_stress_avg_expense_irt: number | null;
  low_stress_avg_expense_irt: number | null;
}

function avg(values: number[]): number | null {
  if (!values.length) return null;
  return round(values.reduce((a, b) => a + b, 0) / values.length, 2);
}

/**
 * Computes exact, hallucination-free baseline statistics before handing off to Gemini.
 */
async function computeDeterministicStats(
  env: Env,
  fromDate: string,
  toDate: string,
  days: Record<string, unknown>[]
): Promise<DeterministicStats> {
  const goodSleepPnls: number[] = [];
  const shortSleepPnls: number[] = [];
  const lowStressPnls: number[] = [];
  const highStressPnls: number[] = [];
  const mealDeltas: number[] = [];
  const highStressExpIrt: number[] = [];
  const lowStressExpIrt: number[] = [];

  for (const d of days) {
    const sleep = d.sleep as { duration_minutes: number | null; pre_sleep_stress: number | null } | undefined;
    const trading = d.trading as { trades_count: number; net_pnl_usdt: number; avg_stress: number | null } | undefined;
    const meals = d.meals as { avg_energy_delta: number | null } | undefined;
    const finance = (d.finance as { totals?: Record<string, Record<string, number>> } | null)?.totals;

    if (meals?.avg_energy_delta !== null && meals?.avg_energy_delta !== undefined) {
      mealDeltas.push(meals.avg_energy_delta);
    }

    if (trading && trading.trades_count > 0) {
      if (sleep?.duration_minutes !== null && sleep?.duration_minutes !== undefined) {
        if (sleep.duration_minutes >= 420) goodSleepPnls.push(trading.net_pnl_usdt);
        else shortSleepPnls.push(trading.net_pnl_usdt);
      }
      if (trading.avg_stress !== null && trading.avg_stress !== undefined) {
        if (trading.avg_stress >= 4) highStressPnls.push(trading.net_pnl_usdt);
        else if (trading.avg_stress <= 2.5) lowStressPnls.push(trading.net_pnl_usdt);
      }
    }

    const irtExp = finance?.IRT?.expense;
    const dayStress = trading?.avg_stress ?? sleep?.pre_sleep_stress ?? null;
    if (irtExp !== undefined && dayStress !== null) {
      if (dayStress >= 3.5) highStressExpIrt.push(irtExp);
      else if (dayStress <= 2.5) lowStressExpIrt.push(irtExp);
    }
  }

  // Trade-level mistakes & pre-trade emotions
  const [tradesRes, preCheckinsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, outcome, total_net_pnl_usdt, mistake_tags_json
       FROM trades
       WHERE entry_local_date BETWEEN ? AND ? AND deleted_at IS NULL AND status != 'open'`
    )
      .bind(fromDate, toDate)
      .all<{ id: number; outcome: string; total_net_pnl_usdt: number; mistake_tags_json: string }>(),
    env.DB.prepare(
      `SELECT c.primary_emotion, t.outcome, t.total_net_pnl_usdt
       FROM trade_checkins c
       JOIN trades t ON t.id = c.trade_id
       WHERE c.phase = 'pre_trade'
         AND c.local_date BETWEEN ? AND ?
         AND t.deleted_at IS NULL
         AND t.status != 'open'`
    )
      .bind(fromDate, toDate)
      .all<{ primary_emotion: string; outcome: string; total_net_pnl_usdt: number }>(),
  ]);

  const mistakeMap = new Map<string, { count: number; pnl: number }>();
  for (const t of tradesRes.results) {
    const tags = parseJsonSafe<string[]>(t.mistake_tags_json, []);
    for (const tag of tags) {
      const curr = mistakeMap.get(tag) ?? { count: 0, pnl: 0 };
      curr.count += 1;
      curr.pnl += Number(t.total_net_pnl_usdt ?? 0);
      mistakeMap.set(tag, curr);
    }
  }

  const topMistakes = Array.from(mistakeMap.entries())
    .map(([mistake, v]) => ({ mistake, count: v.count, total_pnl_usdt: round(v.pnl, 2) }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  const emotionMap = new Map<string, { trades: number; wins: number; pnl: number }>();
  for (const r of preCheckinsRes.results) {
    if (!r.primary_emotion) continue;
    const curr = emotionMap.get(r.primary_emotion) ?? { trades: 0, wins: 0, pnl: 0 };
    curr.trades += 1;
    if (r.outcome === "win") curr.wins += 1;
    curr.pnl += Number(r.total_net_pnl_usdt ?? 0);
    emotionMap.set(r.primary_emotion, curr);
  }

  const topPreEmotions = Array.from(emotionMap.entries())
    .map(([emotion, v]) => ({
      emotion,
      trades: v.trades,
      win_rate_pct: v.trades > 0 ? round((v.wins / v.trades) * 100, 1) : 0,
      total_pnl_usdt: round(v.pnl, 2),
    }))
    .sort((a, b) => b.trades - a.trades)
    .slice(0, 8);

  return {
    days_with_data: days.filter((d) => d.has_data).length,
    sleep_vs_trading: {
      good_sleep_days: goodSleepPnls.length,
      good_sleep_avg_pnl: avg(goodSleepPnls),
      short_sleep_days: shortSleepPnls.length,
      short_sleep_avg_pnl: avg(shortSleepPnls),
    },
    stress_vs_trading: {
      low_stress_days: lowStressPnls.length,
      low_stress_avg_pnl: avg(lowStressPnls),
      high_stress_days: highStressPnls.length,
      high_stress_avg_pnl: avg(highStressPnls),
    },
    top_mistakes: topMistakes,
    top_pre_emotions: topPreEmotions,
    meal_energy_delta_avg: avg(mealDeltas),
    high_stress_avg_expense_irt: avg(highStressExpIrt),
    low_stress_avg_expense_irt: avg(lowStressExpIrt),
  };
}

const FOCUS_LABELS: Record<string, string> = {
  overview: "تحلیل جامع بین‌دامنه‌ای (خواب، تغذیه، باشگاه، ترید و روان، مالی)",
  trading: "تحلیل تخصصی عملکرد ترید، روانشناسی قبل/بعد پوزیشن، اشتباهات و انضباط",
  health: "تحلیل خواب، تغذیه، دلتای انرژی پس از غذا و عملکرد باشگاه",
  finance: "تحلیل مخارج، پس‌انداز و ارتباط احتمالی خرج کردن با استرس",
};

const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    headline: { type: "string" },
    summary: { type: "string" },
    correlations: {
      type: "array",
      items: {
        type: "object",
        properties: {
          domains: { type: "string" },
          finding: { type: "string" },
          strength: { type: "string", enum: ["weak", "moderate", "strong"] },
          evidence: { type: "string" },
          sample_size: { type: "integer" },
        },
        required: ["domains", "finding", "strength", "evidence", "sample_size"],
      },
    },
    risk_alerts: {
      type: "array",
      items: { type: "string" },
    },
    next_actions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          reason: { type: "string" },
          priority: { type: "string", enum: ["high", "medium", "low"] },
        },
        required: ["title", "reason", "priority"],
      },
    },
    confidence_note: { type: "string" },
  },
  required: ["headline", "summary", "correlations", "risk_alerts", "next_actions", "confidence_note"],
};

export const GEMINI_TIMEOUT_MS = 20_000;
export const GEMINI_MAX_ATTEMPTS = 2;

async function callGeminiOnce(
  env: Env,
  model: string,
  prompt: string
): Promise<AiReportOutput> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": env.GEMINI_API_KEY!,
        "Api-Revision": "2026-05-20",
      },
      body: JSON.stringify({
        model,
        input: prompt,
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: RESPONSE_SCHEMA,
        },
      }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new AppError("پاسخ Gemini طول کشید (timeout)", 504, "GEMINI_TIMEOUT");
    }
    throw new AppError("اتصال به Gemini برقرار نشد", 502, "GEMINI_NETWORK_ERROR");
  } finally {
    clearTimeout(timer);
  }

  const rawText = await res.text();
  if (!res.ok) {
    logEvent("error", "gemini_api_error", { status: res.status });
    throw new AppError(`خطا در ارتباط با Gemini API (${res.status})`, res.status, "GEMINI_API_ERROR");
  }

  let envelope: { output_text?: string; outputs?: { text?: string }[] };
  try {
    envelope = JSON.parse(rawText);
  } catch {
    throw new AppError("پاسخ Gemini قابل خواندن نیست", 502, "GEMINI_PARSE_ERROR");
  }

  const text =
    envelope.output_text ??
    (Array.isArray(envelope.outputs)
      ? envelope.outputs
          .map((o) => o?.text ?? "")
          .filter(Boolean)
          .pop()
      : undefined);

  if (!text) {
    throw new AppError("پاسخ متنی از Gemini دریافت نشد", 502, "GEMINI_EMPTY_RESPONSE");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AppError("خروجی JSON ساخت‌یافته Gemini نامعتبر بود", 502, "GEMINI_JSON_ERROR");
  }
  const validated = aiReportOutputSchema.safeParse(parsed);
  if (!validated.success) {
    throw new AppError("خروجی Gemini با schema مورد انتظار مطابقت نداشت", 502, "GEMINI_SCHEMA_ERROR");
  }
  return validated.data;
}

/** Timeout + one retry only on 429/5xx/timeout (worst case ~41s, not 3x12s+backoff). */
async function callGeminiInteractions(
  env: Env,
  prompt: string
): Promise<{ model: string; output: AiReportOutput }> {
  const model = env.GEMINI_MODEL || "gemini-3.8-flash";
  let lastErr: unknown;
  for (let attempt = 0; attempt < GEMINI_MAX_ATTEMPTS; attempt++) {
    try {
      const output = await callGeminiOnce(env, model, prompt);
      return { model, output };
    } catch (err) {
      lastErr = err;
      const status = err instanceof AppError ? err.status : 0;
      const retryable = status === 429 || status >= 500;
      if (!retryable || attempt === GEMINI_MAX_ATTEMPTS - 1) throw err;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  throw lastErr;
}

function buildFallbackReport(stats: DeterministicStats, reason?: string): AiReportOutput {
  const correlations: AiCorrelation[] = [];
  if (stats.sleep_vs_trading.good_sleep_days > 0 || stats.sleep_vs_trading.short_sleep_days > 0) {
    correlations.push({
      domains: "خواب ↔ ترید",
      finding: `میانگین PnL در روزهای خواب ۷+ ساعت: ${stats.sleep_vs_trading.good_sleep_avg_pnl ?? "—"} USDT | زیر ۷ ساعت: ${stats.sleep_vs_trading.short_sleep_avg_pnl ?? "—"} USDT`,
      strength:
        stats.sleep_vs_trading.good_sleep_days >= 5 && stats.sleep_vs_trading.short_sleep_days >= 5
          ? "moderate"
          : "weak",
      evidence: `${stats.sleep_vs_trading.good_sleep_days} روز خواب کافی، ${stats.sleep_vs_trading.short_sleep_days} روز خواب کوتاه`,
      sample_size: stats.sleep_vs_trading.good_sleep_days + stats.sleep_vs_trading.short_sleep_days,
    });
  }
  if (stats.top_mistakes.length > 0) {
    const top = stats.top_mistakes[0]!;
    correlations.push({
      domains: "اشتباهات ↔ PnL",
      finding: `پرتکرارترین اشتباه: ${top.mistake} (${top.count} بار) با اثر مالی ${top.total_pnl_usdt} USDT`,
      strength: top.count >= 3 ? "moderate" : "weak",
      evidence: `${top.count} ترید ثبت‌شده با این تگ`,
      sample_size: top.count,
    });
  }
  return {
    headline: `تحلیل آماری محلی (${stats.days_with_data} روز داده)`,
    summary: reason
      ? `تحلیل Gemini این بار کامل نشد (${reason})؛ این گزارش جایگزین بر اساس محاسبات آماری دقیق و مستقیم از دیتابیس D1 تولید شده است تا بدون گزارش نمانی.`
      : "کلید GEMINI_API_KEY هنوز روی Worker تنظیم نشده است؛ این گزارش بر اساس محاسبات آماری دقیق و مستقیم از دیتابیس D1 تولید شده است. پس از تنظیم GEMINI_API_KEY، تحلیل عمیق الگوها و توصیه‌های شخصی‌سازی‌شده فعال می‌شود.",
    correlations,
    risk_alerts:
      stats.days_with_data < 7
        ? ["حجم داده هنوز برای نتیجه‌گیری قطعی کم است؛ حداقل ۷ تا ۱۴ روز ثبت مداوم توصیه می‌شود."]
        : [],
    next_actions: reason
      ? [
          {
            title: "تلاش دوباره تحلیل Gemini کمی بعد",
            reason: "خطای موقت شبکه/سرویس یا خروجی نامعتبر مدل؛ داده‌ها سالم‌اند",
            priority: "low" as const,
          },
        ]
      : [
          {
            title: "تنظیم GEMINI_API_KEY روی Cloudflare Worker",
            reason: "برای فعال شدن کشف الگوهای پیشرفته با Gemini Interactions API",
            priority: "medium" as const,
          },
        ],
    confidence_note: reason
      ? "گزارش جایگزین آماری محلی؛ خروجی Gemini معتبر نبود و به‌عنوان گزارش معتبر ذخیره نشد."
      : "حالت آماری محلی (بدون فراخوانی LLM).",
  };
}

const AI_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const AI_COOLDOWN_MS = 60 * 1000;
const AI_DAILY_LIMIT = 20;

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export type AiFocus = "overview" | "trading" | "health" | "finance";

/**
 * Builds exactly what would be sent to Gemini (digest + deterministic
 * stats + prompt) for the given range/focus/level. Shared by runAiAnalysis
 * and the preview endpoint so the preview can never drift from reality.
 */
export async function buildAiPayload(
  env: Env,
  daysCount: number,
  focus: AiFocus,
  tz = "Asia/Tehran",
  dataLevel?: AiDataLevel
) {
  if (!Number.isInteger(daysCount) || daysCount < 3 || daysCount > MAX_DIGEST_DAYS) {
    throw new AppError(
      `بازه تحلیل باید بین ۳ تا ${MAX_DIGEST_DAYS} روز باشد`,
      400,
      "VALIDATION_ERROR"
    );
  }
  const toDate = toLocalDate(new Date(), tz);
  const fromDate = addDaysToLocalDate(toDate, -(daysCount - 1));
  const level = dataLevel ?? (await getAiDataLevel(env));
  const digest = await buildAiDailyDigest(env, fromDate, toDate, level, tz);
  const stats = await computeDeterministicStats(env, fromDate, toDate, digest.days);
  const levelNote =
    level === 1
      ? "سطح داده ۱ (فقط اعداد): هیچ برچسب یا متن آزادی در داده نیست."
      : level === 2
        ? "سطح داده ۲ (تجمیع + برچسب): نام غذا و یادداشت خام حذف شده و به‌جای آن برچسب‌های دسته‌ای (مثل heavy/light/high_protein/caffeine و note_tags) آمده است؛ از روی برچسب‌ها الگو بگیر."
        : "سطح داده ۳ (متن کامل): کاربر ارسال متن خام را فعال کرده است.";
  const prompt = [
    "تو یک تحلیلگر ارشد داده شخصی و مربی حرفه‌ای روانشناسی ترید هستی.",
    "تمام خروجی را به **فارسی روان، دقیق، صادقانه و عمل‌گرا** بنویس (فقط نام نمادها/اصطلاحات فنی انگلیسی بماند).",
    `تمرکز تحلیل: ${FOCUS_LABELS[focus]}`,
    `بازه زمانی: ${fromDate} تا ${toDate} (${daysCount} روز، شامل روزهای بدون داده که has_data=false و بخش‌هایشان null است).`,
    levelNote,
    "قوانین حیاتی:",
    "1) فقط بر اساس داده‌های زیر و آمار قطعی محاسبه‌شده تحلیل کن؛ هیچ عددی را حدس نزن یا جعل نکن.",
    "2) همبستگی مساوی علیت نیست؛ هرگز ادعای علت قطعی نکن و در متن هر یافته این را روشن نگه دار.",
    "3) برای هر همبستگی sample_size واقعی (تعداد روز/ترید پشتیبان) را بنویس؛ اگر کم است strength را weak نگه دار و در confidence_note صریح بگو.",
    "4) اولویت با این پرسش‌ها: خواب شب قبل ↔ انضباط و winrate ترید فردا (avg_rule_adherence و checklist)؛ برچسب و زمان وعده غذا ↔ کیفیت تمرین همان روز؛ استرس پیش از خواب ↔ خرج و ترید فردا.",
    "5) روزهای بدون داده خودشان سیگنال‌اند؛ اگر الگوی غیبت ثبت دیدی در risk_alerts بگو.",
    "6) ۲ تا ۴ اقدام مشخص و قابل اجرا در next_actions بده.",
    "",
    "آمار قطعی محاسبه‌شده:",
    JSON.stringify(stats),
    "",
    `خلاصه روزانه نرمال‌شده (${digest.days.length} روز):`,
    JSON.stringify(digest.days),
  ].join("\n");
  return { fromDate, toDate, level, digest, stats, prompt };
}

/**
 * GET /api/ai/preview?days=&focus=&data_level= — exactly what WOULD go to
 * Gemini at the chosen level. No Gemini call, no cache/cooldown/quota use,
 * nothing stored.
 */
export async function previewAiPayload(
  request: Request,
  env: Env,
  tz = "Asia/Tehran"
) {
  const url = new URL(request.url);
  const daysRaw = url.searchParams.get("days");
  const days = daysRaw === null ? 30 : Number(daysRaw);
  const focusRaw = url.searchParams.get("focus") ?? "overview";
  const focus = (["overview", "trading", "health", "finance"] as const).find(
    (f) => f === focusRaw
  );
  if (!focus) throw new AppError("focus نامعتبر است", 400, "VALIDATION_ERROR");
  const levelRaw = url.searchParams.get("data_level");
  let dataLevel: AiDataLevel | undefined;
  if (levelRaw !== null) {
    const n = Number(levelRaw);
    if (n !== 1 && n !== 2 && n !== 3) {
      throw new AppError("data_level باید ۱، ۲ یا ۳ باشد", 400, "VALIDATION_ERROR");
    }
    dataLevel = n as AiDataLevel;
  }
  const payload = await buildAiPayload(env, days, focus, tz, dataLevel);
  return {
    ok: true,
    data_level: payload.level,
    days,
    focus,
    range: { from: payload.fromDate, to: payload.toDate },
    ai_configured: Boolean(env.GEMINI_API_KEY),
    preview: {
      data_level: payload.level,
      focus,
      days,
      range: { from: payload.fromDate, to: payload.toDate },
      note: "این دقیقاً همان داده‌ای است که به Gemini ارسال می‌شود؛ در پیش‌نمایش هیچ درخواستی به Gemini فرستاده نشد.",
      prompt_chars: payload.prompt.length,
      prompt: payload.prompt,
      deterministic_stats: payload.stats,
      digest: payload.digest,
    },
  };
}

export async function runAiAnalysis(
  env: Env,
  daysCount: number,
  focus: AiFocus,
  tz = "Asia/Tehran",
  opts: { dataLevel?: AiDataLevel; force?: boolean } = {}
) {
  const { fromDate, toDate, level, digest, stats, prompt } = await buildAiPayload(
    env,
    daysCount,
    focus,
    tz,
    opts.dataLevel
  );

  // Cache: identical range+focus+level+data within 24h reuses the stored
  // report instead of paying for another Gemini call.
  const cacheKey = await sha256Hex(
    JSON.stringify({ fromDate, toDate, focus, level, days: digest.days, stats })
  );
  if (!opts.force) {
    try {
      const cached = await env.DB.prepare(
        "SELECT * FROM ai_reports WHERE cache_key = ? AND model NOT LIKE 'local-stats%' ORDER BY created_at DESC LIMIT 1"
      )
        .bind(cacheKey)
        .first<Record<string, unknown>>();
      if (cached && Date.now() - new Date(String(cached.created_at)).getTime() < AI_CACHE_TTL_MS) {
        return { ok: true, cached: true, data_level: level, report: mapAiReport(cached) };
      }
    } catch {
      // cache_key column missing before migration 0003: proceed uncached.
    }
  }

  // Cooldown + daily cap count only real Gemini analyses: a local fallback
  // (no key / Gemini error) must not burn quota or block the next attempt.
  // The daily window is the user's local day (tz), not UTC midnight.
  const recent = await env.DB.prepare(
    "SELECT created_at FROM ai_reports WHERE model NOT LIKE 'local-stats%' ORDER BY created_at DESC LIMIT 1"
  ).first<{ created_at: string }>();
  if (!opts.force && recent && Date.now() - new Date(recent.created_at).getTime() < AI_COOLDOWN_MS) {
    throw new AppError("تحلیل قبلی تازه انجام شده؛ یک دقیقه صبر کن یا از گزارش قبلی استفاده کن", 429, "AI_COOLDOWN");
  }
  const dayStartUtc = localDayStartUtcIso(toDate, tz);
  const dayEndUtc = localDayStartUtcIso(addDaysToLocalDate(toDate, 1), tz);
  const todayCount = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM ai_reports WHERE model NOT LIKE 'local-stats%' AND created_at >= ? AND created_at < ?"
  )
    .bind(dayStartUtc, dayEndUtc)
    .first<{ c: number }>();
  if ((todayCount?.c ?? 0) >= AI_DAILY_LIMIT) {
    throw new AppError("سقف تحلیل روزانه AI پر شده است؛ فردا دوباره تلاش کن", 429, "AI_DAILY_LIMIT");
  }

  let model = "local-stats-only";
  let output: AiReportOutput;

  if (env.GEMINI_API_KEY) {
    try {
      const aiRes = await callGeminiInteractions(env, prompt);
      model = aiRes.model;
      output = aiRes.output;
    } catch (err) {
      // Graceful fallback: deterministic stats, clearly labeled. The invalid
      // or failed Gemini output is never stored as a valid AI report.
      model = "local-stats-fallback";
      output = buildFallbackReport(stats, err instanceof Error ? err.message : "خطای نامشخص");
    }
  } else {
    output = buildFallbackReport(stats);
  }

  const createdAt = nowIso();
  // Local fallback reports are stored for history but NEVER cached: the
  // next request must retry Gemini instead of replaying the error report.
  const storedCacheKey = model.startsWith("local-stats") ? null : cacheKey;
  let reportId: number;
  try {
    const ins = await env.DB.prepare(
      `INSERT INTO ai_reports (
        range_from, range_to, focus, model, headline, summary_fa,
        correlations_json, risk_alerts_json, action_plan_json,
        deterministic_stats_json, confidence_note, data_points_count, created_at,
        data_level, cache_key
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        fromDate, toDate, focus, model, output.headline, output.summary,
        JSON.stringify(output.correlations ?? []),
        JSON.stringify(output.risk_alerts ?? []),
        JSON.stringify(output.next_actions ?? []),
        JSON.stringify(stats), output.confidence_note ?? "",
        stats.days_with_data, createdAt, level, storedCacheKey
      )
      .run();
    reportId = Number(ins.meta.last_row_id);
  } catch {
    // Pre-migration database (no data_level/cache_key columns yet).
    const ins = await env.DB.prepare(
      `INSERT INTO ai_reports (
        range_from, range_to, focus, model, headline, summary_fa,
        correlations_json, risk_alerts_json, action_plan_json,
        deterministic_stats_json, confidence_note, data_points_count, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        fromDate, toDate, focus, model, output.headline, output.summary,
        JSON.stringify(output.correlations ?? []),
        JSON.stringify(output.risk_alerts ?? []),
        JSON.stringify(output.next_actions ?? []),
        JSON.stringify(stats), output.confidence_note ?? "",
        stats.days_with_data, createdAt
      )
      .run();
    reportId = Number(ins.meta.last_row_id);
  }

  return {
    ok: true,
    cached: false,
    data_level: level,
    report: {
      id: reportId,
      range_from: fromDate,
      range_to: toDate,
      focus,
      model,
      headline: output.headline,
      summary_fa: output.summary,
      correlations: output.correlations ?? [],
      risk_alerts: output.risk_alerts ?? [],
      action_plan: output.next_actions ?? [],
      deterministic_stats: stats,
      confidence_note: output.confidence_note ?? "",
      data_points_count: stats.days_with_data,
      data_level: level,
      created_at: createdAt,
    },
  };
}

interface MappedAiReport {
  id: number;
  range_from: string;
  range_to: string;
  focus: string;
  model: string;
  headline: string;
  summary_fa: string;
  correlations: AiCorrelation[];
  risk_alerts: string[];
  action_plan: AiActionItem[];
  deterministic_stats: DeterministicStats;
  confidence_note: string;
  data_points_count: number;
  data_level: number | null;
  created_at: string;
}

function mapAiReport(r: Record<string, unknown>): MappedAiReport {
  return {
    id: r.id as MappedAiReport["id"],
    range_from: r.range_from as MappedAiReport["range_from"],
    range_to: r.range_to as MappedAiReport["range_to"],
    focus: r.focus as MappedAiReport["focus"],
    model: r.model as MappedAiReport["model"],
    headline: r.headline as MappedAiReport["headline"],
    summary_fa: r.summary_fa as MappedAiReport["summary_fa"],
    correlations: parseJsonSafe<AiCorrelation[]>(r.correlations_json as string, []),
    risk_alerts: parseJsonSafe<string[]>(r.risk_alerts_json as string, []),
    action_plan: parseJsonSafe<AiActionItem[]>(r.action_plan_json as string, []),
    deterministic_stats: parseJsonSafe<DeterministicStats>(
      r.deterministic_stats_json as string,
      {} as DeterministicStats
    ),
    confidence_note: r.confidence_note as MappedAiReport["confidence_note"],
    data_points_count: r.data_points_count as MappedAiReport["data_points_count"],
    data_level: (r.data_level as number | undefined) ?? null,
    created_at: r.created_at as MappedAiReport["created_at"],
  };
}

export async function listAiReports(env: Env) {
  const res = await env.DB.prepare(
    "SELECT * FROM ai_reports ORDER BY created_at DESC LIMIT 15"
  ).all<Record<string, unknown>>();

  return {
    ok: true,
    ai_configured: Boolean(env.GEMINI_API_KEY),
    data_level: await getAiDataLevel(env),
    items: res.results.map(mapAiReport),
  };
}

export async function deleteAiReport(env: Env, id: number) {
  const res = await env.DB.prepare("DELETE FROM ai_reports WHERE id = ?").bind(id).run();
  if (!res.meta.changes) throw new AppError("گزارش پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id };
}
