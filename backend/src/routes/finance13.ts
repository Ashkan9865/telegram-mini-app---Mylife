import { z } from "zod";
import type { Currency, Env } from "../types.ts";
import { AppError } from "../lib/errors.ts";
import {
  occurrenceDatesBetween,
  parseRecurrenceRule,
  readPhase13Settings,
} from "../lib/phase13.ts";
import { addDaysToLocalDate, isValidIsoDateString, nowIso, toLocalDate } from "../lib/time.ts";
import {
  isoDateTimeSchema,
  parseBody,
  parsePositiveIntId,
} from "../lib/validation.ts";
import { assertFinanceAccount, fromMinorUnits, toMinorUnits } from "./finance.ts";

/**
 * Phase 13 finance: accounts + balances, budgets, savings goals,
 * account-to-account transfers, recurring materialization, FX summary.
 * Money stays INTEGER minor units; API amounts are major units.
 */

const currencySchema = z.enum(["IRT", "USD", "USDT"]);

const accountSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    currency: currencySchema.default("IRT"),
    opening_balance: z.number().min(-100_000_000_000).max(100_000_000_000).default(0),
    sort_order: z.number().int().min(0).max(999).default(50),
  })
  .strict();
const updateAccountSchema = accountSchema.partial().extend({
  is_active: z.boolean().optional(),
});

