import { AppError } from "./errors.ts";
import { normalizeQueryValue } from "./digits.ts";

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
  const rawLimit = normalizeQueryValue(url.searchParams.get("limit"));
  const limit =
    rawLimit === null
      ? defaultLimit
      : Math.min(Math.max(Math.floor(Number(rawLimit)) || defaultLimit, 1), maxLimit);
  const rawBefore = normalizeQueryValue(url.searchParams.get("before_id"));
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

/**
 * limit+1 paging: callers fetch `limit + 1` rows and pass them here. The
 * extra row only proves another page exists, so an exactly-full final page
 * reports has_more=false instead of forcing one empty extra request.
 * Response shape is unchanged: items (<= limit), next_before_id, has_more.
 */
export function pageSlice<T extends { id?: unknown }>(
  rows: T[],
  limit: number
): { items: T[]; next_before_id: number | null; has_more: boolean } {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];
  return {
    items,
    next_before_id: hasMore && last ? Number(last.id) : null,
    has_more: hasMore,
  };
}

/** @deprecated fetch limit+1 and use pageSlice; kept for shape compat. */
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
