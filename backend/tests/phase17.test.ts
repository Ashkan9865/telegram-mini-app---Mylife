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
