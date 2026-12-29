import { avg, circularMeanMinutes, circularStddevMinutes, localMinutesOfDay, minutesToClock } from "./phase13.ts";
import { addDaysToLocalDate, diffMinutes, isValidTimeZone } from "./time.ts";
import { parseJsonSafe } from "./errors.ts";

/**
 * Sleep journal (V1.1.8) pure derivations.
 *
 * A night is one session: the paired pre_sleep (evening) + post_sleep
 * (morning) rows sharing pair_id. The session date is the wake-up morning
 * (post local_date). Rules that never bend:
 * - Missing is never zero. A metric is null unless every input it needs
 *   was actually recorded (explicit 0 counts as recorded).
 * - Every derived metric carries its source so the UI can say how it was
 *   computed instead of presenting a guess as a measurement.
 * - Timestamps are UTC ISO; clock-of-day math uses the user's timezone
 *   (the session's stored timezone when present, else the request tz).
 */

export type Row = Record<string, unknown>;

export const numOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

const strOrNull = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v : null;

/** First recorded value wins (post retrospective entry beats pre). */
function pick(post: Row | null, pre: Row | null, key: string): unknown {
  const p = post?.[key];
  if (p !== null && p !== undefined && p !== "") return p;
  return pre?.[key] ?? null;
}

export interface SleepSession {
  pair_id: string;
  /** Wake-up morning (post local_date); for an open pre-only night, the
   *  evening date and `complete:false`. */
  date: string;
  complete: boolean;
  pre_id: number | null;
  post_id: number | null;
  timezone: string;
  bedtime_at: string | null;
  bedtime_source: "recorded" | "pre_sleep_timestamp" | null;
  sleep_onset_at: string | null;
  wake_at: string | null;
  wake_source: "recorded" | "post_sleep_timestamp" | null;
  out_of_bed_at: string | null;
  /** Total sleep time. */
  tst_minutes: number | null;
  tst_source: "timestamps" | "recorded_duration" | null;
  /** Time in bed. */
  tib_minutes: number | null;
  tib_source: "timestamps" | "recorded" | "bed_to_wake" | null;
  latency_minutes: number | null;
  latency_source: "timestamps" | "recorded" | null;
  efficiency_pct: number | null;
  awakenings_count: number | null;
  awakenings_total_minutes: number | null;
  /** Wake after sleep onset = awakenings total when fully recorded. */
  waso_minutes: number | null;
  midpoint_clock: string | null;
  bedtime_clock: string | null;
  wake_clock: string | null;
  quality_overall: number | null;
  quality_satisfaction: number | null;
  restfulness: number | null;
  morning_energy: number | null;
  /** Legacy 1-5 scores, kept working alongside the 1-10 journal. */
  legacy_quality: number | null;
  legacy_energy: number | null;
  morning: Record<string, number | null>;
  factors: Record<string, unknown>;
  dreams_count: number;
  data_quality: string[];
  note: string;
}

