import type { Env, TradeExportMode, TradeSide } from "../types.ts";
import { buildCsv, type CsvColumn } from "../lib/csv.ts";
import { AppError, parseJsonSafe } from "../lib/errors.ts";
import { diffMinutes, nowIso, toLocalDate } from "../lib/time.ts";
import { classifyOutcome, computePlannedTradeMetrics, computeTradeExit, round } from "../lib/tradeMath.ts";
import { readPhase13Settings } from "../lib/phase13.ts";
import {
  createTradeExitSchema,
  createTradingAccountSchema,
  createTradeSchema,
  createTransferSchema,
  createVariableSchema,
  parseBody,
  parsePositiveIntId,
  psychologyCheckinSchema,
  slTpDirectionError,
  updateTradeSchema,
  updateTradingAccountSchema,
  updateTransferSchema,
} from "../lib/validation.ts";
import { cursorClause, pageSlice, parsePageParams } from "../lib/pagination.ts";


// D1/SQLite bind-parameter limits: never put more than 50 ids in one IN (...).
async function fetchRowsByTradeIds(
  env: Env,
  table: "trade_exits" | "trade_checkins",
  columns: string,
  orderBy: string,
  ids: number[]
): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const ph = chunk.map(() => "?").join(",");
    const res = await env.DB.prepare(
      `SELECT ${columns} FROM ${table} WHERE trade_id IN (${ph}) ORDER BY ${orderBy}`
    )
      .bind(...chunk)
      .all<Record<string, unknown>>();
    rows.push(...res.results);
  }
  return rows;
}

async function getCurrentAccountBalance(
  env: Env,
  accountId = 1,
  /** Phase 13: balance as of an instant (backdated trades must not see
   *  transfers/exits that happened after their entry). */
  asOfIso?: string
): Promise<{
  account: Record<string, unknown>;
  startingBalanceUsdt: number;
  netTransfersUsdt: number;
  realizedPnlUsdt: number;
  totalFeesUsdt: number;
  totalFundingUsdt: number;
  currentBalanceUsdt: number;
}> {
  const account = await env.DB.prepare("SELECT * FROM trading_accounts WHERE id = ?")
    .bind(accountId)
    .first<Record<string, unknown>>();
  if (!account) {
    throw new AppError("حساب معاملاتی پیدا نشد", 404, "NOT_FOUND");
  }

  const [transfersRow, tradesRow] = await Promise.all([
    env.DB.prepare(
      `SELECT COALESCE(SUM(CASE
          WHEN direction IN ('deposit', 'margin_in') THEN amount_cents
          ELSE -amount_cents END), 0) AS net_cents
       FROM trading_transfers
       WHERE account_id = ? AND deleted_at IS NULL ${asOfIso ? "AND timestamp <= ?" : ""}`
    )
      .bind(...(asOfIso ? [accountId, asOfIso] : [accountId]))
      .first<{ net_cents: number }>(),
    asOfIso
      ? env.DB.prepare(
          `SELECT COALESCE(SUM(e.net_pnl_usdt), 0) AS net_pnl,
                  COALESCE(SUM(e.fees_usdt), 0) AS total_fees,
                  COALESCE(SUM(e.funding_fee_usdt), 0) AS total_funding
           FROM trade_exits e JOIN trades t ON t.id = e.trade_id
           WHERE t.account_id = ? AND t.deleted_at IS NULL AND e.exit_at <= ?`
        )
          .bind(accountId, asOfIso)
          .first<{ net_pnl: number; total_fees: number; total_funding: number }>()
      : env.DB.prepare(
          `SELECT COALESCE(SUM(total_net_pnl_usdt), 0) AS net_pnl,
                  COALESCE(SUM(total_fees_usdt), 0) AS total_fees,
                  COALESCE(SUM(total_funding_fee_usdt), 0) AS total_funding
           FROM trades WHERE account_id = ? AND deleted_at IS NULL`
        )
          .bind(accountId)
          .first<{ net_pnl: number; total_fees: number; total_funding: number }>(),
  ]);

  const startingBalanceUsdt = round(Number(account.starting_balance_cents ?? 0) / 100, 2);
  const netTransfersUsdt = round(Number(transfersRow?.net_cents ?? 0) / 100, 2);
  const realizedPnlUsdt = round(Number(tradesRow?.net_pnl ?? 0), 4);
  const totalFeesUsdt = round(Number(tradesRow?.total_fees ?? 0), 4);
  const totalFundingUsdt = round(Number(tradesRow?.total_funding ?? 0), 4);
  const currentBalanceUsdt = round(startingBalanceUsdt + netTransfersUsdt + realizedPnlUsdt, 4);

  return {
    account,
    startingBalanceUsdt,
    netTransfersUsdt,
    realizedPnlUsdt,
    totalFeesUsdt,
    totalFundingUsdt,
    currentBalanceUsdt,
  };
}

function calcChecklistScore(checklist: Record<string, boolean>): number {
  const values = Object.values(checklist);
  if (values.length === 0) return 0;
  const checked = values.filter(Boolean).length;
  return round((checked / values.length) * 100, 1);
}

interface TradeAggregateValues {
  status: string;
  closed_pct: number;
  last_exit_at: string | null;
  avg_exit_price: number | null;
  total_gross_pnl_usdt: number;
  total_fees_usdt: number;
  total_funding_fee_usdt: number;
  total_net_pnl_usdt: number;
  actual_rr: number | null;
  trade_gain_pct: number | null;
  account_change_pct: number | null;
  balance_after_usdt: number | null;
  duration_minutes: number | null;
  outcome: string;
  primary_tracking: string;
}

/**
 * Pure aggregate computation from a trade row + its exit rows, so callers
 * can include the aggregate UPDATE in the same DB.batch as the exit /
 * check-in writes that caused it (BE-05).
 */
function computeTradeAggregates(
  trade: Record<string, unknown>,
  exits: Record<string, unknown>[]
): TradeAggregateValues {
  const marginUsdt = Number(trade.margin_usdt);
  const entryAt = String(trade.entry_at);
  const balanceBefore =
    trade.balance_before_usdt !== null && trade.balance_before_usdt !== undefined
      ? Number(trade.balance_before_usdt)
      : null;
  const primaryTracking0 = String(trade.primary_tracking ?? "");

  if (exits.length === 0) {
    return {
      status: "open",
      closed_pct: 0,
      last_exit_at: null,
      avg_exit_price: null,
      total_gross_pnl_usdt: 0,
      total_fees_usdt: 0,
      total_funding_fee_usdt: 0,
      total_net_pnl_usdt: 0,
      actual_rr: null,
      trade_gain_pct: null,
      account_change_pct: null,
      balance_after_usdt: balanceBefore,
      duration_minutes: null,
      outcome: "open",
      primary_tracking: primaryTracking0,
    };
  }

  let closedPct = 0;
  let weightedPriceSum = 0;
  let grossPnl = 0;
  let fees = 0;
  let funding = 0;
  let netPnl = 0;
  let weightedRrSum = 0;
  let rrWeightSum = 0;
  let lastExitAt = "";
  let primaryTracking = primaryTracking0;

  for (const ex of exits) {
    const pct = Number(ex.pct_of_margin_closed);
    closedPct += pct;
    weightedPriceSum += Number(ex.exit_price) * pct;
    grossPnl += Number(ex.gross_pnl_usdt);
    fees += Number(ex.fees_usdt);
    funding += Number(ex.funding_fee_usdt ?? 0);
    netPnl += Number(ex.net_pnl_usdt);
    if (ex.actual_rr !== null && ex.actual_rr !== undefined) {
      weightedRrSum += Number(ex.actual_rr) * pct;
      rrWeightSum += pct;
    }
    const exAt = String(ex.exit_at);
    if (exAt > lastExitAt) lastExitAt = exAt;
    if (!primaryTracking && ex.tracking) primaryTracking = String(ex.tracking);
  }

  closedPct = round(Math.min(closedPct, 100), 2);
  const status = closedPct >= 99.99 ? "closed" : "partial";
  const avgExitPrice = closedPct > 0 ? round(weightedPriceSum / closedPct, 6) : null;
  const totalGross = round(grossPnl, 4);
  const totalFees = round(fees, 4);
  const totalNet = round(netPnl, 4);
  const actualRr = rrWeightSum > 0 ? round(weightedRrSum / rrWeightSum, 4) : null;
  const closedMargin = marginUsdt * (closedPct / 100);
  const tradeGainPct = closedMargin > 0 ? round((totalNet / closedMargin) * 100, 2) : null;
  const accountChangePct =
    balanceBefore && balanceBefore > 0 ? round((totalNet / balanceBefore) * 100, 3) : null;
  const balanceAfter = balanceBefore !== null ? round(balanceBefore + totalNet, 4) : null;
  const durationMinutes = lastExitAt ? diffMinutes(entryAt, lastExitAt) : null;
  const outcome = classifyOutcome(closedPct, totalNet);

  return {
    status,
    closed_pct: closedPct,
    last_exit_at: lastExitAt || null,
    avg_exit_price: avgExitPrice,
    total_gross_pnl_usdt: totalGross,
    total_fees_usdt: totalFees,
    total_funding_fee_usdt: round(funding, 4),
    total_net_pnl_usdt: totalNet,
    actual_rr: actualRr,
    trade_gain_pct: tradeGainPct,
    account_change_pct: accountChangePct,
    balance_after_usdt: balanceAfter,
    duration_minutes: durationMinutes,
    outcome,
    primary_tracking: primaryTracking,
  };
}

