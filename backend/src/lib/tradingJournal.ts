/**
 * Trading journal V1.2.0 — pure calculations (no DB, no I/O).
 *
 * Ground rules, enforced here so every surface agrees:
 * - Only CLOSED trades feed performance metrics. Open/partial trades are
 *   counted separately and never averaged in as if they were results.
 * - R multiple = net PnL / planned risk amount. When planned risk was not
 *   recorded we fall back to the stored actual_rr; when neither exists R is
 *   null (not recorded), never zero, and R averages skip it.
 * - Profit factor is null when there are no losing trades (division by
 *   zero is not "infinity" performance), win rate excludes breakevens from
 *   the denominator, and expectancy is the plain mean per closed trade.
 * - Discipline is scored from execution criteria only. PnL is not an input,
 *   so a lucky bad trade cannot score well and a disciplined loss is not
 *   punished. Unrecorded criteria are excluded, not scored zero.
 * - Pattern buckets with n < 5 are flagged insufficient_data; buckets are
 *   descriptive only and carry no causal claim.
 * - All dates are Gregorian YYYY-MM-DD (trading dates stay Gregorian).
 */

export const round = (v: number, d = 4): number =>
  Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : 0;

const mean = (xs: number[]): number | null =>
  xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;

// ---------------------------------------------------------------- discipline

export const DISCIPLINE_CRITERIA = [
  "setup_validity",
  "risk_management",
  "entry_execution",
  "exit_execution",
  "emotional_control",
] as const;
export type DisciplineCriterion = (typeof DISCIPLINE_CRITERIA)[number];

/** Each criterion 0 (violated), 1 (partial), 2 (as planned), null = not rated. */
export type DisciplineScores = Partial<Record<DisciplineCriterion, number | null>>;
export type DisciplineWeights = Partial<Record<DisciplineCriterion, number>>;

export interface ExecutionEvaluation {
  scores: DisciplineScores;
  weights: DisciplineWeights;
  note: string;
  /** What went well / what to fix, free text, independent of outcome. */
  strengths: string;
  improvements: string;
}

export const emptyExecution = (): ExecutionEvaluation => ({
  scores: {},
  weights: {},
  note: "",
  strengths: "",
  improvements: "",
});

export function sanitizeExecution(raw: unknown): ExecutionEvaluation {
  const out = emptyExecution();
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  const scores = (r.scores ?? {}) as Record<string, unknown>;
  const weights = (r.weights ?? {}) as Record<string, unknown>;
  for (const c of DISCIPLINE_CRITERIA) {
    const s = scores[c];
    if (typeof s === "number" && Number.isInteger(s) && s >= 0 && s <= 2) out.scores[c] = s;
    else if (s === null) out.scores[c] = null;
    const w = weights[c];
    if (typeof w === "number" && Number.isFinite(w) && w > 0 && w <= 100) out.weights[c] = w;
  }
  for (const k of ["note", "strengths", "improvements"] as const) {
    if (typeof r[k] === "string") out[k] = (r[k] as string).slice(0, 2000);
  }
  return out;
}

/**
 * Weighted discipline score 0-100 over the criteria that were rated.
 * `weights` (per-trade override) wins over `defaultWeights`; equal weights
 * otherwise. Returns null when nothing was rated — unrated is not zero.
 */
export function disciplineScore(
  scores: DisciplineScores,
  weights: DisciplineWeights = {},
  defaultWeights: DisciplineWeights = {}
): { score: number | null; rated: number; quality: "good" | "poor" | "neutral" | null } {
  let num = 0;
  let den = 0;
  let rated = 0;
  for (const c of DISCIPLINE_CRITERIA) {
    const s = scores[c];
    if (s === null || s === undefined) continue;
    const w = weights[c] ?? defaultWeights[c] ?? 1;
    if (!(w > 0)) continue;
    num += (s / 2) * w;
    den += w;
    rated++;
  }
  if (!rated || den === 0) return { score: null, rated: 0, quality: null };
  const score = round((num / den) * 100, 1);
  return { score, rated, quality: score >= 70 ? "good" : score < 50 ? "poor" : "neutral" };
}

// ------------------------------------------------------------------- trades

