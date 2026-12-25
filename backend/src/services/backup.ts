import type { Env } from "../types";
import { buildCsvFromObjects } from "../lib/csv";
import { sendTelegramMessage } from "../lib/telegram";
import { addDaysToLocalDate, formatTehranTimestamp, nowIso, toLocalDate } from "../lib/time";
import { buildAiDailyDigest } from "../routes/analytics";
import { generateTradesCsv } from "../routes/trading";

const BACKUP_TABLES = [
  "daily_tasks",
  "sleep_logs",
  "meal_logs",
  "workout_sessions",
  "workout_exercises",
  "trading_accounts",
  "trading_variables",
  "trading_transfers",
  "trades",
  "trade_exits",
  "trade_checkins",
  "finance_logs",
  "ai_reports",
  "backup_runs",
  "app_settings",
] as const;

/**
 * Full paginated table dump — zero LIMIT truncation!
 */
async function fetchAllRows(env: Env, tableName: string): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  const pageSize = 500;
  let offset = 0;
  while (true) {
    const res = await env.DB.prepare(`SELECT * FROM ${tableName} ORDER BY id ASC LIMIT ? OFFSET ?`)
      .bind(pageSize, offset)
      .all<Record<string, unknown>>();
    rows.push(...res.results);
    if (res.results.length < pageSize) break;
    offset += pageSize;
  }
  return rows;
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
  const tz = env.TIMEZONE || "Asia/Tehran";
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
  const files: { name: string; mimeType: string; content: string }[] = [];
  let r2Prefix = "";
  let gdriveStatus = "skipped";
  const errors: string[] = [];

  try {
    // 1. Export every raw table to UTF-8 BOM CSV
    for (const table of BACKUP_TABLES) {
      const rows = await fetchAllRows(env, table);
      rowCounts[table] = rows.length;
      files.push({
        name: `${table}_${localDate}.csv`,
        mimeType: "text/csv;charset=utf-8",
        content: buildCsvFromObjects(rows, true),
      });
    }

    // 2. Dual trading CSVs (personal with psychology + external clean)
    const [personalTradesCsv, externalTradesCsv] = await Promise.all([
      generateTradesCsv(env, "personal"),
      generateTradesCsv(env, "external"),
    ]);
    const tradeCountRow = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM trades WHERE deleted_at IS NULL"
    ).first<{ cnt: number }>();
    rowCounts.trades = Number(tradeCountRow?.cnt ?? 0);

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

    // 3. AI-ready daily digest (last 90 days)
    const digest = await buildAiDailyDigest(env, addDaysToLocalDate(localDate, -89), localDate);
    files.push({
      name: `ai_daily_digest_${localDate}.json`,
      mimeType: "application/json;charset=utf-8",
      content: JSON.stringify(digest, null, 2),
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
        console.error("R2 backup error:", r2Err);
        errors.push(`R2: ${r2Err instanceof Error ? r2Err.message : String(r2Err)}`);
      }
    }

    // 5. Push to Google Drive via hardened Apps Script Web App
    if (env.GDRIVE_WEBHOOK_URL && env.GDRIVE_BACKUP_SECRET) {
      try {
        const res = await fetch(env.GDRIVE_WEBHOOK_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          redirect: "follow",
          body: JSON.stringify({
            secret: env.GDRIVE_BACKUP_SECRET,
            folder_date: localDate,
            exported_at: startedAt,
            mode: "daily_overwrite",
            files,
          }),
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
        console.error("GDrive backup error:", gdErr);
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
        `وضعیت: <code>${status}</code>\n` +
        `Google Drive: <code>${gdriveStatus}</code>\n` +
        (r2Prefix ? `R2: <code>${r2Prefix}</code>\n` : "") +
        `تریدها: ${rowCounts.trades} | خواب: ${rowCounts.sleep_logs} | غذا: ${rowCounts.meal_logs} | تمرین: ${rowCounts.workout_sessions} | مالی: ${rowCounts.finance_logs}` +
        (errorMessage ? `\nخطا: ${errorMessage}` : "");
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
        `❌ <b>بکاپ روزانه ناموفق بود</b>\nخطا: ${msg.slice(0, 300)}`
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
