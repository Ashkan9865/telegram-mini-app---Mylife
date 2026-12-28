import { z } from "zod";
import type { Env } from "../types.ts";
import { AppError, parseJsonSafe } from "../lib/errors.ts";
import { cursorClause, pageSlice, parsePageParams } from "../lib/pagination.ts";
import {
  DEFAULT_UI_DEFAULTS,
  TRADING_FIELD_ORDER_VALUES,
  invalidateTimezoneCache,
  readUiDefaults,
  type UiDefaults,
} from "../lib/settings.ts";
import { isValidIsoDateString, nowIso, toLocalDate } from "../lib/time.ts";
import { isoDateTimeSchema, parseBody, parsePositiveIntId, timezoneSchema } from "../lib/validation.ts";
import { writePhase13Settings } from "../lib/phase13.ts";
import { addDaysToLocalDate } from "../lib/time.ts";
import { normalizeQueryValue } from "../lib/digits.ts";

/**
 * Customizable lists, activity/wellness logs, trading journal, UI defaults.
 * (Rewritten readably from the compact Phase-4 version — BE-12.)
 */

// --- App lists (BE-17: delete is soft via is_active=0, restorable) ---
const listKindSchema = z.enum([
  "exercise_push",
  "exercise_pull",
  "exercise_legs",
  "finance_expense",
  "finance_income",
  "finance_saving",
  "activity_preset",
  "pill",
  "supplement",
]);

/**
 * Per-item metadata (phase 9), e.g. a pill/supplement's daily target count
 * and dose amount. Merged into the stored meta_json on create/update, so
 * unrelated stored keys survive; a `null` value clears that key.
 */
const clockSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "ساعت باید HH:MM باشد");
const listMetaSchema = z
  .object({
    daily_target: z.number().finite().nonnegative().max(100_000).nullable().optional(),
    dose: z.number().finite().nonnegative().max(100_000).nullable().optional(),
    // Medication schedule / inventory (phase 13, pill+supplement lists).
    times: z.array(clockSchema).max(12).nullable().optional(),
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).nullable().optional(),
    reminder_enabled: z.boolean().nullable().optional(),
    reminder_minutes_before: z.number().int().min(0).max(1440).nullable().optional(),
    // Legacy frontend aliases (phase 13 panel): accepted and normalized to
    // the canonical keys above in mergeListMeta, never stored as-is.
    schedule_times: z.array(clockSchema).max(12).nullable().optional(),
    reminder: z.boolean().nullable().optional(),
    inventory: z.number().finite().min(0).max(1_000_000).nullable().optional(),
    inventory_low: z.number().finite().min(0).max(100_000).nullable().optional(),
    inventory_count: z.number().finite().min(0).max(1_000_000).nullable().optional(),
    low_stock_threshold: z.number().finite().min(0).max(100_000).nullable().optional(),
    unit: z.string().trim().max(30).nullable().optional(),
    muscle_group: z.string().trim().max(60).nullable().optional(),
  })
  .strict();

type ListMetaPatch = z.infer<typeof listMetaSchema>;

function mergeListMeta(
  storedRaw: string | null | undefined,
  patch: ListMetaPatch | undefined
): Record<string, unknown> {
  const merged: Record<string, unknown> = {
    ...parseJsonSafe<Record<string, unknown>>(storedRaw, {}),
  };
  // Normalize legacy aliases already stored by the phase 13 panel.
  const ALIASES: Record<string, string> = {
    schedule_times: "times", reminder: "reminder_enabled",
    inventory: "inventory_count", inventory_low: "low_stock_threshold",
  };
  for (const [alias, canonical] of Object.entries(ALIASES)) {
    if (alias in merged) {
      if (!(canonical in merged)) merged[canonical] = merged[alias];
      delete merged[alias];
    }
  }
  if (patch) {
    for (const [rawKey, value] of Object.entries(patch)) {
      const key = ALIASES[rawKey] ?? rawKey;
      if (value === null) delete merged[key];
      else if (value !== undefined) merged[key] = value;
    }
  }
  return merged;
}

