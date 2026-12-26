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
export interface UiDefaults {
  default_leverage: number;
  water_goal: number;
  default_sets: number;
  default_reps: number;
  default_rr: number;
  timezone: string;
}

export const DEFAULT_UI_DEFAULTS: UiDefaults = {
  default_leverage: 10,
  water_goal: 8,
  default_sets: 3,
  default_reps: 10,
  default_rr: 2,
  timezone: DEFAULT_TIMEZONE,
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
  return merged;
}

/**
 * Per-request timezone for local_date derivation. Reads app_settings once;
 * callers pass the result down to route handlers (no per-handler queries).
 */
export async function resolveTimezone(env: Env): Promise<string> {
  try {
    const row = await env.DB.prepare(
      "SELECT value FROM app_settings WHERE key = 'ui_defaults'"
    ).first<{ value: string }>();
    if (row) {
      const parsed = parseJsonSafe<{ timezone?: unknown }>(row.value, {});
      if (isValidTimeZone(parsed.timezone)) return parsed.timezone;
    }
  } catch {
    // app_settings may not exist pre-migration; fall through to env/default.
  }
  if (isValidTimeZone(env.TIMEZONE)) return env.TIMEZONE;
  return DEFAULT_TIMEZONE;
}
