import { z } from "zod";
import type { Env } from "../types.ts";
import { normalizeQueryValue } from "../lib/digits.ts";
import { AppError, parseJsonSafe } from "../lib/errors.ts";
import {
  avg,
  circularMeanMinutes,
  circularStddevMinutes,
  epley1Rm,
  localMinutesOfDay,
  minutesToClock,
  readPhase13Settings,
  streaks,
  toKg,
  weekdayOf,
  writePhase13Settings,
  type Phase13Settings,
} from "../lib/phase13.ts";
import { addDaysToLocalDate, diffMinutes, isValidIsoDateString, nowIso, toLocalDate } from "../lib/time.ts";
import { round } from "../lib/tradeMath.ts";
import { isoDateTimeSchema, parseBody, parsePositiveIntId } from "../lib/validation.ts";
import { mapExerciseRow } from "./workout.ts";

/**
 * Phase 13 aggregate endpoints: dashboard (layout A data), charts,
 * global search, sleep/meal/gym/activity/medication stats, settings.
 * Query counts stay low: one grouped query per domain, Promise.all.
 */

function daysParam(request: Request, fallback = 30, max = 180): number {
  const raw = normalizeQueryValue(new URL(request.url).searchParams.get("days"));
  const n = raw === null ? fallback : Math.floor(Number(raw));
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), max) : fallback;
}

function dateRangeEnding(today: string, days: number): string[] {
  return Array.from({ length: days }, (_, i) => addDaysToLocalDate(today, i - days + 1));
}

