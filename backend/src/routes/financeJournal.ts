import { z } from "zod";
import type { Env } from "../types.ts";
import { AppError } from "../lib/errors.ts";
import { buildCsv } from "../lib/csv.ts";
import {
  ACCOUNT_TYPES, BUDGET_PERIODS, NECESSITIES,
  accountBalanceMinor, addDays, analytics, behavioralSpending,
  budgetPeriodRange, budgetProgress, budgetSpent, crossJournal,
  dailyNetSeries, diffDays, duplicateKey, exportRows, forecast,
  fromMinor, gregorianToJalali, insights, normalizeCurrency,
  normalizedOverview, overview, previewImport, reconcile,
  savingsGoalProgress, toMinor, transferLegs,
  type BudgetPeriod, type CrossDay, type CsvField, type FinCurrency,
  type FinTx, type Necessity,
} from "../lib/financeJournal.ts";
import { occurrenceDatesBetween, parseRecurrenceRule, readPhase13Settings } from "../lib/phase13.ts";
import { isValidIsoDateString, nowIso, toLocalDate } from "../lib/time.ts";
import { isoDateTimeSchema, parseBody, parsePositiveIntId } from "../lib/validation.ts";
import { assertFinanceAccount } from "./finance.ts";

/**
 * Finance journal V1.2.0 — additive layer over finance_logs/accounts/
 * goals (migration 0015). Legacy /api/finance* endpoints keep working
 * untouched; everything here lives under /api/finance-journal/*.
 *
 * Parent registration (index.ts, inside the authenticated /api block,
 * before the generic /api/finance/:id match is fine either way):
 *
 *   import { routeFinanceJournal } from "./routes/financeJournal.ts";
 *   const finJournal = await routeFinanceJournal(request, env, tz);
 *   if (finJournal) {
 *     return "csv" in finJournal
 *       ? csvResponse(finJournal.csv, finJournal.filename, cors)
 *       : jsonResponse(finJournal.body, cors, finJournal.status);
 *   }
 *
 * POST creates should additionally be wrapped in idempotent(...) by the
 * parent if desired, matching the existing finance routes.
 */

const currencySchema = z.enum(["IRT", "USD", "USDT"]);
const necessitySchema = z.enum(["essential", "adjustable", "optional", "impulsive"]);
const isoDateSchema = z.string().refine(isValidIsoDateString, "تاریخ باید YYYY-MM-DD معتبر باشد");
const money = z.number().positive().max(100_000_000_000);

type Row = Record<string, unknown>;

function rowToTx(r: Row): FinTx {
  return {
    id: Number(r.id),
    local_date: String(r.local_date),
    kind: r.kind as FinTx["kind"],
    currency: r.currency as FinCurrency,
    category: String(r.category),
    subcategory: String(r.subcategory ?? ""),
    amount_minor: Number(r.amount_minor),
    payment_method: String(r.payment_method ?? ""),
    account_id: r.account_id === null || r.account_id === undefined ? null : Number(r.account_id),
    goal_id: r.goal_id === null || r.goal_id === undefined ? null : Number(r.goal_id),
    is_transfer: Boolean(r.is_transfer),
    is_template: Boolean(r.is_template),
    deleted_at: (r.deleted_at as string | null) ?? null,
    necessity: (r.necessity as Necessity | null) ?? null,
    merchant: String(r.merchant ?? ""),
    emotion_before: String(r.emotion_before ?? ""),
    emotion_after: String(r.emotion_after ?? ""),
    urge_score: r.urge_score === null || r.urge_score === undefined ? null : Number(r.urge_score),
    is_planned: r.is_planned === null || r.is_planned === undefined ? null : Boolean(r.is_planned),
    original_currency: (r.original_currency as FinCurrency | null) ?? null,
    original_amount_minor: r.original_amount_minor == null ? null : Number(r.original_amount_minor),
    fx_rate: r.fx_rate == null ? null : Number(r.fx_rate),
    normalized_currency: (r.normalized_currency as FinCurrency | null) ?? null,
    normalized_amount_minor: r.normalized_amount_minor == null ? null : Number(r.normalized_amount_minor),
    note: String(r.note ?? ""),
  };
}

function txView(r: Row) {
  const t = rowToTx(r);
  return {
    ...r,
    is_template: Boolean(r.is_template),
    is_transfer: Boolean(r.is_transfer),
    is_planned: t.is_planned,
    amount: fromMinor(t.amount_minor, t.currency),
    jalali: gregorianToJalali(t.local_date),
    original_amount: t.original_currency && t.original_amount_minor
      ? fromMinor(t.original_amount_minor, t.original_currency) : null,
    normalized_amount: t.normalized_currency && t.normalized_amount_minor
      ? fromMinor(t.normalized_amount_minor, t.normalized_currency) : null,
  };
}

interface Range { from: string; to: string; currency: FinCurrency }
function parseRange(request: Request, tz: string, defaultDays = 30): Range {
  const url = new URL(request.url);
  const today = toLocalDate(new Date(), tz);
  const from = url.searchParams.get("from") || addDays(today, -(defaultDays - 1));
  const to = url.searchParams.get("to") || today;
  if (!isValidIsoDateString(from) || !isValidIsoDateString(to) || from > to) {
    throw new AppError("بازه تاریخ نامعتبر است", 400, "VALIDATION_ERROR");
  }
  if (diffDays(from, to) > 366 * 3) {
    throw new AppError("بازه بیش از سه سال است", 400, "VALIDATION_ERROR");
  }
  const cur = url.searchParams.get("currency") || "IRT";
  if (!["IRT", "USD", "USDT"].includes(cur)) {
    throw new AppError("ارز نامعتبر است", 400, "VALIDATION_ERROR");
  }
  return { from, to, currency: cur as FinCurrency };
}

async function loadTxs(env: Env, from: string, to: string): Promise<FinTx[]> {
  const res = await env.DB.prepare(
    `SELECT * FROM finance_logs
     WHERE deleted_at IS NULL AND is_template = 0 AND local_date BETWEEN ? AND ?
     ORDER BY local_date ASC, id ASC`
  ).bind(from, to).all<Row>();
  return res.results.map(rowToTx);
}

async function loadAccounts(env: Env) {
  const [accounts, txs] = await Promise.all([
    env.DB.prepare("SELECT * FROM finance_accounts ORDER BY sort_order ASC, id ASC").all<Row>(),
    env.DB.prepare(
      "SELECT * FROM finance_logs WHERE deleted_at IS NULL AND is_template = 0"
    ).all<Row>(),
  ]);
  const all = txs.results.map(rowToTx);
  return accounts.results.map((a) => {
    const currency = a.currency as FinCurrency;
    const opening = Number(a.opening_balance_minor);
    const balance = accountBalanceMinor(opening, Number(a.id), currency, all);
    return {
      id: Number(a.id), name: String(a.name), currency,
      account_type: String(a.account_type ?? "cash"),
      institution: String(a.institution ?? ""), note: String(a.note ?? ""),
      opening_balance_minor: opening,
      opening_balance: fromMinor(opening, currency),
      balance_minor: balance, balance: fromMinor(balance, currency),
      is_active: Boolean(a.is_active), sort_order: Number(a.sort_order),
      last_reconciled_at: (a.last_reconciled_at as string | null) ?? null,
      reconciled_balance_minor: a.reconciled_balance_minor == null
        ? null : Number(a.reconciled_balance_minor),
      reconciled_balance: a.reconciled_balance_minor == null
        ? null : fromMinor(Number(a.reconciled_balance_minor), currency),
    };
  });
}

