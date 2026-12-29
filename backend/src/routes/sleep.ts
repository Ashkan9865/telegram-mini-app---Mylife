import type { Env } from "../types.ts";
import { AppError, parseJsonSafe } from "../lib/errors.ts";
import { cursorClause, pageSlice, parsePageParams } from "../lib/pagination.ts";
import { deriveSession } from "../lib/sleepJournal.ts";
import { diffMinutes, isValidIsoDateString, nowIso, toLocalDate } from "../lib/time.ts";
import {
  createSleepSchema,
  normalizeSleepFields,
  parseBody,
  parsePositiveIntId,
  updateSleepSchema,
  type AwakeningInput,
  type DreamInput,
} from "../lib/validation.ts";

/**
 * Sleep logs: paired pre_sleep/post_sleep rows (pair_id) + V1.1.8 journal
 * columns on the same rows. Legacy 1-5 scores and booleans keep working;
 * journal fields are optional and missing is never stored as zero.
 */

/** Journal API field -> sleep_logs column (medications is JSON). */
const JOURNAL_COLUMNS: Record<string, string> = {
  bedtime_at: "bedtime_at",
  sleep_onset_at: "sleep_onset_at",
  wake_at: "wake_at",
  out_of_bed_at: "out_of_bed_at",
  sleep_timezone: "sleep_timezone",
  quality_overall_score: "quality_overall_score",
  quality_satisfaction_score: "quality_satisfaction_score",
  restfulness_score: "restfulness_score",
  morning_energy_score: "morning_energy_score",
  morning_sleepiness_score: "morning_sleepiness_score",
  physical_fatigue_score: "physical_fatigue_score",
  mental_fatigue_score: "mental_fatigue_score",
  concentration_score: "concentration_score",
  morning_mood_score: "morning_mood_score",
  motivation_score: "motivation_score",
  caffeine_mg: "caffeine_mg",
  caffeine_last_at: "caffeine_last_at",
  alcohol_units: "alcohol_units",
  alcohol_last_at: "alcohol_last_at",
  exercise_minutes: "exercise_minutes",
  exercise_last_at: "exercise_last_at",
  exercise_intensity_score: "exercise_intensity_score",
  nap_minutes_daytime: "nap_minutes_daytime",
  stress_score: "stress_score",
  evening_mood_score: "evening_mood_score",
  screen_minutes_before_bed: "screen_minutes_before_bed",
  last_meal_at: "last_meal_at",
  last_meal_note: "last_meal_note",
  medication_status: "medication_status",
  medications: "medications_json",
  medication_note: "medication_note",
  environment_noise: "environment_noise",
  environment_light: "environment_light",
  environment_temperature: "environment_temperature",
  environment_note: "environment_note",
  factors_note: "factors_note",
};
const JOURNAL_KEYS = Object.keys(JOURNAL_COLUMNS);
const POST_ONLY_KEYS = new Set([
  "sleep_onset_at", "wake_at", "out_of_bed_at",
  "quality_overall_score", "quality_satisfaction_score", "restfulness_score",
  "morning_energy_score", "morning_sleepiness_score", "physical_fatigue_score",
  "mental_fatigue_score", "concentration_score", "morning_mood_score",
  "motivation_score",
]);
const STRING_JOURNAL_KEYS = new Set([
  "last_meal_note", "medication_status", "medication_note",
  "environment_noise", "environment_light", "environment_temperature",
  "environment_note", "factors_note",
]);

function journalBind(key: string, value: unknown): unknown {
  if (key === "medications") return JSON.stringify(Array.isArray(value) ? value : []);
  if (value === undefined) return STRING_JOURNAL_KEYS.has(key) ? "" : null;
  return value;
}