// --- Settings ---
const clockSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const phase13PatchSchema = z
  .object({
    holidays: z
      .array(z.string().refine(isValidIsoDateString))
      .max(400)
      .optional(),
    weekend_days: z.array(z.number().int().min(0).max(6)).max(7).optional(),
    daily_loss_cap_usdt: z.number().positive().max(100_000_000).optional().nullable(),
    daily_loss_cap_enforce: z.boolean().optional(),
    fx: z
      .object({
        usd_irt: z.number().positive().max(10_000_000_000).optional().nullable(),
        usdt_irt: z.number().positive().max(10_000_000_000).optional().nullable(),
      })
      .strict()
      .optional(),
    reminders: z
      .object({
        enabled: z.boolean().optional(),
        task_due: z.boolean().optional(),
        medication: z.boolean().optional(),
        overdue_time: clockSchema.optional().nullable(),
        sleep_time: clockSchema.optional().nullable(),
        checkins: z
          .object(
            Object.fromEntries(
              ["post_sleep","pre_breakfast","post_breakfast","pre_lunch","post_lunch","pre_dinner","post_dinner","pre_sleep"].map(
                (slot) => [slot, z.object({ enabled: z.boolean().optional(), time: clockSchema.optional() }).strict().optional()]
              )
            ) as Record<string, z.ZodOptional<z.ZodObject<{ enabled: z.ZodOptional<z.ZodBoolean>; time: z.ZodOptional<typeof clockSchema> }>>>
          )
          .strict()
          .optional(),
        weekly_report: z
          .object({
            enabled: z.boolean().optional(),
            weekday: z.number().int().min(0).max(6).optional(),
            time: clockSchema.optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    dashboard: z
      .object({
        layout: z.string().trim().min(1).max(20).optional(),
        widgets: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
      })
      .strict()
      .optional(),
    sleep_target_minutes: z.number().int().min(120).max(960).optional(),
  })
  .strict();

export async function getPhase13Settings(env: Env) {
  return { ok: true, settings: await readPhase13Settings(env) };
}

export async function setPhase13Settings(request: Request, env: Env) {
  const patch = await parseBody(request, phase13PatchSchema);
  const settings = await writePhase13Settings(
    env,
    patch as Partial<Phase13Settings>
  );
  return { ok: true, settings };
}

// --- Sleep stats: efficiency / regularity / naps ---
export async function getSleepStats(request: Request, env: Env, tz: string) {
  const days = daysParam(request, 30);
  const today = toLocalDate(new Date(), tz);
  const from = addDaysToLocalDate(today, -days + 1);
  const [logs, awakenings, settings] = await Promise.all([
    env.DB.prepare(
      `SELECT pair_id, type, timestamp, local_date, duration_minutes, quality_score,
              energy_level, sleep_kind, latency_minutes, time_in_bed_minutes, wake_count
       FROM sleep_logs
       WHERE deleted_at IS NULL AND local_date >= ?
       ORDER BY timestamp ASC`
    )
      .bind(addDaysToLocalDate(from, -1))
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT s.pair_id, COALESCE(SUM(a.duration_minutes), 0) AS awake_min, COUNT(*) AS cnt
       FROM sleep_awakenings a JOIN sleep_logs s ON s.id = a.sleep_log_id
       WHERE s.deleted_at IS NULL AND s.local_date >= ?
       GROUP BY s.pair_id`
    )
      .bind(addDaysToLocalDate(from, -1))
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Record<string, unknown>[] })),
    readPhase13Settings(env),
  ]);
  const awakeByPair = new Map(
    awakenings.results.map((r) => [String(r.pair_id), Number(r.awake_min)])
  );
  const preByPair = new Map<string, Record<string, unknown>>();
  for (const r of logs.results) {
    if (r.type === "pre_sleep") preByPair.set(String(r.pair_id), r);
  }

  interface Night {
    date: string;
    duration: number | null;
    efficiency: number | null;
    bedMin: number | null;
    wakeMin: number | null;
    midpoint: number | null;
    quality: number | null;
  }
  const nights: Night[] = [];
  const naps: { date: string; duration: number | null }[] = [];
  for (const r of logs.results) {
    if (r.type !== "post_sleep" || String(r.local_date) < from) continue;
    const duration = r.duration_minutes != null ? Number(r.duration_minutes) : null;
    if (r.sleep_kind === "nap") {
      naps.push({ date: String(r.local_date), duration });
      continue;
    }
    const pre = preByPair.get(String(r.pair_id));
    const awake = awakeByPair.get(String(r.pair_id)) ?? 0;
    const tib =
      r.time_in_bed_minutes != null
        ? Number(r.time_in_bed_minutes)
        : duration !== null
          ? duration + Number(r.latency_minutes ?? 0) + awake
          : null;
    const bedMin = pre ? localMinutesOfDay(String(pre.timestamp), tz) : null;
    const wakeMin = localMinutesOfDay(String(r.timestamp), tz);
    let midpoint: number | null = null;
    if (bedMin !== null) {
      let span = wakeMin - bedMin;
      if (span < 0) span += 1440;
      midpoint = (bedMin + span / 2) % 1440;
    }
    nights.push({
      date: String(r.local_date),
      duration,
      efficiency:
        duration !== null && tib && tib > 0 ? round((duration / tib) * 100, 1) : null,
      bedMin,
      wakeMin,
      midpoint,
      quality: r.quality_score != null ? Number(r.quality_score) : null,
    });
  }

  const durations = nights.map((n) => n.duration).filter((v): v is number => v !== null);
  const bedMins = nights.map((n) => n.bedMin).filter((v): v is number => v !== null);
  const wakeMins = nights.map((n) => n.wakeMin).filter((v): v is number => v !== null);
  const midpoints = nights.map((n) => n.midpoint).filter((v): v is number => v !== null);
  const weekendMid = nights
    .filter((n) => settings.weekend_days.includes(weekdayOf(n.date)))
    .map((n) => n.midpoint)
    .filter((v): v is number => v !== null);
  const weekdayMid = nights
    .filter((n) => !settings.weekend_days.includes(weekdayOf(n.date)))
    .map((n) => n.midpoint)
    .filter((v): v is number => v !== null);
  const jetlag =
    weekendMid.length && weekdayMid.length
      ? round(
          Math.abs(
            ((circularMeanMinutes(weekendMid)! - circularMeanMinutes(weekdayMid)! + 720) %
              1440) -
              720
          ),
          0
        )
      : null;
  const target = settings.sleep_target_minutes;

  return {
    ok: true,
    range: { from, to: today, days },
    nights_count: nights.length,
    avg_duration_minutes: durations.length ? Math.round(avg(durations)!) : null,
    avg_efficiency_pct: (() => {
      const eff = nights.map((n) => n.efficiency).filter((v): v is number => v !== null);
      return eff.length ? round(avg(eff)!, 1) : null;
    })(),
    avg_quality: (() => {
      const q = nights.map((n) => n.quality).filter((v): v is number => v !== null);
      return q.length ? round(avg(q)!, 2) : null;
    })(),
    regularity: {
      bedtime_mean: minutesToClock(circularMeanMinutes(bedMins)),
      bedtime_stddev_minutes:
        circularStddevMinutes(bedMins) === null
          ? null
          : Math.round(circularStddevMinutes(bedMins)!),
      wake_mean: minutesToClock(circularMeanMinutes(wakeMins)),
      wake_stddev_minutes:
        circularStddevMinutes(wakeMins) === null
          ? null
          : Math.round(circularStddevMinutes(wakeMins)!),
      midpoint_mean: minutesToClock(circularMeanMinutes(midpoints)),
      midpoint_stddev_minutes:
        circularStddevMinutes(midpoints) === null
          ? null
          : Math.round(circularStddevMinutes(midpoints)!),
      social_jetlag_minutes: jetlag,
    },
    sleep_debt_minutes: durations.length
      ? Math.round(durations.reduce((a, d) => a + (target - d), 0))
      : null,
    target_minutes: target,
    naps: {
      count: naps.length,
      total_minutes: naps.reduce((a, n) => a + (n.duration ?? 0), 0),
      avg_minutes: naps.length
        ? Math.round(naps.reduce((a, n) => a + (n.duration ?? 0), 0) / naps.length)
        : null,
    },
    series: nights.map((n) => ({
      date: n.date,
      duration_minutes: n.duration,
      efficiency_pct: n.efficiency,
      quality: n.quality,
    })),
  };
}

// --- Meals: repeat + symptoms stats ---
const repeatMealSchema = z
  .object({
    timestamp: isoDateTimeSchema.optional(),
    meal_slot: z
      .enum(["breakfast", "lunch", "dinner", "snack", "pre_workout", "post_workout", "other"])
      .optional(),
  })
  .strict();

export async function repeatMeal(
  request: Request,
  env: Env,
  idRaw: string,
  tz: string
) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, repeatMealSchema).catch(() => ({
    timestamp: undefined,
    meal_slot: undefined,
  }));
  const source = await env.DB.prepare(
    "SELECT * FROM meal_logs WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!source) throw new AppError("لاگ غذا پیدا نشد", 404, "NOT_FOUND");
  const pair = await env.DB.prepare(
    "SELECT * FROM meal_logs WHERE pair_id = ? AND deleted_at IS NULL ORDER BY timestamp ASC"
  )
    .bind(source.pair_id)
    .all<Record<string, unknown>>();
  const rows = pair.results.length ? pair.results : [source];
  const now = nowIso();
  const baseTs = body.timestamp ?? now;
  const firstTs = Date.parse(String(rows[0]!.timestamp));
  const newPairId = crypto.randomUUID();
  const stmts = rows.map((r) => {
    const offset = Date.parse(String(r.timestamp)) - firstTs;
    const ts = new Date(Date.parse(baseTs) + offset).toISOString();
    return env.DB.prepare(
      `INSERT INTO meal_logs
        (pair_id, type, timestamp, local_date, meal_slot, meal_name, hunger_level, fullness_level,
         energy_level, quality_score, protein_g, carbs_g, fats_g, attention_level,
         distraction_level, satisfaction_level, intention, eating_speed, note,
         created_at, updated_at, symptoms_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      newPairId,
      r.type,
      ts,
      toLocalDate(ts, tz),
      body.meal_slot ?? r.meal_slot,
      r.meal_name,
      r.hunger_level,
      r.fullness_level,
      r.energy_level,
      r.quality_score,
      r.protein_g,
      r.carbs_g,
      r.fats_g,
      r.attention_level,
      r.distraction_level,
      r.satisfaction_level,
      r.intention,
      r.eating_speed,
      r.note,
      now,
      now,
      r.symptoms_json ?? "[]"
    );
  });
  const results = await env.DB.batch(stmts);
  return {
    ok: true,
    pair_id: newPairId,
    ids: results.map((r) => Number(r.meta.last_row_id)),
    meal_name: source.meal_name,
  };
}

export async function getMealStats(request: Request, env: Env, tz: string) {
  const days = daysParam(request, 30);
  const today = toLocalDate(new Date(), tz);
  const from = addDaysToLocalDate(today, -days + 1);
  const res = await env.DB.prepare(
    `SELECT local_date, meal_name, meal_slot, quality_score, fullness_level,
            protein_g, carbs_g, fats_g, symptoms_json, timestamp, id
     FROM meal_logs
     WHERE deleted_at IS NULL AND type = 'post_meal' AND local_date >= ?
     ORDER BY timestamp DESC`
  )
    .bind(from)
    .all<Record<string, unknown>>();
  const rows = res.results;
  const symptomCounts = new Map<string, number>();
  const symptomByMeal = new Map<string, Map<string, number>>();
  const frequent = new Map<
    string,
    { count: number; last_id: number; protein_g: unknown; meal_slot: unknown }
  >();
  const proteinByDay = new Map<string, number>();
  for (const r of rows) {
    const symptoms = parseJsonSafe<string[]>(r.symptoms_json as string, []);
    for (const sym of symptoms) {
      symptomCounts.set(sym, (symptomCounts.get(sym) ?? 0) + 1);
      const meal = String(r.meal_name || "—");
      if (!symptomByMeal.has(meal)) symptomByMeal.set(meal, new Map());
      const m = symptomByMeal.get(meal)!;
      m.set(sym, (m.get(sym) ?? 0) + 1);
    }
    const name = String(r.meal_name ?? "").trim();
    if (name) {
      const entry = frequent.get(name) ?? {
        count: 0,
        last_id: Number(r.id),
        protein_g: r.protein_g,
        meal_slot: r.meal_slot,
      };
      entry.count++;
      frequent.set(name, entry);
    }
    proteinByDay.set(
      String(r.local_date),
      (proteinByDay.get(String(r.local_date)) ?? 0) + Number(r.protein_g ?? 0)
    );
  }
  const proteinDays = [...proteinByDay.values()];
  return {
    ok: true,
    range: { from, to: today, days },
    meals_count: rows.length,
    avg_protein_g_per_day: proteinDays.length ? round(avg(proteinDays)!, 1) : null,
    avg_quality: (() => {
      const q = rows.map((r) => r.quality_score).filter((v): v is number => typeof v === "number");
      return q.length ? round(avg(q)!, 2) : null;
    })(),
    symptoms: [...symptomCounts.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count),
    symptoms_by_meal: [...symptomByMeal.entries()]
      .map(([meal_name, m]) => ({
        meal_name,
        symptoms: [...m.entries()]
          .map(([value, count]) => ({ value, count }))
          .sort((a, b) => b.count - a.count),
      }))
      .sort((a, b) => b.symptoms[0]!.count - a.symptoms[0]!.count)
      .slice(0, 15),
    frequent_meals: [...frequent.entries()]
      .map(([meal_name, v]) => ({ meal_name, ...v }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 15),
  };
}

// --- Gym: last time + stats (PR / e1RM / muscle volume / rest) ---
export async function getExerciseLastTime(request: Request, env: Env) {
  const name = new URL(request.url).searchParams.get("exercise_name")?.trim();
  if (!name) throw new AppError("exercise_name لازم است", 400, "VALIDATION_ERROR");
  const [last, pr] = await Promise.all([
    env.DB.prepare(
      `SELECT e.*, s.local_date, s.workout_type, s.check_in_time
       FROM workout_exercises e JOIN workout_sessions s ON s.id = e.session_id
       WHERE s.deleted_at IS NULL AND e.exercise_name = ?
       ORDER BY s.check_in_time DESC, e.id DESC LIMIT 1`
    )
      .bind(name)
      .first<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT e.* FROM workout_exercises e
       JOIN workout_sessions s ON s.id = e.session_id
       WHERE s.deleted_at IS NULL AND e.exercise_name = ?`
    )
      .bind(name)
      .all<Record<string, unknown>>(),
  ]);
  if (!last) return { ok: true, exercise_name: name, last: null, pr: null };
  let bestWeightKg = 0;
  let bestE1rm = 0;
  let bestVolume = 0;
  for (const row of pr.results) {
    const mapped = mapExerciseRow(row);
    const details = mapped.set_details;
    const weights = details.length
      ? details.map((d) => toKg(d.weight, d.weight_unit ?? String(row.weight_unit)))
      : [toKg(Number(row.weight), String(row.weight_unit))];
    bestWeightKg = Math.max(bestWeightKg, ...weights);
    bestE1rm = Math.max(bestE1rm, mapped.e1rm_kg);
    bestVolume = Math.max(bestVolume, mapped.volume_kg);
  }
  const mappedLast = mapExerciseRow(last);
  const allCompleted =
    mappedLast.set_details.length > 0 &&
    mappedLast.set_details.every((d) => d.completed !== false);
  const lastRpe = last.rpe != null ? Number(last.rpe) : null;
  return {
    ok: true,
    exercise_name: name,
    last: {
      ...mappedLast,
      local_date: last.local_date,
      workout_type: last.workout_type,
    },
    pr: {
      best_weight_kg: round(bestWeightKg, 1),
      best_e1rm_kg: round(bestE1rm, 1),
      best_volume_kg: round(bestVolume, 1),
      sessions_count: pr.results.length,
    },
    suggested_next_weight_kg:
      allCompleted && (lastRpe === null || lastRpe <= 8)
        ? round(toKg(Number(last.weight), String(last.weight_unit)) + 2.5, 1)
        : round(toKg(Number(last.weight), String(last.weight_unit)), 1),
  };
}

export async function getWorkoutStats(request: Request, env: Env, tz: string) {
  const days = daysParam(request, 28, 365);
  const today = toLocalDate(new Date(), tz);
  const from = addDaysToLocalDate(today, -days + 1);
  const [exercises, lists] = await Promise.all([
    env.DB.prepare(
      `SELECT e.*, s.local_date
       FROM workout_exercises e JOIN workout_sessions s ON s.id = e.session_id
       WHERE s.deleted_at IS NULL AND s.local_date >= ?
       ORDER BY s.local_date ASC`
    )
      .bind(from)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT kind, value, meta_json FROM app_lists
       WHERE kind IN ('exercise_push', 'exercise_pull', 'exercise_legs')`
    )
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Record<string, unknown>[] })),
  ]);
  const muscleByName = new Map<string, string>();
  for (const l of lists.results) {
    const meta = parseJsonSafe<Record<string, unknown>>(l.meta_json as string, {});
    muscleByName.set(
      String(l.value),
      typeof meta.muscle_group === "string" && meta.muscle_group
        ? meta.muscle_group
        : String(l.kind).replace("exercise_", "")
    );
  }

  const byExercise = new Map<
    string,
    { sessions: Set<string>; best_weight_kg: number; best_e1rm_kg: number; volume_kg: number; last_date: string }
  >();
  const muscleVolume = new Map<string, { volume_kg: number; sets: number }>();
  const weekly = new Map<string, number>();
  const rests: number[] = [];
  let totalSets = 0;
  for (const row of exercises.results) {
    const mapped = mapExerciseRow(row);
    const name = String(row.exercise_name);
    const entry = byExercise.get(name) ?? {
      sessions: new Set<string>(),
      best_weight_kg: 0,
      best_e1rm_kg: 0,
      volume_kg: 0,
      last_date: String(row.local_date),
    };
    entry.sessions.add(String(row.local_date));
    entry.best_weight_kg = Math.max(
      entry.best_weight_kg,
      toKg(Number(row.weight), String(row.weight_unit))
    );
    entry.best_e1rm_kg = Math.max(entry.best_e1rm_kg, mapped.e1rm_kg);
    entry.volume_kg += mapped.volume_kg;
    entry.last_date = String(row.local_date);
    byExercise.set(name, entry);

    const muscle =
      String(row.muscle_group ?? "") || muscleByName.get(name) || "other";
    const mv = muscleVolume.get(muscle) ?? { volume_kg: 0, sets: 0 };
    mv.volume_kg += mapped.volume_kg;
    mv.sets += Number(row.sets ?? 0);
    muscleVolume.set(muscle, mv);
    totalSets += Number(row.sets ?? 0);
    if (row.rest_sec != null) rests.push(Number(row.rest_sec));
    for (const d of mapped.set_details) {
      if (d.rest_sec != null) rests.push(d.rest_sec);
    }
    const weekStart = addDaysToLocalDate(
      String(row.local_date),
      -((weekdayOf(String(row.local_date)) + 1) % 7)
    );
    weekly.set(weekStart, (weekly.get(weekStart) ?? 0) + mapped.volume_kg);
  }

  return {
    ok: true,
    range: { from, to: today, days },
    total_sets: totalSets,
    avg_rest_sec: rests.length ? Math.round(avg(rests)!) : null,
    exercises: [...byExercise.entries()]
      .map(([exercise_name, v]) => ({
        exercise_name,
        sessions: v.sessions.size,
        best_weight_kg: round(v.best_weight_kg, 1),
        best_e1rm_kg: round(v.best_e1rm_kg, 1),
        volume_kg: round(v.volume_kg, 1),
        last_date: v.last_date,
      }))
      .sort((a, b) => b.volume_kg - a.volume_kg),
    muscle_volume: [...muscleVolume.entries()]
      .map(([muscle_group, v]) => ({
        muscle_group,
        volume_kg: round(v.volume_kg, 1),
        sets: v.sets,
      }))
      .sort((a, b) => b.volume_kg - a.volume_kg),
    weekly_volume: [...weekly.entries()]
      .map(([week_start, volume_kg]) => ({ week_start, volume_kg: round(volume_kg, 1) }))
      .sort((a, b) => (a.week_start < b.week_start ? -1 : 1)),
  };
}

// --- Activity: timer + weekly category + habit streaks ---
const timerStartSchema = z
  .object({
    title: z.string().trim().min(1).max(150),
    category: z.string().trim().max(80).default(""),
    is_habit: z.boolean().default(false),
    note: z.string().max(1000).default(""),
    timestamp: isoDateTimeSchema.optional(),
  })
  .strict();

export async function startActivityTimer(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, timerStartSchema);
  const active = await env.DB.prepare(
    `SELECT id, title, started_at FROM activity_logs
     WHERE deleted_at IS NULL AND started_at IS NOT NULL AND ended_at IS NULL
     ORDER BY id DESC LIMIT 1`
  ).first<Record<string, unknown>>();
  if (active) {
    throw new AppError(
      `تایمر «${active.title}» هنوز در حال اجراست`,
      409,
      "TIMER_ALREADY_RUNNING"
    );
  }
  const now = nowIso();
  const ts = body.timestamp ?? now;
  const res = await env.DB.prepare(
    `INSERT INTO activity_logs
      (local_date, timestamp, title, category, duration_minutes, note, created_at,
       started_at, ended_at, is_habit)
     VALUES (?, ?, ?, ?, NULL, ?, ?, ?, NULL, ?)`
  )
    .bind(
      toLocalDate(ts, tz),
      ts,
      body.title,
      body.category,
      body.note,
      now,
      ts,
      body.is_habit ? 1 : 0
    )
    .run();
  return { ok: true, id: res.meta.last_row_id, started_at: ts };
}

