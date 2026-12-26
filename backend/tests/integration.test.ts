import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker from "../src/index.ts";
import { cleanupIdempotencyKeys } from "../src/lib/idempotency.ts";
import { createFinance, listFinance, updateFinance } from "../src/routes/finance.ts";
import { createMeal, listMeals } from "../src/routes/meals.ts";
import { createSleep, listSleep, updateSleep } from "../src/routes/sleep.ts";
import { addTradeExit, createTrade, listTrades, updateTrade } from "../src/routes/trading.ts";
import { startWorkout, updateWorkout } from "../src/routes/workout.ts";
import {
  buildFullBackupDump,
  getBackupStatus,
  isBackupTable,
  listBackupTables,
  restoreFromBackupDump,
} from "../src/services/backup.ts";

/**
 * Integration tests over a fake D1 backed by node:sqlite (in-memory).
 * Schema comes from the real schema.sql; migration 0005 is exercised
 * separately against a legacy-shaped database. Never touches prod.
 */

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
    const row = this.db.prepare(this.sql).get(...this.binds);
    return (row as T) ?? null;
  }
  async all<T = Record<string, unknown>>() {
    const results = this.db.prepare(this.sql).all(...this.binds) as T[];
    return { success: true, meta: { changes: 0, last_row_id: 0 }, results };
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
const MIGRATION_0005 = readFileSync(
  new URL("../migrations/0005_dreams_awakenings_pagination.sql", import.meta.url),
  "utf8"
);

function makeEnv() {
  const DB = new FakeD1();
  DB.sqlite.exec(SCHEMA);
  const env = {
    DB,
    ALLOWED_ORIGIN: "https://example.pages.dev",
    TIMEZONE: "Asia/Tehran",
    BOT_TOKEN: "123456:TEST_BOT_TOKEN",
    ALLOWED_TELEGRAM_USER_ID: "987654321",
    BOT_WEBHOOK_SECRET: "test-secret",
    GDRIVE_WEBHOOK_URL: "",
    GDRIVE_BACKUP_SECRET: "",
  };
  return env as never as Parameters<typeof createSleep>[1] & { DB: FakeD1 };
}

function jsonReq(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(`https://api.test${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function patchReq(path: string, body: unknown) {
  return new Request(`https://api.test${path}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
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
  body?: unknown,
  headers: Record<string, string> = {}
) {
  const initData = await signInitData();
  const req = new Request(`https://api.test${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Telegram-Init-Data": initData,
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await worker.fetch(req, env as never, { waitUntil() {} } as never);
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const TEHRAN = "Asia/Tehran";

// 2026-12-20T20:15Z = 23:45 Tehran (Dec 20) but 00:15 Dubai (Dec 21).
const TZ_EDGE_TS = "2026-12-20T20:15:00.000Z";

test("defaults: timezone defaults to Asia/Tehran, merge-update, IANA validated", async () => {
  const env = makeEnv();
  const got = await api(env, "GET", "/api/settings/defaults");
  assert.equal(got.json.defaults.timezone, "Asia/Tehran");
  assert.equal(got.json.defaults.default_leverage, 10);

  const put = await api(env, "PUT", "/api/settings/defaults", { timezone: "Asia/Dubai" });
  assert.equal(put.status, 200);
  assert.equal(put.json.defaults.timezone, "Asia/Dubai");
  assert.equal(put.json.defaults.default_leverage, 10); // merged, not reset

  // Older frontend shape (no timezone) must not reset the stored timezone.
  const put2 = await api(env, "PUT", "/api/settings/defaults", { water_goal: 9 });
  assert.equal(put2.json.defaults.timezone, "Asia/Dubai");
  assert.equal(put2.json.defaults.water_goal, 9);

  const bad = await api(env, "PUT", "/api/settings/defaults", { timezone: "Mars/Olympus" });
  assert.equal(bad.status, 400);
});

test("timezone: local_date follows ui_defaults.timezone per request", async () => {
  const env = makeEnv();
  const sleep = await api(env, "POST", "/api/sleep", {
    type: "pre_sleep",
    timestamp: TZ_EDGE_TS,
    energy_level: 3,
  });
  assert.equal(sleep.status, 201);
  assert.equal(sleep.json.local_date, "2026-12-20"); // Tehran default

  await api(env, "PUT", "/api/settings/defaults", { timezone: "Asia/Dubai" });
  const meal = await api(env, "POST", "/api/meals", {
    type: "pre_meal",
    timestamp: TZ_EDGE_TS,
    meal_slot: "dinner",
    hunger_level: 4,
  });
  assert.equal(meal.json.local_date, "2026-12-21"); // Dubai after setting
});

test("sleep: pre/post separation, dreams/awakenings only post, legacy compat", async () => {
  const env = makeEnv();

  const pre = await createSleep(
    jsonReq("/api/sleep", {
      type: "pre_sleep",
      timestamp: hoursAgo(9),
      energy_level: 2,
      caffeine_before: true,
      quality_score: 5, // irrelevant -> forced null
      dream_text: "نباید ذخیره شود",
      awakenings_note: "نباید ذخیره شود",
    }),
    env,
    TEHRAN
  );
  const preRow = env.DB.sqlite
    .prepare("SELECT * FROM sleep_logs WHERE id = ?")
    .get(pre.id) as Record<string, unknown>;
  assert.equal(preRow.quality_score, null);
  assert.equal(preRow.dream_text, "");
  assert.equal(preRow.awakenings_note, "");
  assert.equal(preRow.caffeine_before, 1);

  // Non-empty dreams array on pre_sleep is rejected.
  await assert.rejects(
    createSleep(
      jsonReq("/api/sleep", { type: "pre_sleep", dreams: [{ text: "رویا" }] }),
      env,
      TEHRAN
    ),
    (err: any) => err.status === 400
  );

  const post = await createSleep(
    jsonReq("/api/sleep", {
      type: "post_sleep",
      timestamp: hoursAgo(1),
      quality_score: 4,
      caffeine_before: true, // irrelevant post -> forced false
      dreams: [
        { text: "پرواز", mood: "خوب" },
        { text: "دریا", mood: "" },
      ],
      awakenings: [{ time: "03:20", duration_minutes: 15, note: "تشنه" }],
    }),
    env,
    TEHRAN
  );
  assert.equal(post.pair_id, pre.pair_id); // auto-paired
  const postRow = env.DB.sqlite
    .prepare("SELECT * FROM sleep_logs WHERE id = ?")
    .get(post.id) as Record<string, unknown>;
  assert.equal(postRow.caffeine_before, 0);
  assert.equal(postRow.dream_text, "پرواز"); // legacy mirror
  assert.ok(Number(postRow.duration_minutes) > 400);

  const listed = await listSleep(new Request("https://api.test/api/sleep?limit=10"), env);
  const postItem = listed.items.find((i) => Number(i.id) === Number(post.id))!;
  assert.equal(postItem.dreams.length, 2);
  assert.equal(postItem.awakenings.length, 1);
  assert.equal(postItem.awakenings[0]!.duration_minutes, 15);
  const preItem = listed.items.find((i) => Number(i.id) === Number(pre.id))!;
  assert.deepEqual(preItem.dreams, []);
  assert.deepEqual(preItem.awakenings, []);

  // Absence of dreams/awakenings = no child rows; legacy fields still work.
  const legacy = await createSleep(
    jsonReq("/api/sleep", {
      type: "post_sleep",
      timestamp: hoursAgo(30),
      pair_id: "legacy-pair",
      dream_text: "رویای قدیمی",
      dream_mood: "آرام",
      awakenings_note: "یک بار بیدار شدم",
    }),
    env,
    TEHRAN
  );
  const dreamCount = env.DB.sqlite
    .prepare("SELECT COUNT(*) AS c FROM sleep_dreams WHERE sleep_log_id = ?")
    .get(legacy.id) as { c: number };
  assert.equal(dreamCount.c, 1);

  const bare = await createSleep(
    jsonReq("/api/sleep", { type: "post_sleep", timestamp: hoursAgo(50), pair_id: "bare" }),
    env,
    TEHRAN
  );
  const bareCount = env.DB.sqlite
    .prepare(
      "SELECT (SELECT COUNT(*) FROM sleep_dreams WHERE sleep_log_id = ?) + (SELECT COUNT(*) FROM sleep_awakenings WHERE sleep_log_id = ?) AS c"
    )
    .get(bare.id, bare.id) as { c: number };
  assert.equal(bareCount.c, 0);
});

test("meals: pre/post fields forced null on the other questionnaire", async () => {
  const env = makeEnv();
  const pre = await createMeal(
    jsonReq("/api/meals", {
      type: "pre_meal",
      timestamp: hoursAgo(3),
      meal_slot: "lunch",
      hunger_level: 5,
      intention: "آهسته بخورم",
      fullness_level: 5,
      attention_level: 5,
      satisfaction_level: 5,
    }),
    env,
    TEHRAN
  );
  const post = await createMeal(
    jsonReq("/api/meals", {
      type: "post_meal",
      timestamp: hoursAgo(2),
      meal_slot: "lunch",
      fullness_level: 4,
      attention_level: 3,
      hunger_level: 1,
      intention: "نباید بماند",
    }),
    env,
    TEHRAN
  );
  assert.equal(post.pair_id, pre.pair_id);
  const rows = env.DB.sqlite
    .prepare("SELECT * FROM meal_logs ORDER BY id")
    .all() as Record<string, unknown>[];
  assert.equal(rows[0]!.fullness_level, null);
  assert.equal(rows[0]!.attention_level, null);
  assert.equal(rows[0]!.intention, "آهسته بخورم");
  assert.equal(rows[1]!.hunger_level, null);
  assert.equal(rows[1]!.intention, "");
  assert.equal(rows[1]!.fullness_level, 4);

  const listed = await listMeals(new Request("https://api.test/api/meals?limit=1"), env);
  assert.equal(listed.items.length, 1);
  assert.equal(listed.has_more, true);
  assert.equal(listed.next_before_id, Number(post.id));
});

test("timestamp validation: invalid, naive, future, absurd past rejected; offset normalized", async () => {
  const env = makeEnv();
  const bad = [
    "hello",
    "2026-12-20T10:00:00", // naive, no offset
    new Date(Date.now() + 3600_000).toISOString(), // future > 10min
    "1990-01-01T00:00:00.000Z", // absurd past
    "2026-02-30T10:00:00.000Z", // invalid calendar day
  ];
  for (const timestamp of bad) {
    await assert.rejects(
      createSleep(jsonReq("/api/sleep", { type: "pre_sleep", timestamp }), env, TEHRAN),
      (err: any) => err.status === 400,
      timestamp
    );
  }
  const ok = await createSleep(
    jsonReq("/api/sleep", { type: "pre_sleep", timestamp: "2026-12-20T23:45:00+03:30" }),
    env,
    TEHRAN
  );
  const row = env.DB.sqlite
    .prepare("SELECT timestamp, local_date FROM sleep_logs WHERE id = ?")
    .get(ok.id) as Record<string, unknown>;
  assert.equal(row.timestamp, "2026-12-20T20:15:00.000Z"); // normalized to UTC
  assert.equal(row.local_date, "2026-12-20");
});

test("strict schemas reject unknown write fields", async () => {
  const env = makeEnv();
  await assert.rejects(
    createSleep(jsonReq("/api/sleep", { type: "pre_sleep", bogus_field: 1 }), env, TEHRAN),
    (err: any) => err.status === 400
  );
  await assert.rejects(
    createFinance(
      jsonReq("/api/finance", { kind: "expense", category: "غذا", amount: 100, hacker: true }),
      env,
      TEHRAN
    ),
    (err: any) => err.status === 400
  );
});

test("trade: entry_at timestamp, pre-checkin batch, exit+post-checkin aggregates", async () => {
  const env = makeEnv();
  const trade = await createTrade(
    jsonReq("/api/trading/trades", {
      symbol: "BTCUSDT",
      side: "LONG",
      entry_at: TZ_EDGE_TS,
      entry_price: 100,
      margin_usdt: 100,
      leverage: 10,
      pre_checkin: { primary_emotion: "calm", energy_level: 4 },
    }),
    env,
    TEHRAN
  );
  assert.equal(trade.trade_number, 1);
  assert.equal(trade.entry_local_date, "2026-12-20");
  const checkins = env.DB.sqlite
    .prepare("SELECT * FROM trade_checkins WHERE trade_id = ?")
    .all(trade.id) as Record<string, unknown>[];
  assert.equal(checkins.length, 1);
  assert.equal(checkins[0]!.phase, "pre_trade");

  const trade2 = await createTrade(
    jsonReq("/api/trading/trades", {
      symbol: "ETHUSDT",
      side: "SHORT",
      entry_price: 50,
      margin_usdt: 50,
    }),
    env,
    TEHRAN
  );
  assert.equal(trade2.trade_number, 2);

  const exit = await addTradeExit(
    jsonReq(`/api/trading/trades/${trade.id}/exits`, {
      exit_at: hoursAgo(1),
      exit_price: 110,
      pct_of_margin_closed: 100,
      post_checkin: { mistake_tags: ["closed_early"], lesson_learned: "صبر" },
    }),
    env,
    String(trade.id),
    TEHRAN
  );
  assert.ok(exit.id);
  const row = env.DB.sqlite
    .prepare("SELECT * FROM trades WHERE id = ?")
    .get(trade.id) as Record<string, unknown>;
  assert.equal(row.status, "closed");
  assert.equal(row.lesson, "صبر"); // mirrored in same batch
  assert.ok(String(row.mistake_tags_json).includes("closed_early"));
  assert.ok(Number(row.total_net_pnl_usdt) > 0);

  const listed = await listTrades(
    new Request("https://api.test/api/trading/trades?limit=1"),
    env
  );
  assert.equal(listed.items.length, 1);
  assert.equal(listed.has_more, true);
});

test("trade batch rolls back when the check-in insert fails", async () => {
  const env = makeEnv();
  env.DB.sqlite.exec(
    `CREATE TRIGGER fail_checkin BEFORE INSERT ON trade_checkins
     BEGIN SELECT RAISE(ABORT, 'forced failure'); END;`
  );
  await assert.rejects(
    createTrade(
      jsonReq("/api/trading/trades", {
        symbol: "BTCUSDT",
        side: "LONG",
        entry_price: 100,
        margin_usdt: 100,
        pre_checkin: { primary_emotion: "calm" },
      }),
      env,
      TEHRAN
    )
  );
  const count = env.DB.sqlite.prepare("SELECT COUNT(*) AS c FROM trades").get() as {
    c: number;
  };
  assert.equal(count.c, 0); // no half-created position
});

test("idempotency: duplicate submit replays; cleanup drops old keys", async () => {
  const env = makeEnv();
  const body = { type: "pre_sleep", timestamp: hoursAgo(2), energy_level: 3 };
  const first = await api(env, "POST", "/api/sleep", body, { "Idempotency-Key": "k-1" });
  const second = await api(env, "POST", "/api/sleep", body, { "Idempotency-Key": "k-1" });
  assert.equal(first.status, 201);
  assert.equal(second.json.id, first.json.id);
  const count = env.DB.sqlite.prepare("SELECT COUNT(*) AS c FROM sleep_logs").get() as {
    c: number;
  };
  assert.equal(count.c, 1);

  env.DB.sqlite
    .prepare(
      "INSERT INTO idempotency_keys (route, idempotency_key, response_json, created_at) VALUES (?, ?, '{}', ?)"
    )
    .run("POST /api/sleep", "old-key", new Date(Date.now() - 8 * 86400_000).toISOString());
  const deleted = await cleanupIdempotencyKeys(env as never, 7);
  assert.equal(deleted, 1);
});

test("pagination: finance cursor pages without overlap", async () => {
  const env = makeEnv();
  for (let i = 0; i < 5; i++) {
    await createFinance(
      jsonReq("/api/finance", {
        kind: "expense",
        category: "غذا",
        amount: 1000 + i,
        timestamp: hoursAgo(10 - i),
      }),
      env,
      TEHRAN
    );
  }
  const seen: number[] = [];
  let before: number | null = null;
  for (let page = 0; page < 4; page++) {
    const qs = `range=all&limit=2${before ? `&before_id=${before}` : ""}`;
    const res = await listFinance(new Request(`https://api.test/api/finance?${qs}`), env, TEHRAN);
    seen.push(...res.items.map((i) => Number(i.id)));
    before = res.next_before_id;
    if (!res.has_more) break;
  }
  assert.equal(seen.length, 5);
  assert.equal(new Set(seen).size, 5);
  assert.deepEqual(seen, [...seen].sort((a, b) => b - a)); // newest first
});

test("restore/undo: soft-deleted rows and app_lists", async () => {
  const env = makeEnv();
  const sleep = await api(env, "POST", "/api/sleep", {
    type: "pre_sleep",
    timestamp: hoursAgo(3),
  });
  const id = sleep.json.id;
  await api(env, "DELETE", `/api/sleep/${id}`);
  let listed = await api(env, "GET", "/api/sleep");
  assert.equal(listed.json.items.length, 0);

  const restored = await api(env, "POST", `/api/restore/sleep/${id}`);
  assert.equal(restored.status, 200);
  assert.equal(restored.json.restored, true);
  listed = await api(env, "GET", "/api/sleep");
  assert.equal(listed.json.items.length, 1);

  const again = await api(env, "POST", `/api/restore/sleep/${id}`);
  assert.equal(again.json.restored, false); // idempotent
  const unknown = await api(env, "POST", `/api/restore/bogus/${id}`);
  assert.equal(unknown.status, 404);
  const missing = await api(env, "POST", "/api/restore/sleep/99999");
  assert.equal(missing.status, 404);

  // app_lists: delete is soft, restorable via PATCH is_active.
  const created = await api(env, "POST", "/api/lists", {
    kind: "pill",
    value: "ویتامین C",
  });
  const listId = created.json.id;
  await api(env, "DELETE", `/api/lists/${listId}`);
  let lists = await api(env, "GET", "/api/lists");
  assert.ok(!lists.json.items.some((i: any) => i.id === listId));
  lists = await api(env, "GET", "/api/lists?include_inactive=1");
  assert.ok(lists.json.items.some((i: any) => i.id === listId && i.is_active === 0));
  await api(env, "PATCH", `/api/lists/${listId}`, { is_active: true });
  lists = await api(env, "GET", "/api/lists");
  assert.ok(lists.json.items.some((i: any) => i.id === listId));
});

test("backup: dynamic coverage, full dump, restore into fresh DB, status", async () => {
  const env = makeEnv();
  await createSleep(
    jsonReq("/api/sleep", {
      type: "post_sleep",
      timestamp: hoursAgo(2),
      dreams: [{ text: "رویا", mood: "خوب" }],
    }),
    env,
    TEHRAN
  );
  await api(env, "POST", "/api/activity", { title: "مطالعه" });
  await api(env, "POST", "/api/wellness", { kind: "water", name: "آب", amount: 1 });
  await api(env, "POST", "/api/trading/journal", { kind: "note", title: "یادداشت" });
  await api(env, "PUT", "/api/settings/defaults", { timezone: "Asia/Dubai" });

  // Simulate Cloudflare D1 internal table: reading it in prod raises
  // SQLITE_AUTH, so backup enumeration must exclude _cf_* (and sqlite_*).
  env.DB.sqlite.exec("CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value TEXT)");
  env.DB.sqlite.exec("INSERT INTO _cf_KV (key, value) VALUES ('k', 'v')");
  assert.equal(isBackupTable("_cf_KV"), false);
  assert.equal(isBackupTable("sqlite_sequence"), false);
  assert.equal(isBackupTable("idempotency_keys"), false);
  assert.equal(isBackupTable("trades"), true);
  const listed = await listBackupTables(env as never);
  assert.ok(!listed.includes("_cf_KV"));
  assert.ok(listed.includes("trades"));

  const dump = await buildFullBackupDump(env as never);
  assert.ok(!("_cf_KV" in dump.tables));
  for (const table of [
    "app_lists",
    "activity_logs",
    "wellness_logs",
    "trading_journal_entries",
    "sleep_dreams",
    "sleep_awakenings",
    "app_settings",
    "schema_migrations",
    "trades",
  ]) {
    assert.ok(table in dump.tables, `missing ${table}`);
  }
  assert.ok(!("idempotency_keys" in dump.tables));
  assert.equal(dump.tables.sleep_dreams!.length, 1);
  assert.equal(dump.tables.activity_logs!.length, 1);

  const fresh = makeEnv();
  const result = await restoreFromBackupDump(fresh as never, dump);
  assert.equal(result.restored.sleep_logs, 1);
  assert.equal(result.restored.sleep_dreams, 1);
  assert.equal(result.restored.activity_logs, 1);
  assert.deepEqual(result.skipped, []);
  const settings = fresh.DB.sqlite
    .prepare("SELECT value FROM app_settings WHERE key = 'ui_defaults'")
    .get() as { value: string };
  assert.ok(settings.value.includes("Asia/Dubai"));

  const status = await getBackupStatus(env as never);
  assert.ok(status.tables_included.includes("sleep_dreams"));
  assert.deepEqual(status.tables_excluded, ["idempotency_keys"]);
  assert.equal(status.destinations.r2, false);
});

test("PATCH edits: finance/sleep/trade/workout timestamps recompute local_date", async () => {
  const env = makeEnv();
  const fin = await createFinance(
    jsonReq("/api/finance", { kind: "expense", category: "غذا", amount: 5000 }),
    env,
    TEHRAN
  );
  const finEdit = await updateFinance(
    patchReq(`/api/finance/${fin.id}`, { timestamp: TZ_EDGE_TS }),
    env,
    String(fin.id),
    TEHRAN
  );
  assert.equal(finEdit.local_date, "2026-12-20");

  const post = await createSleep(
    jsonReq("/api/sleep", {
      type: "post_sleep",
      timestamp: hoursAgo(2),
      dreams: [{ text: "قدیمی" }],
    }),
    env,
    TEHRAN
  );
  await updateSleep(
    patchReq(`/api/sleep/${post.id}`, {
      timestamp: TZ_EDGE_TS,
      dreams: [{ text: "جدید", mood: "بد" }],
      awakenings: [],
    }),
    env,
    String(post.id),
    TEHRAN
  );
  const dreams = env.DB.sqlite
    .prepare("SELECT text FROM sleep_dreams WHERE sleep_log_id = ?")
    .all(post.id) as { text: string }[];
  assert.deepEqual(dreams.map((d) => d.text), ["جدید"]); // replaced, not appended

  const trade = await createTrade(
    jsonReq("/api/trading/trades", {
      symbol: "BTCUSDT",
      side: "LONG",
      entry_price: 100,
      margin_usdt: 100,
    }),
    env,
    TEHRAN
  );
  const tradeEdit = await updateTrade(
    patchReq(`/api/trading/trades/${trade.id}`, { entry_at: TZ_EDGE_TS }),
    env,
    String(trade.id),
    TEHRAN
  );
  assert.equal(tradeEdit.entry_local_date, "2026-12-20");

  const workout = await startWorkout(jsonReq("/api/workout/start", {}), env, TEHRAN);
  const workoutEdit = await updateWorkout(
    patchReq(`/api/workouts/${workout.session_id}`, { check_in_time: TZ_EDGE_TS }),
    env,
    String(workout.session_id),
    TEHRAN
  );
  assert.equal(workoutEdit.local_date, "2026-12-20");
});

test("migration 0005: dedupe trade_number, backfill dreams, idempotent re-run", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE sleep_logs (id INTEGER PRIMARY KEY, pair_id TEXT, type TEXT, timestamp TEXT,
      local_date TEXT, dream_text TEXT DEFAULT '', dream_mood TEXT DEFAULT '',
      awakenings_note TEXT DEFAULT '', created_at TEXT, updated_at TEXT, deleted_at TEXT);
    CREATE TABLE meal_logs (id INTEGER PRIMARY KEY, timestamp TEXT, deleted_at TEXT);
    CREATE TABLE finance_logs (id INTEGER PRIMARY KEY, timestamp TEXT, deleted_at TEXT);
    CREATE TABLE trades (id INTEGER PRIMARY KEY, trade_number INTEGER, entry_at TEXT, deleted_at TEXT);
    CREATE TABLE trading_journal_entries (id INTEGER PRIMARY KEY, timestamp TEXT, deleted_at TEXT);
    CREATE TABLE workout_sessions (id INTEGER PRIMARY KEY, check_in_time TEXT, deleted_at TEXT);
    CREATE TABLE activity_logs (id INTEGER PRIMARY KEY, local_date TEXT, timestamp TEXT, deleted_at TEXT);
    CREATE TABLE wellness_logs (id INTEGER PRIMARY KEY, local_date TEXT, timestamp TEXT, deleted_at TEXT);
    CREATE TABLE idempotency_keys (id INTEGER PRIMARY KEY, created_at TEXT);
    INSERT INTO trades (id, trade_number) VALUES (1,1),(2,2),(3,2),(4,3),(5,3),(6,NULL);
    INSERT INTO sleep_logs (id,pair_id,type,timestamp,local_date,dream_text,dream_mood,awakenings_note,created_at,updated_at)
      VALUES (1,'a','post_sleep','2026-12-20T03:00:00Z','2026-12-20','رویا','خوب','بیداری','2026-12-20T03:00:00Z','2026-12-20T03:00:00Z'),
             (2,'b','pre_sleep','2026-12-20T20:00:00Z','2026-12-20','نباید بیاید','','','2026-12-20T20:00:00Z','2026-12-20T20:00:00Z');
  `);
  db.exec(MIGRATION_0005);
  db.exec(MIGRATION_0005); // re-run must be a no-op

  const numbers = db
    .prepare("SELECT id, trade_number FROM trades ORDER BY id")
    .all() as { id: number; trade_number: number | null }[];
  // Lowest id keeps its number; duplicates renumbered uniquely above max.
  assert.equal(numbers[0]!.trade_number, 1);
  assert.equal(numbers[1]!.trade_number, 2);
  assert.equal(numbers[3]!.trade_number, 3);
  assert.equal(numbers[5]!.trade_number, null);
  const assigned = numbers.map((n) => n.trade_number).filter((n) => n !== null);
  assert.equal(new Set(assigned).size, assigned.length);
  assert.ok(numbers[2]!.trade_number! > 3 && numbers[4]!.trade_number! > 3);
  assert.throws(() => db.exec("INSERT INTO trades (id, trade_number) VALUES (7, 2)"));

  const dreams = db.prepare("SELECT sleep_log_id, text FROM sleep_dreams").all() as {
    sleep_log_id: number;
    text: string;
  }[];
  assert.deepEqual(dreams.map((d) => ({ ...d })), [{ sleep_log_id: 1, text: "رویا" }]); // post only, once
  const awakenings = db.prepare("SELECT COUNT(*) AS c FROM sleep_awakenings").get() as {
    c: number;
  };
  assert.equal(awakenings.c, 1);
  const mig = db
    .prepare("SELECT COUNT(*) AS c FROM schema_migrations WHERE id = '0005_dreams_awakenings_pagination'")
    .get() as { c: number };
  assert.equal(mig.c, 1);
});

test("scheduled cron: backup run + idempotency cleanup", async () => {
  const env = makeEnv() as ReturnType<typeof makeEnv> & Record<string, unknown>;
  env.BOT_TOKEN = ""; // no Telegram notify in tests
  env.DB.sqlite
    .prepare(
      "INSERT INTO idempotency_keys (route, idempotency_key, response_json, created_at) VALUES (?, ?, '{}', ?)"
    )
    .run("POST /api/sleep", "stale", new Date(Date.now() - 9 * 86400_000).toISOString());
  let pending: Promise<unknown> | undefined;
  await worker.scheduled({} as never, env as never, {
    waitUntil(p: Promise<unknown>) {
      pending = p;
    },
  } as never);
  await pending;
  const keys = env.DB.sqlite.prepare("SELECT COUNT(*) AS c FROM idempotency_keys").get() as {
    c: number;
  };
  assert.equal(keys.c, 0);
  const runs = env.DB.sqlite.prepare("SELECT status FROM backup_runs").all() as {
    status: string;
  }[];
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.status, "not_configured"); // no R2/GDrive in test env
});
