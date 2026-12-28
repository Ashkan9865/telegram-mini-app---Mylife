import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker from "../src/index.ts";
import { collectDueReminders } from "../src/services/reminders.ts";

/** Phase 16 tests: pill meta regression + check-in reminders. Harness mirrors phase15. */

type Bind = string | number | null;
function normalizeBinds(args: unknown[]): Bind[] {
  return args.map((a) => {
    if (a === undefined || a === null) return null;
    if (typeof a === "boolean") return a ? 1 : 0;
    if (typeof a === "number" || typeof a === "string") return a;
    return String(a);
  });
}
class FakeStatement {
  private db: DatabaseSync;
  private sql: string;
  private binds: Bind[];
  constructor(db: DatabaseSync, sql: string, binds: Bind[] = []) {
    this.db = db;
    this.sql = sql;
    this.binds = binds;
  }
  bind(...args: unknown[]) {
    return new FakeStatement(this.db, this.sql, normalizeBinds(args));
  }
  runSync() {
    const info = this.db.prepare(this.sql).run(...this.binds);
    return {
      success: true,
      meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) },
      results: [],
    };
  }
  async run() {
    return this.runSync();
  }
  async first<T = Record<string, unknown>>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...this.binds) as T) ?? null;
  }
  async all<T = Record<string, unknown>>() {
    return {
      success: true,
      meta: { changes: 0, last_row_id: 0 },
      results: this.db.prepare(this.sql).all(...this.binds) as T[],
    };
  }
}
class FakeD1 {
  readonly sqlite = new DatabaseSync(":memory:");
  prepare(sql: string) {
    return new FakeStatement(this.sqlite, sql);
  }
  async batch(statements: FakeStatement[]) {
    this.sqlite.exec("BEGIN");
    try {
      const results = statements.map((s) => s.runSync());
      this.sqlite.exec("COMMIT");
      return results;
    } catch (err) {
      this.sqlite.exec("ROLLBACK");
      throw err;
    }
  }
}
const SCHEMA = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
function makeEnv() {
  const DB = new FakeD1();
  DB.sqlite.exec(SCHEMA);
  return {
    DB,
    ALLOWED_ORIGIN: "https://example.pages.dev",
    TIMEZONE: "Asia/Tehran",
    BOT_TOKEN: "123456:TEST_BOT_TOKEN",
    ALLOWED_TELEGRAM_USER_ID: "987654321",
    BOT_WEBHOOK_SECRET: "test-secret",
    GDRIVE_WEBHOOK_URL: "",
    GDRIVE_BACKUP_SECRET: "x",
  } as never as { DB: FakeD1 } & Record<string, unknown>;
}
async function signInitData(): Promise<string> {
  const enc = new TextEncoder();
  const params: Record<string, string> = {
    auth_date: String(Math.floor(Date.now() / 1000) - 30),
    user: JSON.stringify({ id: 987654321, first_name: "Ashkan" }),
  };
  const dataCheckString = Object.entries(params)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const key1 = await crypto.subtle.importKey(
    "raw",
    enc.encode("WebAppData"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const secret = await crypto.subtle.sign("HMAC", key1, enc.encode("123456:TEST_BOT_TOKEN"));
  const key2 = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key2, enc.encode(dataCheckString));
  const hash = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const sp = new URLSearchParams(params);
  sp.set("hash", hash);
  return sp.toString();
}
async function api(
  env: ReturnType<typeof makeEnv>,
  method: string,
  path: string,
  body?: unknown
) {
  const req = new Request(`https://api.test${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Telegram-Init-Data": await signInitData(),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await worker.fetch(req, env as never, { waitUntil() {} } as never);
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}


test("pill meta: plan-sheet keys save (regression: strict schema rejected them)", async () => {
  const env = makeEnv();
  const created = await api(env, "POST", "/api/lists", {
    kind: "pill", value: "ویتامین D", label: "ویتامین D",
    meta: { daily_target: 2, dose: 1 },
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const id = created.json.id;

  // Exact legacy payload the phase-13 MedPlanSheet sent (always included
  // schedule_times + reminder): used to 400 on the strict schema.
  const legacy = await api(env, "PATCH", `/api/lists/${id}`, {
    meta: {
      daily_target: 3, dose: 1, schedule_times: ["08:00", "20:00"],
      reminder: true, reminder_minutes_before: 15, inventory: 40, inventory_low: 5,
    },
  });
  assert.equal(legacy.status, 200, JSON.stringify(legacy.json));

  const lists = await api(env, "GET", "/api/lists");
  const pill = lists.json.lists.pill.find((x: any) => x.id === id);
  assert.equal(pill.meta.daily_target, 3);
  assert.equal(pill.meta.dose, 1);
  assert.deepEqual(pill.meta.times, ["08:00", "20:00"]);
  assert.equal(pill.meta.reminder_enabled, true);
  assert.equal(pill.meta.reminder_minutes_before, 15);
  assert.equal(pill.meta.inventory_count, 40);
  assert.equal(pill.meta.low_stock_threshold, 5);
  assert.equal(pill.meta.schedule_times, undefined);

  // Canonical keys (phase 16 frontend) save too.
  const canonical = await api(env, "PATCH", `/api/lists/${id}`, {
    meta: { times: ["09:00"], reminder_enabled: false, inventory_count: 39 },
  });
  assert.equal(canonical.status, 200, JSON.stringify(canonical.json));
  const after = await api(env, "GET", "/api/lists");
  const pill2 = after.json.lists.pill.find((x: any) => x.id === id);
  assert.deepEqual(pill2.meta.times, ["09:00"]);
  assert.equal(pill2.meta.reminder_enabled, false);
  assert.equal(pill2.meta.daily_target, 3); // merge keeps untouched keys
});

test("check-in reminders: per-slot time/on-off, skipped when already logged", async () => {
  const env = makeEnv();
  // Only pre_lunch on, at 12:30 Tehran; everything else off.
  const off = { enabled: false, time: "07:30" };
  const put = await api(env, "PUT", "/api/settings/phase13", {
    reminders: {
      checkins: {
        post_sleep: off, pre_breakfast: off, post_breakfast: off,
        pre_lunch: { enabled: true, time: "12:30" },
        post_lunch: off, pre_dinner: off, post_dinner: off, pre_sleep: off,
      },
    },
  });
  assert.equal(put.status, 200, JSON.stringify(put.json));
  assert.equal(put.json.settings.reminders.checkins.pre_lunch.time, "12:30");

  // 2026-12-28 12:35 Asia/Tehran = 09:05 UTC.
  const now = new Date("2026-12-28T09:05:00.000Z");
  const due = await collectDueReminders(env as never, "Asia/Tehran", now);
  assert.ok(due.some((r) => r.key === "checkin:pre_lunch:2026-12-28"), JSON.stringify(due));

  // Logged pre-lunch check-in today -> reminder skipped (no spam).
  env.DB.sqlite.exec(
    `INSERT INTO meal_logs (pair_id, type, timestamp, local_date, meal_slot, created_at, updated_at)
     VALUES ('p1', 'pre_meal', '2026-12-28T08:55:00.000Z', '2026-12-28', 'lunch', '2026-12-28T08:55:00.000Z', '2026-12-28T08:55:00.000Z')`
  );
  const after = await collectDueReminders(env as never, "Asia/Tehran", now);
  assert.ok(!after.some((r) => r.key.startsWith("checkin:")), JSON.stringify(after));
});
