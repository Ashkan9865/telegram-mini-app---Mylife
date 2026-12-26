import type { Env } from "../types.ts";
import { isAllowedTelegramUser, verifyWebhookSecret } from "../lib/auth.ts";
import { escapeHtml, sendTelegramDocument, sendTelegramMessage } from "../lib/telegram.ts";
import { toLocalDate } from "../lib/time.ts";
import { resolveTimezone } from "../lib/settings.ts";
import { errorFields, logEvent } from "../lib/log.ts";
import { getTodaySummary } from "../routes/analytics.ts";
import { generateTradesCsv } from "../routes/trading.ts";
import { runAiAnalysis } from "../services/ai.ts";
import { runFullBackup } from "../services/backup.ts";
import { buildWeeklyReport, collectDueReminders } from "../services/reminders.ts";

interface TelegramUpdate {
  message?: {
    chat?: { id?: number; type?: string };
    from?: { id?: number };
    text?: string;
  };
}

export async function handleBotWebhook(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  // Verify Telegram webhook secret token
  if (!verifyWebhookSecret(request, env)) {
    return Response.json({ ok: false, error: "Forbidden", code: "FORBIDDEN" }, { status: 403 });
  }

  let update: TelegramUpdate;
  try {
    update = (await request.json()) as TelegramUpdate;
  } catch {
    return Response.json({ ok: false, error: "Bad Request", code: "INVALID_JSON" }, { status: 400 });
  }

  const msg = update.message;
  const fromId = msg?.from?.id;
  const chatId = msg?.chat?.id;
  const text = msg?.text?.trim() ?? "";

  if (!msg || !chatId || !text) {
    return new Response("ok");
  }

  // Strictly single-user allowlist
  if (!isAllowedTelegramUser(fromId, env)) {
    logEvent("warn", "bot_unauthorized_access", { from_id: fromId ?? null });
    return new Response("ok");
  }

  const tz = await resolveTimezone(env);
  const command = (text.split(/\s+/)[0]?.toLowerCase() ?? "").split("@")[0] ?? "";

  // Personal data must never be sent to a group/channel: private chats only.
  if (msg.chat?.type !== "private") {
    if (command.startsWith("/")) {
      await sendTelegramMessage(
        env.BOT_TOKEN,
        chatId,
        "🔒 این ربات فقط در چت خصوصی کار می‌کند. لطفاً دستور را در پیام خصوصی بفرست."
      );
    }
    return new Response("ok");
  }

  try {
  if (command === "/start" || command === "/help") {
    await sendTelegramMessage(
      env.BOT_TOKEN,
      chatId,
      "سلام! به <b>مرکز کنترل زندگی و ترید</b> خوش اومدی.\n\n" +
        "از دکمه Menu پایین برای باز کردن مینی‌اپ استفاده کن.\n\n" +
        "دستورات سریع:\n" +
        "/status — خلاصه امروز\n" +
        "/weekly — گزارش هفتگی\n" +
        "/reminders — یادآوری‌های امروز\n" +
        "/backup — اجرای دستی بکاپ CSV + AI Digest\n" +
        "/ai — تحلیل هوشمند ۱۴ روز اخیر با Gemini\n" +
        "/export_personal — دریافت CSV کامل تریدها (با احساسات)\n" +
        "/export_trade — دریافت CSV تمیز تریدها (مناسب کارفرما)"
    );
  } else if (command === "/ai") {
    await sendTelegramMessage(env.BOT_TOKEN, chatId, "🧠 در حال تحلیل الگوهای ۱۴ روز اخیر...");
    ctx.waitUntil(
      runAiAnalysis(env, 14, "overview", tz)
        .then(async ({ report }) => {
          const actionsText = report.action_plan
            .slice(0, 3)
            .map((a) => `• <b>${escapeHtml(a.title)}</b>: ${escapeHtml(a.reason)}`)
            .join("\n");
          await sendTelegramMessage(
            env.BOT_TOKEN,
            chatId,
            `🧠 <b>${escapeHtml(report.headline)}</b>\n\n${escapeHtml(report.summary_fa)}` +
              (actionsText ? `\n\n<b>اقدام‌های پیشنهادی:</b>\n${actionsText}` : "") +
              (report.confidence_note ? `\n\n<i>${escapeHtml(report.confidence_note)}</i>` : "")
          );
        })
        .catch(async (err) => {
          await sendTelegramMessage(
            env.BOT_TOKEN,
            chatId,
            `❌ خطا در تحلیل AI: ${escapeHtml(err instanceof Error ? err.message : String(err))}`
          );
        })
    );
  } else if (command === "/status") {
    const s = await getTodaySummary(env, tz);
    await sendTelegramMessage(
      env.BOT_TOKEN,
      chatId,
      `📊 <b>خلاصه امروز (${s.today})</b>\n` +
        `تسک‌ها: ${s.tasks.done}/${s.tasks.total} (مهم باقی‌مانده: ${s.tasks.high_pending})\n` +
        `تریدهای امروز: ${s.trades_today.total} | PnL: <code>${s.trades_today.net_pnl_usdt} USDT</code> | باز: ${s.trades_today.open_count}\n` +
        `جلسه تمرین فعال: ${s.active_workout ? "بله 🏋️" : "خیر"}`
    );
  } else if (command === "/weekly") {
    await sendTelegramMessage(env.BOT_TOKEN, chatId, await buildWeeklyReport(env, tz));
  } else if (command === "/reminders") {
    const due = await collectDueReminders(env, tz);
    await sendTelegramMessage(
      env.BOT_TOKEN,
      chatId,
      due.length
        ? due.map((r) => r.text).join("\n\n")
        : "✅ یادآوری سررسیدی برای الان نیست."
    );
  } else if (command === "/backup") {
    await sendTelegramMessage(env.BOT_TOKEN, chatId, "⏳ در حال تهیه بکاپ CSV و ارسال...");
    ctx.waitUntil(
      runFullBackup(env, "bot", true).catch(async (err) => {
        logEvent("error", "bot_backup_failed", errorFields(err));
        await sendTelegramMessage(
          env.BOT_TOKEN,
          chatId,
          `❌ خطا در بکاپ: ${escapeHtml(err instanceof Error ? err.message : String(err))}`
        );
      })
    );
  } else if (command === "/export_personal") {
    const csv = await generateTradesCsv(env, "personal");
    const date = toLocalDate(new Date(), tz);
    await sendTelegramDocument(
      env.BOT_TOKEN,
      chatId,
      `trades_personal_${date}.csv`,
      csv,
      "text/csv;charset=utf-8",
      "خروجی کامل تریدها (شامل احساسات و یادداشت‌های شخصی)"
    );
  } else if (command === "/export_trade") {
    const csv = await generateTradesCsv(env, "external");
    const date = toLocalDate(new Date(), tz);
    await sendTelegramDocument(
      env.BOT_TOKEN,
      chatId,
      `trades_clean_${date}.csv`,
      csv,
      "text/csv;charset=utf-8",
      "خروجی تمیز عملکرد تریدها (بدون داده‌های شخصی/احساسی)"
    );
  }
  } catch (err) {
    // A failed command (CSV export, status, ...) must answer the user and
    // never surface as an unhandled webhook 500.
    logEvent("error", "bot_command_failed", { command, ...errorFields(err) });
    await sendTelegramMessage(
      env.BOT_TOKEN,
      chatId,
      `❌ خطا در اجرای دستور: ${escapeHtml(err instanceof Error ? err.message : String(err))}`
    ).catch(() => undefined);
  }

  return new Response("ok");
}
