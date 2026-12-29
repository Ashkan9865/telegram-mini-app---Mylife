import { z } from "zod";
import type { Env } from "../types.ts";
import { timingSafeEqualStr } from "../lib/auth.ts";
import { jsonResponse } from "../lib/cors.ts";
import { AppError, safeErrorPayload } from "../lib/errors.ts";
import { idempotent } from "../lib/idempotency.ts";
import { errorFields, logEvent } from "../lib/log.ts";
import { resolveTimezone } from "../lib/settings.ts";
import { addDaysToLocalDate, nowIso, toLocalDate } from "../lib/time.ts";
import { isoDateTimeSchema, parseBody } from "../lib/validation.ts";
import { buildAiDailyDigest, getTodaySummary } from "./analytics.ts";
import { createJournal } from "./custom.ts";
import { createSleep } from "./sleep.ts";

/**
 * Muse API (phase 9): least-privilege, token-authenticated access for the
 * user's Muse agent (morning/evening check-ins, journal notes, read-only
 * summary/digest). Deliberately NOT the full API: no deletes, no edits, no
 * finance/trade writes, no settings. See MUSE-API.md in the repo root.
 *
 * Auth: `X-Muse-Token: <token>` or `Authorization: Bearer <token>`, compared
 * in constant time against the MUSE_API_TOKEN secret. Missing/short secret
 * disables the API (503 MUSE_NOT_CONFIGURED) instead of failing open.
 * Every request is audit-logged (method/endpoint/status only — never the
 * payload or token) to muse_api_log when that table exists.
 */

const MIN_TOKEN_LENGTH = 32;

function requireMuseAuth(request: Request, env: Env): void {
  const configured = env.MUSE_API_TOKEN ?? "";
  if (configured.length < MIN_TOKEN_LENGTH) {
    throw new AppError("Muse API پیکربندی نشده است", 503, "MUSE_NOT_CONFIGURED");
  }
  const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.get("Authorization") ?? "")?.[1];
  const presented = request.headers.get("X-Muse-Token") ?? bearer ?? "";
  if (!presented || !timingSafeEqualStr(presented, configured)) {
    throw new AppError("توکن Muse نامعتبر است", 401, "UNAUTHORIZED");
  }
}

/** Audit trail; tolerates a missing table before migration 0006 runs. */
async function auditMuseRequest(
  env: Env,
  method: string,
  endpoint: string,
  status: number
): Promise<void> {
  try {
    await env.DB.prepare(
      "INSERT INTO muse_api_log (method, endpoint, status, created_at) VALUES (?, ?, ?, ?)"
    )
      .bind(method, endpoint, status, nowIso())
      .run();
  } catch {
    // Pre-migration (or audit failure) must never break the request itself.
  }
}

// --- GET /api/muse/summary -------------------------------------------------

