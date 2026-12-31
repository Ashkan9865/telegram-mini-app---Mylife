import type { Env } from "../types.ts";
import { timingSafeEqualStr } from "../lib/auth.ts";
import { PICKLE_TABLES, type PickleTable } from "../lib/pickleRegistry.ts";
import { resolveTimezone } from "../lib/settings.ts";
import { addDaysToLocalDate, nowIso, toLocalDate } from "../lib/time.ts";
import { getTodaySummary } from "./analytics.ts";

/**
 * Pickle MCP server (V1.2.5): POST /mcp, stateless Streamable-HTTP style
 * JSON-RPC 2.0 (initialize / ping / tools/list / tools/call; notifications
 * get 202 with no body; GET is 405 — no SSE stream is offered).
 *
 * Ashkan explicitly asked for BROAD access for Pickle: read, create, update
 * and delete across the app's data modules. Safety comes from construction,
 * not from a narrow surface:
 *  - separate PICKLE_MCP_TOKEN secret (never MUSE_API_TOKEN), Bearer or
 *    X-Pickle-Token header, constant-time compare, fail-closed 503 when the
 *    secret is unset or shorter than 32 chars;
 *  - only the tables/columns in lib/pickleRegistry.ts exist as far as this
 *    endpoint is concerned (no backup/audit/idempotency/migration tables,
 *    no secrets — none are stored in D1);
 *  - every value is a bound parameter; table/column names come only from
 *    the registry; unknown table/column is rejected, never interpolated;
 *  - query limit capped at 200; delete is single-record only and requires
 *    confirm:true so Pickle must get Ashkan's explicit go-ahead in chat
 *    before a destructive call can succeed;
 *  - each tools/call is audit-logged to pickle_mcp_log (migration 0018)
 *    with tool/table/record_id/status/time only — never payload or token.
 * See PICKLE-MCP.md in the repo root.
 */

const MIN_TOKEN_LENGTH = 32;
const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;
const MAX_OFFSET = 10000;
const MAX_STRING = 20000;
const SUPPORTED_PROTOCOLS = ["2025-03-26", "2024-11-05"];
const SERVER_VERSION = "1.2.5";

type Json = Record<string, unknown>;
type Bind = string | number | null;

class ToolError extends Error {}

function requirePickleAuth(request: Request, env: Env): { status: number; error: string } | null {
  const configured = env.PICKLE_MCP_TOKEN ?? "";
  if (configured.length < MIN_TOKEN_LENGTH) {
    return { status: 503, error: "PICKLE_MCP_NOT_CONFIGURED" };
  }
  const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.get("Authorization") ?? "")?.[1];
  const presented = request.headers.get("X-Pickle-Token") ?? bearer ?? "";
  if (!presented || !timingSafeEqualStr(presented, configured)) {
    return { status: 401, error: "UNAUTHORIZED" };
  }
  return null;
}

/** Best-effort audit; a missing table (pre-0018) must never break a call. */
async function auditPickle(
  env: Env,
  tool: string,
  table: string | null,
  recordId: string | null,
  status: string
): Promise<void> {
  try {
    await env.DB.prepare(
      "INSERT INTO pickle_mcp_log (tool, table_name, record_id, status, created_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind(tool, table, recordId, status, nowIso())
      .run();
  } catch {
    // Audit failure is swallowed by design.
  }
}

// --- argument validation -----------------------------------------------------

function asObject(value: unknown, what: string): Json {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ToolError(`${what} must be an object`);
  }
  return value as Json;
}

function tableOf(args: Json): { name: string; table: PickleTable } {
  const name = args.table;
  if (typeof name !== "string" || !Object.prototype.hasOwnProperty.call(PICKLE_TABLES, name)) {
    throw new ToolError(
      `unknown or excluded table: ${typeof name === "string" ? name : "(missing)"}. Call list_modules/describe_schema for the allowed tables.`
    );
  }
  return { name, table: PICKLE_TABLES[name]! };
}

