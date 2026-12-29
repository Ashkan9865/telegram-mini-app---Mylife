import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker from "../src/index.ts";

/** Phase 17 tests: food journal separation, partial records, insights. */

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



test("food: pre/post separation, symptoms never on pre, partial allowed", async () => {
  const env = makeEnv();
  const pre = await api(env, "POST", "/api/meals", {
    type: "pre_meal", meal_slot: "lunch", hunger_score: 8,
    pre_emotions: ["استرس"], eating_reason: "stress_emotion",
    foods: ["برنج"], portion_size: "متوسط", symptoms: ["نفخ"],
    mindfulness_score: 9,
  });
  assert.equal(pre.status, 201, JSON.stringify(pre.json));

  const post = await api(env, "POST", "/api/meals", {
    type: "post_meal", meal_slot: "lunch", mindfulness_score: 6,
    eating_pace: "slow", distraction_score: 3, distraction_sources: ["phone"],
    body_awareness_score: 7, satiety_state: "enough", enjoyment_score: 8,
    post_mood: "satisfied_calm", noticed_satiety: "yes", symptoms: ["نفخ"],
    hunger_score: 2,
  });
  assert.equal(post.status, 201, JSON.stringify(post.json));
  const list = await api(env, "GET", "/api/meals?limit=10");
  const preRow = list.json.items.find((x: any) => x.id === pre.json.id);
  const postRow = list.json.items.find((x: any) => x.id === post.json.id);
  assert.deepEqual(preRow.symptoms, []);
  assert.equal(preRow.mindfulness_score, null);
  assert.equal(preRow.hunger_score, 8);
  assert.deepEqual(preRow.pre_emotions, ["استرس"]);
  assert.equal(postRow.hunger_score, null);
  assert.deepEqual(postRow.symptoms, ["نفخ"]);
  assert.equal(postRow.pair_id, preRow.pair_id);

  const partial = await api(env, "POST", "/api/meals", { type: "post_meal", meal_slot: "snack" });
  assert.equal(partial.status, 201, JSON.stringify(partial.json));

  const edited = await api(env, "PATCH", `/api/meals/${post.json.id}`, { enjoyment_score: 9 });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  const list2 = await api(env, "GET", "/api/meals?limit=10");
  const editedRow = list2.json.items.find((x: any) => x.id === post.json.id);
  assert.equal(editedRow.enjoyment_score, 9);
  assert.equal(editedRow.mindfulness_score, 6);
});

test("food insights: four indices, missing not zero, insufficient data honest", async () => {
  const env = makeEnv();
  const empty = await api(env, "GET", "/api/meals/insights?days=30");
  assert.equal(empty.status, 200, JSON.stringify(empty.json));
  assert.equal(empty.json.enough_data, false);
  assert.equal(empty.json.indices.mindfulness, null);
  for (let i = 0; i < 6; i++) {
    const r = await api(env, "POST", "/api/meals", {
      type: "post_meal", meal_slot: "dinner", mindfulness_score: 8,
      eating_pace: "slow", body_awareness_score: 6, enjoyment_score: 10,
    });
    assert.equal(r.status, 201, JSON.stringify(r.json));
  }
  const ins = await api(env, "GET", "/api/meals/insights?days=30");
  assert.equal(ins.json.enough_data, true);
  assert.equal(ins.json.indices.mindfulness, 8);
  assert.equal(ins.json.indices.pace, 9);
  assert.equal(ins.json.indices.body_awareness, 6);
  assert.equal(ins.json.indices.enjoyment, 10);
  assert.equal(ins.json.overall, 8.3);
  assert.ok(ins.json.overall_formula.includes("میانگین"));
  assert.equal(ins.json.correlations.sleep_duration_hunger.enough, false);
});

