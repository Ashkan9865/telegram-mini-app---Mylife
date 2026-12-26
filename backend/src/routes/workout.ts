import type { Env } from "../types.ts";
import { AppError } from "../lib/errors.ts";
import { nowIso, toLocalDate } from "../lib/time.ts";
import {
  addExerciseSchema,
  endWorkoutSchema,
  parseBody,
  parsePositiveIntId,
  startWorkoutSchema,
  updateExerciseSchema,
  updateWorkoutSchema,
} from "../lib/validation.ts";
import { cursorClause, pageSlice, parsePageParams } from "../lib/pagination.ts";

export async function getActiveWorkout(env: Env) {
  const session = await env.DB.prepare(
    `SELECT * FROM workout_sessions
     WHERE check_out_time IS NULL AND deleted_at IS NULL
     ORDER BY id DESC LIMIT 1`
  ).first<Record<string, unknown>>();

  if (!session) return { ok: true, session: null, exercises: [] };

  const exercises = await env.DB.prepare(
    "SELECT * FROM workout_exercises WHERE session_id = ? ORDER BY order_index ASC, id ASC"
  )
    .bind(session.id)
    .all();

  return { ok: true, session, exercises: exercises.results };
}

export async function listWorkouts(request: Request, env: Env) {
  const { limit, beforeId } = parsePageParams(request, 20, 100);
  const cursor = cursorClause("workout_sessions", "check_in_time", beforeId, "s");

  const sessions = await env.DB.prepare(
    `SELECT s.*,
       (SELECT COUNT(*) FROM workout_exercises e WHERE e.session_id = s.id) AS exercise_count,
       (SELECT COALESCE(SUM(e.sets * e.reps * e.weight * CASE WHEN e.weight_unit = 'lb' THEN 0.45359237 ELSE 1 END), 0) FROM workout_exercises e WHERE e.session_id = s.id) AS total_volume_kg
     FROM workout_sessions s
     WHERE s.deleted_at IS NULL${cursor.sql}
     ORDER BY s.check_in_time DESC, s.id DESC
     LIMIT ?`
  )
    .bind(...cursor.binds, limit + 1)
    .all<Record<string, unknown>>();

  const { items, ...meta } = pageSlice(sessions.results, limit);
  return { ok: true, items, ...meta };
}

export async function startWorkout(request: Request, env: Env, tz: string) {
  const existing = await env.DB.prepare(
    "SELECT id FROM workout_sessions WHERE check_out_time IS NULL AND deleted_at IS NULL LIMIT 1"
  ).first<{ id: number }>();

  if (existing) {
    throw new AppError(`یک جلسه تمرین فعال (#${existing.id}) از قبل باز است`, 409, "SESSION_ALREADY_OPEN");
  }

  const body = await parseBody(request, startWorkoutSchema);
  const now = nowIso();
  const checkIn = body.timestamp ?? now;
  const localDate = toLocalDate(checkIn, tz);

  let res;
  try {
    res = await env.DB.prepare(
    `INSERT INTO workout_sessions
      (local_date, check_in_time, workout_type, pre_energy, pre_mood, pre_stress, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      localDate,
      checkIn,
      body.workout_type,
      body.pre_energy ?? null,
      body.pre_mood,
      body.pre_stress ?? null,
      body.note,
      now,
      now
    )
    .run();
  } catch {
    // Partial unique index uq_one_active_workout: a concurrent start won.
    throw new AppError("یک جلسه تمرین فعال از قبل باز است", 409, "SESSION_ALREADY_OPEN");
  }

  return { ok: true, session_id: res.meta.last_row_id, local_date: localDate };
}

export async function addExercise(request: Request, env: Env) {
  const body = await parseBody(request, addExerciseSchema);
  const session = await env.DB.prepare(
    "SELECT id, check_out_time FROM workout_sessions WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(body.session_id)
    .first<{ id: number; check_out_time: string | null }>();

  if (!session) throw new AppError("جلسه تمرین پیدا نشد", 404, "NOT_FOUND");
  if (session.check_out_time) {
    throw new AppError("این جلسه تمرین قبلاً بسته شده است", 409, "SESSION_CLOSED");
  }

  const countRow = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt FROM workout_exercises WHERE session_id = ?"
  )
    .bind(body.session_id)
    .first<{ cnt: number }>();

  const res = await env.DB.prepare(
    `INSERT INTO workout_exercises
      (session_id, order_index, exercise_name, sets, reps, weight, weight_unit, rpe, rest_sec, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      body.session_id,
      countRow?.cnt ?? 0,
      body.exercise_name,
      body.sets,
      body.reps,
      body.weight,
      body.weight_unit,
      body.rpe ?? null,
      body.rest_sec ?? null,
      body.note,
      nowIso()
    )
    .run();

  return { ok: true, id: res.meta.last_row_id };
}

export async function updateExercise(request: Request, env: Env, idRaw: string | undefined) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateExerciseSchema);
  const existing = await env.DB.prepare("SELECT * FROM workout_exercises WHERE id = ?")
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("حرکت پیدا نشد", 404, "NOT_FOUND");

  await env.DB.prepare(
    `UPDATE workout_exercises
     SET exercise_name = ?, sets = ?, reps = ?, weight = ?, weight_unit = ?, rpe = ?, rest_sec = ?, note = ?
     WHERE id = ?`
  )
    .bind(
      body.exercise_name ?? existing.exercise_name,
      body.sets ?? existing.sets,
      body.reps ?? existing.reps,
      body.weight ?? existing.weight,
      body.weight_unit ?? existing.weight_unit,
      body.rpe !== undefined ? body.rpe : existing.rpe,
      body.rest_sec !== undefined ? body.rest_sec : existing.rest_sec,
      body.note ?? existing.note,
      id
    )
    .run();

  return { ok: true, id };
}