export async function getActiveTimer(env: Env) {
  const row = await env.DB.prepare(
    `SELECT * FROM activity_logs
     WHERE deleted_at IS NULL AND started_at IS NOT NULL AND ended_at IS NULL
     ORDER BY id DESC LIMIT 1`
  ).first<Record<string, unknown>>();
  if (!row) return { ok: true, timer: null };
  return {
    ok: true,
    timer: {
      ...row,
      is_habit: Boolean(row.is_habit),
      elapsed_minutes: Math.max(
        0,
        Math.round((Date.now() - Date.parse(String(row.started_at))) / 60000)
      ),
    },
  };
}

const timerStopSchema = z
  .object({ timestamp: isoDateTimeSchema.optional() })
  .strict();

export async function stopActivityTimer(
  request: Request,
  env: Env,
  idRaw: string
) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, timerStopSchema).catch(() => ({
    timestamp: undefined,
  }));
  const row = await env.DB.prepare(
    "SELECT * FROM activity_logs WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!row) throw new AppError("فعالیت پیدا نشد", 404, "NOT_FOUND");
  if (!row.started_at || row.ended_at) {
    throw new AppError("این تایمر در حال اجرا نیست", 409, "TIMER_NOT_RUNNING");
  }
  const endedAt = body.timestamp ?? nowIso();
  const duration = Math.max(
    0,
    Math.round((Date.parse(endedAt) - Date.parse(String(row.started_at))) / 60000)
  );
  await env.DB.prepare(
    "UPDATE activity_logs SET ended_at = ?, duration_minutes = ? WHERE id = ?"
  )
    .bind(endedAt, duration, id)
    .run();
  return { ok: true, id, ended_at: endedAt, duration_minutes: duration };
}

