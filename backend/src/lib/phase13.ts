import type { Env } from "../types.ts";
import { parseJsonSafe } from "./errors.ts";
import { addDaysToLocalDate, isValidIsoDateString, nowIso } from "./time.ts";
import type { RecurrenceRule } from "./validation.ts";

/**
 * Phase 13 shared settings + pure helpers.
 * Settings live in app_settings under 'phase13' (no new table): holidays
 * and weekend days (recurrence), daily loss cap, FX rates, bot reminder
 * preferences and the dashboard layout choice. Everything is optional;
 * defaults match the pre-phase13 behaviour (Friday weekend, no cap).
 */
export interface Phase13Settings {
  /** YYYY-MM-DD dates skipped by recurrence rules with skip_holidays. */
  holidays: string[];
  /** JS weekday numbers 0=Sunday..6=Saturday. Iran default: Friday (5). */
  weekend_days: number[];
  daily_loss_cap_usdt: number | null;
  daily_loss_cap_enforce: boolean;
  fx: { usd_irt: number | null; usdt_irt: number | null };
  reminders: {
    enabled: boolean;
    task_due: boolean;
    medication: boolean;
    overdue_time: string | null;
    sleep_time: string | null;
    weekly_report: { enabled: boolean; weekday: number; time: string };
    /** Phase 16: per-slot check-in reminders, each own time + on/off. */
    checkins: Record<CheckinSlot, { enabled: boolean; time: string }>;
  };
  dashboard: { layout: string; widgets: string[] };
  sleep_target_minutes: number;
  /** V1.1.8: baseline window (days) sleep analytics compare against. */
  sleep_baseline_days: number;
  /** V1.1.8: optional target clocks "HH:MM" for consistency deviation. */
  sleep_target_bedtime: string | null;
  sleep_target_wake_time: string | null;
}

export const CHECKIN_SLOTS = [
  "post_sleep", "pre_breakfast", "post_breakfast",
  "pre_lunch", "post_lunch", "pre_dinner", "post_dinner", "pre_sleep",
] as const;
export type CheckinSlot = (typeof CHECKIN_SLOTS)[number];

export const DEFAULT_PHASE13_SETTINGS: Phase13Settings = {
  holidays: [],
  weekend_days: [5],
  daily_loss_cap_usdt: null,
  daily_loss_cap_enforce: false,
  fx: { usd_irt: null, usdt_irt: null },
  reminders: {
    enabled: true,
    task_due: true,
    medication: true,
    overdue_time: "09:00",
    sleep_time: null,
    weekly_report: { enabled: true, weekday: 5, time: "20:00" },
    checkins: {
      post_sleep: { enabled: true, time: "07:30" },
      pre_breakfast: { enabled: true, time: "07:45" },
      post_breakfast: { enabled: true, time: "08:30" },
      pre_lunch: { enabled: true, time: "12:30" },
      post_lunch: { enabled: true, time: "13:15" },
      pre_dinner: { enabled: true, time: "19:30" },
      post_dinner: { enabled: true, time: "20:15" },
      pre_sleep: { enabled: true, time: "22:00" },
    },
  },
  dashboard: { layout: "A", widgets: [] },
  sleep_target_minutes: 480,
  sleep_baseline_days: 28,
  sleep_target_bedtime: null,
  sleep_target_wake_time: null,
};

function mergeSettings(stored: Partial<Phase13Settings>): Phase13Settings {
  const d = DEFAULT_PHASE13_SETTINGS;
  const merged: Phase13Settings = {
    ...d,
    ...stored,
    fx: { ...d.fx, ...(stored.fx ?? {}) },
    reminders: {
      ...d.reminders,
      ...(stored.reminders ?? {}),
      weekly_report: {
        ...d.reminders.weekly_report,
        ...(stored.reminders?.weekly_report ?? {}),
      },
      checkins: Object.fromEntries(
        CHECKIN_SLOTS.map((slot) => [
          slot,
          { ...d.reminders.checkins[slot], ...(stored.reminders?.checkins?.[slot] ?? {}) },
        ])
      ) as Phase13Settings["reminders"]["checkins"],
    },
    dashboard: { ...d.dashboard, ...(stored.dashboard ?? {}) },
  };
  merged.holidays = Array.isArray(merged.holidays)
    ? merged.holidays.filter((h) => typeof h === "string" && isValidIsoDateString(h))
    : [];
  if (!Number.isInteger(merged.sleep_baseline_days) || merged.sleep_baseline_days < 7 || merged.sleep_baseline_days > 180) {
    merged.sleep_baseline_days = DEFAULT_PHASE13_SETTINGS.sleep_baseline_days;
  }
  for (const k of ["sleep_target_bedtime", "sleep_target_wake_time"] as const) {
    const v = merged[k];
    merged[k] = typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null;
  }
  merged.weekend_days = Array.isArray(merged.weekend_days)
    ? merged.weekend_days.filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
    : [5];
  return merged;
}

