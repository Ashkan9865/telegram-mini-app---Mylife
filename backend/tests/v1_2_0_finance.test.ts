import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  accountBalanceMinor, analytics, behavioralSpending, budgetPeriodRange,
  budgetProgress, budgetSpent, crossJournal, dailyNetSeries, forecast,
  gregorianToJalali, jalaliToGregorian, normalizeCurrency,
  normalizedOverview, overview, previewImport, reconcile, transferLegs,
  type FinTx,
} from "../src/lib/financeJournal.ts";
import { routeFinanceJournal } from "../src/routes/financeJournal.ts";

/** V1.2.0 finance journal: balances, transfers, budgets, savings rate,
 *  forecast, currency conversion, CSV import, route integration. */

const tx = (p: Partial<FinTx>): FinTx => ({
  local_date: "2026-12-01", kind: "expense", currency: "IRT",
  category: "غذا", amount_minor: 100_000, ...p,
});

test("jalali conversion round-trips known dates", () => {
  assert.deepEqual(gregorianToJalali("2026-12-29"), { jy: 1405, jm: 10, jd: 8 });
  assert.deepEqual(gregorianToJalali("2025-03-21"), { jy: 1404, jm: 1, jd: 1 });
  assert.equal(jalaliToGregorian(1405, 10, 8), "2026-12-29");
  assert.equal(jalaliToGregorian(1404, 1, 1), "2025-03-21");
  // Esfand in leap year 1403 has 30 days: 1403-12-30 = 2025-03-20.
  assert.equal(jalaliToGregorian(1403, 12, 30), "2025-03-20");
});

test("account balance: opening + signed live rows, templates/deleted ignored", () => {
  const txs = [
    tx({ kind: "income", amount_minor: 5_000_000, account_id: 1 }),
    tx({ kind: "expense", amount_minor: 1_200_000, account_id: 1 }),
    tx({ kind: "saving", amount_minor: 800_000, account_id: 1 }),
    tx({ kind: "expense", amount_minor: 999, account_id: 2 }),
    tx({ kind: "expense", amount_minor: 999, account_id: 1, is_template: true }),
    tx({ kind: "income", amount_minor: 999, account_id: 1, deleted_at: "2026-12-02" }),
    tx({ kind: "expense", amount_minor: 500, account_id: 1, is_transfer: true }),
  ];
  assert.equal(accountBalanceMinor(1_000_000, 1, "IRT", txs), 1_000_000 + 5_000_000 - 1_200_000 - 800_000 - 500);
  assert.equal(accountBalanceMinor(0, 1, "USD", txs), 0);
});

test("reconciliation difference and adjustment direction", () => {
  assert.deepEqual(reconcile(1000, 1000).reconciled, true);
  assert.deepEqual(reconcile(1200, 1000).adjustment, { kind: "income", amount_minor: 200 });
  assert.deepEqual(reconcile(700, 1000).adjustment, { kind: "expense", amount_minor: 300 });
  assert.equal(reconcile(700, 1000).difference_minor, -300);
});

test("transfer legs move balances but are not income/expense", () => {
  const built = transferLegs({
    fromAccountId: 1, toAccountId: 2, fromCurrency: "IRT", toCurrency: "IRT",
    fromAmountMinor: 2_000_000, toAmountMinor: 2_000_000, groupId: "g1",
  });
  assert.ok(built.ok);
  if (!built.ok) return;
  const o = overview(built.legs, "IRT");
  assert.equal(o.income_minor, 0);
  assert.equal(o.expense_minor, 0);
  assert.equal(o.transfer_count, 2);
  assert.equal(accountBalanceMinor(5_000_000, 1, "IRT", built.legs), 3_000_000);
  assert.equal(accountBalanceMinor(0, 2, "IRT", built.legs), 2_000_000);
  assert.equal(transferLegs({
    fromAccountId: 1, toAccountId: 1, fromCurrency: "IRT", toCurrency: "IRT",
    fromAmountMinor: 1, toAmountMinor: 1, groupId: "g",
  }).ok, false);
  assert.equal(transferLegs({
    fromAccountId: 1, toAccountId: 2, fromCurrency: "IRT", toCurrency: "IRT",
    fromAmountMinor: 100, toAmountMinor: 90, groupId: "g",
  }).ok, false);
});

