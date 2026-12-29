import { z } from "zod";
import type { Env } from "../types.ts";
import { buildCsv } from "../lib/csv.ts";
import { AppError, parseJsonSafe } from "../lib/errors.ts";
import { isValidIsoDateString, nowIso, toLocalDate } from "../lib/time.ts";
import { computePlannedTradeMetrics, computeTradeExit, round } from "../lib/tradeMath.ts";
import { isoDateTimeSchema, parseBody, parsePositiveIntId } from "../lib/validation.ts";
import {
  DISCIPLINE_CRITERIA,
  disciplineScore,
  emptyRiskLimits,
  equitySeries,
  executionMatrix,
  groupAnalytics,
  patternAnalysis,
  performanceMetrics,
  periodPnl,
  previewImport,
  riskAnalytics,
  rollingTrend,
  sanitizeExecution,
  type JournalTrade,
  type RiskLimits,
} from "../lib/tradingJournal.ts";

/**
 * Trading journal V1.2.0 routes (prefix /api/trading-journal).
 * The existing /api/trading/* surface (trade CRUD, exits, check-ins,
 * stats, CSV export) is untouched; this adds the journal layer on top:
 * versioned strategies/setups, staged screenshots, execution/discipline
 * evaluation, backtest separation, risk limits, analytics + patterns,
 * and CSV/TSV import with preview. Dates are Gregorian throughout.
 */

const text = (max: number) => z.string().trim().max(max);
const safeUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => /^https?:\/\//i.test(v), "لینک باید با http:// یا https:// شروع شود");

// ------------------------------------------------------------ row mapping

async function loadRiskLimits(env: Env, accountId: number): Promise<RiskLimits> {
  const row = await env.DB.prepare(
    "SELECT * FROM trading_risk_limits WHERE account_id = ?"
  )
    .bind(accountId)
    .first<Record<string, unknown>>();
  if (!row) return emptyRiskLimits();
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    maxRiskPerTradePct: n(row.max_risk_per_trade_pct),
    maxDailyLossUsdt: n(row.max_daily_loss_usdt),
    maxWeeklyLossUsdt: n(row.max_weekly_loss_usdt),
    maxOpenPositions: n(row.max_open_positions),
    maxTradesPerDay: n(row.max_trades_per_day),
    maxConsecutiveLosses: n(row.max_consecutive_losses),
    disciplineWeights: sanitizeExecution({ weights: parseJsonSafe(row.discipline_weights_json as string, {}) }).weights,
  };
}

interface LoadedTrade extends JournalTrade {
  raw: Record<string, unknown>;
}

/**
 * Load trades + pre-trade psychology + previous-night sleep in 3 queries.
 * Sleep is matched by Gregorian local_date: the post_sleep row of the
 * trade's entry date (or the night before) gives duration/morning mood.
 */
