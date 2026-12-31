import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker from "../src/index.ts";

/** V1.2.5 tests: Pickle MCP server (POST /mcp) auth, protocol, CRUD tools. */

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
const TOKEN = "test-pickle-token-0123456789abcdef"; // >= 32 chars, test-only

function makeEnv(token: string | null = TOKEN) {
  const DB = new FakeD1();
  DB.sqlite.exec(SCHEMA);
  // schema.sql lacks the 0014/0015 journal tables (live DB has them via
  // migrations); apply them so registry tables all exist, like production.
  DB.sqlite.exec(
    readFileSync(new URL("../migrations/0014_v1_2_0_trading_journal.sql", import.meta.url), "utf8")
  );
  DB.sqlite.exec(
    readFileSync(new URL("../migrations/0015_v1_2_0_finance_journal.sql", import.meta.url), "utf8")
  );
  return {
    DB,
    ALLOWED_ORIGIN: "https://example.pages.dev",
    TIMEZONE: "Asia/Tehran",
    BOT_TOKEN: "123456:TEST_BOT_TOKEN",
    ALLOWED_TELEGRAM_USER_ID: "987654321",
    BOT_WEBHOOK_SECRET: "test-webhook-secret",
    GDRIVE_WEBHOOK_URL: "",
    GDRIVE_BACKUP_SECRET: "test",
    ...(token === null ? {} : { PICKLE_MCP_TOKEN: token }),
  } as never as { DB: FakeD1 } & Record<string, unknown>;
}

async function rpc(
  env: ReturnType<typeof makeEnv>,
  body: unknown,
  headers: Record<string, string> = { Authorization: `Bearer ${TOKEN}` }
) {
  const res = await worker.fetch(
    new Request("https://api.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    env as never,
    { waitUntil: () => undefined, passThroughOnException: () => undefined } as never
  );
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

let nextId = 1;
async function callTool(env: ReturnType<typeof makeEnv>, name: string, args: unknown = {}) {
  const { status, json } = await rpc(env, {
    jsonrpc: "2.0",
    id: nextId++,
    method: "tools/call",
    params: { name, arguments: args },
  });
  assert.equal(status, 200);
  return json.result as {
    isError: boolean;
    structuredContent?: Record<string, unknown>;
    content: { type: string; text: string }[];
  };
}

test("auth fails closed: unset/short secret 503, wrong token 401, header variant works", async () => {
  const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: {} };
  const unset = await rpc(makeEnv(null), init);
  assert.equal(unset.status, 503);
  assert.equal(unset.json.error, "PICKLE_MCP_NOT_CONFIGURED");

  const short = await rpc(makeEnv("short"), init, { Authorization: "Bearer short" });
  assert.equal(short.status, 503);

  const env = makeEnv();
  const wrong = await rpc(env, init, { Authorization: "Bearer wrong-token-wrong-token-wrong1" });
  assert.equal(wrong.status, 401);
  const none = await rpc(env, init, {});
  assert.equal(none.status, 401);

  const viaHeader = await rpc(env, init, { "X-Pickle-Token": TOKEN });
  assert.equal(viaHeader.status, 200);
});

test("protocol: initialize negotiates, ping, tools/list, notification 202, unknown method", async () => {
  const env = makeEnv();
  const init = await rpc(env, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "pickle" } },
  });
  assert.equal(init.json.result.protocolVersion, "2025-03-26");
  assert.equal(init.json.result.serverInfo.name, "mylife-pickle");
  assert.ok(init.json.result.capabilities.tools);

  const oddVersion = await rpc(env, {
    jsonrpc: "2.0",
    id: 2,
    method: "initialize",
    params: { protocolVersion: "1999-01-01" },
  });
  assert.equal(oddVersion.json.result.protocolVersion, "2025-03-26");

  const ping = await rpc(env, { jsonrpc: "2.0", id: 3, method: "ping" });
  assert.deepEqual(ping.json.result, {});

  const list = await rpc(env, { jsonrpc: "2.0", id: 4, method: "tools/list" });
  const names = list.json.result.tools.map((t: { name: string }) => t.name);
  assert.deepEqual(names, [
    "list_modules",
    "describe_schema",
    "query_records",
    "get_record",
    "create_record",
    "update_record",
    "delete_record",
    "today_summary",
    "weekly_full_data",
  ]);
  for (const tool of list.json.result.tools) {
    assert.equal(tool.inputSchema.type, "object", tool.name);
  }

  const notif = await rpc(env, { jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(notif.status, 202);
  assert.equal(notif.json, null);

  const unknown = await rpc(env, { jsonrpc: "2.0", id: 5, method: "resources/list" });
  assert.equal(unknown.json.error.code, -32601);

  const batch = await rpc(env, [{ jsonrpc: "2.0", id: 6, method: "ping" }]);
  assert.equal(batch.json.error.code, -32600);
});

