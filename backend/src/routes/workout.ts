import type { Env } from "../types";
import { AppError } from "../lib/errors";
import { nowIso, toLocalDate } from "../lib/time";
import {
  addExerciseSchema,
  endWorkoutSchema,
  parseBody,
  parsePositiveIntId,
  startWorkoutSchema,
  updateExerciseSchema,
} from "../lib/validation";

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
  const url = new URL(request.url);
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 20, 1), 100);

  const sessions = await env.DB.prepare(
    `SELECT s.*,
       (SELECT COUNT(*) FROM workout_exercises e WHERE e.session_id = s.id) AS exercise_count,
       (SELECT COALESCE(SUM(e.sets * e.reps * e.weight * CASE WHEN e.weight_unit = 'lb' THEN 0.45359237 ELSE 1 END), 0) FROM workout_exercises e WHERE e.session_id = s.id) AS total_volume_kg
     FROM workout_sessions s
     WHERE s.deleted_at IS NULL
     ORDER BY s.check_in_time DESC, s.id DESC
     LIMIT ?`
  )
    .bind(limit)
    .all();

  return { ok: true, items: sessions.results };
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
  const localDate = toLocalDate(now, tz);

  let res;
  try {
    res = await env.DB.prepare(
    `INSERT INTO workout_sessions
      (local_date, check_in_time, workout_type, pre_energy, pre_mood, pre_stress, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      localDate,
      now,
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
    "SELECT id, check_out_time, note FROM workout_sessions WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(body.session_id)
    .first<{ id: number; check_out_time: string | null; note: string }>();

  if (!session) throw new AppError("جلسه تمرین پیدا نشد", 404, "NOT_FOUND");
  if (session.check_out_time) {
    throw new AppError("این جلسه قبلاً پایان یافته است", 409, "SESSION_CLOSED");
  }

  const now = nowIso();
  await env.DB.prepare(
    `UPDATE workout_sessions
     SET check_out_time = ?, post_energy = ?, post_pump = ?, post_soreness = ?, post_mood = ?, note = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(
      now,
      body.post_energy ?? null,
      body.post_pump ?? null,
      body.post_soreness ?? null,
      body.post_mood,
      body.note !== undefined ? body.note : session.note,
      now,
      body.session_id
    )
    .run();

  return { ok: true, session_id: body.session_id, check_out_time: now };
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
