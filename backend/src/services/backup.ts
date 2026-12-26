import type { Env } from "../types.ts";
import { escapeHtml, sendTelegramMessage } from "../lib/telegram.ts";
import { formatTehranTimestamp, nowIso, toLocalDate } from "../lib/time.ts";
import { resolveTimezone } from "../lib/settings.ts";
import { errorFields, logEvent } from "../lib/log.ts";
import { AppError } from "../lib/errors.ts";
import { generateTradesCsv } from "../routes/trading.ts";

/**
 * Backup coverage (BE-04): EVERY user table discovered dynamically from
 * sqlite_master, so new tables (app_lists, activity_logs, wellness_logs,
 * trading_journal_entries, sleep_dreams, sleep_awakenings, app_settings,
 * schema_migrations, backup_runs, ...) are included automatically.
 * Excluded: idempotency_keys — transient request claims whose stored
 * responses are reproducible and must not be replayed after a restore.
 * Internal tables are also skipped: SQLite-internal (sqlite_sequence etc.)
 * and Cloudflare D1-internal (_cf_KV etc.). Reading _cf_KV is prohibited
 * (D1_ERROR: access to _cf_KV.key is prohibited: SQLITE_AUTH) and it holds
 * no user data, so it must never enter the backup enumeration.
 */
export const BACKUP_EXCLUDED_TABLES = ["idempotency_keys"] as const;

/** Internal table prefixes that must never be backed up or restored. */
export const BACKUP_INTERNAL_PREFIXES = ["sqlite_", "_cf_"] as const;

export function isBackupTable(name: string): boolean {
  if ((BACKUP_EXCLUDED_TABLES as readonly string[]).includes(name)) return false;
  return !BACKUP_INTERNAL_PREFIXES.some((prefix) => name.startsWith(prefix));
}

export async function listBackupTables(env: Env): Promise<string[]> {
  const res = await env.DB.prepare(
    `SELECT name FROM sqlite_master
     WHERE type = 'table'
       AND name NOT LIKE 'sqlite_%'
       AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'
     ORDER BY name ASC`
  ).all<{ name: string }>();
  // Defense in depth: filter in code too, in case LIKE semantics differ.
  return res.results.map((r) => r.name).filter(isBackupTable);
}

/** Full table dump in ONE statement per table (C4): paginating at 500
 *  rows burned the free-plan D1 statement budget as data grew. The whole
 *  dump is held in memory anyway for serialization. */
async function fetchAllRows(env: Env, tableName: string): Promise<Record<string, unknown>[]> {
  const res = await env.DB.prepare(`SELECT * FROM "${tableName}" ORDER BY rowid ASC`)
    .all<Record<string, unknown>>();
  return res.results;
}

