import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker from "../src/index.ts";
import { cleanupIdempotencyKeys } from "../src/lib/idempotency.ts";
import { createFinance, listFinance, updateFinance } from "../src/routes/finance.ts";
import { createMeal, listMeals } from "../src/routes/meals.ts";
import { createSleep, listSleep, updateSleep } from "../src/routes/sleep.ts";
import { addTradeExit, createTrade, generateTradesCsv, listTrades, updateTrade } from "../src/routes/trading.ts";
import { runAiAnalysis } from "../src/services/ai.ts";
import { startWorkout, updateWorkout } from "../src/routes/workout.ts";
import {
  buildFullBackupDump,
  bytesToBase64,
  gzipText,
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
const MIGRATION_0007 = readFileSync(
  new URL("../migrations/0007_order_type_custom.sql", import.meta.url),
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

// --- Phase 9: UI defaults, app_lists meta, Muse API ------------------------

test("defaults phase9: trading_field_order + gym names, validated", async () => {
  const env = makeEnv();
  const got = await api(env, "GET", "/api/settings/defaults");
  assert.deepEqual(got.json.defaults.trading_field_order, [
    "market",
    "symbol",
    "exchange",
    "strategy",
    "order_type",
    "timeframe",
  ]);
  assert.equal(got.json.defaults.gym_push_name, "Push");
  assert.equal(got.json.defaults.gym_pull_name, "Pull");
  assert.equal(got.json.defaults.gym_legs_name, "Legs");
  assert.equal(got.json.defaults.water_goal, 8); // kept for compat

  const put = await api(env, "PUT", "/api/settings/defaults", {
    trading_field_order: ["symbol", "market", "timeframe"],
    gym_push_name: "سینه و سرشانه",
  });
  assert.equal(put.status, 200);
  assert.deepEqual(put.json.defaults.trading_field_order, ["symbol", "market", "timeframe"]);
  assert.equal(put.json.defaults.gym_push_name, "سینه و سرشانه");
  assert.equal(put.json.defaults.gym_pull_name, "Pull"); // merged, not reset

  for (const bad of [
    { trading_field_order: ["symbol", "symbol"] }, // duplicate
    { trading_field_order: ["bogus"] }, // unknown field
    { trading_field_order: [] }, // empty
    {
      trading_field_order: [
        "market",
        "symbol",
        "exchange",
        "strategy",
        "order_type",
        "timeframe",
        "market",
      ],
    }, // > 6
    { gym_legs_name: "" },
    { gym_legs_name: "x".repeat(41) },
  ]) {
    const res = await api(env, "PUT", "/api/settings/defaults", bad);
    assert.equal(res.status, 400, JSON.stringify(bad));
  }
});

test("app_lists meta: create/update merge, null clears, invalid rejected", async () => {
  const env = makeEnv();
  const created = await api(env, "POST", "/api/lists", {
    kind: "supplement",
    value: "کراتین مونوهیدرات",
    meta: { daily_target: 1, dose: 5 },
  });
  assert.equal(created.status, 201);
  assert.deepEqual(created.json.meta, { daily_target: 1, dose: 5 });
  const id = created.json.id;

  // Partial meta patch merges: dose survives a daily_target-only update.
  const patched = await api(env, "PATCH", `/api/lists/${id}`, {
    meta: { daily_target: 2 },
  });
  assert.equal(patched.status, 200);
  assert.deepEqual(patched.json.meta, { daily_target: 2, dose: 5 });

  const lists = await api(env, "GET", "/api/lists");
  const item = lists.json.items.find((i: any) => i.id === id);
  assert.deepEqual(item.meta, { daily_target: 2, dose: 5 });
  assert.deepEqual(lists.json.lists.supplement.find((i: any) => i.id === id).meta, item.meta);

  // null clears one key; the other stays.
  const cleared = await api(env, "PATCH", `/api/lists/${id}`, { meta: { dose: null } });
  assert.deepEqual(cleared.json.meta, { daily_target: 2 });

  // Re-creating (reactivating) without meta must not wipe stored meta.
  await api(env, "DELETE", `/api/lists/${id}`);
  const recreated = await api(env, "POST", "/api/lists", {
    kind: "supplement",
    value: "کراتین مونوهیدرات",
  });
  assert.deepEqual(recreated.json.meta, { daily_target: 2 });

  for (const bad of [
    { kind: "pill", value: "x", meta: { daily_target: "2" } },
    { kind: "pill", value: "x", meta: { dose: -1 } },
    { kind: "pill", value: "x", meta: { unknown_key: 1 } },
  ]) {
    const res = await api(env, "POST", "/api/lists", bad);
    assert.equal(res.status, 400, JSON.stringify(bad));
  }
});

const MUSE_TOKEN = "test-muse-token-0123456789abcdef-fedcba";

async function museApi(
  env: ReturnType<typeof makeEnv>,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
) {
  const req = new Request(`https://api.test${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await worker.fetch(req, env as never, { waitUntil() {} } as never);
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

function museEnv() {
  const env = makeEnv();
  (env as Record<string, unknown>).MUSE_API_TOKEN = MUSE_TOKEN;
  return env;
}

test("muse api auth: 503 unconfigured/short, 401 wrong/missing, 200 summary", async () => {
  // No secret at all -> fail closed, even with a presented token.
  const bare = makeEnv();
  const unconfigured = await museApi(bare, "GET", "/api/muse/summary", undefined, {
    "X-Muse-Token": MUSE_TOKEN,
  });
  assert.equal(unconfigured.status, 503);
  assert.equal(unconfigured.json.code, "MUSE_NOT_CONFIGURED");

  // Short secret (< 32 chars) is also "not configured".
  const short = makeEnv();
  (short as Record<string, unknown>).MUSE_API_TOKEN = "too-short";
  const shortRes = await museApi(short, "GET", "/api/muse/summary", undefined, {
    "X-Muse-Token": "too-short",
  });
  assert.equal(shortRes.status, 503);
  assert.equal(shortRes.json.code, "MUSE_NOT_CONFIGURED");

  const env = museEnv();
  const missing = await museApi(env, "GET", "/api/muse/summary");
  assert.equal(missing.status, 401);
  const wrong = await museApi(env, "GET", "/api/muse/summary", undefined, {
    "X-Muse-Token": "wrong-token-0123456789abcdef-fedcba",
  });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.json.code, "UNAUTHORIZED");

  // Correct token works WITHOUT Telegram initData, both header forms.
  const ok = await museApi(env, "GET", "/api/muse/summary", undefined, {
    "X-Muse-Token": MUSE_TOKEN,
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ok, true);
  assert.ok(ok.json.today);
  assert.ok(Array.isArray(ok.json.recent.sleep));
  assert.ok(Array.isArray(ok.json.recent.journal));
  const bearer = await museApi(env, "GET", "/api/muse/summary", undefined, {
    Authorization: `Bearer ${MUSE_TOKEN}`,
  });
  assert.equal(bearer.status, 200);

  // Unknown muse route is 404 after auth; non-muse API still needs Telegram.
  const unknown = await museApi(env, "GET", "/api/muse/bogus", undefined, {
    "X-Muse-Token": MUSE_TOKEN,
  });
  assert.equal(unknown.status, 404);
  const telegramOnly = await museApi(env, "GET", "/api/summary", undefined, {
    "X-Muse-Token": MUSE_TOKEN,
  });
  assert.equal(telegramOnly.status, 401);

  // Audit log: method/endpoint/status only, never the token.
  const rows = env.DB.sqlite
    .prepare("SELECT method, endpoint, status, created_at FROM muse_api_log ORDER BY id")
    .all() as Record<string, unknown>[];
  assert.deepEqual(
    rows.map((r) => r.status),
    [401, 401, 200, 200, 404]
  );
  assert.ok(rows.every((r) => String(r.endpoint).startsWith("/api/muse/")));
  assert.ok(!JSON.stringify(rows).includes(MUSE_TOKEN));

  // Pre-migration: missing muse_api_log must not break the API.
  const preMigration = museEnv();
  preMigration.DB.sqlite.exec("DROP TABLE muse_api_log");
  const tolerated = await museApi(preMigration, "GET", "/api/muse/summary", undefined, {
    "X-Muse-Token": MUSE_TOKEN,
  });
  assert.equal(tolerated.status, 200);
});

test("muse api writes: morning/evening/journal, idempotent, checkins digest", async () => {
  const env = museEnv();
  const auth = { "X-Muse-Token": MUSE_TOKEN };

  const morning = await museApi(
    env,
    "POST",
    "/api/muse/checkins/morning",
    { energy: 3.5, sleep_at: hoursAgo(9), wake_at: hoursAgo(1), note: "خواب سبک" },
    { ...auth, "Idempotency-Key": "muse-morning-1" }
  );
  assert.equal(morning.status, 201);
  assert.equal(morning.json.energy, 3.5);
  assert.equal(morning.json.energy_level, 2); // round(3.5/2)
  assert.equal(morning.json.sleep.duration_minutes, 480);
  const sleepRow = env.DB.sqlite
    .prepare("SELECT * FROM sleep_logs WHERE id = ?")
    .get(morning.json.sleep.id) as Record<string, unknown>;
  assert.equal(sleepRow.type, "post_sleep");
  assert.ok(String(sleepRow.note).includes("energy 3.5/10"));
  assert.ok(String(sleepRow.note).includes("خواب سبک"));

  // Idempotent replay: same key, no second sleep log.
  const replay = await museApi(
    env,
    "POST",
    "/api/muse/checkins/morning",
    { energy: 3.5, sleep_at: hoursAgo(9), wake_at: hoursAgo(1) },
    { ...auth, "Idempotency-Key": "muse-morning-1" }
  );
  assert.equal(replay.json.sleep.id, morning.json.sleep.id);
  const sleepCount = env.DB.sqlite
    .prepare("SELECT COUNT(*) AS c FROM sleep_logs")
    .get() as { c: number };
  assert.equal(sleepCount.c, 1);

  const badEnergy = await museApi(
    env,
    "POST",
    "/api/muse/checkins/morning",
    { energy: 11 },
    auth
  );
  assert.equal(badEnergy.status, 400);
  const badTimes = await museApi(
    env,
    "POST",
    "/api/muse/checkins/morning",
    { energy: 5, sleep_at: hoursAgo(1), wake_at: hoursAgo(9) },
    auth
  );
  assert.equal(badTimes.status, 400);

  const evening = await museApi(
    env,
    "POST",
    "/api/muse/checkins/evening",
    {
      trading_sentence: "No position today; reviewed BTC structure.",
      blocks_done: 3,
      tomorrow_order: ["trading", "study", "gym", "app"],
      wind_down: "phone aside at 22:00",
    },
    { ...auth, "Idempotency-Key": "muse-evening-1" }
  );
  assert.equal(evening.status, 201);
  const journalRow = env.DB.sqlite
    .prepare("SELECT * FROM trading_journal_entries WHERE id = ?")
    .get(evening.json.journal.id) as Record<string, unknown>;
  assert.equal(journalRow.kind, "note");
  assert.ok(String(journalRow.title).includes("چک‌این شبانه"));
  assert.ok(String(journalRow.body).includes("Trading: No position today"));
  assert.ok(String(journalRow.body).includes("Blocks done: 3"));
  assert.ok(String(journalRow.body).includes("Tomorrow order: trading, study, gym, app"));
  assert.ok(String(journalRow.body).includes("Wind-down: phone aside at 22:00"));

  const noSentence = await museApi(env, "POST", "/api/muse/checkins/evening", {}, auth);
  assert.equal(noSentence.status, 400);

  const journal = await museApi(
    env,
    "POST",
    "/api/muse/journal",
    { kind: "rule", title: "قانون", body: "بدون ستاپ، بدون پوزیشن" },
    auth
  );
  assert.equal(journal.status, 201);
  const emptyJournal = await museApi(env, "POST", "/api/muse/journal", { kind: "note" }, auth);
  assert.equal(emptyJournal.status, 400);

  // Summary now surfaces the recent journal/sleep rows.
  const summary = await museApi(env, "GET", "/api/muse/summary", undefined, auth);
  assert.equal(summary.json.recent.journal.length, 2);
  assert.equal(summary.json.recent.sleep.length, 1);

  // Check-ins digest: level 2, exact day count, range validated.
  const digest = await museApi(env, "GET", "/api/muse/checkins?days=7", undefined, auth);
  assert.equal(digest.status, 200);
  assert.equal(digest.json.days_count, 7);
  assert.equal(digest.json.data_level, 2);
  assert.equal(digest.json.days.length, 7);
  assert.equal((await museApi(env, "GET", "/api/muse/checkins?days=31", undefined, auth)).status, 400);
  assert.equal((await museApi(env, "GET", "/api/muse/checkins?days=abc", undefined, auth)).status, 400);
  assert.equal((await museApi(env, "GET", "/api/muse/checkins", undefined, auth)).status, 200);
});

test("muse weekly: full raw data all domains, auth, range, audit", async () => {
  const env = museEnv();
  const auth = { "X-Muse-Token": MUSE_TOKEN };
  const today = new Date().toISOString().slice(0, 10);
  const now = new Date().toISOString();
  const db = env.DB.sqlite;
  db.prepare("INSERT INTO sleep_logs (pair_id,type,timestamp,local_date,energy_level,note,created_at,updated_at) VALUES ('p1','post_sleep',?,?,4,'یادداشت خام خواب',?,?)").run(now, today, now, now);
  const sleepId = Number((db.prepare("SELECT id FROM sleep_logs").get() as any).id);
  db.prepare("INSERT INTO sleep_dreams (sleep_log_id,text,created_at,updated_at) VALUES (?,'رویای خام',?,?)").run(sleepId, now, now);
  db.prepare("INSERT INTO meal_logs (pair_id,type,timestamp,local_date,meal_name,note,created_at,updated_at) VALUES ('p2','post_meal',?,?,'ناهار','یادداشت غذا',?,?)").run(now, today, now, now);
  db.prepare("INSERT INTO wellness_logs (local_date,timestamp,kind,name,amount,unit,note,created_at) VALUES (?,?,'pill','قرص تست',1,'عدد','',?)").run(today, now, now);
  db.prepare("INSERT INTO wellness_logs (local_date,timestamp,kind,name,amount,unit,note,created_at) VALUES (?,?,'supplement','کراتین',5,'g','',?)").run(today, now, now);
  db.prepare("INSERT INTO activity_logs (local_date,timestamp,title,category,duration_minutes,note,created_at) VALUES (?,?,'مطالعه','study',60,'یادداشت فعالیت',?)").run(today, now, now);
  db.prepare("INSERT INTO finance_logs (timestamp,local_date,kind,currency,category,amount_minor,note,created_at,updated_at) VALUES (?,?,'expense','IRT','غذا',1000,'یادداشت مالی',?,?)").run(now, today, now, now);
  db.prepare("INSERT INTO trading_journal_entries (local_date,timestamp,kind,title,body,created_at) VALUES (?,?,'note','عنوان','بدنه خام ژورنال',?)").run(today, now, now);
  // Old row outside 7-day range must be excluded.
  db.prepare("INSERT INTO activity_logs (local_date,timestamp,title,category,created_at) VALUES ('2020-01-01',?,'قدیمی','study',?)").run(now, now);

  assert.equal((await museApi(env, "GET", "/api/muse/weekly?days=7")).status, 401);
  const res = await museApi(env, "GET", "/api/muse/weekly?days=7", undefined, auth);
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.data_level, "full");
  assert.equal(res.json.days_count, 7);
  assert.equal(res.json.data.sleep[0].note, "یادداشت خام خواب");
  assert.equal(res.json.data.dreams[0].text, "رویای خام");
  assert.equal(res.json.data.meals[0].note, "یادداشت غذا");
  // pills/supplements deduped into wellness (filter by kind).
  assert.equal(res.json.counts.wellness, 2);
  assert.equal(res.json.data.pills, undefined);
  assert.equal(res.json.data.supplements, undefined);
  assert.equal(res.json.data.wellness.filter((w: any) => w.kind === "pill").length, 1);
  assert.equal(res.json.row_cap, 2000);
  assert.deepEqual(res.json.truncated, {});
  assert.equal(res.json.counts.activity, 1);
  assert.equal(res.json.data.finance[0].note, "یادداشت مالی");
  assert.equal(res.json.data.journal[0].body, "بدنه خام ژورنال");
  for (const k of ["workouts","exercises","trades","trade_exits","trade_checkins","transfers","tasks","awakenings"])
    assert.ok(Array.isArray(res.json.data[k]), k);
  assert.equal((await museApi(env, "GET", "/api/muse/weekly?days=31", undefined, auth)).status, 400);
  const audit = db.prepare("SELECT endpoint,status FROM muse_api_log WHERE endpoint='/api/muse/weekly'").all() as any[];
  assert.ok(audit.length >= 2 && audit.some((r) => r.status === 200));
});

// --- Review waves 0-3 backend fixes ---

test("lists reorder: bulk PUT, missing id rejects whole batch unchanged", async () => {
  const env = makeEnv();
  const ids: number[] = [];
  for (const value of ["الف", "ب", "ج"]) {
    const created = await api(env, "POST", "/api/lists", { kind: "pill", value, sort_order: 50 });
    ids.push(created.json.id);
  }
  const reordered = await api(env, "PUT", "/api/lists/reorder", {
    items: [
      { id: ids[2], sort_order: 1 },
      { id: ids[0], sort_order: 2 },
      { id: ids[1], sort_order: 3 },
    ],
  });
  assert.equal(reordered.status, 200, JSON.stringify(reordered.json));
  assert.equal(reordered.json.updated, 3);
  const listed = await api(env, "GET", "/api/lists");
  const pills = listed.json.lists.pill.filter((i: any) => ids.includes(i.id));
  assert.deepEqual(pills.map((i: any) => i.id), [ids[2], ids[0], ids[1]]);

  const missing = await api(env, "PUT", "/api/lists/reorder", {
    items: [{ id: ids[0], sort_order: 99 }, { id: 999999, sort_order: 1 }],
  });
  assert.equal(missing.status, 404);
  assert.equal(missing.json.code, "NOT_FOUND");
  const after = await api(env, "GET", "/api/lists");
  assert.equal(after.json.items.find((i: any) => i.id === ids[0]).sort_order, 2); // unchanged

  const dup = await api(env, "PUT", "/api/lists/reorder", {
    items: [{ id: ids[0], sort_order: 1 }, { id: ids[0], sort_order: 2 }],
  });
  assert.equal(dup.status, 400);
});

test("ai preview: real endpoint, levels respected, no Gemini/store/quota", async () => {
  const env = makeEnv();
  const today = new Date().toISOString().slice(0, 10);
  const now = new Date().toISOString();
  const db = env.DB.sqlite;
  db.prepare("INSERT INTO activity_logs (local_date,timestamp,title,category,duration_minutes,note,created_at) VALUES (?,?,'مطالعه عمیق','study',90,'یادداشت محرمانه فعالیت',?)").run(today, now, now);
  db.prepare("INSERT INTO wellness_logs (local_date,timestamp,kind,name,amount,unit,note,created_at) VALUES (?,?,'pill','داروی محرمانه',1,'عدد','',?)").run(today, now, now);
  db.prepare("INSERT INTO trading_journal_entries (local_date,timestamp,kind,title,body,symbol,created_at) VALUES (?,?,'analysis','تحلیل','بدنه ژورنال محرمانه','BTCUSDT',?)").run(today, now, now);
  db.prepare("INSERT INTO sleep_logs (pair_id,type,timestamp,local_date,energy_level,created_at,updated_at) VALUES ('pv','post_sleep',?,?,4,?,?)").run(now, today, now, now);
  const sleepId = Number((db.prepare("SELECT id FROM sleep_logs").get() as any).id);
  db.prepare("INSERT INTO sleep_dreams (sleep_log_id,text,mood,created_at,updated_at) VALUES (?,'رویای محرمانه','خوب',?,?)").run(sleepId, now, now);
  db.prepare("INSERT INTO sleep_awakenings (sleep_log_id,time,duration_minutes,note,created_at,updated_at) VALUES (?,'03:00',15,'بیداری محرمانه',?,?)").run(sleepId, now, now);

  const l2 = await api(env, "GET", "/api/ai/preview?days=7&focus=overview&data_level=2");
  assert.equal(l2.status, 200, JSON.stringify(l2.json).slice(0, 400));
  assert.equal(l2.json.data_level, 2);
  const prompt2 = l2.json.preview.prompt as string;
  for (const domain of ["activity", "wellness", "journal", "dreams_count", "awakenings_count"])
    assert.ok(prompt2.includes(domain), domain);
  for (const secret of ["داروی محرمانه", "یادداشت محرمانه", "بدنه ژورنال محرمانه", "رویای محرمانه", "بیداری محرمانه", "مطالعه عمیق"])
    assert.ok(!prompt2.includes(secret), `level2 leaked: ${secret}`);
  const day2 = l2.json.preview.digest.days.find((d: any) => d.date === today);
  assert.equal(day2.wellness.counts.pill, 1);
  assert.equal(day2.activity.total_duration_minutes, 90);
  assert.equal(day2.journal.count, 1);
  assert.equal(day2.sleep.dreams_count, 1);
  assert.equal(day2.sleep.awakenings_total_minutes, 15);

  const l3 = await api(env, "GET", "/api/ai/preview?days=7&data_level=3");
  assert.ok((l3.json.preview.prompt as string).includes("داروی محرمانه"));
  assert.ok((l3.json.preview.prompt as string).includes("رویای محرمانه"));

  const l1 = await api(env, "GET", "/api/ai/preview?days=7&data_level=1");
  const day1 = l1.json.preview.digest.days.find((d: any) => d.date === today);
  assert.equal(day1.activity.categories, undefined);
  assert.equal(day1.wellness.items, undefined);
  assert.equal(day1.journal.symbols, undefined);

  assert.equal((await api(env, "GET", "/api/ai/preview?days=181")).status, 400);
  assert.equal((await api(env, "GET", "/api/ai/preview?days=7&data_level=9")).status, 400);
  assert.equal((await api(env, "GET", "/api/ai/preview?days=7&focus=bogus")).status, 400);
  const reports = db.prepare("SELECT COUNT(*) AS c FROM ai_reports").get() as any;
  assert.equal(reports.c, 0); // preview stores nothing
});

test("ai fallback: never cached, no cooldown/quota burn; daily cap is local-day", async () => {
  const env = makeEnv(); // no GEMINI_API_KEY -> local fallback
  const first = await runAiAnalysis(env as never, 7, "overview", TEHRAN);
  assert.equal(first.cached, false);
  assert.equal(first.report.model, "local-stats-only");
  const second = await runAiAnalysis(env as never, 7, "overview", TEHRAN);
  assert.equal(second.cached, false); // not replayed from cache, no cooldown error
  const rows = env.DB.sqlite.prepare("SELECT cache_key FROM ai_reports").all() as any[];
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.cache_key === null));

  // 20 real Gemini reports on a previous local day do not consume today's cap.
  const env2 = makeEnv();
  const old = new Date(Date.now() - 48 * 3600_000).toISOString();
  for (let i = 0; i < 20; i++) {
    env2.DB.sqlite.prepare(
      "INSERT INTO ai_reports (range_from,range_to,focus,model,headline,summary_fa,created_at) VALUES ('2026-01-01','2026-01-07','overview','gemini-x','h','s',?)"
    ).run(old);
  }
  const okRun = await runAiAnalysis(env2 as never, 7, "overview", TEHRAN, { force: true });
  assert.equal(okRun.ok, true);

  // 20 today (local) -> cap hits even with force.
  const env3 = makeEnv();
  const nowIsoStr = new Date().toISOString();
  for (let i = 0; i < 20; i++) {
    env3.DB.sqlite.prepare(
      "INSERT INTO ai_reports (range_from,range_to,focus,model,headline,summary_fa,created_at) VALUES ('2026-01-01','2026-01-07','overview','gemini-x','h','s',?)"
    ).run(nowIsoStr);
  }
  await assert.rejects(
    runAiAnalysis(env3 as never, 7, "overview", TEHRAN, { force: true }),
    (err: any) => err.code === "AI_DAILY_LIMIT"
  );
  await assert.rejects(
    runAiAnalysis(env3 as never, 181, "overview", TEHRAN),
    (err: any) => err.status === 400
  );
});

test("analytics digest: range cap and inverted range rejected with code", async () => {
  const env = makeEnv();
  const tooWide = await api(env, "GET", "/api/analytics/digest?from=2020-01-01&to=2026-01-01");
  assert.equal(tooWide.status, 400);
  assert.equal(tooWide.json.code, "VALIDATION_ERROR");
  const inverted = await api(env, "GET", "/api/analytics/digest?from=2026-12-20&to=2026-12-10");
  assert.equal(inverted.status, 400);
  const bad = await api(env, "GET", "/api/analytics/digest?from=not-a-date");
  assert.equal(bad.status, 400);
});

test("trading: custom order_type stored, SL/TP direction, exit>=entry", async () => {
  const env = makeEnv();
  const created = await api(env, "POST", "/api/trading/trades", {
    symbol: "BTCUSDT", side: "LONG", order_type: "Stop-Limit سفارشی",
    entry_price: 100, margin_usdt: 50, stop_loss_price: 90, take_profit_price: 120,
    entry_at: hoursAgo(5),
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const row = env.DB.sqlite.prepare("SELECT order_type FROM trades WHERE id=?").get(created.json.id) as any;
  assert.equal(row.order_type, "Stop-Limit سفارشی");

  const badSl = await api(env, "POST", "/api/trading/trades", {
    symbol: "ETHUSDT", side: "LONG", entry_price: 100, margin_usdt: 50, stop_loss_price: 110,
  });
  assert.equal(badSl.status, 400);
  const badTpShort = await api(env, "POST", "/api/trading/trades", {
    symbol: "ETHUSDT", side: "SHORT", entry_price: 100, margin_usdt: 50, take_profit_price: 120,
  });
  assert.equal(badTpShort.status, 400);

  const badPatch = await api(env, "PATCH", `/api/trading/trades/${created.json.id}`, {
    stop_loss_price: 130,
  });
  assert.equal(badPatch.status, 400);
  assert.equal(badPatch.json.code, "INVALID_SL_TP_DIRECTION");

  const earlyExit = await api(env, "POST", `/api/trading/trades/${created.json.id}/exits`, {
    exit_at: hoursAgo(6), exit_price: 110, pct_of_margin_closed: 50,
  });
  assert.equal(earlyExit.status, 400);
  assert.equal(earlyExit.json.code, "EXIT_BEFORE_ENTRY");

  const exit1 = await api(env, "POST", `/api/trading/trades/${created.json.id}/exits`, {
    exit_at: hoursAgo(1), exit_price: 110, pct_of_margin_closed: 60,
  });
  assert.equal(exit1.status, 201, JSON.stringify(exit1.json));
  const overExit = await api(env, "POST", `/api/trading/trades/${created.json.id}/exits`, {
    exit_at: hoursAgo(0.5), exit_price: 112, pct_of_margin_closed: 60,
  });
  assert.equal(overExit.status, 400);
});

test("trades CSV: duplicate checkins deterministic (pre=first, in/post=latest)", async () => {
  const env = makeEnv();
  const trade = await createTrade(
    jsonReq("/api/trading/trades", {
      symbol: "BTCUSDT", side: "LONG", entry_price: 100, margin_usdt: 50, entry_at: hoursAgo(9),
    }),
    env, TEHRAN
  );
  const db = env.DB.sqlite;
  const ins = (phase: string, emotion: string, ts: string) =>
    db.prepare(
      "INSERT INTO trade_checkins (trade_id,phase,timestamp,local_date,primary_emotion,created_at,updated_at) VALUES (?,?,?,?,?,?,?)"
    ).run(trade.id, phase, ts, ts.slice(0, 10), emotion, ts, ts);
  ins("pre_trade", "pre-first", hoursAgo(8));
  ins("pre_trade", "pre-second", hoursAgo(7));
  ins("in_trade", "in-first", hoursAgo(6));
  ins("in_trade", "in-latest", hoursAgo(5));
  const csv = await generateTradesCsv(env as never, "personal");
  assert.ok(csv.includes("pre-first") && !csv.includes("pre-second"));
  assert.ok(csv.includes("in-latest") && !csv.includes("in-first"));
});

test("migration 0007: rebuild preserves rows/FKs/indexes, custom order_type", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO trades (trade_number,symbol,side,order_type,entry_at,entry_local_date,entry_price,margin_usdt,order_value_usdt,qty,created_at,updated_at)
     VALUES (1,'BTCUSDT','LONG','Limit',?,'2026-12-20',100,50,50,0.5,?,?)`
  ).run(now, now, now);
  const tradeId = Number((db.prepare("SELECT id FROM trades").get() as any).id);
  db.prepare(
    "INSERT INTO trade_exits (trade_id,exit_at,exit_local_date,exit_price,pct_of_margin_closed,created_at) VALUES (?,?, '2026-12-20',110,100,?)"
  ).run(tradeId, now, now);
  db.exec(MIGRATION_0007);
  const trade = db.prepare("SELECT * FROM trades WHERE id=?").get(tradeId) as any;
  assert.equal(trade.order_type, "Limit");
  assert.equal((db.prepare("SELECT COUNT(*) AS c FROM trade_exits").get() as any).c, 1);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  const idx = (db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='trades'").all() as any[]).map((r) => r.name);
  for (const name of ["idx_trades_date", "idx_trades_symbol", "idx_trades_status", "uq_trades_trade_number", "idx_trades_page"])
    assert.ok(idx.includes(name), name);
  db.prepare(
    `INSERT INTO trades (trade_number,symbol,side,order_type,entry_at,entry_local_date,entry_price,margin_usdt,order_value_usdt,qty,created_at,updated_at)
     VALUES (2,'ETHUSDT','SHORT','Trailing سفارشی',?,'2026-12-20',100,50,50,0.5,?,?)`
  ).run(now, now, now);
  assert.ok(db.prepare("SELECT id FROM schema_migrations WHERE id='0007_order_type_custom'").get());
});

test("finance categories: top-20 per currency, USD not crowded out by IRT", async () => {
  const env = makeEnv();
  const db = env.DB.sqlite;
  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  for (let i = 0; i < 25; i++) {
    db.prepare(
      "INSERT INTO finance_logs (timestamp,local_date,kind,currency,category,amount_minor,created_at,updated_at) VALUES (?,?,'expense','IRT',?,?,?,?)"
    ).run(now, today, `دسته-${i}`, 1000000 + i, now, now);
  }
  db.prepare(
    "INSERT INTO finance_logs (timestamp,local_date,kind,currency,category,amount_minor,created_at,updated_at) VALUES (?,?,'expense','USD','small-usd',500,?,?)"
  ).run(now, today, now, now);
  const res = await listFinance(new Request("https://api.test/api/finance?range=all"), env, TEHRAN);
  assert.ok(res.categories.some((c) => c.currency === "USD" && c.category === "small-usd"));
  assert.equal(res.categories.filter((c) => c.currency === "IRT").length, 20);
});

test("tasks: overdue recurring tick advances to next occurrence >= today", async () => {
  const env = makeEnv();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: TEHRAN }).format(new Date());
  const shift = (d: string, n: number) =>
    new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

  const daily = await api(env, "POST", "/api/tasks", {
    title: "روزانه عقب‌افتاده", local_date: shift(today, -3), recurrence: "daily",
  });
  const ticked = await api(env, "PATCH", `/api/tasks/${daily.json.id}`, { is_done: true });
  assert.equal(ticked.json.next_occurrence_date, today);
  const dailyNext = env.DB.sqlite
    .prepare("SELECT local_date FROM daily_tasks WHERE title='روزانه عقب‌افتاده' AND is_done=0")
    .all() as any[];
  assert.deepEqual(dailyNext.map((r) => r.local_date), [today]);

  const weekly = await api(env, "POST", "/api/tasks", {
    title: "هفتگی عقب‌افتاده", local_date: shift(today, -10), recurrence: "weekly",
  });
  const tickedWeekly = await api(env, "PATCH", `/api/tasks/${weekly.json.id}`, { is_done: true });
  assert.ok(tickedWeekly.json.next_occurrence_date >= today);
  assert.equal(
    new Date(`${tickedWeekly.json.next_occurrence_date}T12:00:00Z`).getUTCDay(),
    new Date(`${shift(today, -10)}T12:00:00Z`).getUTCDay()
  );
});