export async function getActivityStats(request: Request, env: Env, tz: string) {
  const days = daysParam(request, 28, 365);
  const today = toLocalDate(new Date(), tz);
  const from = addDaysToLocalDate(today, -days + 1);
  const weekStart = addDaysToLocalDate(today, -((weekdayOf(today) + 1) % 7));
  const res = await env.DB.prepare(
    `SELECT local_date, title, category, duration_minutes, is_habit
     FROM activity_logs
     WHERE deleted_at IS NULL AND local_date >= ?`
  )
    .bind(from)
    .all<Record<string, unknown>>();

  const weeklyCategory = new Map<string, { minutes: number; count: number }>();
  const daily = new Map<string, number>();
  const habitDates = new Map<string, Set<string>>();
  for (const r of res.results) {
    const minutes = Number(r.duration_minutes ?? 0);
    daily.set(String(r.local_date), (daily.get(String(r.local_date)) ?? 0) + minutes);
    if (String(r.local_date) >= weekStart) {
      const cat = String(r.category || r.title || "—");
      const entry = weeklyCategory.get(cat) ?? { minutes: 0, count: 0 };
      entry.minutes += minutes;
      entry.count++;
      weeklyCategory.set(cat, entry);
    }
    if (Number(r.is_habit) === 1) {
      const title = String(r.title);
      if (!habitDates.has(title)) habitDates.set(title, new Set());
      habitDates.get(title)!.add(String(r.local_date));
    }
  }
  return {
    ok: true,
    range: { from, to: today, days },
    week_start: weekStart,
    weekly_by_category: [...weeklyCategory.entries()]
      .map(([category, v]) => ({ category, ...v }))
      .sort((a, b) => b.minutes - a.minutes),
    daily_minutes: dateRangeEnding(today, Math.min(days, 31)).map((date) => ({
      date,
      minutes: daily.get(date) ?? 0,
    })),
    habits: [...habitDates.entries()]
      .map(([title, dates]) => ({
        title,
        ...streaks(dates, today),
        days_done: dates.size,
        done_today: dates.has(today),
      }))
      .sort((a, b) => b.current - a.current),
  };
}