export async function readPhase13Settings(env: Env): Promise<Phase13Settings> {
  try {
    const row = await env.DB.prepare(
      "SELECT value FROM app_settings WHERE key = 'phase13'"
    ).first<{ value: string }>();
    if (row) return mergeSettings(parseJsonSafe<Partial<Phase13Settings>>(row.value, {}));
  } catch {
    // app_settings absent pre-migration: defaults.
  }
  return mergeSettings({});
}

export async function writePhase13Settings(
  env: Env,
  patch: Partial<Phase13Settings>
): Promise<Phase13Settings> {
  const current = await readPhase13Settings(env);
  const next = mergeSettings({
    ...current,
    ...patch,
    fx: { ...current.fx, ...(patch.fx ?? {}) },
    reminders: {
      ...current.reminders,
      ...(patch.reminders ?? {}),
      weekly_report: {
        ...current.reminders.weekly_report,
        ...(patch.reminders?.weekly_report ?? {}),
      },
      checkins: Object.fromEntries(
        CHECKIN_SLOTS.map((slot) => [
          slot,
          { ...current.reminders.checkins[slot], ...(patch.reminders?.checkins?.[slot] ?? {}) },
        ])
      ) as Phase13Settings["reminders"]["checkins"],
    },
    dashboard: { ...current.dashboard, ...(patch.dashboard ?? {}) },
  });
  await env.DB.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ('phase13', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  )
    .bind(JSON.stringify(next), nowIso())
    .run();
  return next;
}

// --- Recurrence -------------------------------------------------------

export function ruleFromLegacy(recurrence: string): RecurrenceRule {
  const type =
    recurrence === "daily" || recurrence === "weekdays" || recurrence === "weekly"
      ? recurrence
      : "none";
  return {
    type,
    interval: 1,
    weekdays: [],
    month_day: null,
    end_date: null,
    skip_holidays: false,
    skip_weekends: false,
  };
}

/** Stored rule JSON wins; legacy recurrence column is the fallback. */
export function parseRecurrenceRule(
  ruleJson: string | null | undefined,
  legacyRecurrence: string
): RecurrenceRule {
  const parsed = parseJsonSafe<Partial<RecurrenceRule>>(ruleJson, {});
  if (parsed && typeof parsed.type === "string" && parsed.type !== "none") {
    return { ...ruleFromLegacy("none"), ...parsed } as RecurrenceRule;
  }
  return ruleFromLegacy(legacyRecurrence);
}

/** Coarse legacy column value for a rule (old readers keep working). */
export function legacyRecurrenceOf(rule: RecurrenceRule): string {
  if (rule.type === "daily" || rule.type === "weekdays" || rule.type === "weekly") {
    return rule.type;
  }
  return rule.type === "none" ? "none" : "weekly";
}

export function weekdayOf(localDate: string): number {
  return new Date(`${localDate}T12:00:00Z`).getUTCDay();
}