async function accountBalances(env: Env) {
  const [accounts, sums] = await Promise.all([
    env.DB.prepare(
      "SELECT * FROM finance_accounts ORDER BY sort_order ASC, id ASC"
    ).all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT account_id, currency,
         COALESCE(SUM(CASE WHEN kind = 'income' THEN amount_minor ELSE -amount_minor END), 0) AS net_minor
       FROM finance_logs
       WHERE deleted_at IS NULL AND is_template = 0
       GROUP BY account_id, currency`
    ).all<Record<string, unknown>>(),
  ]);
  const netByAccount = new Map<string, number>();
  for (const r of sums.results) {
    netByAccount.set(
      `${r.account_id ?? "null"}:${r.currency}`,
      Number(r.net_minor)
    );
  }
  const items = accounts.results.map((a) => {
    const currency = a.currency as Currency;
    const balanceMinor =
      Number(a.opening_balance_minor) +
      (netByAccount.get(`${a.id}:${currency}`) ?? 0);
    return {
      id: a.id,
      name: a.name,
      currency,
      opening_balance: fromMinorUnits(Number(a.opening_balance_minor), currency),
      balance_minor: balanceMinor,
      balance: fromMinorUnits(balanceMinor, currency),
      is_active: Boolean(a.is_active),
      sort_order: a.sort_order,
    };
  });
  const unassigned = [...netByAccount.entries()]
    .filter(([k]) => k.startsWith("null:"))
    .map(([k, net]) => {
      const currency = k.split(":")[1] as Currency;
      return { currency, balance_minor: net, balance: fromMinorUnits(net, currency) };
    });
  return { items, unassigned };
}

export async function listFinanceAccounts(env: Env) {
  const { items, unassigned } = await accountBalances(env);
  return { ok: true, items, unassigned };
}

export async function createFinanceAccount(request: Request, env: Env) {
  const body = await parseBody(request, accountSchema);
  const now = nowIso();
  const res = await env.DB.prepare(
    `INSERT INTO finance_accounts
      (name, currency, opening_balance_minor, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(
      body.name,
      body.currency,
      toMinorUnits(body.opening_balance, body.currency),
      body.sort_order,
      now,
      now
    )
    .run();
  return { ok: true, id: res.meta.last_row_id };
}

export async function updateFinanceAccount(request: Request, env: Env, idRaw: string) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateAccountSchema);
  const existing = await env.DB.prepare("SELECT * FROM finance_accounts WHERE id = ?")
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("حساب مالی پیدا نشد", 404, "NOT_FOUND");
  const currency = (body.currency ?? existing.currency) as Currency;
  await env.DB.prepare(
    `UPDATE finance_accounts
     SET name = ?, currency = ?, opening_balance_minor = ?, sort_order = ?,
         is_active = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(
      body.name ?? existing.name,
      currency,
      body.opening_balance !== undefined
        ? toMinorUnits(body.opening_balance, currency)
        : Number(existing.opening_balance_minor),
      body.sort_order ?? existing.sort_order,
      body.is_active === undefined ? existing.is_active : body.is_active ? 1 : 0,
      nowIso(),
      id
    )
    .run();
  return { ok: true, id };
}

const transferSchema = z
  .object({
    from_account_id: z.number().int().positive(),
    to_account_id: z.number().int().positive(),
    amount: z.number().positive().max(100_000_000_000),
    currency: currencySchema.default("IRT"),
    timestamp: isoDateTimeSchema.optional(),
    note: z.string().max(500).default(""),
  })
  .strict();

export async function createFinanceTransfer(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, transferSchema);
  if (body.from_account_id === body.to_account_id) {
    throw new AppError("حساب مبدأ و مقصد یکی است", 400, "VALIDATION_ERROR");
  }
  await assertFinanceAccount(env, body.from_account_id, body.currency);
  await assertFinanceAccount(env, body.to_account_id, body.currency);
  const now = nowIso();
  const ts = body.timestamp ?? now;
  const localDate = toLocalDate(ts, tz);
  const amountMinor = toMinorUnits(body.amount, body.currency);
  const leg = (kind: string, accountId: number) =>
    env.DB.prepare(
      `INSERT INTO finance_logs
        (timestamp, local_date, kind, currency, category, amount_minor, payment_method, note,
         account_id, is_transfer, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'انتقال بین حساب‌ها', ?, '', ?, ?, 1, ?, ?)`
    ).bind(ts, localDate, kind, body.currency, amountMinor, body.note, accountId, now, now);
  const results = await env.DB.batch([
    leg("expense", body.from_account_id),
    leg("income", body.to_account_id),
  ]);
  return {
    ok: true,
    from_log_id: Number(results[0]!.meta.last_row_id),
    to_log_id: Number(results[1]!.meta.last_row_id),
    local_date: localDate,
  };
}

// --- Budgets ---
const budgetSchema = z
  .object({
    category: z.string().trim().min(1).max(80),
    currency: currencySchema.default("IRT"),
    monthly_limit: z.number().positive().max(100_000_000_000),
  })
  .strict();

async function budgetProgress(env: Env, tz: string) {
  const today = toLocalDate(new Date(), tz);
  const monthStart = `${today.slice(0, 8)}01`;
  const [budgets, spent] = await Promise.all([
    env.DB.prepare("SELECT * FROM finance_budgets ORDER BY currency, category").all<
      Record<string, unknown>
    >(),
    env.DB.prepare(
      `SELECT category, currency, SUM(amount_minor) AS spent_minor
       FROM finance_logs
       WHERE deleted_at IS NULL AND is_template = 0 AND is_transfer = 0
         AND kind = 'expense' AND local_date >= ?
       GROUP BY category, currency`
    )
      .bind(monthStart)
      .all<Record<string, unknown>>(),
  ]);
  const spentMap = new Map(
    spent.results.map((r) => [`${r.category}:${r.currency}`, Number(r.spent_minor)])
  );
  return budgets.results.map((b) => {
    const currency = b.currency as Currency;
    const limit = Number(b.monthly_limit_minor);
    const used = spentMap.get(`${b.category}:${currency}`) ?? 0;
    return {
      id: b.id,
      category: b.category,
      currency,
      monthly_limit: fromMinorUnits(limit, currency),
      spent: fromMinorUnits(used, currency),
      remaining: fromMinorUnits(limit - used, currency),
      used_pct: limit > 0 ? Math.round((used / limit) * 1000) / 10 : null,
      over_budget: used > limit,
      month_start: monthStart,
    };
  });
}

export async function listBudgets(env: Env, tz: string) {
  return { ok: true, items: await budgetProgress(env, tz) };
}

export async function upsertBudget(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, budgetSchema);
  const now = nowIso();
  await env.DB.prepare(
    `INSERT INTO finance_budgets (category, currency, monthly_limit_minor, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(category, currency) DO UPDATE SET
       monthly_limit_minor = excluded.monthly_limit_minor, updated_at = excluded.updated_at`
  )
    .bind(body.category, body.currency, toMinorUnits(body.monthly_limit, body.currency), now, now)
    .run();
  return { ok: true, items: await budgetProgress(env, tz) };
}

export async function deleteBudget(env: Env, idRaw: string) {
  const id = parsePositiveIntId(idRaw);
  const res = await env.DB.prepare("DELETE FROM finance_budgets WHERE id = ?").bind(id).run();
  if (!res.meta.changes) throw new AppError("بودجه پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id };
}

// --- Savings goals ---
const goalSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    currency: currencySchema.default("IRT"),
    target: z.number().positive().max(100_000_000_000),
    saved: z.number().min(0).max(100_000_000_000).default(0),
    deadline: z
      .string()
      .refine(isValidIsoDateString, "تاریخ باید YYYY-MM-DD معتبر باشد")
      .optional()
      .nullable(),
  })
  .strict();
const updateGoalSchema = goalSchema.partial().extend({ is_active: z.boolean().optional() });

async function goalItems(env: Env) {
  const [goals, contributions] = await Promise.all([
    env.DB.prepare(
      "SELECT * FROM finance_goals WHERE is_active = 1 ORDER BY id ASC"
    ).all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT goal_id, SUM(amount_minor) AS total FROM finance_logs
       WHERE deleted_at IS NULL AND is_template = 0 AND kind = 'saving' AND goal_id IS NOT NULL
       GROUP BY goal_id`
    ).all<Record<string, unknown>>(),
  ]);
  const contribMap = new Map(
    contributions.results.map((r) => [Number(r.goal_id), Number(r.total)])
  );
  return goals.results.map((g) => {
    const currency = g.currency as Currency;
    const target = Number(g.target_minor);
    const saved = Number(g.saved_minor) + (contribMap.get(Number(g.id)) ?? 0);
    return {
      id: g.id,
      name: g.name,
      currency,
      target: fromMinorUnits(target, currency),
      saved: fromMinorUnits(saved, currency),
      remaining: fromMinorUnits(Math.max(0, target - saved), currency),
      progress_pct: target > 0 ? Math.round((saved / target) * 1000) / 10 : null,
      deadline: g.deadline,
      reached: saved >= target,
    };
  });
}

