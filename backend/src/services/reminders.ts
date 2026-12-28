import type { Env } from "../types.ts";
import { parseJsonSafe } from "../lib/errors.ts";
import {
  localMinutesOfDay,
  readPhase13Settings,
  weekdayOf,
} from "../lib/phase13.ts";
import { resolveTimezone } from "../lib/settings.ts";
import { escapeHtml, sendTelegramMessage } from "../lib/telegram.ts";
import { addDaysToLocalDate, nowIso, toLocalDate } from "../lib/time.ts";
import { round } from "../lib/tradeMath.ts";
import { medicationItems } from "../routes/phase13.ts";
import { materializeRecurringFinance } from "../routes/finance13.ts";

/**
 * Bot reminders + weekly report (phase 13).
 * A 15-minute cron calls runBotReminders; each reminder fires when its local
 * scheduled time fell in the last 15 minutes, and a dedup map in
 * app_settings ('reminder_sent') guarantees once-per-day delivery even
 * if the cron overlaps. Messages go to the allowed user's private chat
 * (Telegram private chat id == user id).
 */

export interface DueReminder {
  key: string;
  text: string;
}

function clockToMinutes(clock: string): number {
  const [h, m] = clock.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** True when `clock` (HH:MM local) is within the last `windowMin`. */
export function isDue(clock: string, nowMinutes: number, windowMin = 15): boolean {
  const diff = nowMinutes - clockToMinutes(clock);
  return diff >= 0 && diff < windowMin;
}

export async function collectDueReminders(
  env: Env,
  tz: string,
  now = new Date()
): Promise<DueReminder[]> {
  const settings = await readPhase13Settings(env);
  if (!settings.reminders.enabled) return [];
  const today = toLocalDate(now, tz);
  const nowMin = localMinutesOfDay(now.toISOString(), tz);
  const out: DueReminder[] = [];

  const [tasks, meds, takenToday] = await Promise.all([
    env.DB.prepare(
      `SELECT id, title, due_time, local_date, priority FROM daily_tasks
       WHERE deleted_at IS NULL AND is_template = 0 AND is_done = 0
         AND local_date <= ?
       ORDER BY local_date ASC LIMIT 50`
    )
      .bind(today)
      .all<Record<string, unknown>>(),
    settings.reminders.medication ? medicationItems(env) : Promise.resolve([]),
    env.DB.prepare(
      `SELECT kind, name, scheduled_time FROM wellness_logs
       WHERE deleted_at IS NULL AND status = 'taken' AND local_date = ?`
    )
      .bind(today)
      .all<Record<string, unknown>>(),
  ]);

  if (settings.reminders.task_due) {
    for (const t of tasks.results) {
      if (
        t.local_date === today &&
        t.due_time &&
        isDue(String(t.due_time), nowMin)
      ) {
        out.push({
          key: `task:${t.id}:${today}`,
          text: `⏰ <b>تسک:</b> ${escapeHtml(String(t.title))} (ساعت ${escapeHtml(String(t.due_time))})`,
        });
      }
    }
    const overdue = tasks.results.filter((t) => String(t.local_date) < today);
    if (
      overdue.length &&
      settings.reminders.overdue_time &&
      isDue(settings.reminders.overdue_time, nowMin)
    ) {
      const lines = overdue
        .slice(0, 8)
        .map((t) => `• ${escapeHtml(String(t.title))} (${t.local_date})`)
        .join("\n");
      out.push({
        key: `overdue:${today}`,
        text: `📌 <b>${overdue.length} تسک عقب‌افتاده:</b>\n${lines}`,
      });
    }
  }

  for (const med of meds) {
    if (!med.reminder_enabled) continue;
    if (med.weekdays.length && !med.weekdays.includes(weekdayOf(today))) continue;
    // Unscheduled taken doses cover the earliest scheduled times first.
    let unscheduledTaken = takenToday.results.filter(
      (l) => l.kind === med.kind && l.name === med.name && !l.scheduled_time
    ).length;
    for (const time of med.times) {
      const coveredByUnscheduled = unscheduledTaken > 0;
      if (coveredByUnscheduled) unscheduledTaken--;
      const dueAt = clockToMinutes(time) - (med.reminder_minutes_before || 0);
      const diff = nowMin - dueAt;
      if (!(diff >= 0 && diff < 15)) continue;
      const already =
        coveredByUnscheduled ||
        takenToday.results.some(
          (l) =>
            l.kind === med.kind && l.name === med.name && l.scheduled_time === time
        );
      if (already) continue;
      out.push({
        key: `med:${med.kind}:${med.name}:${time}:${today}`,
        text:
          `💊 <b>${escapeHtml(med.name)}</b> — ساعت ${time}` +
          (med.dose ? ` (دوز: ${med.dose}${med.unit ? ` ${escapeHtml(med.unit)}` : ""})` : "") +
          (med.low_stock ? `\n⚠️ موجودی کم است: ${med.inventory_count}` : ""),
      });
    }
    if (
      med.low_stock &&
      settings.reminders.overdue_time &&
      isDue(settings.reminders.overdue_time, nowMin)
    ) {
      out.push({
        key: `lowstock:${med.kind}:${med.name}:${today}`,
        text: `⚠️ موجودی <b>${escapeHtml(med.name)}</b> کم است: ${med.inventory_count}`,
      });
    }
  }

  if (settings.reminders.sleep_time && isDue(settings.reminders.sleep_time, nowMin)) {
    out.push({
      key: `sleep:${today}`,
      text: "🌙 وقت خوابه؛ ثبت قبل از خواب رو فراموش نکن.",
    });
  }

  // Phase 16: check-in reminders (pre/post sleep, pre/post each meal),
  // each slot its own time + on/off; skipped when already logged today.
  const checkins = settings.reminders.checkins;
  const dueSlots = (Object.entries(checkins) as [string, { enabled: boolean; time: string }][])
    .filter(([, v]) => v.enabled && isDue(v.time, nowMin));
  if (dueSlots.length) {
    const [sleepRows, mealRows] = await Promise.all([
      env.DB.prepare(
        `SELECT type FROM sleep_logs WHERE deleted_at IS NULL AND local_date = ?
           AND type IN ('pre_sleep','post_sleep') AND COALESCE(sleep_kind,'night') = 'night'`
      ).bind(today).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] })),
      env.DB.prepare(
        `SELECT type, meal_slot FROM meal_logs WHERE deleted_at IS NULL AND local_date = ?`
      ).bind(today).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] })),
    ]);
    const logged = new Set<string>();
    for (const r of sleepRows.results) logged.add(String(r.type));
    for (const r of mealRows.results) {
      const phase = r.type === "pre_meal" ? "pre" : r.type === "post_meal" ? "post" : null;
      if (phase && r.meal_slot) logged.add(`${phase}_${r.meal_slot}`);
    }
    const LABELS: Record<string, string> = {
      post_sleep: "🌅 چک‌این بعد خواب (بیداری) رو ثبت کن.",
      pre_breakfast: "🍽 چک‌این قبل صبحانه رو ثبت کن.",
      post_breakfast: "🍽 چک‌این بعد صبحانه رو ثبت کن.",
      pre_lunch: "🍽 چک‌این قبل ناهار رو ثبت کن.",
      post_lunch: "🍽 چک‌این بعد ناهار رو ثبت کن.",
      pre_dinner: "🍽 چک‌این قبل شام رو ثبت کن.",
      post_dinner: "🍽 چک‌این بعد شام رو ثبت کن.",
      pre_sleep: "🌙 چک‌این قبل خواب رو ثبت کن.",
    };
    for (const [slot] of dueSlots) {
      if (logged.has(slot)) continue;
      out.push({ key: `checkin:${slot}:${today}`, text: LABELS[slot] ?? `چک‌این ${slot}` });
    }
  }

  const weekly = settings.reminders.weekly_report;
  if (
    weekly.enabled &&
    weekdayOf(today) === weekly.weekday &&
    isDue(weekly.time, nowMin)
  ) {
    out.push({
      key: `weekly:${today}`,
      text: await buildWeeklyReport(env, tz, today),
    });
  }

  return out;
}