const createListSchema = z
  .object({
    kind: listKindSchema,
    value: z.string().trim().min(1).max(100),
    label: z.string().trim().max(100).default(""),
    sort_order: z.number().int().min(0).max(999).default(50),
    is_active: z.boolean().default(true),
    meta: listMetaSchema.optional(),
  })
  .strict();

const updateListSchema = z
  .object({
    value: z.string().trim().min(1).max(100).optional(),
    label: z.string().trim().max(100).optional(),
    sort_order: z.number().int().min(0).max(999).optional(),
    is_active: z.boolean().optional(),
    meta: listMetaSchema.optional(),
  })
  .strict();

interface AppListRow extends Record<string, unknown> {
  id: number;
  kind: string;
  meta_json: string;
}

export async function listAppLists(request: Request, env: Env) {
  const includeInactive =
    new URL(request.url).searchParams.get("include_inactive") === "1";
  const res = await env.DB.prepare(
    `SELECT * FROM app_lists
     ${includeInactive ? "" : "WHERE is_active = 1"}
     ORDER BY kind, sort_order, id`
  ).all<AppListRow>();
  const grouped: Record<string, unknown[]> = {};
  const items = res.results.map((row) => ({ ...row, meta: parseJsonSafe(row.meta_json, {}) }));
  for (const item of items) {
    (grouped[item.kind] ??= []).push(item);
  }
  return { ok: true, lists: grouped, items };
}

export async function createAppList(request: Request, env: Env) {
  const body = await parseBody(request, createListSchema);
  const now = nowIso();
  // Meta merges over any stored meta (reactivating a soft-deleted value
  // must not wipe its daily_target/dose unless the patch says so).
  const existing = await env.DB.prepare(
    "SELECT meta_json FROM app_lists WHERE kind = ? AND value = ?"
  )
    .bind(body.kind, body.value)
    .first<{ meta_json: string }>();
  const meta = mergeListMeta(existing?.meta_json, body.meta);
  // Re-adding a previously soft-deleted value reactivates it instead of 409.
  const res = await env.DB.prepare(
    `INSERT INTO app_lists (kind, value, label, meta_json, sort_order, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(kind, value) DO UPDATE SET
       label = excluded.label, meta_json = excluded.meta_json,
       sort_order = excluded.sort_order,
       is_active = excluded.is_active, updated_at = excluded.updated_at`
  )
    .bind(
      body.kind,
      body.value,
      body.label || body.value,
      JSON.stringify(meta),
      body.sort_order,
      body.is_active ? 1 : 0,
      now,
      now
    )
    .run();
  const row = await env.DB.prepare("SELECT id FROM app_lists WHERE kind = ? AND value = ?")
    .bind(body.kind, body.value)
    .first<{ id: number }>();
  return { ok: true, id: row?.id ?? res.meta.last_row_id, meta };
}

export async function updateAppList(request: Request, env: Env, idRaw: string) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateListSchema);
  const old = await env.DB.prepare("SELECT * FROM app_lists WHERE id = ?")
    .bind(id)
    .first<Record<string, unknown>>();
  if (!old) throw new AppError("مورد پیدا نشد", 404, "NOT_FOUND");
  const meta = mergeListMeta(old.meta_json as string, body.meta);
  try {
    await env.DB.prepare(
      "UPDATE app_lists SET value = ?, label = ?, meta_json = ?, sort_order = ?, is_active = ?, updated_at = ? WHERE id = ?"
    )
      .bind(
        body.value ?? old.value,
        body.label ?? old.label,
        JSON.stringify(meta),
        body.sort_order ?? old.sort_order,
        body.is_active === undefined ? old.is_active : body.is_active ? 1 : 0,
        nowIso(),
        id
      )
      .run();
  } catch {
    throw new AppError("این مورد در لیست هست", 409, "DUPLICATE");
  }
  return { ok: true, id, meta };
}

const reorderListsSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            id: z.number().int().positive(),
            sort_order: z.number().int().min(0).max(999),
          })
          .strict()
      )
      .min(1)
      .max(200)
      .refine((arr) => new Set(arr.map((i) => i.id)).size === arr.length, {
        message: "شناسه‌ها نباید تکراری باشند",
      }),
  })
  .strict();