// --- Overview / analytics / insights ---
export async function getFinanceJournalOverview(request: Request, env: Env, tz: string) {
  const { from, to, currency } = parseRange(request, tz);
  const days = diffDays(from, to) + 1;
  const prevTo = addDays(from, -1);
  const prevFrom = addDays(prevTo, -(days - 1));
  const [txs, prev, accounts] = await Promise.all([
    loadTxs(env, from, to), loadTxs(env, prevFrom, prevTo), loadAccounts(env),
  ]);
  const url = new URL(request.url);
  const normalizeTo = url.searchParams.get("normalize_to");
  return {
    ok: true, from, to, currency,
    jalali_from: gregorianToJalali(from), jalali_to: gregorianToJalali(to),
    overview: overview(txs, currency),
    // Per-currency overviews: currencies are never summed together.
    by_currency: (["IRT", "USD", "USDT"] as FinCurrency[]).map((c) => overview(txs, c)),
    normalized: normalizeTo && ["IRT", "USD", "USDT"].includes(normalizeTo)
      ? normalizedOverview(txs, normalizeTo as FinCurrency) : null,
    accounts,
    balances_by_currency: (["IRT", "USD", "USDT"] as FinCurrency[]).map((c) => ({
      currency: c,
      balance_minor: accounts.filter((a) => a.is_active && a.currency === c)
        .reduce((s, a) => s + a.balance_minor, 0),
    })),
    insights: insights(txs, prev, currency),
    behavioral: behavioralSpending(txs, currency),
  };
}

export async function getFinanceJournalAnalytics(request: Request, env: Env, tz: string) {
  const { from, to, currency } = parseRange(request, tz, 90);
  const [txs, goals, contributions] = await Promise.all([
    loadTxs(env, from, to),
    env.DB.prepare("SELECT * FROM finance_goals WHERE is_active = 1 ORDER BY priority ASC, id ASC").all<Row>(),
    env.DB.prepare(
      `SELECT goal_id, SUM(amount_minor) AS total FROM finance_logs
       WHERE deleted_at IS NULL AND is_template = 0 AND kind = 'saving' AND goal_id IS NOT NULL
       GROUP BY goal_id`
    ).all<Row>(),
  ]);
  const contrib = new Map(contributions.results.map((r) => [Number(r.goal_id), Number(r.total)]));
  const today = toLocalDate(new Date(), tz);
  return {
    ok: true, from, to, currency,
    analytics: analytics(txs, currency),
    behavioral: behavioralSpending(txs, currency),
    savings_goals: goals.results.map((g) => {
      const cur = g.currency as FinCurrency;
      const saved = Number(g.saved_minor) + (contrib.get(Number(g.id)) ?? 0);
      return {
        id: Number(g.id), name: String(g.name), currency: cur,
        deadline: (g.deadline as string | null) ?? null,
        monthly_contribution: g.monthly_contribution_minor == null
          ? null : fromMinor(Number(g.monthly_contribution_minor), cur),
        ...savingsGoalProgress({
          targetMinor: Number(g.target_minor), savedMinor: saved,
          deadline: (g.deadline as string | null) ?? null, today,
          monthlyContributionMinor: g.monthly_contribution_minor == null
            ? null : Number(g.monthly_contribution_minor),
        }),
      };
    }),
  };
}

// --- Transactions with the V1.2 fields ---
const conversionSchema = z.object({
  original_currency: currencySchema,
  original_amount: money,
  fx_rate: z.number().positive().max(1_000_000_000),
  normalized_currency: currencySchema,
}).strict();

const txSchema = z.object({
  kind: z.enum(["expense", "income", "saving"]),
  currency: currencySchema.default("IRT"),
  category: z.string().trim().min(1).max(80),
  subcategory: z.string().trim().max(80).default(""),
  amount: money,
  payment_method: z.string().trim().max(60).default(""),
  account_id: z.number().int().positive().nullable().optional(),
  goal_id: z.number().int().positive().nullable().optional(),
  // User-set only; omitted/null = not recorded. Never inferred server-side.
  necessity: necessitySchema.nullable().optional(),
  merchant: z.string().trim().max(80).default(""),
  emotion_before: z.string().trim().max(60).default(""),
  emotion_after: z.string().trim().max(60).default(""),
  urge_score: z.number().int().min(1).max(10).nullable().optional(),
  is_planned: z.boolean().nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
  conversion: conversionSchema.optional(),
  recurrence_rule: z.object({
    type: z.enum(["none", "daily", "weekdays", "weekly", "monthly", "custom"]).default("none"),
    interval: z.number().int().min(1).max(52).default(1),
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).default([]),
    month_day: z.number().int().min(1).max(31).nullable().optional(),
    end_date: isoDateSchema.nullable().optional(),
    skip_holidays: z.boolean().default(false),
    skip_weekends: z.boolean().default(false),
  }).strict().optional(),
  is_template: z.boolean().default(false),
  timestamp: isoDateTimeSchema.optional(),
  local_date: isoDateSchema.optional(),
  note: z.string().max(1000).default(""),
}).strict();

function conversionColumns(c: z.infer<typeof conversionSchema> | undefined) {
  if (!c) {
    return { original_currency: null, original_amount_minor: null, fx_rate: null,
      normalized_currency: null, normalized_amount_minor: null };
  }
  const originalMinor = toMinor(c.original_amount, c.original_currency);
  const normalized = normalizeCurrency({
    originalAmountMinor: originalMinor, originalCurrency: c.original_currency,
    rate: c.fx_rate, normalizedCurrency: c.normalized_currency,
  });
  if (!normalized) {
    throw new AppError("تبدیل ارز نامعتبر است (نرخ یا ارزها را بررسی کن)", 400, "INVALID_FX");
  }
  return {
    original_currency: c.original_currency, original_amount_minor: originalMinor,
    fx_rate: normalized.fx_rate, normalized_currency: c.normalized_currency,
    normalized_amount_minor: normalized.normalized_amount_minor,
  };
}

