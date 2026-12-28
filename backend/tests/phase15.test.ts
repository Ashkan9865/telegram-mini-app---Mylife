import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker from "../src/index.ts";

/** Phase 15 tests: emotion journal + nap start/end. Harness mirrors phase13. */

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

test("emotion journal: create/list/edit/delete/restore, separate from trading", async () => {
  const env = makeEnv();
  const empty = await api(env, "POST", "/api/emotion-journal", {});
  assert.equal(empty.status, 400, JSON.stringify(empty.json));

  const created = await api(env, "POST", "/api/emotion-journal", {
    mood_score: 2, emotion_tags: ["خسته", "کلافه"], body: "روز سنگینی بود",
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const id = created.json.id;

  const list = await api(env, "GET", "/api/emotion-journal");
  assert.equal(list.json.items.length, 1);
  assert.deepEqual(list.json.items[0].emotion_tags, ["خسته", "کلافه"]);
  assert.equal(list.json.items[0].mood_score, 2);

  // Trading journal stays empty: the two journals never mix.
  const trading = await api(env, "GET", "/api/trading/journal");
  assert.equal(trading.json.items.length, 0);

  const edited = await api(env, "PATCH", `/api/emotion-journal/${id}`, { mood_score: 4 });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));

  const del = await api(env, "DELETE", `/api/emotion-journal/${id}`);
  assert.equal(del.status, 200);
  assert.equal((await api(env, "GET", "/api/emotion-journal")).json.items.length, 0);

  const restored = await api(env, "POST", `/api/restore/emotion/${id}`);
  assert.equal(restored.status, 200, JSON.stringify(restored.json));
  const after = await api(env, "GET", "/api/emotion-journal");
  assert.equal(after.json.items.length, 1);
  assert.equal(after.json.items[0].mood_score, 4);
});

test("nap: start/end times stored, duration derived; legacy duration still works", async () => {
  const env = makeEnv();
  const end = new Date(Date.now() - 60 * 60_000);
  const start = new Date(end.getTime() - 35 * 60_000);
  const nap = await api(env, "POST", "/api/sleep/nap", {
    started_at: start.toISOString(),
    ended_at: end.toISOString(),
  });
  assert.equal(nap.status, 201, JSON.stringify(nap.json));
  assert.equal(nap.json.duration_minutes, 35);
  assert.equal(nap.json.started_at, start.toISOString());
  assert.equal(nap.json.ended_at, end.toISOString());

  const backwards = await api(env, "POST", "/api/sleep/nap", {
    started_at: end.toISOString(),
    ended_at: start.toISOString(),
  });
  assert.equal(backwards.status, 400);

  const mismatch = await api(env, "POST", "/api/sleep/nap", {
    started_at: start.toISOString(),
    ended_at: end.toISOString(),
    duration_minutes: 90,
  });
  assert.equal(mismatch.status, 400);

  const legacyEnd = new Date(Date.now() - 10 * 60_000);
  const legacy = await api(env, "POST", "/api/sleep/nap", {
    duration_minutes: 20, timestamp: legacyEnd.toISOString(),
  });
  assert.equal(legacy.status, 201, JSON.stringify(legacy.json));
  assert.equal(legacy.json.started_at, new Date(legacyEnd.getTime() - 20 * 60_000).toISOString());
  assert.equal(legacy.json.ended_at, legacyEnd.toISOString());

  const sleeps = await api(env, "GET", "/api/sleep?limit=10");
  const naps = sleeps.json.items.filter((s: any) => s.sleep_kind === "nap");
  assert.equal(naps.length, 2);
  assert.ok(naps.every((s: any) => s.started_at && s.ended_at));
});