export async function buildWeeklyReport(
  env: Env,
  tz: string,
  endDate?: string
): Promise<string> {
  const to = endDate ?? toLocalDate(new Date(), tz);
  const from = addDaysToLocalDate(to, -6);
  const [tasks, sleep, workouts, finance, trades, activity, wellness] =
    await Promise.all([
      env.DB.prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN is_done = 1 THEN 1 ELSE 0 END) AS done
         FROM daily_tasks
         WHERE deleted_at IS NULL AND is_template = 0 AND local_date BETWEEN ? AND ?`
      )
        .bind(from, to)
        .first<Record<string, number>>(),
      env.DB.prepare(
        `SELECT AVG(duration_minutes) AS avg_dur, AVG(quality_score) AS avg_q, COUNT(*) AS cnt
         FROM sleep_logs
         WHERE deleted_at IS NULL AND type = 'post_sleep' AND sleep_kind = 'night'
           AND local_date BETWEEN ? AND ?`
      )
        .bind(from, to)
        .first<Record<string, number | null>>(),
      env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM workout_sessions
         WHERE deleted_at IS NULL AND local_date BETWEEN ? AND ?`
      )
        .bind(from, to)
        .first<{ cnt: number }>(),
      env.DB.prepare(
        `SELECT kind, currency, SUM(amount_minor) AS total FROM finance_logs
         WHERE deleted_at IS NULL AND is_template = 0 AND is_transfer = 0
           AND local_date BETWEEN ? AND ?
         GROUP BY kind, currency`
      )
        .bind(from, to)
        .all<Record<string, unknown>>(),
      env.DB.prepare(
        `SELECT COALESCE(SUM(e.net_pnl_usdt), 0) AS pnl, COUNT(*) AS exits
         FROM trade_exits e JOIN trades t ON t.id = e.trade_id
         WHERE t.deleted_at IS NULL AND e.exit_local_date BETWEEN ? AND ?`
      )
        .bind(from, to)
        .first<Record<string, number>>(),
      env.DB.prepare(
        `SELECT COALESCE(SUM(duration_minutes), 0) AS minutes FROM activity_logs
         WHERE deleted_at IS NULL AND local_date BETWEEN ? AND ?`
      )
        .bind(from, to)
        .first<{ minutes: number }>(),
      env.DB.prepare(
        `SELECT COUNT(*) AS taken FROM wellness_logs
         WHERE deleted_at IS NULL AND status = 'taken'
           AND kind IN ('pill','supplement') AND local_date BETWEEN ? AND ?`
      )
        .bind(from, to)
        .first<{ taken: number }>(),
    ]);

  const expenseIrt = finance.results
    .filter((r) => r.kind === "expense" && r.currency === "IRT")
    .reduce((a, r) => a + Number(r.total), 0);
  const incomeIrt = finance.results
    .filter((r) => r.kind === "income" && r.currency === "IRT")
    .reduce((a, r) => a + Number(r.total), 0);
  const fmt = (n: number) => n.toLocaleString("fa-IR");

  return (
    `📊 <b>گزارش هفتگی</b> (${from} تا ${to})\n` +
    `✅ تسک‌ها: ${tasks?.done ?? 0}/${tasks?.total ?? 0}\n` +
    `🌙 خواب: میانگین ${sleep?.avg_dur ? Math.round(Number(sleep.avg_dur)) : "—"} دقیقه` +
    ` (کیفیت ${sleep?.avg_q ? round(Number(sleep.avg_q), 1) : "—"}، ${sleep?.cnt ?? 0} شب)\n` +
    `🏋️ تمرین: ${workouts?.cnt ?? 0} جلسه\n` +
    `💊 دارو/مکمل: ${wellness?.taken ?? 0} دوز\n` +
    `⏱ فعالیت: ${activity?.minutes ?? 0} دقیقه\n` +
    `💰 خرج: ${fmt(expenseIrt)} تومان | درآمد: ${fmt(incomeIrt)} تومان\n` +
    `📈 PnL ترید: <code>${round(Number(trades?.pnl ?? 0), 2)} USDT</code> (${trades?.exits ?? 0} خروج)`
  );
}

