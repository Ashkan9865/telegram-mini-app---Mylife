import type { Env } from "../types";
import { AppError, parseJsonSafe } from "../lib/errors";
import { diffMinutes, nowIso, toLocalDate } from "../lib/time";
import { createSleepSchema, parseBody, parsePositiveIntId, updateSleepSchema } from "../lib/validation";

function mapSleepRow(row: Record<string, unknown>) {
  return {
    ...row,
    caffeine_before: Boolean(row.caffeine_before),
    screen_before: Boolean(row.screen_before),
    mood_tags: parseJsonSafe<string[]>(row.mood_tags_json as string, []),
  };
}

export async function listSleep(request: Request, env: Env) {
  const url = new URL(request.url);
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 30, 1), 200);
  const res = await env.DB.prepare(
    `SELECT * FROM sleep_logs
     WHERE deleted_at IS NULL
     ORDER BY timestamp DESC, id DESC
     LIMIT ?`
  )
    .bind(limit)
    .all<Record<string, unknown>>();

  return { ok: true, items: res.results.map(mapSleepRow) };
}

export async function createSleep(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, createSleepSchema);
  const now = nowIso();
  const ts = body.timestamp ?? now;
  const localDate = toLocalDate(ts, tz);

  let pairId = body.pair_id;
  let durationMinutes = body.duration_minutes ?? null;

  if (!pairId) {
    if (body.type === "post_sleep") {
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

  const res = await env.DB.prepare(
    `INSERT INTO sleep_logs
      (pair_id, type, timestamp, local_date, energy_level, stress_level, quality_score,
       duration_minutes, wake_count, caffeine_before, screen_before, mood_tags_json, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      pairId,
      body.type,
      ts,
      localDate,
      body.energy_level ?? null,
      body.stress_level ?? null,
      body.quality_score ?? null,
      durationMinutes,
      body.wake_count ?? null,
      body.caffeine_before ? 1 : 0,
      body.screen_before ? 1 : 0,
      JSON.stringify(body.mood_tags),
      body.note,
      now,
      now
    )
    .run();

  return {
    ok: true,
    id: res.meta.last_row_id,
    pair_id: pairId,
    duration_minutes: durationMinutes,
    local_date: localDate,
  };
}

export async function updateSleep(request: Request, env: Env, idRaw: string | undefined) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateSleepSchema);
  const existing = await env.DB.prepare(
    "SELECT * FROM sleep_logs WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("لاگ خواب پیدا نشد", 404, "NOT_FOUND");

  await env.DB.prepare(
    `UPDATE sleep_logs
     SET energy_level = ?, stress_level = ?, quality_score = ?, duration_minutes = ?,
         wake_count = ?, caffeine_before = ?, screen_before = ?, mood_tags_json = ?, note = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(
      body.energy_level !== undefined ? body.energy_level : existing.energy_level,
      body.stress_level !== undefined ? body.stress_level : existing.stress_level,
      body.quality_score !== undefined ? body.quality_score : existing.quality_score,
      body.duration_minutes !== undefined ? body.duration_minutes : existing.duration_minutes,
      body.wake_count !== undefined ? body.wake_count : existing.wake_count,
      body.caffeine_before !== undefined ? (body.caffeine_before ? 1 : 0) : existing.caffeine_before,
      body.screen_before !== undefined ? (body.screen_before ? 1 : 0) : existing.screen_before,
      body.mood_tags !== undefined ? JSON.stringify(body.mood_tags) : existing.mood_tags_json,
      body.note ?? existing.note,
      nowIso(),
      id
    )
    .run();

  return { ok: true, id };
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