async function loadTrades(
  env: Env,
  filters: { accountId: number | null; from: string | null; to: string | null }
): Promise<LoadedTrade[]> {
  const where = ["t.deleted_at IS NULL"];
  const binds: unknown[] = [];
  if (filters.accountId !== null) { where.push("t.account_id = ?"); binds.push(filters.accountId); }
  if (filters.from) { where.push("t.entry_local_date >= ?"); binds.push(filters.from); }
  if (filters.to) { where.push("t.entry_local_date <= ?"); binds.push(filters.to); }

  const [tradesRes, checkinsRes, sleepRes] = await Promise.all([
    env.DB.prepare(
      `SELECT t.*, s.name AS strategy_name, su.name AS setup_name
       FROM trades t
       LEFT JOIN trading_strategies s ON s.id = t.strategy_id
       LEFT JOIN trading_setups su ON su.id = t.setup_id
       WHERE ${where.join(" AND ")} ORDER BY t.entry_at ASC, t.id ASC LIMIT 5000`
    )
      .bind(...binds)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT c.trade_id, c.stress_level, c.confidence_level, c.primary_emotion
       FROM trade_checkins c JOIN trades t ON t.id = c.trade_id
       WHERE t.deleted_at IS NULL AND c.phase = 'pre_trade'
       ORDER BY c.timestamp ASC, c.id ASC`
    ).all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT local_date, duration_minutes, morning_mood_score
       FROM sleep_logs
       WHERE deleted_at IS NULL AND type = 'post_sleep' AND sleep_kind = 'night'
       ORDER BY local_date ASC, id ASC LIMIT 2000`
    ).all<Record<string, unknown>>(),
  ]);

  const preByTrade = new Map<number, Record<string, unknown>>();
  for (const c of checkinsRes.results) {
    const id = Number(c.trade_id);
    if (!preByTrade.has(id)) preByTrade.set(id, c); // first pre-trade check-in
  }
  const sleepByDate = new Map<string, Record<string, unknown>>();
  for (const s of sleepRes.results) sleepByDate.set(String(s.local_date), s);

  const limitsCache = new Map<number, RiskLimits>();
  const out: LoadedTrade[] = [];
  for (const r of tradesRes.results) {
    const accountId = Number(r.account_id ?? 1);
    if (!limitsCache.has(accountId)) limitsCache.set(accountId, await loadRiskLimits(env, accountId));
    const weights = limitsCache.get(accountId)!.disciplineWeights;
    const execution = sanitizeExecution(parseJsonSafe(r.execution_json as string, {}));
    const disc = disciplineScore(execution.scores, execution.weights, weights);
    const pre = preByTrade.get(Number(r.id));
    const sleep = sleepByDate.get(String(r.entry_local_date));
    const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    out.push({
      raw: r,
      id: Number(r.id),
      date: String(r.entry_local_date),
      closeDate: r.last_exit_at ? String(r.last_exit_at).slice(0, 10) : null,
      symbol: String(r.symbol ?? ""),
      strategy: String(r.strategy_name ?? r.strategy ?? ""),
      setup: String(r.setup_name ?? r.setup ?? ""),
      session: String(r.session ?? ""),
      timeframe: String(r.timeframe ?? ""),
      side: String(r.side ?? ""),
      status: String(r.status ?? "open"),
      outcome: String(r.outcome ?? "open"),
      grossPnl: Number(r.total_gross_pnl_usdt ?? 0),
      fees: Number(r.total_fees_usdt ?? 0),
      funding: Number(r.total_funding_fee_usdt ?? 0),
      netPnl: Number(r.total_net_pnl_usdt ?? 0),
      riskAmount: numOrNull(r.risk_amount_usdt),
      riskPct: numOrNull(r.acc_risked_pct),
      actualRr: numOrNull(r.actual_rr),
      margin: Number(r.margin_usdt ?? 0),
      isBacktest: Boolean(r.is_backtest),
      discipline: disc.score,
      quality: disc.quality,
      stress: pre ? numOrNull(pre.stress_level) : null,
      confidence: pre ? numOrNull(pre.confidence_level) : null,
      mood: pre ? String(pre.primary_emotion ?? "") : "",
      sleepHours:
        sleep && sleep.duration_minutes != null ? round(Number(sleep.duration_minutes) / 60, 2) : null,
      sleepMood: sleep ? numOrNull(sleep.morning_mood_score) : null,
    });
  }
  return out;
}

function parseOverviewFilters(request: Request) {
  const p = new URL(request.url).searchParams;
  const from = p.get("from");
  const to = p.get("to");
  if (from !== null && !isValidIsoDateString(from))
    throw new AppError("تاریخ شروع فیلتر معتبر نیست (Gregorian YYYY-MM-DD)", 400, "VALIDATION_ERROR");
  if (to !== null && !isValidIsoDateString(to))
    throw new AppError("تاریخ پایان فیلتر معتبر نیست (Gregorian YYYY-MM-DD)", 400, "VALIDATION_ERROR");
  if (from && to && from > to)
    throw new AppError("تاریخ شروع نمی‌تواند بعد از پایان باشد", 400, "VALIDATION_ERROR");
  const accountParam = p.get("account_id");
  const mode = p.get("mode") ?? "live";
  if (!["live", "backtest", "all"].includes(mode))
    throw new AppError("mode باید live یا backtest یا all باشد", 400, "VALIDATION_ERROR");
  return {
    from,
    to,
    accountId: accountParam === "all" ? null : accountParam ? parsePositiveIntId(accountParam) : 1,
    mode: mode as "live" | "backtest" | "all",
    strategy: (p.get("strategy") ?? "").trim(),
    setup: (p.get("setup") ?? "").trim(),
    session: (p.get("session") ?? "").trim(),
    symbol: (p.get("symbol") ?? "").trim(),
    timeframe: (p.get("timeframe") ?? "").trim(),
    side: (p.get("side") ?? "").trim().toUpperCase(),
  };
}

const applyFilters = (trades: LoadedTrade[], f: ReturnType<typeof parseOverviewFilters>) =>
  trades.filter(
    (t) =>
      (f.mode === "all" || (f.mode === "backtest") === t.isBacktest) &&
      (!f.strategy || t.strategy === f.strategy) &&
      (!f.setup || t.setup === f.setup) &&
      (!f.session || t.session === f.session) &&
      (!f.symbol || t.symbol.toUpperCase() === f.symbol.toUpperCase()) &&
      (!f.timeframe || t.timeframe === f.timeframe) &&
      (!f.side || t.side === f.side)
  );

// ---------------------------------------------------------------- overview

