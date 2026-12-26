import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker from "../src/index.ts";
import { normalizeDigits, parseLocalizedNumber } from "../src/lib/digits.ts";
import { nextOccurrenceDate, DEFAULT_PHASE13_SETTINGS } from "../src/lib/phase13.ts";
import { collectDueReminders, buildWeeklyReport } from "../src/services/reminders.ts";

/** Phase 13 integration tests over fake D1 (node:sqlite), schema.sql. */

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
const MIGRATION_0008 = readFileSync(
  new URL("../migrations/0008_phase13.sql", import.meta.url),
  "utf8"
);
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
const tehranToday = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tehran" }).format(new Date());
const shift = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const daysAgoIso = (days: number, hourUtc = 10) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  d.setUTCHours(hourUtc, 0, 0, 0);
  return d.toISOString();
};

test("digits: Persian/Arabic normalization units", () => {
  assert.equal(normalizeDigits("۲۰۲۶-۱۲-۲۶"), "2026-12-26");
  assert.equal(normalizeDigits("٠٩:٣٠"), "09:30");
  assert.equal(parseLocalizedNumber("۱۲٫۵"), 12.5);
  assert.equal(parseLocalizedNumber("۱٬۲۳۴"), 1234);
  assert.equal(parseLocalizedNumber("−۵"), -5);
  assert.equal(parseLocalizedNumber("۵۰٪"), 50);
  assert.equal(parseLocalizedNumber("abc"), null);
});

test("digits: API accepts Persian numeric/date/time, keeps text digits", async () => {
  const env = makeEnv();
  const fin = await api(env, "POST", "/api/finance", {
    kind: "expense",
    currency: "USD",
    category: "تست",
    amount: "۱۲٫۵",
  });
  assert.equal(fin.status, 201, JSON.stringify(fin.json));
  assert.equal(fin.json.amount_minor, 1250);

  const task = await api(env, "POST", "/api/tasks", {
    title: "۱۲۳",
    due_time: "۰۹:۳۰",
    estimated_minutes: "۴۵",
  });
  assert.equal(task.status, 201, JSON.stringify(task.json));
  const row = env.DB.sqlite
    .prepare("SELECT title, due_time, estimated_minutes FROM daily_tasks WHERE id = ?")
    .get(task.json.id) as Record<string, unknown>;
  assert.equal(row.title, "۱۲۳");
  assert.equal(row.due_time, "09:30");
  assert.equal(row.estimated_minutes, 45);
});

test("recurrence: holidays/weekends/custom/monthly pure logic", () => {
  const settings = {
    ...DEFAULT_PHASE13_SETTINGS,
    holidays: ["2026-12-27"],
    weekend_days: [5],
  };
  const daily = {
    type: "daily" as const, interval: 1, weekdays: [], month_day: null,
    end_date: null, skip_holidays: true, skip_weekends: false,
  };
  assert.equal(
    nextOccurrenceDate("2026-12-26", "2026-12-26", daily, settings),
    "2026-12-28"
  );
  const monthly = { ...daily, type: "monthly" as const, month_day: 31, skip_holidays: false };
  assert.equal(
    nextOccurrenceDate("2026-01-31", "2026-01-31", monthly, settings),
    "2026-02-28"
  );
  const custom = {
    ...daily, type: "custom" as const, weekdays: [6, 1], skip_holidays: false,
  };
  // 2026-12-26 is Saturday; next Mon is 2026-12-28.
  assert.equal(
    nextOccurrenceDate("2026-12-26", "2026-12-26", custom, settings),
    "2026-12-28"
  );
});

