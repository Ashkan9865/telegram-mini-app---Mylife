import type { Env, TradeExportMode, TradeSide } from "../types";
import { buildCsv, type CsvColumn } from "../lib/csv";
import { AppError, parseJsonSafe } from "../lib/errors";
import { diffMinutes, nowIso, toLocalDate } from "../lib/time";
import { classifyOutcome, computePlannedTradeMetrics, computeTradeExit, round } from "../lib/tradeMath";
import {
  createTradeExitSchema,
  createTradeSchema,
  createTransferSchema,
  createVariableSchema,
  parseBody,
  parsePositiveIntId,
  psychologyCheckinSchema,
  updateTradeSchema,
  updateTradingAccountSchema,
} from "../lib/validation";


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

async function getCurrentAccountBalance(env: Env, accountId = 1): Promise<{
  account: Record<string, unknown>;
  startingBalanceUsdt: number;
  netTransfersUsdt: number;
  realizedPnlUsdt: number;
  totalFeesUsdt: number;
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
       FROM trading_transfers WHERE account_id = ? AND deleted_at IS NULL`
    )
      .bind(accountId)
      .first<{ net_cents: number }>(),
    env.DB.prepare(
      `SELECT COALESCE(SUM(total_net_pnl_usdt), 0) AS net_pnl,
              COALESCE(SUM(total_fees_usdt), 0) AS total_fees
       FROM trades WHERE account_id = ? AND deleted_at IS NULL`
    )
      .bind(accountId)
      .first<{ net_pnl: number; total_fees: number }>(),
  ]);

  const startingBalanceUsdt = round(Number(account.starting_balance_cents ?? 0) / 100, 2);
  const netTransfersUsdt = round(Number(transfersRow?.net_cents ?? 0) / 100, 2);
  const realizedPnlUsdt = round(Number(tradesRow?.net_pnl ?? 0), 4);
  const totalFeesUsdt = round(Number(tradesRow?.total_fees ?? 0), 4);
  const currentBalanceUsdt = round(startingBalanceUsdt + netTransfersUsdt + realizedPnlUsdt, 4);

  return {
    account,
    startingBalanceUsdt,
    netTransfersUsdt,
    realizedPnlUsdt,
    totalFeesUsdt,
    currentBalanceUsdt,
  };
}

function calcChecklistScore(checklist: Record<string, boolean>): number {
  const values = Object.values(checklist);
  if (values.length === 0) return 0;
  const checked = values.filter(Boolean).length;
  return round((checked / values.length) * 100, 1);
}

async function recomputeTradeAggregates(env: Env, tradeId: number) {
  const trade = await env.DB.prepare("SELECT * FROM trades WHERE id = ? AND deleted_at IS NULL")
    .bind(tradeId)
    .first<Record<string, unknown>>();
  if (!trade) return null;

  const exitsRes = await env.DB.prepare(
    "SELECT * FROM trade_exits WHERE trade_id = ? ORDER BY exit_at ASC, id ASC"
  )
    .bind(tradeId)
    .all<Record<string, unknown>>();

  const exits = exitsRes.results;
  const marginUsdt = Number(trade.margin_usdt);
  const entryAt = String(trade.entry_at);
  const balanceBefore = trade.balance_before_usdt !== null ? Number(trade.balance_before_usdt) : null;

  if (exits.length === 0) {
    await env.DB.prepare(
      `UPDATE trades
       SET status = 'open', closed_pct = 0, last_exit_at = NULL, avg_exit_price = NULL,
           total_gross_pnl_usdt = 0, total_fees_usdt = 0, total_net_pnl_usdt = 0,
           actual_rr = NULL, trade_gain_pct = NULL, account_change_pct = NULL,
           balance_after_usdt = ?, duration_minutes = NULL, outcome = 'open', updated_at = ?
       WHERE id = ?`
    )
      .bind(balanceBefore, nowIso(), tradeId)
      .run();
    return;
  }

  let closedPct = 0;
  let weightedPriceSum = 0;
  let grossPnl = 0;
  let fees = 0;
  let netPnl = 0;
  let weightedRrSum = 0;
  let rrWeightSum = 0;
  let lastExitAt = "";
  let primaryTracking = String(trade.primary_tracking ?? "");

  for (const ex of exits) {
    const pct = Number(ex.pct_of_margin_closed);
    closedPct += pct;
    weightedPriceSum += Number(ex.exit_price) * pct;
    grossPnl += Number(ex.gross_pnl_usdt);
    fees += Number(ex.fees_usdt);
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

  await env.DB.prepare(
    `UPDATE trades
     SET status = ?, closed_pct = ?, last_exit_at = ?, avg_exit_price = ?,
         total_gross_pnl_usdt = ?, total_fees_usdt = ?, total_net_pnl_usdt = ?,
         actual_rr = ?, trade_gain_pct = ?, account_change_pct = ?,
         balance_after_usdt = ?, duration_minutes = ?, outcome = ?, primary_tracking = ?,
         updated_at = ?
     WHERE id = ?`
  )
    .bind(
      status,
      closedPct,
      lastExitAt || null,
      avgExitPrice,
      totalGross,
      totalFees,
      totalNet,
      actualRr,
      tradeGainPct,
      accountChangePct,
      balanceAfter,
      durationMinutes,
      outcome,
      primaryTracking,
      nowIso(),
      tradeId
    )
    .run();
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

function mapTradeRow(
  row: Record<string, unknown>,
  exits: Record<string, unknown>[] = [],
  checkins: Record<string, unknown>[] = []
) {
  return {
    ...row,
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
     VALUES (?, ?, ?, ?, ?, 1)
     ON CONFLICT(kind, value) DO UPDATE SET label = excluded.label, meta_json = excluded.meta_json, is_active = 1`
  )
    .bind(body.kind, body.value, body.label || body.value, JSON.stringify(body.meta), body.sort_order)
    .run();
  return { ok: true };
}

