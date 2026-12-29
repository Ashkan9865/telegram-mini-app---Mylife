import { addDaysIso, isoToJalali, jalaliMonthDays, jalaliToIso } from "./format.ts";
import { normalizeNumericText } from "./numbers.ts";

/**
 * Finance journal V1.2.0 — frontend pure helpers.
 * Necessity/emotion are user-set only; empty form fields stay null
 * (not recorded) in the payload, never guessed from the category.
 */

export type FinCurrency = "IRT" | "USD" | "USDT";
export type FinKind = "expense" | "income" | "saving";
export type Necessity = "essential" | "adjustable" | "optional" | "impulsive";
export type AccountType =
  | "cash" | "bank" | "card" | "wallet" | "crypto" | "investment" | "loan" | "other";
export type BudgetPeriod = "daily" | "weekly" | "monthly" | "custom";

export const NECESSITY_LABEL: Record<Necessity, string> = {
  essential: "ضروری",
  adjustable: "قابل تنظیم",
  optional: "اختیاری",
  impulsive: "تکانشی",
};
export const ACCOUNT_TYPE_LABEL: Record<AccountType, string> = {
  cash: "نقدی", bank: "بانکی", card: "کارت", wallet: "کیف پول",
  crypto: "کریپتو", investment: "سرمایه‌گذاری", loan: "وام/بدهی", other: "سایر",
};
export const BUDGET_PERIOD_LABEL: Record<BudgetPeriod, string> = {
  daily: "روزانه", weekly: "هفتگی", monthly: "ماهانه (شمسی)", custom: "سفارشی",
};
export const KIND_LABEL: Record<FinKind, string> = {
  expense: "خرج", income: "درآمد", saving: "پس‌انداز",
};

export interface FinAccount {
  id: number; name: string; currency: FinCurrency; account_type: AccountType;
  institution: string; opening_balance: number; balance: number;
  balance_minor: number; is_active: boolean;
  last_reconciled_at: string | null; reconciled_balance: number | null;
}

export interface FinOverview {
  currency: FinCurrency;
  income_minor: number; expense_minor: number; saving_minor: number;
  net_minor: number; net_after_saving_minor: number;
  savings_rate_pct: number | null; net_rate_pct: number | null;
  expense_ratio_pct: number | null; tx_count: number; transfer_count: number;
}

export const fromMinor = (minor: number, currency: FinCurrency) =>
  currency === "IRT" ? minor : Math.round(minor) / 100;

/** Percent label that stays honest at zero income (server sends null). */
export function pctLabel(pct: number | null | undefined): string {
  return pct === null || pct === undefined || !Number.isFinite(pct)
    ? "— (درآمد صفر)"
    : `${pct.toLocaleString("en-US", { maximumFractionDigits: 1 })}٪`;
}

export type RangePreset = "today" | "week" | "jalali_month" | "last_90" | "custom";

/** Gregorian [from,to] for a preset; monthly preset is the Jalali month. */
export function rangeForPreset(preset: RangePreset, todayIso: string): { from: string; to: string } {
  if (preset === "today") return { from: todayIso, to: todayIso };
  if (preset === "week") {
    const dow = new Date(`${todayIso}T12:00:00Z`).getUTCDay(); // 6 = Saturday
    const start = addDaysIso(todayIso, -((dow + 1) % 7));
    return { from: start, to: addDaysIso(start, 6) };
  }
  if (preset === "jalali_month") {
    const j = isoToJalali(todayIso);
    if (!j) return { from: todayIso, to: todayIso };
    return {
      from: jalaliToIso(j.jy, j.jm, 1),
      to: jalaliToIso(j.jy, j.jm, jalaliMonthDays(j.jy, j.jm)),
    };
  }
  return { from: addDaysIso(todayIso, -89), to: todayIso };
}

export interface TxFormState {
  kind: FinKind;
  currency: FinCurrency;
  amount: string;
  category: string;
  subcategory: string;
  paymentMethod: string;
  accountId: string; // "" = none
  necessity: Necessity | ""; // "" = user did not set it
  merchant: string;
  emotionBefore: string;
  emotionAfter: string;
  urgeScore: string; // "" = not recorded
  planned: "" | "yes" | "no";
  localDate: string; // Gregorian ISO; Jalali input converts before here
  note: string;
  recurring: "" | "daily" | "weekly" | "monthly";
  useConversion: boolean;
  originalCurrency: FinCurrency;
  originalAmount: string;
  fxRate: string;
  normalizedCurrency: FinCurrency;
}