function mapSleepRow(row: Record<string, unknown>) {
  // Row-level efficiency only from a known TIB: recorded TIB, or recorded
  // bedtime→out-of-bed / bedtime→wake. The old duration+latency guess
  // (missing latency treated as 0) is gone; session analytics derive the
  // full picture. Missing stays null.
  let tib: number | null =
    row.time_in_bed_minutes != null ? Number(row.time_in_bed_minutes) : null;
  if (tib === null && row.bedtime_at && row.out_of_bed_at) {
    tib = diffMinutes(String(row.bedtime_at), String(row.out_of_bed_at));
  }
  if (tib === null && row.bedtime_at && row.wake_at) {
    tib = diffMinutes(String(row.bedtime_at), String(row.wake_at));
  }
  const tst = row.duration_minutes != null ? Number(row.duration_minutes) : null;
  return {
    ...row,
    id: row.id,
    type: row.type as string,
    wake_count: (row.wake_count ?? null) as number | null,
    caffeine_before: Boolean(row.caffeine_before),
    screen_before: Boolean(row.screen_before),
    mood_tags: parseJsonSafe<string[]>(row.mood_tags_json as string, []),
    medications: parseJsonSafe<string[]>(row.medications_json as string, []),
    sleep_kind: row.sleep_kind ?? "night",
    tib_minutes: tib,
    efficiency_pct:
      row.type === "post_sleep" && tst !== null && tib !== null && tib > 0 && tst <= tib
        ? Math.round((tst / tib) * 1000) / 10
        : null,
    dreams: [] as Record<string, unknown>[],
    awakenings: [] as Record<string, unknown>[],
    awakenings_count: null as number | null,
    awakenings_total_minutes: null as number | null,
  };
}

/** Attach sleep_dreams / sleep_awakenings child rows to list items. */
async function attachSleepChildren(
  env: Env,
  items: ReturnType<typeof mapSleepRow>[]
): Promise<void> {
  if (items.length === 0) return;
  const byId = new Map(items.map((i) => [Number(i.id), i]));
  const ids = [...byId.keys()];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const ph = chunk.map(() => "?").join(",");
    const [dreams, awakenings] = await Promise.all([
      env.DB.prepare(
        `SELECT id, sleep_log_id, text, mood, sort_order FROM sleep_dreams
         WHERE sleep_log_id IN (${ph}) ORDER BY sort_order ASC, id ASC`
      )
        .bind(...chunk)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        `SELECT id, sleep_log_id, time, duration_minutes, note, sort_order FROM sleep_awakenings
         WHERE sleep_log_id IN (${ph}) ORDER BY sort_order ASC, id ASC`
      )
        .bind(...chunk)
        .all<Record<string, unknown>>(),
    ]);
    for (const d of dreams.results) byId.get(Number(d.sleep_log_id))?.dreams.push(d);
    for (const a of awakenings.results) byId.get(Number(a.sleep_log_id))?.awakenings.push(a);
  }
  for (const item of items) {
    if (item.type !== "post_sleep") continue;
    item.awakenings_count =
      item.awakenings.length > 0
        ? item.awakenings.length
        : item.wake_count != null
          ? Number(item.wake_count)
          : null;
    item.awakenings_total_minutes =
      item.awakenings.length > 0
        ? item.awakenings.every((a) => a.duration_minutes != null)
          ? item.awakenings.reduce((s, a) => s + Number(a.duration_minutes), 0)
          : null
        : item.wake_count === 0
          ? 0
          : null;
  }
}

export async function listSleep(request: Request, env: Env) {
  const { limit, beforeId } = parsePageParams(request, 30);
  const cursor = cursorClause("sleep_logs", "timestamp", beforeId);
  // Optional local_date window (calendar/history views): from/to inclusive.
  const params = new URL(request.url).searchParams;
  const from = params.get("from");
  const to = params.get("to");
  let windowSql = "";
  const windowBinds: string[] = [];
  if (from !== null || to !== null) {
    if ((from !== null && !isValidIsoDateString(from)) || (to !== null && !isValidIsoDateString(to))) {
      throw new AppError("بازه تاریخ خواب معتبر نیست", 400, "VALIDATION_ERROR");
    }
    if (from && to && from > to) {
      throw new AppError("تاریخ شروع نمی‌تواند بعد از پایان باشد", 400, "VALIDATION_ERROR");
    }
    if (from) { windowSql += " AND local_date >= ?"; windowBinds.push(from); }
    if (to) { windowSql += " AND local_date <= ?"; windowBinds.push(to); }
  }
  const res = await env.DB.prepare(
    `SELECT * FROM sleep_logs
     WHERE deleted_at IS NULL${windowSql}${cursor.sql}
     ORDER BY timestamp DESC, id DESC
     LIMIT ?`
  )
    .bind(...windowBinds, ...cursor.binds, limit + 1)
    .all<Record<string, unknown>>();

  const { items: pageRows, ...meta } = pageSlice(res.results, limit);
  const items = pageRows.map(mapSleepRow);
  await attachSleepChildren(env, items);
  return { ok: true, items, ...meta };
}