test("restore: invalid dump rejected before any delete", async () => {
  const env = makeEnv();
  await createSleep(jsonReq("/api/sleep", { type: "post_sleep", timestamp: hoursAgo(2) }), env, TEHRAN);
  const dump = await buildFullBackupDump(env as never);
  const broken = structuredClone(dump) as any;
  delete broken.tables.sleep_logs[0].pair_id; // NOT NULL, no default
  await assert.rejects(
    restoreFromBackupDump(env as never, broken),
    (err: any) => err.code === "INVALID_BACKUP"
  );
  assert.equal((env.DB.sqlite.prepare("SELECT COUNT(*) AS c FROM sleep_logs").get() as any).c, 1);

  const notArray = structuredClone(dump) as any;
  notArray.tables.sleep_logs = { nope: true };
  await assert.rejects(restoreFromBackupDump(env as never, notArray), (err: any) => err.code === "INVALID_BACKUP");
  assert.equal((env.DB.sqlite.prepare("SELECT COUNT(*) AS c FROM sleep_logs").get() as any).c, 1);
});

test("pagination: exact-multiple final page reports has_more=false", async () => {
  const env = makeEnv();
  for (let i = 0; i < 4; i++) {
    await createFinance(
      jsonReq("/api/finance", { kind: "expense", category: "غذا", amount: 1000 + i, timestamp: hoursAgo(10 - i) }),
      env, TEHRAN
    );
  }
  const p1 = await listFinance(new Request("https://api.test/api/finance?range=all&limit=2"), env, TEHRAN);
  assert.equal(p1.has_more, true);
  const p2 = await listFinance(
    new Request(`https://api.test/api/finance?range=all&limit=2&before_id=${p1.next_before_id}`),
    env, TEHRAN
  );
  assert.equal(p2.items.length, 2);
  assert.equal(p2.has_more, false);
  assert.equal(p2.next_before_id, null);
});