test("finance monthly report window: from/to returns only that local-date range", async () => {
  const env = makeEnv();
  const ins = env.DB.sqlite.prepare(
    "INSERT INTO finance_logs (timestamp,local_date,kind,currency,category,amount_minor,note,created_at,updated_at) VALUES (?,?, 'expense','IRT',?,?, '',?,?)"
  );
  ins.run("2026-12-21T10:00:00.000Z", "2026-12-21", "کافه", 1000, "2026-12-21", "2026-12-21");
  ins.run("2026-12-28T10:00:00.000Z", "2026-12-28", "کافه", 2000, "2026-12-28", "2026-12-28");
  ins.run("2027-01-25T10:00:00.000Z", "2027-01-25", "کافه", 4000, "2027-01-25", "2027-01-25");
  // Dey 1405 = 2026-12-22 .. 2027-01-20 (frontend converts; backend window is Gregorian local_date)
  const res = await api(env, "GET", "/api/finance?range=all&currency=IRT&from=2026-12-22&to=2027-01-20");
  assert.equal(res.status, 200);
  assert.equal(res.json.from_date, "2026-12-22");
  assert.equal(res.json.to_date, "2027-01-20");
  assert.equal(res.json.items.length, 1);
  assert.equal(res.json.items[0].amount, 2000);
  const bad = await api(env, "GET", "/api/finance?range=all&from=2027-01-20&to=2026-12-22");
  assert.equal(bad.status, 400);
});

test("V1.2.1 eating reasons: multi-value, custom, legacy read, no mixed", async () => {
  const env = makeEnv();
  const multi = await api(env, "POST", "/api/meals", {
    type: "pre_meal", meal_slot: "lunch",
    eating_reasons: ["گرسنگی جسمی", "استرس یا احساسات", "دلیل شخصی من"],
  });
  assert.equal(multi.status, 201, JSON.stringify(multi.json));
  const legacy = await api(env, "POST", "/api/meals", {
    type: "pre_meal", meal_slot: "dinner", eating_reason: "habit",
  });
  assert.equal(legacy.status, 201, JSON.stringify(legacy.json));
  const mixed = await api(env, "POST", "/api/meals", {
    type: "pre_meal", meal_slot: "snack", eating_reason: "mixed",
  });
  assert.equal(mixed.status, 201, JSON.stringify(mixed.json));
  const list = await api(env, "GET", "/api/meals?limit=10");
  const byId = (id: number) => list.json.items.find((x: any) => x.id === id);
  assert.deepEqual(byId(multi.json.id).eating_reasons, ["گرسنگی جسمی", "استرس یا احساسات", "دلیل شخصی من"]);
  assert.deepEqual(byId(legacy.json.id).eating_reasons, ["عادت و زمان غذا"]);
  assert.deepEqual(byId(mixed.json.id).eating_reasons, []);
  const edited = await api(env, "PATCH", `/api/meals/${multi.json.id}`, {
    eating_reasons: ["میل به طعم خاص", "گرسنگی جسمی"],
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  const ins = await api(env, "GET", "/api/meals/insights?days=30");
  const counts = Object.fromEntries(ins.json.eating_reasons.map((x: any) => [x.reason, x.count]));
  assert.equal(counts["گرسنگی جسمی"], 1);
  assert.equal(counts["میل به طعم خاص"], 1);
  assert.equal(counts["عادت و زمان غذا"], 1);
});

test("V1.2.1 nap edit: start/end/duration stay in sync", async () => {
  const env = makeEnv();
  const nap = await api(env, "POST", "/api/sleep/nap", {
    started_at: "2026-12-29T04:00:00.000Z", ended_at: "2026-12-29T04:30:00.000Z",
  });
  assert.equal(nap.status, 201, JSON.stringify(nap.json));
  const edited = await api(env, "PATCH", `/api/sleep/${nap.json.id}`, {
    started_at: "2026-12-29T05:00:00.000Z", ended_at: "2026-12-29T05:45:00.000Z", duration_minutes: 45,
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  assert.equal(edited.json.duration_minutes, 45);
  assert.equal(edited.json.started_at, "2026-12-29T05:00:00.000Z");
  const byDuration = await api(env, "PATCH", `/api/sleep/${nap.json.id}`, { duration_minutes: 20 });
  assert.equal(byDuration.status, 200, JSON.stringify(byDuration.json));
  assert.equal(byDuration.json.duration_minutes, 20);
  assert.equal(byDuration.json.started_at, "2026-12-29T05:25:00.000Z");
  const mismatch = await api(env, "PATCH", `/api/sleep/${nap.json.id}`, {
    started_at: "2026-12-29T06:00:00.000Z", ended_at: "2026-12-29T06:30:00.000Z", duration_minutes: 45,
  });
  assert.equal(mismatch.status, 400);
});