async function loadSentMap(env: Env): Promise<Record<string, string>> {
  try {
    const row = await env.DB.prepare(
      "SELECT value FROM app_settings WHERE key = 'reminder_sent'"
    ).first<{ value: string }>();
    return row ? parseJsonSafe<Record<string, string>>(row.value, {}) : {};
  } catch {
    return {};
  }
}

export async function runBotReminders(
  env: Env,
  now = new Date()
): Promise<{ sent: number; keys: string[] }> {
  const tz = await resolveTimezone(env);
  const due = await collectDueReminders(env, tz, now);
  if (!due.length) return { sent: 0, keys: [] };
  const sentMap = await loadSentMap(env);
  const fresh = due.filter((r) => !sentMap[r.key]);
  if (!fresh.length) return { sent: 0, keys: [] };

  const chatId = env.ALLOWED_TELEGRAM_USER_ID;
  let sent = 0;
  for (const reminder of fresh) {
    const ok = await sendTelegramMessage(env.BOT_TOKEN, chatId, reminder.text);
    if (ok) {
      sentMap[reminder.key] = nowIso();
      sent++;
    }
  }
  if (sent > 0) {
    // Prune entries older than 8 days so the map stays tiny.
    const cutoff = Date.now() - 8 * 86400000;
    for (const [k, v] of Object.entries(sentMap)) {
      if (Date.parse(v) < cutoff) delete sentMap[k];
    }
    await env.DB.prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ('reminder_sent', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
      .bind(JSON.stringify(sentMap), nowIso())
      .run();
  }
  return { sent, keys: fresh.map((r) => r.key) };
}

/** Daily housekeeping piggybacked on the backup cron. */
export async function runDailyHousekeeping(env: Env): Promise<void> {
  const tz = await resolveTimezone(env);
  await materializeRecurringFinance(env, tz);
}