/**
 * Child-row inserts for a post_sleep log. `idExpr`/`idBind` let the create
 * path reference the just-inserted log inside the same DB.batch (unique
 * pair index makes the subquery unambiguous); update passes the known id.
 */
function sleepChildStatements(
  env: Env,
  idExpr: string,
  idBind: unknown,
  dreams: DreamInput[],
  awakenings: AwakeningInput[],
  now: string
): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = [];
  dreams.forEach((d, i) => {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO sleep_dreams (sleep_log_id, text, mood, sort_order, created_at, updated_at)
         VALUES (${idExpr}, ?, ?, ?, ?, ?)`
      ).bind(idBind, d.text, d.mood, i, now, now)
    );
  });
  awakenings.forEach((a, i) => {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO sleep_awakenings (sleep_log_id, time, duration_minutes, note, sort_order, created_at, updated_at)
         VALUES (${idExpr}, ?, ?, ?, ?, ?, ?)`
      ).bind(idBind, a.time ?? null, a.duration_minutes ?? null, a.note, i, now, now)
    );
  });
  return stmts;
}

/** Derive legacy duration/latency/TIB from journal timestamps when the
 *  caller did not record them directly. Only complete inputs derive;
 *  anything missing stays null. Mutates and returns the three values. */
function deriveLegacyMetrics(input: {
  bedtime_at?: string | null;
  sleep_onset_at?: string | null;
  wake_at?: string | null;
  out_of_bed_at?: string | null;
  awakenings: { duration_minutes?: number | null }[];
  wake_count: number | null;
  duration_minutes: number | null;
  latency_minutes: number | null;
  time_in_bed_minutes: number | null;
}) {
  let { duration_minutes, latency_minutes, time_in_bed_minutes } = input;
  if (latency_minutes === null && input.bedtime_at && input.sleep_onset_at) {
    latency_minutes = diffMinutes(input.bedtime_at, input.sleep_onset_at);
  }
  if (time_in_bed_minutes === null && input.bedtime_at && input.out_of_bed_at) {
    time_in_bed_minutes = diffMinutes(input.bedtime_at, input.out_of_bed_at);
  }
  if (duration_minutes === null && input.sleep_onset_at && input.wake_at) {
    const awakeKnown =
      input.awakenings.length > 0
        ? input.awakenings.every((a) => a.duration_minutes != null)
          ? input.awakenings.reduce((s, a) => s + Number(a.duration_minutes), 0)
          : null
        : input.wake_count === 0
          ? 0
          : null;
    const period = diffMinutes(input.sleep_onset_at, input.wake_at);
    if (period !== null && awakeKnown !== null && period >= awakeKnown) {
      duration_minutes = period - awakeKnown;
    }
  }
  return { duration_minutes, latency_minutes, time_in_bed_minutes };
}