export async function createFinanceJournalTx(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, txSchema);
  const now = nowIso();
  const ts = body.timestamp ?? now;
  const localDate = body.local_date ?? toLocalDate(ts, tz);
  const amountMinor = toMinor(body.amount, body.currency);
  if (amountMinor <= 0) throw new AppError("مبلغ باید بزرگ‌تر از صفر باشد", 400, "INVALID_AMOUNT");
  await assertFinanceAccount(env, body.account_id, body.currency);
  const conv = conversionColumns(body.conversion);
  const rule = body.recurrence_rule;
  const recurring = rule && rule.type !== "none";
  const insert = (isTemplate: number, templateId: number | null) => env.DB.prepare(
    `INSERT INTO finance_logs
      (timestamp, local_date, kind, currency, category, subcategory, amount_minor,
       payment_method, note, account_id, goal_id, is_template, template_id,
       recurrence_rule_json, necessity, merchant, emotion_before, emotion_after,
       urge_score, is_planned, tags_json, original_currency, original_amount_minor,
       fx_rate, normalized_currency, normalized_amount_minor, source,
       created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    ts, localDate, body.kind, body.currency, body.category, body.subcategory,
    amountMinor, body.payment_method, body.note, body.account_id ?? null,
    body.goal_id ?? null, isTemplate, templateId,
    JSON.stringify(rule ?? { type: "none" }),
    body.necessity ?? null, body.merchant, body.emotion_before, body.emotion_after,
    body.urge_score ?? null,
    body.is_planned === undefined || body.is_planned === null ? null : body.is_planned ? 1 : 0,
    JSON.stringify(body.tags),
    conv.original_currency, conv.original_amount_minor, conv.fx_rate,
    conv.normalized_currency, conv.normalized_amount_minor,
    recurring && !isTemplate ? "recurring" : "manual", now, now
  );
  if (!recurring) {
    const res = await insert(body.is_template ? 1 : 0, null).run();
    return { ok: true, id: Number(res.meta.last_row_id), local_date: localDate, amount_minor: amountMinor };
  }
  // Recurring: template + first occurrence (legacy materialize adds rest;
  // note materialized copies carry legacy columns only — see gap doc).
  const tpl = await insert(1, null).run();
  const templateId = Number(tpl.meta.last_row_id);
  if (body.is_template) return { ok: true, id: templateId, template_id: templateId, local_date: localDate };
  const occ = await insert(0, templateId).run();
  return { ok: true, id: Number(occ.meta.last_row_id), template_id: templateId, local_date: localDate };
}

const updateTxSchema = txSchema.partial().omit({ is_template: true }).strict();

export async function updateFinanceJournalTx(request: Request, env: Env, idRaw: string, tz: string) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateTxSchema);
  const existing = await env.DB.prepare(
    "SELECT * FROM finance_logs WHERE id = ? AND deleted_at IS NULL"
  ).bind(id).first<Row>();
  if (!existing) throw new AppError("تراکنش پیدا نشد", 404, "NOT_FOUND");
  if (existing.is_transfer) {
    throw new AppError("پای انتقال جداگانه ویرایش نمی‌شود؛ انتقال را حذف و دوباره ثبت کن", 400, "TRANSFER_LOCKED");
  }
  const currency = (body.currency ?? existing.currency) as FinCurrency;
  const amountMinor = body.amount !== undefined ? toMinor(body.amount, currency) : Number(existing.amount_minor);
  if (amountMinor <= 0) throw new AppError("مبلغ باید بزرگ‌تر از صفر باشد", 400, "INVALID_AMOUNT");
  const accountId = body.account_id !== undefined ? body.account_id : (existing.account_id as number | null);
  await assertFinanceAccount(env, accountId, currency);
  const conv = body.conversion !== undefined ? conversionColumns(body.conversion) : {
    original_currency: existing.original_currency, original_amount_minor: existing.original_amount_minor,
    fx_rate: existing.fx_rate, normalized_currency: existing.normalized_currency,
    normalized_amount_minor: existing.normalized_amount_minor,
  };
  const ts = body.timestamp ?? String(existing.timestamp);
  const localDate = body.local_date ?? (body.timestamp ? toLocalDate(ts, tz) : String(existing.local_date));
  const pick = <T,>(v: T | undefined, fallback: unknown) => (v !== undefined ? v : fallback);
  await env.DB.prepare(
    `UPDATE finance_logs SET timestamp = ?, local_date = ?, kind = ?, currency = ?,
       category = ?, subcategory = ?, amount_minor = ?, payment_method = ?, note = ?,
       account_id = ?, goal_id = ?, necessity = ?, merchant = ?, emotion_before = ?,
       emotion_after = ?, urge_score = ?, is_planned = ?, tags_json = ?,
       original_currency = ?, original_amount_minor = ?, fx_rate = ?,
       normalized_currency = ?, normalized_amount_minor = ?, updated_at = ?
     WHERE id = ?`
  ).bind(
    ts, localDate, pick(body.kind, existing.kind), currency,
    pick(body.category, existing.category), pick(body.subcategory, existing.subcategory ?? ""),
    amountMinor, pick(body.payment_method, existing.payment_method),
    pick(body.note, existing.note), accountId,
    body.goal_id !== undefined ? body.goal_id : existing.goal_id,
    body.necessity !== undefined ? body.necessity : existing.necessity,
    pick(body.merchant, existing.merchant ?? ""),
    pick(body.emotion_before, existing.emotion_before ?? ""),
    pick(body.emotion_after, existing.emotion_after ?? ""),
    body.urge_score !== undefined ? body.urge_score : existing.urge_score,
    body.is_planned !== undefined
      ? (body.is_planned === null ? null : body.is_planned ? 1 : 0) : existing.is_planned,
    body.tags !== undefined ? JSON.stringify(body.tags) : existing.tags_json ?? "[]",
    conv.original_currency, conv.original_amount_minor, conv.fx_rate,
    conv.normalized_currency, conv.normalized_amount_minor, nowIso(), id
  ).run();
  return { ok: true, id, local_date: localDate };
}

export async function deleteFinanceJournalTx(env: Env, idRaw: string) {
  const id = parsePositiveIntId(idRaw);
  const existing = await env.DB.prepare(
    "SELECT transfer_group_id FROM finance_logs WHERE id = ? AND deleted_at IS NULL"
  ).bind(id).first<Row>();
  if (!existing) throw new AppError("تراکنش پیدا نشد", 404, "NOT_FOUND");
  const now = nowIso();
  if (existing.transfer_group_id) {
    // Both legs go together so balances never keep a one-sided transfer.
    await env.DB.prepare(
      "UPDATE finance_logs SET deleted_at = ?, updated_at = ? WHERE transfer_group_id = ? AND deleted_at IS NULL"
    ).bind(now, now, existing.transfer_group_id).run();
  } else {
    await env.DB.prepare(
      "UPDATE finance_logs SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL"
    ).bind(now, now, id).run();
  }
  return { ok: true, id };
}

export async function listFinanceJournalTxs(request: Request, env: Env, tz: string) {
  const { from, to, currency } = parseRange(request, tz);
  const url = new URL(request.url);
  const filters: [string, string][] = [
    ["kind", "kind"], ["category", "category"], ["subcategory", "subcategory"],
    ["necessity", "necessity"], ["payment_method", "payment_method"],
    ["account_id", "account_id"], ["emotion_before", "emotion_before"],
  ];
  const where = ["deleted_at IS NULL", "is_template = 0", "local_date BETWEEN ? AND ?"];
  const binds: unknown[] = [from, to];
  if (url.searchParams.get("currency")) { where.push("currency = ?"); binds.push(currency); }
  for (const [param, col] of filters) {
    const v = url.searchParams.get(param);
    if (v) { where.push(`${col} = ?`); binds.push(col === "account_id" ? parsePositiveIntId(v) : v); }
  }
  const q = url.searchParams.get("q");
  if (q) { where.push("(category LIKE ? OR subcategory LIKE ? OR merchant LIKE ? OR note LIKE ?)"); binds.push(...Array(4).fill(`%${q}%`)); }
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 100) || 100));
  const res = await env.DB.prepare(
    `SELECT * FROM finance_logs WHERE ${where.join(" AND ")}
     ORDER BY timestamp DESC, id DESC LIMIT ?`
  ).bind(...binds, limit).all<Row>();
  return { ok: true, from, to, items: res.results.map(txView) };
}

// --- Accounts + reconciliation ---
const accountSchema = z.object({
  name: z.string().trim().min(1).max(80),
  currency: currencySchema.default("IRT"),
  account_type: z.enum(ACCOUNT_TYPES as [string, ...string[]]).default("cash"),
  institution: z.string().trim().max(80).default(""),
  note: z.string().max(500).default(""),
  opening_balance: z.number().min(-100_000_000_000).max(100_000_000_000).default(0),
  sort_order: z.number().int().min(0).max(999).default(50),
}).strict();

export async function listFinanceJournalAccounts(env: Env) {
  return { ok: true, items: await loadAccounts(env), account_types: ACCOUNT_TYPES };
}

export async function createFinanceJournalAccount(request: Request, env: Env) {
  const body = await parseBody(request, accountSchema);
  const now = nowIso();
  const res = await env.DB.prepare(
    `INSERT INTO finance_accounts
      (name, currency, opening_balance_minor, sort_order, account_type, institution, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(body.name, body.currency, toMinor(body.opening_balance, body.currency),
    body.sort_order, body.account_type, body.institution, body.note, now, now).run();
  return { ok: true, id: Number(res.meta.last_row_id), items: await loadAccounts(env) };
}

export async function updateFinanceJournalAccount(request: Request, env: Env, idRaw: string) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request,
    accountSchema.partial().extend({ is_active: z.boolean().optional() }).strict());
  const existing = await env.DB.prepare("SELECT * FROM finance_accounts WHERE id = ?")
    .bind(id).first<Row>();
  if (!existing) throw new AppError("حساب مالی پیدا نشد", 404, "NOT_FOUND");
  const currency = (body.currency ?? existing.currency) as FinCurrency;
  await env.DB.prepare(
    `UPDATE finance_accounts SET name = ?, currency = ?, opening_balance_minor = ?,
       sort_order = ?, account_type = ?, institution = ?, note = ?, is_active = ?, updated_at = ?
     WHERE id = ?`
  ).bind(
    body.name ?? existing.name, currency,
    body.opening_balance !== undefined ? toMinor(body.opening_balance, currency) : existing.opening_balance_minor,
    body.sort_order ?? existing.sort_order,
    body.account_type ?? existing.account_type ?? "cash",
    body.institution ?? existing.institution ?? "",
    body.note ?? existing.note ?? "",
    body.is_active === undefined ? existing.is_active : body.is_active ? 1 : 0,
    nowIso(), id
  ).run();
  return { ok: true, id, items: await loadAccounts(env) };
}