test("list_modules/describe_schema cover broad modules, excluded tables absent", async () => {
  const env = makeEnv();
  const modules = await callTool(env, "list_modules");
  assert.equal(modules.isError, false);
  const all = Object.values(modules.structuredContent!.modules as Record<string, string[]>).flat();
  for (const expected of [
    "sleep_logs", "sleep_dreams", "sleep_awakenings", "meal_logs",
    "emotion_journal_entries", "daily_tasks", "workout_sessions",
    "workout_exercises", "gym_weekly_plans", "gym_plan_items",
    "activity_logs", "wellness_logs", "finance_logs", "finance_accounts",
    "finance_budget_plans", "trades", "trade_exits", "trade_checkins",
    "trading_journal_entries", "app_settings", "app_lists",
  ]) {
    assert.ok(all.includes(expected), expected);
  }
  for (const excluded of [
    "backup_runs", "muse_api_log", "pickle_mcp_log", "idempotency_keys",
    "schema_migrations", "ai_reports", "finance_import_batches",
  ]) {
    assert.ok(!all.includes(excluded), excluded);
  }

  const schema = await callTool(env, "describe_schema", { table: "daily_tasks" });
  assert.equal(schema.structuredContent!.primary_key, "id");
  assert.ok((schema.structuredContent!.required_on_create as string[]).includes("title"));
});

test("create/query/get/update/delete roundtrip + audit log without payload", async () => {
  const env = makeEnv();
  const created = await callTool(env, "create_record", {
    table: "daily_tasks",
    values: { title: "pickle task", category: "learning", priority: "high" },
  });
  assert.equal(created.isError, false, created.content[0]?.text);
  const record = created.structuredContent!.created as Record<string, unknown>;
  assert.equal(record.title, "pickle task");
  assert.ok(record.local_date, "local_date server-filled");
  assert.ok(record.created_at, "created_at server-filled");
  const id = record.id as number;

  const queried = await callTool(env, "query_records", {
    table: "daily_tasks",
    filters: { category: "learning", priority: { op: "eq", value: "high" } },
  });
  assert.equal(queried.structuredContent!.count, 1);

  const got = await callTool(env, "get_record", { table: "daily_tasks", id });
  assert.equal((got.structuredContent!.record as Record<string, unknown>).title, "pickle task");

  const updated = await callTool(env, "update_record", {
    table: "daily_tasks",
    id,
    values: { is_done: true, note: "done via pickle" },
  });
  assert.equal(updated.isError, false, updated.content[0]?.text);
  assert.equal((updated.structuredContent!.updated as Record<string, unknown>).is_done, 1);

  const deleted = await callTool(env, "delete_record", {
    table: "daily_tasks",
    id,
    confirm: true,
  });
  assert.equal(deleted.isError, false, deleted.content[0]?.text);
  assert.equal(
    (deleted.structuredContent!.deleted_record as Record<string, unknown>).title,
    "pickle task"
  );
  const after = await callTool(env, "query_records", { table: "daily_tasks" });
  assert.equal(after.structuredContent!.count, 0);

  // Audit: one row per tools/call above, tool/table/status only.
  const rows = env.DB.sqlite
    .prepare("SELECT tool, table_name, record_id, status FROM pickle_mcp_log ORDER BY id")
    .all() as Record<string, unknown>[];
  assert.equal(rows.length, 6);
  assert.deepEqual(
    rows.map((r) => r.tool),
    ["create_record", "query_records", "get_record", "update_record", "delete_record", "query_records"]
  );
  assert.ok(rows.every((r) => r.status === "ok" && r.table_name === "daily_tasks"));
  assert.ok(!JSON.stringify(rows).includes("pickle task"), "no payload in audit log");
});

