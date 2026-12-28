import assert from "node:assert/strict";
import test from "node:test";
import { isQueueableWrite, timeoutForPath, withClientTimestamp } from "../src/lib/queuePolicy.ts";

test("C2: only journaling POSTs are queueable", () => {
  assert.equal(isQueueableWrite("POST", "/api/sleep"), true);
  assert.equal(isQueueableWrite("POST", "/api/wellness"), true);
  assert.equal(isQueueableWrite("POST", "/api/trading/trades/3/exits"), true);
  assert.equal(isQueueableWrite("POST", "/api/ai/analyze"), false);
  assert.equal(isQueueableWrite("POST", "/api/backups/run"), false);
  assert.equal(isQueueableWrite("POST", "/api/lists"), false);
  assert.equal(isQueueableWrite("PATCH", "/api/sleep/1"), false);
  assert.equal(isQueueableWrite("DELETE", "/api/sleep/1"), false);
  assert.equal(isQueueableWrite("PUT", "/api/settings/defaults"), false);
});

test("C2: AI and backup get 60s timeout, others 8s", () => {
  assert.equal(timeoutForPath("/api/ai/analyze"), 60_000);
  assert.equal(timeoutForPath("/api/backups/run"), 60_000);
  assert.equal(timeoutForPath("/api/sleep"), 8_000);
});

test("C1: client tap timestamp stamped, explicit time wins", () => {
  const now = "2026-12-26T22:00:00.000Z";
  assert.deepEqual(withClientTimestamp("/api/sleep", { type: "pre_sleep" }, now),
    { type: "pre_sleep", timestamp: now });
  assert.deepEqual(withClientTimestamp("/api/sleep", { timestamp: "2026-12-25T00:00:00.000Z" }, now),
    { timestamp: "2026-12-25T00:00:00.000Z" });
  assert.deepEqual(withClientTimestamp("/api/trading/trades", { symbol: "BTCUSDT" }, now),
    { symbol: "BTCUSDT", entry_at: now });
  assert.deepEqual(withClientTimestamp("/api/trading/trades/3/exits", { exit_price: 1 }, now),
    { exit_price: 1, exit_at: now });
  // No timestamp field in these schemas: body untouched (strict zod).
  assert.deepEqual(withClientTimestamp("/api/tasks", { title: "x" }, now), { title: "x" });
  assert.deepEqual(withClientTimestamp("/api/workout/exercise", { name: "x" }, now), { name: "x" });
});

test("phase15: emotion journal and nap are queueable journaling POSTs", () => {
  assert.equal(isQueueableWrite("POST", "/api/emotion-journal"), true);
  assert.equal(isQueueableWrite("POST", "/api/sleep/nap"), true);
  assert.equal(isQueueableWrite("PATCH", "/api/emotion-journal/1"), false);
  const now = "2026-12-27T10:00:00.000Z";
  assert.deepEqual(withClientTimestamp("/api/emotion-journal", { mood_score: 3 }, now),
    { mood_score: 3, timestamp: now });
});
