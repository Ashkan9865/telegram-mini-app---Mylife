import type { TradeSide } from "../types.ts";

export interface PlannedTradeMetrics {
  orderValueUsdt: number;
  qty: number;
  positionToAccPct: number | null;
  plannedSlPct: number | null;
  riskAmountUsdt: number | null;
  accRiskedPct: number | null;
  plannedRr: number | null;
}

export function round(value: number, decimals = 6): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function computePlannedTradeMetrics(params: {
  side: TradeSide;
  entryPrice: number;
  marginUsdt: number;
  leverage: number;
  stopLossPrice?: number | null;
  takeProfitPrice?: number | null;
  entryFeeRatePct: number;
  accountBalanceUsdt?: number | null;
}): PlannedTradeMetrics {
  const orderValueUsdt = round(params.marginUsdt * params.leverage, 4);
  const qty = round(orderValueUsdt / params.entryPrice, 8);
  const balance = params.accountBalanceUsdt && params.accountBalanceUsdt > 0 ? params.accountBalanceUsdt : null;
  const positionToAccPct = balance ? round((params.marginUsdt / balance) * 100, 4) : null;

  let plannedSlPct: number | null = null;
  let riskAmountUsdt: number | null = null;
  let accRiskedPct: number | null = null;
  let plannedRr: number | null = null;

  const sl = params.stopLossPrice ?? null;
  const tp = params.takeProfitPrice ?? null;

  if (sl && sl > 0) {
    const slDist = Math.abs(params.entryPrice - sl);
    plannedSlPct = round((slDist / params.entryPrice) * 100, 4);
    const estRoundTripFees = orderValueUsdt * (params.entryFeeRatePct / 100) * 2;
    riskAmountUsdt = round(qty * slDist + estRoundTripFees, 4);
    accRiskedPct = balance ? round((riskAmountUsdt / balance) * 100, 4) : null;

    if (tp && tp > 0 && slDist > 0) {
      const tpDist = Math.abs(tp - params.entryPrice);
      plannedRr = round(tpDist / slDist, 4);
    }
  }

  return {
    orderValueUsdt,
    qty,
    positionToAccPct,
    plannedSlPct,
    riskAmountUsdt,
    accRiskedPct,
    plannedRr,
  };
}

export interface ExitCalcResult {
  fundingFeeUsdt: number;
  closedQty: number;
  closedMarginUsdt: number;
  grossPnlUsdt: number;
  feesUsdt: number;
  netPnlUsdt: number;
  actualRr: number | null;
}

export function computeTradeExit(params: {
  side: TradeSide;
  entryPrice: number;
  exitPrice: number;
  totalQty: number;
  totalMarginUsdt: number;
  pctOfMarginClosed: number;
  entryFeeRatePct: number;
  exitFeeRatePct: number;
  /** Funding fee paid for this exit slice (phase 13), subtracted from net. */
  fundingFeeUsdt?: number;
  stopLossPrice?: number | null;
}): ExitCalcResult {
  const fraction = params.pctOfMarginClosed / 100;
  const closedQty = params.totalQty * fraction;
  const closedMarginUsdt = params.totalMarginUsdt * fraction;

  const direction = params.side === "LONG" ? 1 : -1;
  const grossPnlUsdt = (params.exitPrice - params.entryPrice) * closedQty * direction;
  const entryFee = params.entryPrice * closedQty * (params.entryFeeRatePct / 100);
  const exitFee = params.exitPrice * closedQty * (params.exitFeeRatePct / 100);
  const feesUsdt = entryFee + exitFee;
  const fundingFeeUsdt = Math.max(0, params.fundingFeeUsdt ?? 0);
  const netPnlUsdt = grossPnlUsdt - feesUsdt - fundingFeeUsdt;

  let actualRr: number | null = null;
  if (params.stopLossPrice && params.stopLossPrice > 0) {
    const slDist = Math.abs(params.entryPrice - params.stopLossPrice);
    if (slDist > 0) {
      const move = (params.exitPrice - params.entryPrice) * direction;
      actualRr = round(move / slDist, 4);
    }
  }

  return {
    fundingFeeUsdt: round(fundingFeeUsdt, 4),
    closedQty: round(closedQty, 8),
    closedMarginUsdt: round(closedMarginUsdt, 4),
    grossPnlUsdt: round(grossPnlUsdt, 4),
    feesUsdt: round(feesUsdt, 4),
    netPnlUsdt: round(netPnlUsdt, 4),
    actualRr,
  };
}

export function classifyOutcome(closedPct: number, netPnlUsdt: number): "open" | "win" | "loss" | "breakeven" {
  if (closedPct < 99.99) return "open"; // partial exits are not win/loss yet
  if (netPnlUsdt > 0.01) return "win";
  if (netPnlUsdt < -0.01) return "loss";
  return "breakeven";
}