function aggregateUpdateStatement(
  env: Env,
  tradeId: number,
  v: TradeAggregateValues,
  expectedClosedPct?: number
): D1PreparedStatement {
  // Optimistic lock (addTradeExit): only apply if closed_pct is still the
  // value the aggregates were computed from.
  const lockSql = expectedClosedPct === undefined ? "" : " AND closed_pct = ?";
  return env.DB.prepare(
    `UPDATE trades
     SET status = ?, closed_pct = ?, last_exit_at = ?, avg_exit_price = ?,
         total_gross_pnl_usdt = ?, total_fees_usdt = ?, total_funding_fee_usdt = ?, total_net_pnl_usdt = ?,
         actual_rr = ?, trade_gain_pct = ?, account_change_pct = ?,
         balance_after_usdt = ?, duration_minutes = ?, outcome = ?, primary_tracking = ?,
         updated_at = ?
     WHERE id = ?${lockSql}`
  ).bind(
    v.status,
    v.closed_pct,
    v.last_exit_at,
    v.avg_exit_price,
    v.total_gross_pnl_usdt,
    v.total_fees_usdt,
    v.total_funding_fee_usdt,
    v.total_net_pnl_usdt,
    v.actual_rr,
    v.trade_gain_pct,
    v.account_change_pct,
    v.balance_after_usdt,
    v.duration_minutes,
    v.outcome,
    v.primary_tracking,
    nowIso(),
    tradeId,
    ...(expectedClosedPct === undefined ? [] : [expectedClosedPct])
  );
}

/** Repair helper: recompute aggregates from stored exits. */
export async function recomputeTradeAggregates(env: Env, tradeId: number) {
  const trade = await env.DB.prepare("SELECT * FROM trades WHERE id = ? AND deleted_at IS NULL")
    .bind(tradeId)
    .first<Record<string, unknown>>();
  if (!trade) return null;

  const exitsRes = await env.DB.prepare(
    "SELECT * FROM trade_exits WHERE trade_id = ? ORDER BY exit_at ASC, id ASC"
  )
    .bind(tradeId)
    .all<Record<string, unknown>>();

  await aggregateUpdateStatement(
    env,
    tradeId,
    computeTradeAggregates(trade, exitsRes.results)
  ).run();
}

function mapCheckinRow(row: Record<string, unknown>) {
  return {
    ...row,
    emotion_tags: parseJsonSafe<string[]>(row.emotion_tags_json as string, []),
    mistake_tags: parseJsonSafe<string[]>(row.mistake_tags_json as string, []),
    followed_checklist: row.followed_checklist === null ? null : Boolean(row.followed_checklist),
    followed_plan: row.followed_plan === null ? null : Boolean(row.followed_plan),
  };
}

/**
 * Trade score 0-100 (phase 13): checklist discipline 40, rule adherence
 * (latest post/in check-in) 25, self rating 20, outcome quality 15.
 * Missing inputs score neutrally (half) so an unrated trade is not
 * punished as a zero.
 */
export function computeTradeScore(
  row: Record<string, unknown>,
  checkins: Record<string, unknown>[] = []
): { score: number; breakdown: Record<string, number> } {
  const checklist = round((Number(row.checklist_score ?? 0) / 100) * 40, 1);
  const adherenceRows = checkins.filter((c) => c.rule_adherence != null);
  const adherence = adherenceRows.length
    ? round((Number(adherenceRows[adherenceRows.length - 1]!.rule_adherence) / 5) * 25, 1)
    : 12.5;
  const rating =
    row.rating != null ? round((Number(row.rating) / 5) * 20, 1) : 10;
  const rr = row.actual_rr != null ? Number(row.actual_rr) : null;
  const outcome =
    row.status !== "closed"
      ? 7.5
      : rr !== null
        ? round(Math.max(0, Math.min(15, 7.5 + rr * 3.75)), 1)
        : Number(row.total_net_pnl_usdt ?? 0) > 0
          ? 12
          : Number(row.total_net_pnl_usdt ?? 0) < 0
            ? 3
            : 7.5;
  const breakdown = { checklist, rule_adherence: adherence, rating, outcome };
  return {
    score: round(checklist + adherence + rating + outcome, 1),
    breakdown,
  };
}

function mapTradeRow(
  row: Record<string, unknown>,
  exits: Record<string, unknown>[] = [],
  checkins: Record<string, unknown>[] = []
) {
  const { score, breakdown } = computeTradeScore(row, checkins);
  return {
    ...row,
    screenshot_url: row.entry_screenshot_url ?? "",
    trade_score: score,
    trade_score_breakdown: breakdown,
    checklist: parseJsonSafe<Record<string, boolean>>(row.checklist_json as string, {}),
    mistake_tags: parseJsonSafe<string[]>(row.mistake_tags_json as string, []),
    exits,
    checkins: checkins.map(mapCheckinRow),
  };
}

// --- Variables ---
export async function listVariables(env: Env) {
  const res = await env.DB.prepare(
    "SELECT * FROM trading_variables WHERE is_active = 1 ORDER BY kind ASC, sort_order ASC, id ASC"
  ).all<Record<string, unknown>>();

  const grouped: Record<string, unknown[]> = {};
  for (const row of res.results) {
    const kind = String(row.kind);
    if (!grouped[kind]) grouped[kind] = [];
    grouped[kind]!.push({
      ...row,
      meta: parseJsonSafe<Record<string, unknown>>(row.meta_json as string, {}),
    });
  }
  return { ok: true, variables: grouped };
}

export async function createVariable(request: Request, env: Env) {
  const body = await parseBody(request, createVariableSchema);
  await env.DB.prepare(
    `INSERT INTO trading_variables (kind, value, label, meta_json, sort_order, is_active)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(kind, value) DO UPDATE SET label = excluded.label, meta_json = excluded.meta_json,
       sort_order = excluded.sort_order, is_active = excluded.is_active`
  )
    .bind(body.kind, body.value, body.label || body.value, JSON.stringify(body.meta), body.sort_order, body.is_active === false ? 0 : 1)
    .run();
  return { ok: true };
}

export async function updateVariable(request: Request, env: Env, idRaw: string) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, createVariableSchema.partial().omit({ kind: true }));
  const old = await env.DB.prepare("SELECT * FROM trading_variables WHERE id = ?")
    .bind(id)
    .first<Record<string, unknown>>();
  if (!old) throw new AppError("مورد پیدا نشد", 404, "NOT_FOUND");
  try {
    await env.DB.prepare(
      "UPDATE trading_variables SET value = ?, label = ?, meta_json = ?, sort_order = ?, is_active = ? WHERE id = ?"
    )
      .bind(
        body.value ?? old.value,
        body.label ?? old.label,
        body.meta !== undefined ? JSON.stringify(body.meta) : old.meta_json,
        body.sort_order ?? old.sort_order,
        body.is_active === undefined ? old.is_active : body.is_active ? 1 : 0,
        id
      )
      .run();
  } catch {
    throw new AppError("این مورد در لیست هست", 409, "DUPLICATE");
  }
  return { ok: true, id };
}