test("cross-currency transfer keeps original, rate and normalized", () => {
  const built = transferLegs({
    fromAccountId: 1, toAccountId: 2, fromCurrency: "USD", toCurrency: "IRT",
    fromAmountMinor: 10_000, // $100.00
    toAmountMinor: 6_000_000, groupId: "g2",
  });
  assert.ok(built.ok);
  if (!built.ok) return;
  assert.equal(built.fx_rate, 60_000);
  assert.equal(built.legs[0]!.original_amount_minor, 10_000);
  assert.equal(built.legs[0]!.normalized_amount_minor, 6_000_000);
  assert.equal(overview(built.legs, "IRT").income_minor, 0);
});

test("overview formulas and zero-income safety", () => {
  const o = overview([
    tx({ kind: "income", amount_minor: 10_000_000 }),
    tx({ kind: "expense", amount_minor: 6_000_000 }),
    tx({ kind: "saving", amount_minor: 2_000_000 }),
    tx({ kind: "expense", amount_minor: 500, currency: "USD" }),
  ], "IRT");
  assert.equal(o.net_minor, 4_000_000);
  assert.equal(o.net_after_saving_minor, 2_000_000);
  assert.equal(o.savings_rate_pct, 20);
  assert.equal(o.net_rate_pct, 40);
  const zero = overview([tx({ kind: "expense", amount_minor: 100 })], "IRT");
  assert.equal(zero.savings_rate_pct, null);
  assert.equal(zero.net_rate_pct, null);
  assert.equal(zero.net_minor, -100);
});

test("currency normalization never mixes silently", () => {
  assert.deepEqual(
    normalizeCurrency({ originalAmountMinor: 10_000, originalCurrency: "USD", rate: 60_000, normalizedCurrency: "IRT" }),
    { normalized_amount_minor: 6_000_000, fx_rate: 60_000 }
  );
  assert.equal(normalizeCurrency({ originalAmountMinor: 100, originalCurrency: "IRT", rate: 2, normalizedCurrency: "IRT" }), null);
  assert.equal(normalizeCurrency({ originalAmountMinor: 100, originalCurrency: "USD", rate: 0, normalizedCurrency: "IRT" }), null);
  const mixed = normalizedOverview([
    tx({ kind: "income", amount_minor: 1_000_000 }),
    tx({
      kind: "expense", currency: "USD", amount_minor: 10_000,
      normalized_currency: "IRT", normalized_amount_minor: 6_000_000,
    }),
    tx({ kind: "expense", currency: "USDT", amount_minor: 5_000 }), // no rate: excluded
  ], "IRT");
  assert.equal(mixed.expense_minor, 6_000_000);
  assert.equal(mixed.excluded_without_rate, 1);
});

test("budget periods: daily, Saturday week, Jalali month, custom", () => {
  assert.deepEqual(budgetPeriodRange("daily", "2026-12-29"),
    { start: "2026-12-29", end: "2026-12-29", days: 1 });
  // 2026-12-29 is a Tuesday; week starts Saturday 2026-12-26.
  assert.deepEqual(budgetPeriodRange("weekly", "2026-12-29"),
    { start: "2026-12-26", end: "2027-01-01", days: 7 });
  // Dey 1405: 1405-10-01..30 = 2026-12-22..2027-01-20.
  assert.deepEqual(budgetPeriodRange("monthly", "2026-12-29"),
    { start: "2026-12-22", end: "2027-01-20", days: 30 });
  assert.deepEqual(budgetPeriodRange("custom", "2026-12-29", { start: "2026-12-01", end: "2026-12-10" }),
    { start: "2026-12-01", end: "2026-12-10", days: 10 });
});

test("budget progress: alert threshold, over, projection, rollover", () => {
  const base = { period_start: "2026-12-22", period_end: "2027-01-20", today: "2027-01-05" };
  const warn = budgetProgress({ ...base, limit_minor: 1_000_000, spent_minor: 850_000 });
  assert.equal(warn.status, "warning");
  assert.equal(warn.alert, true);
  assert.equal(warn.used_pct, 85);
  assert.equal(warn.remaining_minor, 150_000);
  assert.equal(warn.elapsed_days, 15);
  assert.equal(warn.projected_spent_minor, 1_700_000);
  const over = budgetProgress({ ...base, limit_minor: 1_000_000, spent_minor: 1_100_000 });
  assert.equal(over.status, "over");
  const ok = budgetProgress({ ...base, limit_minor: 1_000_000, spent_minor: 100_000, rollover_minor: 200_000 });
  assert.equal(ok.status, "ok");
  assert.equal(ok.effective_limit_minor, 1_200_000);
  assert.equal(ok.remaining_minor, 1_100_000);
});

