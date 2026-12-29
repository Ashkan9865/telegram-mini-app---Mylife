import type { Env } from "../types.ts";
import { AppError } from "../lib/errors.ts";
import {
  localHourOf,
  mapEmotionRow,
  mean,
  median,
  metricAvg,
  pearsonPairs,
  round1,
  round2,
  stddev,
  type EmotionEntryView,
} from "../lib/emotionJournal.ts";
import { jalaliMonthOf, weekStartOf } from "../lib/sleepJournal.ts";
import { addDaysToLocalDate, isValidIsoDateString, toLocalDate } from "../lib/time.ts";

/**
 * GET /api/emotion-journal/insights — Emotion Journal dashboard (V1.1.9).
 *
 * Query: ?days=30 (default) OR ?from=YYYY-MM-DD&to=YYYY-MM-DD (local dates).
 * Metrics are neutral descriptions only: frequency and intensity per
 * emotion, variability of the daily mood average, trigger/behavior/need
 * frequency, time-of-day and weekday patterns, intensity recovery time,
 * and cross-journal associations with explicit temporal direction:
 * - a night ending on morning D precedes daytime D;
 * - an emotion entry precedes the meal / trade check-in / expense it is
 *   paired with (latest entry within 12h before it);
 * - daytime D precedes the night ending on morning D+1.
 * Missing values are excluded pair by pair, never zero-filled. Below 5
 * pairs a pattern reports "not enough data" instead of a number.
 * Association is never causation and nothing here is a diagnosis.
 * Sensitive free text (body, thoughts, context) never enters this payload.
 */

type Row = Record<string, unknown>;
const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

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
      throw new AppError("بازه تاریخ تحلیل احساس معتبر نیست", 400, "VALIDATION_ERROR");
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
    throw new AppError("بازه تحلیل احساس حداکثر ۳۶۶ روز است", 400, "VALIDATION_ERROR");
  }
  return { from, to, spanDays };
}

const maxIntensityOf = (e: EmotionEntryView): number | null => {
  const xs = e.emotions.map((x) => x.intensity).filter((v): v is number => v !== null);
  return xs.length ? Math.max(...xs) : null;
};
const emotionIntensityOf = (e: EmotionEntryView, name: string): number | null =>
  e.emotions.find((x) => x.name === name)?.intensity ?? null;

