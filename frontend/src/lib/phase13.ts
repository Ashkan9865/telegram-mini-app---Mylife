import { api } from "./api";
import { getAppTimezone, jalaliParts, toLocalDateString } from "./format";

/** Try an optional phase13 endpoint; null when absent/failing (fallback path). */
export async function tryGet<T>(path: string): Promise<T | null> {
  try { return await api.get<T>(path); } catch { return null; }
}
export async function tryGetCached<T>(path: string): Promise<T | null> {
  try { return await api.getCached<T>(path, 60000); } catch { return null; }
}

export type Defaults = Record<string, unknown>;
export async function loadDefaults(): Promise<Defaults> {
  const r = await tryGetCached<{ ok: true; defaults?: Defaults }>("/api/settings/defaults");
  return r?.defaults ?? {};
}
/** Merge-save ui_defaults keys without clobbering the rest. */
export async function saveDefaults(patch: Defaults): Promise<Defaults> {
  const current = await loadDefaults().catch(() => ({} as Defaults));
  const next = { ...current, ...patch, timezone: (current.timezone as string) || getAppTimezone() };
  const r = await api.put<{ ok: true; defaults?: Defaults }>("/api/settings/defaults", next);
  api.getCached("/api/settings/defaults", 0).catch(() => {});
  return r.defaults ?? next;
}

export const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null;
export const str = (v: unknown): string => (typeof v === "string" ? v : "");
export const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** Last N local dates (oldest first) in the app timezone. */
export function lastNDates(n: number): string[] {
  const out: string[] = [];
  const today = toLocalDateString();
  const base = new Date(`${today}T12:00:00Z`).getTime();
  for (let i = n - 1; i >= 0; i--) out.push(new Date(base - i * 86400000).toISOString().slice(0, 10));
  return out;
}
/** Jalali chart label «۸ دی» (phase 17). */
export const dayLabel = (isoDate: string) => { const j = jalaliParts(isoDate); return `${j.d}/${j.m}`; };
/** Gregorian chart label — trading log exception. */
export const dayLabelGregorian = (isoDate: string) => isoDate.slice(5).replace("-", "/");
export function dateOf(ts?: string | null, localDate?: string | null): string {
  if (localDate) return localDate;
  return ts ? toLocalDateString(ts) : "";
}
export function hourInAppTz(d = new Date()): number {
  try {
    return Number(new Intl.DateTimeFormat("en-GB", { timeZone: getAppTimezone(), hour: "2-digit", hourCycle: "h23" }).format(d));
  } catch { return d.getHours(); }
}
export function minutesOfDayInAppTz(d = new Date()): number {
  try {
    const p = new Intl.DateTimeFormat("en-GB", { timeZone: getAppTimezone(), hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
    const g = (t: string) => Number(p.find((x) => x.type === t)?.value ?? 0);
    return g("hour") * 60 + g("minute");
  } catch { return d.getHours() * 60 + d.getMinutes(); }
}
export const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
export const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
export function stddev(xs: number[]): number | null {
  if (xs.length < 2) return null;
  const m = avg(xs)!;
  return Math.sqrt(avg(xs.map((x) => (x - m) ** 2))!);
}
