import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker from "../src/index.ts";

/** V1.2.2 tests: weekly gym plan generation, optional-leg rule, done->log. */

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


import { generateWeekPlan, weekStartOf } from "../src/lib/gymProgram.ts";

test("gym program: pool rules — one leg main, optional inner/outer off, no banned lifts", () => {
  for (const start of ["2026-12-26", "2027-01-02", "2027-01-09", "2027-01-16"]) {
    const items = generateWeekPlan(start);
    const legs = items.filter((i) => i.day_key === "legs" && i.included);
    assert.equal(legs.length, 4, start);
    assert.equal(items.filter((i) => i.slot_key === "legs_main").length, 1);
    const opt = items.filter((i) => i.optional);
    assert.deepEqual(opt.map((i) => i.slot_key), ["legs_inner", "legs_outer"]);
    assert.ok(opt.every((i) => !i.included));
    const names = items.map((i) => i.exercise_name).join(" ");
    assert.ok(!/هالتر خوابیده|اسکات هالتر|اسکات اسمیت/.test(names), names);
    assert.equal(items.filter((i) => i.day_key === "push").length, 5);
    assert.equal(items.filter((i) => i.day_key === "pull").length, 5);
  }
  // Variants rotate across weeks (lat / triceps / leg main change).
  const a = generateWeekPlan("2026-12-26").map((i) => i.exercise_name).join("|");
  const b = generateWeekPlan("2027-01-02").map((i) => i.exercise_name).join("|");
  assert.notEqual(a, b);
});

test("gym program: Jalali week starts Saturday", () => {
  assert.equal(weekStartOf("2026-12-29"), "2026-12-26"); // Tue -> Sat
  assert.equal(weekStartOf("2026-12-26"), "2026-12-26"); // Sat itself
  assert.equal(weekStartOf("2027-01-01"), "2026-12-26"); // Fri same week
  assert.equal(weekStartOf("2027-01-02"), "2027-01-02"); // next Sat resets
});

test("gym plan api: generate, edit, optional rule, done links workout log, reset keeps history", async () => {
  const env = makeEnv();
  const got = await api(env, "GET", "/api/gym/plan");
  assert.equal(got.status, 200);
  const plan = got.json.plan;
  assert.ok(plan.items.length >= 15);
  const inner = plan.items.find((i: any) => i.slot_key === "legs_inner");
  assert.equal(inner.included, false);

  // Including optional without adjustment is rejected.
  const bad = await api(env, "PATCH", `/api/gym/plan/item/${inner.id}`, { included: true });
  assert.equal(bad.status, 400);
  // With lighten: extension loses a set.
  const extBefore = plan.items.find((i: any) => i.slot_key === "legs_ext");
  const ok = await api(env, "PATCH", `/api/gym/plan/item/${inner.id}`,
    { included: true, adjust_mode: "lighten", adjust_slot: "legs_ext" });
  assert.equal(ok.status, 200);
  const extAfter = ok.json.plan.items.find((i: any) => i.slot_key === "legs_ext");
  assert.equal(extAfter.sets, extBefore.sets - 1);
  assert.ok(ok.json.adjustment_note.includes("سبک‌تر"));

  // Edit sets/reps/name.
  const chest = plan.items.find((i: any) => i.slot_key === "chest_1");
  const edited = await api(env, "PATCH", `/api/gym/plan/item/${chest.id}`,
    { exercise_name: "پرس بالاسینه دمبل", sets: 4, reps_min: 6, reps_max: 10 });
  assert.equal(edited.status, 200);

  // Done creates workout session + exercise log entry; second done is idempotent.
  const done = await api(env, "POST", `/api/gym/plan/item/${chest.id}/done`, { weight: 30 });
  assert.equal(done.status, 200);
  assert.ok(done.json.workout_session_id && done.json.workout_exercise_id);
  const done2 = await api(env, "POST", `/api/gym/plan/item/${chest.id}/done`, { weight: 99 });
  assert.equal(done2.json.already_done, true);
  const active = await api(env, "GET", "/api/workout/active");
  assert.equal(active.json.exercises.length, 1);
  assert.equal(active.json.exercises[0].exercise_name, "پرس بالاسینه دمبل");
  assert.equal(active.json.exercises[0].weight, 30);

  // Regenerate this week: done item preserved, others fresh.
  const regen = await api(env, "POST", "/api/gym/plan/generate", { regenerate: true });
  assert.equal(regen.status, 200);
  const chestAfter = regen.json.plan.items.find((i: any) => i.slot_key === "chest_1");
  assert.equal(chestAfter.status, "done");
  const innerAfter = regen.json.plan.items.find((i: any) => i.slot_key === "legs_inner");
  assert.equal(innerAfter.included, false);

  // Next week is a fresh plan; this week remains in history.
  const nextStart = new Date(Date.parse(plan.week_start + "T12:00:00Z") + 7 * 864e5)
    .toISOString().slice(0, 10);
  const next = await api(env, "POST", "/api/gym/plan/generate", { week_start: nextStart });
  assert.equal(next.status, 200);
  assert.equal(next.json.plan.week_start, nextStart);
  assert.ok(next.json.plan.items.every((i: any) => i.status === "planned"));
  const old = await api(env, "GET", `/api/gym/plan?week_start=${plan.week_start}`);
  assert.equal(old.json.plan.items.find((i: any) => i.slot_key === "chest_1").status, "done");
});