export async function createSleep(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, createSleepSchema);
  const fields = normalizeSleepFields(body) as Record<string, any>;
  const now = nowIso();
  const ts = body.timestamp ?? now;
  const localDate = toLocalDate(ts, tz);
  const isPost = body.type === "post_sleep";
  if (!fields.sleep_timezone) fields.sleep_timezone = tz;

  let pairId = body.pair_id;
  let durationMinutes: number | null = fields.duration_minutes;

  if (!pairId) {
    if (isPost && body.sleep_kind !== "nap") {
      // Automatically pair with the latest unclosed pre_sleep within the last 14 hours (a forgotten pre_sleep from the night before must not pair)
      const lastPre = await env.DB.prepare(
        `SELECT s.pair_id, s.timestamp, s.bedtime_at
         FROM sleep_logs s
         WHERE s.type = 'pre_sleep'
           AND s.deleted_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM sleep_logs p
             WHERE p.pair_id = s.pair_id AND p.type = 'post_sleep' AND p.deleted_at IS NULL
           )
         ORDER BY s.timestamp DESC
         LIMIT 1`
      ).first<{ pair_id: string; timestamp: string; bedtime_at: string | null }>();

      if (lastPre) {
        const diff = diffMinutes(lastPre.timestamp, ts);
        if (diff !== null && diff >= 0 && diff <= 14 * 60) {
          pairId = lastPre.pair_id;
          // Bedtime recorded on the pre row completes the session picture.
          if (!fields.bedtime_at && lastPre.bedtime_at) fields.bedtime_at = lastPre.bedtime_at;
          if (durationMinutes === null && !fields.sleep_onset_at) durationMinutes = diff;
        }
      }
    }
    if (!pairId) {
      pairId = crypto.randomUUID();
    }
  } else if (isPost && (!fields.bedtime_at || (durationMinutes === null && !fields.sleep_onset_at))) {
    const pre = await env.DB.prepare(
      "SELECT timestamp, bedtime_at FROM sleep_logs WHERE pair_id = ? AND type = 'pre_sleep' AND deleted_at IS NULL LIMIT 1"
    )
      .bind(pairId)
      .first<{ timestamp: string; bedtime_at: string | null }>();
    if (pre) {
      if (!fields.bedtime_at && pre.bedtime_at) fields.bedtime_at = pre.bedtime_at;
      if (durationMinutes === null && !fields.sleep_onset_at) {
        const diff = diffMinutes(pre.timestamp, ts);
        if (diff !== null && diff <= 1440) durationMinutes = diff;
      }
    }
  }

  const wakeCount: number | null = isPost
    ? fields.wake_count ?? (fields.awakenings.length > 0 ? fields.awakenings.length : null)
    : null;
  const derived = isPost
    ? deriveLegacyMetrics({
        bedtime_at: fields.bedtime_at,
        sleep_onset_at: fields.sleep_onset_at,
        wake_at: fields.wake_at ?? ts,
        out_of_bed_at: fields.out_of_bed_at,
        awakenings: fields.awakenings,
        wake_count: wakeCount,
        duration_minutes: durationMinutes,
        latency_minutes: body.latency_minutes ?? null,
        time_in_bed_minutes: body.time_in_bed_minutes ?? null,
      })
    : { duration_minutes: null, latency_minutes: null, time_in_bed_minutes: null };
  durationMinutes = derived.duration_minutes;

  const journalCols = JOURNAL_KEYS.map((k) => JOURNAL_COLUMNS[k]);
  const insertLog = env.DB.prepare(
    `INSERT INTO sleep_logs
      (pair_id, type, timestamp, local_date, energy_level, stress_level, quality_score,
       duration_minutes, wake_count, caffeine_before, screen_before, mood_tags_json, dream_text, dream_mood, awakenings_note, note, created_at, updated_at,
       sleep_kind, latency_minutes, time_in_bed_minutes, ${journalCols.join(", ")})
     VALUES (${Array.from({ length: 21 + journalCols.length }, () => "?").join(", ")})`
  ).bind(
    pairId,
    body.type,
    ts,
    localDate,
    fields.energy_level,
    fields.stress_level,
    fields.quality_score,
    durationMinutes,
    wakeCount,
    fields.caffeine_before ? 1 : 0,
    fields.screen_before ? 1 : 0,
    JSON.stringify(fields.mood_tags),
    fields.dream_text,
    fields.dream_mood,
    fields.awakenings_note,
    fields.note,
    now,
    now,
    body.sleep_kind,
    derived.latency_minutes,
    derived.time_in_bed_minutes,
    ...JOURNAL_KEYS.map((k) => journalBind(k, fields[k]))
  );

  // Log + dreams/awakenings are one transaction (BE-05): a child failure
  // must not leave a half-recorded post_sleep behind.
  const childStmts = sleepChildStatements(
    env,
    "(SELECT id FROM sleep_logs WHERE pair_id = ? AND type = 'post_sleep' AND deleted_at IS NULL)",
    pairId,
    fields.dreams,
    fields.awakenings,
    now
  );
  const results = await env.DB.batch([insertLog, ...childStmts]);

  const session = deriveSession(
    isPost ? null : { id: results[0]!.meta.last_row_id, pair_id: pairId, timestamp: ts, local_date: localDate, ...fields, medications_json: JSON.stringify(fields.medications ?? []) },
    isPost
      ? {
          id: results[0]!.meta.last_row_id, pair_id: pairId, timestamp: ts, local_date: localDate,
          ...fields, duration_minutes: durationMinutes, wake_count: wakeCount,
          latency_minutes: derived.latency_minutes, time_in_bed_minutes: derived.time_in_bed_minutes,
          medications_json: JSON.stringify(fields.medications ?? []),
        }
      : null,
    fields.awakenings,
    fields.dreams.length,
    tz
  );

  return {
    ok: true,
    id: results[0]!.meta.last_row_id,
    pair_id: pairId,
    duration_minutes: durationMinutes,
    local_date: localDate,
    dreams: fields.dreams,
    awakenings: fields.awakenings,
    session,
  };
}