/** gzip a text payload (Workers CompressionStream; Node 18+ too). */
export async function gzipText(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

export interface FullBackupDump {
  version: 1;
  exported_at: string;
  tables: Record<string, Record<string, unknown>[]>;
}

/** Complete JSON dump of all backup tables; input for restoreFromBackupDump. */
export async function buildFullBackupDump(env: Env): Promise<FullBackupDump> {
  const tables: FullBackupDump["tables"] = {};
  for (const table of await listBackupTables(env)) {
    tables[table] = await fetchAllRows(env, table);
  }
  return { version: 1, exported_at: nowIso(), tables };
}

/**
 * Restore a full backup dump into the CURRENT database: deletes existing
 * rows of every table present in the dump and re-inserts the dumped rows,
 * in FK-safe order, chunked into DB.batch transactions.
 *
 * Deliberately NOT exposed as an HTTP endpoint (destructive). Intended for
 * a local/test database or a manual recovery script after a fresh backup.
 * Tables in the dump that do not exist here (or are excluded) are skipped
 * and reported; columns are intersected with the live schema.
 */
const RESTORE_INSERT_ORDER = [
  "schema_migrations",
  "app_settings",
  "app_lists",
  "trading_accounts",
  "trading_variables",
  "daily_tasks",
  "sleep_logs",
  "sleep_dreams",
  "sleep_awakenings",
  "meal_logs",
  "workout_sessions",
  "workout_exercises",
  "trades",
  "trade_exits",
  "trade_checkins",
  "trading_transfers",
  "trading_journal_entries",
  "finance_logs",
  "activity_logs",
  "wellness_logs",
  "ai_reports",
  "muse_api_log",
  "backup_runs",
];

export async function restoreFromBackupDump(
  env: Env,
  dump: FullBackupDump
): Promise<{ restored: Record<string, number>; skipped: string[] }> {
  if (!dump || dump.version !== 1 || typeof dump.tables !== "object" || dump.tables === null) {
    throw new AppError("فایل بکاپ معتبر نیست", 400, "INVALID_BACKUP");
  }
  const existing = new Set(await listBackupTables(env));
  const present = Object.keys(dump.tables);
  const skipped = present.filter((t) => !existing.has(t));
  const ordered = [
    ...RESTORE_INSERT_ORDER.filter((t) => present.includes(t) && existing.has(t)),
    ...present
      .filter((t) => existing.has(t) && !RESTORE_INSERT_ORDER.includes(t))
      .sort(),
  ];

  // Column lists from the live schema (dump may predate a column).
  const columnsByTable = new Map<string, string[]>();
  for (const table of ordered) {
    try {
      const info = await env.DB.prepare(`PRAGMA table_info("${table}")`).all<{ name: string }>();
      columnsByTable.set(table, info.results.map((c) => c.name));
    } catch {
      // Fallback: union of keys present in the dumped rows.
      const keys = new Set<string>();
      for (const row of dump.tables[table] ?? []) {
        for (const k of Object.keys(row)) keys.add(k);
      }
      columnsByTable.set(table, [...keys]);
    }
  }

  // Validate the WHOLE dump and build every statement BEFORE deleting
  // anything: a malformed dump must fail with the database untouched.
  // Checks: tables are arrays, rows are plain objects, values are scalars
  // (string/finite number/null), and every NOT NULL column without a
  // default is present and non-null in each row.
  const notNullByTable = new Map<string, string[]>();
  for (const table of ordered) {
    try {
      const info = await env.DB.prepare(`PRAGMA table_info("${table}")`).all<{
        name: string;
        notnull: number;
        dflt_value: unknown;
        pk: number;
      }>();
      notNullByTable.set(
        table,
        info.results
          .filter((c) => c.notnull === 1 && c.dflt_value === null && c.pk === 0)
          .map((c) => c.name)
      );
    } catch {
      notNullByTable.set(table, []);
    }
  }
  const invalid = (why: string) => new AppError(`فایل بکاپ معتبر نیست: ${why}`, 400, "INVALID_BACKUP");
  const insertStmts: D1PreparedStatement[] = [];
  const restored: Record<string, number> = {};
  for (const table of ordered) {
    const cols = columnsByTable.get(table) ?? [];
    const rows = dump.tables[table];
    if (!Array.isArray(rows)) throw invalid(`جدول ${table} آرایه نیست`);
    let count = 0;
    for (const row of rows) {
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        throw invalid(`ردیف نامعتبر در ${table}`);
      }
      for (const [k, v] of Object.entries(row)) {
        if (v !== null && typeof v !== "string" && !(typeof v === "number" && Number.isFinite(v))) {
          throw invalid(`مقدار غیراسکالر در ${table}.${k}`);
        }
      }
      for (const req of notNullByTable.get(table) ?? []) {
        if (!(req in row) || row[req] === null || row[req] === undefined) {
          throw invalid(`ستون الزامی ${table}.${req} خالی است`);
        }
      }
      const useCols = cols.filter((c) => c in row);
      if (useCols.length === 0) continue;
      const ph = useCols.map(() => "?").join(", ");
      insertStmts.push(
        env.DB.prepare(
          `INSERT INTO "${table}" (${useCols.map((c) => `"${c}"`).join(", ")}) VALUES (${ph})`
        ).bind(...useCols.map((c) => row[c] ?? null))
      );
      count++;
    }
    restored[table] = count;
  }

  // Delete children before parents, then insert parents before children.
  // One DB.batch (transactional) when the whole restore fits a sane batch
  // size => all-or-nothing. Larger restores fall back to 50-statement
  // batches, but only after the full validation above.
  const allStmts = [
    ...[...ordered].reverse().map((t) => env.DB.prepare(`DELETE FROM "${t}"`)),
    ...insertStmts,
  ];
  const SINGLE_BATCH_MAX = 1000;
  if (allStmts.length <= SINGLE_BATCH_MAX) {
    if (allStmts.length > 0) await env.DB.batch(allStmts);
  } else {
    for (let i = 0; i < allStmts.length; i += 50) {
      await env.DB.batch(allStmts.slice(i, i + 50));
    }
  }

  logEvent("info", "backup_restore_completed", {
    tables: Object.keys(restored).length,
    rows: Object.values(restored).reduce((a, b) => a + b, 0),
    skipped,
  });
  return { restored, skipped };
}

export interface BackupResult {
  ok: boolean;
  runId: number;
  status: "ok" | "partial" | "failed" | "not_configured";
  r2Prefix: string;
  gdriveStatus: string;
  rowCounts: Record<string, number>;
  errorMessage: string;
}