// --- Medication schedule / adherence / inventory ---
export interface MedicationItem {
  kind: string;
  name: string;
  times: string[];
  weekdays: number[];
  daily_target: number | null;
  dose: number | null;
  unit: string;
  inventory_count: number | null;
  low_stock_threshold: number | null;
  low_stock: boolean;
  reminder_enabled: boolean;
  reminder_minutes_before: number;
}

export async function medicationItems(env: Env): Promise<MedicationItem[]> {
  const res = await env.DB.prepare(
    `SELECT kind, value, meta_json FROM app_lists
     WHERE is_active = 1 AND kind IN ('pill', 'supplement')
     ORDER BY kind, sort_order, id`
  )
    .all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Record<string, unknown>[] }));
  return res.results.map((r) => {
    const meta = parseJsonSafe<Record<string, unknown>>(r.meta_json as string, {});
    const inventory =
      typeof meta.inventory_count === "number" ? meta.inventory_count
      : typeof meta.inventory === "number" ? meta.inventory : null;
    const threshold =
      typeof meta.low_stock_threshold === "number" ? meta.low_stock_threshold
      : typeof meta.inventory_low === "number" ? meta.inventory_low : null;
    return {
      kind: String(r.kind),
      name: String(r.value),
      times: (Array.isArray(meta.times) ? (meta.times as string[])
        : Array.isArray(meta.schedule_times) ? (meta.schedule_times as string[]) : [])
        .filter((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)),
      weekdays: Array.isArray(meta.weekdays)
        ? (meta.weekdays as number[]).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
        : [],
      daily_target: typeof meta.daily_target === "number" ? meta.daily_target : null,
      dose: typeof meta.dose === "number" ? meta.dose : null,
      unit: typeof meta.unit === "string" ? meta.unit : "",
      inventory_count: inventory,
      low_stock_threshold: threshold,
      low_stock: inventory !== null && inventory <= (threshold ?? 0),
      reminder_enabled: meta.reminder_enabled !== false && meta.reminder !== false,
      reminder_minutes_before:
        typeof meta.reminder_minutes_before === "number" ? meta.reminder_minutes_before : 0,
    };
  });
}

function scheduledDoses(item: MedicationItem, from: string, to: string): number {
  let total = 0;
  for (let d = from; d <= to; d = addDaysToLocalDate(d, 1)) {
    if (item.weekdays.length && !item.weekdays.includes(weekdayOf(d))) continue;
    total += item.times.length || item.daily_target || 0;
  }
  return total;
}

export async function getMedicationAdherence(request: Request, env: Env, tz: string) {
  const days = daysParam(request, 7, 90);
  const today = toLocalDate(new Date(), tz);
  const from = addDaysToLocalDate(today, -days + 1);
  const [items, logs] = await Promise.all([
    medicationItems(env),
    env.DB.prepare(
      `SELECT kind, name, local_date, status, scheduled_time, timestamp
       FROM wellness_logs
       WHERE deleted_at IS NULL AND kind IN ('pill', 'supplement') AND local_date >= ?`
    )
      .bind(from)
      .all<Record<string, unknown>>(),
  ]);
  return {
    ok: true,
    range: { from, to: today, days },
    items: items.map((item) => {
      const mine = logs.results.filter(
        (l) => l.kind === item.kind && l.name === item.name
      );
      const taken = mine.filter((l) => l.status === "taken").length;
      const skipped = mine.filter((l) => l.status === "skipped").length;
      const scheduled = scheduledDoses(item, from, today);
      const todayLogs = mine.filter((l) => l.local_date === today);
      const todaySchedule = item.times.map((time) => ({
        time,
        status:
          todayLogs.find((l) => l.scheduled_time === time)?.status ??
          (todayLogs.some((l) => l.status === "taken" && !l.scheduled_time)
            ? "taken"
            : "pending"),
      }));
      const nextDue = todaySchedule.find((s) => s.status === "pending")?.time ?? null;
      return {
        ...item,
        scheduled_doses: scheduled,
        taken,
        skipped,
        adherence_pct:
          scheduled > 0 ? round(Math.min(100, (taken / scheduled) * 100), 1) : null,
        today_schedule: todaySchedule,
        taken_today: todayLogs.filter((l) => l.status === "taken").length,
        next_due_time: nextDue,
      };
    }),
  };
}

