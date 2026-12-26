import { AppError } from "./errors.ts";

/**
 * Cursor pagination contract for list endpoints:
 *   GET /api/<resource>?limit=30&before_id=<last id of previous page>
 * Response adds `next_before_id` (id to pass next, or null when the page
 * was not full) and `has_more`. Ordering stays chronological
 * (timestamp DESC, id DESC); the cursor is applied as a (timestamp, id)
 * tuple comparison so backdated rows cannot skip/repeat across pages.
 */
export interface PageParams {
  limit: number;
  beforeId: number | null;
}

export function parsePageParams(
  request: Request,
  defaultLimit: number,
  maxLimit = 200
): PageParams {
  const url = new URL(request.url);
  const rawLimit = url.searchParams.get("limit");
  const limit =
    rawLimit === null
      ? defaultLimit
      : Math.min(Math.max(Math.floor(Number(rawLimit)) || defaultLimit, 1), maxLimit);
  const rawBefore = url.searchParams.get("before_id");
  let beforeId: number | null = null;
  if (rawBefore !== null && rawBefore !== "") {
    const n = Number(rawBefore);
    if (!Number.isInteger(n) || n <= 0) {
      throw new AppError("before_id نامعتبر است", 400, "VALIDATION_ERROR");
    }
    beforeId = n;
  }
  return { limit, beforeId };
}

/**
 * SQL fragment + bind for the tuple cursor. `table`/`tsColumn` are internal
 * constants (never user input). The subquery deliberately ignores
 * deleted_at so a cursor row deleted between pages still paginates.
 */
export function cursorClause(
  table: string,
  tsColumn: string,
  beforeId: number | null,
  alias = ""
): { sql: string; binds: unknown[] } {
  if (beforeId === null) return { sql: "", binds: [] };
  const p = alias ? `${alias}.` : "";
  return {
    sql: ` AND (${p}${tsColumn}, ${p}id) < (SELECT ${tsColumn}, id FROM ${table} WHERE id = ?)`,
    binds: [beforeId],
  };
}

export function pageMeta<T extends { id?: unknown }>(
  items: T[],
  limit: number
): { next_before_id: number | null; has_more: boolean } {
  const hasMore = items.length >= limit && items.length > 0;
  const last = items[items.length - 1];
  return {
    next_before_id: hasMore && last ? Number(last.id) : null,
    has_more: hasMore,
  };
}
