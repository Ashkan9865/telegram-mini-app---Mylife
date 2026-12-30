import { z } from "zod";
import type { Env } from "../types.ts";
import { AppError } from "../lib/errors.ts";
import { nowIso, toLocalDate } from "../lib/time.ts";
import { parseBody, parsePositiveIntId } from "../lib/validation.ts";
import {
  DAY_LABELS, SLOT_POOLS, addDaysIso, generateWeekPlan, weekStartOf,
  type GymDayKey,
} from "../lib/gymProgram.ts";

/** V1.2.2 weekly gym plan: generated per Jalali week (Sat–Fri), editable,
 * resets fresh next week, history preserved. Done links to workout log. */

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

async function fetchPlan(env: Env, weekStart: string) {
  const plan = await env.DB.prepare(
    "SELECT * FROM gym_weekly_plans WHERE week_start = ?"
  ).bind(weekStart).first<Record<string, unknown>>();
  if (!plan) return null;
  const items = await env.DB.prepare(
    "SELECT * FROM gym_plan_items WHERE plan_id = ? ORDER BY order_index ASC, id ASC"
  ).bind(plan.id).all<Record<string, unknown>>();
  return {
    id: plan.id,
    week_start: weekStart,
    week_end: addDaysIso(weekStart, 6),
    items: items.results.map((r): Record<string, unknown> & { optional: boolean; included: boolean; alternatives: string[]; day_label: string } => ({
      ...r,
      optional: Boolean(r.optional),
      included: Boolean(r.included),
      alternatives: SLOT_POOLS[String(r.slot_key)] ?? [],
      day_label: DAY_LABELS[r.day_key as GymDayKey] ?? String(r.day_key),
    })),
  };
}

async function createPlan(env: Env, weekStart: string) {
  const now = nowIso();
  const res = await env.DB.prepare(
    "INSERT INTO gym_weekly_plans (week_start, created_at, updated_at) VALUES (?, ?, ?)"
  ).bind(weekStart, now, now).run();
  const planId = res.meta.last_row_id;
  const items = generateWeekPlan(weekStart);
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    await env.DB.prepare(
      `INSERT INTO gym_plan_items
       (plan_id, day_key, slot_key, order_index, exercise_name, sets, reps_min, reps_max,
        optional, included, status, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'planned', ?, ?, ?)`
    ).bind(planId, it.day_key, it.slot_key, i, it.exercise_name, it.sets,
      it.reps_min, it.reps_max, it.optional ? 1 : 0, it.included ? 1 : 0,
      it.note, now, now).run();
  }
  return fetchPlan(env, weekStart);
}

/** Current week auto-generates on first read; a past/future week returns
 * its saved plan or null (never silently rewrites history). */
export async function getGymPlan(request: Request, env: Env, tz: string) {
  const url = new URL(request.url);
  const requested = url.searchParams.get("week_start");
  const currentStart = weekStartOf(toLocalDate(new Date(), tz));
  const weekStart = requested ? weekStartOf(requested) : currentStart;
  let plan = await fetchPlan(env, weekStart);
  if (!plan && weekStart === currentStart) plan = await createPlan(env, weekStart);
  return {
    ok: true, plan, current_week_start: currentStart,
    is_current_week: weekStart === currentStart,
  };
}

const generateSchema = z.object({
  week_start: isoDate.optional(),
  regenerate: z.boolean().optional(),
}).strict();

export async function generateGymPlan(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, generateSchema);
  const weekStart = weekStartOf(body.week_start ?? toLocalDate(new Date(), tz));
  const existing = await fetchPlan(env, weekStart);
  if (existing && !body.regenerate) return { ok: true, plan: existing, regenerated: false };
  if (existing && body.regenerate) {
    // Reset this week only; done items keep their workout-log link history
    // by being preserved, planned/skipped items are regenerated fresh.
    const doneSlots = new Set(
      existing.items.filter((i) => i.status === "done").map((i) => String(i.slot_key))
    );
    await env.DB.prepare(
      "DELETE FROM gym_plan_items WHERE plan_id = ? AND status != 'done'"
    ).bind(existing.id).run();
    const now = nowIso();
    const items = generateWeekPlan(weekStart);
    for (let i = 0; i < items.length; i++) {
      const it = items[i]!;
      if (doneSlots.has(it.slot_key)) continue;
      await env.DB.prepare(
        `INSERT OR IGNORE INTO gym_plan_items
         (plan_id, day_key, slot_key, order_index, exercise_name, sets, reps_min, reps_max,
          optional, included, status, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'planned', ?, ?, ?)`
      ).bind(existing.id, it.day_key, it.slot_key, i, it.exercise_name, it.sets,
        it.reps_min, it.reps_max, it.optional ? 1 : 0, it.included ? 1 : 0,
        it.note, now, now).run();
    }
    await env.DB.prepare("UPDATE gym_weekly_plans SET updated_at = ? WHERE id = ?")
      .bind(now, existing.id).run();
    return { ok: true, plan: await fetchPlan(env, weekStart), regenerated: true };
  }
  return { ok: true, plan: await createPlan(env, weekStart), regenerated: false };
}