test("budgetSpent respects category/subcategory/necessity and transfers", () => {
  const txs = [
    tx({ category: "غذا", subcategory: "رستوران", amount_minor: 300, local_date: "2026-12-25" }),
    tx({ category: "غذا", subcategory: "سوپر", amount_minor: 200, local_date: "2026-12-25" }),
    tx({ category: "غذا", amount_minor: 999, local_date: "2026-12-25", is_transfer: true }),
    tx({ category: "غذا", amount_minor: 999, local_date: "2026-11-01" }),
    tx({ category: "تفریح", amount_minor: 100, local_date: "2026-12-25", necessity: "impulsive" }),
  ];
  assert.equal(budgetSpent(txs, { currency: "IRT", category: "غذا" }, "2026-12-22", "2027-01-20"), 500);
  assert.equal(budgetSpent(txs, { currency: "IRT", category: "غذا", subcategory: "رستوران" }, "2026-12-22", "2027-01-20"), 300);
  assert.equal(budgetSpent(txs, { currency: "IRT", necessity: "impulsive" }, "2026-12-22", "2027-01-20"), 100);
});

test("forecast is deterministic with assumptions and uncertainty band", () => {
  const f = forecast({
    dailyNetMinor: Array(30).fill(100_000), currentBalanceMinor: 1_000_000,
    horizonDays: 30, recurringIncomeMinor: 5_000_000, recurringExpenseMinor: 2_000_000,
  });
  assert.equal(f.daily_net_mean_minor, 100_000);
  assert.equal(f.daily_net_stddev_minor, 0);
  assert.equal(f.expected_change_minor, 3_000_000 + 3_000_000);
  assert.equal(f.expected_balance_minor, 7_000_000);
  assert.equal(f.low_balance_minor, f.high_balance_minor);
  assert.ok(f.assumptions.length >= 3);
  const noisy = forecast({
    dailyNetMinor: [0, 200_000, 0, 200_000], currentBalanceMinor: 0, horizonDays: 10,
  });
  assert.ok(noisy.low_balance_minor < noisy.expected_balance_minor);
  assert.ok(noisy.high_balance_minor > noisy.expected_balance_minor);
  assert.match(noisy.uncertainty, /کمتر از ۷ روز/);
  assert.deepEqual(
    dailyNetSeries([tx({ kind: "income", amount_minor: 50, local_date: "2026-12-02" })],
      "IRT", "2026-12-01", "2026-12-03"),
    [0, 50, 0]
  );
});

test("analytics + behavioral: necessity/emotion only as user recorded", () => {
  const txs = [
    tx({ amount_minor: 300, necessity: "impulsive", emotion_before: "اضطراب", urge_score: 8, is_planned: false }),
    tx({ amount_minor: 200, emotion_before: "اضطراب" }),
    tx({ amount_minor: 100 }),
    tx({ kind: "income", amount_minor: 1000, category: "حقوق" }),
  ];
  const a = analytics(txs, "IRT");
  const necessity = Object.fromEntries(a.expense_by_necessity.map((x) => [x.key, x.total_minor]));
  assert.deepEqual(necessity, { impulsive: 300, unset: 300 });
  const b = behavioralSpending(txs, "IRT");
  assert.equal(b.by_emotion_before[0]!.emotion, "اضطراب");
  assert.equal(b.by_emotion_before[0]!.total_minor, 500);
  assert.equal(b.by_emotion_before[0]!.user_tagged_impulsive_minor, 300);
  assert.equal(b.emotion_unrecorded.count, 1);
  assert.equal(b.unplanned_minor, 300);
  assert.equal(b.planned_unknown_minor, 300);
});

test("cross-journal keeps trading P&L out of cash income and warns on overlap", () => {
  const days = [1, 2, 3, 4].map((d) => ({
    local_date: `2026-12-0${d}`, expense_minor: d * 100, income_minor: 0,
    mood_avg: d, sleep_quality_avg: null, activity_minutes: null,
    trading_pnl_usdt: 10,
  }));
  const out = crossJournal(days, [
    tx({ kind: "income", category: "درآمد ترید", amount_minor: 500 }),
  ], "IRT");
  assert.equal(out.expense_vs_mood.r, 1);
  assert.equal(out.expense_vs_mood.n_days, 4);
  assert.equal(out.trading.pnl_usdt_total, 40);
  assert.ok(out.trading.double_count_warning);
});

