// Timezone-aware formatting. Source of truth: ui_defaults.timezone
// (loaded by App on start, user-settable in settings); default Asia/Tehran.
// All dates render weekday + Jalali + Gregorian via Intl — no date library.

const TZ_STORAGE_KEY = "mylife-timezone";
export const DEFAULT_TIMEZONE = "Asia/Tehran";

function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

let appTimezone: string = (() => {
  try {
    const saved = localStorage.getItem(TZ_STORAGE_KEY);
    if (saved && isValidTimezone(saved)) return saved;
  } catch {}
  return DEFAULT_TIMEZONE;
})();

const tzListeners = new Set<(tz: string) => void>();

export function getAppTimezone(): string {
  return appTimezone;
}

/** Set the app timezone (from ui_defaults.timezone). Invalid values are
 *  ignored so a bad setting can never break date rendering. */
export function setAppTimezone(tz: string | null | undefined): string {
  if (tz && isValidTimezone(tz) && tz !== appTimezone) {
    appTimezone = tz;
    try {
      localStorage.setItem(TZ_STORAGE_KEY, tz);
    } catch {}
    tzListeners.forEach((cb) => cb(appTimezone));
  }
  return appTimezone;
}

export function subscribeTimezone(cb: (tz: string) => void): () => void {
  tzListeners.add(cb);
  return () => tzListeners.delete(cb);
}

const TZ_LABELS: Record<string, string> = {
  "Asia/Tehran": "تهران",
  "Asia/Dubai": "دبی",
  UTC: "UTC",
  "Europe/London": "لندن",
  "Europe/Berlin": "برلین",
  "America/New_York": "نیویورک",
  "America/Los_Angeles": "لس‌آنجلس",
  "Asia/Istanbul": "استانبول",
  "Asia/Kabul": "کابل",
};

/** Human label, e.g. «تهران (Asia/Tehran)». */
export function timezoneLabel(tz: string = appTimezone): string {
  const fa = TZ_LABELS[tz];
  return fa && fa !== tz ? `${fa} (${tz})` : tz;
}

type DateInput = string | number | Date | null | undefined;

function toDate(input: DateInput): { date: Date; dateOnly: boolean } | null {
  if (input === null || input === undefined || input === "") return null;
  if (input instanceof Date) return isNaN(input.getTime()) ? null : { date: input, dateOnly: false };
  if (typeof input === "number") {
    const d = new Date(input);
    return isNaN(d.getTime()) ? null : { date: d, dateOnly: false };
  }
  // Date-only strings (local_date) must render as that exact calendar day,
  // so anchor at noon UTC and format in UTC for those.
  if (/^\d{4}-\d{2}-\d{2}$/.test(input)) {
    const d = new Date(`${input}T12:00:00Z`);
    return isNaN(d.getTime()) ? null : { date: d, dateOnly: true };
  }
  const d = new Date(input);
  return isNaN(d.getTime()) ? null : { date: d, dateOnly: false };
}

function parts(input: DateInput): { date: Date; tz: string } {
  const parsed = toDate(input) ?? { date: new Date(), dateOnly: false };
  return { date: parsed.date, tz: parsed.dateOnly ? "UTC" : appTimezone };
}

/** «جمعه ۴ دی ۱۴۰۵ • 25 Dec 2026» — weekday + Jalali + Gregorian. */
export function formatDateFull(input?: DateInput): string {
  try {
    const { date, tz } = parts(input);
    const fp = new Intl.DateTimeFormat("fa-IR", {
      timeZone: tz,
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    }).formatToParts(date);
    const fg = (t: string) => fp.find((x) => x.type === t)?.value ?? "";
    const fa = `${fg("weekday")} ${fg("day")} ${fg("month")} ${fg("year")}`;
    const en = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(date);
    return `${fa} • ${en}`;
  } catch {
    return "—";
  }
}

/** «۴ دی ۱۴۰۵ • 25 Dec 2026» for list rows. */
export function formatDateShort(input?: DateInput): string {
  if (input === null || input === undefined || input === "") return "—";
  try {
    const { date, tz } = parts(input);
    const fp = new Intl.DateTimeFormat("fa-IR", {
      timeZone: tz,
      day: "numeric",
      month: "short",
      year: "numeric",
    }).formatToParts(date);
    const fg = (t: string) => fp.find((x) => x.type === t)?.value ?? "";
    const fa = `${fg("day")} ${fg("month")} ${fg("year")}`;
    const en = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(date);
    return `${fa} • ${en}`;
  } catch {
    return "—";
  }
}

/** Time in the app timezone, e.g. «۱۹:۲۴». */
export function formatTime(input?: DateInput): string {
  if (input === null || input === undefined || input === "") return "—";
  try {
    const { date, tz } = parts(input);
    return new Intl.DateTimeFormat("fa-IR", {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(date);
  } catch {
    return "—";
  }
}

export function formatDateTime(input?: DateInput): string {
  if (input === null || input === undefined || input === "") return "—";
  return `${formatDateShort(input)}، ${formatTime(input)}`;
}

/** YYYY-MM-DD of `input` (default now) in the app timezone. */
export function toLocalDateString(input?: DateInput): string {
  const { date } = parts(input);
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: appTimezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Value for <input type="datetime-local"> showing `input` in app timezone. */
export function datetimeLocalValue(input?: DateInput): string {
  const { date } = parts(input);
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: appTimezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

function tzOffsetMs(date: Date, tz: string): number {
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (t: string) => Number(p.find((x) => x.type === t)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Interpret a datetime-local wall-clock value in the app timezone and
 *  return the matching UTC ISO string (for «زمان دیگر» past entries). */
export function fromDatetimeLocal(value: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!m) return null;
  const guess = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!);
  let utc = guess - tzOffsetMs(new Date(guess), appTimezone);
  utc = guess - tzOffsetMs(new Date(utc), appTimezone); // refine across DST edges
  return new Date(utc).toISOString();
}

// --- Legacy exports (kept working for other tabs; now app-timezone aware) ---
export function formatTimeTehran(iso: string | null | undefined): string {
  return formatTime(iso);
}

export function formatDateTehran(iso: string | null | undefined): string {
  return formatDateShort(iso);
}

export function formatMoney(amount: number, currency: "IRT" | "USD" | "USDT"): string {
  const formatted = new Intl.NumberFormat("en-US", {
    maximumFractionDigits: currency === "IRT" ? 0 : 2,
  }).format(amount || 0);
  if (currency === "IRT") return `${formatted} ت`;
  if (currency === "USD") return `$${formatted}`;
  return `${formatted} USDT`;
}

export function formatNum(value: number | null | undefined, maxDecimals = 2): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: maxDecimals }).format(value);
}

export function formatDuration(mins: number | null | undefined): string {
  if (mins === null || mins === undefined || mins < 0) return "—";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m} دقیقه`;
  if (m === 0) return `${h} ساعت`;
  return `${h}س ${m}د`;
}

/** Persian label for backup run / destination statuses (never raw English). */
export function backupStatusFa(status?: string | null): string {
  switch ((status || "").trim().toLowerCase()) {
    case "ok": case "success": case "succeeded": return "موفق";
    case "partial": return "نیمه‌موفق";
    case "failed": case "error": return "ناموفق";
    case "running": return "در حال اجرا";
    case "not_configured": case "unconfigured": return "تنظیم نشده";
    case "skipped": return "انجام نشد";
    case "": return "نامشخص";
    default: return status!.startsWith("ok") ? "موفق" : status!;
  }
}
export function destinationFa(configured: boolean | undefined): string {
  return configured ? "فعال" : "غیرفعال (تنظیم نشده)";
}