export const emptyTxForm = (todayIso: string): TxFormState => ({
  kind: "expense", currency: "IRT", amount: "", category: "", subcategory: "",
  paymentMethod: "", accountId: "", necessity: "", merchant: "",
  emotionBefore: "", emotionAfter: "", urgeScore: "", planned: "",
  localDate: todayIso, note: "", recurring: "",
  useConversion: false, originalCurrency: "USD", originalAmount: "",
  fxRate: "", normalizedCurrency: "IRT",
});

const num = (raw: string): number | null => {
  const cleaned = normalizeNumericText(raw).replace(/[,٬\s]/g, "");
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
};

export function canSaveTx(f: TxFormState): boolean {
  const amount = num(f.amount);
  if (amount === null || amount <= 0 || !f.category.trim()) return false;
  if (f.useConversion) {
    const original = num(f.originalAmount);
    const rate = num(f.fxRate);
    if (original === null || original <= 0 || rate === null || rate <= 0) return false;
    if (f.originalCurrency === f.normalizedCurrency && rate !== 1) return false;
  }
  return true;
}

/** API payload; unset user fields are explicit null, never inferred. */
export function txPayload(f: TxFormState) {
  const urge = num(f.urgeScore);
  return {
    kind: f.kind,
    currency: f.currency,
    category: f.category.trim(),
    subcategory: f.subcategory.trim(),
    amount: num(f.amount) ?? 0,
    payment_method: f.paymentMethod.trim(),
    account_id: f.accountId ? Number(f.accountId) : null,
    necessity: f.necessity === "" ? null : f.necessity,
    merchant: f.merchant.trim(),
    emotion_before: f.emotionBefore.trim(),
    emotion_after: f.emotionAfter.trim(),
    urge_score: urge !== null && urge >= 1 && urge <= 10 ? Math.round(urge) : null,
    is_planned: f.planned === "" ? null : f.planned === "yes",
    local_date: f.localDate,
    note: f.note.trim(),
    ...(f.recurring
      ? { recurrence_rule: { type: f.recurring, interval: 1, weekdays: [], skip_holidays: false, skip_weekends: false } }
      : {}),
    ...(f.useConversion
      ? {
          conversion: {
            original_currency: f.originalCurrency,
            original_amount: num(f.originalAmount) ?? 0,
            fx_rate: num(f.fxRate) ?? 0,
            normalized_currency: f.normalizedCurrency,
          },
        }
      : {}),
  };
}

export interface BudgetFormState {
  name: string; category: string; subcategory: string;
  necessity: Necessity | ""; currency: FinCurrency;
  periodType: BudgetPeriod; periodStart: string; periodEnd: string;
  limit: string; alertThresholdPct: string; rollover: boolean; isTemplate: boolean;
}

export const emptyBudgetForm = (todayIso: string): BudgetFormState => ({
  name: "", category: "", subcategory: "", necessity: "", currency: "IRT",
  periodType: "monthly", periodStart: todayIso, periodEnd: addDaysIso(todayIso, 29),
  limit: "", alertThresholdPct: "80", rollover: false, isTemplate: false,
});

export function budgetPayload(f: BudgetFormState) {
  const threshold = num(f.alertThresholdPct);
  return {
    name: f.name.trim(), category: f.category.trim(),
    subcategory: f.subcategory.trim(),
    necessity: f.necessity === "" ? null : f.necessity,
    currency: f.currency, period_type: f.periodType,
    ...(f.periodType === "custom"
      ? { period_start: f.periodStart, period_end: f.periodEnd } : {}),
    limit: num(f.limit) ?? 0,
    alert_threshold_pct: threshold !== null && threshold > 0 && threshold <= 100 ? threshold : 80,
    rollover: f.rollover, is_template: f.isTemplate,
  };
}

export function budgetStatusLabel(status: string): string {
  return status === "over" ? "از سقف گذشته"
    : status === "warning" ? "نزدیک سقف"
    : status === "ok" ? "در محدوده" : "بدون سقف";
}

/**
 * Typing-only suggestions: nothing is offered until the user types,
 * matches are substring-based and the exact current value is hidden.
 * (SuggestionInput onlyWhileTyping enforces the same in the UI.)
 */
export function typingSuggestions(values: string[], query: string, limit = 8): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    const value = v.trim();
    if (!value || value.toLowerCase() === q || seen.has(value)) continue;
    if (!value.toLowerCase().includes(q)) continue;
    seen.add(value);
    out.push(value);
    if (out.length >= limit) break;
  }
  return out;
}

export const CSV_IMPORT_FIELDS = [
  "local_date", "kind", "currency", "category", "subcategory", "amount",
  "payment_method", "account", "necessity", "merchant", "note",
  "emotion_before", "emotion_after", "urge_score", "is_planned",
] as const;

export function financeQuery(from: string, to: string, currency: FinCurrency): string {
  return `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&currency=${currency}`;
}