function daysBetween(a: string, b: string): number {
  return Math.round(
    (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000
  );
}

function matchesRule(
  candidate: string,
  anchor: string,
  rule: RecurrenceRule,
  settings: Phase13Settings
): boolean {
  if (rule.end_date && candidate > rule.end_date) return false;
  if (rule.skip_holidays && settings.holidays.includes(candidate)) return false;
  const wd = weekdayOf(candidate);
  if (rule.skip_weekends && settings.weekend_days.includes(wd)) return false;
  const diff = daysBetween(anchor, candidate);
  switch (rule.type) {
    case "daily":
      return diff % rule.interval === 0;
    case "weekdays":
      return !settings.weekend_days.includes(wd);
    case "weekly":
      return wd === weekdayOf(anchor) && Math.floor(diff / 7) % rule.interval === 0;
    case "custom": {
      const days = rule.weekdays.length ? rule.weekdays : [weekdayOf(anchor)];
      if (!days.includes(wd)) return false;
      // Interval counts whole weeks from the anchor's week (Sunday start).
      const anchorSunday = addDaysToLocalDate(anchor, -weekdayOf(anchor));
      const candSunday = addDaysToLocalDate(candidate, -wd);
      return Math.floor(daysBetween(anchorSunday, candSunday) / 7) % rule.interval === 0;
    }
    case "monthly": {
      const [ay, am] = anchor.split("-").map(Number);
      const [cy, cm, cd] = candidate.split("-").map(Number);
      const monthDiff = (cy! - ay!) * 12 + (cm! - am!);
      if (monthDiff % rule.interval !== 0) return false;
      const lastDay = new Date(Date.UTC(cy!, cm!, 0)).getUTCDate();
      const wanted = Math.min(rule.month_day ?? Number(anchor.slice(8, 10)), lastDay);
      return cd === wanted;
    }
    default:
      return false;
  }
}

/**
 * Next occurrence strictly after `afterDate`, anchored at `anchorDate`
 * (the template/first date, so intervals stay aligned). With
 * `notBefore`, overdue series catch up to the first occurrence on/after
 * that date instead of flooding the backlog (one occurrence, as before).
 */
export function nextOccurrenceDate(
  anchorDate: string,
  afterDate: string,
  rule: RecurrenceRule,
  settings: Phase13Settings,
  notBefore?: string
): string | null {
  if (rule.type === "none") return null;
  let candidate = addDaysToLocalDate(afterDate, 1);
  for (let guard = 0; guard < 366 * 5; guard++) {
    if (rule.end_date && candidate > rule.end_date) return null;
    if (
      matchesRule(candidate, anchorDate, rule, settings) &&
      (!notBefore || candidate >= notBefore)
    ) {
      return candidate;
    }
    candidate = addDaysToLocalDate(candidate, 1);
  }
  return null;
}

/** All occurrence dates in (fromExclusive, toInclusive], capped. */
export function occurrenceDatesBetween(
  anchorDate: string,
  fromExclusive: string,
  toInclusive: string,
  rule: RecurrenceRule,
  settings: Phase13Settings,
  cap = 60
): string[] {
  const out: string[] = [];
  let cursor = fromExclusive;
  while (out.length < cap) {
    const next = nextOccurrenceDate(anchorDate, cursor, rule, settings);
    if (!next || next > toInclusive) break;
    out.push(next);
    cursor = next;
  }
  return out;
}

// --- Small pure stats helpers ----------------------------------------

export function avg(nums: number[]): number | null {
  return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
}

export function stddev(nums: number[]): number | null {
  if (nums.length < 2) return nums.length === 1 ? 0 : null;
  const m = avg(nums)!;
  return Math.sqrt(nums.reduce((a, b) => a + (b - m) ** 2, 0) / nums.length);
}

/** Circular stddev for minutes-of-day (23:50 and 00:10 are 20 min apart). */
export function circularStddevMinutes(minutes: number[]): number | null {
  if (minutes.length < 2) return minutes.length === 1 ? 0 : null;
  const angles = minutes.map((m) => (m / 1440) * 2 * Math.PI);
  const sin = avg(angles.map(Math.sin))!;
  const cos = avg(angles.map(Math.cos))!;
  const r = Math.min(1, Math.hypot(sin, cos));
  if (r <= 0) return 720;
  return (Math.sqrt(-2 * Math.log(r)) / (2 * Math.PI)) * 1440;
}

export function circularMeanMinutes(minutes: number[]): number | null {
  if (!minutes.length) return null;
  const angles = minutes.map((m) => (m / 1440) * 2 * Math.PI);
  const sin = avg(angles.map(Math.sin))!;
  const cos = avg(angles.map(Math.cos))!;
  let mean = (Math.atan2(sin, cos) / (2 * Math.PI)) * 1440;
  if (mean < 0) mean += 1440;
  return mean;
}

export function minutesToClock(minutes: number | null): string | null {
  if (minutes === null || !Number.isFinite(minutes)) return null;
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** Local minutes-of-day of a UTC ISO timestamp in `tz`. */
export function localMinutesOfDay(iso: string, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
  const min = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + min;
}

/** Current/longest day streaks from a set of YYYY-MM-DD dates. */
export function streaks(
  dates: Set<string>,
  today: string
): { current: number; longest: number; last_date: string | null } {
  if (!dates.size) return { current: 0, longest: 0, last_date: null };
  const sorted = [...dates].sort();
  let longest = 1;
  let run = 1;
  for (let i = 1; i < sorted.length; i++) {
    run = daysBetween(sorted[i - 1]!, sorted[i]!) === 1 ? run + 1 : 1;
    if (run > longest) longest = run;
  }
  // Current streak may end today or yesterday (today not logged yet).
  let cursor = dates.has(today) ? today : addDaysToLocalDate(today, -1);
  let current = 0;
  while (dates.has(cursor)) {
    current++;
    cursor = addDaysToLocalDate(cursor, -1);
  }
  return { current, longest, last_date: sorted[sorted.length - 1]! };
}

/** Epley estimated 1RM. */
export function epley1Rm(weightKg: number, reps: number): number {
  if (weightKg <= 0 || reps <= 0) return 0;
  return reps === 1 ? weightKg : weightKg * (1 + reps / 30);
}

export function toKg(weight: number, unit: string): number {
  return unit === "lb" ? weight * 0.45359237 : weight;
}
