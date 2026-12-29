import type { Env } from "../types.ts";
import { AppError } from "../lib/errors.ts";
import { readPhase13Settings } from "../lib/phase13.ts";
import {
  consistencyOf,
  jalaliMonthOf,
  metricAvg,
  numOrNull,
  paired,
  sessionsFromRows,
  weekStartOf,
  type Row,
  type SleepSession,
} from "../lib/sleepJournal.ts";
import { addDaysToLocalDate, isValidIsoDateString, toLocalDate } from "../lib/time.ts";

/**
 * GET /api/sleep/analytics — Sleep Journal dashboard data (V1.1.8).
 *
 * Query: ?days=30 (default) OR ?from=YYYY-MM-DD&to=YYYY-MM-DD (local dates,
 * wake-up morning attribution), optional &baseline_days=28 override.
 * Target/baseline/clock targets come from phase13 settings.
 *
 * Temporal direction is explicit everywhere:
 * - Evening factors attach to the night that ends the next morning.
 * - A night ending on morning D precedes daytime D (emotion/food/activity/
 *   trading of D); daytime D-1 precedes the night ending on D.
 * Missing values are excluded pair-by-pair, never zero-filled. Every
 * correlation carries n + the date range of its pairs; below 5 pairs it
 * reports "not enough data" instead of a number. Correlation is reported
 * as association only — no causation, no diagnosis.
 */

const fnum = (v: unknown) => numOrNull(v);

function parseRange(request: Request, tz: string) {
  const params = new URL(request.url).searchParams;
  const today = toLocalDate(new Date(), tz);
  const fromParam = params.get("from");
  const toParam = params.get("to");
  let from: string;
  let to: string;
  if (fromParam !== null || toParam !== null) {
    to = toParam ?? today;
    from = fromParam ?? addDaysToLocalDate(to, -29);
    if (!isValidIsoDateString(from) || !isValidIsoDateString(to)) {
      throw new AppError("بازه تاریخ تحلیل خواب معتبر نیست", 400, "VALIDATION_ERROR");
    }
    if (from > to) throw new AppError("تاریخ شروع نمی‌تواند بعد از پایان باشد", 400, "VALIDATION_ERROR");
  } else {
    const raw = Number(params.get("days"));
    const days = Number.isFinite(raw) && raw > 0 ? Math.min(Math.floor(raw), 366) : 30;
    to = today;
    from = addDaysToLocalDate(to, -days + 1);
  }
  const spanDays =
    Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000) + 1;
  if (spanDays > 366) {
    throw new AppError("بازه تحلیل خواب حداکثر ۳۶۶ روز است", 400, "VALIDATION_ERROR");
  }
  const baselineRaw = Number(params.get("baseline_days"));
  const baselineOverride =
    Number.isFinite(baselineRaw) && baselineRaw >= 7 && baselineRaw <= 180
      ? Math.floor(baselineRaw)
      : null;
  return { from, to, spanDays, baselineOverride };
}

function bucketize(
  sessions: SleepSession[],
  valueOf: (s: SleepSession) => number | null,
  buckets: { key: string; label_fa: string; test: (v: number) => boolean }[]
) {
  const values = sessions.map(valueOf).filter((v): v is number => v !== null);
  return {
    n: values.length,
    buckets: buckets.map((b) => ({
      key: b.key,
      label_fa: b.label_fa,
      count: values.filter(b.test).length,
    })),
  };
}

function groupMeans(
  sessions: SleepSession[],
  groupOf: (s: SleepSession) => string,
  labels: Record<string, string>
) {
  const groups = new Map<string, SleepSession[]>();
  for (const s of sessions) {
    const g = groupOf(s);
    if (!g) continue;
    groups.set(g, [...(groups.get(g) ?? []), s]);
  }
  const out = [...groups.entries()].map(([key, ss]) => ({
    key,
    label_fa: labels[key] ?? key,
    n: ss.length,
    tst_minutes: metricAvg(ss.map((s) => s.tst_minutes), 0),
    quality_overall: metricAvg(ss.map((s) => s.quality_overall)),
    efficiency_pct: metricAvg(ss.map((s) => s.efficiency_pct)),
    latency_minutes: metricAvg(ss.map((s) => s.latency_minutes), 0),
  }));
  return {
    groups: out,
    enough: out.filter((g) => g.n >= 3).length >= 2,
    note: "میانگین هر گروه فقط از شب‌های ثبت‌شده همان گروه است؛ گروه کم‌تعداد نتیجه قطعی نمی‌دهد.",
  };
}