export async function deleteExercise(env: Env, idRaw: string | undefined) {
  const id = parsePositiveIntId(idRaw);
  const res = await env.DB.prepare("DELETE FROM workout_exercises WHERE id = ?").bind(id).run();
  if (!res.meta.changes) throw new AppError("حرکت پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id };
}

export async function endWorkout(request: Request, env: Env) {
  const body = await parseBody(request, endWorkoutSchema);
  const session = await env.DB.prepare(
    "SELECT id, check_in_time, check_out_time, note FROM workout_sessions WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(body.session_id)
    .first<{ id: number; check_in_time: string; check_out_time: string | null; note: string }>();

  if (!session) throw new AppError("جلسه تمرین پیدا نشد", 404, "NOT_FOUND");
  if (session.check_out_time) {
    throw new AppError("این جلسه قبلاً پایان یافته است", 409, "SESSION_CLOSED");
  }

  const now = nowIso();
  const checkOut = body.timestamp ?? now;
  if (checkOut < session.check_in_time) {
    throw new AppError("زمان پایان نمی‌تواند قبل از شروع تمرین باشد", 400, "VALIDATION_ERROR");
  }
  await env.DB.prepare(
    `UPDATE workout_sessions
     SET check_out_time = ?, post_energy = ?, post_pump = ?, post_soreness = ?, post_mood = ?, note = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(
      checkOut,
      body.post_energy ?? null,
      body.post_pump ?? null,
      body.post_soreness ?? null,
      body.post_mood,
      body.note !== undefined ? body.note : session.note,
      now,
      body.session_id
    )
    .run();

  return { ok: true, session_id: body.session_id, check_out_time: checkOut };
}

export async function deleteWorkout(env: Env, idRaw: string | undefined) {
  const id = parsePositiveIntId(idRaw);
  const res = await env.DB.prepare(
    "UPDATE workout_sessions SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(nowIso(), nowIso(), id)
    .run();
  if (!res.meta.changes) throw new AppError("جلسه تمرین پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id };
}

export async function updateWorkout(
  request: Request,
  env: Env,
  idRaw: string | undefined,
  tz: string
) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateWorkoutSchema);
  const existing = await env.DB.prepare(
    "SELECT * FROM workout_sessions WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("جلسه تمرین پیدا نشد", 404, "NOT_FOUND");

  const checkIn = body.check_in_time ?? String(existing.check_in_time);
  const checkOut =
    body.check_out_time !== undefined
      ? body.check_out_time
      : (existing.check_out_time as string | null);
  if (checkOut !== null && checkOut < checkIn) {
    throw new AppError("زمان پایان نمی‌تواند قبل از شروع تمرین باشد", 400, "VALIDATION_ERROR");
  }
  const pick = (next: unknown, current: unknown) => (next !== undefined ? next : current);

  try {
    await env.DB.prepare(
      `UPDATE workout_sessions
       SET local_date = ?, check_in_time = ?, check_out_time = ?, workout_type = ?,
           pre_energy = ?, pre_mood = ?, pre_stress = ?, post_energy = ?, post_pump = ?,
           post_soreness = ?, post_mood = ?, note = ?, updated_at = ?
       WHERE id = ?`
    )
      .bind(
        toLocalDate(checkIn, tz),
        checkIn,
        checkOut,
        body.workout_type ?? existing.workout_type,
        pick(body.pre_energy, existing.pre_energy),
        body.pre_mood ?? existing.pre_mood,
        pick(body.pre_stress, existing.pre_stress),
        pick(body.post_energy, existing.post_energy),
        pick(body.post_pump, existing.post_pump),
        pick(body.post_soreness, existing.post_soreness),
        body.post_mood ?? existing.post_mood,
        body.note ?? existing.note,
        nowIso(),
        id
      )
      .run();
  } catch {
    // Re-opening (check_out_time=null) while another session is active.
    throw new AppError("یک جلسه تمرین فعال دیگر باز است", 409, "SESSION_ALREADY_OPEN");
  }
  return { ok: true, id, local_date: toLocalDate(checkIn, tz) };
}
