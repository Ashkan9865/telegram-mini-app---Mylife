/**
 * Finance journal V1.2.0 — pure calculations (no DB, no I/O).
 *
 * Money invariant (unchanged from phase 13): INTEGER minor units.
 * IRT = whole Toman, USD/USDT = cents. Amounts of different currencies
 * are NEVER added together here: every aggregate is per-currency, and a
 * cross-currency total is only produced from rows that carry an explicit
 * user-supplied conversion (original + rate + normalized), with the
 * covered/excluded row counts reported alongside.
 *
 * Necessity (essential/adjustable/optional/impulsive) and emotion fields
 * are user-set only. Nothing in this file infers them from category,
 * amount, merchant or note text; unset stays null / "unset".
 */

export type FinCurrency = "IRT" | "USD" | "USDT";
export type FinKind = "expense" | "income" | "saving";
export type Necessity = "essential" | "adjustable" | "optional" | "impulsive";
export type AccountType =
  | "cash" | "bank" | "card" | "wallet" | "crypto" | "investment" | "loan" | "other";
export type BudgetPeriod = "daily" | "weekly" | "monthly" | "custom";

export const NECESSITIES: Necessity[] = ["essential", "adjustable", "optional", "impulsive"];
export const ACCOUNT_TYPES: AccountType[] = [
  "cash", "bank", "card", "wallet", "crypto", "investment", "loan", "other",
];
export const BUDGET_PERIODS: BudgetPeriod[] = ["daily", "weekly", "monthly", "custom"];

