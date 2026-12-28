// Offline-queue policy (Phase 12, Claude review C1/C2).
//
// ONLY journaling POSTs may enter the offline queue: records the user
// created at a moment in time (sleep, meal, pill, trade, ...). Everything
// else — AI analysis, backup runs, settings, list edits, PATCH/DELETE —
// must fail visibly instead of being replayed later out of context.
// A queued AI/backup POST used to re-run minutes later and the UI waited
// on a response shape that never existed (C2).

const JOURNALING_POST_PATHS = new Set([
  "/api/sleep",
  "/api/meals",
  "/api/finance",
  "/api/activity",
  "/api/wellness",
  "/api/tasks",
  "/api/workout/start",
  "/api/workout/exercise",
  "/api/workout/end",
  "/api/trading/trades",
  "/api/trading/transfers",
  "/api/trading/journal",
  "/api/emotion-journal",
  "/api/sleep/nap",
]);

const JOURNALING_POST_PATTERNS = [
  /^\/api\/trading\/trades\/\d+\/exits$/,
  /^\/api\/trading\/trades\/\d+\/checkins$/,
];

export function isQueueableWrite(method: string, path: string): boolean {
  if (method.toUpperCase() !== "POST") return false;
  const clean = path.split("?")[0]!;
  return JOURNALING_POST_PATHS.has(clean) || JOURNALING_POST_PATTERNS.some((re) => re.test(clean));
}

/** Long-running endpoints get their own timeout and are never queued. */
export function timeoutForPath(path: string): number {
  const clean = path.split("?")[0]!;
  if (clean === "/api/ai/analyze" || clean === "/api/backups/run") return 60_000;
  return 8_000;
}

/**
 * Stamp the client-side moment of the tap into the body (C1): an offline
 * pre-sleep check-in flushed in the morning must keep its night timestamp,
 * not the server's flush time. Only fields the backend schema accepts are
 * added, and an explicit user-chosen time always wins.
 */
export function withClientTimestamp(path: string, body: unknown, nowIso: string): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const clean = path.split("?")[0]!;
  const rec = body as Record<string, unknown>;
  if (clean === "/api/trading/trades") {
    return rec.entry_at ? body : { ...rec, entry_at: nowIso };
  }
  if (/^\/api\/trading\/trades\/\d+\/exits$/.test(clean)) {
    return rec.exit_at ? body : { ...rec, exit_at: nowIso };
  }
  const timestampPaths = new Set([
    "/api/sleep",
    "/api/meals",
    "/api/finance",
    "/api/activity",
    "/api/wellness",
    "/api/workout/start",
    "/api/workout/end",
    "/api/trading/transfers",
    "/api/trading/journal",
    "/api/emotion-journal",
  ]);
  if (timestampPaths.has(clean) || /^\/api\/trading\/trades\/\d+\/checkins$/.test(clean)) {
    return rec.timestamp ? body : { ...rec, timestamp: nowIso };
  }
  return body;
}