export async function runFullBackup(
  env: Env,
  triggerSource: "cron" | "bot" | "api",
  notifyTelegram = true
): Promise<BackupResult> {
  const tz = await resolveTimezone(env);
  const startedAt = nowIso();
  const localDate = toLocalDate(startedAt, tz);
  const stamp = formatTehranTimestamp(startedAt, tz).replace(/[ :]/g, "-");

  const runInsert = await env.DB.prepare(
    `INSERT INTO backup_runs (trigger_source, started_at, status) VALUES (?, ?, 'running')`
  )
    .bind(triggerSource, startedAt)
    .run();
  const runId = Number(runInsert.meta.last_row_id);

  const rowCounts: Record<string, number> = {};
  const files: { name: string; mimeType: string; content: string | Uint8Array }[] = [];
  let r2Prefix = "";
  let gdriveStatus = "skipped";
  const errors: string[] = [];

  try {
    // 1. ONE gzipped JSON dump of every table (C4) — the per-table CSVs
    //    (27 files, near the Apps Script 30-file cap) and the AI digest
    //    are gone. Restore: backend/scripts/restore-backup.mjs.
    //    Statement budget: 1 list + 1 per table + trades CSVs below.
    //    Cloudflare plan is FREE (Ashkan, 2026-12-26): designed within
    //    free-plan D1 limits (50 statements/invocation).
    const jsonTableParts: string[] = [];
    for (const table of await listBackupTables(env)) {
      const rows = await fetchAllRows(env, table);
      rowCounts[table] = rows.length;
      jsonTableParts.push(`${JSON.stringify(table)}:${JSON.stringify(rows)}`);
    }
    const dumpJson = `{"version":1,"exported_at":${JSON.stringify(startedAt)},"tables":{${jsonTableParts.join(",")}}}`;
    jsonTableParts.length = 0;
    files.push({
      name: `full_backup_${localDate}.json.gz`,
      mimeType: "application/gzip",
      content: await gzipText(dumpJson),
    });

    // 2. Dual trading CSVs (personal with psychology + external clean)
    const [personalTradesCsv, externalTradesCsv] = await Promise.all([
      generateTradesCsv(env, "personal"),
      generateTradesCsv(env, "external"),
    ]);
    rowCounts.trades = rowCounts.trades ?? 0;
    files.push({
      name: `trades_personal_${localDate}.csv`,
      mimeType: "text/csv;charset=utf-8",
      content: personalTradesCsv,
    });
    files.push({
      name: `trades_external_${localDate}.csv`,
      mimeType: "text/csv;charset=utf-8",
      content: externalTradesCsv,
    });

    // 4. Write to Cloudflare R2 (durable secondary backup)
    if (env.BACKUP_BUCKET) {
      r2Prefix = `backups/${localDate}/${stamp}`;
      try {
        await Promise.all(
          files.map((f) =>
            env.BACKUP_BUCKET!.put(`${r2Prefix}/${f.name}`, f.content, {
              httpMetadata: { contentType: f.mimeType },
            })
          )
        );
      } catch (r2Err) {
        logEvent("error", "backup_r2_failed", errorFields(r2Err));
        errors.push(`R2: ${r2Err instanceof Error ? r2Err.message : String(r2Err)}`);
      }
    }

    // 5. Push to Google Drive via hardened Apps Script Web App
    if (env.GDRIVE_WEBHOOK_URL && env.GDRIVE_BACKUP_SECRET) {
      try {
        // Blob parts: avoids materializing one extra full-payload string
        // copy on top of the per-file contents. Wire format is identical.
        const bodyParts: string[] = [
          `{"secret":${JSON.stringify(env.GDRIVE_BACKUP_SECRET)},"folder_date":${JSON.stringify(localDate)},"exported_at":${JSON.stringify(startedAt)},"mode":"daily_overwrite","files":[`,
        ];
        files.forEach((f, i) => {
          const wire = typeof f.content === "string"
            ? f
            : { name: f.name, mimeType: f.mimeType, encoding: "base64", content: bytesToBase64(f.content) };
          bodyParts.push((i > 0 ? "," : "") + JSON.stringify(wire));
        });
        bodyParts.push("]}");
        const res = await fetch(env.GDRIVE_WEBHOOK_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          redirect: "follow",
          body: new Blob(bodyParts, { type: "application/json" }),
        });

        const text = await res.text();
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        let parsed: { ok?: boolean; error?: string; saved?: number } | null = null;
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new Error("پاسخ Google Apps Script معتبر JSON نیست (ممکن است ریدایرکت لاگین باشد)");
        }
        if (!parsed?.ok) {
          throw new Error(parsed?.error || "Apps Script returned ok=false");
        }
        gdriveStatus = `ok (${parsed.saved ?? files.length} files)`;
      } catch (gdErr) {
        logEvent("error", "backup_gdrive_failed", errorFields(gdErr));
        gdriveStatus = "failed";
        errors.push(`GDrive: ${gdErr instanceof Error ? gdErr.message : String(gdErr)}`);
      }
    } else {
      gdriveStatus = "unconfigured";
    }

    const r2Configured = Boolean(env.BACKUP_BUCKET);
    const gdriveConfigured = Boolean(env.GDRIVE_WEBHOOK_URL && env.GDRIVE_BACKUP_SECRET);
    const r2Ok = r2Configured && Boolean(r2Prefix) && !errors.some((e) => e.startsWith("R2:"));
    const gdriveOk = gdriveStatus.startsWith("ok");
    if (!r2Configured && !gdriveConfigured) {
      errors.push("not_configured: no backup destination (R2 bucket or Google Drive webhook) is configured");
    }
    const status: "ok" | "partial" | "failed" | "not_configured" =
      !r2Configured && !gdriveConfigured
        ? "not_configured"
        : errors.length === 0
          ? "ok"
          : r2Ok || gdriveOk
            ? "partial"
            : "failed";

    const errorMessage = errors.join(" | ").slice(0, 1000);
    await env.DB.prepare(
      `UPDATE backup_runs
       SET finished_at = ?, status = ?, r2_prefix = ?, gdrive_status = ?, row_counts_json = ?, error_message = ?
       WHERE id = ?`
    )
      .bind(nowIso(), status, r2Prefix, gdriveStatus, JSON.stringify(rowCounts), errorMessage, runId)
      .run();

    if (notifyTelegram && env.BOT_TOKEN && env.ALLOWED_TELEGRAM_USER_ID) {
      const chatId = env.ALLOWED_TELEGRAM_USER_ID.split(",")[0]!.trim();
      const icon = status === "ok" ? "✅" : status === "partial" ? "⚠️" : "❌";
      const summary =
        `${icon} <b>بکاپ روزانه (${localDate})</b>\n` +
        `وضعیت: <code>${escapeHtml(status)}</code>\n` +
        `Google Drive: <code>${escapeHtml(gdriveStatus)}</code>\n` +
        (r2Prefix ? `R2: <code>${escapeHtml(r2Prefix)}</code>\n` : "") +
        `تریدها: ${rowCounts.trades ?? 0} | خواب: ${rowCounts.sleep_logs ?? 0} | غذا: ${rowCounts.meal_logs ?? 0} | تمرین: ${rowCounts.workout_sessions ?? 0} | مالی: ${rowCounts.finance_logs ?? 0}` +
        (errorMessage ? `\nخطا: ${escapeHtml(errorMessage)}` : "");
      await sendTelegramMessage(env.BOT_TOKEN, chatId, summary);
    }

    return { ok: status === "ok" || status === "partial", runId, status, r2Prefix, gdriveStatus, rowCounts, errorMessage };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await env.DB.prepare(
      "UPDATE backup_runs SET finished_at = ?, status = 'failed', error_message = ? WHERE id = ?"
    )
      .bind(nowIso(), msg.slice(0, 1000), runId)
      .run();

    if (notifyTelegram && env.BOT_TOKEN && env.ALLOWED_TELEGRAM_USER_ID) {
      const chatId = env.ALLOWED_TELEGRAM_USER_ID.split(",")[0]!.trim();
      await sendTelegramMessage(
        env.BOT_TOKEN,
        chatId,
        `❌ <b>بکاپ روزانه ناموفق بود</b>\nخطا: ${escapeHtml(msg.slice(0, 300))}`
      );
    }
    return {
      ok: false,
      runId,
      status: "failed",
      r2Prefix,
      gdriveStatus,
      rowCounts,
      errorMessage: msg,
    };
  }
}

export async function listBackupRuns(env: Env) {
  const res = await env.DB.prepare(
    "SELECT * FROM backup_runs ORDER BY started_at DESC LIMIT 20"
  ).all();
  return { ok: true, items: res.results };
}

/** GET /api/backups/status — last run, last success, destinations, coverage. */
export async function getBackupStatus(env: Env) {
  const [last, lastOk, tables] = await Promise.all([
    env.DB.prepare("SELECT * FROM backup_runs ORDER BY started_at DESC, id DESC LIMIT 1")
      .first<Record<string, unknown>>(),
    env.DB.prepare(
      "SELECT * FROM backup_runs WHERE status IN ('ok', 'partial') ORDER BY started_at DESC, id DESC LIMIT 1"
    ).first<Record<string, unknown>>(),
    listBackupTables(env),
  ]);
  return {
    ok: true,
    last_run: last ?? null,
    last_success: lastOk ?? null,
    destinations: {
      r2: Boolean(env.BACKUP_BUCKET),
      gdrive: Boolean(env.GDRIVE_WEBHOOK_URL && env.GDRIVE_BACKUP_SECRET),
    },
    tables_included: tables,
    tables_excluded: [...BACKUP_EXCLUDED_TABLES],
  };
}
