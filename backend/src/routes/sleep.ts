import type { Env } from "../types.ts";
import { AppError, parseJsonSafe } from "../lib/errors.ts";
import { cursorClause, pageSlice, parsePageParams } from "../lib/pagination.ts";
import { diffMinutes, nowIso, toLocalDate } from "../lib/time.ts";
import {
  createSleepSchema,
  normalizeSleepFields,
  parseBody,
  parsePositiveIntId,
  updateSleepSchema,
  type AwakeningInput,
  type DreamInput,
} from "../lib/validation.ts";

function mapSleepRow(row: Record<string, unknown>) {
  return {
    ...row,
    id: row.id,
    caffeine_before: Boolean(row.caffeine_before),
    screen_before: Boolean(row.screen_before),
    mood_tags: parseJsonSafe<string[]>(row.mood_tags_json as string, []),
    sleep_kind: row.sleep_kind ?? "night",
    efficiency_pct:
      row.type === "post_sleep" && row.duration_minutes != null
        ? (() => {
            const tib =
              row.time_in_bed_minutes != null
                ? Number(row.time_in_bed_minutes)
                : Number(row.duration_minutes) + Number(row.latency_minutes ?? 0);
            return tib > 0
              ? Math.round((Number(row.duration_minutes) / tib) * 1000) / 10
              : null;
          })()
        : null,
    dreams: [] as Record<string, unknown>[],
    awakenings: [] as Record<string, unknown>[],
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
}

export async function listSleep(request: Request, env: Env) {
  const { limit, beforeId } = parsePageParams(request, 30);
  const cursor = cursorClause("sleep_logs", "timestamp", beforeId);
  const res = await env.DB.prepare(
    `SELECT * FROM sleep_logs
     WHERE deleted_at IS NULL${cursor.sql}
     ORDER BY timestamp DESC, id DESC
     LIMIT ?`
  )
    .bind(...cursor.binds, limit + 1)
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

export async function createSleep(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, createSleepSchema);
  const fields = normalizeSleepFields(body);
  const now = nowIso();
  const ts = body.timestamp ?? now;
  const localDate = toLocalDate(ts, tz);

  let pairId = body.pair_id;
  let durationMinutes = fields.duration_minutes;

  if (!pairId) {
    if (body.type === "post_sleep" && body.sleep_kind !== "nap") {
      // Automatically pair with the latest unclosed pre_sleep within the last 14 hours (a forgotten pre_sleep from the night before must not pair)
      const lastPre = await env.DB.prepare(
        `SELECT s.pair_id, s.timestamp
         FROM sleep_logs s
         WHERE s.type = 'pre_sleep'
           AND s.deleted_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM sleep_logs p
             WHERE p.pair_id = s.pair_id AND p.type = 'post_sleep' AND p.deleted_at IS NULL
           )
         ORDER BY s.timestamp DESC
         LIMIT 1`
      ).first<{ pair_id: string; timestamp: string }>();

      if (lastPre) {
        const diff = diffMinutes(lastPre.timestamp, ts);
        if (diff !== null && diff >= 0 && diff <= 14 * 60) {
          pairId = lastPre.pair_id;
          if (durationMinutes === null) durationMinutes = diff;
        }
      }
    }
    if (!pairId) {
      pairId = crypto.randomUUID();
    }
  } else if (body.type === "post_sleep" && durationMinutes === null) {
    const pre = await env.DB.prepare(
      "SELECT timestamp FROM sleep_logs WHERE pair_id = ? AND type = 'pre_sleep' AND deleted_at IS NULL LIMIT 1"
    )
      .bind(pairId)
      .first<{ timestamp: string }>();
    if (pre) {
      const diff = diffMinutes(pre.timestamp, ts);
      if (diff !== null && diff <= 1440) durationMinutes = diff;
    }
  }

  const insertLog = env.DB.prepare(
    `INSERT INTO sleep_logs
      (pair_id, type, timestamp, local_date, energy_level, stress_level, quality_score,
       duration_minutes, wake_count, caffeine_before, screen_before, mood_tags_json, dream_text, dream_mood, awakenings_note, note, created_at, updated_at,
       sleep_kind, latency_minutes, time_in_bed_minutes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    pairId,
    body.type,
    ts,
    localDate,
    fields.energy_level,
    fields.stress_level,
    fields.quality_score,
    durationMinutes,
    fields.wake_count,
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
    body.type === "post_sleep" ? (body.latency_minutes ?? null) : null,
    body.type === "post_sleep" ? (body.time_in_bed_minutes ?? null) : null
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

  return {
    ok: true,
    id: results[0]!.meta.last_row_id,
    pair_id: pairId,
    duration_minutes: durationMinutes,
    local_date: localDate,
    dreams: fields.dreams,
    awakenings: fields.awakenings,
  };
}

export async function updateSleep(
  request: Request,
  env: Env,
  idRaw: string | undefined,
  tz: string
) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateSleepSchema);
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

  const ts = body.timestamp ?? String(existing.timestamp);
  const localDate = toLocalDate(ts, tz);
  const now = nowIso();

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

  let durationMinutes =
    body.duration_minutes !== undefined ? body.duration_minutes : (existing.duration_minutes as number | null);
  if (isPost && body.timestamp && body.duration_minutes === undefined) {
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

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE sleep_logs
       SET timestamp = ?, local_date = ?, energy_level = ?, stress_level = ?, quality_score = ?,
           duration_minutes = ?, wake_count = ?, caffeine_before = ?, screen_before = ?,
           mood_tags_json = ?, dream_text = ?, dream_mood = ?, awakenings_note = ?, note = ?,
           sleep_kind = ?, latency_minutes = ?, time_in_bed_minutes = ?, updated_at = ?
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
      isPost
        ? body.wake_count !== undefined
          ? body.wake_count
          : existing.wake_count
        : null,
      isPost
        ? 0
        : body.caffeine_before !== undefined
          ? body.caffeine_before
            ? 1
            : 0
          : existing.caffeine_before,
      isPost
        ? 0
        : body.screen_before !== undefined
          ? body.screen_before
            ? 1
            : 0
          : existing.screen_before,
      body.mood_tags !== undefined ? JSON.stringify(body.mood_tags) : existing.mood_tags_json,
      dreamText,
      dreamMood,
      awakeningsNote,
      body.note ?? existing.note,
      body.sleep_kind ?? existing.sleep_kind ?? "night",
      isPost
        ? body.latency_minutes !== undefined
          ? body.latency_minutes
          : existing.latency_minutes
        : null,
      isPost
        ? body.time_in_bed_minutes !== undefined
          ? body.time_in_bed_minutes
          : existing.time_in_bed_minutes
        : null,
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
  return { ok: true, id, local_date: localDate };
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
