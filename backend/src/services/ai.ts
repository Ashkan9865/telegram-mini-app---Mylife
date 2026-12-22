import { z } from "zod";
import type { Env } from "../types";
import { AppError, parseJsonSafe } from "../lib/errors";
import { addDaysToLocalDate, nowIso, toLocalDate } from "../lib/time";
import { round } from "../lib/tradeMath";
import { buildAiDailyDigest } from "../routes/analytics";

export const aiAnalyzeRequestSchema = z.object({
  days: z.number().int().min(3).max(180).default(30),
  focus: z.enum(["overview", "trading", "health", "finance"]).default("overview"),
});

export interface AiCorrelation {
  domains: string;
  finding: string;
  strength: "weak" | "moderate" | "strong";
  evidence: string;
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
    const finance = d.finance as Record<string, Record<string, number>> | undefined;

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
    days_with_data: days.length,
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
        },
        required: ["domains", "finding", "strength", "evidence"],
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

async function callGeminiInteractions(
  env: Env,
  prompt: string
): Promise<{ model: string; output: AiReportOutput }> {
  const model = env.GEMINI_MODEL || "gemini-3.8-flash";
  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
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
  });

  const rawText = await res.text();
  if (!res.ok) {
    console.error("Gemini API error:", res.status, rawText.slice(0, 500));
    throw new AppError(`خطا در ارتباط با Gemini API (${res.status})`, 502, "GEMINI_API_ERROR");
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

  let output: AiReportOutput;
  try {
    output = JSON.parse(text) as AiReportOutput;
  } catch {
    throw new AppError("خروجی JSON ساخت‌یافته Gemini نامعتبر بود", 502, "GEMINI_JSON_ERROR");
  }

  return { model, output };
}

function buildFallbackReport(stats: DeterministicStats): AiReportOutput {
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
    });
  }
  if (stats.top_mistakes.length > 0) {
    const top = stats.top_mistakes[0]!;
    correlations.push({
      domains: "اشتباهات ↔ PnL",
      finding: `پرتکرارترین اشتباه: ${top.mistake} (${top.count} بار) با اثر مالی ${top.total_pnl_usdt} USDT`,
      strength: top.count >= 3 ? "moderate" : "weak",
      evidence: `${top.count} ترید ثبت‌شده با این تگ`,
    });
  }
  return {
    headline: `تحلیل آماری محلی (${stats.days_with_data} روز داده)`,
    summary:
      "کلید GEMINI_API_KEY هنوز روی Worker تنظیم نشده است؛ این گزارش بر اساس محاسبات آماری دقیق و مستقیم از دیتابیس D1 تولید شده است. پس از تنظیم GEMINI_API_KEY، تحلیل عمیق الگوها و توصیه‌های شخصی‌سازی‌شده فعال می‌شود.",
    correlations,
    risk_alerts:
      stats.days_with_data < 7
        ? ["حجم داده هنوز برای نتیجه‌گیری قطعی کم است؛ حداقل ۷ تا ۱۴ روز ثبت مداوم توصیه می‌شود."]
        : [],
    next_actions: [
      {
        title: "تنظیم GEMINI_API_KEY روی Cloudflare Worker",
        reason: "برای فعال شدن کشف الگوهای پیشرفته با Gemini Interactions API",
        priority: "medium",
      },
    ],
    confidence_note: "حالت آماری محلی (بدون فراخوانی LLM).",
  };
}