async function museSummary(env: Env, tz: string) {
  const [today, sleep, meals, wellness, activity, journal, emotionJournal] = await Promise.all([
    getTodaySummary(env, tz),
    env.DB.prepare(
      `SELECT id, type, timestamp, local_date, energy_level, stress_level,
              quality_score, duration_minutes, note
       FROM sleep_logs WHERE deleted_at IS NULL
       ORDER BY timestamp DESC, id DESC LIMIT 7`
    ).all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT id, type, timestamp, local_date, meal_slot, meal_name,
              energy_level, quality_score, protein_g, note
       FROM meal_logs WHERE deleted_at IS NULL
       ORDER BY timestamp DESC, id DESC LIMIT 10`
    ).all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT id, local_date, timestamp, kind, name, amount, unit, note
       FROM wellness_logs WHERE deleted_at IS NULL
       ORDER BY timestamp DESC, id DESC LIMIT 10`
    ).all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT id, local_date, timestamp, title, category, duration_minutes, note
       FROM activity_logs WHERE deleted_at IS NULL
       ORDER BY timestamp DESC, id DESC LIMIT 10`
    ).all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT id, local_date, timestamp, kind, title, body, symbol, timeframe
       FROM trading_journal_entries WHERE deleted_at IS NULL
       ORDER BY timestamp DESC, id DESC LIMIT 10`
    ).all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT id, local_date, timestamp, mood_score, emotion_tags_json, body
       FROM emotion_journal_entries WHERE deleted_at IS NULL
       ORDER BY timestamp DESC, id DESC LIMIT 10`
    ).all<Record<string, unknown>>(),
  ]);
  return {
    ...today,
    timezone: tz,
    recent: {
      sleep: sleep.results,
      meals: meals.results,
      wellness: wellness.results,
      activity: activity.results,
      journal: journal.results,
      emotion_journal: emotionJournal.results,
    },
  };
}

// --- GET /api/muse/checkins?days=1..30 -------------------------------------

async function museCheckins(request: Request, env: Env, tz: string) {
  const raw = new URL(request.url).searchParams.get("days");
  const days = raw === null ? 7 : Number(raw);
  if (!Number.isInteger(days) || days < 1 || days > 30) {
    throw new AppError("days باید عدد صحیح بین ۱ تا ۳۰ باشد", 400, "VALIDATION_ERROR");
  }
  const toDate = toLocalDate(new Date(), tz);
  const fromDate = addDaysToLocalDate(toDate, -(days - 1));
  // Level-2 digest: aggregates + tags, no raw free-text notes.
  const digest = await buildAiDailyDigest(env, fromDate, toDate, 2, tz);
  // digest.days is the per-day array; expose the requested count separately.
  return { ok: true, ...digest, days_count: days };
}

// --- GET /api/muse/weekly?days=1..30 ---------------------------------------
// Phase 10: Ashkan explicitly asked Muse's weekly review to use COMPLETE
// data (raw rows incl. notes), unlike Gemini which stays level-2 by his
// earlier rule. Same token auth + audit log as every /api/muse/* route.

async function museWeekly(request: Request, env: Env, tz: string) {
  const raw = new URL(request.url).searchParams.get("days");
  const days = raw === null ? 7 : Number(raw);
  if (!Number.isInteger(days) || days < 1 || days > 30) {
    throw new AppError("days باید عدد صحیح بین ۱ تا ۳۰ باشد", 400, "VALIDATION_ERROR");
  }
  const toDate = toLocalDate(new Date(), tz);
  const fromDate = addDaysToLocalDate(toDate, -(days - 1));
  // Row cap per table (fetch cap+1 to report truncation honestly) so a
  // 30-day full-data pull can never balloon unbounded.
  const ROW_CAP = 2000;
  const range = (table: string, dateCol = "local_date", deleted = true) =>
    env.DB.prepare(
      `SELECT * FROM ${table} WHERE ${dateCol} BETWEEN ? AND ?${
        deleted ? " AND deleted_at IS NULL" : ""
      } ORDER BY ${dateCol}, id LIMIT ?`
    )
      .bind(fromDate, toDate, ROW_CAP + 1)
      .all<Record<string, unknown>>();
  const [
    sleep, dreams, awakenings, meals, wellness, activity, tasks,
    workouts, exercises, finance, journal, emotionJournal, trades, exits, tradeCheckins, transfers,
  ] = await Promise.all([
    range("sleep_logs"),
    env.DB.prepare(
      `SELECT d.* FROM sleep_dreams d JOIN sleep_logs s ON s.id = d.sleep_log_id
       WHERE s.local_date BETWEEN ? AND ? AND s.deleted_at IS NULL ORDER BY d.id LIMIT ?`
    ).bind(fromDate, toDate, ROW_CAP + 1).all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT a.* FROM sleep_awakenings a JOIN sleep_logs s ON s.id = a.sleep_log_id
       WHERE s.local_date BETWEEN ? AND ? AND s.deleted_at IS NULL ORDER BY a.id LIMIT ?`
    ).bind(fromDate, toDate, ROW_CAP + 1).all<Record<string, unknown>>(),
    range("meal_logs"),
    range("wellness_logs"),
    range("activity_logs"),
    range("daily_tasks"),
    range("workout_sessions"),
    env.DB.prepare(
      `SELECT e.* FROM workout_exercises e JOIN workout_sessions s ON s.id = e.session_id
       WHERE s.local_date BETWEEN ? AND ? AND s.deleted_at IS NULL
       ORDER BY e.session_id, e.order_index, e.id LIMIT ?`
    ).bind(fromDate, toDate, ROW_CAP + 1).all<Record<string, unknown>>(),
    range("finance_logs"),
    range("trading_journal_entries"),
    range("emotion_journal_entries"),
    range("trades", "entry_local_date"),
    range("trade_exits", "exit_local_date", false),
    range("trade_checkins", "local_date", false),
    range("trading_transfers"),
  ]);
  // pills/supplements are wellness rows with kind pill/supplement; they are
  // NOT duplicated under separate keys (filter data.wellness by kind).
  const rawTables = {
    sleep: sleep.results,
    dreams: dreams.results,
    awakenings: awakenings.results,
    meals: meals.results,
    wellness: wellness.results,
    activity: activity.results,
    tasks: tasks.results,
    workouts: workouts.results,
    exercises: exercises.results,
    finance: finance.results,
    journal: journal.results,
    emotion_journal: emotionJournal.results,
    trades: trades.results,
    trade_exits: exits.results,
    trade_checkins: tradeCheckins.results,
    transfers: transfers.results,
  };
  const data: Record<string, Record<string, unknown>[]> = {};
  const truncated: Record<string, boolean> = {};
  for (const [k, rows] of Object.entries(rawTables)) {
    if (rows.length > ROW_CAP) {
      data[k] = rows.slice(0, ROW_CAP);
      truncated[k] = true;
    } else {
      data[k] = rows;
    }
  }
  const counts = Object.fromEntries(
    Object.entries(data).map(([k, v]) => [k, v.length])
  );
  return {
    ok: true,
    data_level: "full",
    timezone: tz,
    from_date: fromDate,
    to_date: toDate,
    days_count: days,
    row_cap: ROW_CAP,
    truncated,
    counts,
    data,
  };
}