export async function getTradingJournalOverview(request: Request, env: Env, tz: string) {
  const f = parseOverviewFilters(request);
  const all = await loadTrades(env, f);
  const trades = applyFilters(all, f);
  const live = all.filter((t) => !t.isBacktest);
  const backtest = all.filter((t) => t.isBacktest);

  let startingBalance: number | null = null;
  if (f.accountId !== null) {
    const acct = await env.DB.prepare(
      "SELECT starting_balance_cents FROM trading_accounts WHERE id = ?"
    )
      .bind(f.accountId)
      .first<{ starting_balance_cents: number }>();
    if (!acct) throw new AppError("حساب معاملاتی پیدا نشد", 404, "NOT_FOUND");
    startingBalance = round(Number(acct.starting_balance_cents ?? 0) / 100, 2);
  }
  const limits = f.accountId !== null ? await loadRiskLimits(env, f.accountId) : emptyRiskLimits();
  const today = toLocalDate(new Date(), tz);

  const options = (pick: (t: LoadedTrade) => string) =>
    [...new Set(all.map(pick).filter(Boolean))].sort();

  return {
    ok: true,
    mode: f.mode,
    metrics: performanceMetrics(trades, startingBalance),
    equity: equitySeries(trades, startingBalance),
    periods: {
      daily: periodPnl(trades, "daily"),
      weekly: periodPnl(trades, "weekly"),
      monthly: periodPnl(trades, "monthly"),
    },
    trend: rollingTrend(trades, 10),
    groups: {
      by_strategy: groupAnalytics(trades, (t) => t.strategy),
      by_setup: groupAnalytics(trades, (t) => t.setup),
      by_session: groupAnalytics(trades, (t) => t.session),
      by_symbol: groupAnalytics(trades, (t) => t.symbol),
      by_timeframe: groupAnalytics(trades, (t) => t.timeframe),
      by_side: groupAnalytics(trades, (t) => t.side),
    },
    risk: riskAnalytics(trades, limits, today),
    risk_limits: limits,
    matrix: executionMatrix(trades),
    patterns: patternAnalysis(trades),
    comparison: {
      live: performanceMetrics(live, startingBalance),
      backtest: performanceMetrics(backtest, null),
    },
    filter_options: {
      strategies: options((t) => t.strategy),
      setups: options((t) => t.setup),
      sessions: options((t) => t.session),
      symbols: options((t) => t.symbol),
      timeframes: options((t) => t.timeframe),
    },
    trades: trades
      .slice(-200)
      .reverse()
      .map((t) => ({
        id: t.id,
        trade_number: t.raw.trade_number ?? null,
        date: t.date,
        close_date: t.closeDate,
        symbol: t.symbol,
        side: t.side,
        strategy: t.strategy,
        setup: t.setup,
        session: t.session,
        timeframe: t.timeframe,
        status: t.status,
        outcome: t.outcome,
        entry_price: t.raw.entry_price,
        stop_loss_price: t.raw.stop_loss_price ?? null,
        take_profit_price: t.raw.take_profit_price ?? null,
        avg_exit_price: t.raw.avg_exit_price ?? null,
        margin_usdt: t.margin,
        risk_amount_usdt: t.riskAmount,
        gross_pnl_usdt: t.grossPnl,
        fees_usdt: t.fees,
        net_pnl_usdt: t.netPnl,
        is_backtest: t.isBacktest,
        discipline: t.discipline,
        quality: t.quality,
        execution: sanitizeExecution(parseJsonSafe(t.raw.execution_json as string, {})),
        strategy_id: t.raw.strategy_id ?? null,
        setup_id: t.raw.setup_id ?? null,
        strategy_version_id: t.raw.strategy_version_id ?? null,
        setup_version_id: t.raw.setup_version_id ?? null,
      })),
  };
}

// ------------------------------------------------- strategies & setups CRUD

const definitionSchema = z
  .object({
    name: text(80).min(1),
    description: text(1000).default(""),
    strategy_id: z.number().int().positive().nullable().optional(), // setups only
    entry_rules: text(4000).default(""),
    exit_rules: text(4000).default(""),
    risk_rules: text(4000).default(""),
    invalidation: text(2000).default(""),
    notes: text(2000).default(""),
  })
  .strict();

type DefinitionKind = "strategies" | "setups";
const TABLES = {
  strategies: { main: "trading_strategies", versions: "trading_strategy_versions", fk: "strategy_id" },
  setups: { main: "trading_setups", versions: "trading_setup_versions", fk: "setup_id" },
} as const;

async function listDefinitions(env: Env, kind: DefinitionKind) {
  const t = TABLES[kind];
  const res = await env.DB.prepare(
    `SELECT m.*, v.id AS version_id, v.entry_rules, v.exit_rules, v.risk_rules,
            v.invalidation, v.notes, v.created_at AS version_created_at
     FROM ${t.main} m
     LEFT JOIN ${t.versions} v ON v.${t.fk} = m.id AND v.version = m.current_version
     WHERE m.deleted_at IS NULL ORDER BY m.is_active DESC, m.name ASC`
  ).all<Record<string, unknown>>();
  return {
    ok: true,
    items: res.results.map((r) => ({ ...r, is_active: Boolean(r.is_active) })),
  };
}

