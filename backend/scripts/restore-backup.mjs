#!/usr/bin/env node
/**
 * Restore a My Life full backup (Phase 12, Claude review C4).
 *
 * Reads full_backup_YYYY-MM-DD.json.gz (or plain .json), validates it,
 * and writes a restore.sql that deletes + re-inserts every table in
 * FK-safe order. Optionally applies it with wrangler.
 *
 * Usage (from backend/):
 *   node scripts/restore-backup.mjs <backup.json.gz>              # only write restore.sql
 *   node scripts/restore-backup.mjs <backup.json.gz> --local      # apply to LOCAL D1 (practice!)
 *   node scripts/restore-backup.mjs <backup.json.gz> --remote     # apply to PRODUCTION D1
 *
 * Practice monthly on --local. Before --remote, take a fresh backup
 * (bot /backup) — restore replaces current rows of every dumped table.
 * Large restores are NOT one atomic transaction in D1; the generated SQL
 * is applied statement by statement by wrangler.
 *
 * Cloudflare plan is FREE (Ashkan, 2026-12-26); the backup is designed
 * within free-plan D1 statement limits.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const INSERT_ORDER = [
  "schema_migrations", "app_settings", "app_lists", "trading_accounts",
  "trading_variables", "daily_tasks", "sleep_logs", "sleep_dreams",
  "sleep_awakenings", "meal_logs", "workout_sessions", "workout_exercises",
  "trades", "trade_exits", "trade_checkins", "trading_transfers",
  "trading_journal_entries", "finance_logs", "activity_logs",
  "wellness_logs", "ai_reports", "muse_api_log", "backup_runs",
];
const EXCLUDED = new Set(["idempotency_keys"]);
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function parseBackup(buffer, filename = "") {
  const text = filename.endsWith(".gz") || (buffer[0] === 0x1f && buffer[1] === 0x8b)
    ? gunzipSync(buffer).toString("utf8")
    : buffer.toString("utf8");
  const dump = JSON.parse(text);
  if (!dump || dump.version !== 1 || typeof dump.tables !== "object" || dump.tables === null) {
    throw new Error("Invalid backup: expected {version:1, tables:{...}}");
  }
  return dump;
}

function sqlValue(v) {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error("Non-finite number in backup");
    return String(v);
  }
  if (typeof v === "string") return `'${v.replace(/'/g, "''")}'`;
  throw new Error(`Non-scalar value in backup: ${typeof v}`);
}

export function buildRestoreSql(dump) {
  const present = Object.keys(dump.tables).filter(
    (t) => IDENT.test(t) && !EXCLUDED.has(t) && !t.startsWith("sqlite_") && !t.startsWith("_cf_")
  );
  const ordered = [
    ...INSERT_ORDER.filter((t) => present.includes(t)),
    ...present.filter((t) => !INSERT_ORDER.includes(t)).sort(),
  ];
  // Validate everything before emitting any DELETE.
  for (const table of ordered) {
    const rows = dump.tables[table];
    if (!Array.isArray(rows)) throw new Error(`Table ${table} is not an array`);
    for (const row of rows) {
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        throw new Error(`Invalid row in ${table}`);
      }
      for (const [k, v] of Object.entries(row)) {
        if (!IDENT.test(k)) throw new Error(`Invalid column ${table}.${k}`);
        sqlValue(v); // throws on non-scalar
      }
    }
  }
  const lines = [
    `-- My Life restore generated ${new Date().toISOString()}`,
    `-- Source exported_at: ${dump.exported_at ?? "unknown"}`,
    "PRAGMA foreign_keys=OFF;",
  ];
  for (const table of [...ordered].reverse()) lines.push(`DELETE FROM "${table}";`);
  const counts = {};
  for (const table of ordered) {
    const rows = dump.tables[table];
    counts[table] = rows.length;
    for (const row of rows) {
      const cols = Object.keys(row);
      if (cols.length === 0) continue;
      lines.push(
        `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(", ")}) VALUES (${cols.map((c) => sqlValue(row[c])).join(", ")});`
      );
    }
  }
  lines.push("PRAGMA foreign_keys=ON;");
  return { sql: lines.join("\n") + "\n", counts };
}

function main() {
  const [file, flag] = process.argv.slice(2);
  if (!file) {
    console.error("Usage: node scripts/restore-backup.mjs <backup.json.gz> [--local|--remote]");
    process.exit(2);
  }
  const dump = parseBackup(readFileSync(file), file);
  const { sql, counts } = buildRestoreSql(dump);
  writeFileSync("restore.sql", sql);
  console.log("Wrote restore.sql. Rows per table:", counts);
  if (flag === "--local" || flag === "--remote") {
    const wrangler = process.platform === "win32" ? "npx.cmd" : "npx";
    const args = ["wrangler", "d1", "execute", "life_tracker_db", flag, "--file=./restore.sql"];
    console.log(`Applying to ${flag} D1: ${wrangler} ${args.join(" ")}`);
    const res = spawnSync(wrangler, args, { stdio: "inherit" });
    process.exit(res.status ?? 1);
  }
  console.log("Not applied. Re-run with --local (practice) or --remote (production).");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