/**
 * PUT /api/lists/reorder { items: [{ id, sort_order }] }
 * One batch instead of N sequential PATCHes. Single-user app (no user_id
 * column): ownership = every id must exist, validated BEFORE any write so
 * a bad id rejects the whole reorder unchanged.
 */
export async function reorderAppLists(request: Request, env: Env) {
  const body = await parseBody(request, reorderListsSchema);
  const ids = body.items.map((i) => i.id);
  const found = new Set<number>();
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const ph = chunk.map(() => "?").join(",");
    const res = await env.DB.prepare(`SELECT id FROM app_lists WHERE id IN (${ph})`)
      .bind(...chunk)
      .all<{ id: number }>();
    for (const r of res.results) found.add(Number(r.id));
  }
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length > 0) {
    throw new AppError(`مورد پیدا نشد: ${missing.join(", ")}`, 404, "NOT_FOUND");
  }
  const now = nowIso();
  await env.DB.batch(
    body.items.map((item) =>
      env.DB.prepare("UPDATE app_lists SET sort_order = ?, updated_at = ? WHERE id = ?").bind(
        item.sort_order,
        now,
        item.id
      )
    )
  );
  return { ok: true, updated: body.items.length, items: body.items };
}

/** Soft delete: historical records keep their text; restore via PATCH is_active=true. */
export async function deleteAppList(env: Env, idRaw: string) {
  const id = parsePositiveIntId(idRaw);
  const res = await env.DB.prepare(
    "UPDATE app_lists SET is_active = 0, updated_at = ? WHERE id = ?"
  )
    .bind(nowIso(), id)
    .run();
  if (!res.meta.changes) throw new AppError("مورد پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id };
}

// --- Activity logs ---
const createActivitySchema = z
  .object({
    title: z.string().trim().min(1).max(150),
    category: z.string().trim().max(80).default(""),
    duration_minutes: z.number().int().positive().max(1440).optional().nullable(),
    note: z.string().max(1000).default(""),
    timestamp: isoDateTimeSchema.optional(),
    is_habit: z.boolean().default(false),
    started_at: isoDateTimeSchema.optional().nullable(),
    ended_at: isoDateTimeSchema.optional().nullable(),
    local_date: z
      .string()
      .refine(isValidIsoDateString, "تاریخ باید YYYY-MM-DD معتبر باشد")
      .optional(),
  })
  .strict();

const updateActivitySchema = z
  .object({
    title: z.string().trim().min(1).max(150).optional(),
    category: z.string().trim().max(80).optional(),
    duration_minutes: z.number().int().positive().max(1440).optional().nullable(),
    note: z.string().max(1000).optional(),
    timestamp: isoDateTimeSchema.optional(),
    is_habit: z.boolean().optional(),
    started_at: isoDateTimeSchema.optional().nullable(),
    ended_at: isoDateTimeSchema.optional().nullable(),
    local_date: z
      .string()
      .refine(isValidIsoDateString, "تاریخ باید YYYY-MM-DD معتبر باشد")
      .optional(),
  })
  .strict();

/**
 * Default scope is today (Today tab). History: ?all=1 or ?date=YYYY-MM-DD,
 * paginated with limit/before_id in every scope.
 */
function dayScope(request: Request, tz: string): { sql: string; binds: unknown[] } {
  const url = new URL(request.url);
  if (url.searchParams.get("all") === "1") return { sql: "", binds: [] };
  const daysRaw = normalizeQueryValue(url.searchParams.get("days"));
  if (daysRaw !== null && Number(daysRaw) > 0) {
    const days = Math.min(Math.floor(Number(daysRaw)), 365);
    const from = addDaysToLocalDate(toLocalDate(new Date(), tz), -days + 1);
    return { sql: " AND local_date >= ?", binds: [from] };
  }
  const dateParam = url.searchParams.get("date");
  const date =
    dateParam && isValidIsoDateString(dateParam) ? dateParam : toLocalDate(new Date(), tz);
  return { sql: " AND local_date = ?", binds: [date] };
}

export async function listActivity(request: Request, env: Env, tz: string) {
  const { limit, beforeId } = parsePageParams(request, 100);
  const scope = dayScope(request, tz);
  const cursor = cursorClause("activity_logs", "timestamp", beforeId);
  const res = await env.DB.prepare(
    `SELECT * FROM activity_logs
     WHERE deleted_at IS NULL${scope.sql}${cursor.sql}
     ORDER BY timestamp DESC, id DESC LIMIT ?`
  )
    .bind(...scope.binds, ...cursor.binds, limit + 1)
    .all<Record<string, unknown>>();
  const { items, ...meta } = pageSlice(res.results, limit);
  return {
    ok: true,
    items: items.map((r) => ({
      ...r,
      is_habit: Boolean(r.is_habit),
      is_running: Boolean(r.started_at) && !r.ended_at,
    })),
    ...meta,
  };
}

export async function createActivity(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, createActivitySchema);
  const now = nowIso();
  const ts = body.timestamp ?? now;
  const localDate = body.local_date ?? toLocalDate(ts, tz);
  const duration =
    body.duration_minutes ??
    (body.started_at && body.ended_at
      ? Math.max(
          0,
          Math.round((Date.parse(body.ended_at) - Date.parse(body.started_at)) / 60000)
        )
      : null);
  const res = await env.DB.prepare(
    `INSERT INTO activity_logs
      (local_date, timestamp, title, category, duration_minutes, note, created_at,
       started_at, ended_at, is_habit)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      localDate, ts, body.title, body.category, duration, body.note, now,
      body.started_at ?? null, body.ended_at ?? null, body.is_habit ? 1 : 0
    )
    .run();
  return { ok: true, id: res.meta.last_row_id, local_date: localDate };
}

export async function updateActivity(request: Request, env: Env, idRaw: string, tz: string) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateActivitySchema);
  const existing = await env.DB.prepare(
    "SELECT * FROM activity_logs WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("فعالیت پیدا نشد", 404, "NOT_FOUND");
  const ts = body.timestamp ?? String(existing.timestamp);
  const localDate = body.local_date ?? toLocalDate(ts, tz);
  await env.DB.prepare(
    `UPDATE activity_logs
     SET local_date = ?, timestamp = ?, title = ?, category = ?, duration_minutes = ?, note = ?,
         started_at = ?, ended_at = ?, is_habit = ?
     WHERE id = ?`
  )
    .bind(
      localDate,
      ts,
      body.title ?? existing.title,
      body.category ?? existing.category,
      body.duration_minutes !== undefined ? body.duration_minutes : existing.duration_minutes,
      body.note ?? existing.note,
      body.started_at !== undefined ? body.started_at : existing.started_at,
      body.ended_at !== undefined ? body.ended_at : existing.ended_at,
      body.is_habit === undefined ? existing.is_habit : body.is_habit ? 1 : 0,
      id
    )
    .run();
  return { ok: true, id, local_date: localDate };
}

export async function deleteActivity(env: Env, idRaw: string) {
  const id = parsePositiveIntId(idRaw);
  const res = await env.DB.prepare(
    "UPDATE activity_logs SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(nowIso(), id)
    .run();
  if (!res.meta.changes) throw new AppError("فعالیت پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id };
}

// --- Wellness logs (pill / supplement / water) ---
const createWellnessSchema = z
  .object({
    kind: z.enum(["pill", "supplement", "water"]),
    name: z.string().trim().min(1).max(100),
    amount: z.number().positive().max(10000).optional().nullable(),
    unit: z.string().trim().max(30).default(""),
    note: z.string().max(500).default(""),
    timestamp: isoDateTimeSchema.optional(),
    status: z.enum(["taken", "skipped", "missed"]).default("taken"),
    scheduled_time: clockSchema.optional().nullable(),
    /** Units taken from inventory (default 1 for pill/supplement taken). */
    inventory_units: z.number().min(0).max(1000).optional(),
  })
  .strict();

const updateWellnessSchema = z
  .object({
    kind: z.enum(["pill", "supplement", "water"]).optional(),
    name: z.string().trim().min(1).max(100).optional(),
    amount: z.number().positive().max(10000).optional().nullable(),
    unit: z.string().trim().max(30).optional(),
    note: z.string().max(500).optional(),
    timestamp: isoDateTimeSchema.optional(),
    status: z.enum(["taken", "skipped", "missed"]).optional(),
    scheduled_time: clockSchema.optional().nullable(),
    inventory_units: z.number().min(0).max(1000).optional(),
  })
  .strict();

/**
 * Adjust a pill/supplement list item's inventory_count in meta_json.
 * Returns the new count (null when the item has no inventory tracked).
 */
export async function adjustInventory(
  env: Env,
  kind: string,
  name: string,
  delta: number
): Promise<{ inventory_count: number | null; low_stock: boolean }> {
  if (kind === "water" || delta === 0) return { inventory_count: null, low_stock: false };
  const row = await env.DB.prepare(
    "SELECT id, meta_json FROM app_lists WHERE kind = ? AND value = ?"
  )
    .bind(kind, name)
    .first<{ id: number; meta_json: string }>();
  if (!row) return { inventory_count: null, low_stock: false };
  const meta = parseJsonSafe<Record<string, unknown>>(row.meta_json, {});
  if (typeof meta.inventory_count !== "number") {
    return { inventory_count: null, low_stock: false };
  }
  const next = Math.max(0, Math.round((meta.inventory_count + delta) * 100) / 100);
  meta.inventory_count = next;
  await env.DB.prepare("UPDATE app_lists SET meta_json = ?, updated_at = ? WHERE id = ?")
    .bind(JSON.stringify(meta), nowIso(), row.id)
    .run();
  const threshold =
    typeof meta.low_stock_threshold === "number" ? meta.low_stock_threshold : 0;
  return { inventory_count: next, low_stock: next <= threshold };
}

export async function listWellness(request: Request, env: Env, tz: string) {
  const { limit, beforeId } = parsePageParams(request, 100);
  const scope = dayScope(request, tz);
  const cursor = cursorClause("wellness_logs", "timestamp", beforeId);
  const res = await env.DB.prepare(
    `SELECT * FROM wellness_logs
     WHERE deleted_at IS NULL${scope.sql}${cursor.sql}
     ORDER BY timestamp DESC, id DESC LIMIT ?`
  )
    .bind(...scope.binds, ...cursor.binds, limit + 1)
    .all<Record<string, unknown>>();
  const { items, ...meta } = pageSlice(res.results, limit);
  return { ok: true, items, ...meta };
}

export async function createWellness(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, createWellnessSchema);
  const now = nowIso();
  const ts = body.timestamp ?? now;
  const localDate = toLocalDate(ts, tz);
  const units =
    body.status === "taken" && body.kind !== "water"
      ? (body.inventory_units ?? 1)
      : 0;
  const res = await env.DB.prepare(
    `INSERT INTO wellness_logs
      (local_date, timestamp, kind, name, amount, unit, note, created_at,
       status, scheduled_time, inventory_units)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      localDate, ts, body.kind, body.name, body.amount ?? null, body.unit, body.note, now,
      body.status, body.scheduled_time ?? null, units
    )
    .run();
  const inventory = await adjustInventory(env, body.kind, body.name, -units);
  return { ok: true, id: res.meta.last_row_id, local_date: localDate, ...inventory };
}