const reconcileSchema = z.object({
  statement_balance: z.number().min(-100_000_000_000).max(100_000_000_000),
  create_adjustment: z.boolean().default(false),
  note: z.string().max(500).default(""),
}).strict();

export async function reconcileFinanceAccount(request: Request, env: Env, idRaw: string, tz: string) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, reconcileSchema);
  const accounts = await loadAccounts(env);
  const account = accounts.find((a) => a.id === id);
  if (!account) throw new AppError("حساب مالی پیدا نشد", 404, "NOT_FOUND");
  const statementMinor = toMinor(body.statement_balance, account.currency);
  const result = reconcile(statementMinor, account.balance_minor);
  const now = nowIso();
  let adjustmentLogId: number | null = null;
  const stmts: D1PreparedStatement[] = [];
  if (body.create_adjustment && result.adjustment) {
    stmts.push(env.DB.prepare(
      `INSERT INTO finance_logs
        (timestamp, local_date, kind, currency, category, amount_minor, payment_method,
         note, account_id, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'تعدیل مغایرت‌گیری', ?, '', ?, ?, 'reconciliation', ?, ?)`
    ).bind(now, toLocalDate(now, tz), result.adjustment.kind, account.currency,
      result.adjustment.amount_minor, body.note, id, now, now));
  }
  const results = stmts.length ? await env.DB.batch(stmts) : [];
  if (results.length) adjustmentLogId = Number(results[0]!.meta.last_row_id);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO finance_reconciliations
        (account_id, currency, statement_balance_minor, computed_balance_minor,
         difference_minor, adjustment_log_id, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, account.currency, statementMinor, account.balance_minor,
      result.difference_minor, adjustmentLogId, body.note, now),
    env.DB.prepare(
      `UPDATE finance_accounts SET last_reconciled_at = ?,
         reconciled_balance_minor = ?, updated_at = ? WHERE id = ?`
    ).bind(now, body.create_adjustment || result.reconciled ? statementMinor : account.reconciled_balance_minor, now, id),
  ]);
  return {
    ok: true, account_id: id, currency: account.currency,
    ...result,
    statement_balance: fromMinor(statementMinor, account.currency),
    computed_balance: fromMinor(account.balance_minor, account.currency),
    difference: fromMinor(result.difference_minor, account.currency),
    adjustment_log_id: adjustmentLogId,
    items: await loadAccounts(env),
  };
}

// --- Cross-currency internal transfer ---
const transferSchema = z.object({
  from_account_id: z.number().int().positive(),
  to_account_id: z.number().int().positive(),
  from_amount: money,
  to_amount: money.optional(),
  timestamp: isoDateTimeSchema.optional(),
  local_date: isoDateSchema.optional(),
  note: z.string().max(500).default(""),
}).strict();