const patchItemSchema = z.object({
  exercise_name: z.string().trim().min(1).max(120).optional(),
  sets: z.number().int().min(1).max(20).optional(),
  reps_min: z.number().int().min(1).max(200).optional(),
  reps_max: z.number().int().min(1).max(200).optional(),
  status: z.enum(["planned", "skipped"]).optional(),
  included: z.boolean().optional(),
  note: z.string().max(500).optional(),
  // Required when including an optional leg movement (inner/outer thigh):
  // another leg movement must get lighter or be skipped.
  adjust_mode: z.enum(["lighten", "skip"]).optional(),
  adjust_slot: z.string().max(60).optional(),
}).strict();

export async function patchGymPlanItem(request: Request, env: Env, idRaw: string | undefined) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, patchItemSchema);
  const item = await env.DB.prepare("SELECT * FROM gym_plan_items WHERE id = ?")
    .bind(id).first<Record<string, unknown>>();
  if (!item) throw new AppError("حرکت برنامه پیدا نشد", 404, "NOT_FOUND");
  if (item.status === "done" && body.status) {
    throw new AppError("حرکت انجام‌شده را نمی‌شود به برنامه برگرداند؛ در لاگ تمرین ویرایشش کن", 409, "ALREADY_DONE");
  }
  const repsMin = body.reps_min ?? Number(item.reps_min);
  const repsMax = body.reps_max ?? Number(item.reps_max);
  if (repsMax < repsMin) throw new AppError("سقف تکرار نمی‌تواند کمتر از کف آن باشد", 400, "VALIDATION_ERROR");

  let adjustmentNote = "";
  const includingOptional =
    body.included === true && Boolean(item.optional) && !item.included;
  if (includingOptional) {
    if (!body.adjust_mode || !body.adjust_slot) {
      throw new AppError(
        "داخل/خارج ران اختیاری است؛ برای اضافه‌کردنش باید یک حرکت دیگر پا را سبک‌تر کنی یا حذف کنی",
        400, "OPTIONAL_NEEDS_ADJUSTMENT"
      );
    }
    const target = await env.DB.prepare(
      "SELECT * FROM gym_plan_items WHERE plan_id = ? AND slot_key = ? AND day_key = 'legs'"
    ).bind(item.plan_id, body.adjust_slot).first<Record<string, unknown>>();
    if (!target || target.id === item.id || Boolean(target.optional)) {
      throw new AppError("حرکت قابل تنظیم پا پیدا نشد", 400, "VALIDATION_ERROR");
    }
    if (body.adjust_mode === "lighten") {
      const newSets = Math.max(1, Number(target.sets) - 1);
      await env.DB.prepare("UPDATE gym_plan_items SET sets = ?, updated_at = ? WHERE id = ?")
        .bind(newSets, nowIso(), target.id).run();
      adjustmentNote = `${target.exercise_name} یک ست سبک‌تر شد (${newSets} ست)`;
    } else {
      await env.DB.prepare(
        "UPDATE gym_plan_items SET status = 'skipped', updated_at = ? WHERE id = ?"
      ).bind(nowIso(), target.id).run();
      adjustmentNote = `${target.exercise_name} این هفته حذف شد`;
    }
  }

  await env.DB.prepare(
    `UPDATE gym_plan_items SET exercise_name = ?, sets = ?, reps_min = ?, reps_max = ?,
     status = ?, included = ?, note = ?, updated_at = ? WHERE id = ?`
  ).bind(
    body.exercise_name ?? item.exercise_name,
    body.sets ?? item.sets,
    repsMin, repsMax,
    body.status ?? item.status,
    body.included === undefined ? item.included : body.included ? 1 : 0,
    body.note ?? item.note,
    nowIso(), id
  ).run();
  const plan = await env.DB.prepare("SELECT week_start FROM gym_weekly_plans WHERE id = ?")
    .bind(item.plan_id).first<{ week_start: string }>();
  return {
    ok: true, id, adjustment_note: adjustmentNote,
    plan: plan ? await fetchPlan(env, plan.week_start) : null,
  };
}

const addItemSchema = z.object({
  week_start: isoDate.optional(),
  day_key: z.enum(["push", "legs", "pull"]),
  exercise_name: z.string().trim().min(1).max(120),
  sets: z.number().int().min(1).max(20).default(3),
  reps_min: z.number().int().min(1).max(200).default(8),
  reps_max: z.number().int().min(1).max(200).default(12),
}).strict();

