// Timezone-aware formatting. Source of truth: ui_defaults.timezone
// (loaded by App on start, user-settable in settings); default Asia/Tehran.
// Phase 17 (اشکان): every date shown in the app is Shamsi (Jalali) only —
// no Gregorian twin, no raw ISO. Storage stays Gregorian ISO (local_date);
// conversion happens only at display / picker level, no date library.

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

/** Weekday + Jalali date only (phase 17). */
export function formatDateFull(input?: DateInput): string {
  try {
    const { date, tz } = parts(input);
    const weekday = new Intl.DateTimeFormat("fa-IR", { timeZone: tz, weekday: "long" }).format(date);
    return `${weekday}، ${formatDateShort(input)}`;
  } catch { return "—"; }
}
/** Today header only (Ashkan phase 17): Jalali plus Gregorian alongside. */
export function formatDateToday(input?: DateInput): string {
  return `${formatDateFull(input)} • ${formatDateGregorian(input)}`;
}
/** Jalali date only for list rows. */
export function formatDateShort(input?: DateInput): string {
  if (input === null || input === undefined || input === "") return "—";
  try {
    const { date, tz } = parts(input);
    return new Intl.DateTimeFormat("fa-IR", { timeZone: tz, day: "numeric", month: "long", year: "numeric" }).format(date);
  } catch { return "—"; }
}
/** Gregorian date — trading log exception (Ashkan, phase 17). */
export function formatDateGregorian(input?: DateInput): string {
  if (input === null || input === undefined || input === "") return "—";
  try {
    const { date, tz } = parts(input);
    return new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "numeric", month: "short", year: "numeric" }).format(date);
  } catch { return "—"; }
}
export function formatDateFullGregorian(input?: DateInput): string {
  try {
    const { date, tz } = parts(input);
    return new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "long", day: "numeric", month: "short", year: "numeric" }).format(date);
  } catch { return "—"; }
}
/** Jalali y/m/d parts of a Gregorian date-only string or timestamp. */
export function jalaliParts(input?: DateInput): { y: number; m: number; d: number } {
  const { date, tz } = parts(input);
  const fp = new Intl.DateTimeFormat("fa-IR-u-ca-persian-nu-latn", { timeZone: tz, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(date);
  const g = (t: string) => Number(fp.find((x) => x.type === t)?.value ?? 0);
  return { y: g("year"), m: g("month"), d: g("day") };
}

/** «۴ دی» — compact Shamsi label for chart axes. */
export function formatDateDayMonth(input?: DateInput): string {
  if (input === null || input === undefined || input === "") return "—";
  try {
    const { date, tz } = parts(input);
    const fp = new Intl.DateTimeFormat("fa-IR", {
      timeZone: tz,
      day: "numeric",
      month: "short",
    }).formatToParts(date);
    const fg = (t: string) => fp.find((x) => x.type === t)?.value ?? "";
    return `${fg("day")} ${fg("month")}`;
  } catch {
    return "—";
  }
}

// --- Jalali <-> Gregorian conversion (for the Shamsi date picker) ---
// Standard arithmetic Jalali calendar (jalaali algorithm); storage stays
// Gregorian ISO, only the picker speaks Shamsi. Round-trip tested against
// Intl in frontend/tests/jalali.test.ts.

export const JALALI_MONTHS = [
  "فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور",
  "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند",
];

const jDiv = (a: number, b: number) => ~~(a / b);
const jMod = (a: number, b: number) => a - ~~(a / b) * b;
const JALALI_BREAKS = [-61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097, 2192, 2262, 2324, 2394, 2456, 3178];

function jalCal(jy: number): { leap: number; gy: number; march: number } {
  const bl = JALALI_BREAKS.length;
  const gy = jy + 621;
  let leapJ = -14;
  let jp = JALALI_BREAKS[0]!;
  let jump = 0;
  for (let i = 1; i < bl; i++) {
    const jm = JALALI_BREAKS[i]!;
    jump = jm - jp;
    if (jy < jm) break;
    leapJ += jDiv(jump, 33) * 8 + jDiv(jMod(jump, 33), 4);
    jp = jm;
  }
  let n = jy - jp;
  leapJ += jDiv(n, 33) * 8 + jDiv(jMod(n, 33) + 3, 4);
  if (jMod(jump, 33) === 4 && jump - n === 4) leapJ += 1;
  const leapG = jDiv(gy, 4) - jDiv((jDiv(gy, 100) + 1) * 3, 4) - 150;
  const march = 20 + leapJ - leapG;
  if (jump - n < 6) n = n - jump + jDiv(jump + 4, 33) * 33;
  let leap = jMod(jMod(n + 1, 33) - 1, 4);
  if (leap === -1) leap = 4;
  return { leap, gy, march };
}

function g2d(gy: number, gm: number, gd: number): number {
  let d = jDiv((gy + jDiv(gm - 8, 6) + 100100) * 1461, 4)
    + jDiv(153 * jMod(gm + 9, 12) + 2, 5) + gd - 34840408;
  d = d - jDiv(jDiv(gy + 100100 + jDiv(gm - 8, 6), 100) * 3, 4) + 752;
  return d;
}

function d2g(jdn: number): { gy: number; gm: number; gd: number } {
  let j = 4 * jdn + 139361631;
  j = j + jDiv(jDiv(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
  const i = jDiv(jMod(j, 1461), 4) * 5 + 308;
  const gd = jDiv(jMod(i, 153), 5) + 1;
  const gm = jMod(jDiv(i, 153), 12) + 1;
  const gy = jDiv(j, 1461) - 100100 + jDiv(8 - gm, 6);
  return { gy, gm, gd };
}

function j2d(jy: number, jm: number, jd: number): number {
  const r = jalCal(jy);
  return g2d(r.gy, 3, r.march) + (jm - 1) * 31 - jDiv(jm, 7) * (jm - 7) + jd - 1;
}

function d2j(jdn: number): { jy: number; jm: number; jd: number } {
  const gy = d2g(jdn).gy;
  let jy = gy - 621;
  const r = jalCal(jy);
  const jdn1f = g2d(gy, 3, r.march);
  let k = jdn - jdn1f;
  if (k >= 0) {
    if (k <= 185) return { jy, jm: 1 + jDiv(k, 31), jd: jMod(k, 31) + 1 };
    k -= 186;
  } else {
    jy -= 1;
    k += 179;
    if (r.leap === 1) k += 1;
  }
  return { jy, jm: 7 + jDiv(k, 30), jd: jMod(k, 30) + 1 };
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Gregorian ISO date (YYYY-MM-DD) -> Shamsi {jy, jm, jd}; null if invalid. */
export function isoToJalali(iso: string): { jy: number; jm: number; jd: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  if (!m) return null;
  return d2j(g2d(+m[1]!, +m[2]!, +m[3]!));
}

/** Shamsi date -> Gregorian ISO date (YYYY-MM-DD) for storage. */
export function jalaliToIso(jy: number, jm: number, jd: number): string {
  const { gy, gm, gd } = d2g(j2d(jy, jm, jd));
  return `${gy}-${pad2(gm)}-${pad2(gd)}`;
}

export function isLeapJalaliYear(jy: number): boolean {
  return jalCal(jy).leap === 0;
}

export function jalaliMonthDays(jy: number, jm: number): number {
  if (jm <= 6) return 31;
  if (jm <= 11) return 30;
  return isLeapJalaliYear(jy) ? 30 : 29;
}

/** ISO date +/- n days (calendar arithmetic on the date-only value). */
export function addDaysIso(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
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

export const jalaliToGregorian = jalaliToIso;
export const jalaliMonthLength = jalaliMonthDays;