function columnOf(table: PickleTable, tableName: string, column: string): string {
  if (!Object.prototype.hasOwnProperty.call(table.columns, column)) {
    throw new ToolError(`unknown column ${tableName}.${column}. Call describe_schema for allowed columns.`);
  }
  return table.columns[column]!;
}

/** Coerce one client value to a bindable scalar for a registry column. */
function coerce(column: string, type: string, value: unknown): Bind {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "object") {
    // JSON columns accept objects/arrays and are stored stringified, exactly
    // like the app itself stores them.
    if (column.endsWith("_json")) {
      const text = JSON.stringify(value);
      if (text.length > MAX_STRING) throw new ToolError(`${column} is too large`);
      return text;
    }
    throw new ToolError(`${column} must be a scalar (string/number/boolean/null)`);
  }
  if (type === "INTEGER" || type === "REAL") {
    const num = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(num)) throw new ToolError(`${column} must be a number`);
    return type === "INTEGER" ? Math.trunc(num) : num;
  }
  const text = String(value);
  if (text.length > MAX_STRING) throw new ToolError(`${column} is too large (max ${MAX_STRING} chars)`);
  return text;
}

function idOf(args: Json, table: PickleTable): Bind {
  const raw = args.id;
  if (raw === undefined || raw === null || raw === "") {
    throw new ToolError(`id is required (primary key column: ${table.pk})`);
  }
  return coerce(table.pk, table.columns[table.pk]!, raw);
}

function intArg(value: unknown, fallback: number, min: number, max: number, what: string): number {
  if (value === undefined || value === null) return fallback;
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) throw new ToolError(`${what} must be a number`);
  return Math.min(max, Math.max(min, Math.trunc(num)));
}

// --- tools -------------------------------------------------------------------

function listModules() {
  const modules: Record<string, string[]> = {};
  for (const [name, table] of Object.entries(PICKLE_TABLES)) {
    (modules[table.module] ??= []).push(name);
  }
  return {
    modules,
    table_count: Object.keys(PICKLE_TABLES).length,
    note: "Call describe_schema (optionally with one table) for columns and required fields before writing.",
  };
}

function describeSchema(args: Json) {
  const describe = (name: string, table: PickleTable) => ({
    table: name,
    module: table.module,
    primary_key: table.pk,
    required_on_create: table.required,
    columns: table.columns,
  });
  if (typeof args.table === "string" && args.table) {
    const { name, table } = tableOf(args);
    return describe(name, table);
  }
  return { tables: Object.entries(PICKLE_TABLES).map(([name, table]) => describe(name, table)) };
}

const FILTER_OPS: Record<string, string> = {
  eq: "=", ne: "!=", gt: ">", gte: ">=", lt: "<", lte: "<=", like: "LIKE",
};