export async function createFinanceJournalTransfer(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, transferSchema);
  const accounts = await loadAccounts(env);
  const from = accounts.find((a) => a.id === body.from_account_id && a.is_active);
  const to = accounts.find((a) => a.id === body.to_account_id && a.is_active);
  if (!from || !to) throw new AppError("حساب مالی پیدا نشد", 404, "NOT_FOUND");
  const fromMinorAmt = toMinor(body.from_amount, from.currency);
  const toMinorAmt = body.to_amount !== undefined
    ? toMinor(body.to_amount, to.currency)
    : from.currency === to.currency ? fromMinorAmt : null;
  if (toMinorAmt === null) {
    throw new AppError("برای انتقال بین دو ارز، مبلغ مقصد (to_amount) لازم است؛ نرخ حدس زده نمی‌شود", 400, "FX_REQUIRED");
  }
  const groupId = crypto.randomUUID();
  const built = transferLegs({
    fromAccountId: from.id, toAccountId: to.id,
    fromCurrency: from.currency, toCurrency: to.currency,
    fromAmountMinor: fromMinorAmt, toAmountMinor: toMinorAmt, groupId,
  });
  if (!built.ok) throw new AppError(built.error, 400, "VALIDATION_ERROR");
  const now = nowIso();
  const ts = body.timestamp ?? now;
  const localDate = body.local_date ?? toLocalDate(ts, tz);
  const legStmt = (leg: FinTx, counterparty: number) => env.DB.prepare(
    `INSERT INTO finance_logs
      (timestamp, local_date, kind, currency, category, amount_minor, payment_method,
       note, account_id, is_transfer, transfer_group_id, counterparty_account_id,
       original_currency, original_amount_minor, fx_rate, normalized_currency,
       normalized_amount_minor, source, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 'transfer', ?, ?)`
  ).bind(ts, localDate, leg.kind, leg.currency, leg.category, leg.amount_minor,
    body.note, leg.account_id, groupId, counterparty,
    leg.original_currency, leg.original_amount_minor, leg.fx_rate,
    leg.normalized_currency, leg.normalized_amount_minor, now, now);
  const results = await env.DB.batch([
    legStmt(built.legs[0]!, to.id), legStmt(built.legs[1]!, from.id),
  ]);
  return {
    ok: true, transfer_group_id: groupId, fx_rate: built.fx_rate,
    from_log_id: Number(results[0]!.meta.last_row_id),
    to_log_id: Number(results[1]!.meta.last_row_id),
    local_date: localDate,
    note: "انتقال داخلی است و در درآمد/خرج حساب نمی‌شود.",
  };
}

// --- Budgets (plans + templates + history) ---
const budgetSchema = z.object({
  name: z.string().trim().max(80).default(""),
  category: z.string().trim().max(80).default(""),
  subcategory: z.string().trim().max(80).default(""),
  necessity: necessitySchema.nullable().optional(),
  currency: currencySchema.default("IRT"),
  period_type: z.enum(BUDGET_PERIODS as [string, ...string[]]).default("monthly"),
  period_start: isoDateSchema.nullable().optional(),
  period_end: isoDateSchema.nullable().optional(),
  limit: money,
  alert_threshold_pct: z.number().min(1).max(100).default(80),
  rollover: z.boolean().default(false),
  is_template: z.boolean().default(false),
}).strict();

async function budgetViews(env: Env, tz: string) {
  const today = toLocalDate(new Date(), tz);
  const [plans, history] = await Promise.all([
    env.DB.prepare(
      "SELECT * FROM finance_budget_plans WHERE is_active = 1 ORDER BY is_template ASC, id ASC"
    ).all<Row>(),
    env.DB.prepare(
      "SELECT * FROM finance_budget_history ORDER BY period_start DESC, id DESC LIMIT 200"
    ).all<Row>(),
  ]);
  // Load a window covering every current period (custom may be wide).
  const txs = await loadTxs(env, addDays(today, -400), addDays(today, 400));
  const historyByBudget = new Map<number, Row[]>();
  for (const h of history.results) {
    const list = historyByBudget.get(Number(h.budget_id)) ?? [];
    list.push(h); historyByBudget.set(Number(h.budget_id), list);
  }
  return plans.results.map((p) => {
    const currency = p.currency as FinCurrency;
    const range = budgetPeriodRange(p.period_type as BudgetPeriod, today, {
      start: p.period_start as string | null, end: p.period_end as string | null,
    });
    const spent = budgetSpent(txs, {
      currency, category: String(p.category) || undefined,
      subcategory: String(p.subcategory) || undefined,
      necessity: (p.necessity as Necessity | null) ?? undefined,
    }, range.start, range.end);
    // Rollover: unspent of the immediately previous recorded period.
    let rolloverMinor = 0;
    if (p.rollover) {
      const prev = (historyByBudget.get(Number(p.id)) ?? [])
        .find((h) => String(h.period_end) < range.start);
      if (prev) rolloverMinor = Math.max(0, Number(prev.limit_minor) - Number(prev.spent_minor));
    }
    const progress = budgetProgress({
      limit_minor: Number(p.limit_minor), spent_minor: spent,
      period_start: range.start, period_end: range.end, today,
      alert_threshold_pct: Number(p.alert_threshold_pct), rollover_minor: rolloverMinor,
    });
    return {
      id: Number(p.id), name: String(p.name), category: String(p.category),
      subcategory: String(p.subcategory), necessity: (p.necessity as string | null) ?? null,
      currency, period_type: String(p.period_type),
      period_start: range.start, period_end: range.end,
      jalali_period_start: gregorianToJalali(range.start),
      jalali_period_end: gregorianToJalali(range.end),
      limit: fromMinor(Number(p.limit_minor), currency),
      spent: fromMinor(spent, currency),
      remaining: fromMinor(progress.remaining_minor, currency),
      projected_spent: progress.projected_spent_minor === null
        ? null : fromMinor(progress.projected_spent_minor, currency),
      is_template: Boolean(p.is_template), rollover: Boolean(p.rollover),
      ...progress,
      history: (historyByBudget.get(Number(p.id)) ?? []).slice(0, 12).map((h) => ({
        period_start: String(h.period_start), period_end: String(h.period_end),
        limit: fromMinor(Number(h.limit_minor), currency),
        spent: fromMinor(Number(h.spent_minor), currency),
        used_pct: Number(h.limit_minor) > 0
          ? Math.round((Number(h.spent_minor) / Number(h.limit_minor)) * 1000) / 10 : null,
      })),
    };
  });
}

export async function listFinanceBudgets(env: Env, tz: string) {
  const items = await budgetViews(env, tz);
  return { ok: true, items, alerts: items.filter((b) => b.alert && !b.is_template) };
}