// --- Dashboard aggregate (layout A) ---
export async function getDashboard(env: Env, tz: string) {
  const today = toLocalDate(new Date(), tz);
  const weekStart = addDaysToLocalDate(today, -((weekdayOf(today) + 1) % 7));
  const monthStart = `${today.slice(0, 8)}01`;
  const settings = await readPhase13Settings(env);

  const [
    tasksAgg,
    overdue,
    lastSleep,
    mealsToday,
    workoutAgg,
    activeWorkout,
    wellnessToday,
    activityToday,
    activeTimer,
    financeMonth,
    tradingAgg,
    pnlToday,
    habits,
  ] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN is_done = 1 THEN 1 ELSE 0 END) AS done,
              SUM(CASE WHEN is_done = 0 AND priority IN ('high','critical') THEN 1 ELSE 0 END) AS high_pending
       FROM daily_tasks
       WHERE local_date = ? AND deleted_at IS NULL AND is_template = 0`
    )
      .bind(today)
      .first<Record<string, number>>(),
    env.DB.prepare(
      `SELECT id, title, local_date, priority, due_time,
              COUNT(*) OVER () AS total_overdue
       FROM daily_tasks
       WHERE deleted_at IS NULL AND is_template = 0 AND is_done = 0 AND local_date < ?
       ORDER BY local_date ASC LIMIT 10`
    )
      .bind(today)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT timestamp, local_date, duration_minutes, quality_score, energy_level,
              sleep_kind, latency_minutes, time_in_bed_minutes
       FROM sleep_logs
       WHERE deleted_at IS NULL AND type = 'post_sleep' AND sleep_kind = 'night'
       ORDER BY timestamp DESC LIMIT 1`
    ).first<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS meals, COALESCE(SUM(protein_g), 0) AS protein_g
       FROM meal_logs
       WHERE deleted_at IS NULL AND type = 'post_meal' AND local_date = ?`
    )
      .bind(today)
      .first<Record<string, number>>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS sessions FROM workout_sessions
       WHERE deleted_at IS NULL AND local_date >= ?`
    )
      .bind(weekStart)
      .first<{ sessions: number }>(),
    env.DB.prepare(
      `SELECT id, check_in_time, workout_type FROM workout_sessions
       WHERE check_out_time IS NULL AND deleted_at IS NULL ORDER BY id DESC LIMIT 1`
    ).first<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT kind, COUNT(*) AS cnt FROM wellness_logs
       WHERE deleted_at IS NULL AND local_date = ? AND status = 'taken'
       GROUP BY kind`
    )
      .bind(today)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT COALESCE(SUM(duration_minutes), 0) AS minutes, COUNT(*) AS cnt
       FROM activity_logs WHERE deleted_at IS NULL AND local_date = ?`
    )
      .bind(today)
      .first<Record<string, number>>(),
    env.DB.prepare(
      `SELECT id, title, category, started_at FROM activity_logs
       WHERE deleted_at IS NULL AND started_at IS NOT NULL AND ended_at IS NULL
       ORDER BY id DESC LIMIT 1`
    ).first<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT currency, kind, SUM(amount_minor) AS total_minor FROM finance_logs
       WHERE deleted_at IS NULL AND is_template = 0 AND is_transfer = 0 AND local_date >= ?
       GROUP BY currency, kind`
    )
      .bind(monthStart)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT SUM(CASE WHEN status IN ('open','partial') THEN 1 ELSE 0 END) AS open_count,
              COUNT(*) AS total
       FROM trades WHERE deleted_at IS NULL`
    ).first<Record<string, number>>(),
    env.DB.prepare(
      `SELECT COALESCE(SUM(e.net_pnl_usdt), 0) AS pnl, COUNT(*) AS exits
       FROM trade_exits e JOIN trades t ON t.id = e.trade_id
       WHERE t.deleted_at IS NULL AND e.exit_local_date = ?`
    )
      .bind(today)
      .first<Record<string, number>>(),
    env.DB.prepare(
      `SELECT title, local_date FROM activity_logs
       WHERE deleted_at IS NULL AND is_habit = 1 AND local_date >= ?`
    )
      .bind(addDaysToLocalDate(today, -90))
      .all<Record<string, unknown>>(),
  ]);

  const meds = await medicationItems(env);
  const habitDates = new Map<string, Set<string>>();
  for (const h of habits.results) {
    if (!habitDates.has(String(h.title))) habitDates.set(String(h.title), new Set());
    habitDates.get(String(h.title))!.add(String(h.local_date));
  }
  const sleepEfficiency =
    lastSleep?.duration_minutes != null
      ? (() => {
          const tib =
            lastSleep.time_in_bed_minutes != null
              ? Number(lastSleep.time_in_bed_minutes)
              : Number(lastSleep.duration_minutes) +
                Number(lastSleep.latency_minutes ?? 0);
          return tib > 0
            ? round((Number(lastSleep.duration_minutes) / tib) * 100, 1)
            : null;
        })()
      : null;
  const cap = settings.daily_loss_cap_usdt;
  const pnl = round(Number(pnlToday?.pnl ?? 0), 4);

  return {
    ok: true,
    date: today,
    layout: settings.dashboard.layout,
    widgets: settings.dashboard.widgets,
    tasks: {
      total: Number(tasksAgg?.total ?? 0),
      done: Number(tasksAgg?.done ?? 0),
      high_pending: Number(tasksAgg?.high_pending ?? 0),
      overdue_count: Number(overdue.results[0]?.total_overdue ?? 0),
      overdue: overdue.results,
    },
    sleep: lastSleep
      ? { ...lastSleep, efficiency_pct: sleepEfficiency }
      : null,
    meals_today: {
      meals: Number(mealsToday?.meals ?? 0),
      protein_g: round(Number(mealsToday?.protein_g ?? 0), 1),
    },
    workout: {
      sessions_this_week: Number(workoutAgg?.sessions ?? 0),
      active: activeWorkout,
    },
    wellness_today: Object.fromEntries(
      wellnessToday.results.map((r) => [String(r.kind), Number(r.cnt)])
    ),
    medication: meds.map((m) => ({
      kind: m.kind,
      name: m.name,
      times: m.times,
      inventory_count: m.inventory_count,
      low_stock: m.low_stock,
    })),
    activity_today: {
      minutes: Number(activityToday?.minutes ?? 0),
      count: Number(activityToday?.cnt ?? 0),
      active_timer: activeTimer
        ? {
            ...activeTimer,
            elapsed_minutes: Math.max(
              0,
              Math.round(
                (Date.now() - Date.parse(String(activeTimer.started_at))) / 60000
              )
            ),
          }
        : null,
    },
    habits: [...habitDates.entries()].map(([title, dates]) => ({
      title,
      current_streak: streaks(dates, today).current,
      done_today: dates.has(today),
    })),
    finance_month: financeMonth.results.map((r) => ({
      currency: r.currency,
      kind: r.kind,
      total:
        r.currency === "IRT"
          ? Number(r.total_minor)
          : round(Number(r.total_minor) / 100, 2),
    })),
    trading: {
      open_positions: Number(tradingAgg?.open_count ?? 0),
      pnl_today_usdt: pnl,
      exits_today: Number(pnlToday?.exits ?? 0),
      daily_loss_cap_usdt: cap,
      daily_loss_breached: cap !== null && pnl <= -cap,
    },
  };
}