async function queryRecords(env: Env, args: Json) {
  const { name, table } = tableOf(args);
  const filters = asObject(args.filters, "filters");
  const where: string[] = [];
  const binds: Bind[] = [];
  for (const [column, raw] of Object.entries(filters)) {
    const type = columnOf(table, name, column);
    if (Array.isArray(raw)) {
      if (raw.length === 0 || raw.length > 100) {
        throw new ToolError(`filters.${column}: IN list must have 1-100 values`);
      }
      where.push(`"${column}" IN (${raw.map(() => "?").join(", ")})`);
      for (const item of raw) binds.push(coerce(column, type, item));
    } else if (raw !== null && typeof raw === "object") {
      const spec = raw as Json;
      const op = typeof spec.op === "string" ? spec.op : "";
      if (op === "is_null") where.push(`"${column}" IS NULL`);
      else if (op === "not_null") where.push(`"${column}" IS NOT NULL`);
      else if (FILTER_OPS[op]) {
        where.push(`"${column}" ${FILTER_OPS[op]} ?`);
        binds.push(coerce(column, type, spec.value));
      } else {
        throw new ToolError(`filters.${column}: op must be one of ${Object.keys(FILTER_OPS).join("/")}/is_null/not_null`);
      }
    } else if (raw === null) {
      where.push(`"${column}" IS NULL`);
    } else {
      where.push(`"${column}" = ?`);
      binds.push(coerce(column, type, raw));
    }
  }
  // Soft-deleted rows stay hidden unless explicitly asked for, matching the app.
  if (
    table.columns.deleted_at &&
    args.include_deleted !== true &&
    !Object.prototype.hasOwnProperty.call(filters, "deleted_at")
  ) {
    where.push(`"deleted_at" IS NULL`);
  }
  let order = `"${table.pk}" DESC`;
  if (typeof args.order_by === "string" && args.order_by) {
    columnOf(table, name, args.order_by);
    const dir = args.order_dir === "asc" ? "ASC" : "DESC";
    order = `"${args.order_by}" ${dir}, "${table.pk}" ${dir}`;
  }
  const limit = intArg(args.limit, DEFAULT_LIMIT, 1, MAX_LIMIT, "limit");
  const offset = intArg(args.offset, 0, 0, MAX_OFFSET, "offset");
  const sql =
    `SELECT * FROM "${name}"` +
    (where.length ? ` WHERE ${where.join(" AND ")}` : "") +
    ` ORDER BY ${order} LIMIT ? OFFSET ?`;
  const { results } = await env.DB.prepare(sql)
    .bind(...binds, limit + 1, offset)
    .all<Record<string, unknown>>();
  const hasMore = results.length > limit;
  return {
    table: name,
    count: Math.min(results.length, limit),
    limit,
    offset,
    has_more: hasMore,
    records: hasMore ? results.slice(0, limit) : results,
  };
}

async function getRecord(env: Env, args: Json) {
  const { name, table } = tableOf(args);
  const id = idOf(args, table);
  const row = await env.DB.prepare(`SELECT * FROM "${name}" WHERE "${table.pk}" = ?`)
    .bind(id)
    .first<Record<string, unknown>>();
  if (!row) throw new ToolError(`no ${name} record with ${table.pk}=${String(id)}`);
  return { table: name, record: row };
}

/** Values for create/update: registry columns only, pk never writable. */
function writableValues(
  table: PickleTable,
  tableName: string,
  rawValues: unknown,
  mode: "create" | "update"
): { columns: string[]; binds: Bind[] } {
  const values = asObject(rawValues, "values");
  const columns: string[] = [];
  const binds: Bind[] = [];
  for (const [column, value] of Object.entries(values)) {
    const type = columnOf(table, tableName, column);
    // Autoincrement id is never client-set, and a pk never changes on
    // update. Natural-key pks (app_settings.key,
    // trading_risk_limits.account_id) must be supplied on create.
    if (column === table.pk && (mode === "update" || table.pk === "id")) {
      throw new ToolError(`${tableName}.${column} is the primary key and cannot be set`);
    }
    columns.push(column);
    binds.push(coerce(column, type, value));
  }
  return { columns, binds };
}

async function createRecord(env: Env, args: Json, tz: string) {
  const { name, table } = tableOf(args);
  const { columns, binds } = writableValues(table, name, args.values, "create");
  // Server-filled bookkeeping, only when the table has the column and the
  // caller did not supply it (same values the app writes itself).
  const fill: Record<string, string> = {
    created_at: nowIso(),
    updated_at: nowIso(),
    timestamp: nowIso(),
    local_date: toLocalDate(new Date(), tz),
  };
  for (const [column, value] of Object.entries(fill)) {
    if (table.columns[column] && !columns.includes(column)) {
      columns.push(column);
      binds.push(value);
    }
  }
  const missing = table.required.filter((c) => !columns.includes(c));
  if (missing.length) {
    throw new ToolError(`missing required field(s) for ${name}: ${missing.join(", ")}`);
  }
  if (columns.length === 0) throw new ToolError("values must not be empty");
  const sql =
    `INSERT INTO "${name}" (${columns.map((c) => `"${c}"`).join(", ")})` +
    ` VALUES (${columns.map(() => "?").join(", ")})`;
  const result = await env.DB.prepare(sql).bind(...binds).run();
  const newId =
    table.pk === "id" ? Number(result.meta.last_row_id) : (args.values as Json)?.[table.pk];
  const row = await env.DB.prepare(`SELECT * FROM "${name}" WHERE "${table.pk}" = ?`)
    .bind(coerce(table.pk, table.columns[table.pk]!, newId))
    .first<Record<string, unknown>>();
  return { table: name, created: row, id: row?.[table.pk] ?? newId };
}

