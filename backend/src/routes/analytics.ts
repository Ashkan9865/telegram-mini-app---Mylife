import type { Currency, Env } from "../types.ts";
import { AppError, parseJsonSafe } from "../lib/errors.ts";
import { addDaysToLocalDate, isValidIsoDateString, toLocalDate } from "../lib/time.ts";
import { round } from "../lib/tradeMath.ts";
import {
  DEFAULT_AI_DATA_LEVEL,
  dateRange,
  mealTags,
  parseAiDataLevel,
  sleepNightDates,
  tagsFromText,
  type AiDataLevel,
  type MealTagInput,
  type SleepRowLike,
} from "../lib/aiData.ts";

/** Hard range cap for digests/AI analysis (matches aiAnalyzeRequestSchema). */
export const MAX_DIGEST_DAYS = 180;

export async function getTodaySummary(env: Env, tz: string) {
  const today = toLocalDate(new Date(), tz);
  const weekStart = addDaysToLocalDate(today, -6);

  const [tasksAgg, lastSleep, lastMeal, activeWorkout, financeToday, tradesToday, lastBackup] =
    await Promise.all([
      env.DB.prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN is_done = 1 THEN 1 ELSE 0 END) AS done,
                SUM(CASE WHEN is_done = 0 AND priority IN ('high', 'critical') THEN 1 ELSE 0 END) AS high_pending
         FROM daily_tasks WHERE local_date = ? AND deleted_at IS NULL`
      )
        .bind(today)
        .first<{ total: number; done: number; high_pending: number }>(),
      env.DB.prepare(
        "SELECT id, type, timestamp, local_date, energy_level, quality_score, duration_minutes FROM sleep_logs WHERE deleted_at IS NULL ORDER BY timestamp DESC LIMIT 1"
      ).first(),
      env.DB.prepare(
        "SELECT id, type, timestamp, local_date, meal_slot, meal_name, energy_level FROM meal_logs WHERE deleted_at IS NULL ORDER BY timestamp DESC LIMIT 1"
      ).first(),
      env.DB.prepare(
        "SELECT id, check_in_time, workout_type FROM workout_sessions WHERE check_out_time IS NULL AND deleted_at IS NULL ORDER BY id DESC LIMIT 1"
      ).first(),
      env.DB.prepare(
        `SELECT currency, kind, SUM(amount_minor) AS total_minor
         FROM finance_logs
         WHERE local_date >= ? AND deleted_at IS NULL
         GROUP BY currency, kind`
      )
        .bind(weekStart)
        .all<{ currency: Currency; kind: string; total_minor: number }>(),
      // PnL today by EXIT date (phase 13); opened/open counts separate.
      env.DB.prepare(
        `SELECT
           (SELECT COUNT(*) FROM trades
             WHERE entry_local_date = ? AND deleted_at IS NULL) AS total,
           (SELECT COALESCE(SUM(e.net_pnl_usdt), 0)
              FROM trade_exits e JOIN trades t ON t.id = e.trade_id
             WHERE t.deleted_at IS NULL AND e.exit_local_date = ?) AS net_pnl_usdt,
           (SELECT COUNT(*) FROM trades
             WHERE status IN ('open', 'partial') AND deleted_at IS NULL) AS open_count,
           (SELECT COUNT(*) FROM daily_tasks
             WHERE deleted_at IS NULL AND is_template = 0 AND is_done = 0
               AND local_date < ?) AS overdue_tasks`
      )
        .bind(today, today, today)
        .first<{ total: number; net_pnl_usdt: number; open_count: number; overdue_tasks: number }>(),
      env.DB.prepare(
        "SELECT id, trigger_source, started_at, finished_at, status, gdrive_status, error_message FROM backup_runs ORDER BY started_at DESC LIMIT 1"
      ).first(),
    ]);

  const financeWeek = financeToday.results.map((r) => ({
    currency: r.currency,
    kind: r.kind,
    total: r.currency === "IRT" ? r.total_minor : Number((r.total_minor / 100).toFixed(2)),
  }));

  return {
    ok: true,
    today,
    tasks: {
      total: Number(tasksAgg?.total ?? 0),
      done: Number(tasksAgg?.done ?? 0),
      high_pending: Number(tasksAgg?.high_pending ?? 0),
      overdue: Number(tradesToday?.overdue_tasks ?? 0),
    },
    last_sleep: lastSleep,
    last_meal: lastMeal,
    active_workout: activeWorkout,
    finance_week: financeWeek,
    trades_today: {
      total: Number(tradesToday?.total ?? 0),
      net_pnl_usdt: round(Number(tradesToday?.net_pnl_usdt ?? 0), 2),
      open_count: Number(tradesToday?.open_count ?? 0),
    },
    last_backup: lastBackup,
  };
}

/**
 * Normalized cross-domain daily digest for Gemini pattern-mining.
 * Phase 3: every calendar day in range is present (empty days are explicit
 * nulls, never dropped); a sleep night is one unit dated by wake-up morning
 * so pre-sleep caffeine/stress attaches to the correct night; content is
 * filtered by the user's AI data level (1 numbers, 2 tags [default], 3 raw).
 */
export async function buildAiDailyDigest(
  env: Env,
  fromDate: string,
  toDate: string,
  level: AiDataLevel = DEFAULT_AI_DATA_LEVEL,
  tz = "Asia/Tehran"
): Promise<{
  schema_version: string;
  generated_at: string;
  timezone: string;
  data_level: AiDataLevel;
  range: { from: string; to: string };
  days: Record<string, unknown>[];
}> {
  const spanDays =
    Math.round(
      (Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / 86400000
    ) + 1;
  if (!Number.isFinite(spanDays) || spanDays < 1 || spanDays > MAX_DIGEST_DAYS) {
    throw new AppError(
      `بازه تحلیل باید بین ۱ تا ${MAX_DIGEST_DAYS} روز باشد`,
      400,
      "VALIDATION_ERROR"
    );
  }
  // Sleep pairs can cross the range edge (pre evening before `from`, post
  // morning of `from`), so widen the sleep query by one day each side.
  const sleepFrom = addDaysToLocalDate(fromDate, -1);
  const sleepTo = addDaysToLocalDate(toDate, 1);

  // Newer-domain tables may be absent pre-migration: tolerate and treat as
  // empty rather than failing the whole digest.
  const optional = <T,>(q: Promise<{ results: T[] }>) =>
    q.catch(() => ({ results: [] as T[] }));
  const [
    tasksRes, sleepRes, mealsRes, workoutsRes, tradesRes, checkinsRes, financeRes,
    activityRes, wellnessRes, journalRes, dreamsRes, awakeningsRes, exercisesRes,
  ] =
    await Promise.all([
      env.DB.prepare(
        "SELECT local_date, priority, category, is_done FROM daily_tasks WHERE local_date BETWEEN ? AND ? AND deleted_at IS NULL AND is_template = 0"
      )
        .bind(fromDate, toDate)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        "SELECT pair_id, timestamp, local_date, type, energy_level, stress_level, quality_score, duration_minutes, caffeine_before, screen_before, mood_tags_json, note, quality_overall_score, morning_energy_score, stress_score, caffeine_mg, screen_minutes_before_bed FROM sleep_logs WHERE local_date BETWEEN ? AND ? AND deleted_at IS NULL"
      )
        .bind(sleepFrom, sleepTo)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        "SELECT local_date, pair_id, type, meal_slot, meal_name, hunger_level, fullness_level, energy_level, quality_score, protein_g, carbs_g, fats_g, note FROM meal_logs WHERE local_date BETWEEN ? AND ? AND deleted_at IS NULL"
      )
        .bind(fromDate, toDate)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        "SELECT id, local_date, workout_type, pre_energy, pre_stress, pre_mood, post_energy, post_pump, post_soreness, post_mood, note FROM workout_sessions WHERE local_date BETWEEN ? AND ? AND deleted_at IS NULL"
      )
        .bind(fromDate, toDate)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        "SELECT id, entry_local_date, market_type, symbol, side, strategy, status, outcome, total_net_pnl_usdt, actual_rr, checklist_score, mistake_tags_json, memo FROM trades WHERE entry_local_date BETWEEN ? AND ? AND deleted_at IS NULL"
      )
        .bind(fromDate, toDate)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        "SELECT local_date, phase, primary_emotion, emotion_tags_json, energy_level, stress_level, confidence_level, focus_level, fomo_urge, rule_adherence, body_state_note, trigger_note, self_talk, lesson_learned FROM trade_checkins WHERE local_date BETWEEN ? AND ?"
      )
        .bind(fromDate, toDate)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        "SELECT local_date, kind, currency, category, amount_minor, note FROM finance_logs WHERE local_date BETWEEN ? AND ? AND deleted_at IS NULL AND is_template = 0 AND is_transfer = 0"
      )
        .bind(fromDate, toDate)
        .all<Record<string, unknown>>(),
      optional(
        env.DB.prepare(
          "SELECT local_date, title, category, duration_minutes, note FROM activity_logs WHERE local_date BETWEEN ? AND ? AND deleted_at IS NULL"
        )
          .bind(fromDate, toDate)
          .all<Record<string, unknown>>()
      ),
      optional(
        env.DB.prepare(
          "SELECT local_date, kind, name, amount, unit, note FROM wellness_logs WHERE local_date BETWEEN ? AND ? AND deleted_at IS NULL"
        )
          .bind(fromDate, toDate)
          .all<Record<string, unknown>>()
      ),
      optional(
        env.DB.prepare(
          "SELECT local_date, kind, title, body, symbol, timeframe FROM trading_journal_entries WHERE local_date BETWEEN ? AND ? AND deleted_at IS NULL"
        )
          .bind(fromDate, toDate)
          .all<Record<string, unknown>>()
      ),
      optional(
        env.DB.prepare(
          `SELECT s.local_date AS local_date, d.text AS text, d.mood AS mood
           FROM sleep_dreams d JOIN sleep_logs s ON s.id = d.sleep_log_id
           WHERE s.local_date BETWEEN ? AND ? AND s.deleted_at IS NULL`
        )
          .bind(fromDate, toDate)
          .all<Record<string, unknown>>()
      ),
      optional(
        env.DB.prepare(
          `SELECT s.local_date AS local_date, a.time AS time,
                  a.duration_minutes AS duration_minutes, a.note AS note
           FROM sleep_awakenings a JOIN sleep_logs s ON s.id = a.sleep_log_id
           WHERE s.local_date BETWEEN ? AND ? AND s.deleted_at IS NULL`
        )
          .bind(fromDate, toDate)
          .all<Record<string, unknown>>()
      ),
      optional(
        env.DB.prepare(
          `SELECT s.local_date AS local_date, e.exercise_name AS exercise_name,
                  e.sets AS sets, e.reps AS reps, e.weight AS weight,
                  e.weight_unit AS weight_unit, e.rpe AS rpe, e.note AS note
           FROM workout_exercises e JOIN workout_sessions s ON s.id = e.session_id
           WHERE s.local_date BETWEEN ? AND ? AND s.deleted_at IS NULL`
        )
          .bind(fromDate, toDate)
          .all<Record<string, unknown>>()
      ),
    ]);

  const avg = (nums: number[]) =>
    nums.length ? round(nums.reduce((a, b) => a + b, 0) / nums.length, 2) : null;
  const nums = (rows: Record<string, unknown>[], key: string) =>
    rows.map((r) => r[key]).filter((v): v is number => typeof v === "number");
  const uniq = (arr: string[]) => Array.from(new Set(arr.filter(Boolean)));

  const nightDates = sleepNightDates(
    sleepRes.results as unknown as SleepRowLike[],
    tz
  );
  const sleepByNight = new Map<string, Record<string, unknown>[]>();
  for (const r of sleepRes.results) {
    const night = nightDates.get(String(r.pair_id));
    if (!night || night < fromDate || night > toDate) continue;
    const list = sleepByNight.get(night) ?? [];
    list.push(r);
    sleepByNight.set(night, list);
  }

  const days = dateRange(fromDate, toDate).map((date) => {
    const dayTasks = tasksRes.results.filter((r) => r.local_date === date);
    const daySleep = sleepByNight.get(date) ?? [];
    const dayMeals = mealsRes.results.filter((r) => r.local_date === date);
    const dayWorkouts = workoutsRes.results.filter((r) => r.local_date === date);
    const dayTrades = tradesRes.results.filter((r) => r.entry_local_date === date);
    const dayCheckins = checkinsRes.results.filter((r) => r.local_date === date);
    const dayFinance = financeRes.results.filter((r) => r.local_date === date);
    const dayActivity = activityRes.results.filter((r) => r.local_date === date);
    const dayWellness = wellnessRes.results.filter((r) => r.local_date === date);
    const dayJournal = journalRes.results.filter((r) => r.local_date === date);
    const dayDreams = dreamsRes.results.filter((r) => r.local_date === date);
    const dayAwakenings = awakeningsRes.results.filter((r) => r.local_date === date);
    const dayExercises = exercisesRes.results.filter((r) => r.local_date === date);

    const hasData =
      dayTasks.length + daySleep.length + dayMeals.length + dayWorkouts.length +
        dayTrades.length + dayCheckins.length + dayFinance.length +
        dayActivity.length + dayWellness.length + dayJournal.length >
      0;

    // Paired meal energy deltas (post - pre), keyed by pair_id.
    const mealPairs = new Map<string, { pre?: number; post?: number }>();
    for (const m of dayMeals) {
      const pid = String(m.pair_id);
      if (!mealPairs.has(pid)) mealPairs.set(pid, {});
      if (typeof m.energy_level === "number") {
        if (m.type === "pre_meal") mealPairs.get(pid)!.pre = m.energy_level;
        else mealPairs.get(pid)!.post = m.energy_level;
      }
    }
    const mealEnergyDeltas: number[] = [];
    for (const p of mealPairs.values()) {
      if (p.pre !== undefined && p.post !== undefined) mealEnergyDeltas.push(p.post - p.pre);
    }

    const postSleep = daySleep.filter((r) => r.type === "post_sleep");
    const preSleep = daySleep.filter((r) => r.type === "pre_sleep");

    const financeTotals: Record<string, Record<string, number>> = {};
    for (const f of dayFinance) {
      const cur = String(f.currency);
      const kind = String(f.kind);
      const val = cur === "IRT" ? Number(f.amount_minor) : Number(f.amount_minor) / 100;
      if (!financeTotals[cur]) financeTotals[cur] = {};
      financeTotals[cur]![kind] = round((financeTotals[cur]![kind] ?? 0) + val, 2);
    }

    const sleepSection = daySleep.length
      ? {
          duration_minutes: avg(nums(postSleep, "duration_minutes")),
          quality_score: avg(nums(postSleep, "quality_score")),
          // V1.1.8 journal scores alongside the legacy 1-5 ones.
          quality_overall_1_10: avg(nums(postSleep, "quality_overall_score")),
          morning_energy: avg(nums(postSleep, "energy_level")),
          morning_energy_1_10: avg(nums(postSleep, "morning_energy_score")),
          pre_sleep_stress: avg(nums(preSleep, "stress_level")),
          pre_sleep_stress_1_10: avg(nums([...preSleep, ...postSleep], "stress_score")),
          caffeine_before: preSleep.some((s) => s.caffeine_before === 1),
          caffeine_mg: avg(nums([...preSleep, ...postSleep], "caffeine_mg")),
          screen_before: preSleep.some((s) => s.screen_before === 1),
          screen_minutes_before_bed: avg(nums([...preSleep, ...postSleep], "screen_minutes_before_bed")),
          dreams_count: dayDreams.length,
          awakenings_count: dayAwakenings.length,
          // Missing awakening durations make the total unknown, not zero.
          awakenings_total_minutes:
            dayAwakenings.length > 0 &&
            dayAwakenings.every((a) => typeof a.duration_minutes === "number")
              ? dayAwakenings.reduce((acc, a) => acc + Number(a.duration_minutes), 0)
              : null,
          ...(level >= 2
            ? {
                mood_tags: uniq(
                  daySleep.flatMap((s) => parseJsonSafe<string[]>(s.mood_tags_json as string, []))
                ),
                note_tags: uniq([
                  ...daySleep.flatMap((s) => tagsFromText(s.note as string)),
                  ...dayDreams.flatMap((d) => tagsFromText(d.text as string)),
                  ...dayAwakenings.flatMap((a) => tagsFromText(a.note as string)),
                ]),
                dream_moods: uniq(dayDreams.map((d) => String(d.mood ?? ""))),
              }
            : {}),
          ...(level === 3
            ? {
                notes: daySleep.map((s) => s.note).filter(Boolean),
                dreams: dayDreams.map((d) => ({ text: d.text, mood: d.mood })),
                awakenings: dayAwakenings.map((a) => ({
                  time: a.time,
                  duration_minutes: a.duration_minutes,
                  note: a.note,
                })),
              }
            : {}),
        }
      : null;

    const mealsSection = dayMeals.length
      ? {
          logs_count: dayMeals.length,
          avg_quality: avg(nums(dayMeals, "quality_score")),
          avg_energy_delta: avg(mealEnergyDeltas),
          // Protein counted once per meal (post_meal rows only, not pre+post).
          total_protein_g: round(
            dayMeals
              .filter((m) => m.type === "post_meal")
              .reduce((acc, m) => acc + (typeof m.protein_g === "number" ? m.protein_g : 0), 0),
            1
          ),
          ...(level >= 2
            ? { meal_tags: uniq(dayMeals.flatMap((m) => mealTags(m as MealTagInput))) }
            : {}),
          ...(level === 3
            ? {
                meal_names: dayMeals.map((m) => m.meal_name).filter(Boolean),
                notes: dayMeals.map((m) => m.note).filter(Boolean),
              }
            : {}),
        }
      : null;

    const gymSection = dayWorkouts.length
      ? {
          sessions: dayWorkouts.length,
          exercises_count: dayExercises.length,
          total_sets: dayExercises.reduce(
            (acc, e) => acc + (typeof e.sets === "number" ? e.sets : 0),
            0
          ),
          total_volume_kg: round(
            dayExercises.reduce(
              (acc, e) =>
                acc +
                (typeof e.sets === "number" && typeof e.reps === "number" && typeof e.weight === "number"
                  ? e.sets * e.reps * e.weight * (e.weight_unit === "lb" ? 0.45359237 : 1)
                  : 0),
              0
            ),
            1
          ),
          avg_rpe: avg(nums(dayExercises, "rpe")),
          avg_pre_energy: avg(nums(dayWorkouts, "pre_energy")),
          avg_post_energy: avg(nums(dayWorkouts, "post_energy")),
          avg_pre_stress: avg(nums(dayWorkouts, "pre_stress")),
          ...(level >= 2
            ? {
                note_tags: uniq(
                  dayWorkouts.flatMap((w) =>
                    tagsFromText(w.pre_mood as string, w.post_mood as string, w.note as string)
                  )
                ),
                exercise_names: uniq(dayExercises.map((e) => String(e.exercise_name ?? ""))),
              }
            : {}),
          ...(level === 3
            ? {
                workout_types: dayWorkouts.map((w) => w.workout_type).filter(Boolean),
                exercise_notes: dayExercises.map((e) => e.note).filter(Boolean),
              }
            : {}),
        }
      : null;

    const mistakes: string[] = [];
    dayTrades.forEach((t) => {
      mistakes.push(...parseJsonSafe<string[]>(t.mistake_tags_json as string, []));
    });
    const emotions: string[] = [];
    dayCheckins.forEach((c) => {
      if (c.primary_emotion) emotions.push(String(c.primary_emotion));
      emotions.push(...parseJsonSafe<string[]>(c.emotion_tags_json as string, []));
    });

    const tradingSection =
      dayTrades.length || dayCheckins.length
        ? {
            trades_count: dayTrades.length,
            wins: dayTrades.filter((t) => t.outcome === "win").length,
            losses: dayTrades.filter((t) => t.outcome === "loss").length,
            net_pnl_usdt: round(
              dayTrades.reduce((acc, t) => acc + Number(t.total_net_pnl_usdt ?? 0), 0),
              2
            ),
            avg_rr: avg(nums(dayTrades, "actual_rr")),
            avg_checklist_score: avg(nums(dayTrades, "checklist_score")),
            avg_rule_adherence: avg(nums(dayCheckins, "rule_adherence")),
            avg_stress: avg(nums(dayCheckins, "stress_level")),
            avg_fomo_urge: avg(nums(dayCheckins, "fomo_urge")),
            ...(level >= 2
              ? {
                  top_emotions: uniq(emotions),
                  mistakes: uniq(mistakes),
                  note_tags: uniq(
                    dayCheckins.flatMap((c) =>
                      tagsFromText(
                        c.body_state_note as string,
                        c.trigger_note as string,
                        c.self_talk as string,
                        c.lesson_learned as string
                      )
                    )
                  ),
                }
              : {}),
            ...(level === 3
              ? {
                  symbols: uniq(dayTrades.map((t) => String(t.symbol ?? ""))),
                  strategies: uniq(dayTrades.map((t) => String(t.strategy ?? ""))),
                  memos: dayTrades.map((t) => t.memo).filter(Boolean),
                }
              : {}),
          }
        : null;

    return {
      date,
      has_data: hasData,
      tasks: dayTasks.length
        ? {
            total: dayTasks.length,
            done: dayTasks.filter((t) => t.is_done === 1).length,
            completion_rate: round(
              dayTasks.filter((t) => t.is_done === 1).length / dayTasks.length,
              2
            ),
          }
        : null,
      sleep: sleepSection,
      meals: mealsSection,
      gym: gymSection,
      trading: tradingSection,
      finance: dayFinance.length
        ? {
            totals: financeTotals,
            ...(level >= 2
              ? { categories: uniq(dayFinance.map((f) => String(f.category ?? ""))) }
              : {}),
            ...(level === 3 ? { notes: dayFinance.map((f) => f.note).filter(Boolean) } : {}),
          }
        : null,
      activity: dayActivity.length
        ? {
            count: dayActivity.length,
            total_duration_minutes: dayActivity.reduce(
              (acc, a) => acc + (typeof a.duration_minutes === "number" ? a.duration_minutes : 0),
              0
            ),
            ...(level >= 2
              ? {
                  categories: uniq(dayActivity.map((a) => String(a.category ?? ""))),
                  note_tags: uniq(
                    dayActivity.flatMap((a) => tagsFromText(a.title as string, a.note as string))
                  ),
                }
              : {}),
            ...(level === 3
              ? {
                  titles: dayActivity.map((a) => a.title).filter(Boolean),
                  notes: dayActivity.map((a) => a.note).filter(Boolean),
                }
              : {}),
          }
        : null,
      wellness: dayWellness.length
        ? {
            // Counts by kind at every level; names (e.g. medication) are
            // sensitive labels, so they only appear at level 3.
            counts: {
              pill: dayWellness.filter((w) => w.kind === "pill").length,
              supplement: dayWellness.filter((w) => w.kind === "supplement").length,
              water: dayWellness.filter((w) => w.kind === "water").length,
            },
            ...(level >= 2
              ? { note_tags: uniq(dayWellness.flatMap((w) => tagsFromText(w.note as string))) }
              : {}),
            ...(level === 3
              ? {
                  items: dayWellness.map((w) => ({
                    kind: w.kind,
                    name: w.name,
                    amount: w.amount,
                    unit: w.unit,
                    note: w.note,
                  })),
                }
              : {}),
          }
        : null,
      journal: dayJournal.length
        ? {
            count: dayJournal.length,
            by_kind: Object.fromEntries(
              uniq(dayJournal.map((j) => String(j.kind ?? ""))).map((k) => [
                k,
                dayJournal.filter((j) => j.kind === k).length,
              ])
            ),
            ...(level >= 2
              ? {
                  symbols: uniq(dayJournal.map((j) => String(j.symbol ?? ""))),
                  note_tags: uniq(
                    dayJournal.flatMap((j) => tagsFromText(j.title as string, j.body as string))
                  ),
                }
              : {}),
            ...(level === 3
              ? {
                  entries: dayJournal.map((j) => ({
                    kind: j.kind,
                    title: j.title,
                    body: j.body,
                    symbol: j.symbol,
                    timeframe: j.timeframe,
                  })),
                }
              : {}),
          }
        : null,
    };
  });

  return {
    schema_version: "3.1",
    generated_at: new Date().toISOString(),
    timezone: tz,
    data_level: level,
    range: { from: fromDate, to: toDate },
    days,
  };
}

export async function getAnalyticsDigest(request: Request, env: Env, tz: string) {
  const url = new URL(request.url);
  const today = toLocalDate(new Date(), tz);
  const fromParam = url.searchParams.get("from");
  const toParam = url.searchParams.get("to");

  if ((fromParam && !isValidIsoDateString(fromParam)) || (toParam && !isValidIsoDateString(toParam))) {
    throw new AppError("تاریخ باید YYYY-MM-DD معتبر باشد", 400, "VALIDATION_ERROR");
  }
  const toDate = toParam ?? today;
  const fromDate = fromParam ?? addDaysToLocalDate(toDate, -29);
  if (fromDate > toDate) {
    throw new AppError("تاریخ شروع نمی‌تواند بعد از تاریخ پایان باشد", 400, "VALIDATION_ERROR");
  }

  const level = parseAiDataLevel(url.searchParams.get("level") ?? DEFAULT_AI_DATA_LEVEL);
  const digest = await buildAiDailyDigest(env, fromDate, toDate, level, tz);
  return { ok: true, ...digest };
}
