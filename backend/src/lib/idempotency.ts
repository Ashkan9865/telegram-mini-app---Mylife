import type { Env } from "../types.ts";
import { AppError } from "./errors.ts";
import { logEvent } from "./log.ts";
import { nowIso } from "./time.ts";

/**
 * Idempotency for write endpoints.
 *
 * Client sends `Idempotency-Key: <uuid>` per submit attempt (reused on retry).
 * First request claims the key (UNIQUE(route, key)); a duplicate returns the
 * stored response without re-running the handler, so double-tap / network
 * retry cannot insert twice. Without the header the handler runs as before
 * (backward compatible), but the frontend always sends one for POSTs.
 */
export async function idempotent<T>(
  request: Request,
  env: Env,
  route: string,
  handler: () => Promise<T>
): Promise<T> {
  const key = request.headers.get("Idempotency-Key")?.trim();
  if (!key) return handler();
  if (key.length > 128) throw new AppError("Idempotency-Key نامعتبر است", 400, "BAD_IDEMPOTENCY_KEY");

  try {
    await env.DB.prepare(
      "INSERT INTO idempotency_keys (route, idempotency_key, response_json, created_at) VALUES (?, ?, NULL, ?)"
    )
      .bind(route, key, nowIso())
      .run();
  } catch {
    // Key already claimed: return the original response if it finished.
    for (let attempt = 0; attempt < 10; attempt++) {
      const row = await env.DB.prepare(
        "SELECT response_json FROM idempotency_keys WHERE route = ? AND idempotency_key = ?"
      )
        .bind(route, key)
        .first<{ response_json: string | null }>();
      if (row?.response_json) return JSON.parse(row.response_json) as T;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new AppError("درخواست مشابه در حال پردازش است؛ کمی بعد دوباره تلاش کن", 409, "IDEMPOTENCY_IN_PROGRESS");
  }

  let result: T;
  try {
    result = await handler();
  } catch (err) {
    // Handler failed before committing: release the claim so a genuine
    // retry can proceed.
    await env.DB.prepare("DELETE FROM idempotency_keys WHERE route = ? AND idempotency_key = ?")
      .bind(route, key)
      .run()
      .catch(() => undefined);
    throw err;
  }

  // Handler SUCCEEDED and its writes are committed. Persisting the replay
  // response must never release the claim on failure: deleting it would let
  // a retry re-run the handler and insert a duplicate. Retry the UPDATE a
  // few times; if it still fails, keep the (NULL-response) claim — a retry
  // then gets 409 IDEMPOTENCY_IN_PROGRESS instead of duplicating data, and
  // the weekly cleanup eventually drops the stale claim.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await env.DB.prepare(
        "UPDATE idempotency_keys SET response_json = ? WHERE route = ? AND idempotency_key = ?"
      )
        .bind(JSON.stringify(result), route, key)
        .run();
      return result;
    } catch {
      if (attempt < 2) await new Promise((r) => setTimeout(r, 100 * (attempt + 1)));
    }
  }
  logEvent("error", "idempotency_response_persist_failed", { route });
  return result;
}

/**
 * Weekly-cron cleanup (BE-07): drop claims older than `maxAgeDays`.
 * A retry after that window is a new submit by definition.
 */
export async function cleanupIdempotencyKeys(
  env: Env,
  maxAgeDays = 7
): Promise<number> {
  const cutoff = new Date(Date.now() - maxAgeDays * 24 * 60 * 60 * 1000).toISOString();
  const res = await env.DB.prepare("DELETE FROM idempotency_keys WHERE created_at < ?")
    .bind(cutoff)
    .run();
  return res.meta.changes ?? 0;
}