export async function updateSleep(
  request: Request,
  env: Env,
  idRaw: string | undefined,
  tz: string
) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateSleepSchema) as Record<string, any>;
  const existing = await env.DB.prepare(
    "SELECT * FROM sleep_logs WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("لاگ خواب پیدا نشد", 404, "NOT_FOUND");

  const isPost = existing.type === "post_sleep";
  if (!isPost && ((body.dreams?.length ?? 0) > 0 || (body.awakenings?.length ?? 0) > 0)) {
    throw new AppError("رویا و بیداری فقط در ثبت بعد از خواب قابل ثبت است", 400, "VALIDATION_ERROR");
  }

  let ts = body.timestamp ?? String(existing.timestamp);
  let localDate = toLocalDate(ts, tz);
  const now = nowIso();

  // V1.2.1: a nap is fully editable — start, end and duration stay in sync.
  const isNap = (body.sleep_kind ?? existing.sleep_kind) === "nap";
  let napStartedAt: string | null = (existing.started_at as string | null) ?? null;
  let napEndedAt: string | null = (existing.ended_at as string | null) ?? null;
  if (isNap && (body.started_at !== undefined || body.ended_at !== undefined || body.duration_minutes !== undefined)) {
    napStartedAt = body.started_at !== undefined ? body.started_at : napStartedAt;
    napEndedAt = body.ended_at !== undefined ? body.ended_at : napEndedAt;
    if (body.duration_minutes !== undefined && body.duration_minutes !== null) {
      if (napEndedAt && body.started_at === undefined) {
        napStartedAt = new Date(Date.parse(napEndedAt) - body.duration_minutes * 60_000).toISOString();
      } else if (napStartedAt && body.ended_at === undefined) {
        napEndedAt = new Date(Date.parse(napStartedAt) + body.duration_minutes * 60_000).toISOString();
      }
    }
    if (!napStartedAt || !napEndedAt) {
      throw new AppError("برای ویرایش چرت ساعت شروع و پایان هر دو لازم است", 400, "VALIDATION_ERROR");
    }
    const diff = diffMinutes(napStartedAt, napEndedAt);
    if (diff === null || diff < 1 || diff > 720) {
      throw new AppError("ساعت پایان چرت باید بعد از شروع و حداکثر ۱۲ ساعت بعد باشد", 400, "VALIDATION_ERROR");
    }
    if (body.duration_minutes !== undefined && body.duration_minutes !== null && Math.abs(body.duration_minutes - diff) > 1) {
      throw new AppError("مدت چرت با ساعت شروع و پایان نمی‌خواند", 400, "VALIDATION_ERROR");
    }
    body.duration_minutes = diff;
    ts = napEndedAt;
    localDate = toLocalDate(ts, tz);
  }

  // Child collections: explicit array replaces; legacy scalar replaces with
  // a single row; absent leaves children untouched.
  const nextDreams: DreamInput[] | undefined = !isPost
    ? undefined
    : body.dreams ??
      (body.dream_text !== undefined
        ? body.dream_text.trim()
          ? [{ text: body.dream_text, mood: body.dream_mood ?? String(existing.dream_mood ?? "") }]
          : []
        : undefined);
  const nextAwakenings: AwakeningInput[] | undefined = !isPost
    ? undefined
    : body.awakenings ??
      (body.awakenings_note !== undefined
        ? body.awakenings_note.trim()
          ? [{ time: null, duration_minutes: null, note: body.awakenings_note }]
          : []
        : undefined);

  // Journal merge: absent = untouched, explicit null/'' = cleared,
  // post-only fields forced null on pre rows.
  const journal: Record<string, unknown> = {};
  for (const k of JOURNAL_KEYS) {
    if (!isPost && POST_ONLY_KEYS.has(k)) {
      journal[k] = null;
    } else if (body[k] !== undefined) {
      journal[k] = body[k];
    } else if (k === "medications") {
      journal[k] = parseJsonSafe<string[]>(existing.medications_json as string, []);
    } else {
      journal[k] = existing[JOURNAL_COLUMNS[k]!] ?? (STRING_JOURNAL_KEYS.has(k) ? "" : null);
    }
  }
  // Merged timestamp order must still hold after a partial edit.
  const order: [string, string][] = [
    ["bedtime_at", "sleep_onset_at"], ["sleep_onset_at", "wake_at"],
    ["wake_at", "out_of_bed_at"], ["bedtime_at", "out_of_bed_at"],
  ];
  for (const [a, b] of order) {
    const va = journal[a] as string | null;
    const vb = journal[b] as string | null;
    if (va && vb && Date.parse(vb) < Date.parse(va)) {
      throw new AppError(`زمان ${b} نمی‌تواند قبل از ${a} باشد`, 400, "VALIDATION_ERROR");
    }
  }

  let durationMinutes: number | null =
    body.duration_minutes !== undefined ? body.duration_minutes : (existing.duration_minutes as number | null);
  if (isPost && body.timestamp && body.duration_minutes === undefined && !journal.sleep_onset_at) {
    const pre = await env.DB.prepare(
      "SELECT timestamp FROM sleep_logs WHERE pair_id = ? AND type = 'pre_sleep' AND deleted_at IS NULL LIMIT 1"
    )
      .bind(existing.pair_id)
      .first<{ timestamp: string }>();
    if (pre) {
      const diff = diffMinutes(pre.timestamp, ts);
      if (diff !== null && diff <= 1440) durationMinutes = diff;
    }
  }

  const wakeCount: number | null = !isPost
    ? null
    : body.wake_count !== undefined
      ? body.wake_count
      : nextAwakenings !== undefined
        ? nextAwakenings.length > 0
          ? nextAwakenings.length
          : null
        : (existing.wake_count as number | null);

  // When journal timestamps/awakenings changed and the caller did not pin
  // the legacy metrics, re-derive them so old readers stay in sync.
  const journalTouched = JOURNAL_KEYS.some((k) => body[k] !== undefined) || nextAwakenings !== undefined;
  let latency: number | null = isPost
    ? body.latency_minutes !== undefined ? body.latency_minutes : (existing.latency_minutes as number | null)
    : null;
  let tib: number | null = isPost
    ? body.time_in_bed_minutes !== undefined ? body.time_in_bed_minutes : (existing.time_in_bed_minutes as number | null)
    : null;
  if (isPost && journalTouched) {
    const currentAwakenings =
      nextAwakenings ??
      (await env.DB.prepare(
        "SELECT duration_minutes FROM sleep_awakenings WHERE sleep_log_id = ?"
      ).bind(id).all<{ duration_minutes: number | null }>()).results;
    const derived = deriveLegacyMetrics({
      bedtime_at: journal.bedtime_at as string | null,
      sleep_onset_at: journal.sleep_onset_at as string | null,
      wake_at: (journal.wake_at as string | null) ?? ts,
      out_of_bed_at: journal.out_of_bed_at as string | null,
      awakenings: currentAwakenings,
      wake_count: wakeCount,
      duration_minutes: body.duration_minutes !== undefined ? durationMinutes : null,
      latency_minutes: body.latency_minutes !== undefined ? latency : null,
      time_in_bed_minutes: body.time_in_bed_minutes !== undefined ? tib : null,
    });
    if (body.duration_minutes === undefined && derived.duration_minutes !== null) {
      durationMinutes = derived.duration_minutes;
    }
    if (body.latency_minutes === undefined) latency = derived.latency_minutes;
    if (body.time_in_bed_minutes === undefined) tib = derived.time_in_bed_minutes;
  }

  const dreamText = !isPost
    ? ""
    : nextDreams !== undefined
      ? (nextDreams[0]?.text ?? "")
      : (body.dream_text ?? existing.dream_text);
  const dreamMood = !isPost
    ? ""
    : nextDreams !== undefined
      ? (nextDreams[0]?.mood ?? "")
      : (body.dream_mood ?? existing.dream_mood);
  const awakeningsNote = !isPost
    ? ""
    : nextAwakenings !== undefined
      ? nextAwakenings.map((a) => a.note).filter(Boolean).join("\n")
      : (body.awakenings_note ?? existing.awakenings_note);

  const caffeineBefore = isPost
    ? 0
    : body.caffeine_before !== undefined
      ? body.caffeine_before ? 1 : 0
      : (typeof journal.caffeine_mg === "number" && journal.caffeine_mg > 0) || journal.caffeine_last_at
        ? 1
        : existing.caffeine_before;
  const screenBefore = isPost
    ? 0
    : body.screen_before !== undefined
      ? body.screen_before ? 1 : 0
      : typeof journal.screen_minutes_before_bed === "number" && journal.screen_minutes_before_bed > 0
        ? 1
        : existing.screen_before;

  const journalSet = JOURNAL_KEYS.map((k) => `${JOURNAL_COLUMNS[k]} = ?`).join(", ");
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE sleep_logs
       SET timestamp = ?, local_date = ?, energy_level = ?, stress_level = ?, quality_score = ?,
           duration_minutes = ?, wake_count = ?, caffeine_before = ?, screen_before = ?,
           mood_tags_json = ?, dream_text = ?, dream_mood = ?, awakenings_note = ?, note = ?,
           sleep_kind = ?, started_at = ?, ended_at = ?, latency_minutes = ?, time_in_bed_minutes = ?, ${journalSet}, updated_at = ?
       WHERE id = ?`
    ).bind(
      ts,
      localDate,
      body.energy_level !== undefined ? body.energy_level : existing.energy_level,
      body.stress_level !== undefined ? body.stress_level : existing.stress_level,
      isPost
        ? body.quality_score !== undefined
          ? body.quality_score
          : existing.quality_score
        : null,
      isPost ? durationMinutes : null,
      wakeCount,
      caffeineBefore,
      screenBefore,
      body.mood_tags !== undefined ? JSON.stringify(body.mood_tags) : existing.mood_tags_json,
      dreamText,
      dreamMood,
      awakeningsNote,
      body.note ?? existing.note,
      body.sleep_kind ?? existing.sleep_kind ?? "night",
      isNap ? napStartedAt : (existing.started_at ?? null),
      isNap ? napEndedAt : (existing.ended_at ?? null),
      latency,
      tib,
      ...JOURNAL_KEYS.map((k) => journalBind(k, journal[k])),
      now,
      id
    ),
  ];

  if (nextDreams !== undefined) {
    stmts.push(env.DB.prepare("DELETE FROM sleep_dreams WHERE sleep_log_id = ?").bind(id));
  }
  if (nextAwakenings !== undefined) {
    stmts.push(env.DB.prepare("DELETE FROM sleep_awakenings WHERE sleep_log_id = ?").bind(id));
  }
  stmts.push(
    ...sleepChildStatements(env, "?", id, nextDreams ?? [], nextAwakenings ?? [], now)
  );

  await env.DB.batch(stmts);
  return { ok: true, id, local_date: localDate, duration_minutes: isPost ? durationMinutes : null, started_at: napStartedAt, ended_at: napEndedAt };
}

export async function deleteSleep(env: Env, idRaw: string | undefined) {
  const id = parsePositiveIntId(idRaw);
  const res = await env.DB.prepare(
    "UPDATE sleep_logs SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(nowIso(), nowIso(), id)
    .run();
  if (!res.meta.changes) throw new AppError("لاگ خواب پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id };
}