// --- Account & Stats ---
export async function getTradingStats(env: Env) {
  const bal = await getCurrentAccountBalance(env, 1);

  const [aggRow, recentEquityRes] = await Promise.all([
    env.DB.prepare(
      `SELECT
         COUNT(*) AS total_trades,
         SUM(CASE WHEN status = 'closed' AND outcome = 'win' THEN 1 ELSE 0 END) AS wins,
         SUM(CASE WHEN status = 'closed' AND outcome = 'loss' THEN 1 ELSE 0 END) AS losses,
         SUM(CASE WHEN status = 'closed' AND outcome = 'breakeven' THEN 1 ELSE 0 END) AS breakevens,
         SUM(CASE WHEN status IN ('open', 'partial') THEN 1 ELSE 0 END) AS open_positions,
         SUM(CASE WHEN status = 'closed' AND total_net_pnl_usdt > 0 THEN total_net_pnl_usdt ELSE 0 END) AS gross_wins,
         SUM(CASE WHEN status = 'closed' AND total_net_pnl_usdt < 0 THEN ABS(total_net_pnl_usdt) ELSE 0 END) AS gross_losses,
         AVG(CASE WHEN status = 'closed' AND actual_rr IS NOT NULL THEN actual_rr END) AS avg_rr,
         AVG(CASE WHEN status = 'closed' AND duration_minutes IS NOT NULL THEN duration_minutes END) AS avg_duration_min
       FROM trades WHERE account_id = 1 AND deleted_at IS NULL`
    ).first<Record<string, number | null>>(),
    env.DB.prepare(
      `SELECT id, entry_local_date, symbol, total_net_pnl_usdt, status
       FROM trades
       WHERE account_id = 1 AND deleted_at IS NULL AND status = 'closed'
       ORDER BY COALESCE(last_exit_at, entry_at) ASC, id ASC`
    ).all<{ id: number; entry_local_date: string; symbol: string; total_net_pnl_usdt: number }>(),
  ]);

  const wins = Number(aggRow?.wins ?? 0);
  const losses = Number(aggRow?.losses ?? 0);
  const decided = wins + losses;
  const winRatePct = decided > 0 ? round((wins / decided) * 100, 1) : 0;
  const grossWins = Number(aggRow?.gross_wins ?? 0);
  const grossLosses = Number(aggRow?.gross_losses ?? 0);
  const profitFactor = grossLosses > 0 ? round(grossWins / grossLosses, 2) : null; // no losses yet: undefined, not 999

  let running = bal.startingBalanceUsdt + bal.netTransfersUsdt;
  let peak = running;
  let maxDrawdownPct = 0;
  const equityCurve = recentEquityRes.results.map((t) => {
    running = round(running + Number(t.total_net_pnl_usdt), 2);
    if (running > peak) peak = running;
    if (peak > 0) {
      const dd = ((peak - running) / peak) * 100;
      if (dd > maxDrawdownPct) maxDrawdownPct = dd;
    }
    return { trade_id: t.id, date: t.entry_local_date, symbol: t.symbol, balance: running };
  });

  return {
    ok: true,
    account: {
      id: bal.account.id,
      name: bal.account.name,
      currency: bal.account.currency,
      starting_balance_usdt: bal.startingBalanceUsdt,
      net_transfers_usdt: bal.netTransfersUsdt,
      realized_pnl_usdt: bal.realizedPnlUsdt,
      total_fees_usdt: bal.totalFeesUsdt,
      current_balance_usdt: bal.currentBalanceUsdt,
      default_risk_pct: bal.account.default_risk_pct,
      default_fee_rate_pct: bal.account.default_fee_rate_pct,
    },
    stats: {
      total_trades: Number(aggRow?.total_trades ?? 0),
      wins,
      losses,
      breakevens: Number(aggRow?.breakevens ?? 0),
      open_positions: Number(aggRow?.open_positions ?? 0),
      win_rate_pct: winRatePct,
      profit_factor: profitFactor,
      avg_rr: aggRow?.avg_rr !== null && aggRow?.avg_rr !== undefined ? round(Number(aggRow.avg_rr), 2) : null,
      avg_duration_min:
        aggRow?.avg_duration_min !== null && aggRow?.avg_duration_min !== undefined
          ? Math.round(Number(aggRow.avg_duration_min))
          : null,
      max_drawdown_pct: round(maxDrawdownPct, 2),
    },
    equity_curve: equityCurve,
  };
}

