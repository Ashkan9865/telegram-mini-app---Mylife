import type { Env } from "../types.ts";
import { AppError } from "../lib/errors.ts";
import { nowIso } from "../lib/time.ts";
import { parsePositiveIntId } from "../lib/validation.ts";

/**
 * Undo contract: POST /api/restore/:resource/:id
 * Restores a soft-deleted row (deleted_at = NULL). Idempotent: restoring an
 * already-active row returns { ok: true, restored: false }.
 * app_lists are NOT here: their delete is is_active=0, restored via
 * PATCH /api/lists/:id { is_active: true }.
 */
export const RESTORE_RESOURCES = {
  sleep: "sleep_logs",
  meals: "meal_logs",
  finance: "finance_logs",
  tasks: "daily_tasks",
  trades: "trades",
  activity: "activity_logs",
  wellness: "wellness_logs",
  journal: "trading_journal_entries",
  emotion: "emotion_journal_entries",
  workouts: "workout_sessions",
} as const;

export type RestoreResource = keyof typeof RESTORE_RESOURCES;

export function isRestoreResource(value: string): value is RestoreResource {
  return Object.prototype.hasOwnProperty.call(RESTORE_RESOURCES, value);
}

export async function restoreResource(env: Env, resource: string, idRaw: string) {
  if (!isRestoreResource(resource)) {
    throw new AppError("منبع نامعتبر است", 404, "NOT_FOUND");
  }
  const id = parsePositiveIntId(idRaw);
  const table = RESTORE_RESOURCES[resource];

  const existing = await env.DB.prepare(`SELECT id, deleted_at FROM ${table} WHERE id = ?`)
    .bind(id)
    .first<{ id: number; deleted_at: string | null }>();
  if (!existing) throw new AppError("رکورد پیدا نشد", 404, "NOT_FOUND");
  if (existing.deleted_at === null) {
    return { ok: true, resource, id, restored: false };
  }

  try {
    // Tables without updated_at (activity/wellness/journal) skip it.
    const hasUpdatedAt = ["sleep", "meals", "finance", "tasks", "trades", "workouts", "emotion"].includes(
      resource
    );
    const sql = hasUpdatedAt
      ? `UPDATE ${table} SET deleted_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL`
      : `UPDATE ${table} SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL`;
    const stmt = env.DB.prepare(sql);
    const res = hasUpdatedAt
      ? await stmt.bind(nowIso(), id).run()
      : await stmt.bind(id).run();
    return { ok: true, resource, id, restored: res.meta.changes > 0 };
  } catch {
    // Unique-index conflicts: sleep/meal pair already has an active row of
    // this type, or another workout session is currently open.
    throw new AppError(
      "بازگردانی ممکن نیست؛ رکورد فعال مشابهی وجود دارد",
      409,
      "RESTORE_CONFLICT"
    );
  }
}