export async function createFinanceBudget(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, budgetSchema);
  if (body.period_type === "custom" && (!body.period_start || !body.period_end || body.period_start > body.period_end)) {
    throw new AppError("برای دوره سفارشی شروع و پایان معتبر لازم است", 400, "VALIDATION_ERROR");
  }
  const now = nowIso();
  const res = await env.DB.prepare(
    `INSERT INTO finance_budget_plans
      (name, category, subcategory, necessity, currency, period_type, period_start,
       period_end, limit_minor, alert_threshold_pct, rollover, is_template, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(body.name, body.category, body.subcategory, body.necessity ?? null,
    body.currency, body.period_type, body.period_start ?? null, body.period_end ?? null,
    toMinor(body.limit, body.currency), body.alert_threshold_pct,
    body.rollover ? 1 : 0, body.is_template ? 1 : 0, now, now).run();
  return { ok: true, id: Number(res.meta.last_row_id), items: await budgetViews(env, tz) };
}

export async function updateFinanceBudget(request: Request, env: Env, idRaw: string, tz: string) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request,
    budgetSchema.partial().extend({ is_active: z.boolean().optional() }).strict());
  const existing = await env.DB.prepare("SELECT * FROM finance_budget_plans WHERE id = ?")
    .bind(id).first<Row>();
  if (!existing) throw new AppError("بودجه پیدا نشد", 404, "NOT_FOUND");
  const currency = (body.currency ?? existing.currency) as FinCurrency;
  await env.DB.prepare(
    `UPDATE finance_budget_plans SET name = ?, category = ?, subcategory = ?, necessity = ?,
       currency = ?, period_type = ?, period_start = ?, period_end = ?, limit_minor = ?,
       alert_threshold_pct = ?, rollover = ?, is_template = ?, is_active = ?, updated_at = ?
     WHERE id = ?`
  ).bind(
    body.name ?? existing.name, body.category ?? existing.category,
    body.subcategory ?? existing.subcategory,
    body.necessity !== undefined ? body.necessity : existing.necessity,
    currency, body.period_type ?? existing.period_type,
    body.period_start !== undefined ? body.period_start : existing.period_start,
    body.period_end !== undefined ? body.period_end : existing.period_end,
    body.limit !== undefined ? toMinor(body.limit, currency) : existing.limit_minor,
    body.alert_threshold_pct ?? existing.alert_threshold_pct,
    body.rollover === undefined ? existing.rollover : body.rollover ? 1 : 0,
    body.is_template === undefined ? existing.is_template : body.is_template ? 1 : 0,
    body.is_active === undefined ? existing.is_active : body.is_active ? 1 : 0,
    nowIso(), id
  ).run();
  return { ok: true, id, items: await budgetViews(env, tz) };
}

export async function deleteFinanceBudget(env: Env, idRaw: string, tz: string) {
  const id = parsePositiveIntId(idRaw);
  const res = await env.DB.prepare(
    "UPDATE finance_budget_plans SET is_active = 0, updated_at = ? WHERE id = ? AND is_active = 1"
  ).bind(nowIso(), id).run();
  if (!res.meta.changes) throw new AppError("بودجه پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id, items: await budgetViews(env, tz) };
}

/** Instantiate a budget from a template row (template stays untouched). */
export async function applyFinanceBudgetTemplate(env: Env, idRaw: string, tz: string) {
  const id = parsePositiveIntId(idRaw);
  const tpl = await env.DB.prepare(
    "SELECT * FROM finance_budget_plans WHERE id = ? AND is_template = 1 AND is_active = 1"
  ).bind(id).first<Row>();
  if (!tpl) throw new AppError("قالب بودجه پیدا نشد", 404, "NOT_FOUND");
  const now = nowIso();
  const res = await env.DB.prepare(
    `INSERT INTO finance_budget_plans
      (name, category, subcategory, necessity, currency, period_type, period_start,
       period_end, limit_minor, alert_threshold_pct, rollover, is_template, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
  ).bind(tpl.name, tpl.category, tpl.subcategory, tpl.necessity, tpl.currency,
    tpl.period_type, tpl.period_start, tpl.period_end, tpl.limit_minor,
    tpl.alert_threshold_pct, tpl.rollover, now, now).run();
  return { ok: true, id: Number(res.meta.last_row_id), items: await budgetViews(env, tz) };
}

/** Snapshot every active non-template budget's current period to history. */
export async function snapshotFinanceBudgetHistory(env: Env, tz: string) {
  const views = (await budgetViews(env, tz)).filter((b) => !b.is_template);
  const now = nowIso();
  if (views.length) {
    await env.DB.batch(views.map((b) => env.DB.prepare(
      `INSERT INTO finance_budget_history
        (budget_id, period_start, period_end, limit_minor, spent_minor, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(budget_id, period_start, period_end)
       DO UPDATE SET spent_minor = excluded.spent_minor, recorded_at = excluded.recorded_at`
    ).bind(b.id, b.period_start, b.period_end, b.limit_minor, b.spent_minor, now)));
  }
  return { ok: true, recorded: views.length, items: await budgetViews(env, tz) };
}

// --- Forecast ---
export async function getFinanceForecast(request: Request, env: Env, tz: string) {
  const url = new URL(request.url);
  const today = toLocalDate(new Date(), tz);
  const currency = (url.searchParams.get("currency") || "IRT") as FinCurrency;
  if (!["IRT", "USD", "USDT"].includes(currency)) {
    throw new AppError("ارز نامعتبر است", 400, "VALIDATION_ERROR");
  }
  const horizon = Math.min(366, Math.max(1, Number(url.searchParams.get("horizon_days") ?? 30) || 30));
  const lookback = Math.min(366, Math.max(7, Number(url.searchParams.get("lookback_days") ?? 90) || 90));
  const multiplierRaw = url.searchParams.get("daily_net_multiplier");
  const multiplier = multiplierRaw === null ? undefined : Number(multiplierRaw);
  if (multiplier !== undefined && (!Number.isFinite(multiplier) || multiplier < 0 || multiplier > 10)) {
    throw new AppError("ضریب فرضی نامعتبر است", 400, "VALIDATION_ERROR");
  }
  const from = addDays(today, -(lookback - 1));
  const [txs, accounts, templates, settings] = await Promise.all([
    loadTxs(env, from, today), loadAccounts(env),
    env.DB.prepare(
      "SELECT * FROM finance_logs WHERE deleted_at IS NULL AND is_template = 1 AND currency = ?"
    ).bind(currency).all<Row>(),
    readPhase13Settings(env),
  ]);
  let recurringIncome = 0, recurringExpense = 0;
  const horizonEnd = addDays(today, horizon);
  for (const t of templates.results) {
    const rule = parseRecurrenceRule(t.recurrence_rule_json as string, "none");
    if (rule.type === "none") continue;
    const dates = occurrenceDatesBetween(String(t.local_date), today, horizonEnd, rule, settings, 366);
    const total = dates.length * Number(t.amount_minor);
    if (t.kind === "income") recurringIncome += total;
    else if (t.kind === "expense") recurringExpense += total;
  }
  const balance = accounts.filter((a) => a.is_active && a.currency === currency)
    .reduce((s, a) => s + a.balance_minor, 0);
  const result = forecast({
    dailyNetMinor: dailyNetSeries(txs, currency, from, today),
    currentBalanceMinor: balance, horizonDays: horizon,
    recurringIncomeMinor: recurringIncome, recurringExpenseMinor: recurringExpense,
    dailyNetMultiplier: multiplier,
  });
  const major = (minor: number) => fromMinor(minor, currency);
  return {
    ok: true, currency, from, to: today, horizon_end: horizonEnd,
    ...result,
    current_balance: major(result.current_balance_minor),
    expected_balance: major(result.expected_balance_minor),
    low_balance: major(result.low_balance_minor),
    high_balance: major(result.high_balance_minor),
    expected_change: major(result.expected_change_minor),
  };
}