export async function listGoals(env: Env) {
  return { ok: true, items: await goalItems(env) };
}

export async function createGoal(request: Request, env: Env) {
  const body = await parseBody(request, goalSchema);
  const now = nowIso();
  const res = await env.DB.prepare(
    `INSERT INTO finance_goals
      (name, currency, target_minor, saved_minor, deadline, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      body.name,
      body.currency,
      toMinorUnits(body.target, body.currency),
      toMinorUnits(body.saved, body.currency),
      body.deadline ?? null,
      now,
      now
    )
    .run();
  return { ok: true, id: res.meta.last_row_id };
}

export async function updateGoal(request: Request, env: Env, idRaw: string) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateGoalSchema);
  const existing = await env.DB.prepare("SELECT * FROM finance_goals WHERE id = ?")
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("هدف پیدا نشد", 404, "NOT_FOUND");
  const currency = (body.currency ?? existing.currency) as Currency;
  await env.DB.prepare(
    `UPDATE finance_goals
     SET name = ?, currency = ?, target_minor = ?, saved_minor = ?, deadline = ?,
         is_active = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(
      body.name ?? existing.name,
      currency,
      body.target !== undefined
        ? toMinorUnits(body.target, currency)
        : Number(existing.target_minor),
      body.saved !== undefined
        ? toMinorUnits(body.saved, currency)
        : Number(existing.saved_minor),
      body.deadline !== undefined ? body.deadline : existing.deadline,
      body.is_active === undefined ? existing.is_active : body.is_active ? 1 : 0,
      nowIso(),
      id
    )
    .run();
  return { ok: true, id };
}

export async function deleteGoal(env: Env, idRaw: string) {
  const id = parsePositiveIntId(idRaw);
  const res = await env.DB.prepare(
    "UPDATE finance_goals SET is_active = 0, updated_at = ? WHERE id = ? AND is_active = 1"
  )
    .bind(nowIso(), id)
    .run();
  if (!res.meta.changes) throw new AppError("هدف پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id };
}

const contributeSchema = z
  .object({
    amount: z.number().positive().max(100_000_000_000),
    account_id: z.number().int().positive().optional().nullable(),
    timestamp: isoDateTimeSchema.optional(),
    note: z.string().max(500).default(""),
  })
  .strict();

export async function contributeGoal(
  request: Request,
  env: Env,
  idRaw: string,
  tz: string
) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, contributeSchema);
  const goal = await env.DB.prepare(
    "SELECT * FROM finance_goals WHERE id = ? AND is_active = 1"
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!goal) throw new AppError("هدف پیدا نشد", 404, "NOT_FOUND");
  const currency = goal.currency as Currency;
  await assertFinanceAccount(env, body.account_id, currency);
  const now = nowIso();
  const ts = body.timestamp ?? now;
  const res = await env.DB.prepare(
    `INSERT INTO finance_logs
      (timestamp, local_date, kind, currency, category, amount_minor, payment_method, note,
       account_id, goal_id, created_at, updated_at)
     VALUES (?, ?, 'saving', ?, ?, ?, '', ?, ?, ?, ?, ?)`
  )
    .bind(
      ts,
      toLocalDate(ts, tz),
      currency,
      String(goal.name),
      toMinorUnits(body.amount, currency),
      body.note,
      body.account_id ?? null,
      id,
      now,
      now
    )
    .run();
  return { ok: true, id: res.meta.last_row_id, goal_id: id, items: await goalItems(env) };
}