export interface JournalTrade {
  id: number;
  /** Gregorian entry date YYYY-MM-DD. */
  date: string;
  closeDate: string | null;
  symbol: string;
  strategy: string;
  setup: string;
  session: string;
  timeframe: string;
  side: string;
  status: string; // open | partial | closed
  outcome: string; // open | win | loss | breakeven
  grossPnl: number;
  fees: number;
  funding: number;
  netPnl: number;
  riskAmount: number | null;
  riskPct: number | null;
  actualRr: number | null;
  margin: number;
  isBacktest: boolean;
  discipline: number | null;
  quality: "good" | "poor" | "neutral" | null;
  /** Pre-trade psychology (1-5), null = not recorded. */
  stress: number | null;
  confidence: number | null;
  mood: string;
  /** Previous night's sleep hours / morning mood 1-10, null = unknown. */
  sleepHours: number | null;
  sleepMood: number | null;
}

export const rMultiple = (t: JournalTrade): number | null =>
  t.riskAmount !== null && t.riskAmount > 0
    ? round(t.netPnl / t.riskAmount, 4)
    : t.actualRr;

export const isClosed = (t: JournalTrade): boolean => t.status === "closed";
const byClose = (a: JournalTrade, b: JournalTrade) =>
  (a.closeDate ?? a.date).localeCompare(b.closeDate ?? b.date) || a.id - b.id;

export interface PerformanceMetrics {
  closed: number;
  open: number;
  wins: number;
  losses: number;
  breakevens: number;
  /** wins / (wins+losses) * 100; breakevens excluded. null if undecided. */
  winRatePct: number | null;
  grossPnl: number;
  fees: number;
  funding: number;
  netPnl: number;
  avgWin: number | null;
  /** Mean losing trade, negative. */
  avgLoss: number | null;
  payoffRatio: number | null;
  /** Gross wins / |gross losses|; null with no losses. */
  profitFactor: number | null;
  expectancyUsdt: number | null;
  expectancyR: number | null;
  avgR: number | null;
  totalR: number;
  rSample: number;
  bestUsdt: number | null;
  worstUsdt: number | null;
  maxDrawdownUsdt: number;
  /** Drawdown % of peak equity; needs a starting balance, else null. */
  maxDrawdownPct: number | null;
  currentWinStreak: number;
  currentLossStreak: number;
  maxWinStreak: number;
  maxLossStreak: number;
  avgDiscipline: number | null;
  disciplineSample: number;
}