// --- Cross-journal ---
export async function getFinanceCrossJournal(request: Request, env: Env, tz: string) {
  const { from, to, currency } = parseRange(request, tz, 90);
  const [txs, emotions, sleeps, activities, exits] = await Promise.all([
    loadTxs(env, from, to),
    env.DB.prepare(
      `SELECT local_date, AVG(mood_score) AS mood FROM emotion_journal_entries
       WHERE deleted_at IS NULL AND mood_score IS NOT NULL AND local_date BETWEEN ? AND ?
       GROUP BY local_date`
    ).bind(from, to).all<Row>(),
    env.DB.prepare(
      `SELECT local_date, AVG(COALESCE(quality_overall_score, quality_score * 2)) AS quality
       FROM sleep_logs WHERE deleted_at IS NULL AND type = 'post_sleep'
         AND local_date BETWEEN ? AND ? GROUP BY local_date`
    ).bind(from, to).all<Row>(),
    env.DB.prepare(
      `SELECT local_date, SUM(COALESCE(duration_minutes, 0)) AS minutes FROM activity_logs
       WHERE deleted_at IS NULL AND local_date BETWEEN ? AND ? GROUP BY local_date`
    ).bind(from, to).all<Row>(),
    env.DB.prepare(
      `SELECT exit_local_date AS local_date, SUM(net_pnl_usdt) AS pnl FROM trade_exits
       WHERE exit_local_date BETWEEN ? AND ? GROUP BY exit_local_date`
    ).bind(from, to).all<Row>(),
  ]);
  const byDate = <T,>(rows: Row[], pick: (r: Row) => T) =>
    new Map(rows.map((r) => [String(r.local_date), pick(r)]));
  const mood = byDate(emotions.results, (r) => Number(r.mood));
  const sleep = byDate(sleeps.results, (r) => (r.quality === null ? null : Number(r.quality)));
  const activity = byDate(activities.results, (r) => Number(r.minutes));
  const pnl = byDate(exits.results, (r) => Number(r.pnl));
  const days: CrossDay[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const dayTxs = txs.filter((t) => t.local_date === d && t.currency === currency && !t.is_transfer);
    days.push({
      local_date: d,
      expense_minor: dayTxs.filter((t) => t.kind === "expense").reduce((s, t) => s + t.amount_minor, 0),
      income_minor: dayTxs.filter((t) => t.kind === "income").reduce((s, t) => s + t.amount_minor, 0),
      mood_avg: mood.get(d) ?? null,
      sleep_quality_avg: sleep.get(d) ?? null,
      activity_minutes: activity.get(d) ?? null,
      trading_pnl_usdt: pnl.get(d) ?? null,
    });
  }
  return { ok: true, from, to, ...crossJournal(days, txs, currency) };
}

// --- CSV import / export ---
const importSchema = z.object({
  csv: z.string().min(1).max(2_000_000),
  filename: z.string().max(200).default(""),
  mapping: z.record(z.string(), z.number().int().min(0).max(50)).optional(),
  skip_duplicates: z.boolean().default(true),
}).strict();

async function existingDuplicateKeys(env: Env): Promise<Set<string>> {
  const res = await env.DB.prepare(
    `SELECT local_date, kind, currency, amount_minor, category, note, account_id, external_id
     FROM finance_logs WHERE deleted_at IS NULL AND is_template = 0`
  ).all<Row>();
  const keys = new Set<string>();
  for (const r of res.results) {
    keys.add(duplicateKey({
      local_date: String(r.local_date), kind: String(r.kind), currency: String(r.currency),
      amount_minor: Number(r.amount_minor), category: String(r.category),
      note: String(r.note ?? ""),
      account_id: r.account_id === null ? null : Number(r.account_id),
    }));
    if (r.external_id) keys.add(String(r.external_id));
  }
  return keys;
}

export async function previewFinanceImport(request: Request, env: Env) {
  const body = await parseBody(request, importSchema);
  const preview = previewImport(
    body.csv, body.mapping as Partial<Record<CsvField, number>> | undefined,
    await existingDuplicateKeys(env)
  );
  return {
    ok: true, headers: preview.headers, mapping: preview.mapping,
    total_rows: preview.total_rows, valid_count: preview.valid.length,
    duplicate_count: preview.duplicate_count, errors: preview.errors,
    rows: preview.valid.slice(0, 100).map((v) => ({
      line: v.line, duplicate: v.duplicate,
      local_date: v.tx.local_date, jalali: gregorianToJalali(v.tx.local_date),
      kind: v.tx.kind, currency: v.tx.currency, category: v.tx.category,
      subcategory: v.tx.subcategory ?? "",
      amount: fromMinor(v.tx.amount_minor, v.tx.currency),
      account: v.tx.account_name, necessity: v.tx.necessity ?? null,
    })),
  };
}