test("bot webhook: bad secret is JSON with code; CORS preflight allows PUT", async () => {
  const env = makeEnv();
  const botRes = await worker.fetch(
    new Request("https://api.test/bot", { method: "POST", body: "{}" }),
    env as never, { waitUntil() {} } as never
  );
  assert.equal(botRes.status, 403);
  assert.equal(((await botRes.json()) as any).code, "FORBIDDEN");

  const preflight = await worker.fetch(
    new Request("https://api.test/api/settings/defaults", {
      method: "OPTIONS",
      headers: { Origin: "https://example.pages.dev", "Access-Control-Request-Method": "PUT" },
    }),
    env as never, { waitUntil() {} } as never
  );
  assert.equal(preflight.status, 204);
  assert.ok(preflight.headers.get("Access-Control-Allow-Methods")!.includes("PUT"));
});

test("C4: backup gzip + restore script round-trip on local DB", async () => {
  const { gzipSync } = await import("node:zlib");
  const { parseBackup, buildRestoreSql } = await import("../scripts/restore-backup.mjs");
  const env = makeEnv();
  await api(env, "POST", "/api/activity", { title: "مطالعه 'ویژه'" });
  const dump = await buildFullBackupDump(env as never);
  const gz = await gzipText(JSON.stringify(dump));
  assert.equal(gz[0], 0x1f); assert.equal(gz[1], 0x8b);
  assert.ok(bytesToBase64(gz).length > 0);
  const parsed = parseBackup(Buffer.from(gz), "full_backup.json.gz");
  assert.equal(parsed.tables.activity_logs.length, 1);
  // also accepts plain JSON and node-gzipped input
  assert.equal(parseBackup(Buffer.from(JSON.stringify(dump)), "x.json").version, 1);
  assert.equal(parseBackup(gzipSync(JSON.stringify(dump)), "x.gz").version, 1);
  const { sql, counts } = buildRestoreSql(parsed);
  assert.equal(counts.activity_logs, 1);
  assert.ok(sql.includes("''ویژه''")); // quote escaped
  const fresh = makeEnv();
  fresh.DB.sqlite.exec(sql);
  const row = fresh.DB.sqlite.prepare("SELECT title FROM activity_logs").get() as { title: string };
  assert.equal(row.title, "مطالعه 'ویژه'");
  assert.throws(() => buildRestoreSql({ version: 1, tables: { activity_logs: [{ x: { nested: 1 } }] } }));
});