export interface FinTx {
  id?: number;
  local_date: string; // YYYY-MM-DD (Gregorian storage; Jalali is display)
  kind: FinKind;
  currency: FinCurrency;
  category: string;
  subcategory?: string;
  amount_minor: number; // > 0, in `currency` (the account currency)
  payment_method?: string;
  account_id?: number | null;
  goal_id?: number | null;
  is_transfer?: boolean | number;
  is_template?: boolean | number;
  deleted_at?: string | null;
  necessity?: Necessity | null; // user-set only; null = not set
  merchant?: string;
  emotion_before?: string; // user-entered, never inferred
  emotion_after?: string;
  urge_score?: number | null; // user-entered 1..10
  is_planned?: boolean | number | null; // user-set; null = not recorded
  original_currency?: FinCurrency | null;
  original_amount_minor?: number | null;
  fx_rate?: number | null; // normalized major units per 1 original major unit
  normalized_currency?: FinCurrency | null;
  normalized_amount_minor?: number | null;
  note?: string;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const round1 = (n: number) => Math.round(n * 10) / 10;

export function toMinor(amountMajor: number, currency: FinCurrency): number {
  return currency === "IRT" ? Math.round(amountMajor) : Math.round(amountMajor * 100);
}
export function fromMinor(amountMinor: number, currency: FinCurrency): number {
  return currency === "IRT" ? amountMinor : round2(amountMinor / 100);
}

const isLive = (t: FinTx) => !t.deleted_at && !t.is_template;
const isTransfer = (t: FinTx) => Boolean(t.is_transfer);

/** Balance effect of one row on its account (existing phase-13 rule). */
export function signedMinor(t: FinTx): number {
  if (!isLive(t)) return 0;
  return t.kind === "income" ? t.amount_minor : -t.amount_minor;
}

/** Current balance = opening + signed live rows of that account+currency. */
export function accountBalanceMinor(
  openingMinor: number,
  accountId: number,
  currency: FinCurrency,
  txs: FinTx[]
): number {
  let bal = openingMinor;
  for (const t of txs) {
    if (t.account_id === accountId && t.currency === currency) bal += signedMinor(t);
  }
  return bal;
}

/** Reconciliation: statement (what the bank/app says) vs computed. */
export function reconcile(statementMinor: number, computedMinor: number) {
  const difference = statementMinor - computedMinor;
  return {
    statement_minor: statementMinor,
    computed_minor: computedMinor,
    difference_minor: difference,
    reconciled: difference === 0,
    // An adjustment row, if the user opts in, is income when the real
    // balance is higher than computed and expense when it is lower.
    adjustment: difference === 0
      ? null
      : { kind: (difference > 0 ? "income" : "expense") as FinKind, amount_minor: Math.abs(difference) },
  };
}

/**
 * Internal transfer legs. Same- or cross-currency; both legs are flagged
 * is_transfer so they move balances but never count as income/expense.
 * Cross-currency keeps original amount + implied rate on both legs.
 */
export function transferLegs(input: {
  fromAccountId: number;
  toAccountId: number;
  fromCurrency: FinCurrency;
  toCurrency: FinCurrency;
  fromAmountMinor: number;
  toAmountMinor: number;
  groupId: string;
}): { ok: true; legs: FinTx[]; fx_rate: number | null } | { ok: false; error: string } {
  const { fromAccountId, toAccountId, fromCurrency, toCurrency } = input;
  if (fromAccountId === toAccountId) return { ok: false, error: "حساب مبدأ و مقصد یکی است" };
  if (!(input.fromAmountMinor > 0) || !(input.toAmountMinor > 0)) {
    return { ok: false, error: "مبلغ انتقال باید بزرگ‌تر از صفر باشد" };
  }
  if (fromCurrency === toCurrency && input.fromAmountMinor !== input.toAmountMinor) {
    return { ok: false, error: "در انتقال هم‌ارز مبلغ دو طرف باید یکی باشد" };
  }
  const fxRate = fromCurrency === toCurrency
    ? null
    : fromMinor(input.toAmountMinor, toCurrency) / fromMinor(input.fromAmountMinor, fromCurrency);
  const base = {
    local_date: "", category: "انتقال بین حساب‌ها", is_transfer: true,
    necessity: null, subcategory: "",
  };
  return {
    ok: true,
    fx_rate: fxRate === null ? null : Math.round(fxRate * 1e8) / 1e8,
    legs: [
      {
        ...base, kind: "expense", currency: fromCurrency,
        amount_minor: input.fromAmountMinor, account_id: fromAccountId,
        original_currency: fromCurrency, original_amount_minor: input.fromAmountMinor,
        fx_rate: fxRate, normalized_currency: toCurrency,
        normalized_amount_minor: input.toAmountMinor,
      },
      {
        ...base, kind: "income", currency: toCurrency,
        amount_minor: input.toAmountMinor, account_id: toAccountId,
        original_currency: fromCurrency, original_amount_minor: input.fromAmountMinor,
        fx_rate: fxRate, normalized_currency: toCurrency,
        normalized_amount_minor: input.toAmountMinor,
      },
    ],
  };
}

/**
 * Explicit currency conversion. rate = normalized major per 1 original
 * major (e.g. 60000 IRT per 1 USD). Returns null on any invalid input —
 * callers must not fall back to mixing currencies silently.
 */
export function normalizeCurrency(input: {
  originalAmountMinor: number;
  originalCurrency: FinCurrency;
  rate: number;
  normalizedCurrency: FinCurrency;
}): { normalized_amount_minor: number; fx_rate: number } | null {
  const { originalAmountMinor, originalCurrency, rate, normalizedCurrency } = input;
  if (!(originalAmountMinor > 0) || !Number.isFinite(rate) || rate <= 0) return null;
  if (originalCurrency === normalizedCurrency && rate !== 1) return null;
  const major = fromMinor(originalAmountMinor, originalCurrency) * rate;
  return { normalized_amount_minor: toMinor(major, normalizedCurrency), fx_rate: rate };
}

export interface Overview {
  currency: FinCurrency;
  income_minor: number;
  expense_minor: number;
  saving_minor: number;
  /** income - expense (saving is allocation of net, shown separately) */
  net_minor: number;
  /** income - expense - saving */
  net_after_saving_minor: number;
  /** saving / income; null when income is 0 (never NaN/Infinity) */
  savings_rate_pct: number | null;
  /** (income - expense) / income; null when income is 0 */
  net_rate_pct: number | null;
  expense_ratio_pct: number | null;
  tx_count: number;
  transfer_count: number;
  formulas: Record<string, string>;
}

export function overview(txs: FinTx[], currency: FinCurrency): Overview {
  let income = 0, expense = 0, saving = 0, count = 0, transfers = 0;
  for (const t of txs) {
    if (!isLive(t) || t.currency !== currency) continue;
    if (isTransfer(t)) { transfers++; continue; }
    count++;
    if (t.kind === "income") income += t.amount_minor;
    else if (t.kind === "expense") expense += t.amount_minor;
    else saving += t.amount_minor;
  }
  const pct = (num: number) => (income > 0 ? round1((num / income) * 100) : null);
  return {
    currency,
    income_minor: income,
    expense_minor: expense,
    saving_minor: saving,
    net_minor: income - expense,
    net_after_saving_minor: income - expense - saving,
    savings_rate_pct: pct(saving),
    net_rate_pct: pct(income - expense),
    expense_ratio_pct: pct(expense),
    tx_count: count,
    transfer_count: transfers,
    formulas: {
      net: "income - expense",
      net_after_saving: "income - expense - saving",
      savings_rate_pct: "saving / income * 100 (null if income = 0)",
      net_rate_pct: "(income - expense) / income * 100 (null if income = 0)",
    },
  };
}

/**
 * Normalized-currency total: only rows with an explicit conversion into
 * `target` (or already in `target`) are summed; the rest are counted as
 * excluded so the UI can say so instead of silently mixing currencies.
 */
export function normalizedOverview(txs: FinTx[], target: FinCurrency) {
  const mapped: FinTx[] = [];
  let excluded = 0;
  for (const t of txs) {
    if (!isLive(t) || isTransfer(t)) continue;
    if (t.currency === target) mapped.push(t);
    else if (t.normalized_currency === target && t.normalized_amount_minor) {
      mapped.push({ ...t, currency: target, amount_minor: t.normalized_amount_minor });
    } else excluded++;
  }
  return { ...overview(mapped, target), normalized_to: target, excluded_without_rate: excluded };
}

// --- Jalali calendar (storage stays Gregorian local_date) ---
// Standard arithmetic Jalali conversion (33-year cycle approximation used
// by jalaali-js); exact for the civil calendar range this app covers.
const JALALI_BREAKS = [-61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210,
  1635, 2060, 2097, 2192, 2262, 2324, 2394, 2456, 3178];
const div = (a: number, b: number) => Math.trunc(a / b);
const mod = (a: number, b: number) => a - div(a, b) * b;

function jalCal(jy: number) {
  const breaks = JALALI_BREAKS;
  const bl = breaks.length;
  const gy = jy + 621;
  let leapJ = -14;
  let jp = breaks[0]!;
  let jump = 0;
  for (let i = 1; i < bl; i++) {
    const jm = breaks[i]!;
    jump = jm - jp;
    if (jy < jm) break;
    leapJ += div(jump, 33) * 8 + div(mod(jump, 33), 4);
    jp = jm;
  }
  let n = jy - jp;
  leapJ += div(n, 33) * 8 + div(mod(n, 33) + 3, 4);
  if (mod(jump, 33) === 4 && jump - n === 4) leapJ += 1;
  const leapG = div(gy, 4) - div((div(gy, 100) + 1) * 3, 4) - 150;
  const march = 20 + leapJ - leapG;
  if (jump - n < 6) n = n - jump + div(jump + 4, 33) * 33;
  let leap = mod(mod(n + 1, 33) - 1, 4);
  if (leap === -1) leap = 4;
  return { leap, gy, march };
}
const g2d = (gy: number, gm: number, gd: number) =>
  div((gy + div(gm - 8, 6) + 100100) * 1461, 4) +
  div(153 * mod(gm + 9, 12) + 2, 5) + gd - 34840408 -
  div(div(gy + 100100 + div(gm - 8, 6), 100) * 3, 4) + 752;
const d2g = (jdn: number) => {
  let j = 4 * jdn + 139361631;
  j += div(div(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
  const i = div(mod(j, 1461), 4) * 5 + 308;
  const gd = div(mod(i, 153), 5) + 1;
  const gm = mod(div(i, 153), 12) + 1;
  const gy = div(j, 1461) - 100100 + div(8 - gm, 6);
  return { gy, gm, gd };
};
const j2d = (jy: number, jm: number, jd: number) => {
  const r = jalCal(jy);
  return g2d(r.gy, 3, r.march) + (jm - 1) * 31 - div(jm, 7) * (jm - 7) + jd - 1;
};
const d2j = (jdn: number) => {
  const gy = d2g(jdn).gy;
  let jy = gy - 621;
  const r = jalCal(jy);
  const jdn1f = g2d(gy, 3, r.march);
  let k = jdn - jdn1f;
  if (k >= 0) {
    if (k <= 185) return { jy, jm: 1 + div(k, 31), jd: mod(k, 31) + 1 };
    k -= 186;
  } else {
    jy -= 1;
    k += 179;
    if (r.leap === 1) k += 1;
  }
  return { jy, jm: 7 + div(k, 30), jd: mod(k, 30) + 1 };
};

export function gregorianToJalali(isoDate: string): { jy: number; jm: number; jd: number } {
  const [gy, gm, gd] = isoDate.split("-").map(Number);
  return d2j(g2d(gy!, gm!, gd!));
}
export function jalaliToGregorian(jy: number, jm: number, jd: number): string {
  const { gy, gm, gd } = d2g(j2d(jy, jm, jd));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${gy}-${p(gm)}-${p(gd)}`;
}
export function jalaliMonthDays(jy: number, jm: number): number {
  if (jm <= 6) return 31;
  if (jm <= 11) return 30;
  return jalCal(jy).leap === 0 ? 30 : 29;
}
export const jalaliKey = (isoDate: string) => {
  const { jy, jm } = gregorianToJalali(isoDate);
  return `${jy}-${String(jm).padStart(2, "0")}`;
};

export function addDays(isoDate: string, delta: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + delta)).toISOString().slice(0, 10);
}
export function diffDays(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

/**
 * Budget period containing `anchor`. Monthly = Jalali month (the calendar
 * the user reads); weekly = Saturday..Friday; custom = explicit range.
 */
export function budgetPeriodRange(
  period: BudgetPeriod,
  anchor: string,
  custom?: { start?: string | null; end?: string | null }
): { start: string; end: string; days: number } {
  if (period === "daily") return { start: anchor, end: anchor, days: 1 };
  if (period === "weekly") {
    const dow = new Date(`${anchor}T12:00:00Z`).getUTCDay(); // 6 = Saturday
    const sinceSaturday = (dow + 1) % 7;
    const start = addDays(anchor, -sinceSaturday);
    return { start, end: addDays(start, 6), days: 7 };
  }
  if (period === "custom") {
    const start = custom?.start || anchor;
    const end = custom?.end && custom.end >= start ? custom.end : start;
    return { start, end, days: diffDays(start, end) + 1 };
  }
  const { jy, jm } = gregorianToJalali(anchor);
  const start = jalaliToGregorian(jy, jm, 1);
  const end = jalaliToGregorian(jy, jm, jalaliMonthDays(jy, jm));
  return { start, end, days: diffDays(start, end) + 1 };
}

export interface BudgetInput {
  limit_minor: number;
  spent_minor: number;
  period_start: string;
  period_end: string;
  today: string;
  alert_threshold_pct?: number; // default 80
  rollover_minor?: number; // unspent carried from previous period (opt-in)
}

export function budgetProgress(b: BudgetInput) {
  const effectiveLimit = b.limit_minor + (b.rollover_minor ?? 0);
  const usedPct = effectiveLimit > 0 ? round1((b.spent_minor / effectiveLimit) * 100) : null;
  const totalDays = Math.max(1, diffDays(b.period_start, b.period_end) + 1);
  const elapsed = Math.min(totalDays, Math.max(0, diffDays(b.period_start, b.today) + 1));
  const daysLeft = Math.max(0, diffDays(b.today, b.period_end));
  const threshold = b.alert_threshold_pct ?? 80;
  const status = usedPct === null ? "no_limit"
    : b.spent_minor > effectiveLimit ? "over"
    : usedPct >= threshold ? "warning" : "ok";
  return {
    limit_minor: b.limit_minor,
    rollover_minor: b.rollover_minor ?? 0,
    effective_limit_minor: effectiveLimit,
    spent_minor: b.spent_minor,
    remaining_minor: effectiveLimit - b.spent_minor,
    used_pct: usedPct,
    alert_threshold_pct: threshold,
    status,
    alert: status === "warning" || status === "over",
    period_days: totalDays,
    elapsed_days: elapsed,
    days_left: daysLeft,
    // Linear pace projection; null before the period starts.
    projected_spent_minor: elapsed > 0 ? Math.round((b.spent_minor / elapsed) * totalDays) : null,
    daily_allowance_minor: daysLeft > 0
      ? Math.max(0, Math.floor((effectiveLimit - b.spent_minor) / (daysLeft + 1)))
      : Math.max(0, effectiveLimit - b.spent_minor),
  };
}

/** Sum matching expense rows for a budget (category/subcategory/necessity). */
export function budgetSpent(
  txs: FinTx[],
  filter: { currency: FinCurrency; category?: string; subcategory?: string; necessity?: Necessity | null },
  start: string,
  end: string
): number {
  let sum = 0;
  for (const t of txs) {
    if (!isLive(t) || isTransfer(t) || t.kind !== "expense") continue;
    if (t.currency !== filter.currency) continue;
    if (t.local_date < start || t.local_date > end) continue;
    if (filter.category && t.category !== filter.category) continue;
    if (filter.subcategory && (t.subcategory ?? "") !== filter.subcategory) continue;
    if (filter.necessity && t.necessity !== filter.necessity) continue;
    sum += t.amount_minor;
  }
  return sum;
}

// --- Analytics ---
function groupSum(
  txs: FinTx[], currency: FinCurrency, kind: FinKind,
  keyOf: (t: FinTx) => string
): { key: string; total_minor: number; count: number; share_pct: number | null }[] {
  const map = new Map<string, { total: number; count: number }>();
  let grand = 0;
  for (const t of txs) {
    if (!isLive(t) || isTransfer(t) || t.currency !== currency || t.kind !== kind) continue;
    const key = keyOf(t) || "—";
    const cur = map.get(key) ?? { total: 0, count: 0 };
    cur.total += t.amount_minor; cur.count++;
    map.set(key, cur);
    grand += t.amount_minor;
  }
  return [...map.entries()]
    .map(([key, v]) => ({
      key, total_minor: v.total, count: v.count,
      share_pct: grand > 0 ? round1((v.total / grand) * 100) : null,
    }))
    .sort((a, b) => b.total_minor - a.total_minor || a.key.localeCompare(b.key));
}

export function analytics(txs: FinTx[], currency: FinCurrency) {
  const live = txs.filter((t) => isLive(t) && !isTransfer(t) && t.currency === currency);
  const expenses = live.filter((t) => t.kind === "expense");
  const byDay = new Map<string, { income: number; expense: number; saving: number }>();
  const byJalaliMonth = new Map<string, { income: number; expense: number; saving: number }>();
  for (const t of live) {
    for (const [map, key] of [[byDay, t.local_date], [byJalaliMonth, jalaliKey(t.local_date)]] as const) {
      const cur = map.get(key) ?? { income: 0, expense: 0, saving: 0 };
      cur[t.kind] += t.amount_minor;
      map.set(key, cur);
    }
  }
  const series = (map: Map<string, { income: number; expense: number; saving: number }>) =>
    [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, v]) => ({
      key, income_minor: v.income, expense_minor: v.expense, saving_minor: v.saving,
      net_minor: v.income - v.expense,
      savings_rate_pct: v.income > 0 ? round1((v.saving / v.income) * 100) : null,
    }));
  return {
    currency,
    overview: overview(txs, currency),
    expense_by_category: groupSum(txs, currency, "expense", (t) => t.category),
    expense_by_subcategory: groupSum(txs, currency, "expense",
      (t) => t.subcategory ? `${t.category} / ${t.subcategory}` : t.category),
    income_by_category: groupSum(txs, currency, "income", (t) => t.category),
    expense_by_payment_method: groupSum(txs, currency, "expense", (t) => t.payment_method ?? ""),
    expense_by_account: groupSum(txs, currency, "expense",
      (t) => t.account_id == null ? "بدون حساب" : String(t.account_id)),
    // Necessity is user-set only: "unset" is its own bucket, never guessed.
    expense_by_necessity: groupSum(txs, currency, "expense", (t) => t.necessity ?? "unset"),
    daily_series: series(byDay),
    jalali_monthly_series: series(byJalaliMonth),
    top_expenses: [...expenses]
      .sort((a, b) => b.amount_minor - a.amount_minor)
      .slice(0, 10)
      .map((t) => ({
        id: t.id ?? null, local_date: t.local_date, jalali: gregorianToJalali(t.local_date),
        category: t.category, subcategory: t.subcategory ?? "",
        amount_minor: t.amount_minor, necessity: t.necessity ?? null,
      })),
    avg_expense_minor: expenses.length
      ? Math.round(expenses.reduce((s, t) => s + t.amount_minor, 0) / expenses.length) : null,
  };
}

export function savingsGoalProgress(input: {
  targetMinor: number; savedMinor: number;
  deadline?: string | null; today: string;
  monthlyContributionMinor?: number | null;
}) {
  const remaining = Math.max(0, input.targetMinor - input.savedMinor);
  const pct = input.targetMinor > 0 ? round1((input.savedMinor / input.targetMinor) * 100) : null;
  let monthsLeft: number | null = null;
  let requiredMonthly: number | null = null;
  let etaDate: string | null = null;
  if (input.deadline && input.deadline > input.today) {
    monthsLeft = Math.max(1, Math.ceil(diffDays(input.today, input.deadline) / 30.44));
    requiredMonthly = Math.ceil(remaining / monthsLeft);
  }
  if (input.monthlyContributionMinor && input.monthlyContributionMinor > 0 && remaining > 0) {
    const months = Math.ceil(remaining / input.monthlyContributionMinor);
    etaDate = addDays(input.today, Math.round(months * 30.44));
  }
  return {
    target_minor: input.targetMinor, saved_minor: input.savedMinor,
    remaining_minor: remaining, progress_pct: pct,
    reached: input.savedMinor >= input.targetMinor,
    months_left: monthsLeft, required_monthly_minor: requiredMonthly, eta_date: etaDate,
  };
}

/**
 * Behavioral spending from user-entered emotion/urge/planned fields only.
 * No inference: rows without an emotion are reported as unrecorded.
 */
export function behavioralSpending(txs: FinTx[], currency: FinCurrency) {
  const expenses = txs.filter(
    (t) => isLive(t) && !isTransfer(t) && t.currency === currency && t.kind === "expense"
  );
  const byEmotion = new Map<string, { total: number; count: number; impulsive: number; urgeSum: number; urgeN: number }>();
  let unrecorded = 0, unrecordedTotal = 0;
  let planned = 0, unplanned = 0, plannedUnknown = 0;
  for (const t of expenses) {
    if (t.is_planned === true || t.is_planned === 1) planned += t.amount_minor;
    else if (t.is_planned === false || t.is_planned === 0) unplanned += t.amount_minor;
    else plannedUnknown += t.amount_minor;
    const emotion = (t.emotion_before ?? "").trim();
    if (!emotion) { unrecorded++; unrecordedTotal += t.amount_minor; continue; }
    const cur = byEmotion.get(emotion) ?? { total: 0, count: 0, impulsive: 0, urgeSum: 0, urgeN: 0 };
    cur.total += t.amount_minor; cur.count++;
    if (t.necessity === "impulsive") cur.impulsive += t.amount_minor;
    if (t.urge_score != null) { cur.urgeSum += t.urge_score; cur.urgeN++; }
    byEmotion.set(emotion, cur);
  }
  return {
    currency,
    note: "فقط بر اساس احساس/ضرورتِ ثبت‌شده توسط خودت؛ هیچ استنتاجی انجام نمی‌شود.",
    by_emotion_before: [...byEmotion.entries()]
      .map(([emotion, v]) => ({
        emotion, total_minor: v.total, count: v.count,
        avg_minor: Math.round(v.total / v.count),
        user_tagged_impulsive_minor: v.impulsive,
        avg_urge_score: v.urgeN ? round1(v.urgeSum / v.urgeN) : null,
      }))
      .sort((a, b) => b.total_minor - a.total_minor),
    emotion_unrecorded: { count: unrecorded, total_minor: unrecordedTotal },
    planned_minor: planned, unplanned_minor: unplanned, planned_unknown_minor: plannedUnknown,
  };
}

/** Insights with the actual period amounts behind every statement. */
export function insights(current: FinTx[], previous: FinTx[], currency: FinCurrency) {
  const cur = overview(current, currency);
  const prev = overview(previous, currency);
  const delta = (a: number, b: number) => ({
    current_minor: a, previous_minor: b, delta_minor: a - b,
    delta_pct: b !== 0 ? round1(((a - b) / Math.abs(b)) * 100) : null,
  });
  const catNow = new Map(analytics(current, currency).expense_by_category.map((c) => [c.key, c.total_minor]));
  const catPrev = new Map(analytics(previous, currency).expense_by_category.map((c) => [c.key, c.total_minor]));
  const categoryChanges = [...new Set([...catNow.keys(), ...catPrev.keys()])]
    .map((category) => ({ category, ...delta(catNow.get(category) ?? 0, catPrev.get(category) ?? 0) }))
    .sort((a, b) => Math.abs(b.delta_minor) - Math.abs(a.delta_minor));
  const impulsive = current
    .filter((t) => isLive(t) && !isTransfer(t) && t.currency === currency &&
      t.kind === "expense" && t.necessity === "impulsive")
    .reduce((s, t) => s + t.amount_minor, 0);
  const necessityUnset = current
    .filter((t) => isLive(t) && !isTransfer(t) && t.currency === currency &&
      t.kind === "expense" && !t.necessity)
    .reduce((s, t) => s + t.amount_minor, 0);
  return {
    currency,
    income: delta(cur.income_minor, prev.income_minor),
    expense: delta(cur.expense_minor, prev.expense_minor),
    saving: delta(cur.saving_minor, prev.saving_minor),
    net: delta(cur.net_minor, prev.net_minor),
    savings_rate_pct: { current: cur.savings_rate_pct, previous: prev.savings_rate_pct },
    biggest_category_changes: categoryChanges.slice(0, 5),
    user_tagged_impulsive_minor: impulsive,
    necessity_unset_minor: necessityUnset,
    zero_income: cur.income_minor === 0,
  };
}

// --- Forecasting ---
export interface ForecastInput {
  /** Daily net (income-expense) minor units over the observed window. */
  dailyNetMinor: number[];
  currentBalanceMinor: number;
  horizonDays: number;
  /** Known upcoming recurring amounts inside the horizon (user/templates). */
  recurringIncomeMinor?: number;
  recurringExpenseMinor?: number;
  /** Optional user assumption multiplier on the historical daily mean. */
  dailyNetMultiplier?: number;
}

export function forecast(input: ForecastInput) {
  const xs = input.dailyNetMinor.filter((n) => Number.isFinite(n));
  const horizon = Math.max(1, Math.min(366, Math.trunc(input.horizonDays)));
  const mean = xs.length ? xs.reduce((s, n) => s + n, 0) / xs.length : 0;
  const variance = xs.length > 1
    ? xs.reduce((s, n) => s + (n - mean) ** 2, 0) / (xs.length - 1) : 0;
  const sd = Math.sqrt(variance);
  const multiplier = input.dailyNetMultiplier ?? 1;
  const recurringNet = (input.recurringIncomeMinor ?? 0) - (input.recurringExpenseMinor ?? 0);
  const expectedChange = Math.round(mean * multiplier * horizon + recurringNet);
  // Uncertainty band: ±1 sd of the daily mean scaled over the horizon.
  const band = Math.round(sd * Math.sqrt(horizon));
  return {
    horizon_days: horizon,
    observed_days: xs.length,
    daily_net_mean_minor: Math.round(mean),
    daily_net_stddev_minor: Math.round(sd),
    current_balance_minor: input.currentBalanceMinor,
    recurring_income_minor: input.recurringIncomeMinor ?? 0,
    recurring_expense_minor: input.recurringExpenseMinor ?? 0,
    expected_change_minor: expectedChange,
    expected_balance_minor: input.currentBalanceMinor + expectedChange,
    low_balance_minor: input.currentBalanceMinor + expectedChange - band,
    high_balance_minor: input.currentBalanceMinor + expectedChange + band,
    assumptions: [
      "میانگین خالص روزانه دوره مشاهده‌شده در افق پیش‌بینی تکرار می‌شود",
      multiplier !== 1 ? `ضریب فرضی کاربر روی میانگین روزانه: ${multiplier}` : "بدون ضریب فرضی اضافه",
      "تراکنش‌های تکرارشونده شناخته‌شده جدا اضافه/کم شده‌اند",
      "بازه عدم‌قطعیت ±۱ انحراف معیار روزانه × جذر تعداد روزهاست؛ تضمین نیست",
    ],
    uncertainty: xs.length < 7
      ? "داده مشاهده‌شده کمتر از ۷ روز است؛ پیش‌بینی بسیار نامطمئن است."
      : xs.length < 30
        ? "داده مشاهده‌شده کمتر از ۳۰ روز است؛ با احتیاط تفسیر شود."
        : "بر اساس دست‌کم ۳۰ روز داده؛ باز هم برآورد است، نه قطعیت.",
  };
}

/** Daily net series (zero-filled) for a currency over [from, to]. */
export function dailyNetSeries(txs: FinTx[], currency: FinCurrency, from: string, to: string): number[] {
  const map = new Map<string, number>();
  for (const t of txs) {
    if (!isLive(t) || isTransfer(t) || t.currency !== currency) continue;
    if (t.local_date < from || t.local_date > to) continue;
    const signed = t.kind === "income" ? t.amount_minor : t.kind === "expense" ? -t.amount_minor : 0;
    map.set(t.local_date, (map.get(t.local_date) ?? 0) + signed);
  }
  const out: number[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(map.get(d) ?? 0);
  return out;
}

// --- Cross-journal (descriptive only; trading P&L never becomes cash) ---
export function pearson(pairs: [number, number][]): number | null {
  const xs = pairs.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b));
  if (xs.length < 3) return null;
  const mx = xs.reduce((s, p) => s + p[0], 0) / xs.length;
  const my = xs.reduce((s, p) => s + p[1], 0) / xs.length;
  let num = 0, dx = 0, dy = 0;
  for (const [a, b] of xs) { num += (a - mx) * (b - my); dx += (a - mx) ** 2; dy += (b - my) ** 2; }
  if (dx === 0 || dy === 0) return null;
  return Math.round((num / Math.sqrt(dx * dy)) * 1000) / 1000;
}

export interface CrossDay {
  local_date: string;
  expense_minor: number;
  income_minor: number;
  mood_avg: number | null;
  sleep_quality_avg: number | null;
  activity_minutes: number | null;
  trading_pnl_usdt: number | null; // separate ledger, never added to income
}

export function crossJournal(days: CrossDay[], financeTxs: FinTx[], currency: FinCurrency) {
  const corr = (pick: (d: CrossDay) => number | null) => {
    const pairs = days
      .map((d) => [d.expense_minor, pick(d)] as [number, number | null])
      .filter((p): p is [number, number] => p[1] !== null);
    return { r: pearson(pairs), n_days: pairs.length };
  };
  const tradingIncomeCategory = financeTxs
    .filter((t) => isLive(t) && !isTransfer(t) && t.currency === currency &&
      t.kind === "income" && /ترید|trade/i.test(t.category))
    .reduce((s, t) => s + t.amount_minor, 0);
  const tradingPnlTotal = days.reduce((s, d) => s + (d.trading_pnl_usdt ?? 0), 0);
  return {
    currency,
    days,
    expense_vs_mood: corr((d) => d.mood_avg),
    expense_vs_sleep_quality: corr((d) => d.sleep_quality_avg),
    expense_vs_activity_minutes: corr((d) => d.activity_minutes),
    expense_vs_trading_pnl: corr((d) => d.trading_pnl_usdt),
    trading: {
      pnl_usdt_total: Math.round(tradingPnlTotal * 100) / 100,
      finance_income_trading_category_minor: tradingIncomeCategory,
      double_count_warning: tradingPnlTotal !== 0 && tradingIncomeCategory > 0
        ? "هم سود ترید در ژورنال ترید هست هم درآمد با دسته ترید در مالی؛ سود ترید را دوباره به‌عنوان درآمد نقدی جمع نکن، مگر وقتی واقعاً برداشت/واریز نقدی شده باشد."
        : null,
      rule: "سود/زیان ترید دفتر جداست و در درآمد مالی جمع نمی‌شود؛ فقط واریز/برداشت نقدی واقعی در مالی ثبت شود.",
    },
    note: "همبستگی توصیفی است، نه علت و معلول؛ روزهای بدون داده حذف شده‌اند و n گزارش شده است.",
  };
}

// --- CSV import / export ---
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === "," || ch === "\t") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

export const CSV_FIELDS = [
  "local_date", "kind", "currency", "category", "subcategory", "amount",
  "payment_method", "account", "necessity", "merchant", "note",
  "emotion_before", "emotion_after", "urge_score", "is_planned",
  "original_currency", "original_amount", "fx_rate", "normalized_currency",
] as const;
export type CsvField = (typeof CSV_FIELDS)[number];

const HEADER_ALIASES: Record<string, CsvField> = {
  date: "local_date", local_date: "local_date", "تاریخ": "local_date",
  kind: "kind", type: "kind", "نوع": "kind",
  currency: "currency", "ارز": "currency",
  category: "category", "دسته": "category", "دسته‌بندی": "category",
  subcategory: "subcategory", "زیردسته": "subcategory",
  amount: "amount", "مبلغ": "amount",
  payment_method: "payment_method", "روش پرداخت": "payment_method",
  account: "account", account_name: "account", "حساب": "account",
  necessity: "necessity", "ضرورت": "necessity",
  merchant: "merchant", "فروشنده": "merchant",
  note: "note", "توضیح": "note", "یادداشت": "note",
  emotion_before: "emotion_before", "احساس قبل": "emotion_before",
  emotion_after: "emotion_after", "احساس بعد": "emotion_after",
  urge_score: "urge_score", is_planned: "is_planned",
  original_currency: "original_currency", original_amount: "original_amount",
  fx_rate: "fx_rate", normalized_currency: "normalized_currency",
};

/** Suggest a column mapping from header names (user can override). */
export function detectCsvMapping(headers: string[]): Partial<Record<CsvField, number>> {
  const mapping: Partial<Record<CsvField, number>> = {};
  headers.forEach((h, i) => {
    const field = HEADER_ALIASES[h.trim().toLowerCase()] ?? HEADER_ALIASES[h.trim()];
    if (field && mapping[field] === undefined) mapping[field] = i;
  });
  return mapping;
}

const KIND_ALIASES: Record<string, FinKind> = {
  expense: "expense", income: "income", saving: "saving",
  "خرج": "expense", "هزینه": "expense", "درآمد": "income", "پس‌انداز": "saving",
};
const NECESSITY_ALIASES: Record<string, Necessity> = {
  essential: "essential", adjustable: "adjustable", optional: "optional", impulsive: "impulsive",
  "ضروری": "essential", "قابل تنظیم": "adjustable", "اختیاری": "optional", "تکانشی": "impulsive",
};

/** Deterministic duplicate key for one transaction. */
export function duplicateKey(t: {
  local_date: string; kind: string; currency: string;
  amount_minor: number; category: string; note?: string; account_id?: number | null;
}): string {
  return [t.local_date, t.kind, t.currency, t.amount_minor,
    t.category.trim(), (t.note ?? "").trim(), t.account_id ?? ""].join("|");
}

export interface ImportRow {
  line: number;
  tx: FinTx & { account_name: string };
  duplicate_key: string;
  duplicate: boolean;
}
export interface ImportPreview {
  headers: string[];
  mapping: Partial<Record<CsvField, number>>;
  valid: ImportRow[];
  errors: { line: number; message: string }[];
  duplicate_count: number;
  total_rows: number;
}

/**
 * Validate CSV text into importable rows. Dates may be Gregorian
 * YYYY-MM-DD or Jalali YYYY/MM/DD (year < 1700 is read as Jalali).
 * Amounts accept Persian/Arabic digits and thousand separators.
 */
export function previewImport(
  csvText: string,
  mappingOverride?: Partial<Record<CsvField, number>>,
  existingKeys: Set<string> = new Set()
): ImportPreview {
  const rows = parseCsv(csvText);
  if (rows.length === 0) {
    return { headers: [], mapping: {}, valid: [], errors: [{ line: 0, message: "فایل خالی است" }], duplicate_count: 0, total_rows: 0 };
  }
  const headers = rows[0]!.map((h) => h.trim());
  const mapping = { ...detectCsvMapping(headers), ...(mappingOverride ?? {}) };
  const errors: { line: number; message: string }[] = [];
  const valid: ImportRow[] = [];
  const seen = new Set<string>();
  const get = (row: string[], field: CsvField) => {
    const idx = mapping[field];
    return idx === undefined ? "" : (row[idx] ?? "").trim();
  };
  const num = (raw: string): number | null => {
    const cleaned = raw
      .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
      .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
      .replace(/[,٬\s]/g, "");
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  };

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i]!;
    const line = i + 1;
    const rawDate = get(row, "local_date").replace(/\//g, "-");
    const dm = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(rawDate);
    if (!dm) { errors.push({ line, message: `تاریخ نامعتبر: ${rawDate || "(خالی)"}` }); continue; }
    const y = Number(dm[1]), mo = Number(dm[2]), d = Number(dm[3]);
    const localDate = y < 1700 ? jalaliToGregorian(y, mo, d)
      : `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const kind = KIND_ALIASES[get(row, "kind").toLowerCase()] ?? KIND_ALIASES[get(row, "kind")];
    if (!kind) { errors.push({ line, message: `نوع نامعتبر: ${get(row, "kind") || "(خالی)"}` }); continue; }
    const currencyRaw = (get(row, "currency") || "IRT").toUpperCase();
    if (!["IRT", "USD", "USDT"].includes(currencyRaw)) {
      errors.push({ line, message: `ارز نامعتبر: ${currencyRaw}` }); continue;
    }
    const currency = currencyRaw as FinCurrency;
    const category = get(row, "category");
    if (!category) { errors.push({ line, message: "دسته خالی است" }); continue; }
    const amount = num(get(row, "amount"));
    if (amount === null || amount <= 0) {
      errors.push({ line, message: `مبلغ نامعتبر: ${get(row, "amount") || "(خالی)"}` }); continue;
    }
    const necessityRaw = get(row, "necessity");
    const necessity = necessityRaw
      ? NECESSITY_ALIASES[necessityRaw.toLowerCase()] ?? NECESSITY_ALIASES[necessityRaw] ?? null
      : null;
    if (necessityRaw && !necessity) {
      errors.push({ line, message: `ضرورت نامعتبر: ${necessityRaw}` }); continue;
    }
    const urge = num(get(row, "urge_score"));
    const plannedRaw = get(row, "is_planned").toLowerCase();
    const tx: FinTx & { account_name: string } = {
      local_date: localDate, kind, currency, category,
      subcategory: get(row, "subcategory"),
      amount_minor: toMinor(amount, currency),
      payment_method: get(row, "payment_method"),
      account_name: get(row, "account"),
      necessity,
      merchant: get(row, "merchant"),
      note: get(row, "note"),
      emotion_before: get(row, "emotion_before"),
      emotion_after: get(row, "emotion_after"),
      urge_score: urge !== null && urge >= 1 && urge <= 10 ? Math.round(urge) : null,
      is_planned: ["1", "true", "بله", "برنامه‌ریزی‌شده"].includes(plannedRaw) ? true
        : ["0", "false", "نه", "بدون برنامه"].includes(plannedRaw) ? false : null,
    };
    const key = duplicateKey(tx);
    const duplicate = existingKeys.has(key) || seen.has(key);
    seen.add(key);
    valid.push({ line, tx, duplicate_key: key, duplicate });
  }
  return {
    headers, mapping, valid, errors,
    duplicate_count: valid.filter((v) => v.duplicate).length,
    total_rows: Math.max(0, rows.length - 1),
  };
}

/** Export rows (objects) for CSV/TSV; Jalali date included beside Gregorian. */
export function exportRows(txs: (FinTx & { account_name?: string })[]) {
  return txs.filter(isLive).map((t) => {
    const j = gregorianToJalali(t.local_date);
    return {
      local_date: t.local_date,
      jalali_date: `${j.jy}/${String(j.jm).padStart(2, "0")}/${String(j.jd).padStart(2, "0")}`,
      kind: t.kind, currency: t.currency, category: t.category,
      subcategory: t.subcategory ?? "",
      amount: fromMinor(t.amount_minor, t.currency),
      payment_method: t.payment_method ?? "",
      account: t.account_name ?? (t.account_id ?? ""),
      necessity: t.necessity ?? "",
      merchant: t.merchant ?? "",
      is_transfer: isTransfer(t) ? 1 : 0,
      emotion_before: t.emotion_before ?? "", emotion_after: t.emotion_after ?? "",
      urge_score: t.urge_score ?? "",
      is_planned: t.is_planned === null || t.is_planned === undefined ? "" : t.is_planned ? 1 : 0,
      original_currency: t.original_currency ?? "",
      original_amount: t.original_currency && t.original_amount_minor
        ? fromMinor(t.original_amount_minor, t.original_currency) : "",
      fx_rate: t.fx_rate ?? "",
      normalized_currency: t.normalized_currency ?? "",
      normalized_amount: t.normalized_currency && t.normalized_amount_minor
        ? fromMinor(t.normalized_amount_minor, t.normalized_currency) : "",
      note: t.note ?? "",
    };
  });
}