export function performanceMetrics(
  trades: JournalTrade[],
  startingBalance: number | null = null
): PerformanceMetrics {
  const closed = trades.filter(isClosed).sort(byClose);
  const wins = closed.filter((t) => t.netPnl > 0.01);
  const losses = closed.filter((t) => t.netPnl < -0.01);
  const bes = closed.length - wins.length - losses.length;
  const grossWins = wins.reduce((a, t) => a + t.netPnl, 0);
  const grossLosses = Math.abs(losses.reduce((a, t) => a + t.netPnl, 0));
  const rs = closed.map(rMultiple).filter((r): r is number => r !== null);
  const discs = closed.map((t) => t.discipline).filter((d): d is number => d !== null);

  // Drawdown on the cumulative net-PnL curve in close order.
  let cum = 0;
  let peak = 0;
  let maxDd = 0;
  let maxDdPct: number | null = startingBalance !== null && startingBalance > 0 ? 0 : null;
  for (const t of closed) {
    cum += t.netPnl;
    if (cum > peak) peak = cum;
    const dd = peak - cum;
    if (dd > maxDd) maxDd = dd;
    if (maxDdPct !== null && startingBalance !== null) {
      const peakEquity = startingBalance + peak;
      if (peakEquity > 0) maxDdPct = Math.max(maxDdPct, (dd / peakEquity) * 100);
    }
  }

  let curW = 0, curL = 0, maxW = 0, maxL = 0;
  for (const t of closed) {
    if (t.netPnl > 0.01) { curW++; curL = 0; }
    else if (t.netPnl < -0.01) { curL++; curW = 0; }
    else { curW = 0; curL = 0; }
    maxW = Math.max(maxW, curW);
    maxL = Math.max(maxL, curL);
  }

  const avgWin = mean(wins.map((t) => t.netPnl));
  const avgLoss = mean(losses.map((t) => t.netPnl));
  return {
    closed: closed.length,
    open: trades.length - closed.length,
    wins: wins.length,
    losses: losses.length,
    breakevens: bes,
    winRatePct: wins.length + losses.length
      ? round((wins.length / (wins.length + losses.length)) * 100, 1)
      : null,
    grossPnl: round(closed.reduce((a, t) => a + t.grossPnl, 0)),
    fees: round(closed.reduce((a, t) => a + t.fees, 0)),
    funding: round(closed.reduce((a, t) => a + t.funding, 0)),
    netPnl: round(closed.reduce((a, t) => a + t.netPnl, 0)),
    avgWin: avgWin === null ? null : round(avgWin),
    avgLoss: avgLoss === null ? null : round(avgLoss),
    payoffRatio:
      avgWin !== null && avgLoss !== null && avgLoss < 0
        ? round(avgWin / Math.abs(avgLoss), 2)
        : null,
    profitFactor: grossLosses > 0 ? round(grossWins / grossLosses, 3) : null,
    expectancyUsdt: closed.length
      ? round(closed.reduce((a, t) => a + t.netPnl, 0) / closed.length)
      : null,
    expectancyR: rs.length ? round(rs.reduce((a, b) => a + b, 0) / rs.length, 4) : null,
    avgR: rs.length ? round(rs.reduce((a, b) => a + b, 0) / rs.length, 4) : null,
    totalR: round(rs.reduce((a, b) => a + b, 0), 3),
    rSample: rs.length,
    bestUsdt: closed.length ? round(Math.max(...closed.map((t) => t.netPnl))) : null,
    worstUsdt: closed.length ? round(Math.min(...closed.map((t) => t.netPnl))) : null,
    maxDrawdownUsdt: round(maxDd),
    maxDrawdownPct: maxDdPct === null ? null : round(maxDdPct, 2),
    currentWinStreak: curW,
    currentLossStreak: curL,
    maxWinStreak: maxW,
    maxLossStreak: maxL,
    avgDiscipline: discs.length ? round(discs.reduce((a, b) => a + b, 0) / discs.length, 1) : null,
    disciplineSample: discs.length,
  };
}

// ------------------------------------------------------------------- series

export interface SeriesPoint {
  date: string;
  equity: number; // cumulative net PnL (+ starting balance when given)
  cumNet: number;
  cumR: number;
  drawdownUsdt: number;
  drawdownPct: number | null;
}

export function equitySeries(
  trades: JournalTrade[],
  startingBalance: number | null = null
): SeriesPoint[] {
  const closed = trades.filter(isClosed).sort(byClose);
  let cum = 0;
  let cumR = 0;
  let peak = 0;
  return closed.map((t) => {
    cum += t.netPnl;
    const r = rMultiple(t);
    if (r !== null) cumR += r;
    if (cum > peak) peak = cum;
    const dd = peak - cum;
    const peakEquity = (startingBalance ?? 0) + peak;
    return {
      date: t.closeDate ?? t.date,
      equity: round((startingBalance ?? 0) + cum, 2),
      cumNet: round(cum, 2),
      cumR: round(cumR, 3),
      drawdownUsdt: round(dd, 2),
      drawdownPct:
        startingBalance !== null && peakEquity > 0 ? round((dd / peakEquity) * 100, 2) : null,
    };
  });
}