// --- Charts data ---
export async function getCharts(request: Request, env: Env, tz: string) {
  const days = daysParam(request, 30);
  const today = toLocalDate(new Date(), tz);
  const from = addDaysToLocalDate(today, -days + 1);
  const dates = dateRangeEnding(today, days);

  const [tasks, sleep, meals, workouts, activity, finance, exits, wellness] =
    await Promise.all([
      env.DB.prepare(
        `SELECT local_date AS date, COUNT(*) AS total,
                SUM(CASE WHEN is_done = 1 THEN 1 ELSE 0 END) AS done
         FROM daily_tasks
         WHERE deleted_at IS NULL AND is_template = 0 AND local_date >= ?
         GROUP BY local_date`
      )
        .bind(from)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        `SELECT local_date AS date, AVG(duration_minutes) AS duration,
                AVG(quality_score) AS quality
         FROM sleep_logs
         WHERE deleted_at IS NULL AND type = 'post_sleep' AND sleep_kind = 'night'
           AND local_date >= ?
         GROUP BY local_date`
      )
        .bind(from)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        `SELECT local_date AS date, COALESCE(SUM(protein_g), 0) AS protein_g,
                COUNT(*) AS meals
         FROM meal_logs
         WHERE deleted_at IS NULL AND type = 'post_meal' AND local_date >= ?
         GROUP BY local_date`
      )
        .bind(from)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        `SELECT s.local_date AS date,
                COALESCE(SUM(e.sets * e.reps * e.weight *
                  CASE WHEN e.weight_unit = 'lb' THEN 0.45359237 ELSE 1 END), 0) AS volume_kg,
                COUNT(DISTINCT s.id) AS sessions
         FROM workout_sessions s
         LEFT JOIN workout_exercises e ON e.session_id = s.id
         WHERE s.deleted_at IS NULL AND s.local_date >= ?
         GROUP BY s.local_date`
      )
        .bind(from)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        `SELECT local_date AS date, COALESCE(SUM(duration_minutes), 0) AS minutes
         FROM activity_logs
         WHERE deleted_at IS NULL AND local_date >= ?
         GROUP BY local_date`
      )
        .bind(from)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        `SELECT local_date AS date, currency, kind, SUM(amount_minor) AS total_minor
         FROM finance_logs
         WHERE deleted_at IS NULL AND is_template = 0 AND is_transfer = 0 AND local_date >= ?
         GROUP BY local_date, currency, kind`
      )
        .bind(from)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        `SELECT e.exit_local_date AS date, SUM(e.net_pnl_usdt) AS pnl
         FROM trade_exits e JOIN trades t ON t.id = e.trade_id
         WHERE t.deleted_at IS NULL AND e.exit_local_date >= ?
         GROUP BY e.exit_local_date`
      )
        .bind(from)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        `SELECT local_date AS date, COUNT(*) AS taken FROM wellness_logs
         WHERE deleted_at IS NULL AND status = 'taken'
           AND kind IN ('pill', 'supplement') AND local_date >= ?
         GROUP BY local_date`
      )
        .bind(from)
        .all<Record<string, unknown>>(),
    ]);

  const byDate = (rows: Record<string, unknown>[]) =>
    new Map(rows.map((r) => [String(r.date), r]));
  const taskMap = byDate(tasks.results);
  const sleepMap = byDate(sleep.results);
  const mealMap = byDate(meals.results);
  const workoutMap = byDate(workouts.results);
  const activityMap = byDate(activity.results);
  const exitMap = byDate(exits.results);
  const wellnessMap = byDate(wellness.results);
  const financeMap = new Map<string, Record<string, number>>();
  for (const r of finance.results) {
    const key = String(r.date);
    if (!financeMap.has(key)) financeMap.set(key, {});
    const total =
      r.currency === "IRT" ? Number(r.total_minor) : Number(r.total_minor) / 100;
    financeMap.get(key)![`${r.currency}_${r.kind}`] = round(total, 2);
  }

  let cumulativePnl = 0;
  const series = dates.map((date) => {
    const pnl = round(Number(exitMap.get(date)?.pnl ?? 0), 4);
    cumulativePnl = round(cumulativePnl + pnl, 4);
    const task = taskMap.get(date);
    return {
      date,
      tasks_total: Number(task?.total ?? 0),
      tasks_done: Number(task?.done ?? 0),
      tasks_completion_pct:
        task && Number(task.total) > 0
          ? round((Number(task.done) / Number(task.total)) * 100, 1)
          : null,
      sleep_duration_minutes:
        sleepMap.get(date)?.duration != null
          ? Math.round(Number(sleepMap.get(date)!.duration))
          : null,
      sleep_quality:
        sleepMap.get(date)?.quality != null
          ? round(Number(sleepMap.get(date)!.quality), 2)
          : null,
      protein_g: round(Number(mealMap.get(date)?.protein_g ?? 0), 1),
      meals: Number(mealMap.get(date)?.meals ?? 0),
      workout_volume_kg: round(Number(workoutMap.get(date)?.volume_kg ?? 0), 1),
      workout_sessions: Number(workoutMap.get(date)?.sessions ?? 0),
      activity_minutes: Number(activityMap.get(date)?.minutes ?? 0),
      finance: financeMap.get(date) ?? {},
      trade_pnl_usdt: pnl,
      trade_cumulative_pnl_usdt: cumulativePnl,
      medication_taken: Number(wellnessMap.get(date)?.taken ?? 0),
    };
  });
  return { ok: true, range: { from, to: today, days }, series };
}