export async function updateWellness(request: Request, env: Env, idRaw: string, tz: string) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateWellnessSchema);
  const existing = await env.DB.prepare(
    "SELECT * FROM wellness_logs WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("رکورد پیدا نشد", 404, "NOT_FOUND");
  const ts = body.timestamp ?? String(existing.timestamp);
  const localDate = toLocalDate(ts, tz);
  const nextKind = body.kind ?? String(existing.kind);
  const nextName = body.name ?? String(existing.name);
  const nextStatus = body.status ?? String(existing.status ?? "taken");
  const nextUnits =
    nextStatus === "taken" && nextKind !== "water"
      ? (body.inventory_units ?? Number(existing.inventory_units ?? 0) ?? 1)
      : 0;
  await env.DB.prepare(
    `UPDATE wellness_logs
     SET local_date = ?, timestamp = ?, kind = ?, name = ?, amount = ?, unit = ?, note = ?,
         status = ?, scheduled_time = ?, inventory_units = ?
     WHERE id = ?`
  )
    .bind(
      localDate,
      ts,
      nextKind,
      nextName,
      body.amount !== undefined ? body.amount : existing.amount,
      body.unit ?? existing.unit,
      body.note ?? existing.note,
      nextStatus,
      body.scheduled_time !== undefined ? body.scheduled_time : existing.scheduled_time,
      nextUnits,
      id
    )
    .run();
  // Inventory follows the edit: restore old units, deduct new ones.
  await adjustInventory(
    env,
    String(existing.kind),
    String(existing.name),
    Number(existing.inventory_units ?? 0)
  );
  const inventory = await adjustInventory(env, nextKind, nextName, -nextUnits);
  return { ok: true, id, local_date: localDate, ...inventory };
}

