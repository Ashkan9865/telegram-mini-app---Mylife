import type { Currency, Env } from "../types";
import { parseJsonSafe } from "../lib/errors";
import { addDaysToLocalDate, isValidIsoDateString, toLocalDate } from "../lib/time";
import { round } from "../lib/tradeMath";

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
      env.DB.prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(total_net_pnl_usdt), 0) AS net_pnl_usdt,
                SUM(CASE WHEN status IN ('open', 'partial') THEN 1 ELSE 0 END) AS open_count
         FROM trades
         WHERE entry_local_date = ? AND deleted_at IS NULL`
      )
        .bind(today)
        .first<{ total: number; net_pnl_usdt: number; open_count: number }>(),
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
 * Generates a normalized, cross-domain daily digest structured specifically
 * for future AI pattern-mining (e.g., Gemini API correlations:
 * sleep vs trading discipline/PnL, meals vs gym energy, spending vs stress).
 */
export async function buildAiDailyDigest(
  env: Env,
  fromDate: string,
  toDate: string
): Promise<{
  schema_version: string;
  generated_at: string;
  timezone: string;
  range: { from: string; to: string };
  days: Record<string, unknown>[];
}> {
  const [tasksRes, sleepRes, mealsRes, workoutsRes, tradesRes, checkinsRes, financeRes] =
    await Promise.all([
      env.DB.prepare(
        "SELECT local_date, priority, category, is_done FROM daily_tasks WHERE local_date BETWEEN ? AND ? AND deleted_at IS NULL"
      )
        .bind(fromDate, toDate)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        "SELECT local_date, type, energy_level, stress_level, quality_score, duration_minutes, caffeine_before, screen_before, mood_tags_json FROM sleep_logs WHERE local_date BETWEEN ? AND ? AND deleted_at IS NULL"
      )
        .bind(fromDate, toDate)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        "SELECT local_date, pair_id, type, meal_slot, meal_name, hunger_level, fullness_level, energy_level, quality_score, protein_g, carbs_g, fats_g FROM meal_logs WHERE local_date BETWEEN ? AND ? AND deleted_at IS NULL"
      )
        .bind(fromDate, toDate)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        "SELECT id, local_date, workout_type, pre_energy, pre_stress, post_energy, post_pump, post_soreness FROM workout_sessions WHERE local_date BETWEEN ? AND ? AND deleted_at IS NULL"
      )
        .bind(fromDate, toDate)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        "SELECT id, entry_local_date, market_type, symbol, side, strategy, status, outcome, total_net_pnl_usdt, actual_rr, checklist_score, mistake_tags_json FROM trades WHERE entry_local_date BETWEEN ? AND ? AND deleted_at IS NULL"
      )
        .bind(fromDate, toDate)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        "SELECT local_date, phase, primary_emotion, emotion_tags_json, energy_level, stress_level, confidence_level, focus_level, fomo_urge, rule_adherence FROM trade_checkins WHERE local_date BETWEEN ? AND ?"
      )
        .bind(fromDate, toDate)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        "SELECT local_date, kind, currency, category, amount_minor FROM finance_logs WHERE local_date BETWEEN ? AND ? AND deleted_at IS NULL"
      )
        .bind(fromDate, toDate)
        .all<Record<string, unknown>>(),
    ]);

  const dateSet = new Set<string>();
  const addDate = (d: unknown) => {
    if (typeof d === "string" && isValidIsoDateString(d)) dateSet.add(d);
  };
  tasksRes.results.forEach((r) => addDate(r.local_date));
  sleepRes.results.forEach((r) => addDate(r.local_date));
  mealsRes.results.forEach((r) => addDate(r.local_date));
  workoutsRes.results.forEach((r) => addDate(r.local_date));
  tradesRes.results.forEach((r) => addDate(r.entry_local_date));
  checkinsRes.results.forEach((r) => addDate(r.local_date));
  financeRes.results.forEach((r) => addDate(r.local_date));

  const sortedDates = Array.from(dateSet).sort();

  const avg = (nums: number[]) =>
    nums.length ? round(nums.reduce((a, b) => a + b, 0) / nums.length, 2) : null;

  const days = sortedDates.map((date) => {
    const dayTasks = tasksRes.results.filter((r) => r.local_date === date);
    const daySleep = sleepRes.results.filter((r) => r.local_date === date);
    const dayMeals = mealsRes.results.filter((r) => r.local_date === date);
    const dayWorkouts = workoutsRes.results.filter((r) => r.local_date === date);
    const dayTrades = tradesRes.results.filter((r) => r.entry_local_date === date);
    const dayCheckins = checkinsRes.results.filter((r) => r.local_date === date);
    const dayFinance = financeRes.results.filter((r) => r.local_date === date);

    // Compute paired meal energy deltas (post - pre)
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

    const mistakes: string[] = [];
    dayTrades.forEach((t) => {
      mistakes.push(...parseJsonSafe<string[]>(t.mistake_tags_json as string, []));
    });

    const emotions: string[] = [];
    dayCheckins.forEach((c) => {
      if (c.primary_emotion) emotions.push(String(c.primary_emotion));
      emotions.push(...parseJsonSafe<string[]>(c.emotion_tags_json as string, []));
    });

    return {
      date,
      tasks: {
        total: dayTasks.length,
        done: dayTasks.filter((t) => t.is_done === 1).length,
        completion_rate: dayTasks.length
          ? round(dayTasks.filter((t) => t.is_done === 1).length / dayTasks.length, 2)
          : null,
      },
      sleep: {
        duration_minutes:
          avg(postSleep.map((s) => s.duration_minutes).filter((v): v is number => typeof v === "number")),
        quality_score:
          avg(postSleep.map((s) => s.quality_score).filter((v): v is number => typeof v === "number")),
        morning_energy:
          avg(postSleep.map((s) => s.energy_level).filter((v): v is number => typeof v === "number")),
        pre_sleep_stress:
          avg(preSleep.map((s) => s.stress_level).filter((v): v is number => typeof v === "number")),
        caffeine_before: preSleep.some((s) => s.caffeine_before === 1),
        screen_before: preSleep.some((s) => s.screen_before === 1),
      },
      meals: {
        logs_count: dayMeals.length,
        avg_quality: avg(
          dayMeals.map((m) => m.quality_score).filter((v): v is number => typeof v === "number")
        ),
        avg_energy_delta: avg(mealEnergyDeltas),
        total_protein_g: round(
          dayMeals.reduce((acc, m) => acc + (typeof m.protein_g === "number" ? m.protein_g : 0), 0),
          1
        ),
      },
      gym: {
        sessions: dayWorkouts.length,
        avg_pre_energy: avg(
          dayWorkouts.map((w) => w.pre_energy).filter((v): v is number => typeof v === "number")
        ),
        avg_post_energy: avg(
          dayWorkouts.map((w) => w.post_energy).filter((v): v is number => typeof v === "number")
        ),
      },
      trading: {
        trades_count: dayTrades.length,
        wins: dayTrades.filter((t) => t.outcome === "win").length,
        losses: dayTrades.filter((t) => t.outcome === "loss").length,
        net_pnl_usdt: round(
          dayTrades.reduce((acc, t) => acc + Number(t.total_net_pnl_usdt ?? 0), 0),
          2
        ),
        avg_rr: avg(dayTrades.map((t) => t.actual_rr).filter((v): v is number => typeof v === "number")),
        avg_checklist_score: avg(
          dayTrades.map((t) => t.checklist_score).filter((v): v is number => typeof v === "number")
        ),
        avg_rule_adherence: avg(
          dayCheckins.map((c) => c.rule_adherence).filter((v): v is number => typeof v === "number")
        ),
        avg_stress: avg(
          dayCheckins.map((c) => c.stress_level).filter((v): v is number => typeof v === "number")
        ),
        avg_fomo_urge: avg(
          dayCheckins.map((c) => c.fomo_urge).filter((v): v is number => typeof v === "number")
        ),
        top_emotions: Array.from(new Set(emotions)),
        mistakes: Array.from(new Set(mistakes)),
      },
      finance: financeTotals,
    };
  });

  return {
    schema_version: "2.0",
    generated_at: new Date().toISOString(),
    timezone: "Asia/Tehran",
    range: { from: fromDate, to: toDate },
    days,
  };
}

export async function getAnalyticsDigest(request: Request, env: Env, tz: string) {
  const url = new URL(request.url);
  const today = toLocalDate(new Date(), tz);
  const fromParam = url.searchParams.get("from");
  const toParam = url.searchParams.get("to");

  const toDate = toParam && isValidIsoDateString(toParam) ? toParam : today;
  const fromDate =
    fromParam && isValidIsoDateString(fromParam) ? fromParam : addDaysToLocalDate(toDate, -29);

  const digest = await buildAiDailyDigest(env, fromDate, toDate);
  return { ok: true, ...digest };
}