export async function updateTradingAccount(request: Request, env: Env) {
  const body = await parseBody(request, updateTradingAccountSchema);
  const existing = await env.DB.prepare("SELECT * FROM trading_accounts WHERE id = 1").first<
    Record<string, unknown>
  >();
  if (!existing) throw new AppError("حساب پیدا نشد", 404, "NOT_FOUND");

  const nextStartCents =
    body.starting_balance_usdt !== undefined
      ? Math.round(body.starting_balance_usdt * 100)
      : Number(existing.starting_balance_cents);

  await env.DB.prepare(
    `UPDATE trading_accounts
     SET name = ?, starting_balance_cents = ?, default_risk_pct = ?, default_fee_rate_pct = ?, updated_at = ?
     WHERE id = 1`
  )
    .bind(
      body.name ?? existing.name,
      nextStartCents,
      body.default_risk_pct ?? existing.default_risk_pct,
      body.default_fee_rate_pct ?? existing.default_fee_rate_pct,
      nowIso()
    )
    .run();

  return { ok: true };
}

// --- Transfers ---
export async function listTransfers(env: Env) {
  const res = await env.DB.prepare(
    `SELECT * FROM trading_transfers WHERE account_id = 1 AND deleted_at IS NULL ORDER BY timestamp DESC LIMIT 100`
  ).all<Record<string, unknown>>();
  return {
    ok: true,
    items: res.results.map((r) => ({ ...r, amount_usdt: round(Number(r.amount_cents) / 100, 2) })),
  };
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
     VALUES (1, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(ts, localDate, body.direction, amountCents, body.screenshot_url, body.note, now)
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
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 50, 1), 200);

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

  const tradesRes = await env.DB.prepare(
    `SELECT * FROM trades WHERE ${where.join(" AND ")} ORDER BY entry_at DESC, id DESC LIMIT ?`
  )
    .bind(...binds, limit)
    .all<Record<string, unknown>>();

  const trades = tradesRes.results;
  if (trades.length === 0) return { ok: true, items: [] };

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
  };
}