export function deriveSession(
  pre: Row | null,
  post: Row | null,
  awakenings: Row[],
  dreamsCount: number,
  fallbackTz: string
): SleepSession {
  const tzRaw = strOrNull(pick(post, pre, "sleep_timezone"));
  const timezone = tzRaw && isValidTimeZone(tzRaw) ? tzRaw : fallbackTz;
  const quality: string[] = [];

  const recordedBed = strOrNull(pick(post, pre, "bedtime_at"));
  const bedtime_at = recordedBed ?? (pre ? strOrNull(pre.timestamp) : null);
  const bedtime_source = recordedBed
    ? ("recorded" as const)
    : pre
      ? ("pre_sleep_timestamp" as const)
      : null;
  const sleep_onset_at = post ? strOrNull(post.sleep_onset_at) : null;
  const recordedWake = post ? strOrNull(post.wake_at) : null;
  const wake_at = recordedWake ?? (post ? strOrNull(post.timestamp) : null);
  const wake_source = recordedWake
    ? ("recorded" as const)
    : post
      ? ("post_sleep_timestamp" as const)
      : null;
  const out_of_bed_at = post ? strOrNull(post.out_of_bed_at) : null;

  // Awakenings: count is known when child rows exist or wake_count was
  // recorded (including an explicit 0). Total minutes need every child
  // duration; one missing duration makes the total unknown, not partial.
  const wakeCount = post ? numOrNull(post.wake_count) : null;
  const awakenings_count =
    awakenings.length > 0 ? awakenings.length : wakeCount;
  let awakenings_total_minutes: number | null = null;
  if (awakenings.length > 0) {
    if (awakenings.every((a) => numOrNull(a.duration_minutes) !== null)) {
      awakenings_total_minutes = awakenings.reduce(
        (s, a) => s + Number(a.duration_minutes),
        0
      );
    } else {
      quality.push("awakenings_duration_partial");
    }
  } else if (wakeCount === 0) {
    awakenings_total_minutes = 0;
  }

  // Latency: onset − bedtime when both recorded, else the recorded value.
  let latency_minutes: number | null = null;
  let latency_source: SleepSession["latency_source"] = null;
  if (recordedBed && sleep_onset_at) {
    latency_minutes = diffMinutes(recordedBed, sleep_onset_at);
    latency_source = latency_minutes !== null ? "timestamps" : null;
    if (latency_minutes === null) quality.push("onset_before_bedtime");
  }
  if (latency_minutes === null && post) {
    latency_minutes = numOrNull(post.latency_minutes);
    latency_source = latency_minutes !== null ? "recorded" : null;
  }

  // TIB: out-of-bed − bedtime (both recorded) > recorded TIB > wake − bed.
  let tib_minutes: number | null = null;
  let tib_source: SleepSession["tib_source"] = null;
  if (recordedBed && out_of_bed_at) {
    tib_minutes = diffMinutes(recordedBed, out_of_bed_at);
    tib_source = tib_minutes !== null ? "timestamps" : null;
    if (tib_minutes === null) quality.push("out_of_bed_before_bedtime");
  }
  if (tib_minutes === null && post) {
    tib_minutes = numOrNull(post.time_in_bed_minutes);
    tib_source = tib_minutes !== null ? "recorded" : null;
  }
  if (tib_minutes === null && bedtime_at && wake_at) {
    tib_minutes = diffMinutes(bedtime_at, wake_at);
    tib_source = tib_minutes !== null ? "bed_to_wake" : null;
  }

  // TST: onset→wake minus WASO when complete, else recorded duration.
  let tst_minutes: number | null = null;
  let tst_source: SleepSession["tst_source"] = null;
  if (sleep_onset_at && wake_at && awakenings_total_minutes !== null) {
    const period = diffMinutes(sleep_onset_at, wake_at);
    if (period !== null && period >= awakenings_total_minutes) {
      tst_minutes = period - awakenings_total_minutes;
      tst_source = "timestamps";
    } else if (period !== null) {
      quality.push("awakenings_exceed_sleep_period");
    }
  }
  if (tst_minutes === null && post) {
    tst_minutes = numOrNull(post.duration_minutes);
    tst_source = tst_minutes !== null ? "recorded_duration" : null;
  }

  let efficiency_pct: number | null = null;
  if (tst_minutes !== null && tib_minutes !== null && tib_minutes > 0) {
    if (tst_minutes <= tib_minutes) {
      efficiency_pct = Math.round((tst_minutes / tib_minutes) * 1000) / 10;
    } else {
      quality.push("tst_exceeds_tib");
    }
  }

  const bedMin = bedtime_at ? localMinutesOfDay(bedtime_at, timezone) : null;
  const wakeMin = wake_at ? localMinutesOfDay(wake_at, timezone) : null;
  let midpoint_clock: string | null = null;
  if (bedMin !== null && wakeMin !== null) {
    let span = wakeMin - bedMin;
    if (span < 0) span += 1440; // cross-midnight night
    midpoint_clock = minutesToClock((bedMin + span / 2) % 1440);
  }

  const morningKeys = [
    "morning_sleepiness_score",
    "physical_fatigue_score",
    "mental_fatigue_score",
    "concentration_score",
    "morning_mood_score",
    "motivation_score",
  ] as const;
  const morning: Record<string, number | null> = {};
  for (const k of morningKeys) morning[k] = post ? numOrNull(post[k]) : null;

  const factorKeys = [
    "caffeine_mg", "caffeine_last_at", "alcohol_units", "alcohol_last_at",
    "exercise_minutes", "exercise_last_at", "exercise_intensity_score",
    "nap_minutes_daytime", "stress_score", "evening_mood_score",
    "screen_minutes_before_bed", "last_meal_at", "last_meal_note",
    "medication_status", "medication_note",
    "environment_noise", "environment_light", "environment_temperature",
    "environment_note", "factors_note",
  ] as const;
  const factors: Record<string, unknown> = {};
  for (const k of factorKeys) factors[k] = pick(post, pre, k);
  factors.medications = parseJsonSafe<string[]>(
    (pick(post, pre, "medications_json") as string) ?? "[]",
    []
  );
  // Legacy booleans: only the pre row carries them (post forces 0), so read
  // pre directly; null when there is no pre row (unknown, not "no").
  factors.caffeine_before_legacy = pre ? Boolean(pre.caffeine_before) : null;
  factors.screen_before_legacy = pre ? Boolean(pre.screen_before) : null;
  factors.pre_stress_legacy = pre ? numOrNull(pre.stress_level) : null;
  factors.pre_energy_legacy = pre ? numOrNull(pre.energy_level) : null;
  // Hours between a factor timestamp and bedtime (negative = after bed).
  const hoursBeforeBed = (ts: unknown): number | null => {
    if (!bedtime_at || typeof ts !== "string" || !ts) return null;
    const d = (Date.parse(bedtime_at) - Date.parse(ts)) / 3600000;
    return Number.isFinite(d) ? Math.round(d * 100) / 100 : null;
  };
  factors.caffeine_hours_before_bed = hoursBeforeBed(factors.caffeine_last_at);
  factors.alcohol_hours_before_bed = hoursBeforeBed(factors.alcohol_last_at);
  factors.exercise_hours_before_bed = hoursBeforeBed(factors.exercise_last_at);
  factors.last_meal_hours_before_bed = hoursBeforeBed(factors.last_meal_at);

  return {
    pair_id: String((post ?? pre)?.pair_id ?? ""),
    date: String((post ?? pre)?.local_date ?? ""),
    complete: Boolean(post),
    pre_id: pre ? Number(pre.id) : null,
    post_id: post ? Number(post.id) : null,
    timezone,
    bedtime_at,
    bedtime_source,
    sleep_onset_at,
    wake_at,
    wake_source,
    out_of_bed_at,
    tst_minutes,
    tst_source,
    tib_minutes,
    tib_source,
    latency_minutes,
    latency_source,
    efficiency_pct,
    awakenings_count,
    awakenings_total_minutes,
    waso_minutes: awakenings_total_minutes,
    midpoint_clock,
    bedtime_clock: bedMin === null ? null : minutesToClock(bedMin),
    wake_clock: wakeMin === null ? null : minutesToClock(wakeMin),
    quality_overall: post ? numOrNull(post.quality_overall_score) : null,
    quality_satisfaction: post ? numOrNull(post.quality_satisfaction_score) : null,
    restfulness: post ? numOrNull(post.restfulness_score) : null,
    morning_energy: post ? numOrNull(post.morning_energy_score) : null,
    legacy_quality: post ? numOrNull(post.quality_score) : null,
    legacy_energy: post ? numOrNull(post.energy_level) : null,
    morning,
    factors,
    dreams_count: dreamsCount,
    data_quality: quality,
    note: String(post?.note ?? pre?.note ?? ""),
  };
}