test("tasks: template separation, overdue, skip, holiday-aware next", async () => {
  const env = makeEnv();
  const today = tehranToday();
  const holiday = shift(today, 1);
  await api(env, "PUT", "/api/settings/phase13", { holidays: [holiday] });
  const created = await api(env, "POST", "/api/tasks", {
    title: "تمرین روزانه",
    local_date: today,
    recurrence_rule: { type: "daily", skip_holidays: true },
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.ok(created.json.template_id);
  assert.notEqual(created.json.id, created.json.template_id);

  const list = await api(env, "GET", `/api/tasks?date=${today}`);
  assert.equal(list.json.items.length, 1); // template hidden
  const templates = await api(env, "GET", "/api/tasks/templates");
  assert.equal(templates.json.items.length, 1);
  assert.equal(templates.json.items[0].next_occurrence_date, today);

  const ticked = await api(env, "PATCH", `/api/tasks/${created.json.id}`, {
    is_done: true,
  });
  assert.equal(ticked.json.next_occurrence_date, shift(today, 2)); // holiday skipped

  // Overdue one-off appears in overdue list + include_overdue.
  await api(env, "POST", "/api/tasks", {
    title: "عقب‌افتاده",
    local_date: shift(today, -2),
  });
  const overdue = await api(env, "GET", "/api/tasks/overdue");
  assert.ok(overdue.json.items.some((t: any) => t.title === "عقب‌افتاده" && t.is_overdue));
  const withOverdue = await api(env, "GET", "/api/tasks?include_overdue=1");
  assert.ok(withOverdue.json.overdue_count >= 1);

  // Skip the spawned occurrence -> next one created.
  const spawned = env.DB.sqlite
    .prepare(
      "SELECT id FROM daily_tasks WHERE template_id = ? AND is_done = 0 AND deleted_at IS NULL"
    )
    .get(created.json.template_id) as { id: number };
  const skipped = await api(env, "POST", `/api/tasks/${spawned.id}/skip`, {});
  assert.equal(skipped.status, 200, JSON.stringify(skipped.json));
  assert.equal(skipped.json.next_occurrence_date, shift(today, 3));
});

test("trading: backdated balance, event equity/drawdown, funding, close remaining", async () => {
  const env = makeEnv();
  // Trade A: entered 10d ago, fully exited 9d ago at a loss.
  const a = await api(env, "POST", "/api/trading/trades", {
    symbol: "BTCUSDT", side: "LONG", entry_price: 100, margin_usdt: 100,
    leverage: 10, entry_fee_rate_pct: 0, entry_at: daysAgoIso(10),
    stop_loss_price: 90, take_profit_price: 120, screenshot_url: "https://x.test/a.png",
  });
  assert.equal(a.status, 201, JSON.stringify(a.json));
  assert.equal(a.json.balance_before_usdt, 6000);
  const exitA = await api(env, "POST", `/api/trading/trades/${a.json.id}/exits`, {
    exit_price: 90, close_remaining: true, exit_fee_rate_pct: 0,
    funding_fee_usdt: 5, exit_at: daysAgoIso(9),
  });
  assert.equal(exitA.status, 201, JSON.stringify(exitA.json));
  assert.equal(exitA.json.remaining_pct, 0);
  assert.equal(exitA.json.calc.netPnlUsdt, -105); // -100 gross - 5 funding

  // Deposit 5d ago, then a backdated trade entered 8d ago must NOT see it.
  await api(env, "POST", "/api/trading/transfers", {
    direction: "deposit", amount_usdt: 1000, timestamp: daysAgoIso(5),
  });
  const b = await api(env, "POST", "/api/trading/trades", {
    symbol: "ETHUSDT", side: "LONG", entry_price: 100, margin_usdt: 50,
    leverage: 10, entry_fee_rate_pct: 0, entry_at: daysAgoIso(8),
  });
  assert.equal(b.json.balance_before_usdt, 5895); // 6000 - 105, no deposit yet

  // Partial exits 33.33 + 33.33 + close_remaining = exactly 100.
  for (const pct of [33.33, 33.33]) {
    const r = await api(env, "POST", `/api/trading/trades/${b.json.id}/exits`, {
      exit_price: 110, pct_of_margin_closed: pct, exit_fee_rate_pct: 0,
      exit_at: daysAgoIso(7),
    });
    assert.equal(r.status, 201, JSON.stringify(r.json));
  }
  const last = await api(env, "POST", `/api/trading/trades/${b.json.id}/exits`, {
    exit_price: 110, close_remaining: true, exit_fee_rate_pct: 0,
    exit_at: daysAgoIso(7, 12),
  });
  assert.equal(last.json.pct_closed, 33.34);
  assert.equal(last.json.remaining_pct, 0);

  const stats = await api(env, "GET", "/api/trading/stats");
  assert.equal(stats.status, 200, JSON.stringify(stats.json));
  // Equity events are chronological: exit(-105) -> exits(+~50) -> deposit(+1000)
  const kinds = stats.json.equity_curve.map((e: any) => e.kind);
  assert.deepEqual(kinds, ["exit", "exit", "exit", "exit", "transfer"]);
  assert.equal(stats.json.account.current_balance_usdt, 6945);
  assert.ok(stats.json.stats.max_drawdown_pct > 1.7);
  assert.equal(stats.json.stats.closed_trades, 2);
  assert.ok(stats.json.stats.expectancy_usdt !== null);
  assert.ok(stats.json.breakdowns.by_symbol.length >= 2);
  assert.equal(stats.json.account.total_funding_fee_usdt, 5);
  // PnL today is by exit date: nothing exited today.
  assert.equal(stats.json.pnl_today.net_pnl_usdt, 0);

  const trades = await api(env, "GET", "/api/trading/trades");
  const tradeA = trades.json.items.find((t: any) => t.id === a.json.id);
  assert.equal(tradeA.screenshot_url, "https://x.test/a.png");
  assert.ok(typeof tradeA.trade_score === "number");
});

test("trading: multi-account + daily loss cap enforce + weekly review", async () => {
  const env = makeEnv();
  const acc = await api(env, "POST", "/api/trading/accounts", {
    name: "Prop", starting_balance_usdt: 500, daily_loss_cap_usdt: 10,
  });
  assert.equal(acc.status, 201, JSON.stringify(acc.json));
  await api(env, "PUT", "/api/settings/phase13", { daily_loss_cap_enforce: true });
  const t = await api(env, "POST", "/api/trading/trades", {
    account_id: acc.json.id, symbol: "SOLUSDT", side: "LONG",
    entry_price: 100, margin_usdt: 100, leverage: 10, entry_fee_rate_pct: 0,
  });
  assert.equal(t.status, 201, JSON.stringify(t.json));
  assert.equal(t.json.balance_before_usdt, 500);
  await api(env, "POST", `/api/trading/trades/${t.json.id}/exits`, {
    exit_price: 90, close_remaining: true, exit_fee_rate_pct: 0,
  });
  const blocked = await api(env, "POST", "/api/trading/trades", {
    account_id: acc.json.id, symbol: "SOLUSDT", side: "LONG",
    entry_price: 100, margin_usdt: 10, leverage: 1, entry_fee_rate_pct: 0,
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.json.code, "DAILY_LOSS_CAP");

  const stats = await api(env, "GET", `/api/trading/stats?account_id=${acc.json.id}`);
  assert.equal(stats.json.daily_loss_cap.breached, true);
  assert.equal(stats.json.pnl_today.net_pnl_usdt, -100);
  const weekly = await api(env, "GET", "/api/trading/weekly-review");
  assert.equal(weekly.json.net_pnl_usdt, -100);
  assert.equal(weekly.json.daily_pnl.length, 7);
  const accounts = await api(env, "GET", "/api/trading/accounts");
  assert.equal(accounts.json.items.length, 2);
});

test("gym: set-by-set, last-time PR/e1RM, muscle volume stats", async () => {
  const env = makeEnv();
  const start = await api(env, "POST", "/api/workout/start", { workout_type: "push" });
  const sid = start.json.session_id;
  const ex = await api(env, "POST", "/api/workout/exercise", {
    session_id: sid,
    exercise_name: "پرس سینه هالتر",
    muscle_group: "chest",
    set_details: [
      { reps: 10, weight: 60, rest_sec: 90 },
      { reps: 8, weight: 65, rest_sec: 120 },
      { reps: 6, weight: 70 },
    ],
  });
  assert.equal(ex.status, 201, JSON.stringify(ex.json));
  const row = env.DB.sqlite
    .prepare("SELECT sets, reps, weight FROM workout_exercises WHERE id = ?")
    .get(ex.json.id) as Record<string, number>;
  assert.equal(row.sets, 3);
  assert.equal(row.weight, 70);

  const last = await api(
    env,
    "GET",
    `/api/workout/last?exercise_name=${encodeURIComponent("پرس سینه هالتر")}`
  );
  assert.equal(last.json.pr.best_weight_kg, 70);
  assert.ok(last.json.pr.best_e1rm_kg > 80);
  assert.equal(last.json.last.set_details.length, 3);
  assert.equal(last.json.suggested_next_weight_kg, 72.5);

  const stats = await api(env, "GET", "/api/workout/stats?days=28");
  assert.equal(stats.json.muscle_volume[0].muscle_group, "chest");
  assert.ok(stats.json.avg_rest_sec >= 90);
  assert.ok(stats.json.exercises[0].best_e1rm_kg > 80);
});

test("sleep stats: efficiency, regularity, nap; meal repeat + symptoms", async () => {
  const env = makeEnv();
  await api(env, "POST", "/api/sleep", {
    type: "post_sleep", duration_minutes: 420, quality_score: 4,
    latency_minutes: 30, time_in_bed_minutes: 480, timestamp: daysAgoIso(1, 4),
  });
  await api(env, "POST", "/api/sleep", {
    type: "post_sleep", sleep_kind: "nap", duration_minutes: 40,
    timestamp: new Date(Date.now() - 3600_000).toISOString(),
  });
  const stats = await api(env, "GET", "/api/sleep/stats?days=7");
  assert.equal(stats.json.nights_count, 1);
  assert.equal(stats.json.avg_efficiency_pct, 87.5);
  assert.equal(stats.json.naps.count, 1);
  assert.equal(stats.json.naps.total_minutes, 40);
  assert.ok(stats.json.regularity.wake_mean);

  const meal = await api(env, "POST", "/api/meals", {
    type: "post_meal", meal_slot: "lunch", meal_name: "چلوکباب",
    protein_g: 45, quality_score: 4, symptoms: ["نفخ", "خواب‌آلودگی"],
  });
  assert.equal(meal.status, 201, JSON.stringify(meal.json));
  const repeated = await api(env, "POST", `/api/meals/${meal.json.id}/repeat`, {});
  assert.equal(repeated.status, 201, JSON.stringify(repeated.json));
  const mealStats = await api(env, "GET", "/api/meals/stats?days=7");
  assert.equal(mealStats.json.meals_count, 2);
  assert.ok(mealStats.json.symptoms.some((s: any) => s.value === "نفخ" && s.count === 2));
  assert.equal(mealStats.json.frequent_meals[0].meal_name, "چلوکباب");
});

test("medication: schedule, inventory decrement/restore, adherence", async () => {
  const env = makeEnv();
  const item = await api(env, "POST", "/api/lists", {
    kind: "pill",
    value: "ویتامین تست",
    meta: { times: ["08:00", "20:00"], inventory_count: 10, low_stock_threshold: 2, dose: 1 },
  });
  assert.equal(item.status, 201, JSON.stringify(item.json));
  const taken = await api(env, "POST", "/api/wellness", {
    kind: "pill", name: "ویتامین تست", scheduled_time: "08:00",
  });
  assert.equal(taken.json.inventory_count, 9);
  const adherence = await api(env, "GET", "/api/wellness/adherence?days=1");
  const mine = adherence.json.items.find((i: any) => i.name === "ویتامین تست");
  assert.equal(mine.scheduled_doses, 2);
  assert.equal(mine.taken, 1);
  assert.equal(mine.adherence_pct, 50);
  assert.equal(mine.next_due_time, "20:00");
  const deleted = await api(env, "DELETE", `/api/wellness/${taken.json.id}`);
  assert.equal(deleted.json.inventory_count, 10);
});

test("activity: timer lifecycle + habit streak + weekly category", async () => {
  const env = makeEnv();
  const today = tehranToday();
  for (const back of [2, 1, 0]) {
    await api(env, "POST", "/api/activity", {
      title: "مطالعه", category: "learning", duration_minutes: 30,
      is_habit: true, local_date: shift(today, -back),
      timestamp: new Date(Date.now() - back * 86400_000 - 3600_000).toISOString(),
    });
  }
  const timer = await api(env, "POST", "/api/activity/timer/start", {
    title: "ترید", category: "trading",
  });
  assert.equal(timer.status, 201, JSON.stringify(timer.json));
  const conflict = await api(env, "POST", "/api/activity/timer/start", { title: "دیگر" });
  assert.equal(conflict.status, 409);
  const active = await api(env, "GET", "/api/activity/timer/active");
  assert.equal(active.json.timer.title, "ترید");
  const stopped = await api(env, "POST", `/api/activity/timer/${timer.json.id}/stop`, {});
  assert.equal(stopped.status, 200);
  assert.ok(stopped.json.duration_minutes >= 0);

  const stats = await api(env, "GET", "/api/activity/stats?days=7");
  const habit = stats.json.habits.find((h: any) => h.title === "مطالعه");
  assert.equal(habit.current, 3);
  assert.equal(habit.done_today, true);
  assert.ok(stats.json.weekly_by_category.length >= 1);
});

test("finance: accounts, transfer, budget, goal, recurring, FX summary", async () => {
  const env = makeEnv();
  const bank = await api(env, "POST", "/api/finance/accounts", {
    name: "بانک", currency: "IRT", opening_balance: 1_000_000,
  });
  const cash = await api(env, "GET", "/api/finance/accounts");
  const cashId = cash.json.items[0].id;
  await api(env, "POST", "/api/finance", {
    kind: "expense", currency: "IRT", category: "غذا", amount: 200_000,
    account_id: bank.json.id,
  });
  const transfer = await api(env, "POST", "/api/finance/transfer", {
    from_account_id: bank.json.id, to_account_id: cashId,
    amount: 100_000, currency: "IRT",
  });
  assert.equal(transfer.status, 201, JSON.stringify(transfer.json));

  await api(env, "PUT", "/api/finance/budgets", {
    category: "غذا", currency: "IRT", monthly_limit: 150_000,
  });
  const budgets = await api(env, "GET", "/api/finance/budgets");
  assert.equal(budgets.json.items[0].spent, 200_000);
  assert.equal(budgets.json.items[0].over_budget, true);

  const goal = await api(env, "POST", "/api/finance/goals", {
    name: "لپ‌تاپ", currency: "IRT", target: 10_000_000,
  });
  await api(env, "POST", `/api/finance/goals/${goal.json.id}/contribute`, {
    amount: 2_500_000, account_id: bank.json.id,
  });
  const goals = await api(env, "GET", "/api/finance/goals");
  assert.equal(goals.json.items[0].progress_pct, 25);

  // Recurring monthly rent anchored 2 months ago -> materialize catches up.
  const today = tehranToday();
  const anchor = shift(today, -65);
  const recurring = await api(env, "POST", "/api/finance", {
    kind: "expense", currency: "IRT", category: "اجاره", amount: 500_000,
    timestamp: `${anchor}T08:00:00.000Z`,
    recurrence_rule: { type: "monthly" },
  });
  assert.equal(recurring.status, 201, JSON.stringify(recurring.json));
  const materialized = await api(env, "POST", "/api/finance/recurring/materialize", {});
  assert.ok(materialized.json.created_candidates >= 2);
  const again = await api(env, "POST", "/api/finance/recurring/materialize", {});
  assert.equal(again.json.created_candidates, 0); // idempotent

  await api(env, "PUT", "/api/settings/phase13", {
    fx: { usdt_irt: 60_000, usd_irt: 59_000 },
  });
  const summary = await api(env, "GET", "/api/finance/summary");
  const bankBalance = summary.json.accounts.find((a: any) => a.id === bank.json.id);
  // 1,000,000 - 200,000 - 100,000 transfer - 2,500,000 saving = -1,800,000
  assert.equal(bankBalance.balance, -1_800_000);
  assert.equal(summary.json.fx_complete, true);
  assert.ok(summary.json.recurring.length >= 1);
  // Transfer legs excluded from month totals.
  const expenseTotal = summary.json.month_totals
    .filter((t: any) => t.kind === "expense" && t.currency === "IRT")
    .reduce((a: number, t: any) => a + t.total, 0);
  assert.ok(expenseTotal >= 200_000);
});

test("dashboard + charts + global search + settings", async () => {
  const env = makeEnv();
  await api(env, "POST", "/api/tasks", { title: "کار مهم جستجو" });
  await api(env, "POST", "/api/finance", {
    kind: "expense", currency: "IRT", category: "کافه جستجو", amount: 50_000,
  });
  const dashboard = await api(env, "GET", "/api/dashboard");
  assert.equal(dashboard.status, 200, JSON.stringify(dashboard.json));
  assert.equal(dashboard.json.layout, "A");
  assert.ok(dashboard.json.tasks.total >= 1);
  assert.ok("trading" in dashboard.json && "medication" in dashboard.json);

  const charts = await api(env, "GET", "/api/charts?days=7");
  assert.equal(charts.json.series.length, 7);
  assert.ok("trade_cumulative_pnl_usdt" in charts.json.series[0]);

  const search = await api(env, "GET", `/api/search?q=${encodeURIComponent("جستجو")}`);
  assert.ok(search.json.items.length >= 2);
  assert.ok(search.json.grouped.task?.length >= 1);

  const settings = await api(env, "GET", "/api/settings/phase13");
  assert.deepEqual(settings.json.settings.weekend_days, [5]);
});

test("reminders: due medication/task collected; weekly report text", async () => {
  const env = makeEnv();
  const now = new Date();
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Tehran", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(now);
  await api(env, "POST", "/api/lists", {
    kind: "supplement", value: "منیزیم تست",
    meta: { times: [clock], inventory_count: 1, low_stock_threshold: 2 },
  });
  await api(env, "POST", "/api/tasks", { title: "تسک سررسید", due_time: clock });
  const due = await collectDueReminders(env as never, "Asia/Tehran", now);
  assert.ok(due.some((r) => r.key.startsWith("med:")), JSON.stringify(due));
  assert.ok(due.some((r) => r.key.startsWith("task:")), JSON.stringify(due));
  const report = await buildWeeklyReport(env as never, "Asia/Tehran");
  assert.ok(report.includes("گزارش هفتگی"));
});

test("migration 0008 applies to legacy-shaped tables", () => {
  const db = new DatabaseSync(":memory:");
  for (const table of [
    "daily_tasks", "sleep_logs", "meal_logs", "workout_exercises",
    "activity_logs", "wellness_logs", "finance_logs", "trades",
    "trade_exits", "trading_accounts",
  ]) {
    db.exec(
      `CREATE TABLE ${table} (id INTEGER PRIMARY KEY, local_date TEXT, entry_at TEXT,
        exit_at TEXT, exit_local_date TEXT, exercise_name TEXT, session_id INTEGER,
        meal_name TEXT, name TEXT, title TEXT, kind TEXT,
        is_done INTEGER, deleted_at TEXT)`
    );
  }
  db.exec("ALTER TABLE trades ADD COLUMN account_id INTEGER");
  db.exec(MIGRATION_0008);
  const cols = (t: string) =>
    (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((r) => r.name);
  assert.ok(cols("daily_tasks").includes("is_template"));
  assert.ok(cols("trade_exits").includes("funding_fee_usdt"));
  assert.ok(cols("finance_logs").includes("account_id"));
  const tables = (
    db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]
  ).map((r) => r.name);
  for (const t of ["finance_accounts", "finance_budgets", "finance_goals"]) {
    assert.ok(tables.includes(t), t);
  }
  const ledger = db
    .prepare("SELECT id FROM schema_migrations WHERE id = '0008_phase13'")
    .get() as { id: string };
  assert.equal(ledger.id, "0008_phase13");
});

test("frontend compat: defaults extra keys mirror, aliases, ?days scope", async () => {
  const env = makeEnv();
  const put = await api(env, "PUT", "/api/settings/defaults", {
    daily_loss_cap_usdt: 25,
    sleep_reminder_enabled: true,
    sleep_reminder_time: "23:30",
    dashboard_sections: ["tasks", "trading"],
    finance_recurring: [{ id: "r1", amount: 100 }],
  });
  assert.equal(put.status, 200, JSON.stringify(put.json));
  const settings = await api(env, "GET", "/api/settings/phase13");
  assert.equal(settings.json.settings.daily_loss_cap_usdt, 25);
  assert.equal(settings.json.settings.reminders.sleep_time, "23:30");

  const nap = await api(env, "POST", "/api/sleep/nap", { duration_minutes: "۳۰" });
  assert.equal(nap.status, 201, JSON.stringify(nap.json));
  const charts = await api(env, "GET", "/api/reports/charts?days=7");
  assert.equal(charts.json.sleep.length, 7);
  const exercises = await api(env, "GET", "/api/workouts/exercises?limit=10");
  assert.equal(exercises.status, 200);
  await api(env, "POST", "/api/activity", {
    title: "قدیمی", duration_minutes: 10,
    timestamp: daysAgoIso(3), local_date: shift(tehranToday(), -3),
  });
  const scoped = await api(env, "GET", "/api/activity?days=7");
  assert.ok(scoped.json.items.some((i: any) => i.title === "قدیمی"));
  const todayOnly = await api(env, "GET", "/api/activity");
  assert.ok(!todayOnly.json.items.some((i: any) => i.title === "قدیمی"));
});