// --- Recurring finance ---
export async function listRecurringFinance(env: Env, tz: string) {
  const today = toLocalDate(new Date(), tz);
  const settings = await readPhase13Settings(env);
  const res = await env.DB.prepare(
    `SELECT t.*,
       (SELECT MAX(o.local_date) FROM finance_logs o
         WHERE o.template_id = t.id AND o.deleted_at IS NULL) AS last_occurrence_date
     FROM finance_logs t
     WHERE t.deleted_at IS NULL AND t.is_template = 1
     ORDER BY t.id DESC`
  ).all<Record<string, unknown>>();
  return {
    ok: true,
    items: res.results.map((r) => {
      const rule = parseRecurrenceRule(r.recurrence_rule_json as string, "none");
      const last = (r.last_occurrence_date as string | null) ?? String(r.local_date);
      const due = occurrenceDatesBetween(
        String(r.local_date),
        last,
        addDaysToLocalDate(today, 31),
        rule,
        settings,
        5
      );
      return {
        ...r,
        amount: fromMinorUnits(Number(r.amount_minor), r.currency as Currency),
        recurrence_rule: rule,
        next_due_date: due[0] ?? null,
        upcoming_dates: due,
      };
    }),
  };
}

/**
 * Create every due occurrence up to today for recurring templates
 * (finance periods are real money, so missed ones are NOT skipped;
 * capped per template). Idempotent: existing template+date rows win.
 */