export async function deleteWellness(env: Env, idRaw: string) {
  const id = parsePositiveIntId(idRaw);
  const existing = await env.DB.prepare(
    "SELECT kind, name, inventory_units FROM wellness_logs WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("رکورد پیدا نشد", 404, "NOT_FOUND");
  await env.DB.prepare(
    "UPDATE wellness_logs SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(nowIso(), id)
    .run();
  const inventory = await adjustInventory(
    env,
    String(existing.kind),
    String(existing.name),
    Number(existing.inventory_units ?? 0)
  );
  return { ok: true, id, ...inventory };
}

// --- Trading journal entries ---
const journalKindSchema = z.enum(["analysis", "scenario", "no_position", "note", "mistake", "rule"]);

const createJournalSchema = z
  .object({
    kind: journalKindSchema,
    title: z.string().trim().max(150).default(""),
    body: z.string().max(4000).default(""),
    symbol: z.string().trim().max(30).default(""),
    timeframe: z.string().trim().max(20).default(""),
    timestamp: isoDateTimeSchema.optional(),
  })
  .strict();

const updateJournalSchema = z
  .object({
    kind: journalKindSchema.optional(),
    title: z.string().trim().max(150).optional(),
    body: z.string().max(4000).optional(),
    symbol: z.string().trim().max(30).optional(),
    timeframe: z.string().trim().max(20).optional(),
    timestamp: isoDateTimeSchema.optional(),
  })
  .strict();

export async function listJournal(request: Request, env: Env) {
  const { limit, beforeId } = parsePageParams(request, 50);
  const cursor = cursorClause("trading_journal_entries", "timestamp", beforeId);
  const res = await env.DB.prepare(
    `SELECT * FROM trading_journal_entries
     WHERE deleted_at IS NULL${cursor.sql}
     ORDER BY timestamp DESC, id DESC LIMIT ?`
  )
    .bind(...cursor.binds, limit + 1)
    .all<Record<string, unknown>>();
  const { items, ...meta } = pageSlice(res.results, limit);
  return { ok: true, items, ...meta };
}

export async function createJournal(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, createJournalSchema);
  const now = nowIso();
  const ts = body.timestamp ?? now;
  const localDate = toLocalDate(ts, tz);
  const res = await env.DB.prepare(
    `INSERT INTO trading_journal_entries (local_date, timestamp, kind, title, body, symbol, timeframe, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(localDate, ts, body.kind, body.title, body.body, body.symbol.toUpperCase(), body.timeframe, now)
    .run();
  return { ok: true, id: res.meta.last_row_id, local_date: localDate };
}

export async function updateJournal(request: Request, env: Env, idRaw: string, tz: string) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateJournalSchema);
  const existing = await env.DB.prepare(
    "SELECT * FROM trading_journal_entries WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("یادداشت ژورنال پیدا نشد", 404, "NOT_FOUND");
  const ts = body.timestamp ?? String(existing.timestamp);
  const localDate = toLocalDate(ts, tz);
  await env.DB.prepare(
    `UPDATE trading_journal_entries
     SET local_date = ?, timestamp = ?, kind = ?, title = ?, body = ?, symbol = ?, timeframe = ?
     WHERE id = ?`
  )
    .bind(
      localDate,
      ts,
      body.kind ?? existing.kind,
      body.title ?? existing.title,
      body.body ?? existing.body,
      (body.symbol ?? String(existing.symbol)).toUpperCase(),
      body.timeframe ?? existing.timeframe,
      id
    )
    .run();
  return { ok: true, id, local_date: localDate };
}

export async function deleteJournal(env: Env, idRaw: string) {
  const id = parsePositiveIntId(idRaw);
  const res = await env.DB.prepare(
    "UPDATE trading_journal_entries SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(nowIso(), id)
    .run();
  if (!res.meta.changes) throw new AppError("یادداشت ژورنال پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id };
}

// --- UI defaults (incl. user timezone, default Asia/Tehran) ---
const gymNameSchema = z.string().trim().min(1).max(40);

const defaultsPatchSchema = z
  .object({
    default_leverage: z.number().positive().max(500).optional(),
    // Kept for backward compatibility; the frontend no longer sends it.
    water_goal: z.number().int().positive().max(30).optional(),
    default_sets: z.number().int().positive().max(20).optional(),
    default_reps: z.number().int().positive().max(100).optional(),
    default_rr: z.number().positive().max(20).optional(),
    timezone: timezoneSchema.optional(),
    trading_field_order: z
      .array(z.enum(TRADING_FIELD_ORDER_VALUES))
      .min(1)
      .max(6)
      .refine((arr) => new Set(arr).size === arr.length, "ترتیب فیلدها نباید تکراری باشد")
      .optional(),
    gym_push_name: gymNameSchema.optional(),
    gym_pull_name: gymNameSchema.optional(),
    gym_legs_name: gymNameSchema.optional(),
    // Phase 13 frontend keys (stored verbatim; some mirrored below).
    sleep_reminder_enabled: z.boolean().optional(),
    sleep_reminder_time: clockSchema.optional().nullable(),
    daily_loss_cap_usdt: z.number().positive().max(100_000_000).optional().nullable(),
    trading_active_account: z.string().trim().max(80).optional().nullable(),
    trading_accounts: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
    finance_monthly_budget_irt: z.number().min(0).max(100_000_000_000).optional().nullable(),
    finance_savings_goal_irt: z.number().min(0).max(100_000_000_000).optional().nullable(),
    finance_savings_goal_saved_irt: z.number().min(0).max(100_000_000_000).optional().nullable(),
    finance_fx_usd_irt: z.number().positive().max(10_000_000_000).optional().nullable(),
    finance_recurring: z.array(z.record(z.unknown())).max(100).optional(),
    dashboard_sections: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
  })
  .strict();

export async function getDefaults(env: Env) {
  return { ok: true, defaults: await readUiDefaults(env) };
}

/**
 * Merge-update: omitted fields keep their stored values (so an older
 * frontend that does not send `timezone` cannot reset it, and vice versa).
 */
export async function setDefaults(request: Request, env: Env) {
  const patch = await parseBody(request, defaultsPatchSchema);
  const current = await readUiDefaults(env);
  const next: UiDefaults = { ...DEFAULT_UI_DEFAULTS, ...current, ...patch };
  await env.DB.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ('ui_defaults', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  )
    .bind(JSON.stringify(next), nowIso())
    .run();
  invalidateTimezoneCache(env);
  // Mirror the keys the backend acts on into phase13 settings so the
  // daily-loss cap / sleep reminder / FX work whichever UI wrote them.
  const mirror: Record<string, unknown> = {};
  if (patch.daily_loss_cap_usdt !== undefined) {
    mirror.daily_loss_cap_usdt = patch.daily_loss_cap_usdt;
  }
  if (patch.finance_fx_usd_irt !== undefined) {
    mirror.fx = { usd_irt: patch.finance_fx_usd_irt };
  }
  if (patch.sleep_reminder_time !== undefined || patch.sleep_reminder_enabled !== undefined) {
    mirror.reminders = {
      sleep_time:
        patch.sleep_reminder_enabled === false
          ? null
          : (patch.sleep_reminder_time ?? next.sleep_reminder_time ?? null),
    };
  }
  if (Object.keys(mirror).length) {
    await writePhase13Settings(env, mirror as never);
  }
  return { ok: true, defaults: next };
}