/** ISO week key (Monday-start) for a Gregorian YYYY-MM-DD date. */
export function weekKey(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // Mon=0
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

export interface PeriodPnl {
  period: string;
  trades: number;
  netPnl: number;
  totalR: number;
  wins: number;
  losses: number;
}

export function periodPnl(
  trades: JournalTrade[],
  granularity: "daily" | "weekly" | "monthly"
): PeriodPnl[] {
  const map = new Map<string, PeriodPnl>();
  for (const t of trades.filter(isClosed)) {
    const d = t.closeDate ?? t.date;
    const key = granularity === "daily" ? d : granularity === "monthly" ? d.slice(0, 7) : weekKey(d);
    const e = map.get(key) ?? { period: key, trades: 0, netPnl: 0, totalR: 0, wins: 0, losses: 0 };
    e.trades++;
    e.netPnl = round(e.netPnl + t.netPnl, 2);
    const r = rMultiple(t);
    if (r !== null) e.totalR = round(e.totalR + r, 3);
    if (t.netPnl > 0.01) e.wins++;
    else if (t.netPnl < -0.01) e.losses++;
    map.set(key, e);
  }
  return [...map.values()].sort((a, b) => a.period.localeCompare(b.period));
}

/** Rolling win-rate / expectancy over the last `window` closed trades. */
export function rollingTrend(trades: JournalTrade[], window = 10) {
  const closed = trades.filter(isClosed).sort(byClose);
  return closed.map((t, i) => {
    const slice = closed.slice(Math.max(0, i - window + 1), i + 1);
    const m = performanceMetrics(slice);
    return {
      date: t.closeDate ?? t.date,
      n: slice.length,
      winRatePct: m.winRatePct,
      expectancyUsdt: m.expectancyUsdt,
      expectancyR: m.expectancyR,
    };
  });
}

// ------------------------------------------------------------- group analytics

export interface GroupStat {
  value: string;
  n: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  netPnl: number;
  expectancyUsdt: number | null;
  expectancyR: number | null;
  profitFactor: number | null;
  avgDiscipline: number | null;
  /** n < 5: too small to read anything into; n < 20: still noisy. */
  sampleWarning: "insufficient" | "small" | null;
}

export function groupAnalytics(
  trades: JournalTrade[],
  key: (t: JournalTrade) => string
): GroupStat[] {
  const groups = new Map<string, JournalTrade[]>();
  for (const t of trades.filter(isClosed)) {
    const k = key(t).trim() || "—";
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(t);
  }
  return [...groups.entries()]
    .map(([value, rows]) => {
      const m = performanceMetrics(rows);
      return {
        value,
        n: rows.length,
        wins: m.wins,
        losses: m.losses,
        winRatePct: m.winRatePct,
        netPnl: m.netPnl,
        expectancyUsdt: m.expectancyUsdt,
        expectancyR: m.expectancyR,
        profitFactor: m.profitFactor,
        avgDiscipline: m.avgDiscipline,
        sampleWarning: rows.length < 5 ? ("insufficient" as const) : rows.length < 20 ? ("small" as const) : null,
      };
    })
    // Never rank by win rate alone: sample size first, then R expectancy.
    .sort((a, b) => b.n - a.n || (b.expectancyR ?? -Infinity) - (a.expectancyR ?? -Infinity));
}

// ---------------------------------------------------------------- risk alerts

export interface RiskLimits {
  maxRiskPerTradePct: number | null;
  maxDailyLossUsdt: number | null;
  maxWeeklyLossUsdt: number | null;
  maxOpenPositions: number | null;
  maxTradesPerDay: number | null;
  maxConsecutiveLosses: number | null;
  disciplineWeights: DisciplineWeights;
}

export const emptyRiskLimits = (): RiskLimits => ({
  maxRiskPerTradePct: null,
  maxDailyLossUsdt: null,
  maxWeeklyLossUsdt: null,
  maxOpenPositions: null,
  maxTradesPerDay: null,
  maxConsecutiveLosses: null,
  disciplineWeights: {},
});

export interface RiskAlert {
  code: string;
  level: "warn" | "breach";
  message: string;
  value: number;
  limit: number;
}

export function riskAnalytics(
  trades: JournalTrade[],
  limits: RiskLimits,
  today: string
): {
  avgRiskPct: number | null;
  maxRiskPct: number | null;
  riskSample: number;
  openPositions: number;
  openMargin: number;
  tradesToday: number;
  pnlToday: number;
  pnlThisWeek: number;
  currentLossStreak: number;
  alerts: RiskAlert[];
} {
  const closed = trades.filter(isClosed).sort(byClose);
  const open = trades.filter((t) => !isClosed(t));
  const riskPcts = trades.map((t) => t.riskPct).filter((v): v is number => v !== null);
  const tradesToday = trades.filter((t) => t.date === today).length;
  const pnlToday = round(
    closed.filter((t) => (t.closeDate ?? t.date) === today).reduce((a, t) => a + t.netPnl, 0), 2
  );
  const wk = weekKey(today);
  const pnlThisWeek = round(
    closed.filter((t) => weekKey(t.closeDate ?? t.date) === wk).reduce((a, t) => a + t.netPnl, 0), 2
  );
  const m = performanceMetrics(trades);
  const alerts: RiskAlert[] = [];
  const maxRisk = riskPcts.length ? Math.max(...riskPcts) : null;
  if (limits.maxRiskPerTradePct !== null && maxRisk !== null && maxRisk > limits.maxRiskPerTradePct)
    alerts.push({ code: "RISK_PER_TRADE", level: "breach", message: "ریسک یک معامله از سقف هر معامله بیشتر بوده است", value: round(maxRisk, 2), limit: limits.maxRiskPerTradePct });
  if (limits.maxDailyLossUsdt !== null && pnlToday <= -limits.maxDailyLossUsdt)
    alerts.push({ code: "DAILY_LOSS", level: "breach", message: "سقف ضرر روزانه رسیده است؛ امروز معامله جدید نزن", value: pnlToday, limit: -limits.maxDailyLossUsdt });
  else if (limits.maxDailyLossUsdt !== null && pnlToday <= -0.8 * limits.maxDailyLossUsdt)
    alerts.push({ code: "DAILY_LOSS_NEAR", level: "warn", message: "به سقف ضرر روزانه نزدیک شده‌ای", value: pnlToday, limit: -limits.maxDailyLossUsdt });
  if (limits.maxWeeklyLossUsdt !== null && pnlThisWeek <= -limits.maxWeeklyLossUsdt)
    alerts.push({ code: "WEEKLY_LOSS", level: "breach", message: "سقف ضرر هفتگی رسیده است", value: pnlThisWeek, limit: -limits.maxWeeklyLossUsdt });
  if (limits.maxOpenPositions !== null && open.length > limits.maxOpenPositions)
    alerts.push({ code: "OPEN_POSITIONS", level: "breach", message: "تعداد پوزیشن‌های باز از سقف بیشتر است", value: open.length, limit: limits.maxOpenPositions });
  if (limits.maxTradesPerDay !== null && tradesToday > limits.maxTradesPerDay)
    alerts.push({ code: "TRADES_PER_DAY", level: "warn", message: "تعداد معاملات امروز از سقف روزانه بیشتر شده است", value: tradesToday, limit: limits.maxTradesPerDay });
  if (limits.maxConsecutiveLosses !== null && m.currentLossStreak >= limits.maxConsecutiveLosses)
    alerts.push({ code: "LOSS_STREAK", level: "breach", message: "رشته ضرر به سقف رسیده است؛ استراحت کن", value: m.currentLossStreak, limit: limits.maxConsecutiveLosses });
  return {
    avgRiskPct: riskPcts.length ? round(riskPcts.reduce((a, b) => a + b, 0) / riskPcts.length, 3) : null,
    maxRiskPct: maxRisk === null ? null : round(maxRisk, 3),
    riskSample: riskPcts.length,
    openPositions: open.length,
    openMargin: round(open.reduce((a, t) => a + t.margin, 0), 2),
    tradesToday,
    pnlToday,
    pnlThisWeek,
    currentLossStreak: m.currentLossStreak,
    alerts,
  };
}

// ------------------------------------------------------- execution x outcome

export function executionMatrix(trades: JournalTrade[]) {
  const cell = () => ({ n: 0, netPnl: 0, avgR: null as number | null, _rs: [] as number[] });
  const matrix = {
    good: { win: cell(), loss: cell(), breakeven: cell() },
    poor: { win: cell(), loss: cell(), breakeven: cell() },
    neutral: 0,
    unrated: 0,
  };
  for (const t of trades.filter(isClosed)) {
    if (t.quality === null) { matrix.unrated++; continue; }
    if (t.quality === "neutral") { matrix.neutral++; continue; }
    const outcome = t.netPnl > 0.01 ? "win" : t.netPnl < -0.01 ? "loss" : "breakeven";
    const c = matrix[t.quality][outcome];
    c.n++;
    c.netPnl = round(c.netPnl + t.netPnl, 2);
    const r = rMultiple(t);
    if (r !== null) c._rs.push(r);
  }
  for (const q of ["good", "poor"] as const)
    for (const o of ["win", "loss", "breakeven"] as const) {
      const c = matrix[q][o];
      c.avgR = c._rs.length ? round(c._rs.reduce((a, b) => a + b, 0) / c._rs.length, 3) : null;
      delete (c as { _rs?: number[] })._rs;
    }
  return matrix;
}

// ------------------------------------------------------------------ patterns

export interface PatternBucket {
  bucket: string;
  n: number;
  winRatePct: number | null;
  avgNetPnl: number | null;
  avgR: number | null;
  minNetPnl: number | null;
  maxNetPnl: number | null;
  insufficientData: boolean;
}

export const MIN_PATTERN_N = 5;

function buckets(
  trades: JournalTrade[],
  bucketOf: (t: JournalTrade, ctx: { streakBefore: number; tradesThatDay: number }) => string | null
): PatternBucket[] {
  const closed = trades.filter(isClosed).sort(byClose);
  const perDay = new Map<string, number>();
  for (const t of trades) perDay.set(t.date, (perDay.get(t.date) ?? 0) + 1);
  const groups = new Map<string, JournalTrade[]>();
  let streak = 0; // signed: +wins / -losses immediately before this trade
  for (const t of closed) {
    const b = bucketOf(t, { streakBefore: streak, tradesThatDay: perDay.get(t.date) ?? 1 });
    if (b !== null) {
      if (!groups.has(b)) groups.set(b, []);
      groups.get(b)!.push(t);
    }
    if (t.netPnl > 0.01) streak = streak > 0 ? streak + 1 : 1;
    else if (t.netPnl < -0.01) streak = streak < 0 ? streak - 1 : -1;
    else streak = 0;
  }
  return [...groups.entries()].map(([bucket, rows]) => {
    const m = performanceMetrics(rows);
    const rs = rows.map(rMultiple).filter((r): r is number => r !== null);
    return {
      bucket,
      n: rows.length,
      winRatePct: m.winRatePct,
      avgNetPnl: m.expectancyUsdt,
      avgR: rs.length ? round(rs.reduce((a, b) => a + b, 0) / rs.length, 3) : null,
      minNetPnl: rows.length ? round(Math.min(...rows.map((t) => t.netPnl)), 2) : null,
      maxNetPnl: rows.length ? round(Math.max(...rows.map((t) => t.netPnl)), 2) : null,
      insufficientData: rows.length < MIN_PATTERN_N,
    };
  });
}

/**
 * Descriptive pattern buckets. Every bucket reports n and the observed
 * range; n < 5 is flagged insufficient. Association is not causation —
 * the UI must say so wherever these are shown.
 */
export function patternAnalysis(trades: JournalTrade[]) {
  const range5 = (v: number | null, lo: string, mid: string, hi: string) =>
    v === null ? null : v <= 2 ? lo : v === 3 ? mid : hi;
  return {
    minSample: MIN_PATTERN_N,
    note: "این‌ها فقط همراهی آماری‌اند، نه علت و معلول؛ با نمونه کم (کمتر از ۵) نتیجه‌گیری نکن.",
    sleep: buckets(trades, (t) =>
      t.sleepHours === null ? null
        : t.sleepHours < 6 ? "خواب <۶ ساعت"
        : t.sleepHours < 7 ? "خواب ۶–۷ ساعت"
        : t.sleepHours < 8 ? "خواب ۷–۸ ساعت" : "خواب ≥۸ ساعت"),
    stress: buckets(trades, (t) => range5(t.stress, "استرس کم (۱–۲)", "استرس متوسط (۳)", "استرس زیاد (۴–۵)")),
    mood: buckets(trades, (t) =>
      t.sleepMood !== null
        ? t.sleepMood <= 4 ? "حال صبحگاهی پایین (۱–۴)" : t.sleepMood <= 7 ? "حال صبحگاهی متوسط (۵–۷)" : "حال صبحگاهی خوب (۸–۱۰)"
        : t.mood.trim() ? t.mood.trim() : null),
    confidence: buckets(trades, (t) => range5(t.confidence, "اعتماد کم (۱–۲)", "اعتماد متوسط (۳)", "اعتماد زیاد (۴–۵)")),
    session: buckets(trades, (t) => (t.session.trim() ? t.session.trim() : null)),
    streakBefore: buckets(trades, (_t, c) =>
      c.streakBefore <= -2 ? "بعد از ۲+ ضرر پیاپی"
        : c.streakBefore === -1 ? "بعد از ۱ ضرر"
        : c.streakBefore === 0 ? "بدون رشته قبلی"
        : c.streakBefore === 1 ? "بعد از ۱ برد" : "بعد از ۲+ برد پیاپی"),
    tradesPerDay: buckets(trades, (_t, c) =>
      c.tradesThatDay <= 1 ? "۱ معامله در روز" : c.tradesThatDay === 2 ? "۲ معامله در روز" : "۳+ معامله در روز"),
  };
}

// ------------------------------------------------------------------ CSV import

/** Parse CSV or TSV (delimiter sniffed from the header line), RFC4180 quotes. */
export function parseDelimited(text: string): { headers: string[]; rows: string[][]; delimiter: string } {
  const clean = text.replace(/^\uFEFF/, "");
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = firstLine.includes("\t") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (quoted) {
      if (ch === '"') {
        if (clean[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  const headers = (rows.shift() ?? []).map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
  return { headers, rows, delimiter };
}

const ALIASES: Record<string, string[]> = {
  symbol: ["symbol", "pair", "instrument", "نماد"],
  side: ["side", "direction", "position_side", "جهت"],
  entry_at: ["entry_at", "entry_at_utc", "entry_time", "open_time", "date", "entry_date", "entry_date_tehran", "تاریخ_ورود"],
  entry_price: ["entry_price", "open_price", "price", "قیمت_ورود"],
  exit_at: ["exit_at", "exit_at_utc", "exit_time", "close_time", "تاریخ_خروج"],
  exit_price: ["exit_price", "close_price", "avg_exit_price", "قیمت_خروج"],
  margin_usdt: ["margin_usdt", "margin", "مارجین"],
  qty: ["qty", "quantity", "size", "amount", "حجم"],
  leverage: ["leverage", "اهرم"],
  stop_loss_price: ["stop_loss_price", "stop_loss", "sl"],
  take_profit_price: ["take_profit_price", "take_profit", "tp"],
  strategy: ["strategy", "استراتژی"],
  setup: ["setup", "ستاپ"],
  session: ["session", "سشن"],
  timeframe: ["timeframe", "tf", "تایم‌فریم"],
  exchange: ["exchange", "صرافی"],
  fees_usdt: ["fees_usdt", "fees", "fee", "کارمزد"],
  net_pnl_usdt: ["net_pnl_usdt", "net_pnl", "pnl", "realized_pnl", "سود_خالص"],
  is_backtest: ["is_backtest", "backtest", "بک‌تست"],
  note: ["note", "memo", "یادداشت"],
};

export interface ImportRow {
  line: number;
  symbol: string;
  side: "LONG" | "SHORT";
  entryAt: string;
  entryPrice: number;
  exitAt: string | null;
  exitPrice: number | null;
  marginUsdt: number;
  leverage: number;
  stopLossPrice: number | null;
  takeProfitPrice: number | null;
  strategy: string;
  setup: string;
  session: string;
  timeframe: string;
  exchange: string;
  feesUsdt: number | null;
  netPnlUsdt: number | null;
  isBacktest: boolean;
  note: string;
  importKey: string;
}

export interface ImportPreview {
  delimiter: string;
  totalRows: number;
  valid: ImportRow[];
  errors: { line: number; message: string }[];
  duplicateLines: number[];
}

const num = (v: string | undefined): number | null => {
  if (v === undefined) return null;
  const s = v.trim().replace(/,/g, "").replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)));
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

function parseImportDate(v: string): string | null {
  const s = v.trim();
  if (!s) return null;
  // Bare Gregorian date -> midday UTC so the local date never shifts a day.
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s}T12:00:00.000Z`;
  const normalized = s.replace(" ", "T");
  const withTz = /(Z|[+-]\d{2}:?\d{2})$/.test(normalized) ? normalized : `${normalized}Z`;
  const ms = Date.parse(withTz);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

export function previewImport(text: string, existingKeys: Set<string> = new Set()): ImportPreview {
  const { headers, rows, delimiter } = parseDelimited(text);
  const col = (field: string) => {
    for (const a of ALIASES[field] ?? [field]) {
      const i = headers.indexOf(a);
      if (i >= 0) return i;
    }
    return -1;
  };
  const idx = Object.fromEntries(Object.keys(ALIASES).map((f) => [f, col(f)]));
  const get = (row: string[], field: string) => {
    const i = idx[field]!;
    return i >= 0 ? (row[i] ?? "").trim() : "";
  };

  const valid: ImportRow[] = [];
  const errors: { line: number; message: string }[] = [];
  const duplicateLines: number[] = [];
  const seen = new Set<string>();

  rows.forEach((row, ri) => {
    const line = ri + 2; // header is line 1
    const fail = (message: string) => errors.push({ line, message });
    const symbol = get(row, "symbol").toUpperCase();
    if (!symbol) return fail("نماد (symbol) خالی است");
    const sideRaw = get(row, "side").toUpperCase();
    const side = sideRaw.startsWith("L") || sideRaw === "BUY" ? "LONG"
      : sideRaw.startsWith("S") || sideRaw === "SELL" ? "SHORT" : null;
    if (!side) return fail("جهت (side) باید LONG/SHORT باشد");
    const entryAt = parseImportDate(get(row, "entry_at"));
    if (!entryAt) return fail("تاریخ ورود معتبر نیست (Gregorian: YYYY-MM-DD یا ISO)");
    const entryPrice = num(get(row, "entry_price"));
    if (entryPrice === null || entryPrice <= 0) return fail("قیمت ورود باید عدد مثبت باشد");
    const leverage = num(get(row, "leverage")) ?? 1;
    if (leverage <= 0 || leverage > 500) return fail("اهرم معتبر نیست");
    let margin = num(get(row, "margin_usdt"));
    const qty = num(get(row, "qty"));
    if ((margin === null || margin <= 0) && qty !== null && qty > 0)
      margin = (qty * entryPrice) / leverage;
    if (margin === null || margin <= 0)
      return fail("مارجین (margin_usdt) یا حجم (qty) لازم است");
    const exitPrice = num(get(row, "exit_price"));
    if (exitPrice !== null && exitPrice <= 0) return fail("قیمت خروج باید مثبت باشد");
    const exitAtRaw = get(row, "exit_at");
    const exitAt = exitPrice !== null ? parseImportDate(exitAtRaw) ?? entryAt : null;
    if (exitAt && exitAt < entryAt) return fail("تاریخ خروج قبل از ورود است");
    const sl = num(get(row, "stop_loss_price"));
    const tp = num(get(row, "take_profit_price"));
    if (sl !== null && ((side === "LONG" && sl >= entryPrice) || (side === "SHORT" && sl <= entryPrice)))
      return fail("حد ضرر با جهت معامله نمی‌خواند");
    if (tp !== null && ((side === "LONG" && tp <= entryPrice) || (side === "SHORT" && tp >= entryPrice)))
      return fail("حد سود با جهت معامله نمی‌خواند");
    const importKey = [entryAt, symbol, side, entryPrice, round(margin, 4)].join("|");
    if (seen.has(importKey) || existingKeys.has(importKey)) {
      duplicateLines.push(line);
      return;
    }
    seen.add(importKey);
    valid.push({
      line,
      symbol,
      side,
      entryAt,
      entryPrice,
      exitAt,
      exitPrice,
      marginUsdt: round(margin, 4),
      leverage,
      stopLossPrice: sl,
      takeProfitPrice: tp,
      strategy: get(row, "strategy").slice(0, 80),
      setup: get(row, "setup").slice(0, 80),
      session: get(row, "session").slice(0, 60),
      timeframe: get(row, "timeframe").slice(0, 20) || "1h",
      exchange: get(row, "exchange").slice(0, 60),
      feesUsdt: num(get(row, "fees_usdt")),
      netPnlUsdt: num(get(row, "net_pnl_usdt")),
      isBacktest: /^(1|true|yes|بله)$/i.test(get(row, "is_backtest")),
      note: get(row, "note").slice(0, 1000),
      importKey,
    });
  });

  return { delimiter, totalRows: rows.length, valid, errors, duplicateLines };
}