export async function getEmotionInsights(request: Request, env: Env, tz: string) {
  const { from, to, spanDays } = parseRange(request, tz);
  // One spare day on each side for cross-journal temporal pairing.
  const fetchFrom = addDaysToLocalDate(from, -1);
  const fetchTo = addDaysToLocalDate(to, 1);
  const empty = { results: [] as Row[] };
  const query = (sql: string) =>
    env.DB.prepare(sql).bind(fetchFrom, fetchTo).all<Row>().catch(() => empty);

  const [emotionRes, sleepRes, mealRes, checkinRes, financeRes, activityRes, workoutRes] =
    await Promise.all([
      query(
        "SELECT * FROM emotion_journal_entries WHERE deleted_at IS NULL AND local_date BETWEEN ? AND ? ORDER BY timestamp ASC, id ASC"
      ),
      query(
        "SELECT local_date, type, timestamp, duration_minutes, quality_score, quality_overall_score, stress_score FROM sleep_logs WHERE deleted_at IS NULL AND local_date BETWEEN ? AND ?"
      ),
      query(
        "SELECT local_date, type, timestamp, hunger_score, distraction_score, enjoyment_score FROM meal_logs WHERE deleted_at IS NULL AND local_date BETWEEN ? AND ?"
      ),
      query(
        "SELECT local_date, timestamp, rule_adherence FROM trade_checkins WHERE local_date BETWEEN ? AND ?"
      ),
      query(
        "SELECT local_date, timestamp, kind, currency, amount_minor, is_transfer FROM finance_logs WHERE deleted_at IS NULL AND local_date BETWEEN ? AND ?"
      ),
      query(
        "SELECT local_date, timestamp, duration_minutes FROM activity_logs WHERE deleted_at IS NULL AND local_date BETWEEN ? AND ?"
      ),
      query(
        "SELECT local_date, check_in_time, check_out_time FROM workout_sessions WHERE deleted_at IS NULL AND local_date BETWEEN ? AND ?"
      ),
    ]);

  const allEntries = emotionRes.results.map(mapEmotionRow);
  const entries = allEntries.filter((e) => e.local_date >= from && e.local_date <= to);
  const dates = Array.from({ length: spanDays }, (_, i) => addDaysToLocalDate(from, i));
  const byDate = new Map<string, EmotionEntryView[]>();
  for (const e of entries) byDate.set(e.local_date, [...(byDate.get(e.local_date) ?? []), e]);

  // --- Summary + variability (neutral numbers, each with its own n) ---
  const dailyMood = dates.map((date) => ({
    date,
    mood: metricAvg((byDate.get(date) ?? []).map((e) => e.mood_score), 2),
    entries: (byDate.get(date) ?? []).length,
    max_intensity: metricAvg((byDate.get(date) ?? []).map(maxIntensityOf), 1),
  }));
  const moodDailyValues = dailyMood
    .map((d) => d.mood.avg)
    .filter((v): v is number => v !== null);
  const successiveChanges: number[] = [];
  for (let i = 1; i < dailyMood.length; i++) {
    const a = dailyMood[i - 1]!.mood.avg;
    const b = dailyMood[i]!.mood.avg;
    if (a !== null && b !== null) successiveChanges.push(Math.abs(b - a));
  }
  const dailyStd = stddev(moodDailyValues);
  const summary = {
    entries: entries.length,
    days_with_entries: byDate.size,
    days_in_range: spanDays,
    coverage_pct: spanDays ? round1((byDate.size / spanDays) * 100) : null,
    mood: metricAvg(entries.map((e) => e.mood_score), 2),
    intensity: metricAvg(entries.flatMap((e) => e.emotions.map((x) => x.intensity)), 1),
    entries_by_kind: {
      quick: entries.filter((e) => e.entry_kind === "quick").length,
      detailed: entries.filter((e) => e.entry_kind === "detailed").length,
      reflection: entries.filter((e) => e.entry_kind === "reflection").length,
    },
    variability: {
      daily_mood_stddev: dailyStd === null ? null : round2(dailyStd),
      mean_abs_daily_change: successiveChanges.length
        ? round2(mean(successiveChanges)!)
        : null,
      n_days: moodDailyValues.length,
      enough: moodDailyValues.length >= 5,
    },
  };

  // --- Per-emotion frequency / intensity (names only, no group labels) ---
  interface EmotionAgg {
    name: string; group: string; order: number | null; count: number;
    intensities: number[]; days: Set<string>; last_date: string;
  }
  const emotionAgg = new Map<string, EmotionAgg>();
  for (const e of entries) {
    for (const x of e.emotions) {
      const agg = emotionAgg.get(x.name) ?? {
        name: x.name, group: x.group, order: x.order, count: 0,
        intensities: [], days: new Set<string>(), last_date: e.local_date,
      };
      agg.count += 1;
      if (x.intensity !== null) agg.intensities.push(x.intensity);
      agg.days.add(e.local_date);
      if (e.local_date > agg.last_date) agg.last_date = e.local_date;
      emotionAgg.set(x.name, agg);
    }
  }
  const emotions = [...emotionAgg.values()]
    .sort((a, b) => b.count - a.count || (a.order ?? 999) - (b.order ?? 999))
    .map((a) => ({
      name: a.name,
      group: a.group,
      order: a.order,
      count: a.count,
      pct_of_entries: entries.length ? round1((a.count / entries.length) * 100) : null,
      days_present: a.days.size,
      intensity: {
        ...metricAvg(a.intensities, 1),
        max: a.intensities.length ? Math.max(...a.intensities) : null,
      },
      last_date: a.last_date,
    }));

  const frequencyList = (pick: (e: EmotionEntryView) => string[]) => {
    const agg = new Map<string, { name: string; count: number; moods: (number | null)[]; last_date: string }>();
    for (const e of entries) {
      for (const name of pick(e)) {
        const a = agg.get(name) ?? { name, count: 0, moods: [], last_date: e.local_date };
        a.count += 1;
        a.moods.push(e.mood_score);
        if (e.local_date > a.last_date) a.last_date = e.local_date;
        agg.set(name, a);
      }
    }
    return [...agg.values()]
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "fa"))
      .map((a) => ({
        name: a.name,
        count: a.count,
        pct_of_entries: entries.length ? round1((a.count / entries.length) * 100) : null,
        mood_when_present: metricAvg(a.moods, 2),
        last_date: a.last_date,
      }));
  };
  const triggers = frequencyList((e) => e.triggers);
  const behaviors = frequencyList((e) => e.behaviors);
  const needs = frequencyList((e) => e.needs);

  // --- Time of day + weekday ---
  const buckets = [
    { key: "morning", label_fa: "صبح", test: (h: number) => h >= 5 && h < 12 },
    { key: "midday", label_fa: "ظهر و بعدازظهر", test: (h: number) => h >= 12 && h < 17 },
    { key: "evening", label_fa: "عصر", test: (h: number) => h >= 17 && h < 21 },
    { key: "night", label_fa: "شب", test: (h: number) => h >= 21 || h < 5 },
  ];
  const timeOfDay = buckets.map((b) => {
    const inBucket = entries.filter((e) => {
      const h = localHourOf(e.timestamp, tz);
      return h !== null && b.test(h);
    });
    const counts = new Map<string, number>();
    for (const e of inBucket) for (const x of e.emotions) counts.set(x.name, (counts.get(x.name) ?? 0) + 1);
    return {
      key: b.key,
      label_fa: b.label_fa,
      entries: inBucket.length,
      mood: metricAvg(inBucket.map((e) => e.mood_score), 2),
      intensity: metricAvg(inBucket.flatMap((e) => e.emotions.map((x) => x.intensity)), 1),
      top_emotions: [...counts.entries()]
        .sort((a, c) => c[1] - a[1])
        .slice(0, 3)
        .map(([name, count]) => ({ name, count })),
    };
  });
  const weekdayNames = ["شنبه", "یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه"];
  const weekday = weekdayNames.map((label, i) => {
    // Persian week starts Saturday; getUTCDay: 0 Sun .. 6 Sat.
    const jsDay = (6 + i) % 7;
    const inDay = entries.filter(
      (e) => new Date(`${e.local_date}T12:00:00Z`).getUTCDay() === jsDay
    );
    return {
      key: `wd${i}`,
      label_fa: label,
      entries: inDay.length,
      mood: metricAvg(inDay.map((e) => e.mood_score), 2),
    };
  });

  // --- Trends: daily, Saturday weeks, Jalali months, per-emotion daily ---
  const bucketTrend = (keyOf: (date: string) => string, extra: (key: string, ds: string[]) => Row) => {
    const groups = new Map<string, string[]>();
    for (const d of dates) {
      const k = keyOf(d);
      groups.set(k, [...(groups.get(k) ?? []), d]);
    }
    return [...groups.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, ds]) => {
        const inBucket = ds.flatMap((d) => byDate.get(d) ?? []);
        const counts = new Map<string, number>();
        for (const e of inBucket) for (const x of e.emotions) counts.set(x.name, (counts.get(x.name) ?? 0) + 1);
        return {
          key,
          ...extra(key, ds),
          entries: inBucket.length,
          days_with_entries: ds.filter((d) => byDate.has(d)).length,
          mood: metricAvg(inBucket.map((e) => e.mood_score), 2),
          intensity: metricAvg(inBucket.flatMap((e) => e.emotions.map((x) => x.intensity)), 1),
          top_emotions: [...counts.entries()]
            .sort((a, c) => c[1] - a[1])
            .slice(0, 3)
            .map(([name, count]) => ({ name, count })),
        };
      });
  };
  const weekly = bucketTrend(weekStartOf, (key) => ({ week_start: key }));
  const monthly = bucketTrend(
    (d) => jalaliMonthOf(d).key,
    (key, ds) => {
      const { jy, jm } = jalaliMonthOf(ds[0]!);
      return { jalali_year: jy, jalali_month: jm, month_key: key };
    }
  );
  const emotionTrends = emotions.slice(0, 6).map((top) => ({
    name: top.name,
    daily: dates.map((date) => {
      const inDay = (byDate.get(date) ?? []).flatMap((e) =>
        e.emotions.filter((x) => x.name === top.name)
      );
      return {
        date,
        count: inDay.length,
        intensity: metricAvg(inDay.map((x) => x.intensity), 1),
      };
    }),
  }));

  // --- Intensity recovery: time until a high-intensity emotion settles ---
  interface Episode { start: EmotionEntryView; name: string; intensity: number; recoveredAt: string | null; hours: number | null }
  const episodes: Episode[] = [];
  const sorted = [...entries].sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id - b.id);
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i]!;
    const high = start.emotions
      .filter((x) => x.intensity !== null && x.intensity >= 8)
      .sort((a, b) => (b.intensity ?? 0) - (a.intensity ?? 0))[0];
    if (!high) continue;
    let recoveredAt: string | null = null;
    let recoveredIdx = -1;
    for (let j = i + 1; j < sorted.length; j++) {
      const next = sorted[j]!;
      const hours = (Date.parse(next.timestamp) - Date.parse(start.timestamp)) / 3600000;
      if (hours > 72) break;
      const later = emotionIntensityOf(next, high.name);
      if (later === null || later <= 4 || later <= high.intensity! - 3) {
        recoveredAt = next.timestamp;
        recoveredIdx = j;
        break;
      }
    }
    episodes.push({
      start,
      name: high.name,
      intensity: high.intensity!,
      recoveredAt,
      hours: recoveredAt
        ? round1((Date.parse(recoveredAt) - Date.parse(start.timestamp)) / 3600000)
        : null,
    });
    if (recoveredIdx > i) i = recoveredIdx; // episodes do not overlap
  }
  const recoveredHours = episodes.map((e) => e.hours).filter((v): v is number => v !== null);
  const recovery = {
    definition_fa:
      "از ثبت یک احساس با شدت ۸ یا بیشتر تا ثبت بعدی (حداکثر ۷۲ ساعت بعد) که همان احساس در آن نیست یا شدتش دست‌کم ۳ واحد کمتر شده است.",
    episodes: episodes.length,
    recovered: recoveredHours.length,
    median_hours: recoveredHours.length ? round1(median(recoveredHours)!) : null,
    avg_hours: recoveredHours.length ? round1(mean(recoveredHours)!) : null,
    enough: recoveredHours.length >= 5,
  };

  // --- Cross-journal day aggregates ---
  const moodByDay = new Map(dailyMood.filter((d) => d.mood.avg !== null).map((d) => [d.date, d.mood.avg!]));
  const intensityByDay = new Map(
    dailyMood.filter((d) => d.max_intensity.avg !== null).map((d) => [d.date, d.max_intensity.avg!])
  );
  const sleepPostByDay = new Map<string, Row>();
  const sleepPreByDay = new Map<string, Row>();
  for (const r of sleepRes.results) {
    if (r.type === "post_sleep") sleepPostByDay.set(String(r.local_date), r);
    if (r.type === "pre_sleep") sleepPreByDay.set(String(r.local_date), r);
  }
  const sleepQuality = (r: Row | undefined): number | null => {
    if (!r) return null;
    const overall = num(r.quality_overall_score);
    if (overall !== null) return overall;
    const legacy = num(r.quality_score);
    return legacy === null ? null : legacy * 2;
  };
  const dayAvgOf = (rows: Row[], key: string, filter?: (r: Row) => boolean) => {
    const map = new Map<string, number[]>();
    for (const r of rows) {
      if (filter && !filter(r)) continue;
      const v = num(r[key]);
      if (v === null) continue;
      const d = String(r.local_date);
      map.set(d, [...(map.get(d) ?? []), v]);
    }
    return new Map([...map.entries()].map(([d, xs]) => [d, mean(xs)!]));
  };
  const distractionByDay = dayAvgOf(mealRes.results, "distraction_score", (r) => r.type === "post_meal");
  const activityMinutesByDay = new Map<string, number>();
  for (const r of activityRes.results) {
    const v = num(r.duration_minutes);
    if (v === null) continue;
    const d = String(r.local_date);
    activityMinutesByDay.set(d, (activityMinutesByDay.get(d) ?? 0) + v);
  }
  const workoutMinutesByDay = new Map<string, number>();
  for (const r of workoutRes.results) {
    const start = Date.parse(String(r.check_in_time ?? ""));
    const end = Date.parse(String(r.check_out_time ?? ""));
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) continue;
    const d = String(r.local_date);
    workoutMinutesByDay.set(d, (workoutMinutesByDay.get(d) ?? 0) + (end - start) / 60000);
  }
  // Morning (before 12) and evening (17+) mood per day, for change scores.
  const moodPartOfDay = (date: string, test: (h: number) => boolean): number | null => {
    const xs = (allEntries.filter((e) => e.local_date === date))
      .filter((e) => {
        const h = localHourOf(e.timestamp, tz);
        return h !== null && test(h);
      })
      .map((e) => e.mood_score)
      .filter((v): v is number => v !== null);
    return xs.length ? mean(xs) : null;
  };

  // Latest emotion entry strictly before a timestamp, within 12 hours.
  const sortedAll = [...allEntries].sort(
    (a, b) => a.timestamp.localeCompare(b.timestamp) || a.id - b.id
  );
  const entryBefore = (iso: string): EmotionEntryView | null => {
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return null;
    let best: EmotionEntryView | null = null;
    for (const e of sortedAll) {
      const et = Date.parse(e.timestamp);
      if (et >= t) break;
      if (t - et <= 12 * 3600000) best = e;
    }
    return best;
  };

  interface PatternDef {
    key: string;
    label_fa: string;
    temporal_fa: string;
    pairs: [number, number][];
    dates: string[];
  }
  const collect = (
    rows: { date: string; x: number | null; y: number | null }[]
  ): { pairs: [number, number][]; dates: string[] } => {
    const pairs: [number, number][] = [];
    const ds: string[] = [];
    for (const r of rows) {
      if (r.date < from || r.date > to) continue;
      if (r.x === null || r.y === null) continue;
      pairs.push([r.x, r.y]);
      ds.push(r.date);
    }
    return { pairs, dates: ds };
  };

  const sleepDays = [...sleepPostByDay.keys()];
  const mealRows = mealRes.results;
  const expenseRows = financeRes.results.filter(
    (r) => r.kind === "expense" && r.currency === "IRT" && !num(r.is_transfer)
  );

  const defs: PatternDef[] = [
    {
      key: "sleep_duration_mood_day",
      label_fa: "مدت خواب و حال کلی همان روز",
      temporal_fa: "خواب منتهی به صبح روز ← همان روز",
      ...collect(sleepDays.map((d) => ({
        date: d,
        x: num(sleepPostByDay.get(d)?.duration_minutes),
        y: moodByDay.get(d) ?? null,
      }))),
    },
    {
      key: "sleep_quality_intensity_day",
      label_fa: "کیفیت خواب و شدت احساس‌های همان روز",
      temporal_fa: "خواب منتهی به صبح روز ← همان روز",
      ...collect(sleepDays.map((d) => ({
        date: d,
        x: sleepQuality(sleepPostByDay.get(d)),
        y: intensityByDay.get(d) ?? null,
      }))),
    },
    {
      key: "anxiety_before_meal_hunger",
      label_fa: "شدت اضطراب پیش از وعده و گرسنگی آن وعده",
      temporal_fa: "ثبت احساس (تا ۱۲ ساعت قبل) ← وعده",
      ...collect(mealRows.filter((r) => r.type === "pre_meal").map((r) => {
        const before = entryBefore(String(r.timestamp));
        return {
          date: String(r.local_date),
          x: before ? emotionIntensityOf(before, "اضطراب") : null,
          y: num(r.hunger_score),
        };
      })),
    },
    {
      key: "anxiety_before_meal_distraction",
      label_fa: "شدت اضطراب پیش از وعده و حواس‌پرتی هنگام غذا",
      temporal_fa: "ثبت احساس (تا ۱۲ ساعت قبل) ← وعده",
      ...collect(mealRows.filter((r) => r.type === "post_meal").map((r) => {
        const before = entryBefore(String(r.timestamp));
        return {
          date: String(r.local_date),
          x: before ? emotionIntensityOf(before, "اضطراب") : null,
          y: num(r.distraction_score),
        };
      })),
    },
    {
      key: "evening_stress_eating_next_day",
      label_fa: "استرس قبل خواب و حواس‌پرتی غذای روز بعد",
      temporal_fa: "شب قبل ← روز بعد",
      ...collect([...sleepPreByDay.keys()].map((d) => ({
        date: addDaysToLocalDate(d, 1),
        x: num(sleepPreByDay.get(d)?.stress_score),
        y: distractionByDay.get(addDaysToLocalDate(d, 1)) ?? null,
      }))),
    },
    {
      key: "intensity_before_trade_rule",
      label_fa: "شدت احساس پیش از ترید و پایبندی به قانون",
      temporal_fa: "ثبت احساس (تا ۱۲ ساعت قبل) ← چک‌این ترید",
      ...collect(checkinRes.results.map((r) => {
        const before = entryBefore(String(r.timestamp));
        return {
          date: String(r.local_date),
          x: before ? maxIntensityOf(before) : null,
          y: num(r.rule_adherence),
        };
      })),
    },
    {
      key: "mood_before_trade_rule",
      label_fa: "حال کلی پیش از ترید و پایبندی به قانون",
      temporal_fa: "ثبت احساس (تا ۱۲ ساعت قبل) ← چک‌این ترید",
      ...collect(checkinRes.results.map((r) => {
        const before = entryBefore(String(r.timestamp));
        return {
          date: String(r.local_date),
          x: before ? before.mood_score : null,
          y: num(r.rule_adherence),
        };
      })),
    },
    {
      key: "mood_before_spending",
      label_fa: "حال کلی پیش از خرج و مبلغ خرج (مقیاس لگاریتمی، تومان)",
      temporal_fa: "ثبت احساس (تا ۱۲ ساعت قبل) ← خرج",
      ...collect(expenseRows.map((r) => {
        const before = entryBefore(String(r.timestamp));
        const amount = num(r.amount_minor);
        return {
          date: String(r.local_date),
          x: before ? before.mood_score : null,
          y: amount !== null && amount > 0 ? Math.log10(amount) : null,
        };
      })),
    },
    {
      key: "intensity_before_spending",
      label_fa: "شدت احساس پیش از خرج و مبلغ خرج (مقیاس لگاریتمی، تومان)",
      temporal_fa: "ثبت احساس (تا ۱۲ ساعت قبل) ← خرج",
      ...collect(expenseRows.map((r) => {
        const before = entryBefore(String(r.timestamp));
        const amount = num(r.amount_minor);
        return {
          date: String(r.local_date),
          x: before ? maxIntensityOf(before) : null,
          y: amount !== null && amount > 0 ? Math.log10(amount) : null,
        };
      })),
    },
    {
      key: "activity_mood_change_day",
      label_fa: "دقیقه فعالیت روز و تغییر حال کلی صبح تا عصر همان روز",
      temporal_fa: "صبح روز ← عصر همان روز",
      ...collect(dates.map((d) => {
        const morning = moodPartOfDay(d, (h) => h < 12);
        const evening = moodPartOfDay(d, (h) => h >= 17);
        return {
          date: d,
          x: activityMinutesByDay.get(d) ?? null,
          y: morning !== null && evening !== null ? evening - morning : null,
        };
      })),
    },
    {
      key: "workout_mood_next_morning",
      label_fa: "دقیقه باشگاه روز و تغییر حال کلی عصر تا صبح روز بعد",
      temporal_fa: "عصر روز ← صبح روز بعد",
      ...collect(dates.map((d) => {
        const evening = moodPartOfDay(d, (h) => h >= 17);
        const nextMorning = moodPartOfDay(addDaysToLocalDate(d, 1), (h) => h < 12);
        return {
          date: d,
          x: workoutMinutesByDay.get(d) ?? null,
          y: evening !== null && nextMorning !== null ? nextMorning - evening : null,
        };
      })),
    },
    {
      key: "mood_day_sleep_quality_night",
      label_fa: "حال کلی روز و کیفیت خواب شب بعد",
      temporal_fa: "روز ← شب منتهی به صبح بعد",
      ...collect(dates.map((d) => ({
        date: d,
        x: moodByDay.get(d) ?? null,
        y: sleepQuality(sleepPostByDay.get(addDaysToLocalDate(d, 1))),
      }))),
    },
  ];
  const patterns = defs.map((d) => ({
    key: d.key,
    label_fa: d.label_fa,
    temporal_fa: d.temporal_fa,
    ...pearsonPairs(d.pairs, d.dates),
  }));

  // Activity/gym between a high-intensity entry and its recovery entry.
  const activityTimes = [
    ...activityRes.results.map((r) => String(r.timestamp ?? "")),
    ...workoutRes.results.map((r) => String(r.check_in_time ?? "")),
  ].filter(Boolean);
  const withActivity: number[] = [];
  const withoutActivity: number[] = [];
  for (const ep of episodes) {
    if (ep.hours === null || !ep.recoveredAt) continue;
    const had = activityTimes.some((t) => t > ep.start.timestamp && t <= ep.recoveredAt!);
    (had ? withActivity : withoutActivity).push(ep.hours);
  }
  const activityRecovery = {
    label_fa: "زمان برگشت شدت، با و بدون فعالیت/باشگاه بین دو ثبت",
    with_activity: {
      n: withActivity.length,
      median_hours: withActivity.length ? round1(median(withActivity)!) : null,
    },
    without_activity: {
      n: withoutActivity.length,
      median_hours: withoutActivity.length ? round1(median(withoutActivity)!) : null,
    },
    enough: withActivity.length >= 5 && withoutActivity.length >= 5,
  };

  // Cautious descriptive insights only: enough data + at least a moderate
  // association. Wording describes co-movement, never cause or diagnosis.
  const insights: { text_fa: string; n: number; range: { from: string; to: string } | null }[] = [];
  const strong = patterns
    .filter((p) => p.enough && p.r !== null && Math.abs(p.r) >= 0.3)
    .sort((a, b) => Math.abs(b.r!) - Math.abs(a.r!))
    .slice(0, 5);
  for (const p of strong) {
    insights.push({
      text_fa:
        `در داده‌های ثبت‌شده، «${p.label_fa}» همراهی نشان می‌دهد: ` +
        (p.r! > 0
          ? "با بیشتر شدن یکی، دیگری هم بیشتر دیده شده است"
          : "با بیشتر شدن یکی، دیگری کمتر دیده شده است") +
        ` (r=${p.r}، ${p.n} جفت داده). این همراهی است، نه علت و معلول.`,
      n: p.n,
      range: p.range,
    });
  }

  return {
    ok: true,
    version: "1.1.9",
    range: { from, to, days: spanDays },
    timezone: tz,
    enough_data: entries.length >= 5,
    summary,
    emotions,
    triggers,
    behaviors,
    needs,
    time_of_day: timeOfDay,
    weekday,
    trends: { daily: dailyMood, weekly, monthly },
    emotion_trends: emotionTrends,
    recovery,
    activity_recovery: activityRecovery,
    patterns,
    insights,
    note: "همبستگی یعنی همراهی در داده‌های ثبت‌شده، نه علت و معلول و نه تشخیص پزشکی. داده ثبت‌نشده صفر حساب نشده است؛ هر شاخص n خودش را دارد. متن‌های آزاد ژورنال در این تحلیل نمی‌آیند.",
  };
}
