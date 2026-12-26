/**
 * Time handling.
 *
 * Storage is always UTC ISO-8601. `local_date` columns are derived from the
 * UTC timestamp in the user's timezone. The timezone source of truth is
 * `app_settings.ui_defaults.timezone` (user-settable, default Asia/Tehran);
 * see lib/settings.ts `resolveTimezone`. `DEFAULT_TIMEZONE` here is only the
 * final fallback when neither the setting nor env.TIMEZONE is valid.
 */
export const DEFAULT_TIMEZONE = "Asia/Tehran";

export function nowIso(): string {
  return new Date().toISOString();
}

/** True iff `tz` is a valid IANA timezone name accepted by Intl. */
export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || tz.length === 0 || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Converts a UTC Date (or ISO string) into YYYY-MM-DD in the given IANA tz
 * (default Asia/Tehran). Prevents the midnight-UTC drift bug where a late
 * local evening lands on the wrong local day.
 */
export function toLocalDate(input: Date | string = new Date(), timeZone = DEFAULT_TIMEZONE): string {
  const date = typeof input === "string" ? new Date(input) : input;
  if (Number.isNaN(date.getTime())) {
    throw new Error("Invalid date");
  }
  const tz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(date); // en-CA reliably outputs YYYY-MM-DD
}

export function addDaysToLocalDate(localDate: string, deltaDays: number): string {
  const [y, m, d] = localDate.split("-").map(Number);
  if (!y || !m || !d) return localDate;
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function formatTehranTimestamp(input: Date | string = new Date(), timeZone = DEFAULT_TIMEZONE): string {
  const date = typeof input === "string" ? new Date(input) : input;
  const tz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
    .format(date)
    .replace(",", "");
}

export function diffMinutes(startIso: string, endIso: string): number | null {
  const s = new Date(startIso).getTime();
  const e = new Date(endIso).getTime();
  if (Number.isNaN(s) || Number.isNaN(e) || e < s) return null;
  return Math.round((e - s) / 60000);
}

/** Format check plus real-calendar check (rejects e.g. 2026-02-30). */
export function isValidIsoDateString(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/**
 * UTC instant (ISO) of local midnight at the start of `localDate` in `tz`.
 * Used for per-local-day quotas: a Tehran day starts at 20:30 UTC the day
 * before, not at UTC midnight. Offset is derived from Intl at that date
 * (correct across DST zones too, via one refinement pass).
 */
export function localDayStartUtcIso(localDate: string, timeZone = DEFAULT_TIMEZONE): string {
  const tz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  const [y, m, d] = localDate.split("-").map(Number);
  const utcMidnight = Date.UTC(y!, m! - 1, d!);
  const offsetMs = (atMs: number): number => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(atMs));
    const get = (k: string) => Number(parts.find((p) => p.type === k)?.value ?? 0);
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
    return asUtc - Math.floor(atMs / 1000) * 1000;
  };
  let start = utcMidnight - offsetMs(utcMidnight);
  start = utcMidnight - offsetMs(start); // refine around DST transitions
  return new Date(start).toISOString();
}