// --- Global search ---
export async function globalSearch(request: Request, env: Env) {
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") ?? "").trim();
  if (q.length < 2) {
    throw new AppError("عبارت جستجو حداقل ۲ حرف باشد", 400, "VALIDATION_ERROR");
  }
  const limitRaw = normalizeQueryValue(url.searchParams.get("limit"));
  const limit = Math.min(Math.max(Math.floor(Number(limitRaw)) || 20, 1), 50);
  const like = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
  // One UNION query across domains (free-tier friendly), newest first.
  const res = await env.DB.prepare(
    `SELECT * FROM (
       SELECT 'task' AS type, id, title, note AS snippet, local_date AS date, created_at AS at
         FROM daily_tasks WHERE deleted_at IS NULL AND is_template = 0
           AND (title LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\')
       UNION ALL
       SELECT 'meal', id, meal_name, note, local_date, timestamp
         FROM meal_logs WHERE deleted_at IS NULL
           AND (meal_name LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\')
       UNION ALL
       SELECT 'sleep', id, dream_text, note, local_date, timestamp
         FROM sleep_logs WHERE deleted_at IS NULL
           AND (dream_text LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\')
       UNION ALL
       SELECT 'workout', s.id, s.workout_type, s.note, s.local_date, s.check_in_time
         FROM workout_sessions s WHERE s.deleted_at IS NULL
           AND (s.workout_type LIKE ? ESCAPE '\\' OR s.note LIKE ? ESCAPE '\\'
                OR EXISTS (SELECT 1 FROM workout_exercises e
                           WHERE e.session_id = s.id AND e.exercise_name LIKE ? ESCAPE '\\'))
       UNION ALL
       SELECT 'trade', id, symbol, memo, entry_local_date, entry_at
         FROM trades WHERE deleted_at IS NULL
           AND (symbol LIKE ? ESCAPE '\\' OR memo LIKE ? ESCAPE '\\'
                OR lesson LIKE ? ESCAPE '\\' OR strategy LIKE ? ESCAPE '\\')
       UNION ALL
       SELECT 'journal', id, title, body, local_date, timestamp
         FROM trading_journal_entries WHERE deleted_at IS NULL
           AND (title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\' OR symbol LIKE ? ESCAPE '\\')
       UNION ALL
       SELECT 'finance', id, category, note, local_date, timestamp
         FROM finance_logs WHERE deleted_at IS NULL AND is_template = 0
           AND (category LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\')
       UNION ALL
       SELECT 'activity', id, title, note, local_date, timestamp
         FROM activity_logs WHERE deleted_at IS NULL
           AND (title LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\')
       UNION ALL
       SELECT 'wellness', id, name, note, local_date, timestamp
         FROM wellness_logs WHERE deleted_at IS NULL
           AND (name LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\')
     )
     ORDER BY at DESC LIMIT ?`
  )
    .bind(...Array(22).fill(like), limit)
    .all<Record<string, unknown>>();
  const items = res.results.map((r) => ({
    type: r.type,
    id: r.id,
    title: r.title,
    snippet: String(r.snippet ?? "").slice(0, 200),
    date: r.date,
  }));
  const grouped: Record<string, typeof items> = {};
  for (const item of items) (grouped[String(item.type)] ??= []).push(item);
  return { ok: true, query: q, items, grouped };
}

// --- Frontend aliases ---
/**
 * POST /api/sleep/nap — phase 15: a nap has a clock, not just a length.
 * Preferred: {started_at, ended_at} (duration derived). Legacy
 * {duration_minutes, timestamp?} still works: timestamp is the end,
 * start = end − duration. If both are sent they must agree (±1 min).
 */
export async function createNap(request: Request, env: Env, tz: string) {
  const body = await parseBody(
    request,
    z
      .object({
        duration_minutes: z.number().int().min(1).max(720).optional(),
        started_at: isoDateTimeSchema.optional(),
        ended_at: isoDateTimeSchema.optional(),
        timestamp: isoDateTimeSchema.optional(),
        note: z.string().max(500).default(""),
      })
      .strict()
      .refine((b) => b.duration_minutes !== undefined || (b.started_at && b.ended_at), {
        message: "ساعت شروع و پایان چرت، یا مدت آن، لازم است",
      })
  );
  const now = nowIso();
  let startedAt: string;
  let endedAt: string;
  let duration: number;
  if (body.started_at && body.ended_at) {
    const diff = diffMinutes(body.started_at, body.ended_at);
    if (diff === null || diff < 1 || diff > 720) {
      throw new AppError("ساعت پایان چرت باید بعد از شروع و حداکثر ۱۲ ساعت بعد باشد", 400, "VALIDATION_ERROR");
    }
    if (body.duration_minutes !== undefined && Math.abs(body.duration_minutes - diff) > 1) {
      throw new AppError("مدت چرت با ساعت شروع و پایان نمی‌خواند", 400, "VALIDATION_ERROR");
    }
    startedAt = body.started_at;
    endedAt = body.ended_at;
    duration = diff;
  } else {
    endedAt = body.ended_at ?? body.timestamp ?? now;
    duration = body.duration_minutes!;
    startedAt = new Date(Date.parse(endedAt) - duration * 60_000).toISOString();
  }
  const res = await env.DB.prepare(
    `INSERT INTO sleep_logs
      (pair_id, type, timestamp, local_date, duration_minutes, note,
       sleep_kind, started_at, ended_at, created_at, updated_at)
     VALUES (?, 'post_sleep', ?, ?, ?, ?, 'nap', ?, ?, ?, ?)`
  )
    .bind(
      crypto.randomUUID(), endedAt, toLocalDate(endedAt, tz), duration, body.note,
      startedAt, endedAt, now, now
    )
    .run();
  return {
    ok: true, id: res.meta.last_row_id, sleep_kind: "nap",
    started_at: startedAt, ended_at: endedAt, duration_minutes: duration,
  };
}

/** GET /api/workouts/exercises?limit=200 — exercise history, newest last. */
export async function listExerciseHistory(request: Request, env: Env) {
  const raw = normalizeQueryValue(new URL(request.url).searchParams.get("limit"));
  const limit = Math.min(Math.max(Math.floor(Number(raw)) || 200, 1), 500);
  const res = await env.DB.prepare(
    `SELECT e.*, s.local_date, s.workout_type
     FROM workout_exercises e JOIN workout_sessions s ON s.id = e.session_id
     WHERE s.deleted_at IS NULL
     ORDER BY s.check_in_time DESC, e.id DESC LIMIT ?`
  )
    .bind(limit)
    .all<Record<string, unknown>>();
  return {
    ok: true,
    items: res.results.reverse().map((r) => mapExerciseRow(r)),
  };
}

/** GET /api/reports/charts — chart-shaped alias of /api/charts. */
export async function getReportsCharts(request: Request, env: Env, tz: string) {
  const charts = await getCharts(request, env, tz);
  return {
    ...charts,
    sleep: charts.series.map((s) => ({
      date: s.date,
      value:
        s.sleep_duration_minutes === null
          ? null
          : Math.round((s.sleep_duration_minutes / 60) * 10) / 10,
    })),
    equity: charts.series.map((s) => ({
      date: s.date,
      value: s.trade_cumulative_pnl_usdt,
    })),
    spending: charts.series.map((s) => ({
      date: s.date,
      value: (s.finance as Record<string, number>).IRT_expense ?? 0,
    })),
  };
}