test("CSV preview: Jalali dates, Persian digits, mapping, duplicates, errors", () => {
  const csv = [
    "تاریخ,نوع,دسته,مبلغ,ضرورت,توضیح",
    "1405/10/08,خرج,غذا,۲۵۰٬۰۰۰,تکانشی,ناهار",
    "2026-12-29,expense,غذا,100000,,",
    "2026-12-29,expense,غذا,100000,,",
    "bad,income,حقوق,100,,",
    "2026-12-29,expense,,100,,",
  ].join("\n");
  const preview = previewImport(csv);
  assert.equal(preview.total_rows, 5);
  assert.equal(preview.valid.length, 3);
  assert.equal(preview.errors.length, 2);
  assert.equal(preview.duplicate_count, 1);
  assert.equal(preview.valid[0]!.tx.local_date, "2026-12-29");
  assert.equal(preview.valid[0]!.tx.amount_minor, 250_000);
  assert.equal(preview.valid[0]!.tx.necessity, "impulsive");
  assert.equal(preview.valid[1]!.tx.necessity, null);
});

// --- Route integration over schema.sql + migration 0015 ---
type Bind = string | number | null;
class FakeStatement {
  db: DatabaseSync; sql: string; binds: Bind[];
  constructor(db: DatabaseSync, sql: string, binds: Bind[] = []) {
    this.db = db; this.sql = sql; this.binds = binds;
  }
  bind(...args: unknown[]) {
    return new FakeStatement(this.db, this.sql, args.map((a) =>
      a === undefined || a === null ? null
        : typeof a === "boolean" ? (a ? 1 : 0)
        : typeof a === "number" || typeof a === "string" ? a : String(a)));
  }
  runSync() {
    const info = this.db.prepare(this.sql).run(...this.binds);
    return { success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) }, results: [] };
  }
  async run() { return this.runSync(); }
  async first<T = Record<string, unknown>>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...this.binds) as T) ?? null;
  }
  async all<T = Record<string, unknown>>() {
    return { success: true, meta: { changes: 0, last_row_id: 0 },
      results: this.db.prepare(this.sql).all(...this.binds) as T[] };
  }
}
class FakeD1 {
  readonly sqlite = new DatabaseSync(":memory:");
  prepare(sql: string) { return new FakeStatement(this.sqlite, sql); }
  async batch(statements: FakeStatement[]) {
    this.sqlite.exec("BEGIN");
    try {
      const results = statements.map((s) => s.runSync());
      this.sqlite.exec("COMMIT");
      return results;
    } catch (err) { this.sqlite.exec("ROLLBACK"); throw err; }
  }
}

function makeEnv() {
  const DB = new FakeD1();
  DB.sqlite.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  DB.sqlite.exec(readFileSync(
    new URL("../migrations/0015_v1_2_0_finance_journal.sql", import.meta.url), "utf8"));
  return { DB, ALLOWED_ORIGIN: "https://example.pages.dev", TIMEZONE: "Asia/Tehran",
    BOT_TOKEN: "x", ALLOWED_TELEGRAM_USER_ID: "1", BOT_WEBHOOK_SECRET: "x",
    GDRIVE_WEBHOOK_URL: "", GDRIVE_BACKUP_SECRET: "x" } as never;
}

