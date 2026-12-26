import type { Env } from "../types.ts";
import { parseJsonSafe } from "./errors.ts";
import { DEFAULT_TIMEZONE, isValidTimeZone } from "./time.ts";

/**
 * UI defaults persisted as JSON in app_settings under key 'ui_defaults'.
 * `timezone` is the source of truth for every `local_date` computation:
 * user-settable via PUT /api/settings/defaults, default Asia/Tehran.
 * Resolution order per request: ui_defaults.timezone (if valid IANA)
 * -> env.TIMEZONE (if valid) -> Asia/Tehran.
 */
/** Trading-form fields the user can reorder (phase 9). */
export const TRADING_FIELD_ORDER_VALUES = [
  "market",
  "symbol",
  "exchange",
  "strategy",
  "order_type",
  "timeframe",
] as const;

export interface UiDefaults {
  default_leverage: number;
  /** Kept for backward compatibility; the frontend no longer edits it. */
  water_goal: number;
  default_sets: number;
  default_reps: number;
  default_rr: number;
  timezone: string;
  /** Display order of trading-form fields; subset of TRADING_FIELD_ORDER_VALUES. */
  trading_field_order: string[];
  gym_push_name: string;
  gym_pull_name: string;
  gym_legs_name: string;
  // Phase 13 frontend keys stored in ui_defaults (mirrored into phase13
  // settings where the backend acts on them: loss cap, sleep reminder, FX).
  sleep_reminder_enabled?: boolean;
  sleep_reminder_time?: string | null;
  daily_loss_cap_usdt?: number | null;
  trading_active_account?: string | null;
  trading_accounts?: string[];
  finance_monthly_budget_irt?: number | null;
  finance_savings_goal_irt?: number | null;
  finance_savings_goal_saved_irt?: number | null;
  finance_fx_usd_irt?: number | null;
  finance_recurring?: Record<string, unknown>[];
  dashboard_sections?: string[];
}

export const DEFAULT_UI_DEFAULTS: UiDefaults = {
  default_leverage: 10,
  water_goal: 8,
  default_sets: 3,
  default_reps: 10,
  default_rr: 2,
  timezone: DEFAULT_TIMEZONE,
  trading_field_order: [...TRADING_FIELD_ORDER_VALUES],
  gym_push_name: "Push",
  gym_pull_name: "Pull",
  gym_legs_name: "Legs",
};

/** Stored defaults merged over factory defaults; invalid timezone repaired. */
export async function readUiDefaults(env: Env): Promise<UiDefaults> {
  let stored: Partial<UiDefaults> = {};
  try {
    const row = await env.DB.prepare(
      "SELECT value FROM app_settings WHERE key = 'ui_defaults'"
    ).first<{ value: string }>();
    if (row) stored = parseJsonSafe<Partial<UiDefaults>>(row.value, {});
  } catch {
    stored = {};
  }
  const merged: UiDefaults = { ...DEFAULT_UI_DEFAULTS, ...stored };
  if (!isValidTimeZone(merged.timezone)) merged.timezone = DEFAULT_TIMEZONE;
  // Repair a corrupted stored order (unknown/duplicate entries) rather than
  // handing the frontend values it cannot render.
  const order = Array.isArray(merged.trading_field_order)
    ? merged.trading_field_order.filter(
        (v, i, arr) =>
          (TRADING_FIELD_ORDER_VALUES as readonly string[]).includes(v) &&
          arr.indexOf(v) === i
      )
    : [];
  merged.trading_field_order =
    order.length > 0 ? order : [...DEFAULT_UI_DEFAULTS.trading_field_order];
  for (const key of ["gym_push_name", "gym_pull_name", "gym_legs_name"] as const) {
    if (typeof merged[key] !== "string" || merged[key].trim().length === 0) {
      merged[key] = DEFAULT_UI_DEFAULTS[key];
    }
  }
  return merged;
}

/**
 * Timezone for local_date derivation, cached per isolate (keyed by the DB
 * binding object so separate environments never share an entry) with a
 * short TTL as a safety net. PUT /api/settings/defaults invalidates the
 * entry immediately via invalidateTimezoneCache, so a timezone change
 * applies from the very next request in this isolate.
 */
const TZ_CACHE_TTL_MS = 5 * 60 * 1000;
const tzCache = new WeakMap<object, { tz: string; expiresAt: number }>();

export function invalidateTimezoneCache(env: Env): void {
  tzCache.delete(env.DB as object);
}

export async function resolveTimezone(env: Env): Promise<string> {
  const cached = tzCache.get(env.DB as object);
  if (cached && cached.expiresAt > Date.now()) return cached.tz;
  let tz: string | null = null;
  try {
    const row = await env.DB.prepare(
      "SELECT value FROM app_settings WHERE key = 'ui_defaults'"
    ).first<{ value: string }>();
    if (row) {
      const parsed = parseJsonSafe<{ timezone?: unknown }>(row.value, {});
      if (isValidTimeZone(parsed.timezone)) tz = parsed.timezone;
    }
  } catch {
    // app_settings may not exist pre-migration; fall through to env/default.
  }
  if (!tz) tz = isValidTimeZone(env.TIMEZONE) ? env.TIMEZONE : DEFAULT_TIMEZONE;
  tzCache.set(env.DB as object, { tz, expiresAt: Date.now() + TZ_CACHE_TTL_MS });
  return tz;
}