test("delete without confirm:true is rejected and deletes nothing", async () => {
  const env = makeEnv();
  const created = await callTool(env, "create_record", {
    table: "daily_tasks",
    values: { title: "keep me" },
  });
  const id = (created.structuredContent!.created as Record<string, unknown>).id;

  for (const args of [
    { table: "daily_tasks", id },
    { table: "daily_tasks", id, confirm: false },
    { table: "daily_tasks", id, confirm: "yes" },
  ]) {
    const res = await callTool(env, "delete_record", args);
    assert.equal(res.isError, true);
    assert.match(res.content[0]!.text, /confirm:true/);
  }
  const still = await callTool(env, "get_record", { table: "daily_tasks", id });
  assert.equal(still.isError, false);
});

test("excluded table, unknown column, pk write, missing required are rejected", async () => {
  const env = makeEnv();
  for (const table of ["backup_runs", "muse_api_log", "pickle_mcp_log", "idempotency_keys", "schema_migrations", "users; DROP TABLE daily_tasks"]) {
    const res = await callTool(env, "query_records", { table });
    assert.equal(res.isError, true, table);
    assert.match(res.content[0]!.text, /unknown or excluded table/);
  }
  const badColumn = await callTool(env, "query_records", {
    table: "daily_tasks",
    filters: { password: "x" },
  });
  assert.equal(badColumn.isError, true);
  assert.match(badColumn.content[0]!.text, /unknown column/);

  const badCreate = await callTool(env, "create_record", {
    table: "daily_tasks",
    values: { title: "x", evil: 1 },
  });
  assert.equal(badCreate.isError, true);

  const pkWrite = await callTool(env, "create_record", {
    table: "daily_tasks",
    values: { id: 99, title: "x" },
  });
  assert.equal(pkWrite.isError, true);
  assert.match(pkWrite.content[0]!.text, /primary key/);

  const missing = await callTool(env, "create_record", {
    table: "meal_logs",
    values: { meal_name: "x" },
  });
  assert.equal(missing.isError, true);
  assert.match(missing.content[0]!.text, /missing required/);
});

test("query limit is capped at 200 and soft-deleted rows are hidden by default", async () => {
  const env = makeEnv();
  const insert = env.DB.sqlite.prepare(
    "INSERT INTO daily_tasks (local_date, title, created_at, updated_at, deleted_at) VALUES ('2026-12-31', ?, 't', 't', ?)"
  );
  for (let i = 0; i < 205; i++) insert.run(`task ${i}`, null);
  insert.run("deleted task", "2026-12-31T00:00:00Z");

  const capped = await callTool(env, "query_records", { table: "daily_tasks", limit: 9999 });
  assert.equal(capped.structuredContent!.limit, 200);
  assert.equal(capped.structuredContent!.count, 200);
  assert.equal(capped.structuredContent!.has_more, true);

  const withDeleted = await callTool(env, "query_records", {
    table: "daily_tasks",
    filters: { title: "deleted task" },
  });
  assert.equal(withDeleted.structuredContent!.count, 0);
  const included = await callTool(env, "query_records", {
    table: "daily_tasks",
    filters: { title: "deleted task" },
    include_deleted: true,
  });
  assert.equal(included.structuredContent!.count, 1);
});

test("today_summary and weekly_full_data respond; app_settings keyed by key", async () => {
  const env = makeEnv();
  const summary = await callTool(env, "today_summary");
  assert.equal(summary.isError, false, summary.content[0]?.text);

  const weekly = await callTool(env, "weekly_full_data", { days: 7 });
  assert.equal(weekly.isError, false, weekly.content[0]?.text);
  assert.equal(weekly.structuredContent!.days_count, 7);
  assert.ok("sleep_logs" in (weekly.structuredContent!.data as Record<string, unknown>));

  const set = await callTool(env, "create_record", {
    table: "app_settings",
    values: { key: "pickle_test", value: "{\"a\":1}" },
  });
  assert.equal(set.isError, false, set.content[0]?.text);
  const got = await callTool(env, "get_record", { table: "app_settings", id: "pickle_test" });
  assert.equal((got.structuredContent!.record as Record<string, unknown>).value, "{\"a\":1}");
});