export async function runAiAnalysis(
  env: Env,
  daysCount: number,
  focus: "overview" | "trading" | "health" | "finance",
  tz = "Asia/Tehran"
) {
  const toDate = toLocalDate(new Date(), tz);
  const fromDate = addDaysToLocalDate(toDate, -(daysCount - 1));

  const digest = await buildAiDailyDigest(env, fromDate, toDate);
  const stats = await computeDeterministicStats(env, fromDate, toDate, digest.days);

  let model = "local-stats-only";
  let output: AiReportOutput;

  if (env.GEMINI_API_KEY) {
    const prompt = [
      "تو یک تحلیلگر ارشد داده شخصی و مربی حرفه‌ای روانشناسی ترید هستی.",
      "تمام خروجی را به **فارسی روان، دقیق، صادقانه و عمل‌گرا** بنویس (فقط نام نمادها/اصطلاحات فنی انگلیسی بماند).",
      `تمرکز تحلیل: ${FOCUS_LABELS[focus]}`,
      `بازه زمانی: ${fromDate} تا ${toDate} (${daysCount} روز).`,
      "قوانین حیاتی:",
      "1) فقط بر اساس داده‌های زیر و آمار قطعی محاسبه‌شده تحلیل کن؛ هیچ عددی را حدس نزن یا جعل نکن.",
      "2) اگر تعداد روزها یا تریدها کم است، حتماً در confidence_note با صراحت بگو و قدرت همبستگی را weak نگه دار.",
      "3) از مقایسه‌های دقیق بین خواب، تغذیه/انرژی، باشگاه، استرس/احساسات ترید، اشتباهات و مخارج استفاده کن.",
      "4) ۲ تا ۴ اقدام مشخص و قابل اجرا در next_actions بده.",
      "",
      "آمار قطعی محاسبه‌شده:",
      JSON.stringify(stats),
      "",
      "خلاصه روزانه نرمال‌شده (حداکثر ۶۰ روز اخیر):",
      JSON.stringify(digest.days.slice(-60)),
    ].join("\n");

    const aiRes = await callGeminiInteractions(env, prompt);
    model = aiRes.model;
    output = aiRes.output;
  } else {
    output = buildFallbackReport(stats);
  }

  const createdAt = nowIso();
  const ins = await env.DB.prepare(
    `INSERT INTO ai_reports (
      range_from, range_to, focus, model, headline, summary_fa,
      correlations_json, risk_alerts_json, action_plan_json,
      deterministic_stats_json, confidence_note, data_points_count, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      fromDate,
      toDate,
      focus,
      model,
      output.headline,
      output.summary,
      JSON.stringify(output.correlations ?? []),
      JSON.stringify(output.risk_alerts ?? []),
      JSON.stringify(output.next_actions ?? []),
      JSON.stringify(stats),
      output.confidence_note ?? "",
      digest.days.length,
      createdAt
    )
    .run();

  return {
    ok: true,
    report: {
      id: Number(ins.meta.last_row_id),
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
      data_points_count: digest.days.length,
      created_at: createdAt,
    },
  };
}

export async function listAiReports(env: Env) {
  const res = await env.DB.prepare(
    "SELECT * FROM ai_reports ORDER BY created_at DESC LIMIT 15"
  ).all<Record<string, unknown>>();

  return {
    ok: true,
    ai_configured: Boolean(env.GEMINI_API_KEY),
    items: res.results.map((r) => ({
      id: r.id,
      range_from: r.range_from,
      range_to: r.range_to,
      focus: r.focus,
      model: r.model,
      headline: r.headline,
      summary_fa: r.summary_fa,
      correlations: parseJsonSafe<AiCorrelation[]>(r.correlations_json as string, []),
      risk_alerts: parseJsonSafe<string[]>(r.risk_alerts_json as string, []),
      action_plan: parseJsonSafe<AiActionItem[]>(r.action_plan_json as string, []),
      deterministic_stats: parseJsonSafe<DeterministicStats>(
        r.deterministic_stats_json as string,
        {} as DeterministicStats
      ),
      confidence_note: r.confidence_note,
      data_points_count: r.data_points_count,
      created_at: r.created_at,
    })),
  };
}

export async function deleteAiReport(env: Env, id: number) {
  const res = await env.DB.prepare("DELETE FROM ai_reports WHERE id = ?").bind(id).run();
  if (!res.meta.changes) throw new AppError("گزارش پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id };
}