// --- POST /api/muse/checkins/morning ----------------------------------------

const morningSchema = z
  .object({
    /** Morning energy as reported to Muse, 0-10 (decimals allowed). */
    energy: z.number().finite().min(0).max(10),
    sleep_at: isoDateTimeSchema.optional(),
    wake_at: isoDateTimeSchema.optional(),
    note: z.string().max(800).default(""),
  })
  .strict();

async function museMorningCheckin(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, morningSchema);
  const wakeAt = body.wake_at ?? nowIso();
  let durationMinutes: number | undefined;
  if (body.sleep_at) {
    const diff = Math.round((Date.parse(wakeAt) - Date.parse(body.sleep_at)) / 60000);
    if (diff < 0) {
      throw new AppError("wake_at نمی‌تواند قبل از sleep_at باشد", 400, "VALIDATION_ERROR");
    }
    if (diff <= 1440) durationMinutes = diff;
  }
  // sleep_logs.energy_level is a 1-5 score; keep the exact 0-10 value (and
  // the reported times) in the note so nothing is silently rounded away.
  // V1.1.8: an integer 1-10 energy also lands in morning_energy_score and
  // wake_at is stored structurally.
  const energyLevel = Math.min(5, Math.max(1, Math.round(body.energy / 2)));
  const noteLines = [
    `[Muse morning check-in] energy ${body.energy}/10`,
    ...(body.sleep_at ? [`sleep_at ${body.sleep_at}`] : []),
    ...(body.wake_at ? [`wake_at ${body.wake_at}`] : []),
    ...(body.note.trim() ? [body.note.trim()] : []),
  ];
  const sleepRequest = new Request("https://muse.internal/api/sleep", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "post_sleep",
      timestamp: wakeAt,
      energy_level: energyLevel,
      ...(durationMinutes !== undefined ? { duration_minutes: durationMinutes } : {}),
      ...(body.wake_at ? { wake_at: body.wake_at } : {}),
      ...(Number.isInteger(body.energy) && body.energy >= 1 && body.energy <= 10
        ? { morning_energy_score: body.energy }
        : {}),
      note: noteLines.join("\n").slice(0, 1000),
    }),
  });
  const sleep = await createSleep(sleepRequest, env, tz);
  return { ok: true, checkin: "morning", energy: body.energy, energy_level: energyLevel, sleep };
}

// --- POST /api/muse/checkins/evening ----------------------------------------

const stringOrList = (maxItem: number) =>
  z.union([
    z.string().trim().min(1).max(maxItem),
    z.array(z.string().trim().min(1).max(80)).min(1).max(20),
  ]);

const eveningSchema = z
  .object({
    /** One-sentence trading summary for the day (required). */
    trading_sentence: z.string().trim().min(1).max(500),
    blocks_done: z
      .union([z.number().int().min(0).max(20), stringOrList(500)])
      .optional(),
    tomorrow_order: stringOrList(500).optional(),
    wind_down: z.union([z.string().trim().min(1).max(500), z.boolean()]).optional(),
    note: z.string().max(1000).default(""),
  })
  .strict();

function formatCheckinValue(value: string | string[] | number | boolean): string {
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "boolean") return value ? "yes" : "no";
  return String(value);
}