async function updateRecord(env: Env, args: Json) {
  const { name, table } = tableOf(args);
  const id = idOf(args, table);
  const { columns, binds } = writableValues(table, name, args.values, "update");
  if (columns.length === 0) throw new ToolError("values must not be empty");
  if (table.columns.updated_at && !columns.includes("updated_at")) {
    columns.push("updated_at");
    binds.push(nowIso());
  }
  const sql =
    `UPDATE "${name}" SET ${columns.map((c) => `"${c}" = ?`).join(", ")}` +
    ` WHERE "${table.pk}" = ?`;
  const result = await env.DB.prepare(sql).bind(...binds, id).run();
  if (Number(result.meta.changes) === 0) {
    throw new ToolError(`no ${name} record with ${table.pk}=${String(id)}`);
  }
  const row = await env.DB.prepare(`SELECT * FROM "${name}" WHERE "${table.pk}" = ?`)
    .bind(id)
    .first<Record<string, unknown>>();
  return { table: name, updated: row };
}

async function deleteRecord(env: Env, args: Json) {
  const { name, table } = tableOf(args);
  const id = idOf(args, table);
  if (args.confirm !== true) {
    throw new ToolError(
      "delete_record requires confirm:true. Ask Ashkan to confirm this exact deletion in chat first, then retry with confirm:true. Nothing was deleted."
    );
  }
  const row = await env.DB.prepare(`SELECT * FROM "${name}" WHERE "${table.pk}" = ?`)
    .bind(id)
    .first<Record<string, unknown>>();
  if (!row) throw new ToolError(`no ${name} record with ${table.pk}=${String(id)}`);
  await env.DB.prepare(`DELETE FROM "${name}" WHERE "${table.pk}" = ?`).bind(id).run();
  // The deleted snapshot is returned so the deletion can be undone by hand
  // (re-create with the same values) if it was a mistake.
  return { table: name, deleted_id: id, deleted_record: row };
}

const WEEKLY_DATE_COLUMNS = ["local_date", "entry_local_date", "exit_local_date", "week_start"];

async function weeklyFullData(env: Env, args: Json, tz: string) {
  const days = intArg(args.days, 7, 1, 30, "days");
  const toDate = toLocalDate(new Date(), tz);
  const fromDate = addDaysToLocalDate(toDate, -(days - 1));
  const CAP = 500;
  const data: Record<string, unknown[]> = {};
  const truncated: Record<string, boolean> = {};
  for (const [name, table] of Object.entries(PICKLE_TABLES)) {
    const dateColumn = WEEKLY_DATE_COLUMNS.find((c) => table.columns[c]);
    const deletedClause = table.columns.deleted_at ? ` AND "deleted_at" IS NULL` : "";
    const sql = dateColumn
      ? `SELECT * FROM "${name}" WHERE "${dateColumn}" BETWEEN ? AND ?${deletedClause} ORDER BY "${table.pk}" LIMIT ?`
      : `SELECT * FROM "${name}" WHERE 1=1${deletedClause} ORDER BY "${table.pk}" LIMIT ?`;
    const stmt = env.DB.prepare(sql);
    const { results } = await (dateColumn
      ? stmt.bind(fromDate, toDate, CAP + 1)
      : stmt.bind(CAP + 1)
    ).all<Record<string, unknown>>();
    if (results.length > CAP) {
      data[name] = results.slice(0, CAP);
      truncated[name] = true;
    } else {
      data[name] = results;
    }
  }
  return {
    timezone: tz,
    from_date: fromDate,
    to_date: toDate,
    days_count: days,
    row_cap_per_table: CAP,
    truncated,
    counts: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.length])),
    data,
  };
}