export const listTradingStrategies = (env: Env) => listDefinitions(env, "strategies");
export const listTradingSetups = (env: Env) => listDefinitions(env, "setups");

async function createDefinition(request: Request, env: Env, kind: DefinitionKind) {
  const body = await parseBody(request, definitionSchema);
  const t = TABLES[kind];
  const now = nowIso();
  if (kind === "setups" && body.strategy_id) {
    const s = await env.DB.prepare(
      "SELECT id FROM trading_strategies WHERE id = ? AND deleted_at IS NULL"
    )
      .bind(body.strategy_id)
      .first();
    if (!s) throw new AppError("استراتژی پیدا نشد", 404, "NOT_FOUND");
  }
  try {
    const stmts = [
      kind === "setups"
        ? env.DB.prepare(
            `INSERT INTO trading_setups (strategy_id, name, description, current_version, created_at, updated_at)
             VALUES (?, ?, ?, 1, ?, ?)`
          ).bind(body.strategy_id ?? null, body.name, body.description, now, now)
        : env.DB.prepare(
            `INSERT INTO trading_strategies (name, description, current_version, created_at, updated_at)
             VALUES (?, ?, 1, ?, ?)`
          ).bind(body.name, body.description, now, now),
    ];
    const [inserted] = await env.DB.batch(stmts);
    const id = Number(inserted!.meta.last_row_id);
    const version = await env.DB.prepare(
      `INSERT INTO ${t.versions} (${t.fk}, version, entry_rules, exit_rules, risk_rules, invalidation, notes, created_at)
       VALUES (?, 1, ?, ?, ?, ?, ?, ?)`
    )
      .bind(id, body.entry_rules, body.exit_rules, body.risk_rules, body.invalidation, body.notes, now)
      .run();
    return { ok: true, id, version: 1, version_id: Number(version.meta.last_row_id) };
  } catch (err) {
    if (/UNIQUE constraint/i.test(err instanceof Error ? err.message : ""))
      throw new AppError("این نام قبلاً ثبت شده است", 409, "DUPLICATE");
    throw err;
  }
}

export const createTradingStrategy = (request: Request, env: Env) =>
  createDefinition(request, env, "strategies");
export const createTradingSetup = (request: Request, env: Env) =>
  createDefinition(request, env, "setups");

const updateDefinitionSchema = definitionSchema
  .partial()
  .extend({ is_active: z.boolean().optional() })
  .strict();

/**
 * Editing rules creates a NEW version row; trades linked to an older
 * version keep pointing at it, so history is never rewritten. Name /
 * description / active flag update in place without a version bump.
 */