export async function addGymPlanItem(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, addItemSchema);
  if (body.reps_max < body.reps_min) {
    throw new AppError("سقف تکرار نمی‌تواند کمتر از کف آن باشد", 400, "VALIDATION_ERROR");
  }
  const weekStart = weekStartOf(body.week_start ?? toLocalDate(new Date(), tz));
  let plan = await fetchPlan(env, weekStart);
  if (!plan) plan = await createPlan(env, weekStart);
  const now = nowIso();
  const slot = `custom_${Date.now()}`;
  const res = await env.DB.prepare(
    `INSERT INTO gym_plan_items
     (plan_id, day_key, slot_key, order_index, exercise_name, sets, reps_min, reps_max,
      optional, included, status, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, 'planned', '', ?, ?)`
  ).bind(plan!.id, body.day_key, slot, plan!.items.length, body.exercise_name,
    body.sets, body.reps_min, body.reps_max, now, now).run();
  return { ok: true, id: res.meta.last_row_id, plan: await fetchPlan(env, weekStart) };
}

export async function deleteGymPlanItem(env: Env, idRaw: string | undefined) {
  const id = parsePositiveIntId(idRaw);
  const item = await env.DB.prepare("SELECT status FROM gym_plan_items WHERE id = ?")
    .bind(id).first<{ status: string }>();
  if (!item) throw new AppError("حرکت برنامه پیدا نشد", 404, "NOT_FOUND");
  if (item.status === "done") {
    throw new AppError("حرکت انجام‌شده حذف نمی‌شود تا تاریخچه بماند", 409, "ALREADY_DONE");
  }
  await env.DB.prepare("DELETE FROM gym_plan_items WHERE id = ?").bind(id).run();
  return { ok: true, id };
}

const doneSchema = z.object({
  weight: z.number().min(0).max(1000).optional(),
  sets: z.number().int().min(1).max(20).optional(),
  reps: z.number().int().min(1).max(200).optional(),
}).strict();

/** Mark done and link to the workout log: reuse the active session or
 * start one for that day; the exercise row is the log entry. */
export async function doneGymPlanItem(
  request: Request, env: Env, idRaw: string | undefined, tz: string
) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, doneSchema);
  const item = await env.DB.prepare("SELECT * FROM gym_plan_items WHERE id = ?")
    .bind(id).first<Record<string, unknown>>();
  if (!item) throw new AppError("حرکت برنامه پیدا نشد", 404, "NOT_FOUND");
  if (item.status === "done") {
    return {
      ok: true, id, already_done: true,
      workout_session_id: item.workout_session_id,
      workout_exercise_id: item.workout_exercise_id,
    };
  }
  if (!item.included) {
    throw new AppError("این حرکت اختیاری این هفته در برنامه نیست؛ اول اضافه‌اش کن", 400, "NOT_INCLUDED");
  }
  const now = nowIso();
  let session = await env.DB.prepare(
    "SELECT id FROM workout_sessions WHERE check_out_time IS NULL AND deleted_at IS NULL ORDER BY id DESC LIMIT 1"
  ).first<{ id: number }>();
  if (!session) {
    const label = DAY_LABELS[item.day_key as GymDayKey] ?? "تمرین";
    const res = await env.DB.prepare(
      `INSERT INTO workout_sessions
       (local_date, check_in_time, workout_type, pre_mood, note, created_at, updated_at)
       VALUES (?, ?, ?, '', 'از برنامه هفتگی باشگاه', ?, ?)`
    ).bind(toLocalDate(new Date(), tz), now, label, now, now).run();
    session = { id: Number(res.meta.last_row_id) };
  }
  const count = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt FROM workout_exercises WHERE session_id = ?"
  ).bind(session.id).first<{ cnt: number }>();
  const exRes = await env.DB.prepare(
    `INSERT INTO workout_exercises
     (session_id, order_index, exercise_name, sets, reps, weight, weight_unit, note, created_at, sets_json, muscle_group)
     VALUES (?, ?, ?, ?, ?, ?, 'kg', 'از برنامه هفتگی', ?, '[]', ?)`
  ).bind(
    session.id, count?.cnt ?? 0, item.exercise_name,
    body.sets ?? item.sets, body.reps ?? item.reps_min,
    body.weight ?? 0, now, item.day_key
  ).run();
  await env.DB.prepare(
    `UPDATE gym_plan_items SET status = 'done', workout_session_id = ?,
     workout_exercise_id = ?, updated_at = ? WHERE id = ?`
  ).bind(session.id, exRes.meta.last_row_id, now, id).run();
  const plan = await env.DB.prepare("SELECT week_start FROM gym_weekly_plans WHERE id = ?")
    .bind(item.plan_id).first<{ week_start: string }>();
  return {
    ok: true, id, already_done: false,
    workout_session_id: session.id,
    workout_exercise_id: exRes.meta.last_row_id,
    plan: plan ? await fetchPlan(env, plan.week_start) : null,
  };
}