/** Soft delete (is_active=0); restore via PATCH { is_active: true }. */
export async function deleteVariable(env: Env, idRaw: string) {
  const id = parsePositiveIntId(idRaw);
  const res = await env.DB.prepare("UPDATE trading_variables SET is_active = 0 WHERE id = ?")
    .bind(id)
    .run();
  if (!res.meta.changes) throw new AppError("مورد پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id };
}

// --- Account & Stats ---
interface EquityEvent {
  at: string;
  date: string;
  kind: "transfer" | "exit";
  amount_usdt: number;
  trade_id: number | null;
  symbol: string;
}

/**
 * Event-ordered equity (phase 13): transfers and exits interleaved by
 * their real timestamps, starting from the opening balance. The old
 * curve applied all transfers up front and ordered closed trades by
 * entry, which misstated drawdown for backdated/partial trades.
 */
async function buildEquity(
  env: Env,
  accountId: number | null,
  startingBalanceUsdt: number
) {
  const acctSql = accountId === null ? "" : "AND account_id = ?";
  const acctBind = accountId === null ? [] : [accountId];
  const [transfers, exits] = await Promise.all([
    env.DB.prepare(
      `SELECT timestamp AS at, local_date AS date, direction, amount_cents
       FROM trading_transfers WHERE deleted_at IS NULL ${acctSql}
       ORDER BY timestamp ASC, id ASC`
    )
      .bind(...acctBind)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT e.exit_at AS at, e.exit_local_date AS date, e.net_pnl_usdt AS amount,
              e.trade_id, t.symbol
       FROM trade_exits e JOIN trades t ON t.id = e.trade_id
       WHERE t.deleted_at IS NULL ${accountId === null ? "" : "AND t.account_id = ?"}
       ORDER BY e.exit_at ASC, e.id ASC`
    )
      .bind(...acctBind)
      .all<Record<string, unknown>>(),
  ]);
  const events: EquityEvent[] = [
    ...transfers.results.map((r) => ({
      at: String(r.at),
      date: String(r.date),
      kind: "transfer" as const,
      amount_usdt:
        (r.direction === "deposit" || r.direction === "margin_in" ? 1 : -1) *
        (Number(r.amount_cents) / 100),
      trade_id: null,
      symbol: "",
    })),
    ...exits.results.map((r) => ({
      at: String(r.at),
      date: String(r.date),
      kind: "exit" as const,
      amount_usdt: Number(r.amount),
      trade_id: Number(r.trade_id),
      symbol: String(r.symbol ?? ""),
    })),
  ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.kind === "transfer" ? -1 : 1));

  let running = startingBalanceUsdt;
  let peak = running;
  let maxDrawdownPct = 0;
  let maxDrawdownUsdt = 0;
  const curve = events.map((e) => {
    running = round(running + e.amount_usdt, 4);
    if (running > peak) peak = running;
    const ddUsdt = peak - running;
    if (ddUsdt > maxDrawdownUsdt) maxDrawdownUsdt = ddUsdt;
    if (peak > 0) maxDrawdownPct = Math.max(maxDrawdownPct, (ddUsdt / peak) * 100);
    return {
      at: e.at,
      date: e.date,
      kind: e.kind,
      trade_id: e.trade_id,
      symbol: e.symbol,
      amount_usdt: round(e.amount_usdt, 4),
      balance: round(running, 2),
      drawdown_pct: peak > 0 ? round((ddUsdt / peak) * 100, 2) : 0,
    };
  });
  return {
    curve,
    maxDrawdownPct: round(maxDrawdownPct, 2),
    maxDrawdownUsdt: round(maxDrawdownUsdt, 2),
    finalBalance: round(running, 4),
  };
}

function breakdownBy(
  rows: Record<string, unknown>[],
  key: (r: Record<string, unknown>) => string
) {
  const map = new Map<string, { trades: number; wins: number; net_pnl_usdt: number }>();
  for (const r of rows) {
    const k = key(r) || "—";
    const entry = map.get(k) ?? { trades: 0, wins: 0, net_pnl_usdt: 0 };
    entry.trades++;
    if (r.outcome === "win") entry.wins++;
    entry.net_pnl_usdt = round(entry.net_pnl_usdt + Number(r.total_net_pnl_usdt ?? 0), 2);
    map.set(k, entry);
  }
  return [...map.entries()]
    .map(([value, v]) => ({
      value,
      ...v,
      win_rate_pct: v.trades ? round((v.wins / v.trades) * 100, 1) : 0,
    }))
    .sort((a, b) => b.trades - a.trades)
    .slice(0, 20);
}

export async function getTradingStats(request: Request, env: Env, tz: string) {
  const url = new URL(request.url);
  const accountParam = url.searchParams.get("account_id");
  const accountId =
    accountParam === "all" ? null : accountParam ? parsePositiveIntId(accountParam) : 1;
  const today = toLocalDate(new Date(), tz);

  const accountsRes = await env.DB.prepare(
    "SELECT * FROM trading_accounts ORDER BY id ASC"
  ).all<Record<string, unknown>>();
  const selected =
    accountId === null
      ? accountsRes.results
      : accountsRes.results.filter((a) => Number(a.id) === accountId);
  if (accountId !== null && selected.length === 0) {
    throw new AppError("حساب معاملاتی پیدا نشد", 404, "NOT_FOUND");
  }
  const starting = round(
    selected.reduce((acc, a) => acc + Number(a.starting_balance_cents ?? 0) / 100, 0),
    2
  );

  const acctSql = accountId === null ? "" : "AND account_id = ?";
  const acctBind = accountId === null ? [] : [accountId];
  const [aggRow, closedRes, equity, pnlTodayRow, settings, checkinsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT
         COUNT(*) AS total_trades,
         SUM(CASE WHEN status = 'closed' AND outcome = 'win' THEN 1 ELSE 0 END) AS wins,
         SUM(CASE WHEN status = 'closed' AND outcome = 'loss' THEN 1 ELSE 0 END) AS losses,
         SUM(CASE WHEN status = 'closed' AND outcome = 'breakeven' THEN 1 ELSE 0 END) AS breakevens,
         SUM(CASE WHEN status IN ('open', 'partial') THEN 1 ELSE 0 END) AS open_positions,
         COALESCE(SUM(total_net_pnl_usdt), 0) AS realized_pnl,
         COALESCE(SUM(total_fees_usdt), 0) AS total_fees,
         COALESCE(SUM(total_funding_fee_usdt), 0) AS total_funding
       FROM trades WHERE deleted_at IS NULL ${acctSql}`
    )
      .bind(...acctBind)
      .first<Record<string, number | null>>(),
    env.DB.prepare(
      `SELECT id, symbol, strategy, side, timeframe, exchange, outcome,
              total_net_pnl_usdt, actual_rr, duration_minutes, checklist_score,
              rating, status, mistake_tags_json, last_exit_at, entry_at
       FROM trades
       WHERE deleted_at IS NULL AND status = 'closed' ${acctSql}
       ORDER BY COALESCE(last_exit_at, entry_at) ASC, id ASC`
    )
      .bind(...acctBind)
      .all<Record<string, unknown>>(),
    buildEquity(env, accountId, starting),
    // PnL today is by EXIT date (phase 13), not entry date.
    env.DB.prepare(
      `SELECT COALESCE(SUM(e.net_pnl_usdt), 0) AS pnl, COUNT(*) AS exits
       FROM trade_exits e JOIN trades t ON t.id = e.trade_id
       WHERE t.deleted_at IS NULL AND e.exit_local_date = ?
         ${accountId === null ? "" : "AND t.account_id = ?"}`
    )
      .bind(today, ...acctBind)
      .first<{ pnl: number; exits: number }>(),
    readPhase13Settings(env),
    env.DB.prepare(
      `SELECT c.primary_emotion, c.emotion_tags_json, c.rule_adherence
       FROM trade_checkins c JOIN trades t ON t.id = c.trade_id
       WHERE t.deleted_at IS NULL AND c.phase = 'post_trade'
         ${accountId === null ? "" : "AND t.account_id = ?"}`
    )
      .bind(...acctBind)
      .all<Record<string, unknown>>(),
  ]);

  const closed = closedRes.results;
  const wins = Number(aggRow?.wins ?? 0);
  const losses = Number(aggRow?.losses ?? 0);
  const decided = wins + losses;
  const winRows = closed.filter((t) => Number(t.total_net_pnl_usdt) > 0);
  const lossRows = closed.filter((t) => Number(t.total_net_pnl_usdt) < 0);
  const grossWins = winRows.reduce((a, t) => a + Number(t.total_net_pnl_usdt), 0);
  const grossLosses = Math.abs(lossRows.reduce((a, t) => a + Number(t.total_net_pnl_usdt), 0));
  const avgWin = winRows.length ? grossWins / winRows.length : null;
  const avgLoss = lossRows.length ? grossLosses / lossRows.length : null;
  const expectancy = closed.length
    ? closed.reduce((a, t) => a + Number(t.total_net_pnl_usdt), 0) / closed.length
    : null;
  const rrRows = closed.filter((t) => t.actual_rr != null);
  const durations = closed.filter((t) => t.duration_minutes != null);

  // Win/loss streaks in close order.
  let curWin = 0, curLoss = 0, maxWin = 0, maxLoss = 0;
  for (const t of closed) {
    if (t.outcome === "win") { curWin++; curLoss = 0; }
    else if (t.outcome === "loss") { curLoss++; curWin = 0; }
    else { curWin = 0; curLoss = 0; }
    maxWin = Math.max(maxWin, curWin);
    maxLoss = Math.max(maxLoss, curLoss);
  }

  const mistakeRows: Record<string, unknown>[] = [];
  for (const t of closed) {
    for (const m of parseJsonSafe<string[]>(t.mistake_tags_json as string, [])) {
      mistakeRows.push({ ...t, _mistake: m });
    }
  }
  const emotionRows: Record<string, unknown>[] = [];
  for (const c of checkinsRes.results) {
    const tags = parseJsonSafe<string[]>(c.emotion_tags_json as string, []);
    const all = c.primary_emotion ? [String(c.primary_emotion), ...tags] : tags;
    for (const e of new Set(all)) emotionRows.push({ outcome: "", total_net_pnl_usdt: 0, _emotion: e });
  }

  const pnlToday = round(Number(pnlTodayRow?.pnl ?? 0), 4);
  const accountCap =
    accountId !== null
      ? (selected[0]?.daily_loss_cap_usdt as number | null | undefined) ?? null
      : null;
  const cap = accountCap ?? settings.daily_loss_cap_usdt;
  const realized = round(Number(aggRow?.realized_pnl ?? 0), 4);
  const netTransfers = round(
    equity.curve
      .filter((e) => e.kind === "transfer")
      .reduce((a, e) => a + e.amount_usdt, 0),
    2
  );

  const main = selected[0] ?? {};
  return {
    ok: true,
    account_id: accountId,
    accounts: accountsRes.results.map((a) => ({
      id: a.id,
      name: a.name,
      currency: a.currency,
      starting_balance_usdt: round(Number(a.starting_balance_cents ?? 0) / 100, 2),
      default_risk_pct: a.default_risk_pct,
      default_fee_rate_pct: a.default_fee_rate_pct,
      daily_loss_cap_usdt: a.daily_loss_cap_usdt ?? null,
      is_active: Boolean(a.is_active ?? 1),
    })),
    account: {
      id: accountId ?? "all",
      name: accountId === null ? "همه حساب‌ها" : main.name,
      currency: main.currency ?? "USDT",
      starting_balance_usdt: starting,
      net_transfers_usdt: netTransfers,
      realized_pnl_usdt: realized,
      total_fees_usdt: round(Number(aggRow?.total_fees ?? 0), 4),
      total_funding_fee_usdt: round(Number(aggRow?.total_funding ?? 0), 4),
      current_balance_usdt: equity.finalBalance,
      default_risk_pct: main.default_risk_pct,
      default_fee_rate_pct: main.default_fee_rate_pct,
    },
    stats: {
      total_trades: Number(aggRow?.total_trades ?? 0),
      closed_trades: closed.length,
      wins,
      losses,
      breakevens: Number(aggRow?.breakevens ?? 0),
      open_positions: Number(aggRow?.open_positions ?? 0),
      win_rate_pct: decided > 0 ? round((wins / decided) * 100, 1) : 0,
      profit_factor: grossLosses > 0 ? round(grossWins / grossLosses, 2) : null,
      expectancy_usdt: expectancy === null ? null : round(expectancy, 4),
      avg_win_usdt: avgWin === null ? null : round(avgWin, 4),
      avg_loss_usdt: avgLoss === null ? null : round(avgLoss, 4),
      payoff_ratio:
        avgWin !== null && avgLoss !== null && avgLoss > 0
          ? round(avgWin / avgLoss, 2)
          : null,
      best_trade_usdt: closed.length
        ? round(Math.max(...closed.map((t) => Number(t.total_net_pnl_usdt))), 4)
        : null,
      worst_trade_usdt: closed.length
        ? round(Math.min(...closed.map((t) => Number(t.total_net_pnl_usdt))), 4)
        : null,
      avg_rr: rrRows.length
        ? round(rrRows.reduce((a, t) => a + Number(t.actual_rr), 0) / rrRows.length, 2)
        : null,
      avg_duration_min: durations.length
        ? Math.round(
            durations.reduce((a, t) => a + Number(t.duration_minutes), 0) / durations.length
          )
        : null,
      avg_trade_score: closed.length
        ? round(
            closed.reduce((a, t) => a + computeTradeScore(t).score, 0) / closed.length,
            1
          )
        : null,
      current_win_streak: curWin,
      current_loss_streak: curLoss,
      max_win_streak: maxWin,
      max_loss_streak: maxLoss,
      max_drawdown_pct: equity.maxDrawdownPct,
      max_drawdown_usdt: equity.maxDrawdownUsdt,
    },
    pnl_today: {
      date: today,
      net_pnl_usdt: pnlToday,
      exits_count: Number(pnlTodayRow?.exits ?? 0),
    },
    daily_loss_cap: {
      cap_usdt: cap,
      enforce: settings.daily_loss_cap_enforce,
      pnl_today_usdt: pnlToday,
      remaining_usdt: cap === null ? null : round(cap + Math.min(0, pnlToday), 4),
      breached: cap !== null && pnlToday <= -cap,
    },
    breakdowns: {
      by_symbol: breakdownBy(closed, (r) => String(r.symbol ?? "")),
      by_strategy: breakdownBy(closed, (r) => String(r.strategy ?? "")),
      by_side: breakdownBy(closed, (r) => String(r.side ?? "")),
      by_timeframe: breakdownBy(closed, (r) => String(r.timeframe ?? "")),
      by_exchange: breakdownBy(closed, (r) => String(r.exchange ?? "")),
      by_mistake: breakdownBy(mistakeRows, (r) => String(r._mistake ?? "")),
      by_emotion: breakdownBy(emotionRows, (r) => String(r._emotion ?? "")),
    },
    equity_curve: equity.curve,
  };
}