// --- tool catalog --------------------------------------------------------------

const tableArg = {
  type: "string",
  description: "Table name from list_modules/describe_schema (allowlist only).",
};

export const PICKLE_TOOLS = [
  {
    name: "list_modules",
    description:
      "List the My Life modules and tables Pickle can access (sleep, meals, emotion, tasks, workouts, gym, activity, wellness/pills, finance, trading, settings). Start here.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "describe_schema",
    description:
      "Columns, types, primary key and required-on-create fields. With no table argument, describes every allowed table.",
    inputSchema: {
      type: "object",
      properties: { table: tableArg },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "query_records",
    description:
      "Query records from one table. filters: column -> value (equality), array (IN), null (IS NULL), or {op: eq|ne|gt|gte|lt|lte|like|is_null|not_null, value}. Soft-deleted rows are hidden unless include_deleted:true. limit max 200.",
    inputSchema: {
      type: "object",
      properties: {
        table: tableArg,
        filters: { type: "object", additionalProperties: true },
        order_by: { type: "string" },
        order_dir: { type: "string", enum: ["asc", "desc"] },
        limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT },
        offset: { type: "integer", minimum: 0 },
        include_deleted: { type: "boolean" },
      },
      required: ["table"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_record",
    description: "Fetch one record by primary key id.",
    inputSchema: {
      type: "object",
      properties: { table: tableArg, id: { type: ["integer", "string"] } },
      required: ["table", "id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "create_record",
    description:
      "Create one record. values: column -> scalar (objects/arrays allowed for *_json columns). created_at/updated_at/timestamp/local_date are filled by the server when omitted. Check describe_schema for required fields first.",
    inputSchema: {
      type: "object",
      properties: {
        table: tableArg,
        values: { type: "object", additionalProperties: true },
      },
      required: ["table", "values"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "update_record",
    description:
      "Update fields of one record by id. Only the given columns change; updated_at is refreshed automatically.",
    inputSchema: {
      type: "object",
      properties: {
        table: tableArg,
        id: { type: ["integer", "string"] },
        values: { type: "object", additionalProperties: true },
      },
      required: ["table", "id", "values"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "delete_record",
    description:
      "Permanently delete ONE record by id. Requires confirm:true — only pass it after Ashkan explicitly confirms this exact deletion in chat. Returns the deleted snapshot. Child rows may cascade-delete (e.g. workout exercises).",
    inputSchema: {
      type: "object",
      properties: {
        table: tableArg,
        id: { type: ["integer", "string"] },
        confirm: { type: "boolean", description: "Must be true, after Ashkan confirms in chat." },
      },
      required: ["table", "id", "confirm"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: "today_summary",
    description: "Today's My Life summary (tasks, last sleep/meal, active workout, finance, trades).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "weekly_full_data",
    description:
      "Full raw rows for the last N days (1-30, default 7) across all allowed tables, capped at 500 rows per table. Tables without a date column return their current rows.",
    inputSchema: {
      type: "object",
      properties: { days: { type: "integer", minimum: 1, maximum: 30 } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
] as const;

async function callTool(env: Env, name: string, args: Json): Promise<unknown> {
  switch (name) {
    case "list_modules":
      return listModules();
    case "describe_schema":
      return describeSchema(args);
    case "query_records":
      return queryRecords(env, args);
    case "get_record":
      return getRecord(env, args);
    case "create_record":
      return createRecord(env, args, await resolveTimezone(env));
    case "update_record":
      return updateRecord(env, args);
    case "delete_record":
      return deleteRecord(env, args);
    case "today_summary":
      return getTodaySummary(env, await resolveTimezone(env));
    case "weekly_full_data":
      return weeklyFullData(env, args, await resolveTimezone(env));
    default:
      throw new ToolError(`unknown tool: ${name}`);
  }
}

// --- JSON-RPC / MCP plumbing ---------------------------------------------------

function rpcResult(id: unknown, result: unknown): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function rpcError(id: unknown, code: number, message: string, status = 200): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }),
    { status, headers: { "Content-Type": "application/json; charset=utf-8" } }
  );
}

export async function handlePickleMcpRequest(
  request: Request,
  env: Env,
  ctx?: ExecutionContext
): Promise<Response> {
  if (request.method !== "POST") {
    return rpcError(null, -32000, "Method not allowed: POST JSON-RPC to /mcp", 405);
  }
  const authFailure = requirePickleAuth(request, env);
  if (authFailure) {
    return new Response(
      JSON.stringify({ ok: false, error: authFailure.error }),
      { status: authFailure.status, headers: { "Content-Type": "application/json; charset=utf-8" } }
    );
  }

  let message: unknown;
  try {
    message = await request.json();
  } catch {
    return rpcError(null, -32700, "Parse error");
  }
  if (typeof message !== "object" || message === null || Array.isArray(message)) {
    return rpcError(null, -32600, "Invalid Request: one JSON-RPC object expected (no batches)");
  }
  const rpc = message as Json;
  const isNotification = rpc.id === undefined || rpc.id === null;
  const method = typeof rpc.method === "string" ? rpc.method : "";
  const params = asObject(rpc.params, "params");

  if (isNotification) {
    // notifications/initialized and friends: acknowledged, never answered.
    return new Response(null, { status: 202 });
  }
  const id = rpc.id;

  switch (method) {
    case "initialize": {
      const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      return rpcResult(id, {
        protocolVersion: SUPPORTED_PROTOCOLS.includes(requested) ? requested : "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "mylife-pickle", version: SERVER_VERSION },
        instructions:
          "My Life personal data for Ashkan. Start with list_modules and describe_schema. " +
          "You may read, create and update records across modules. delete_record permanently " +
          "deletes one record and requires confirm:true — only pass it after Ashkan explicitly " +
          "confirms that exact deletion in chat. Money columns ending _minor/_cents are minor units. " +
          "Dates: local_date is YYYY-MM-DD in Ashkan's timezone; timestamps are UTC ISO-8601.",
      });
    }
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: PICKLE_TOOLS });
    case "tools/call": {
      const name = typeof params.name === "string" ? params.name : "";
      let args: Json;
      try {
        args = asObject(params.arguments, "arguments");
      } catch (err) {
        return rpcError(id, -32602, err instanceof Error ? err.message : "Invalid params");
      }
      const tableName = typeof args.table === "string" ? args.table : null;
      const recordId =
        args.id === undefined || args.id === null ? null : String(args.id).slice(0, 64);
      try {
        const payload = await callTool(env, name, args);
        const audit = auditPickle(env, name || "(missing)", tableName, recordId, "ok");
        if (ctx) ctx.waitUntil(audit);
        else await audit;
        return rpcResult(id, {
          content: [{ type: "text", text: JSON.stringify(payload) }],
          structuredContent: payload,
          isError: false,
        });
      } catch (err) {
        const audit = auditPickle(env, name || "(missing)", tableName, recordId, "error");
        if (ctx) ctx.waitUntil(audit);
        else await audit;
        // Tool-level failures are MCP results with isError, not protocol
        // errors, so the client model can read and correct them. Internal
        // details (SQL text, stack) are never included.
        const text =
          err instanceof ToolError
            ? err.message
            : "internal error while running the tool (a pending DB migration is a common cause)";
        return rpcResult(id, {
          content: [{ type: "text", text }],
          isError: true,
        });
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method || "(missing)"}`);
  }
}