export async function importFinanceCsv(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, importSchema);
  const preview = previewImport(
    body.csv, body.mapping as Partial<Record<CsvField, number>> | undefined,
    await existingDuplicateKeys(env)
  );
  const accounts = await loadAccounts(env);
  const batchId = crypto.randomUUID();
  const now = nowIso();
  const rows = preview.valid.filter((v) => !body.skip_duplicates || !v.duplicate);
  const stmts: D1PreparedStatement[] = [];
  for (const v of rows) {
    const account = v.tx.account_name
      ? accounts.find((a) => a.name === v.tx.account_name && a.currency === v.tx.currency)
      : undefined;
    stmts.push(env.DB.prepare(
      `INSERT OR IGNORE INTO finance_logs
        (timestamp, local_date, kind, currency, category, subcategory, amount_minor,
         payment_method, note, account_id, necessity, merchant, emotion_before,
         emotion_after, urge_score, is_planned, source, import_batch_id, external_id,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'import', ?, ?, ?, ?)`
    ).bind(
      `${v.tx.local_date}T12:00:00.000Z`, v.tx.local_date, v.tx.kind, v.tx.currency,
      v.tx.category, v.tx.subcategory ?? "", v.tx.amount_minor,
      v.tx.payment_method ?? "", v.tx.note ?? "", account?.id ?? null,
      v.tx.necessity ?? null, v.tx.merchant ?? "", v.tx.emotion_before ?? "",
      v.tx.emotion_after ?? "", v.tx.urge_score ?? null,
      v.tx.is_planned === null || v.tx.is_planned === undefined ? null : v.tx.is_planned ? 1 : 0,
      batchId, v.duplicate_key, now, now
    ));
  }
  let imported = 0;
  if (stmts.length) {
    const results = await env.DB.batch(stmts);
    imported = results.reduce((s, r) => s + Number(r.meta.changes ?? 0), 0);
  }
  await env.DB.prepare(
    `INSERT INTO finance_import_batches
      (id, filename, total_rows, imported_count, duplicate_count, error_count, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(batchId, body.filename, preview.total_rows, imported,
    preview.duplicate_count, preview.errors.length, now).run();
  void tz;
  return {
    ok: true, batch_id: batchId, imported,
    skipped_duplicates: preview.valid.length - rows.length + (rows.length - imported),
    errors: preview.errors,
  };
}

export async function exportFinanceCsv(request: Request, env: Env, tz: string) {
  const { from, to } = parseRange(request, tz, 366);
  const format = new URL(request.url).searchParams.get("format") || "csv";
  const [rows, accounts] = await Promise.all([
    env.DB.prepare(
      `SELECT * FROM finance_logs WHERE deleted_at IS NULL AND is_template = 0
         AND local_date BETWEEN ? AND ? ORDER BY local_date ASC, id ASC`
    ).bind(from, to).all<Row>(),
    loadAccounts(env),
  ]);
  const nameById = new Map(accounts.map((a) => [a.id, a.name]));
  const txs = rows.results.map((r) => ({
    ...rowToTx(r),
    account_name: r.account_id === null ? "" : nameById.get(Number(r.account_id)) ?? "",
  }));
  const objects = exportRows(txs);
  const headers = objects.length ? Object.keys(objects[0]!) : [
    "local_date", "jalali_date", "kind", "currency", "category", "subcategory",
    "amount", "payment_method", "account", "necessity", "merchant", "is_transfer",
    "emotion_before", "emotion_after", "urge_score", "is_planned",
    "original_currency", "original_amount", "fx_rate", "normalized_currency",
    "normalized_amount", "note",
  ];
  const columns = headers.map((h) => ({
    header: h, value: (row: Record<string, unknown>) => row[h],
  }));
  // No spreadsheet library in the bundle: CSV (Excel-openable, UTF-8 BOM)
  // and TSV are the honest export formats; .xlsx is not produced.
  const csv = format === "tsv"
    ? "\uFEFF" + [headers.join("\t"), ...objects.map((o) =>
        headers.map((h) => String((o as Record<string, unknown>)[h] ?? "")
          .replace(/[\t\r\n]+/g, " ")).join("\t"))].join("\r\n")
    : buildCsv(objects as Record<string, unknown>[], columns);
  const content = csv;
  return {
    csv: content,
    filename: `finance_${from}_${to}.${format === "tsv" ? "tsv" : "csv"}`,
  };
}

// --- Suggestions (typing-only on the client; values from user's data) ---
export async function getFinanceSuggestions(env: Env) {
  const res = await env.DB.prepare(
    `SELECT category, subcategory, payment_method, merchant, emotion_before FROM finance_logs
     WHERE deleted_at IS NULL ORDER BY id DESC LIMIT 500`
  ).all<Row>();
  const lists = await env.DB.prepare(
    "SELECT kind, value FROM app_lists WHERE kind IN ('finance_expense','finance_income','finance_saving')"
  ).all<Row>();
  const uniq = (values: string[]) => [...new Set(values.map((v) => v.trim()).filter(Boolean))].slice(0, 60);
  return {
    ok: true,
    categories: uniq([
      ...lists.results.map((r) => String(r.value)),
      ...res.results.map((r) => String(r.category)),
    ]),
    subcategories: uniq(res.results.map((r) => String(r.subcategory ?? ""))),
    payment_methods: uniq(res.results.map((r) => String(r.payment_method ?? ""))),
    merchants: uniq(res.results.map((r) => String(r.merchant ?? ""))),
    emotions: uniq(res.results.map((r) => String(r.emotion_before ?? ""))),
    necessities: NECESSITIES,
  };
}

export type FinanceJournalResult =
  | { status: number; body: unknown }
  | { csv: string; filename: string };

/** Single mount point for the parent; null = not a finance-journal path. */
export async function routeFinanceJournal(
  request: Request, env: Env, tz: string
): Promise<FinanceJournalResult | null> {
  const { pathname } = new URL(request.url);
  const method = request.method;
  const base = "/api/finance-journal";
  if (pathname !== base && !pathname.startsWith(`${base}/`)) return null;
  const rest = pathname.slice(base.length);
  const idOf = (re: RegExp) => rest.match(re)?.[1] ?? null;
  const json = (body: unknown, status = 200): FinanceJournalResult => ({ status, body });

  if (rest === "/overview" && method === "GET") return json(await getFinanceJournalOverview(request, env, tz));
  if (rest === "/analytics" && method === "GET") return json(await getFinanceJournalAnalytics(request, env, tz));
  if (rest === "/forecast" && method === "GET") return json(await getFinanceForecast(request, env, tz));
  if (rest === "/cross-journal" && method === "GET") return json(await getFinanceCrossJournal(request, env, tz));
  if (rest === "/suggestions" && method === "GET") return json(await getFinanceSuggestions(env));
  if (rest === "/export" && method === "GET") return exportFinanceCsv(request, env, tz);

  if (rest === "/transactions" && method === "GET") return json(await listFinanceJournalTxs(request, env, tz));
  if (rest === "/transactions" && method === "POST") return json(await createFinanceJournalTx(request, env, tz), 201);
  const txId = idOf(/^\/transactions\/(\d+)$/);
  if (txId && method === "PATCH") return json(await updateFinanceJournalTx(request, env, txId, tz));
  if (txId && method === "DELETE") return json(await deleteFinanceJournalTx(env, txId));

  if (rest === "/accounts" && method === "GET") return json(await listFinanceJournalAccounts(env));
  if (rest === "/accounts" && method === "POST") return json(await createFinanceJournalAccount(request, env), 201);
  const reconcileId = idOf(/^\/accounts\/(\d+)\/reconcile$/);
  if (reconcileId && method === "POST") return json(await reconcileFinanceAccount(request, env, reconcileId, tz));
  const accountId = idOf(/^\/accounts\/(\d+)$/);
  if (accountId && method === "PATCH") return json(await updateFinanceJournalAccount(request, env, accountId));

  if (rest === "/transfer" && method === "POST") return json(await createFinanceJournalTransfer(request, env, tz), 201);

  if (rest === "/budgets" && method === "GET") return json(await listFinanceBudgets(env, tz));
  if (rest === "/budgets" && method === "POST") return json(await createFinanceBudget(request, env, tz), 201);
  if (rest === "/budgets/history/snapshot" && method === "POST") return json(await snapshotFinanceBudgetHistory(env, tz));
  const templateId = idOf(/^\/budgets\/(\d+)\/apply-template$/);
  if (templateId && method === "POST") return json(await applyFinanceBudgetTemplate(env, templateId, tz), 201);
  const budgetId = idOf(/^\/budgets\/(\d+)$/);
  if (budgetId && method === "PATCH") return json(await updateFinanceBudget(request, env, budgetId, tz));
  if (budgetId && method === "DELETE") return json(await deleteFinanceBudget(env, budgetId, tz));

  if (rest === "/import/preview" && method === "POST") return json(await previewFinanceImport(request, env));
  if (rest === "/import" && method === "POST") return json(await importFinanceCsv(request, env, tz), 201);

  throw new AppError("مسیر ژورنال مالی پیدا نشد", 404, "NOT_FOUND");
}