export async function listTradingAccounts(env: Env) {
  const res = await env.DB.prepare(
    "SELECT * FROM trading_accounts ORDER BY id ASC"
  ).all<Record<string, unknown>>();
  const accounts = [];
  for (const a of res.results) {
    const bal = await getCurrentAccountBalance(env, Number(a.id));
    accounts.push({
      id: a.id,
      name: a.name,
      currency: a.currency,
      starting_balance_usdt: bal.startingBalanceUsdt,
      net_transfers_usdt: bal.netTransfersUsdt,
      realized_pnl_usdt: bal.realizedPnlUsdt,
      current_balance_usdt: bal.currentBalanceUsdt,
      default_risk_pct: a.default_risk_pct,
      default_fee_rate_pct: a.default_fee_rate_pct,
      daily_loss_cap_usdt: a.daily_loss_cap_usdt ?? null,
      is_active: Boolean(a.is_active ?? 1),
    });
  }
  return { ok: true, items: accounts };
}

export async function createTradingAccount(request: Request, env: Env) {
  const body = await parseBody(request, createTradingAccountSchema);
  const now = nowIso();
  const res = await env.DB.prepare(
    `INSERT INTO trading_accounts
      (name, currency, starting_balance_cents, default_risk_pct, default_fee_rate_pct,
       daily_loss_cap_usdt, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
  )
    .bind(
      body.name,
      body.currency,
      Math.round(body.starting_balance_usdt * 100),
      body.default_risk_pct,
      body.default_fee_rate_pct,
      body.daily_loss_cap_usdt ?? null,
      now,
      now
    )
    .run();
  return { ok: true, id: res.meta.last_row_id };
}

export async function updateTradingAccountById(
  request: Request,
  env: Env,
  idRaw: string
) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateTradingAccountSchema);
  const existing = await env.DB.prepare("SELECT * FROM trading_accounts WHERE id = ?")
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("حساب پیدا نشد", 404, "NOT_FOUND");
  await env.DB.prepare(
    `UPDATE trading_accounts
     SET name = ?, starting_balance_cents = ?, default_risk_pct = ?,
         default_fee_rate_pct = ?, daily_loss_cap_usdt = ?, is_active = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(
      body.name ?? existing.name,
      body.starting_balance_usdt !== undefined
        ? Math.round(body.starting_balance_usdt * 100)
        : Number(existing.starting_balance_cents),
      body.default_risk_pct ?? existing.default_risk_pct,
      body.default_fee_rate_pct ?? existing.default_fee_rate_pct,
      body.daily_loss_cap_usdt !== undefined
        ? body.daily_loss_cap_usdt
        : existing.daily_loss_cap_usdt,
      body.is_active === undefined ? (existing.is_active ?? 1) : body.is_active ? 1 : 0,
      nowIso(),
      id
    )
    .run();
  return { ok: true, id };
}

/** Legacy PATCH /api/trading/account = account 1. */
export async function updateTradingAccount(request: Request, env: Env) {
  return updateTradingAccountById(request, env, "1");
}

/** Weekly trading review: 7 days ending `date` (default today) vs prior 7. */
export async function getTradingWeeklyReview(request: Request, env: Env, tz: string) {
  const url = new URL(request.url);
  const dateParam = url.searchParams.get("date");
  const end =
    dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)
      ? dateParam
      : toLocalDate(new Date(), tz);
  const start = new Date(`${end}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - 6);
  const from = start.toISOString().slice(0, 10);
  const prevEnd = new Date(`${from}T00:00:00Z`);
  prevEnd.setUTCDate(prevEnd.getUTCDate() - 1);
  const prevFrom = new Date(prevEnd);
  prevFrom.setUTCDate(prevFrom.getUTCDate() - 6);
  const prevFromStr = prevFrom.toISOString().slice(0, 10);
  const prevEndStr = prevEnd.toISOString().slice(0, 10);

  const [exitsRes, tradesRes, journalRes, checkinsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT e.exit_local_date AS date, e.net_pnl_usdt, e.funding_fee_usdt, e.fees_usdt
       FROM trade_exits e JOIN trades t ON t.id = e.trade_id
       WHERE t.deleted_at IS NULL AND e.exit_local_date BETWEEN ? AND ?`
    )
      .bind(prevFromStr, end)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT * FROM trades WHERE deleted_at IS NULL
         AND entry_local_date BETWEEN ? AND ? ORDER BY entry_at ASC`
    )
      .bind(from, end)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT kind, COUNT(*) AS cnt FROM trading_journal_entries
       WHERE deleted_at IS NULL AND local_date BETWEEN ? AND ? GROUP BY kind`
    )
      .bind(from, end)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Record<string, unknown>[] })),
    env.DB.prepare(
      `SELECT rule_adherence, stress_level, fomo_urge, primary_emotion, mistake_tags_json
       FROM trade_checkins WHERE local_date BETWEEN ? AND ?`
    )
      .bind(from, end)
      .all<Record<string, unknown>>(),
  ]);

  const pnlIn = (a: string, b: string) =>
    round(
      exitsRes.results
        .filter((e) => String(e.date) >= a && String(e.date) <= b)
        .reduce((acc, e) => acc + Number(e.net_pnl_usdt), 0),
      4
    );
  const daily: { date: string; net_pnl_usdt: number }[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(`${from}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + i);
    const ds = d.toISOString().slice(0, 10);
    daily.push({ date: ds, net_pnl_usdt: pnlIn(ds, ds) });
  }
  const closed = tradesRes.results.filter((t) => t.status === "closed");
  const mistakes = new Map<string, number>();
  for (const t of tradesRes.results) {
    for (const m of parseJsonSafe<string[]>(t.mistake_tags_json as string, [])) {
      mistakes.set(m, (mistakes.get(m) ?? 0) + 1);
    }
  }
  const avgOf = (rows: Record<string, unknown>[], key: string) => {
    const nums = rows.map((r) => r[key]).filter((v): v is number => typeof v === "number");
    return nums.length ? round(nums.reduce((a, b) => a + b, 0) / nums.length, 2) : null;
  };
  return {
    ok: true,
    range: { from, to: end },
    previous_range: { from: prevFromStr, to: prevEndStr },
    net_pnl_usdt: pnlIn(from, end),
    previous_net_pnl_usdt: pnlIn(prevFromStr, prevEndStr),
    fees_usdt: round(
      exitsRes.results
        .filter((e) => String(e.date) >= from)
        .reduce((a, e) => a + Number(e.fees_usdt) + Number(e.funding_fee_usdt ?? 0), 0),
      4
    ),
    trades_opened: tradesRes.results.length,
    trades_closed: closed.length,
    wins: closed.filter((t) => t.outcome === "win").length,
    losses: closed.filter((t) => t.outcome === "loss").length,
    avg_trade_score: closed.length
      ? round(closed.reduce((a, t) => a + computeTradeScore(t).score, 0) / closed.length, 1)
      : null,
    avg_rule_adherence: avgOf(checkinsRes.results, "rule_adherence"),
    avg_stress: avgOf(checkinsRes.results, "stress_level"),
    avg_fomo_urge: avgOf(checkinsRes.results, "fomo_urge"),
    top_mistakes: [...mistakes.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10),
    journal_by_kind: Object.fromEntries(
      journalRes.results.map((r) => [String(r.kind), Number(r.cnt)])
    ),
    daily_pnl: daily,
    best_trade: closed.length
      ? closed.reduce((a, t) =>
          Number(t.total_net_pnl_usdt) > Number(a.total_net_pnl_usdt) ? t : a
        )
      : null,
    worst_trade: closed.length
      ? closed.reduce((a, t) =>
          Number(t.total_net_pnl_usdt) < Number(a.total_net_pnl_usdt) ? t : a
        )
      : null,
  };
}

// --- Transfers ---
export async function listTransfers(request: Request, env: Env) {
  const { limit, beforeId } = parsePageParams(request, 100);
  const cursor = cursorClause("trading_transfers", "timestamp", beforeId);
  const accountParam = new URL(request.url).searchParams.get("account_id");
  const accountSql = accountParam === "all" ? "" : "account_id = ? AND ";
  const accountBind = accountParam === "all" ? [] : [accountParam ? parsePositiveIntId(accountParam) : 1];
  const res = await env.DB.prepare(
    `SELECT * FROM trading_transfers
     WHERE ${accountSql}deleted_at IS NULL${cursor.sql}
     ORDER BY timestamp DESC, id DESC LIMIT ?`
  )
    .bind(...accountBind, ...cursor.binds, limit + 1)
    .all<Record<string, unknown>>();
  const { items: pageRows, ...meta } = pageSlice(res.results, limit);
  return {
    ok: true,
    items: pageRows.map((r) => ({ ...r, amount_usdt: round(Number(r.amount_cents) / 100, 2) })),
    ...meta,
  };
}

export async function updateTransfer(
  request: Request,
  env: Env,
  idRaw: string | undefined,
  tz: string
) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateTransferSchema);
  const existing = await env.DB.prepare(
    "SELECT * FROM trading_transfers WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("تراکنش انتقال پیدا نشد", 404, "NOT_FOUND");
  const ts = body.timestamp ?? String(existing.timestamp);
  const localDate = toLocalDate(ts, tz);
  await env.DB.prepare(
    `UPDATE trading_transfers
     SET timestamp = ?, local_date = ?, direction = ?, amount_cents = ?, screenshot_url = ?, note = ?,
         account_id = ?
     WHERE id = ?`
  )
    .bind(
      ts,
      localDate,
      body.direction ?? existing.direction,
      body.amount_usdt !== undefined
        ? Math.round(body.amount_usdt * 100)
        : existing.amount_cents,
      body.screenshot_url ?? existing.screenshot_url,
      body.note ?? existing.note,
      body.account_id ?? existing.account_id,
      id
    )
    .run();
  return { ok: true, id, local_date: localDate };
}

export async function createTransfer(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, createTransferSchema);
  const now = nowIso();
  const ts = body.timestamp ?? now;
  const localDate = toLocalDate(ts, tz);
  const amountCents = Math.round(body.amount_usdt * 100);

  const res = await env.DB.prepare(
    `INSERT INTO trading_transfers
      (account_id, timestamp, local_date, direction, amount_cents, screenshot_url, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(body.account_id ?? 1, ts, localDate, body.direction, amountCents, body.screenshot_url, body.note, now)
    .run();

  return { ok: true, id: res.meta.last_row_id };
}

export async function deleteTransfer(env: Env, idRaw: string | undefined) {
  const id = parsePositiveIntId(idRaw);
  const res = await env.DB.prepare(
    "UPDATE trading_transfers SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(nowIso(), id)
    .run();
  if (!res.meta.changes) throw new AppError("تراکنش انتقال پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id };
}

// --- Trades CRUD ---
export async function listTrades(request: Request, env: Env) {
  const url = new URL(request.url);
  const status = url.searchParams.get("status"); // open | partial | closed
  const marketType = url.searchParams.get("market_type");
  const symbol = url.searchParams.get("symbol");
  const accountParam = url.searchParams.get("account_id");
  const { limit, beforeId } = parsePageParams(request, 50);
  const cursor = cursorClause("trades", "entry_at", beforeId);

  const where: string[] = ["deleted_at IS NULL"];
  const binds: unknown[] = [];

  if (status === "open") {
    where.push("status IN ('open', 'partial')");
  } else if (status === "closed") {
    where.push("status = 'closed'");
  }
  if (marketType && ["crypto", "commodity", "forex", "stock", "index", "other"].includes(marketType)) {
    where.push("market_type = ?");
    binds.push(marketType);
  }
  if (symbol) {
    where.push("UPPER(symbol) = UPPER(?)");
    binds.push(symbol.trim());
  }
  if (accountParam && accountParam !== "all") {
    where.push("account_id = ?");
    binds.push(parsePositiveIntId(accountParam));
  }

  const tradesRes = await env.DB.prepare(
    `SELECT * FROM trades WHERE ${where.join(" AND ")}${cursor.sql} ORDER BY entry_at DESC, id DESC LIMIT ?`
  )
    .bind(...binds, ...cursor.binds, limit + 1)
    .all<Record<string, unknown>>();

  const { items: trades, ...meta } = pageSlice(tradesRes.results, limit);
  if (trades.length === 0) return { ok: true, items: [], next_before_id: null, has_more: false };

  const ids = trades.map((t) => Number(t.id));
  const [exitRows, checkinRows] = await Promise.all([
    fetchRowsByTradeIds(env, "trade_exits", "*", "exit_at ASC, id ASC", ids),
    fetchRowsByTradeIds(env, "trade_checkins", "*", "timestamp ASC, id ASC", ids),
  ]);

  const exitsByTrade = new Map<number, Record<string, unknown>[]>();
  for (const ex of exitRows) {
    const tid = Number(ex.trade_id);
    if (!exitsByTrade.has(tid)) exitsByTrade.set(tid, []);
    exitsByTrade.get(tid)!.push(ex);
  }

  const checkinsByTrade = new Map<number, Record<string, unknown>[]>();
  for (const ch of checkinRows) {
    const tid = Number(ch.trade_id);
    if (!checkinsByTrade.has(tid)) checkinsByTrade.set(tid, []);
    checkinsByTrade.get(tid)!.push(ch);
  }

  return {
    ok: true,
    items: trades.map((t) =>
      mapTradeRow(t, exitsByTrade.get(Number(t.id)) ?? [], checkinsByTrade.get(Number(t.id)) ?? [])
    ),
    ...meta,
  };
}

export async function createTrade(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, createTradeSchema);
  const now = nowIso();
  const entryAt = body.entry_at ?? now;
  const entryLocalDate = toLocalDate(entryAt, tz);

  const accountId = body.account_id ?? 1;
  // Backdated entry: balance/metrics as of entry time, not today.
  const bal = await getCurrentAccountBalance(env, accountId, entryAt);
  const settings = await readPhase13Settings(env);
  const cap =
    (bal.account.daily_loss_cap_usdt as number | null | undefined) ??
    settings.daily_loss_cap_usdt;
  let dailyLossWarning: string | null = null;
  if (cap !== null && cap !== undefined) {
    const pnlRow = await env.DB.prepare(
      `SELECT COALESCE(SUM(e.net_pnl_usdt), 0) AS pnl
       FROM trade_exits e JOIN trades t ON t.id = e.trade_id
       WHERE t.deleted_at IS NULL AND t.account_id = ? AND e.exit_local_date = ?`
    )
      .bind(accountId, entryLocalDate)
      .first<{ pnl: number }>();
    const pnl = Number(pnlRow?.pnl ?? 0);
    if (pnl <= -cap) {
      if (settings.daily_loss_cap_enforce) {
        throw new AppError(
          `سقف ضرر روزانه (${cap} USDT) رسیده است؛ ورود جدید بسته است`,
          409,
          "DAILY_LOSS_CAP"
        );
      }
      dailyLossWarning = `سقف ضرر روزانه (${cap} USDT) رد شده است (PnL امروز: ${round(pnl, 2)})`;
    }
  }
  const metrics = computePlannedTradeMetrics({
    side: body.side,
    entryPrice: body.entry_price,
    marginUsdt: body.margin_usdt,
    leverage: body.leverage,
    stopLossPrice: body.stop_loss_price,
    takeProfitPrice: body.take_profit_price,
    entryFeeRatePct: body.entry_fee_rate_pct,
    accountBalanceUsdt: bal.currentBalanceUsdt,
  });
  const checklistScore = calcChecklistScore(body.checklist);

  // trade_number is MAX+1 guarded by the unique index (migration 0005):
  // on a concurrent-create collision the whole batch rolls back and we
  // retry with a fresh number. Trade + pre-trade check-in are one
  // DB.batch transaction (BE-05); the check-in references the trade by
  // its unique trade_number inside the batch.
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const numRow = await env.DB.prepare(
      "SELECT COALESCE(MAX(trade_number), 0) AS max_num FROM trades"
    ).first<{ max_num: number }>();
    const tradeNumber = Number(numRow?.max_num ?? 0) + 1;

    const insertTrade = env.DB.prepare(
      `INSERT INTO trades (
        account_id, trade_number, tag, ps_tag, exchange, market_type, symbol, strategy, side, order_type, timeframe,
        entry_at, entry_local_date, entry_price, margin_usdt, leverage, order_value_usdt, qty, entry_fee_rate_pct,
        stop_loss_price, take_profit_price, entry_screenshot_url, checklist_json, checklist_score,
        position_to_acc_pct, planned_sl_pct, risk_amount_usdt, acc_risked_pct, planned_rr,
        balance_before_usdt, balance_after_usdt, memo, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      accountId,
      tradeNumber,
      body.tag,
      body.ps_tag,
      body.exchange,
      body.market_type,
      body.symbol.toUpperCase(),
      body.strategy,
      body.side,
      body.order_type,
      body.timeframe,
      entryAt,
      entryLocalDate,
      body.entry_price,
      body.margin_usdt,
      body.leverage,
      metrics.orderValueUsdt,
      metrics.qty,
      body.entry_fee_rate_pct,
      body.stop_loss_price ?? null,
      body.take_profit_price ?? null,
      body.screenshot_url ?? body.entry_screenshot_url,
      JSON.stringify(body.checklist),
      checklistScore,
      metrics.positionToAccPct,
      metrics.plannedSlPct,
      metrics.riskAmountUsdt,
      metrics.accRiskedPct,
      metrics.plannedRr,
      bal.currentBalanceUsdt,
      bal.currentBalanceUsdt,
      body.memo,
      now,
      now
    );

    const stmts: D1PreparedStatement[] = [insertTrade];
    if (body.pre_checkin) {
      stmts.push(
        ...checkinStatements(
          env,
          "(SELECT id FROM trades WHERE trade_number = ?)",
          tradeNumber,
          { ...body.pre_checkin, phase: "pre_trade" },
          tz
        )
      );
    }

    try {
      const results = await env.DB.batch(stmts);
      return {
        ok: true,
        id: Number(results[0]!.meta.last_row_id),
        trade_number: tradeNumber,
        account_id: accountId,
        entry_at: entryAt,
        entry_local_date: entryLocalDate,
        balance_before_usdt: bal.currentBalanceUsdt,
        warning: dailyLossWarning,
        metrics,
      };
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (!/trade_number|UNIQUE constraint/i.test(msg)) throw err;
      // Collision with a concurrent create: recompute MAX+1 and retry.
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new AppError("ثبت پوزیشن ناموفق بود؛ دوباره تلاش کن", 409, "TRADE_NUMBER_CONFLICT");
}

export async function updateTrade(
  request: Request,
  env: Env,
  idRaw: string | undefined,
  tz: string
) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateTradeSchema);
  const existing = await env.DB.prepare("SELECT * FROM trades WHERE id = ? AND deleted_at IS NULL")
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("ترید پیدا نشد", 404, "NOT_FOUND");

  const nextSide = (body.side ?? existing.side) as TradeSide;
  const nextEntryAt = body.entry_at ?? String(existing.entry_at);
  const nextEntryLocalDate = toLocalDate(nextEntryAt, tz);
  const nextEntry = body.entry_price ?? Number(existing.entry_price);
  const nextMargin = body.margin_usdt ?? Number(existing.margin_usdt);
  const nextLev = body.leverage ?? Number(existing.leverage);
  const nextFee = body.entry_fee_rate_pct ?? Number(existing.entry_fee_rate_pct);
  const nextSl = body.stop_loss_price !== undefined ? body.stop_loss_price : (existing.stop_loss_price as number | null);
  const nextTp = body.take_profit_price !== undefined ? body.take_profit_price : (existing.take_profit_price as number | null);
  const nextChecklist =
    body.checklist ?? parseJsonSafe<Record<string, boolean>>(existing.checklist_json as string, {});

  // Direction validation on the merged values, but only when the patch
  // touches side/entry/SL/TP (a legacy invalid row stays editable otherwise).
  if (
    body.side !== undefined || body.entry_price !== undefined ||
    body.stop_loss_price !== undefined || body.take_profit_price !== undefined
  ) {
    const dirErr = slTpDirectionError(nextSide, nextEntry, nextSl, nextTp);
    if (dirErr) throw new AppError(dirErr, 400, "INVALID_SL_TP_DIRECTION");
  }

  const metrics = computePlannedTradeMetrics({
    side: nextSide,
    entryPrice: nextEntry,
    marginUsdt: nextMargin,
    leverage: nextLev,
    stopLossPrice: nextSl,
    takeProfitPrice: nextTp,
    entryFeeRatePct: nextFee,
    accountBalanceUsdt: existing.balance_before_usdt !== null ? Number(existing.balance_before_usdt) : null,
  });

  // Entry/margin/leverage/fee edits invalidate stored exit PnL: recompute
  // every exit from its own exit_price/pct/fee-rate against the new entry,
  // then write trade + exits + aggregates in ONE batch (BE-05).
  const exitsRes = await env.DB.prepare(
    "SELECT * FROM trade_exits WHERE trade_id = ? ORDER BY exit_at ASC, id ASC"
  )
    .bind(id)
    .all<Record<string, unknown>>();

  if (body.entry_at !== undefined) {
    const firstExitAt = exitsRes.results[0]?.exit_at as string | undefined;
    if (firstExitAt && nextEntryAt > firstExitAt) {
      throw new AppError("زمان ورود نمی‌تواند بعد از اولین خروج باشد", 400, "EXIT_BEFORE_ENTRY");
    }
  }

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE trades
       SET tag = ?, ps_tag = ?, exchange = ?, market_type = ?, symbol = ?, strategy = ?, side = ?,
           order_type = ?, timeframe = ?, entry_at = ?, entry_local_date = ?, entry_price = ?,
           margin_usdt = ?, leverage = ?, order_value_usdt = ?, qty = ?, entry_fee_rate_pct = ?,
           stop_loss_price = ?, take_profit_price = ?, entry_screenshot_url = ?, checklist_json = ?,
           checklist_score = ?, position_to_acc_pct = ?, planned_sl_pct = ?, risk_amount_usdt = ?,
           acc_risked_pct = ?, planned_rr = ?, primary_tracking = ?, rating = ?,
           mistake_tags_json = ?, memo = ?, lesson = ?, account_id = ?, updated_at = ?
       WHERE id = ?`
    ).bind(
      body.tag ?? existing.tag,
      body.ps_tag ?? existing.ps_tag,
      body.exchange ?? existing.exchange,
      body.market_type ?? existing.market_type,
      (body.symbol ?? String(existing.symbol)).toUpperCase(),
      body.strategy ?? existing.strategy,
      nextSide,
      body.order_type ?? existing.order_type,
      body.timeframe ?? existing.timeframe,
      nextEntryAt,
      nextEntryLocalDate,
      nextEntry,
      nextMargin,
      nextLev,
      metrics.orderValueUsdt,
      metrics.qty,
      nextFee,
      nextSl,
      nextTp,
      body.screenshot_url ?? body.entry_screenshot_url ?? existing.entry_screenshot_url,
      JSON.stringify(nextChecklist),
      calcChecklistScore(nextChecklist),
      metrics.positionToAccPct,
      metrics.plannedSlPct,
      metrics.riskAmountUsdt,
      metrics.accRiskedPct,
      metrics.plannedRr,
      body.primary_tracking ?? existing.primary_tracking,
      body.rating !== undefined ? body.rating : existing.rating,
      body.mistake_tags !== undefined ? JSON.stringify(body.mistake_tags) : existing.mistake_tags_json,
      body.memo ?? existing.memo,
      body.lesson ?? existing.lesson,
      body.account_id ?? existing.account_id,
      nowIso(),
      id
    ),
  ];

  const updatedExits = exitsRes.results.map((ex) => {
    const calc = computeTradeExit({
      side: nextSide,
      entryPrice: nextEntry,
      exitPrice: Number(ex.exit_price),
      totalQty: metrics.qty,
      totalMarginUsdt: nextMargin,
      pctOfMarginClosed: Number(ex.pct_of_margin_closed),
      entryFeeRatePct: nextFee,
      exitFeeRatePct: Number(ex.exit_fee_rate_pct),
      fundingFeeUsdt: Number(ex.funding_fee_usdt ?? 0),
      stopLossPrice: nextSl,
    });
    stmts.push(
      env.DB.prepare(
        "UPDATE trade_exits SET gross_pnl_usdt = ?, fees_usdt = ?, net_pnl_usdt = ?, actual_rr = ? WHERE id = ?"
      ).bind(calc.grossPnlUsdt, calc.feesUsdt, calc.netPnlUsdt, calc.actualRr, ex.id)
    );
    return {
      ...ex,
      gross_pnl_usdt: calc.grossPnlUsdt,
      fees_usdt: calc.feesUsdt,
      net_pnl_usdt: calc.netPnlUsdt,
      actual_rr: calc.actualRr,
    };
  });

  const nextTradeRow = {
    ...existing,
    entry_at: nextEntryAt,
    margin_usdt: nextMargin,
    primary_tracking: body.primary_tracking ?? existing.primary_tracking,
  };
  stmts.push(
    aggregateUpdateStatement(env, id, computeTradeAggregates(nextTradeRow, updatedExits))
  );

  await env.DB.batch(stmts);
  return { ok: true, id, entry_at: nextEntryAt, entry_local_date: nextEntryLocalDate };
}

export async function deleteTrade(env: Env, idRaw: string | undefined) {
  const id = parsePositiveIntId(idRaw);
  const res = await env.DB.prepare(
    "UPDATE trades SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(nowIso(), nowIso(), id)
    .run();
  if (!res.meta.changes) throw new AppError("ترید پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id };
}

// --- Trade Exits (supports partial closes like 80% / 20%) ---
export async function addTradeExit(
  request: Request,
  env: Env,
  tradeIdRaw: string | undefined,
  tz: string
) {
  const tradeId = parsePositiveIntId(tradeIdRaw);
  const body = await parseBody(request, createTradeExitSchema);

  const trade = await env.DB.prepare("SELECT * FROM trades WHERE id = ? AND deleted_at IS NULL")
    .bind(tradeId)
    .first<Record<string, unknown>>();
  if (!trade) throw new AppError("ترید پیدا نشد", 404, "NOT_FOUND");

  const currentClosed = Number(trade.closed_pct ?? 0);
  const remainingPct = round(100 - currentClosed, 2);
  if (remainingPct <= 0) {
    throw new AppError("پوزیشن کاملاً بسته شده است", 409, "POSITION_CLOSED");
  }
  // Close-remaining exact (phase 13): explicit flag, or a pct within
  // 0.01 of the remainder snaps to the exact remainder so 33.33+33.33
  // +33.34-style splits always reach exactly 100.
  let pctClosed = body.close_remaining ? remainingPct : body.pct_of_margin_closed;
  if (pctClosed === undefined) {
    throw new AppError(
      "درصد خروج یا close_remaining لازم است",
      400,
      "VALIDATION_ERROR"
    );
  }
  if (Math.abs(pctClosed - remainingPct) <= 0.01) pctClosed = remainingPct;
  if (currentClosed + pctClosed > 100.01) {
    throw new AppError(
      `مجموع درصد خروج از ۱۰۰٪ بیشتر می‌شود (باقی‌مانده: ${round(100 - currentClosed, 2)}٪)`,
      400,
      "EXCEEDS_POSITION_SIZE"
    );
  }

  const now = nowIso();
  const exitAt = body.exit_at ?? now;
  if (exitAt < String(trade.entry_at)) {
    throw new AppError("زمان خروج نمی‌تواند قبل از زمان ورود باشد", 400, "EXIT_BEFORE_ENTRY");
  }
  const exitLocalDate = toLocalDate(exitAt, tz);

  const calc = computeTradeExit({
    side: trade.side as TradeSide,
    entryPrice: Number(trade.entry_price),
    exitPrice: body.exit_price,
    totalQty: Number(trade.qty),
    totalMarginUsdt: Number(trade.margin_usdt),
    pctOfMarginClosed: pctClosed,
    entryFeeRatePct: Number(trade.entry_fee_rate_pct),
    exitFeeRatePct: body.exit_fee_rate_pct,
    fundingFeeUsdt: body.funding_fee_usdt,
    stopLossPrice: trade.stop_loss_price as number | null,
  });

  // Exit + post-trade check-in (+ mirror) + aggregate update: one batch.
  const existingExits = await env.DB.prepare(
    "SELECT * FROM trade_exits WHERE trade_id = ? ORDER BY exit_at ASC, id ASC"
  )
    .bind(tradeId)
    .all<Record<string, unknown>>();

  const newExitRow: Record<string, unknown> = {
    exit_at: exitAt,
    exit_price: body.exit_price,
    pct_of_margin_closed: pctClosed,
    tracking: body.tracking,
    funding_fee_usdt: body.funding_fee_usdt,
    gross_pnl_usdt: calc.grossPnlUsdt,
    fees_usdt: calc.feesUsdt,
    net_pnl_usdt: calc.netPnlUsdt,
    actual_rr: calc.actualRr,
  };

  // Optimistic lock: the exit insert itself is conditional on closed_pct
  // still equalling the value read above, so a concurrent exit makes this
  // whole batch a no-op (0 changes) instead of over-closing the position.
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO trade_exits (
        trade_id, exit_at, exit_local_date, exit_price, pct_of_margin_closed, exit_type,
        exit_fee_rate_pct, tracking, exit_screenshot_url, gross_pnl_usdt, fees_usdt, funding_fee_usdt, net_pnl_usdt, actual_rr, note, created_at
      ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM trades WHERE id = ? AND closed_pct = ? AND deleted_at IS NULL)`
    ).bind(
      tradeId,
      exitAt,
      exitLocalDate,
      body.exit_price,
      pctClosed,
      body.exit_type,
      body.exit_fee_rate_pct,
      body.tracking,
      body.exit_screenshot_url,
      calc.grossPnlUsdt,
      calc.feesUsdt,
      body.funding_fee_usdt,
      calc.netPnlUsdt,
      calc.actualRr,
      body.note,
      now,
      tradeId,
      currentClosed
    ),
  ];

  if (body.post_checkin) {
    stmts.push(
      ...checkinStatements(
        env,
        "?",
        tradeId,
        { ...body.post_checkin, phase: "post_trade" },
        tz,
        {
          mistake_tags_json: String(trade.mistake_tags_json ?? "[]"),
          lesson: String(trade.lesson ?? ""),
        },
        currentClosed
      )
    );
  }

  stmts.push(
    aggregateUpdateStatement(
      env,
      tradeId,
      computeTradeAggregates(trade, [...existingExits.results, newExitRow]),
      currentClosed
    )
  );

  const results = await env.DB.batch(stmts);
  if (!results[0]!.meta.changes) {
    throw new AppError(
      "پوزیشن هم‌زمان تغییر کرده است؛ صفحه را تازه کن و دوباره تلاش کن",
      409,
      "CONCURRENT_UPDATE"
    );
  }
  return {
    ok: true,
    id: results[0]!.meta.last_row_id,
    calc,
    pct_closed: pctClosed,
    remaining_pct: round(100 - currentClosed - pctClosed, 2),
  };
}

export async function deleteTradeExit(env: Env, exitIdRaw: string | undefined) {
  const exitId = parsePositiveIntId(exitIdRaw);
  const existing = await env.DB.prepare("SELECT trade_id FROM trade_exits WHERE id = ?")
    .bind(exitId)
    .first<{ trade_id: number }>();
  if (!existing) throw new AppError("خروج پیدا نشد", 404, "NOT_FOUND");

  const trade = await env.DB.prepare("SELECT * FROM trades WHERE id = ?")
    .bind(existing.trade_id)
    .first<Record<string, unknown>>();
  const remaining = await env.DB.prepare(
    "SELECT * FROM trade_exits WHERE trade_id = ? AND id != ? ORDER BY exit_at ASC, id ASC"
  )
    .bind(existing.trade_id, exitId)
    .all<Record<string, unknown>>();

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare("DELETE FROM trade_exits WHERE id = ?").bind(exitId),
  ];
  if (trade) {
    stmts.push(
      aggregateUpdateStatement(
        env,
        existing.trade_id,
        computeTradeAggregates(trade, remaining.results)
      )
    );
  }
  await env.DB.batch(stmts);
  return { ok: true, id: exitId };
}

// --- Psychology Check-ins (pre / in / post trade) ---
type CheckinBody = ReturnType<typeof psychologyCheckinSchema.parse>;

/**
 * Statements for a check-in insert (+ post_trade mirror onto the trade row).
 * `tradeIdExpr`/`tradeIdBind` allow referencing a trade inserted earlier in
 * the same DB.batch via its unique trade_number. `mirrorBase` is the trade's
 * current mistake_tags_json/lesson, read by the caller before the batch.
 */
function checkinStatements(
  env: Env,
  tradeIdExpr: string,
  tradeIdBind: unknown,
  body: CheckinBody,
  tz: string,
  mirrorBase?: { mistake_tags_json: string; lesson: string },
  /** Optimistic-lock guard: only insert while trades.closed_pct = this. */
  guardClosedPct?: number
): D1PreparedStatement[] {
  const now = nowIso();
  const ts = body.timestamp ?? now;
  const localDate = toLocalDate(ts, tz);

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO trade_checkins (
        trade_id, phase, timestamp, local_date, primary_emotion, emotion_tags_json,
        energy_level, stress_level, confidence_level, focus_level, fomo_urge, rule_adherence,
        followed_checklist, followed_plan, body_state_note, trigger_note, self_talk,
        mistake_tags_json, lesson_learned, created_at, updated_at
      ) ${guardClosedPct === undefined
        ? `VALUES (${tradeIdExpr}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        : `SELECT ${tradeIdExpr}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM trades WHERE id = ${tradeIdExpr} AND closed_pct = ?)`}`
    ).bind(
      tradeIdBind,
      body.phase,
      ts,
      localDate,
      body.primary_emotion,
      JSON.stringify(body.emotion_tags),
      body.energy_level ?? null,
      body.stress_level ?? null,
      body.confidence_level ?? null,
      body.focus_level ?? null,
      body.fomo_urge ?? null,
      body.rule_adherence ?? null,
      body.followed_checklist === undefined || body.followed_checklist === null
        ? null
        : body.followed_checklist
          ? 1
          : 0,
      body.followed_plan === undefined || body.followed_plan === null
        ? null
        : body.followed_plan
          ? 1
          : 0,
      body.body_state_note,
      body.trigger_note,
      body.self_talk,
      JSON.stringify(body.mistake_tags),
      body.lesson_learned,
      now,
      now,
      ...(guardClosedPct === undefined ? [] : [tradeIdBind, guardClosedPct])
    ),
  ];

  // Mirror mistake tags & lesson onto trade row for fast queries.
  if (
    body.phase === "post_trade" &&
    mirrorBase &&
    (body.mistake_tags.length > 0 || body.lesson_learned)
  ) {
    const mergedMistakes = Array.from(
      new Set([...parseJsonSafe<string[]>(mirrorBase.mistake_tags_json, []), ...body.mistake_tags])
    );
    const nextLesson = body.lesson_learned || mirrorBase.lesson;
    stmts.push(
      env.DB.prepare(
        `UPDATE trades SET mistake_tags_json = ?, lesson = ?, updated_at = ?
         WHERE id = ${tradeIdExpr}${guardClosedPct === undefined ? "" : " AND closed_pct = ?"}`
      ).bind(
        JSON.stringify(mergedMistakes), nextLesson, now, tradeIdBind,
        ...(guardClosedPct === undefined ? [] : [guardClosedPct])
      )
    );
  }

  return stmts;
}

export async function addTradeCheckin(
  request: Request,
  env: Env,
  tradeIdRaw: string | undefined,
  tz: string
) {
  const tradeId = parsePositiveIntId(tradeIdRaw);
  const trade = await env.DB.prepare(
    "SELECT mistake_tags_json, lesson FROM trades WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(tradeId)
    .first<{ mistake_tags_json: string; lesson: string }>();
  if (!trade) throw new AppError("ترید پیدا نشد", 404, "NOT_FOUND");

  const body = await parseBody(request, psychologyCheckinSchema);
  const results = await env.DB.batch(
    checkinStatements(env, "?", tradeId, body, tz, trade)
  );
  return { ok: true, id: results[0]!.meta.last_row_id };
}

// --- Dual-Mode CSV Export (`personal` vs `external`) ---
interface ExportTradeRecord {
  [key: string]: unknown;
  trade_number: number | null;
  tag: string;
  ps_tag: string;
  entry_local_date: string;
  entry_at: string;
  last_exit_at: string | null;
  exchange: string;
  market_type: string;
  symbol: string;
  strategy: string;
  side: string;
  order_type: string;
  timeframe: string;
  entry_price: number;
  margin_usdt: number;
  leverage: number;
  order_value_usdt: number;
  qty: number;
  entry_fee_rate_pct: number;
  stop_loss_price: number | null;
  take_profit_price: number | null;
  position_to_acc_pct: number | null;
  planned_sl_pct: number | null;
  risk_amount_usdt: number | null;
  acc_risked_pct: number | null;
  planned_rr: number | null;
  checklist_score: number;
  checklist_json: string;
  status: string;
  closed_pct: number;
  avg_exit_price: number | null;
  outcome: string;
  total_gross_pnl_usdt: number;
  total_fees_usdt: number;
  total_net_pnl_usdt: number;
  actual_rr: number | null;
  trade_gain_pct: number | null;
  account_change_pct: number | null;
  balance_after_usdt: number | null;
  duration_minutes: number | null;
  primary_tracking: string;
  entry_screenshot_url: string;
  rating: number | null;
  mistake_tags_json: string;
  memo: string;
  lesson: string;
  pre?: Record<string, unknown>;
  in_trade?: Record<string, unknown>;
  post?: Record<string, unknown>;
  exit_screenshots: string;
  exit_types: string;
}

export async function generateTradesCsv(
  env: Env,
  mode: TradeExportMode,
  fromDate?: string | null,
  toDate?: string | null
): Promise<string> {
  const where: string[] = ["deleted_at IS NULL"];
  const binds: unknown[] = [];

  if (fromDate) {
    where.push("entry_local_date >= ?");
    binds.push(fromDate);
  }
  if (toDate) {
    where.push("entry_local_date <= ?");
    binds.push(toDate);
  }

  // One statement per relation (C4 statement budget): no pagination,
  // no IN-chunks. Date filters apply to trades; exits/checkins join the
  // same filtered set.
  const tradesRes = await env.DB.prepare(
    `SELECT * FROM trades WHERE ${where.join(" AND ")} ORDER BY entry_at ASC, id ASC`
  )
    .bind(...binds)
    .all<Record<string, unknown>>();
  const allTrades = tradesRes.results;

  const exitMap = new Map<number, { types: string[]; shots: string[] }>();
  const checkinMap = new Map<number, { pre?: Record<string, unknown>; in_trade?: Record<string, unknown>; post?: Record<string, unknown> }>();

  if (allTrades.length > 0) {
    const tradeWhere = where.map((w) => `t.${w}`).join(" AND ");
    const exRes = await env.DB.prepare(
      `SELECT e.trade_id, e.exit_type, e.exit_screenshot_url
       FROM trade_exits e JOIN trades t ON t.id = e.trade_id
       WHERE ${tradeWhere} ORDER BY e.exit_at ASC, e.id ASC`
    )
      .bind(...binds)
      .all<{ trade_id: number; exit_type: string; exit_screenshot_url: string }>();
    for (const ex of exRes.results) {
      if (!exitMap.has(ex.trade_id)) exitMap.set(ex.trade_id, { types: [], shots: [] });
      const entry = exitMap.get(ex.trade_id)!;
      if (ex.exit_type) entry.types.push(ex.exit_type);
      if (ex.exit_screenshot_url) entry.shots.push(ex.exit_screenshot_url);
    }

    if (mode === "personal") {
      const chRes = await env.DB.prepare(
        `SELECT c.* FROM trade_checkins c JOIN trades t ON t.id = c.trade_id
         WHERE ${tradeWhere} ORDER BY c.timestamp ASC, c.id ASC`
      )
        .bind(...binds)
        .all<Record<string, unknown>>();
      for (const ch of chRes.results) {
        const tid = Number(ch.trade_id);
        if (!checkinMap.has(tid)) checkinMap.set(tid, {});
        const bucket = checkinMap.get(tid)!;
        // Deterministic duplicate handling (rows are timestamp,id ASC):
        // pre_trade keeps the FIRST check-in; in_trade/post_trade keep the
        // LATEST, which reflects the final state of the position.
        if (ch.phase === "pre_trade") bucket.pre ??= ch;
        else if (ch.phase === "in_trade") bucket.in_trade = ch;
        else if (ch.phase === "post_trade") bucket.post = ch;
      }
    }
  }

  const records: ExportTradeRecord[] = allTrades.map((t) => {
    const tid = Number(t.id);
    const ex = exitMap.get(tid);
    const ch = checkinMap.get(tid);
    return {
      ...(t as ExportTradeRecord),
      exit_types: ex ? ex.types.join("|") : "",
      exit_screenshots: ex ? ex.shots.join(" | ") : "",
      pre: ch?.pre,
      in_trade: ch?.in_trade,
      post: ch?.post,
    };
  });

  // External / Employer mode: strictly objective trading execution metrics only
  const baseColumns: CsvColumn<ExportTradeRecord>[] = [
    { header: "trade_no", value: (r) => r.trade_number },
    { header: "tag", value: (r) => r.tag },
    { header: "ps_tag", value: (r) => r.ps_tag },
    { header: "entry_date_tehran", value: (r) => r.entry_local_date },
    { header: "entry_at_utc", value: (r) => r.entry_at },
    { header: "exit_at_utc", value: (r) => r.last_exit_at },
    { header: "exchange", value: (r) => r.exchange },
    { header: "market_type", value: (r) => r.market_type },
    { header: "symbol", value: (r) => r.symbol },
    { header: "strategy", value: (r) => r.strategy },
    { header: "side", value: (r) => r.side },
    { header: "order_type", value: (r) => r.order_type },
    { header: "timeframe", value: (r) => r.timeframe },
    { header: "entry_price", value: (r) => r.entry_price },
    { header: "margin_usdt", value: (r) => r.margin_usdt },
    { header: "leverage", value: (r) => r.leverage },
    { header: "order_value_usdt", value: (r) => r.order_value_usdt },
    { header: "qty", value: (r) => r.qty },
    { header: "entry_fee_rate_pct", value: (r) => r.entry_fee_rate_pct },
    { header: "stop_loss", value: (r) => r.stop_loss_price },
    { header: "take_profit", value: (r) => r.take_profit_price },
    { header: "position_to_acc_pct", value: (r) => r.position_to_acc_pct },
    { header: "planned_sl_pct", value: (r) => r.planned_sl_pct },
    { header: "risk_amount_usdt", value: (r) => r.risk_amount_usdt },
    { header: "acc_risked_pct", value: (r) => r.acc_risked_pct },
    { header: "planned_rr", value: (r) => r.planned_rr },
    { header: "checklist_score_pct", value: (r) => r.checklist_score },
    { header: "status", value: (r) => r.status },
    { header: "pct_closed", value: (r) => r.closed_pct },
    { header: "avg_exit_price", value: (r) => r.avg_exit_price },
    { header: "exit_types", value: (r) => r.exit_types },
    { header: "outcome", value: (r) => r.outcome },
    { header: "gross_pnl_usdt", value: (r) => r.total_gross_pnl_usdt },
    { header: "fees_usdt", value: (r) => r.total_fees_usdt },
    { header: "funding_fee_usdt", value: (r) => (r as Record<string, unknown>).total_funding_fee_usdt ?? 0 },
    { header: "net_pnl_usdt", value: (r) => r.total_net_pnl_usdt },
    { header: "actual_rr", value: (r) => r.actual_rr },
    { header: "trade_gain_pct", value: (r) => r.trade_gain_pct },
    { header: "account_change_pct", value: (r) => r.account_change_pct },
    { header: "balance_after_usdt", value: (r) => r.balance_after_usdt },
    { header: "duration_minutes", value: (r) => r.duration_minutes },
    { header: "tracking", value: (r) => r.primary_tracking },
    { header: "entry_screenshot_url", value: (r) => r.entry_screenshot_url },
    { header: "exit_screenshot_urls", value: (r) => r.exit_screenshots },
  ];

  if (mode === "external") {
    return buildCsv(records, baseColumns, true);
  }

  // Personal mode: append full psychology, emotions, mistakes, memos, lessons
  const personalColumns: CsvColumn<ExportTradeRecord>[] = [
    ...baseColumns,
    { header: "checklist_detail", value: (r) => r.checklist_json },
    { header: "rating_1_5", value: (r) => r.rating },
    { header: "mistakes", value: (r) => parseJsonSafe<string[]>(r.mistake_tags_json, []).join("|") },
    { header: "pre_primary_emotion", value: (r) => r.pre?.primary_emotion ?? "" },
    {
      header: "pre_emotion_tags",
      value: (r) => parseJsonSafe<string[]>(r.pre?.emotion_tags_json as string, []).join("|"),
    },
    { header: "pre_energy", value: (r) => r.pre?.energy_level ?? "" },
    { header: "pre_stress", value: (r) => r.pre?.stress_level ?? "" },
    { header: "pre_confidence", value: (r) => r.pre?.confidence_level ?? "" },
    { header: "pre_focus", value: (r) => r.pre?.focus_level ?? "" },
    { header: "pre_fomo_urge", value: (r) => r.pre?.fomo_urge ?? "" },
    { header: "pre_body_state", value: (r) => r.pre?.body_state_note ?? "" },
    { header: "pre_self_talk", value: (r) => r.pre?.self_talk ?? "" },
    { header: "in_trade_emotion", value: (r) => r.in_trade?.primary_emotion ?? "" },
    { header: "in_trade_stress", value: (r) => r.in_trade?.stress_level ?? "" },
    { header: "in_trade_note", value: (r) => r.in_trade?.self_talk ?? "" },
    { header: "post_primary_emotion", value: (r) => r.post?.primary_emotion ?? "" },
    {
      header: "post_emotion_tags",
      value: (r) => parseJsonSafe<string[]>(r.post?.emotion_tags_json as string, []).join("|"),
    },
    { header: "post_energy", value: (r) => r.post?.energy_level ?? "" },
    { header: "post_stress", value: (r) => r.post?.stress_level ?? "" },
    { header: "post_confidence", value: (r) => r.post?.confidence_level ?? "" },
    { header: "post_rule_adherence", value: (r) => r.post?.rule_adherence ?? "" },
    { header: "post_followed_checklist", value: (r) => r.post?.followed_checklist ?? "" },
    { header: "post_followed_plan", value: (r) => r.post?.followed_plan ?? "" },
    { header: "post_trigger_note", value: (r) => r.post?.trigger_note ?? "" },
    { header: "post_self_talk", value: (r) => r.post?.self_talk ?? "" },
    { header: "memo", value: (r) => r.memo },
    { header: "lesson", value: (r) => r.lesson },
  ];

  return buildCsv(records, personalColumns, true);
}