async function updateDefinition(
  request: Request,
  env: Env,
  kind: DefinitionKind,
  idRaw: string
) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateDefinitionSchema);
  const t = TABLES[kind];
  const existing = await env.DB.prepare(
    `SELECT * FROM ${t.main} WHERE id = ? AND deleted_at IS NULL`
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("مورد پیدا نشد", 404, "NOT_FOUND");
  const current = await env.DB.prepare(
    `SELECT * FROM ${t.versions} WHERE ${t.fk} = ? AND version = ?`
  )
    .bind(id, Number(existing.current_version))
    .first<Record<string, unknown>>();

  const ruleFields = ["entry_rules", "exit_rules", "risk_rules", "invalidation", "notes"] as const;
  const nextRules = Object.fromEntries(
    ruleFields.map((k) => [k, body[k] ?? String(current?.[k] ?? "")])
  ) as Record<(typeof ruleFields)[number], string>;
  const rulesChanged = ruleFields.some((k) => nextRules[k] !== String(current?.[k] ?? ""));
  const now = nowIso();
  let version = Number(existing.current_version);
  let versionId = current ? Number(current.id) : null;

  const stmts: D1PreparedStatement[] = [];
  if (rulesChanged) {
    version += 1;
    stmts.push(
      env.DB.prepare(
        `INSERT INTO ${t.versions} (${t.fk}, version, entry_rules, exit_rules, risk_rules, invalidation, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(id, version, nextRules.entry_rules, nextRules.exit_rules, nextRules.risk_rules, nextRules.invalidation, nextRules.notes, now)
    );
  }
  stmts.push(
    kind === "setups"
      ? env.DB.prepare(
          `UPDATE trading_setups SET name = ?, description = ?, strategy_id = ?,
             is_active = ?, current_version = ?, updated_at = ? WHERE id = ?`
        ).bind(
          body.name ?? existing.name,
          body.description ?? existing.description,
          body.strategy_id !== undefined ? body.strategy_id : existing.strategy_id,
          body.is_active === undefined ? existing.is_active : body.is_active ? 1 : 0,
          version, now, id
        )
      : env.DB.prepare(
          `UPDATE trading_strategies SET name = ?, description = ?,
             is_active = ?, current_version = ?, updated_at = ? WHERE id = ?`
        ).bind(
          body.name ?? existing.name,
          body.description ?? existing.description,
          body.is_active === undefined ? existing.is_active : body.is_active ? 1 : 0,
          version, now, id
        )
  );
  try {
    const results = await env.DB.batch(stmts);
    if (rulesChanged) versionId = Number(results[0]!.meta.last_row_id);
  } catch (err) {
    if (/UNIQUE constraint/i.test(err instanceof Error ? err.message : ""))
      throw new AppError("این نام قبلاً ثبت شده است", 409, "DUPLICATE");
    throw err;
  }
  return { ok: true, id, version, version_id: versionId, version_created: rulesChanged };
}

export const updateTradingStrategy = (request: Request, env: Env, id: string) =>
  updateDefinition(request, env, "strategies", id);
export const updateTradingSetup = (request: Request, env: Env, id: string) =>
  updateDefinition(request, env, "setups", id);

async function listVersions(env: Env, kind: DefinitionKind, idRaw: string) {
  const id = parsePositiveIntId(idRaw);
  const t = TABLES[kind];
  const res = await env.DB.prepare(
    `SELECT * FROM ${t.versions} WHERE ${t.fk} = ? ORDER BY version DESC`
  )
    .bind(id)
    .all<Record<string, unknown>>();
  return { ok: true, items: res.results };
}

export const listTradingStrategyVersions = (env: Env, id: string) =>
  listVersions(env, "strategies", id);
export const listTradingSetupVersions = (env: Env, id: string) =>
  listVersions(env, "setups", id);

async function deleteDefinition(env: Env, kind: DefinitionKind, idRaw: string) {
  const id = parsePositiveIntId(idRaw);
  const t = TABLES[kind];
  const res = await env.DB.prepare(
    `UPDATE ${t.main} SET deleted_at = ?, is_active = 0 WHERE id = ? AND deleted_at IS NULL`
  )
    .bind(nowIso(), id)
    .run();
  if (!res.meta.changes) throw new AppError("مورد پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id };
}

export const deleteTradingStrategy = (env: Env, id: string) =>
  deleteDefinition(env, "strategies", id);
export const deleteTradingSetup = (env: Env, id: string) =>
  deleteDefinition(env, "setups", id);

// ------------------------------------------------------- per-trade journal

const criterionScore = z.number().int().min(0).max(2).nullable();
const executionSchema = z
  .object({
    scores: z
      .object(Object.fromEntries(DISCIPLINE_CRITERIA.map((c) => [c, criterionScore.optional()])))
      .strict()
      .default({}),
    weights: z
      .object(
        Object.fromEntries(
          DISCIPLINE_CRITERIA.map((c) => [c, z.number().positive().max(100).optional()])
        )
      )
      .strict()
      .default({}),
    note: text(2000).default(""),
    strengths: text(2000).default(""),
    improvements: text(2000).default(""),
  })
  .strict();

const updateTradeJournalSchema = z
  .object({
    session: text(60).optional(),
    setup: text(80).optional(),
    strategy_id: z.number().int().positive().nullable().optional(),
    setup_id: z.number().int().positive().nullable().optional(),
    is_backtest: z.boolean().optional(),
    backtest_label: text(120).optional(),
    execution: executionSchema.optional(),
  })
  .strict();

/** Resolve the current version id of a definition (snapshot for the trade). */
async function currentVersionId(
  env: Env,
  kind: DefinitionKind,
  id: number | null
): Promise<number | null> {
  if (id === null) return null;
  const t = TABLES[kind];
  const row = await env.DB.prepare(
    `SELECT v.id FROM ${t.main} m JOIN ${t.versions} v
       ON v.${t.fk} = m.id AND v.version = m.current_version
     WHERE m.id = ? AND m.deleted_at IS NULL`
  )
    .bind(id)
    .first<{ id: number }>();
  if (!row) throw new AppError("استراتژی/ستاپ پیدا نشد", 404, "NOT_FOUND");
  return Number(row.id);
}

export async function updateTradeJournal(request: Request, env: Env, tradeIdRaw: string) {
  const tradeId = parsePositiveIntId(tradeIdRaw);
  const body = await parseBody(request, updateTradeJournalSchema);
  const existing = await env.DB.prepare(
    "SELECT * FROM trades WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(tradeId)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("ترید پیدا نشد", 404, "NOT_FOUND");

  const strategyId =
    body.strategy_id !== undefined ? body.strategy_id : (existing.strategy_id as number | null);
  const setupId =
    body.setup_id !== undefined ? body.setup_id : (existing.setup_id as number | null);
  // Snapshot the version only when the link itself changes; re-saving the
  // same link must not silently move the trade to a newer definition.
  const strategyVersionId =
    body.strategy_id !== undefined && body.strategy_id !== existing.strategy_id
      ? await currentVersionId(env, "strategies", strategyId)
      : (existing.strategy_version_id as number | null);
  const setupVersionId =
    body.setup_id !== undefined && body.setup_id !== existing.setup_id
      ? await currentVersionId(env, "setups", setupId)
      : (existing.setup_version_id as number | null);

  const execution =
    body.execution !== undefined
      ? sanitizeExecution(body.execution)
      : sanitizeExecution(parseJsonSafe(existing.execution_json as string, {}));

  await env.DB.prepare(
    `UPDATE trades SET session = ?, setup = ?, strategy_id = ?, setup_id = ?,
       strategy_version_id = ?, setup_version_id = ?, is_backtest = ?,
       backtest_label = ?, execution_json = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(
      body.session ?? existing.session ?? "",
      body.setup ?? existing.setup ?? "",
      strategyId,
      setupId,
      strategyVersionId,
      setupVersionId,
      body.is_backtest === undefined ? existing.is_backtest : body.is_backtest ? 1 : 0,
      body.backtest_label ?? existing.backtest_label ?? "",
      JSON.stringify(execution),
      nowIso(),
      tradeId
    )
    .run();

  const limits = await loadRiskLimits(env, Number(existing.account_id ?? 1));
  const disc = disciplineScore(execution.scores, execution.weights, limits.disciplineWeights);
  return { ok: true, id: tradeId, discipline: disc.score, quality: disc.quality, execution };
}

// ------------------------------------------------------------- screenshots

const SCREENSHOT_STAGES = ["pre", "entry", "during", "exit", "post"] as const;
const createScreenshotSchema = z
  .object({
    stage: z.enum(SCREENSHOT_STAGES),
    url: safeUrl,
    note: text(1000).default(""),
    taken_at: isoDateTimeSchema.optional(),
  })
  .strict();

export async function listTradeScreenshots(env: Env, tradeIdRaw: string) {
  const tradeId = parsePositiveIntId(tradeIdRaw);
  const trade = await env.DB.prepare(
    "SELECT entry_screenshot_url FROM trades WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(tradeId)
    .first<{ entry_screenshot_url: string }>();
  if (!trade) throw new AppError("ترید پیدا نشد", 404, "NOT_FOUND");
  const [shots, exits] = await Promise.all([
    env.DB.prepare(
      `SELECT * FROM trade_screenshots WHERE trade_id = ? AND deleted_at IS NULL
       ORDER BY created_at ASC, id ASC`
    )
      .bind(tradeId)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      "SELECT id, exit_screenshot_url, exit_at FROM trade_exits WHERE trade_id = ? AND exit_screenshot_url != '' ORDER BY exit_at ASC"
    )
      .bind(tradeId)
      .all<Record<string, unknown>>(),
  ]);
  // Legacy single-URL fields surface as entry/exit stage items (read-only).
  const legacy = [
    ...(trade.entry_screenshot_url
      ? [{ id: null, stage: "entry", url: trade.entry_screenshot_url, note: "", legacy: true }]
      : []),
    ...exits.results.map((e) => ({
      id: null,
      stage: "exit",
      url: String(e.exit_screenshot_url),
      note: "",
      legacy: true,
    })),
  ];
  return { ok: true, items: [...legacy, ...shots.results.map((s) => ({ ...s, legacy: false }))] };
}

export async function createTradeScreenshot(request: Request, env: Env, tradeIdRaw: string) {
  const tradeId = parsePositiveIntId(tradeIdRaw);
  const body = await parseBody(request, createScreenshotSchema);
  const trade = await env.DB.prepare(
    "SELECT id FROM trades WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(tradeId)
    .first();
  if (!trade) throw new AppError("ترید پیدا نشد", 404, "NOT_FOUND");
  const res = await env.DB.prepare(
    `INSERT INTO trade_screenshots (trade_id, stage, url, note, taken_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(tradeId, body.stage, body.url, body.note, body.taken_at ?? null, nowIso())
    .run();
  return { ok: true, id: Number(res.meta.last_row_id) };
}

export async function deleteTradeScreenshot(env: Env, idRaw: string) {
  const id = parsePositiveIntId(idRaw);
  const res = await env.DB.prepare(
    "UPDATE trade_screenshots SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(nowIso(), id)
    .run();
  if (!res.meta.changes) throw new AppError("اسکرین‌شات پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id };
}

// -------------------------------------------------------------- risk limits

const riskLimitsSchema = z
  .object({
    account_id: z.number().int().positive().default(1),
    max_risk_per_trade_pct: z.number().positive().max(100).nullable().default(null),
    max_daily_loss_usdt: z.number().positive().nullable().default(null),
    max_weekly_loss_usdt: z.number().positive().nullable().default(null),
    max_open_positions: z.number().int().positive().max(100).nullable().default(null),
    max_trades_per_day: z.number().int().positive().max(100).nullable().default(null),
    max_consecutive_losses: z.number().int().positive().max(100).nullable().default(null),
    discipline_weights: z
      .object(
        Object.fromEntries(
          DISCIPLINE_CRITERIA.map((c) => [c, z.number().positive().max(100).optional()])
        )
      )
      .strict()
      .default({}),
  })
  .strict();

export async function getTradingRiskLimits(request: Request, env: Env) {
  const accountParam = new URL(request.url).searchParams.get("account_id");
  const accountId = accountParam ? parsePositiveIntId(accountParam) : 1;
  return { ok: true, account_id: accountId, limits: await loadRiskLimits(env, accountId) };
}

export async function putTradingRiskLimits(request: Request, env: Env) {
  const body = await parseBody(request, riskLimitsSchema);
  const account = await env.DB.prepare("SELECT id FROM trading_accounts WHERE id = ?")
    .bind(body.account_id)
    .first();
  if (!account) throw new AppError("حساب معاملاتی پیدا نشد", 404, "NOT_FOUND");
  await env.DB.prepare(
    `INSERT INTO trading_risk_limits (
       account_id, max_risk_per_trade_pct, max_daily_loss_usdt, max_weekly_loss_usdt,
       max_open_positions, max_trades_per_day, max_consecutive_losses,
       discipline_weights_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(account_id) DO UPDATE SET
       max_risk_per_trade_pct = excluded.max_risk_per_trade_pct,
       max_daily_loss_usdt = excluded.max_daily_loss_usdt,
       max_weekly_loss_usdt = excluded.max_weekly_loss_usdt,
       max_open_positions = excluded.max_open_positions,
       max_trades_per_day = excluded.max_trades_per_day,
       max_consecutive_losses = excluded.max_consecutive_losses,
       discipline_weights_json = excluded.discipline_weights_json,
       updated_at = excluded.updated_at`
  )
    .bind(
      body.account_id,
      body.max_risk_per_trade_pct,
      body.max_daily_loss_usdt,
      body.max_weekly_loss_usdt,
      body.max_open_positions,
      body.max_trades_per_day,
      body.max_consecutive_losses,
      JSON.stringify(body.discipline_weights),
      nowIso()
    )
    .run();
  return { ok: true, account_id: body.account_id, limits: await loadRiskLimits(env, body.account_id) };
}

// ------------------------------------------------------------- import/export

const importSchema = z
  .object({
    csv: z.string().min(1).max(2_000_000),
    account_id: z.number().int().positive().default(1),
  })
  .strict();

async function existingImportKeys(env: Env): Promise<Set<string>> {
  const res = await env.DB.prepare(
    "SELECT import_key FROM trades WHERE import_key IS NOT NULL AND deleted_at IS NULL"
  ).all<{ import_key: string }>();
  return new Set(res.results.map((r) => r.import_key));
}

export async function previewTradingImport(request: Request, env: Env) {
  const body = await parseBody(request, importSchema);
  const preview = previewImport(body.csv, await existingImportKeys(env));
  return {
    ok: true,
    delimiter: preview.delimiter === "\t" ? "tsv" : "csv",
    total_rows: preview.totalRows,
    valid_count: preview.valid.length,
    duplicate_lines: preview.duplicateLines,
    errors: preview.errors,
    rows: preview.valid.slice(0, 50),
  };
}

/**
 * Import validated rows as trades (+ one full exit when exit_price is
 * present). Duplicates (same entry/symbol/side/price/margin key, in-file
 * or already imported) are skipped, never double-counted. Explicit
 * fees_usdt / net_pnl_usdt from the file win over rate-derived fees.
 */
export async function importTradingCsv(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, importSchema);
  const account = await env.DB.prepare("SELECT id FROM trading_accounts WHERE id = ?")
    .bind(body.account_id)
    .first();
  if (!account) throw new AppError("حساب معاملاتی پیدا نشد", 404, "NOT_FOUND");
  const preview = previewImport(body.csv, await existingImportKeys(env));
  const now = nowIso();
  let imported = 0;

  for (const row of preview.valid) {
    const metrics = computePlannedTradeMetrics({
      side: row.side,
      entryPrice: row.entryPrice,
      marginUsdt: row.marginUsdt,
      leverage: row.leverage,
      stopLossPrice: row.stopLossPrice,
      takeProfitPrice: row.takeProfitPrice,
      entryFeeRatePct: 0,
      accountBalanceUsdt: null,
    });
    const numRow = await env.DB.prepare(
      "SELECT COALESCE(MAX(trade_number), 0) AS max_num FROM trades"
    ).first<{ max_num: number }>();
    const tradeNumber = Number(numRow?.max_num ?? 0) + 1;
    const insert = await env.DB.prepare(
      `INSERT INTO trades (
         account_id, trade_number, exchange, symbol, strategy, setup, session, side,
         timeframe, entry_at, entry_local_date, entry_price, margin_usdt, leverage,
         order_value_usdt, qty, entry_fee_rate_pct, stop_loss_price, take_profit_price,
         planned_sl_pct, risk_amount_usdt, planned_rr, is_backtest, import_key, memo,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        body.account_id, tradeNumber, row.exchange, row.symbol, row.strategy, row.setup,
        row.session, row.side, row.timeframe, row.entryAt, toLocalDate(row.entryAt, tz),
        row.entryPrice, row.marginUsdt, row.leverage, metrics.orderValueUsdt, metrics.qty,
        row.stopLossPrice, row.takeProfitPrice, metrics.plannedSlPct, metrics.riskAmountUsdt,
        metrics.plannedRr, row.isBacktest ? 1 : 0, row.importKey, row.note, now, now
      )
      .run();
    const tradeId = Number(insert.meta.last_row_id);
    imported++;

    if (row.exitPrice !== null && row.exitAt) {
      const calc = computeTradeExit({
        side: row.side,
        entryPrice: row.entryPrice,
        exitPrice: row.exitPrice,
        totalQty: metrics.qty,
        totalMarginUsdt: row.marginUsdt,
        pctOfMarginClosed: 100,
        entryFeeRatePct: 0,
        exitFeeRatePct: 0,
        stopLossPrice: row.stopLossPrice,
      });
      const fees = row.feesUsdt !== null ? Math.abs(row.feesUsdt)
        : row.netPnlUsdt !== null ? round(calc.grossPnlUsdt - row.netPnlUsdt, 4)
        : 0;
      const net = row.netPnlUsdt !== null ? row.netPnlUsdt : round(calc.grossPnlUsdt - fees, 4);
      const outcome = net > 0.01 ? "win" : net < -0.01 ? "loss" : "breakeven";
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO trade_exits (
             trade_id, exit_at, exit_local_date, exit_price, pct_of_margin_closed,
             exit_type, gross_pnl_usdt, fees_usdt, net_pnl_usdt, actual_rr, note, created_at)
           VALUES (?, ?, ?, ?, 100, 'MANUAL', ?, ?, ?, ?, 'CSV import', ?)`
        ).bind(
          tradeId, row.exitAt, toLocalDate(row.exitAt, tz), row.exitPrice,
          calc.grossPnlUsdt, fees, net, calc.actualRr, now
        ),
        env.DB.prepare(
          `UPDATE trades SET status = 'closed', closed_pct = 100, last_exit_at = ?,
             avg_exit_price = ?, total_gross_pnl_usdt = ?, total_fees_usdt = ?,
             total_net_pnl_usdt = ?, actual_rr = ?, outcome = ?, updated_at = ?
           WHERE id = ?`
        ).bind(row.exitAt, row.exitPrice, calc.grossPnlUsdt, fees, net, calc.actualRr, outcome, now, tradeId),
      ]);
    }
  }

  return {
    ok: true,
    imported,
    skipped_duplicates: preview.duplicateLines.length,
    duplicate_lines: preview.duplicateLines,
    errors: preview.errors,
  };
}

/**
 * Journal CSV export (UTF-8 BOM, opens in Excel/Sheets). A real .xlsx
 * needs a spreadsheet library the project does not bundle; we export CSV
 * honestly instead of renaming CSV to .xls. Import accepts CSV and TSV
 * (Excel "Save As" either format, or paste TSV).
 */
export async function exportTradingJournalCsv(request: Request, env: Env) {
  const f = parseOverviewFilters(request);
  const trades = applyFilters(await loadTrades(env, f), f);
  const csv = buildCsv(trades, [
    { header: "entry_date", value: (t) => t.date },
    { header: "close_date", value: (t) => t.closeDate ?? "" },
    { header: "symbol", value: (t) => t.symbol },
    { header: "side", value: (t) => t.side },
    { header: "strategy", value: (t) => t.strategy },
    { header: "setup", value: (t) => t.setup },
    { header: "session", value: (t) => t.session },
    { header: "timeframe", value: (t) => t.timeframe },
    { header: "entry_price", value: (t) => t.raw.entry_price },
    { header: "stop_loss", value: (t) => t.raw.stop_loss_price ?? "" },
    { header: "take_profit", value: (t) => t.raw.take_profit_price ?? "" },
    { header: "avg_exit_price", value: (t) => t.raw.avg_exit_price ?? "" },
    { header: "margin_usdt", value: (t) => t.margin },
    { header: "risk_amount_usdt", value: (t) => t.riskAmount ?? "" },
    { header: "gross_pnl_usdt", value: (t) => t.grossPnl },
    { header: "fees_usdt", value: (t) => t.fees },
    { header: "funding_fee_usdt", value: (t) => t.funding },
    { header: "net_pnl_usdt", value: (t) => t.netPnl },
    { header: "status", value: (t) => t.status },
    { header: "outcome", value: (t) => t.outcome },
    { header: "is_backtest", value: (t) => (t.isBacktest ? 1 : 0) },
    { header: "discipline_score", value: (t) => t.discipline ?? "" },
    { header: "execution_quality", value: (t) => t.quality ?? "" },
  ]);
  return { ok: true, filename: `trading-journal-${f.mode}.csv`, csv };
}