export async function materializeRecurringFinance(env: Env, tz: string) {
  const today = toLocalDate(new Date(), tz);
  const settings = await readPhase13Settings(env);
  const templates = await env.DB.prepare(
    `SELECT t.*,
       (SELECT MAX(o.local_date) FROM finance_logs o
         WHERE o.template_id = t.id AND o.deleted_at IS NULL) AS last_occurrence_date
     FROM finance_logs t
     WHERE t.deleted_at IS NULL AND t.is_template = 1`
  ).all<Record<string, unknown>>();

  const now = nowIso();
  const stmts: D1PreparedStatement[] = [];
  let created = 0;
  for (const t of templates.results) {
    const rule = parseRecurrenceRule(t.recurrence_rule_json as string, "none");
    if (rule.type === "none") continue;
    const anchor = String(t.local_date);
    const last = (t.last_occurrence_date as string | null) ?? anchor;
    // First occurrence is the template date itself when none exists yet.
    const dates = t.last_occurrence_date
      ? occurrenceDatesBetween(anchor, last, today, rule, settings, 24)
      : [
          ...(anchor <= today ? [anchor] : []),
          ...occurrenceDatesBetween(anchor, anchor, today, rule, settings, 23),
        ];
    for (const date of dates) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO finance_logs
            (timestamp, local_date, kind, currency, category, amount_minor, payment_method, note,
             account_id, goal_id, is_template, template_id, recurrence_rule_json, created_at, updated_at)
           SELECT ?, ?, kind, currency, category, amount_minor, payment_method, note,
                  account_id, goal_id, 0, id, recurrence_rule_json, ?, ?
           FROM finance_logs
           WHERE id = ? AND NOT EXISTS (
             SELECT 1 FROM finance_logs o
             WHERE o.template_id = ? AND o.local_date = ? AND o.deleted_at IS NULL
           )`
        ).bind(
          `${date}T00:00:00.000Z`,
          date,
          now,
          now,
          t.id,
          t.id,
          date
        )
      );
      created++;
    }
  }
  if (stmts.length) await env.DB.batch(stmts);
  return { ok: true, created_candidates: created, date: today };
}

// --- Summary with FX ---
export async function getFinanceSummary(env: Env, tz: string) {
  const today = toLocalDate(new Date(), tz);
  const monthStart = `${today.slice(0, 8)}01`;
  const [balances, monthTotals, budgets, goals, settings, recurring] = await Promise.all([
    accountBalances(env),
    env.DB.prepare(
      `SELECT currency, kind, SUM(amount_minor) AS total_minor FROM finance_logs
       WHERE deleted_at IS NULL AND is_template = 0 AND is_transfer = 0 AND local_date >= ?
       GROUP BY currency, kind`
    )
      .bind(monthStart)
      .all<Record<string, unknown>>(),
    budgetProgress(env, tz),
    goalItems(env),
    readPhase13Settings(env),
    listRecurringFinance(env, tz),
  ]);

  const byCurrency: Record<string, number> = {};
  for (const a of balances.items.filter((x) => x.is_active)) {
    byCurrency[a.currency] = (byCurrency[a.currency] ?? 0) + a.balance;
  }
  for (const u of balances.unassigned) {
    byCurrency[u.currency] = (byCurrency[u.currency] ?? 0) + u.balance;
  }
  const fx = settings.fx;
  const netWorthIrt =
    (byCurrency.IRT ?? 0) +
    (fx.usd_irt ? (byCurrency.USD ?? 0) * fx.usd_irt : 0) +
    (fx.usdt_irt ? (byCurrency.USDT ?? 0) * fx.usdt_irt : 0);
  const fxComplete =
    (!byCurrency.USD || fx.usd_irt !== null) &&
    (!byCurrency.USDT || fx.usdt_irt !== null);

  return {
    ok: true,
    date: today,
    month_start: monthStart,
    accounts: balances.items,
    unassigned: balances.unassigned,
    balances_by_currency: byCurrency,
    fx,
    net_worth_irt: Math.round(netWorthIrt),
    fx_complete: fxComplete,
    month_totals: monthTotals.results.map((r) => ({
      currency: r.currency,
      kind: r.kind,
      total: fromMinorUnits(Number(r.total_minor), r.currency as Currency),
    })),
    budgets,
    goals,
    recurring: recurring.items,
  };
}