async function call(env: never, method: string, path: string, body?: unknown) {
  const req = new Request(`https://api.example${path}`, {
    method, headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await routeFinanceJournal(req, env, "Asia/Tehran");
  assert.ok(res, `no route for ${method} ${path}`);
  return res as { status: number; body: Record<string, never> };
}

test("routes: account, tx with necessity/conversion, transfer, budget, import/export", async () => {
  const env = makeEnv();
  const acc = await call(env, "POST", "/api/finance-journal/accounts", {
    name: "بانک", currency: "IRT", account_type: "bank", opening_balance: 10_000_000,
  });
  const bankId = (acc.body as { id: number }).id;
  const usd = await call(env, "POST", "/api/finance-journal/accounts", {
    name: "دلاری", currency: "USD", account_type: "wallet", opening_balance: 200,
  });
  const usdId = (usd.body as { id: number }).id;

  await call(env, "POST", "/api/finance-journal/transactions", {
    kind: "income", currency: "IRT", category: "حقوق", amount: 20_000_000,
    account_id: bankId, local_date: "2026-12-25",
  });
  await call(env, "POST", "/api/finance-journal/transactions", {
    kind: "expense", currency: "IRT", category: "غذا", subcategory: "رستوران",
    amount: 500_000, account_id: bankId, necessity: "impulsive",
    emotion_before: "اضطراب", urge_score: 7, is_planned: false,
    local_date: "2026-12-26",
    conversion: { original_currency: "USD", original_amount: 10, fx_rate: 50_000, normalized_currency: "IRT" },
  });

  const transfer = await call(env, "POST", "/api/finance-journal/transfer", {
    from_account_id: usdId, to_account_id: bankId, from_amount: 100, to_amount: 6_000_000,
    local_date: "2026-12-27",
  });
  assert.equal((transfer.body as { fx_rate: number }).fx_rate, 60_000);

  const overviewRes = await call(env, "GET",
    "/api/finance-journal/overview?from=2026-12-22&to=2027-01-20&currency=IRT");
  const body = overviewRes.body as unknown as {
    overview: { income_minor: number; expense_minor: number; savings_rate_pct: number | null };
    accounts: { id: number; balance: number }[];
    behavioral: { by_emotion_before: { total_minor: number }[] };
  };
  // Transfer (6M in) is not income; only salary counts.
  assert.equal(body.overview.income_minor, 20_000_000);
  assert.equal(body.overview.expense_minor, 500_000);
  assert.equal(body.accounts.find((a) => a.id === bankId)!.balance,
    10_000_000 + 20_000_000 - 500_000 + 6_000_000);
  assert.equal(body.accounts.find((a) => a.id === usdId)!.balance, 100);
  assert.equal(body.behavioral.by_emotion_before[0]!.total_minor, 500_000);

  const budget = await call(env, "POST", "/api/finance-journal/budgets", {
    name: "غذای ماه", category: "غذا", currency: "IRT",
    period_type: "monthly", limit: 1_000_000, alert_threshold_pct: 40,
  });
  const budgets = (budget.body as unknown as { items: { spent: number; status: string }[] }).items;
  assert.equal(budgets[0]!.spent, 500_000);
  assert.equal(budgets[0]!.status, "warning");

  const recon = await call(env, "POST", `/api/finance-journal/accounts/${bankId}/reconcile`, {
    statement_balance: 35_400_000, create_adjustment: true,
  });
  assert.equal((recon.body as { difference: number }).difference, -100_000);
  assert.ok((recon.body as { adjustment_log_id: number }).adjustment_log_id > 0);

  const csv = "local_date,kind,category,amount,note\n2026-12-28,expense,کتاب,300000,خرید\n2026-12-28,expense,کتاب,300000,خرید";
  const preview = await call(env, "POST", "/api/finance-journal/import/preview", { csv });
  assert.equal((preview.body as { duplicate_count: number }).duplicate_count, 1);
  const imported = await call(env, "POST", "/api/finance-journal/import", { csv, filename: "x.csv" });
  assert.equal((imported.body as { imported: number }).imported, 1);
  const again = await call(env, "POST", "/api/finance-journal/import", { csv });
  assert.equal((again.body as { imported: number }).imported, 0);

  const exported = await routeFinanceJournal(new Request(
    "https://api.example/api/finance-journal/export?from=2026-12-22&to=2027-01-20"),
    env, "Asia/Tehran");
  assert.ok(exported && "csv" in exported);
  if (exported && "csv" in exported) {
    assert.match(exported.csv, /jalali_date/);
    assert.match(exported.csv, /1405\/10\//);
  }

  const forecastRes = await call(env, "GET",
    "/api/finance-journal/forecast?currency=IRT&horizon_days=30&lookback_days=30");
  assert.ok(Array.isArray((forecastRes.body as { assumptions: string[] }).assumptions));

  const cross = await call(env, "GET",
    "/api/finance-journal/cross-journal?from=2026-12-22&to=2026-12-29&currency=IRT");
  assert.equal((cross.body as { days: unknown[] }).days.length, 8);
});