/** Group sleep rows into sessions (night kind only; naps stay separate). */
export function sessionsFromRows(
  rows: Row[],
  awakeningsByLog: Map<number, Row[]>,
  dreamsByLog: Map<number, number>,
  tz: string
): { sessions: SleepSession[]; naps: Row[] } {
  const byPair = new Map<string, { pre: Row | null; post: Row | null }>();
  const naps: Row[] = [];
  for (const r of rows) {
    if ((r.sleep_kind ?? "night") === "nap") {
      naps.push(r);
      continue;
    }
    const key = String(r.pair_id);
    const entry = byPair.get(key) ?? { pre: null, post: null };
    if (r.type === "pre_sleep") entry.pre = r;
    else entry.post = r;
    byPair.set(key, entry);
  }
  const sessions = [...byPair.values()]
    .map(({ pre, post }) =>
      deriveSession(
        pre,
        post,
        post ? (awakeningsByLog.get(Number(post.id)) ?? []) : [],
        post ? (dreamsByLog.get(Number(post.id)) ?? 0) : 0,
        tz
      )
    )
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { sessions, naps };
}

// --- Aggregate helpers -------------------------------------------------

export interface MetricAvg {
  avg: number | null;
  n: number;
}

export function metricAvg(values: (number | null | undefined)[], digits = 1): MetricAvg {
  const xs = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (!xs.length) return { avg: null, n: 0 };
  const m = avg(xs)!;
  const f = 10 ** digits;
  return { avg: Math.round(m * f) / f, n: xs.length };
}