async function museEveningCheckin(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, eveningSchema);
  const today = toLocalDate(new Date(), tz);
  const lines = [
    `[Muse evening check-in] ${today}`,
    `Trading: ${body.trading_sentence}`,
    ...(body.blocks_done !== undefined
      ? [`Blocks done: ${formatCheckinValue(body.blocks_done)}`]
      : []),
    ...(body.tomorrow_order !== undefined
      ? [`Tomorrow order: ${formatCheckinValue(body.tomorrow_order)}`]
      : []),
    ...(body.wind_down !== undefined
      ? [`Wind-down: ${formatCheckinValue(body.wind_down)}`]
      : []),
    ...(body.note.trim() ? [body.note.trim()] : []),
  ];
  const journalRequest = new Request("https://muse.internal/api/trading/journal", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind: "note",
      title: `چک‌این شبانه ${today}`,
      body: lines.join("\n").slice(0, 4000),
    }),
  });
  const journal = await createJournal(journalRequest, env, tz);
  return { ok: true, checkin: "evening", journal };
}

// --- POST /api/muse/journal --------------------------------------------------

const museJournalSchema = z
  .object({
    kind: z.enum(["analysis", "scenario", "no_position", "note", "mistake", "rule"]),
    title: z.string().trim().max(150).default(""),
    body: z.string().max(4000).default(""),
  })
  .strict()
  .refine((b) => b.title.length > 0 || b.body.trim().length > 0, {
    message: "title یا body لازم است",
  });

async function museJournal(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, museJournalSchema);
  const journalRequest = new Request("https://muse.internal/api/trading/journal", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: body.kind, title: body.title, body: body.body }),
  });
  const journal = await createJournal(journalRequest, env, tz);
  return { ok: true, journal };
}

// --- Router ------------------------------------------------------------------

interface MuseResult {
  status: number;
  body: unknown;
}

async function dispatchMuse(request: Request, env: Env): Promise<MuseResult> {
  requireMuseAuth(request, env);
  const tz = await resolveTimezone(env);
  const { pathname } = new URL(request.url);
  const method = request.method;

  if (pathname === "/api/muse/summary" && method === "GET") {
    return { status: 200, body: await museSummary(env, tz) };
  }
  if (pathname === "/api/muse/checkins" && method === "GET") {
    return { status: 200, body: await museCheckins(request, env, tz) };
  }
  if (pathname === "/api/muse/weekly" && method === "GET") {
    return { status: 200, body: await museWeekly(request, env, tz) };
  }
  if (pathname === "/api/muse/checkins/morning" && method === "POST") {
    const body = await idempotent(request, env, "POST /api/muse/checkins/morning", () =>
      museMorningCheckin(request, env, tz)
    );
    return { status: 201, body };
  }
  if (pathname === "/api/muse/checkins/evening" && method === "POST") {
    const body = await idempotent(request, env, "POST /api/muse/checkins/evening", () =>
      museEveningCheckin(request, env, tz)
    );
    return { status: 201, body };
  }
  if (pathname === "/api/muse/journal" && method === "POST") {
    const body = await idempotent(request, env, "POST /api/muse/journal", () =>
      museJournal(request, env, tz)
    );
    return { status: 201, body };
  }
  throw new AppError("مسیر یافت نشد", 404, "NOT_FOUND");
}

/**
 * Entry point wired in index.ts BEFORE Telegram initData auth: /api/muse/*
 * has its own token auth and must never fall through to requireApiAuth.
 */
export async function handleMuseRequest(
  request: Request,
  env: Env,
  cors: Record<string, string>,
  ctx?: ExecutionContext
): Promise<Response> {
  const { pathname } = new URL(request.url);
  let status = 500;
  let body: unknown;
  try {
    const result = await dispatchMuse(request, env);
    status = result.status;
    body = result.body;
  } catch (err) {
    const payload = safeErrorPayload(err);
    status = payload.status;
    body = payload.body;
    logEvent(status >= 500 ? "error" : "warn", "muse_api_request_failed", {
      method: request.method,
      route: pathname,
      status,
      code: payload.body.code,
      ...(status >= 500 ? errorFields(err) : {}),
    });
  }
  // Audit must not block the response; auditMuseRequest already swallows
  // its own errors, and .catch guards the waitUntil promise itself.
  const audit = auditMuseRequest(env, request.method, pathname, status).catch(() => undefined);
  if (ctx) ctx.waitUntil(audit);
  else await audit;
  return jsonResponse(body, cors, status);
}