export async function getSleepAnalytics(request: Request, env: Env, tz: string) {
  const { from, to, spanDays, baselineOverride } = parseRange(request, tz);
  const settings = await readPhase13Settings(env);
  const baselineDays = baselineOverride ?? settings.sleep_baseline_days;
  const target = settings.sleep_target_minutes;

  // Fetch wide enough for the baseline window and the pre_sleep evening
  // before the first night in range.
  const recentFrom = addDaysToLocalDate(to, -6);
  const baselineFrom = addDaysToLocalDate(recentFrom, -baselineDays);
  const fetchFrom = addDaysToLocalDate(from < baselineFrom ? from : baselineFrom, -2);

  const empty = { results: [] as Row[] };
  const [sleepRes, awakeRes, dreamRes, emotionRes, mealRes, activityRes, workoutRes, tradeRes, checkinRes] =
    await Promise.all([
      env.DB.prepare(
        "SELECT * FROM sleep_logs WHERE deleted_at IS NULL AND local_date BETWEEN ? AND ? ORDER BY timestamp ASC"
      ).bind(fetchFrom, to).all<Row>(),
      env.DB.prepare(
        `SELECT a.* FROM sleep_awakenings a JOIN sleep_logs s ON s.id = a.sleep_log_id
         WHERE s.deleted_at IS NULL AND s.local_date BETWEEN ? AND ? ORDER BY a.sort_order ASC, a.id ASC`
      ).bind(fetchFrom, to).all<Row>().catch(() => empty),
      env.DB.prepare(
        `SELECT d.sleep_log_id, COUNT(*) AS cnt FROM sleep_dreams d
         JOIN sleep_logs s ON s.id = d.sleep_log_id
         WHERE s.deleted_at IS NULL AND s.local_date BETWEEN ? AND ? GROUP BY d.sleep_log_id`
      ).bind(fetchFrom, to).all<Row>().catch(() => empty),
      env.DB.prepare(
        "SELECT local_date, mood_score FROM emotion_journal_entries WHERE deleted_at IS NULL AND local_date BETWEEN ? AND ?"
      ).bind(fetchFrom, to).all<Row>().catch(() => empty),
      env.DB.prepare(
        "SELECT local_date, type, timestamp, hunger_score, mindfulness_score, distraction_score, enjoyment_score FROM meal_logs WHERE deleted_at IS NULL AND local_date BETWEEN ? AND ?"
      ).bind(fetchFrom, to).all<Row>().catch(() => empty),
      env.DB.prepare(
        "SELECT local_date, duration_minutes FROM activity_logs WHERE deleted_at IS NULL AND local_date BETWEEN ? AND ?"
      ).bind(fetchFrom, to).all<Row>().catch(() => empty),
      env.DB.prepare(
        "SELECT local_date, check_in_time, check_out_time FROM workout_sessions WHERE deleted_at IS NULL AND local_date BETWEEN ? AND ?"
      ).bind(fetchFrom, to).all<Row>().catch(() => empty),
      env.DB.prepare(
        "SELECT entry_local_date AS local_date, total_net_pnl_usdt, status FROM trades WHERE deleted_at IS NULL AND entry_local_date BETWEEN ? AND ?"
      ).bind(fetchFrom, to).all<Row>().catch(() => empty),
      env.DB.prepare(
        "SELECT local_date, stress_level, focus_level, rule_adherence FROM trade_checkins WHERE local_date BETWEEN ? AND ?"
      ).bind(fetchFrom, to).all<Row>().catch(() => empty),
    ]);

  const awakeningsByLog = new Map<number, Row[]>();
  for (const a of awakeRes.results) {
    const id = Number(a.sleep_log_id);
    awakeningsByLog.set(id, [...(awakeningsByLog.get(id) ?? []), a]);
  }
  const dreamsByLog = new Map<number, number>(
    dreamRes.results.map((d) => [Number(d.sleep_log_id), Number(d.cnt)])
  );
  const { sessions: allSessions, naps: allNaps } = sessionsFromRows(
    sleepRes.results, awakeningsByLog, dreamsByLog, tz
  );
  const sessions = allSessions.filter((s) => s.date >= from && s.date <= to);
  const complete = sessions.filter((s) => s.complete);
  const naps = allNaps.filter((n) => String(n.local_date) >= from && String(n.local_date) <= to);

  // --- Summary averages (each with its own n) ---
  const morningAvg = (key: string) => metricAvg(complete.map((s) => s.morning[key] ?? null));
  const summary = {
    tst_minutes: metricAvg(complete.map((s) => s.tst_minutes), 0),
    tib_minutes: metricAvg(complete.map((s) => s.tib_minutes), 0),
    efficiency_pct: metricAvg(complete.map((s) => s.efficiency_pct)),
    latency_minutes: metricAvg(complete.map((s) => s.latency_minutes), 0),
    waso_minutes: metricAvg(complete.map((s) => s.waso_minutes), 0),
    awakenings_count: metricAvg(complete.map((s) => s.awakenings_count), 2),
    quality_overall: metricAvg(complete.map((s) => s.quality_overall)),
    quality_satisfaction: metricAvg(complete.map((s) => s.quality_satisfaction)),
    restfulness: metricAvg(complete.map((s) => s.restfulness)),
    morning_energy: metricAvg(complete.map((s) => s.morning_energy)),
    legacy_quality_1_5: metricAvg(complete.map((s) => s.legacy_quality), 2),
    legacy_energy_1_5: metricAvg(complete.map((s) => s.legacy_energy), 2),
    morning: {
      sleepiness: morningAvg("morning_sleepiness_score"),
      physical_fatigue: morningAvg("physical_fatigue_score"),
      mental_fatigue: morningAvg("mental_fatigue_score"),
      concentration: morningAvg("concentration_score"),
      mood: morningAvg("morning_mood_score"),
      motivation: morningAvg("motivation_score"),
    },
  };

  const tstValues = complete.map((s) => s.tst_minutes).filter((v): v is number => v !== null);
  const debt = {
    target_minutes: target,
    nights_with_tst: tstValues.length,
    nights_complete: complete.length,
    days_in_range: spanDays,
    coverage_pct: spanDays ? Math.round((tstValues.length / spanDays) * 1000) / 10 : null,
    total_balance_minutes: tstValues.length
      ? Math.round(tstValues.reduce((a, d) => a + (d - target), 0))
      : null,
    total_debt_minutes: tstValues.length
      ? Math.round(tstValues.reduce((a, d) => a + Math.max(0, target - d), 0))
      : null,
    avg_nightly_balance_minutes: tstValues.length
      ? Math.round(tstValues.reduce((a, d) => a + (d - target), 0) / tstValues.length)
      : null,
    nights_below_target: tstValues.filter((d) => d < target).length,
    note: "بدهی فقط روی شب‌هایی حساب شده که مدت خوابشان ثبت شده؛ شب ثبت‌نشده نه بدهی است نه خواب کامل.",
  };

  const consistency = consistencyOf(
    complete, settings.sleep_target_bedtime, settings.sleep_target_wake_time, settings.weekend_days
  );

  // --- Trends: daily series, Saturday weeks, Jalali months ---
  const byDate = new Map(complete.map((s) => [s.date, s]));
  const daily = Array.from({ length: spanDays }, (_, i) => {
    const date = addDaysToLocalDate(from, i);
    const s = byDate.get(date);
    return {
      date,
      tst_minutes: s?.tst_minutes ?? null,
      tib_minutes: s?.tib_minutes ?? null,
      efficiency_pct: s?.efficiency_pct ?? null,
      latency_minutes: s?.latency_minutes ?? null,
      quality_overall: s?.quality_overall ?? null,
      morning_energy: s?.morning_energy ?? null,
      bedtime_clock: s?.bedtime_clock ?? null,
      wake_clock: s?.wake_clock ?? null,
    };
  });
  const trendBucket = (keyOf: (date: string) => string, labelOf: (key: string, ss: SleepSession[]) => Record<string, unknown>) => {
    const groups = new Map<string, SleepSession[]>();
    for (const s of complete) groups.set(keyOf(s.date), [...(groups.get(keyOf(s.date)) ?? []), s]);
    return [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, ss]) => ({
      key,
      ...labelOf(key, ss),
      nights: ss.length,
      tst_minutes: metricAvg(ss.map((s) => s.tst_minutes), 0),
      efficiency_pct: metricAvg(ss.map((s) => s.efficiency_pct)),
      latency_minutes: metricAvg(ss.map((s) => s.latency_minutes), 0),
      quality_overall: metricAvg(ss.map((s) => s.quality_overall)),
      morning_energy: metricAvg(ss.map((s) => s.morning_energy)),
    }));
  };
  const weekly = trendBucket(weekStartOf, (key) => ({ week_start: key }));
  const monthly = trendBucket(
    (d) => jalaliMonthOf(d).key,
    (key, ss) => {
      const { jy, jm } = jalaliMonthOf(ss[0]!.date);
      return { jalali_year: jy, jalali_month: jm, month_key: key };
    }
  );

  const distribution = {
    tst: bucketize(complete, (s) => s.tst_minutes, [
      { key: "lt6h", label_fa: "کمتر از ۶ ساعت", test: (v) => v < 360 },
      { key: "6_7h", label_fa: "۶ تا ۷ ساعت", test: (v) => v >= 360 && v < 420 },
      { key: "7_8h", label_fa: "۷ تا ۸ ساعت", test: (v) => v >= 420 && v < 480 },
      { key: "8_9h", label_fa: "۸ تا ۹ ساعت", test: (v) => v >= 480 && v < 540 },
      { key: "gte9h", label_fa: "۹ ساعت و بیشتر", test: (v) => v >= 540 },
    ]),
    quality_overall: bucketize(complete, (s) => s.quality_overall, [
      { key: "1_3", label_fa: "۱ تا ۳", test: (v) => v <= 3 },
      { key: "4_6", label_fa: "۴ تا ۶", test: (v) => v >= 4 && v <= 6 },
      { key: "7_8", label_fa: "۷ تا ۸", test: (v) => v >= 7 && v <= 8 },
      { key: "9_10", label_fa: "۹ تا ۱۰", test: (v) => v >= 9 },
    ]),
    latency: bucketize(complete, (s) => s.latency_minutes, [
      { key: "le15", label_fa: "تا ۱۵ دقیقه", test: (v) => v <= 15 },
      { key: "16_30", label_fa: "۱۶ تا ۳۰ دقیقه", test: (v) => v > 15 && v <= 30 },
      { key: "31_60", label_fa: "۳۱ تا ۶۰ دقیقه", test: (v) => v > 30 && v <= 60 },
      { key: "gt60", label_fa: "بیش از ۶۰ دقیقه", test: (v) => v > 60 },
    ]),
    efficiency: bucketize(complete, (s) => s.efficiency_pct, [
      { key: "lt75", label_fa: "کمتر از ۷۵٪", test: (v) => v < 75 },
      { key: "75_85", label_fa: "۷۵ تا ۸۵٪", test: (v) => v >= 75 && v < 85 },
      { key: "85_90", label_fa: "۸۵ تا ۹۰٪", test: (v) => v >= 85 && v < 90 },
      { key: "gte90", label_fa: "۹۰٪ و بیشتر", test: (v) => v >= 90 },
    ]),
  };

  // --- Baseline: last 7 days vs the configurable window before them ---
  const recent = allSessions.filter((s) => s.complete && s.date >= recentFrom && s.date <= to);
  const baseline = allSessions.filter(
    (s) => s.complete && s.date >= baselineFrom && s.date < recentFrom
  );
  const baselineMetric = (of: (s: SleepSession) => number | null, digits = 0) => {
    const r = metricAvg(recent.map(of), digits);
    const b = metricAvg(baseline.map(of), digits);
    const enough = r.n >= 3 && b.n >= 3;
    return {
      recent: r,
      baseline: b,
      delta: enough && r.avg !== null && b.avg !== null
        ? Math.round((r.avg - b.avg) * 10) / 10
        : null,
      enough,
    };
  };
  const baselineComparison = {
    baseline_days: baselineDays,
    recent_range: { from: recentFrom, to },
    baseline_range: { from: baselineFrom, to: addDaysToLocalDate(recentFrom, -1) },
    recent_nights: recent.length,
    baseline_nights: baseline.length,
    tst_minutes: baselineMetric((s) => s.tst_minutes),
    quality_overall: baselineMetric((s) => s.quality_overall, 1),
    efficiency_pct: baselineMetric((s) => s.efficiency_pct, 1),
    latency_minutes: baselineMetric((s) => s.latency_minutes),
    morning_energy: baselineMetric((s) => s.morning_energy, 1),
    note: "مقایسه فقط وقتی هر دو طرف دست‌کم ۳ شب دارای آن شاخص داشته باشند عدد می‌دهد.",
  };

  // --- Cross-domain day aggregates ---
  const dayAvg = (rows: Row[], key: string, filter?: (r: Row) => boolean) => {
    const map = new Map<string, number[]>();
    for (const r of rows) {
      if (filter && !filter(r)) continue;
      const v = fnum(r[key]);
      if (v === null) continue;
      const d = String(r.local_date);
      map.set(d, [...(map.get(d) ?? []), v]);
    }
    return new Map([...map.entries()].map(([d, xs]) => [d, xs.reduce((a, b) => a + b, 0) / xs.length]));
  };
  const daySum = (rows: Row[], key: string) => {
    const map = new Map<string, number>();
    for (const r of rows) {
      const v = fnum(r[key]);
      if (v === null) continue;
      const d = String(r.local_date);
      map.set(d, (map.get(d) ?? 0) + v);
    }
    return map;
  };
  const dayCount = (rows: Row[]) => {
    const map = new Map<string, number>();
    for (const r of rows) {
      const d = String(r.local_date);
      map.set(d, (map.get(d) ?? 0) + 1);
    }
    return map;
  };
  const emotionByDay = dayAvg(emotionRes.results, "mood_score");
  const hungerByDay = dayAvg(mealRes.results, "hunger_score", (r) => r.type === "pre_meal");
  const mindfulnessByDay = dayAvg(mealRes.results, "mindfulness_score", (r) => r.type === "post_meal");
  const distractionByDay = dayAvg(mealRes.results, "distraction_score", (r) => r.type === "post_meal");
  const activityByDay = daySum(activityRes.results, "duration_minutes");
  const workoutByDay = dayCount(workoutRes.results);
  const pnlByDay = daySum(tradeRes.results.filter((r) => r.status !== "open"), "total_net_pnl_usdt");
  const ruleByDay = dayAvg(checkinRes.results, "rule_adherence");
  const tradeStressByDay = dayAvg(checkinRes.results, "stress_level");

  const factor = (s: SleepSession, key: string) => fnum(s.factors[key]);
  const bedClockShifted = (s: SleepSession) => {
    if (!s.bedtime_clock) return null;
    const [h, m] = s.bedtime_clock.split(":").map(Number);
    const mins = h! * 60 + m!;
    return mins < 720 ? mins + 1440 : mins; // 00:30 counts after 23:30
  };
  const sameDay = (map: Map<string, number>) => (s: SleepSession) => map.get(s.date) ?? null;
  const prevDay = (map: Map<string, number>) => (s: SleepSession) =>
    map.get(addDaysToLocalDate(s.date, -1)) ?? null;

  interface PatternDef {
    key: string;
    group: "behavioral" | "psychological" | "cross_sleep_to_day" | "cross_day_to_sleep";
    label_fa: string;
    temporal_fa: string;
    x: (s: SleepSession) => number | null;
    y: (s: SleepSession) => number | null;
  }
  const defs: PatternDef[] = [
    // Behavioral: evening factor -> that night.
    { key: "caffeine_timing_latency", group: "behavioral", label_fa: "فاصله آخرین کافئین تا تخت و زمان به‌خواب‌رفتن", temporal_fa: "عامل عصر ← همان شب", x: (s) => factor(s, "caffeine_hours_before_bed"), y: (s) => s.latency_minutes },
    { key: "caffeine_amount_quality", group: "behavioral", label_fa: "مقدار کافئین و کیفیت کلی خواب", temporal_fa: "عامل عصر ← همان شب", x: (s) => factor(s, "caffeine_mg"), y: (s) => s.quality_overall },
    { key: "alcohol_efficiency", group: "behavioral", label_fa: "الکل و بازده خواب", temporal_fa: "عامل عصر ← همان شب", x: (s) => factor(s, "alcohol_units"), y: (s) => s.efficiency_pct },
    { key: "exercise_minutes_tst", group: "behavioral", label_fa: "دقیقه ورزش آن روز و مدت خواب", temporal_fa: "عامل روز ← همان شب", x: (s) => factor(s, "exercise_minutes"), y: (s) => s.tst_minutes },
    { key: "exercise_timing_latency", group: "behavioral", label_fa: "فاصله آخرین ورزش تا تخت و زمان به‌خواب‌رفتن", temporal_fa: "عامل روز ← همان شب", x: (s) => factor(s, "exercise_hours_before_bed"), y: (s) => s.latency_minutes },
    { key: "nap_latency", group: "behavioral", label_fa: "چرت روزانه و زمان به‌خواب‌رفتن", temporal_fa: "عامل روز ← همان شب", x: (s) => factor(s, "nap_minutes_daytime"), y: (s) => s.latency_minutes },
    { key: "screen_latency", group: "behavioral", label_fa: "صفحه‌نمایش قبل تخت و زمان به‌خواب‌رفتن", temporal_fa: "عامل شب ← همان شب", x: (s) => factor(s, "screen_minutes_before_bed"), y: (s) => s.latency_minutes },
    { key: "last_meal_efficiency", group: "behavioral", label_fa: "فاصله آخرین غذا تا تخت و بازده خواب", temporal_fa: "عامل عصر ← همان شب", x: (s) => factor(s, "last_meal_hours_before_bed"), y: (s) => s.efficiency_pct },
    { key: "bedtime_tst", group: "behavioral", label_fa: "دیرتر به تخت رفتن و مدت خواب", temporal_fa: "همان شب", x: bedClockShifted, y: (s) => s.tst_minutes },
    // Psychological.
    { key: "stress_latency", group: "psychological", label_fa: "استرس قبل خواب و زمان به‌خواب‌رفتن", temporal_fa: "عامل شب ← همان شب", x: (s) => factor(s, "stress_score"), y: (s) => s.latency_minutes },
    { key: "stress_quality", group: "psychological", label_fa: "استرس قبل خواب و کیفیت کلی", temporal_fa: "عامل شب ← همان شب", x: (s) => factor(s, "stress_score"), y: (s) => s.quality_overall },
    { key: "evening_mood_quality", group: "psychological", label_fa: "خلق عصر و کیفیت کلی خواب", temporal_fa: "عامل عصر ← همان شب", x: (s) => factor(s, "evening_mood_score"), y: (s) => s.quality_overall },
    { key: "quality_morning_mood", group: "psychological", label_fa: "کیفیت کلی و خلق صبح", temporal_fa: "همان صبح (همراهی، نه جهت قطعی)", x: (s) => s.quality_overall, y: (s) => s.morning.morning_mood_score ?? null },
    { key: "tst_concentration", group: "psychological", label_fa: "مدت خواب و تمرکز صبح", temporal_fa: "شب ← صبح همان روز", x: (s) => s.tst_minutes, y: (s) => s.morning.concentration_score ?? null },
    { key: "tst_sleepiness", group: "psychological", label_fa: "مدت خواب و خواب‌آلودگی صبح", temporal_fa: "شب ← صبح همان روز", x: (s) => s.tst_minutes, y: (s) => s.morning.morning_sleepiness_score ?? null },
    // Cross: night ending morning D -> daytime D.
    { key: "tst_emotion_day", group: "cross_sleep_to_day", label_fa: "مدت خواب و خلق ثبت‌شده همان روز", temporal_fa: "خواب منتهی به صبح روز ← همان روز", x: (s) => s.tst_minutes, y: sameDay(emotionByDay) },
    { key: "quality_emotion_day", group: "cross_sleep_to_day", label_fa: "کیفیت خواب و خلق همان روز", temporal_fa: "خواب منتهی به صبح روز ← همان روز", x: (s) => s.quality_overall, y: sameDay(emotionByDay) },
    { key: "tst_hunger_day", group: "cross_sleep_to_day", label_fa: "مدت خواب و گرسنگی وعده‌های همان روز", temporal_fa: "خواب منتهی به صبح روز ← همان روز", x: (s) => s.tst_minutes, y: sameDay(hungerByDay) },
    { key: "tst_mindfulness_day", group: "cross_sleep_to_day", label_fa: "مدت خواب و ذهن‌آگاهی غذای همان روز", temporal_fa: "خواب منتهی به صبح روز ← همان روز", x: (s) => s.tst_minutes, y: sameDay(mindfulnessByDay) },
    { key: "tst_distraction_day", group: "cross_sleep_to_day", label_fa: "مدت خواب و حواس‌پرتی غذای همان روز", temporal_fa: "خواب منتهی به صبح روز ← همان روز", x: (s) => s.tst_minutes, y: sameDay(distractionByDay) },
    { key: "tst_activity_day", group: "cross_sleep_to_day", label_fa: "مدت خواب و دقیقه فعالیت همان روز", temporal_fa: "خواب منتهی به صبح روز ← همان روز", x: (s) => s.tst_minutes, y: sameDay(activityByDay) },
    { key: "morning_energy_activity_day", group: "cross_sleep_to_day", label_fa: "انرژی صبح و دقیقه فعالیت همان روز", temporal_fa: "صبح ← همان روز", x: (s) => s.morning_energy, y: sameDay(activityByDay) },
    { key: "tst_trading_pnl_day", group: "cross_sleep_to_day", label_fa: "مدت خواب و PnL ترید همان روز", temporal_fa: "خواب منتهی به صبح روز ← ترید همان روز", x: (s) => s.tst_minutes, y: sameDay(pnlByDay) },
    { key: "quality_rule_adherence_day", group: "cross_sleep_to_day", label_fa: "کیفیت خواب و پایبندی به قانون ترید همان روز", temporal_fa: "خواب منتهی به صبح روز ← ترید همان روز", x: (s) => s.quality_overall, y: sameDay(ruleByDay) },
    // Cross: daytime D-1 -> night ending morning D.
    { key: "emotion_prev_quality", group: "cross_day_to_sleep", label_fa: "خلق روز قبل و کیفیت خواب آن شب", temporal_fa: "روز قبل ← شب منتهی به صبح بعد", x: prevDay(emotionByDay), y: (s) => s.quality_overall },
    { key: "activity_prev_tst", group: "cross_day_to_sleep", label_fa: "دقیقه فعالیت روز قبل و مدت خواب آن شب", temporal_fa: "روز قبل ← شب منتهی به صبح بعد", x: prevDay(activityByDay), y: (s) => s.tst_minutes },
    { key: "workout_prev_quality", group: "cross_day_to_sleep", label_fa: "جلسه باشگاه روز قبل و کیفیت خواب آن شب", temporal_fa: "روز قبل ← شب منتهی به صبح بعد", x: prevDay(workoutByDay), y: (s) => s.quality_overall },
    { key: "trading_pnl_prev_latency", group: "cross_day_to_sleep", label_fa: "PnL ترید روز قبل و زمان به‌خواب‌رفتن آن شب", temporal_fa: "روز قبل ← شب منتهی به صبح بعد", x: prevDay(pnlByDay), y: (s) => s.latency_minutes },
    { key: "trading_stress_prev_latency", group: "cross_day_to_sleep", label_fa: "استرس چک‌این ترید روز قبل و زمان به‌خواب‌رفتن", temporal_fa: "روز قبل ← شب منتهی به صبح بعد", x: prevDay(tradeStressByDay), y: (s) => s.latency_minutes },
  ];
  const patterns = defs.map((d) => ({
    key: d.key,
    group: d.group,
    label_fa: d.label_fa,
    temporal_fa: d.temporal_fa,
    ...paired(complete, (s) => s.date, d.x, d.y),
  }));

  const categorical = {
    environment_noise: groupMeans(complete, (s) => String(s.factors.environment_noise ?? ""), {
      quiet: "ساکت", moderate: "متوسط", noisy: "پرسروصدا",
    }),
    environment_light: groupMeans(complete, (s) => String(s.factors.environment_light ?? ""), {
      dark: "تاریک", dim: "کم‌نور", bright: "روشن",
    }),
    environment_temperature: groupMeans(complete, (s) => String(s.factors.environment_temperature ?? ""), {
      cold: "سرد", comfortable: "مناسب", warm: "گرم", hot: "داغ",
    }),
    medication_status: groupMeans(complete, (s) => String(s.factors.medication_status ?? ""), {
      none: "دارو/مکمل شب نخوردم", taken: "دارو/مکمل شب خوردم",
    }),
  };

  // Cautious descriptive insights only: enough data + at least a moderate
  // association. Wording is association, never cause or diagnosis.
  const insights: { text_fa: string; n: number; range: { from: string; to: string } | null }[] = [];
  const strong = patterns
    .filter((p) => p.enough && p.r !== null && Math.abs(p.r) >= 0.3)
    .sort((a, b) => Math.abs(b.r!) - Math.abs(a.r!))
    .slice(0, 5);
  for (const p of strong) {
    insights.push({
      text_fa: `در داده‌های ثبت‌شده، «${p.label_fa}» همراهی نشان می‌دهد: ${p.r! > 0 ? "با بیشتر شدن یکی، دیگری هم بیشتر دیده شده است" : "با بیشتر شدن یکی، دیگری کمتر دیده شده است"} (r=${p.r}، ${p.n} شب). این همراهی است، نه علت و معلول.`,
      n: p.n,
      range: p.range,
    });
  }
  if (baselineComparison.tst_minutes.enough && baselineComparison.tst_minutes.delta !== null &&
      Math.abs(baselineComparison.tst_minutes.delta) >= 30) {
    insights.push({
      text_fa: `میانگین مدت خواب ۷ روز اخیر ${Math.abs(baselineComparison.tst_minutes.delta)} دقیقه ${baselineComparison.tst_minutes.delta > 0 ? "بیشتر" : "کمتر"} از خط مبنای ${baselineDays} روزه پیش از آن است (۷ روز: ${baselineComparison.tst_minutes.recent.n} شب، مبنا: ${baselineComparison.tst_minutes.baseline.n} شب).`,
      n: baselineComparison.tst_minutes.recent.n + baselineComparison.tst_minutes.baseline.n,
      range: { from: baselineFrom, to },
    });
  }

  const napDurations = naps.map((n) => fnum(n.duration_minutes)).filter((v): v is number => v !== null);

  return {
    ok: true,
    version: "1.1.8",
    range: { from, to, days: spanDays },
    timezone: tz,
    settings: {
      sleep_target_minutes: target,
      sleep_baseline_days: baselineDays,
      sleep_target_bedtime: settings.sleep_target_bedtime,
      sleep_target_wake_time: settings.sleep_target_wake_time,
    },
    nights_complete: complete.length,
    nights_incomplete: sessions.length - complete.length,
    enough_data: complete.length >= 5,
    summary,
    debt,
    consistency,
    distribution,
    trends: { daily, weekly, monthly },
    baseline: baselineComparison,
    patterns,
    categorical,
    insights,
    naps: {
      count: naps.length,
      total_minutes: napDurations.length ? napDurations.reduce((a, b) => a + b, 0) : null,
      avg_minutes: napDurations.length
        ? Math.round(napDurations.reduce((a, b) => a + b, 0) / napDurations.length)
        : null,
      n_with_duration: napDurations.length,
    },
    sessions: [...sessions].reverse(),
    note: "همبستگی یعنی همراهی در داده‌های ثبت‌شده، نه علت و معلول و نه تشخیص پزشکی. داده ثبت‌نشده صفر حساب نشده است؛ هر شاخص n خودش را دارد.",
  };
}