export async function createTrade(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, createTradeSchema);
  const now = nowIso();
  const entryAt = body.entry_at ?? now;
  const entryLocalDate = toLocalDate(entryAt, tz);

  const [bal, numRow] = await Promise.all([
    getCurrentAccountBalance(env, 1),
    env.DB.prepare("SELECT COALESCE(MAX(trade_number), 0) AS max_num FROM trades").first<{
      max_num: number;
    }>(),
  ]);

  const tradeNumber = Number(numRow?.max_num ?? 0) + 1;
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

  const res = await env.DB.prepare(
    `INSERT INTO trades (
      account_id, trade_number, tag, ps_tag, exchange, market_type, symbol, strategy, side, order_type, timeframe,
      entry_at, entry_local_date, entry_price, margin_usdt, leverage, order_value_usdt, qty, entry_fee_rate_pct,
      stop_loss_price, take_profit_price, entry_screenshot_url, checklist_json, checklist_score,
      position_to_acc_pct, planned_sl_pct, risk_amount_usdt, acc_risked_pct, planned_rr,
      balance_before_usdt, balance_after_usdt, memo, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      1,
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
      body.entry_screenshot_url,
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
    )
    .run();

  const tradeId = Number(res.meta.last_row_id);

  if (body.pre_checkin) {
    await insertPsychologyCheckin(env, tradeId, { ...body.pre_checkin, phase: "pre_trade" }, tz);
  }

  return { ok: true, id: tradeId, trade_number: tradeNumber, metrics };
}

export async function updateTrade(request: Request, env: Env, idRaw: string | undefined) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateTradeSchema);
  const existing = await env.DB.prepare("SELECT * FROM trades WHERE id = ? AND deleted_at IS NULL")
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("ترید پیدا نشد", 404, "NOT_FOUND");

  const nextSide = (body.side ?? existing.side) as TradeSide;
  const nextEntry = body.entry_price ?? Number(existing.entry_price);
  const nextMargin = body.margin_usdt ?? Number(existing.margin_usdt);
  const nextLev = body.leverage ?? Number(existing.leverage);
  const nextFee = body.entry_fee_rate_pct ?? Number(existing.entry_fee_rate_pct);
  const nextSl = body.stop_loss_price !== undefined ? body.stop_loss_price : (existing.stop_loss_price as number | null);
  const nextTp = body.take_profit_price !== undefined ? body.take_profit_price : (existing.take_profit_price as number | null);
  const nextChecklist =
    body.checklist ?? parseJsonSafe<Record<string, boolean>>(existing.checklist_json as string, {});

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

  await env.DB.prepare(
    `UPDATE trades
     SET tag = ?, ps_tag = ?, exchange = ?, market_type = ?, symbol = ?, strategy = ?, side = ?,
         order_type = ?, timeframe = ?, entry_price = ?, margin_usdt = ?, leverage = ?,
         order_value_usdt = ?, qty = ?, entry_fee_rate_pct = ?, stop_loss_price = ?, take_profit_price = ?,
         entry_screenshot_url = ?, checklist_json = ?, checklist_score = ?,
         position_to_acc_pct = ?, planned_sl_pct = ?, risk_amount_usdt = ?, acc_risked_pct = ?, planned_rr = ?,
         primary_tracking = ?, rating = ?, mistake_tags_json = ?, memo = ?, lesson = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(
      body.tag ?? existing.tag,
      body.ps_tag ?? existing.ps_tag,
      body.exchange ?? existing.exchange,
      body.market_type ?? existing.market_type,
      (body.symbol ?? String(existing.symbol)).toUpperCase(),
      body.strategy ?? existing.strategy,
      nextSide,
      body.order_type ?? existing.order_type,
      body.timeframe ?? existing.timeframe,
      nextEntry,
      nextMargin,
      nextLev,
      metrics.orderValueUsdt,
      metrics.qty,
      nextFee,
      nextSl,
      nextTp,
      body.entry_screenshot_url ?? existing.entry_screenshot_url,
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
      nowIso(),
      id
    )
    .run();

  // Entry/margin/leverage/fee edits invalidate stored exit PnL: recompute
  // every exit from its own exit_price/pct/fee-rate against the new entry.
  const exitsRes = await env.DB.prepare("SELECT * FROM trade_exits WHERE trade_id = ?")
    .bind(id)
    .all<Record<string, unknown>>();
  for (const ex of exitsRes.results) {
    const calc = computeTradeExit({
      side: nextSide,
      entryPrice: nextEntry,
      exitPrice: Number(ex.exit_price),
      totalQty: metrics.qty,
      totalMarginUsdt: nextMargin,
      pctOfMarginClosed: Number(ex.pct_of_margin_closed),
      entryFeeRatePct: nextFee,
      exitFeeRatePct: Number(ex.exit_fee_rate_pct),
      stopLossPrice: nextSl,
    });
    await env.DB.prepare(
      "UPDATE trade_exits SET gross_pnl_usdt = ?, fees_usdt = ?, net_pnl_usdt = ?, actual_rr = ? WHERE id = ?"
    )
      .bind(calc.grossPnlUsdt, calc.feesUsdt, calc.netPnlUsdt, calc.actualRr, ex.id)
      .run();
  }

  await recomputeTradeAggregates(env, id);
  return { ok: true, id };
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
  if (currentClosed + body.pct_of_margin_closed > 100.01) {
    throw new AppError(
      `مجموع درصد خروج از ۱۰۰٪ بیشتر می‌شود (باقی‌مانده: ${round(100 - currentClosed, 2)}٪)`,
      400,
      "EXCEEDS_POSITION_SIZE"
    );
  }

  const now = nowIso();
  const exitAt = body.exit_at ?? now;
  const exitLocalDate = toLocalDate(exitAt, tz);

  const calc = computeTradeExit({
    side: trade.side as TradeSide,
    entryPrice: Number(trade.entry_price),
    exitPrice: body.exit_price,
    totalQty: Number(trade.qty),
    totalMarginUsdt: Number(trade.margin_usdt),
    pctOfMarginClosed: body.pct_of_margin_closed,
    entryFeeRatePct: Number(trade.entry_fee_rate_pct),
    exitFeeRatePct: body.exit_fee_rate_pct,
    stopLossPrice: trade.stop_loss_price as number | null,
  });

  const res = await env.DB.prepare(
    `INSERT INTO trade_exits (
      trade_id, exit_at, exit_local_date, exit_price, pct_of_margin_closed, exit_type,
      exit_fee_rate_pct, tracking, exit_screenshot_url, gross_pnl_usdt, fees_usdt, net_pnl_usdt, actual_rr, note, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      tradeId,
      exitAt,
      exitLocalDate,
      body.exit_price,
      body.pct_of_margin_closed,
      body.exit_type,
      body.exit_fee_rate_pct,
      body.tracking,
      body.exit_screenshot_url,
      calc.grossPnlUsdt,
      calc.feesUsdt,
      calc.netPnlUsdt,
      calc.actualRr,
      body.note,
      now
    )
    .run();

  if (body.post_checkin) {
    await insertPsychologyCheckin(env, tradeId, { ...body.post_checkin, phase: "post_trade" }, tz);
  }

  await recomputeTradeAggregates(env, tradeId);

  return { ok: true, id: res.meta.last_row_id, calc };
}

export async function deleteTradeExit(env: Env, exitIdRaw: string | undefined) {
  const exitId = parsePositiveIntId(exitIdRaw);
  const existing = await env.DB.prepare("SELECT trade_id FROM trade_exits WHERE id = ?")
    .bind(exitId)
    .first<{ trade_id: number }>();
  if (!existing) throw new AppError("خروج پیدا نشد", 404, "NOT_FOUND");

  await env.DB.prepare("DELETE FROM trade_exits WHERE id = ?").bind(exitId).run();
  await recomputeTradeAggregates(env, existing.trade_id);
  return { ok: true, id: exitId };
}

// --- Psychology Check-ins (pre / in / post trade) ---
async function insertPsychologyCheckin(
  env: Env,
  tradeId: number,
  body: ReturnType<typeof psychologyCheckinSchema.parse>,
  tz: string
) {
  const now = nowIso();
  const ts = body.timestamp ?? now;
  const localDate = toLocalDate(ts, tz);

  const res = await env.DB.prepare(
    `INSERT INTO trade_checkins (
      trade_id, phase, timestamp, local_date, primary_emotion, emotion_tags_json,
      energy_level, stress_level, confidence_level, focus_level, fomo_urge, rule_adherence,
      followed_checklist, followed_plan, body_state_note, trigger_note, self_talk,
      mistake_tags_json, lesson_learned, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      tradeId,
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
      body.followed_plan === undefined || body.followed_plan === null ? null : body.followed_plan ? 1 : 0,
      body.body_state_note,
      body.trigger_note,
      body.self_talk,
      JSON.stringify(body.mistake_tags),
      body.lesson_learned,
      now,
      now
    )
    .run();

  // Mirror mistake tags & lesson onto trade row for fast queries
  if (body.phase === "post_trade" && (body.mistake_tags.length > 0 || body.lesson_learned)) {
    const trade = await env.DB.prepare("SELECT mistake_tags_json, lesson FROM trades WHERE id = ?")
      .bind(tradeId)
      .first<{ mistake_tags_json: string; lesson: string }>();
    if (trade) {
      const mergedMistakes = Array.from(
        new Set([...parseJsonSafe<string[]>(trade.mistake_tags_json, []), ...body.mistake_tags])
      );
      const nextLesson = body.lesson_learned || trade.lesson;
      await env.DB.prepare("UPDATE trades SET mistake_tags_json = ?, lesson = ?, updated_at = ? WHERE id = ?")
        .bind(JSON.stringify(mergedMistakes), nextLesson, now, tradeId)
        .run();
    }
  }

  return Number(res.meta.last_row_id);
}

export async function addTradeCheckin(
  request: Request,
  env: Env,
  tradeIdRaw: string | undefined,
  tz: string
) {
  const tradeId = parsePositiveIntId(tradeIdRaw);
  const trade = await env.DB.prepare("SELECT id FROM trades WHERE id = ? AND deleted_at IS NULL")
    .bind(tradeId)
    .first();
  if (!trade) throw new AppError("ترید پیدا نشد", 404, "NOT_FOUND");

  const body = await parseBody(request, psychologyCheckinSchema);
  const id = await insertPsychologyCheckin(env, tradeId, body, tz);
  return { ok: true, id };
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

  // Paginated fetch — zero silent row truncation
  const allTrades: Record<string, unknown>[] = [];
  let offset = 0;
  const pageSize = 500;
  while (true) {
    const page = await env.DB.prepare(
      `SELECT * FROM trades WHERE ${where.join(" AND ")} ORDER BY entry_at ASC, id ASC LIMIT ? OFFSET ?`
    )
      .bind(...binds, pageSize, offset)
      .all<Record<string, unknown>>();
    allTrades.push(...page.results);
    if (page.results.length < pageSize) break;
    offset += pageSize;
  }

  const exitMap = new Map<number, { types: string[]; shots: string[] }>();
  const checkinMap = new Map<number, { pre?: Record<string, unknown>; in_trade?: Record<string, unknown>; post?: Record<string, unknown> }>();

  if (allTrades.length > 0) {
    // Query exits & checkins in chunks to respect D1 parameter limits
    const chunkSize = 50;
    for (let i = 0; i < allTrades.length; i += chunkSize) {
      const ids = allTrades.slice(i, i + chunkSize).map((t) => Number(t.id));
      const ph = ids.map(() => "?").join(",");

      const exRes = await env.DB.prepare(
        `SELECT trade_id, exit_type, exit_screenshot_url FROM trade_exits WHERE trade_id IN (${ph}) ORDER BY exit_at ASC`
      )
        .bind(...ids)
        .all<{ trade_id: number; exit_type: string; exit_screenshot_url: string }>();

      for (const ex of exRes.results) {
        if (!exitMap.has(ex.trade_id)) exitMap.set(ex.trade_id, { types: [], shots: [] });
        const entry = exitMap.get(ex.trade_id)!;
        if (ex.exit_type) entry.types.push(ex.exit_type);
        if (ex.exit_screenshot_url) entry.shots.push(ex.exit_screenshot_url);
      }

      if (mode === "personal") {
        const chRes = await env.DB.prepare(
          `SELECT * FROM trade_checkins WHERE trade_id IN (${ph}) ORDER BY timestamp ASC`
        )
          .bind(...ids)
          .all<Record<string, unknown>>();

        for (const ch of chRes.results) {
          const tid = Number(ch.trade_id);
          if (!checkinMap.has(tid)) checkinMap.set(tid, {});
          const bucket = checkinMap.get(tid)!;
          if (ch.phase === "pre_trade") bucket.pre = ch;
          else if (ch.phase === "in_trade") bucket.in_trade = ch;
          else if (ch.phase === "post_trade") bucket.post = ch;
        }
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