export function pearson(pairs: [number, number][], dates: string[]) {
  const n = pairs.length;
  const range = dates.length
    ? { from: dates.reduce((a, b) => (a < b ? a : b)), to: dates.reduce((a, b) => (a > b ? a : b)) }
    : null;
  if (n < 5) return { n, r: null as number | null, enough: false, range };
  const mx = pairs.reduce((a, p) => a + p[0], 0) / n;
  const my = pairs.reduce((a, p) => a + p[1], 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (const [x, y] of pairs) {
    num += (x - mx) * (y - my);
    dx += (x - mx) ** 2;
    dy += (y - my) ** 2;
  }
  const r = dx && dy ? num / Math.sqrt(dx * dy) : null;
  return {
    n,
    r: r === null ? null : Math.round(r * 100) / 100,
    enough: r !== null,
    range,
  };
}

/** Collect [x,y] pairs + their session dates, dropping missing on either side. */
export function paired<T>(
  items: T[],
  dateOf: (t: T) => string,
  xOf: (t: T) => number | null,
  yOf: (t: T) => number | null
) {
  const pairs: [number, number][] = [];
  const dates: string[] = [];
  for (const it of items) {
    const x = xOf(it);
    const y = yOf(it);
    if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    pairs.push([x, y]);
    dates.push(dateOf(it));
  }
  return pearson(pairs, dates);
}

/** Saturday-start week key (Persian week) for a local_date. */
export function weekStartOf(localDate: string): string {
  const wd = new Date(`${localDate}T12:00:00Z`).getUTCDay(); // 0 Sun..6 Sat
  const sinceSaturday = (wd + 1) % 7;
  return addDaysToLocalDate(localDate, -sinceSaturday);
}

/** Jalali year-month key + label parts for a local_date (display grouping). */
export function jalaliMonthOf(localDate: string): { key: string; jy: number; jm: number } {
  const parts = new Intl.DateTimeFormat("fa-IR-u-ca-persian-nu-latn", {
    timeZone: "UTC",
    year: "numeric",
    month: "numeric",
  }).formatToParts(new Date(`${localDate}T12:00:00Z`));
  const jy = Number(parts.find((p) => p.type === "year")?.value ?? 0);
  const jm = Number(parts.find((p) => p.type === "month")?.value ?? 0);
  return { key: `${jy}-${String(jm).padStart(2, "0")}`, jy, jm };
}

export function consistencyOf(sessions: SleepSession[], targetBed: string | null, targetWake: string | null, weekendDays: number[] = [5]) {
  const toMin = (clock: string | null) => {
    if (!clock) return null;
    const [h, m] = clock.split(":").map(Number);
    return h! * 60 + m!;
  };
  const beds = sessions.map((s) => toMin(s.bedtime_clock)).filter((v): v is number => v !== null);
  const wakes = sessions.map((s) => toMin(s.wake_clock)).filter((v): v is number => v !== null);
  const mids = sessions.map((s) => toMin(s.midpoint_clock)).filter((v): v is number => v !== null);
  const deviation = (xs: number[], target: string | null) => {
    const t = toMin(target);
    if (t === null || !xs.length) return null;
    const devs = xs.map((x) => Math.abs(((x - t + 720) % 1440) - 720));
    return Math.round(avg(devs)!);
  };
  const sd = (xs: number[]) => {
    const v = circularStddevMinutes(xs);
    return v === null ? null : Math.round(v);
  };
  return {
    bedtime_mean: minutesToClock(circularMeanMinutes(beds)),
    bedtime_stddev_minutes: sd(beds),
    bedtime_n: beds.length,
    wake_mean: minutesToClock(circularMeanMinutes(wakes)),
    wake_stddev_minutes: sd(wakes),
    wake_n: wakes.length,
    midpoint_mean: minutesToClock(circularMeanMinutes(mids)),
    midpoint_stddev_minutes: sd(mids),
    midpoint_n: mids.length,
    target_bedtime: targetBed,
    target_wake_time: targetWake,
    social_jetlag_minutes: (() => {
      const wd = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay();
      const weekend = sessions.filter((x) => weekendDays.includes(wd(x.date))).map((x) => toMin(x.midpoint_clock)).filter((v): v is number => v !== null);
      const weekday = sessions.filter((x) => !weekendDays.includes(wd(x.date))).map((x) => toMin(x.midpoint_clock)).filter((v): v is number => v !== null);
      if (!weekend.length || !weekday.length) return null;
      return Math.round(Math.abs(((circularMeanMinutes(weekend)! - circularMeanMinutes(weekday)! + 720) % 1440) - 720));
    })(),
    bedtime_target_deviation_minutes: deviation(beds, targetBed),
    wake_target_deviation_minutes: deviation(wakes, targetWake),
  };
}
