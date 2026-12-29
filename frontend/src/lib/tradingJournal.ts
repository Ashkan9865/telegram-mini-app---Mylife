/**
 * Trading journal V1.2.0 — pure frontend helpers (tested).
 * Mirrors the backend discipline rule: execution criteria only, PnL is
 * never an input; unrated criteria are excluded, not zero.
 */

export const DISCIPLINE_CRITERIA = [
  { key: "setup_validity", label: "اعتبار ستاپ" },
  { key: "risk_management", label: "مدیریت ریسک" },
  { key: "entry_execution", label: "اجرای ورود" },
  { key: "exit_execution", label: "اجرای خروج" },
  { key: "emotional_control", label: "کنترل احساسات" },
] as const;
export type DisciplineKey = (typeof DISCIPLINE_CRITERIA)[number]["key"];

export type DisciplineScores = Partial<Record<DisciplineKey, number | null>>;
export type DisciplineWeights = Partial<Record<DisciplineKey, number>>;

export interface ExecutionEvaluation {
  scores: DisciplineScores;
  weights: DisciplineWeights;
  note: string;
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

export function disciplineScore(
  scores: DisciplineScores,
  weights: DisciplineWeights = {},
  defaultWeights: DisciplineWeights = {}
): { score: number | null; rated: number; quality: "good" | "poor" | "neutral" | null } {
  let num = 0;
  let den = 0;
  let rated = 0;
  for (const { key } of DISCIPLINE_CRITERIA) {
    const s = scores[key];
    if (s === null || s === undefined) continue;
    const w = weights[key] ?? defaultWeights[key] ?? 1;
    if (!(w > 0)) continue;
    num += (s / 2) * w;
    den += w;
    rated++;
  }
  if (!rated || den === 0) return { score: null, rated: 0, quality: null };
  const score = Math.round((num / den) * 1000) / 10;
  return { score, rated, quality: score >= 70 ? "good" : score < 50 ? "poor" : "neutral" };
}

export const qualityLabel = (q: string | null | undefined): string =>
  q === "good" ? "اجرای خوب" : q === "poor" ? "اجرای ضعیف" : q === "neutral" ? "اجرای متوسط" : "ارزیابی نشده";

/** Typing-only suggestion sources (shown only while typing, per standing rule). */
export const SESSION_SUGGESTIONS = [
  "آسیا", "لندن", "نیویورک", "هم‌پوشانی لندن–نیویورک", "قبل از بازار", "بعد از بازار",
].map((v) => ({ value: v }));

export const SCREENSHOT_STAGES = [
  { value: "pre", label: "قبل از ورود" },
  { value: "entry", label: "لحظه ورود" },
  { value: "during", label: "حین پوزیشن" },
  { value: "exit", label: "لحظه خروج" },
  { value: "post", label: "بعد از بستن" },
] as const;

/**
 * Scale a numeric series into SVG polyline points inside width x height.
 * A flat series renders mid-height; empty series renders nothing.
 */
export function chartPoints(
  values: number[],
  width: number,
  height: number,
  pad = 4
): { points: string; min: number; max: number } {
  if (!values.length) return { points: "", min: 0, max: 0 };
  const min = Math.min(...values, 0);
  const max = Math.max(...values, 0);
  const span = max - min || 1;
  const stepX = values.length > 1 ? (width - pad * 2) / (values.length - 1) : 0;
  const points = values
    .map((v, i) => {
      const x = values.length > 1 ? pad + i * stepX : width / 2;
      const y = pad + (1 - (v - min) / span) * (height - pad * 2);
      return `${Math.round(x * 10) / 10},${Math.round(y * 10) / 10}`;
    })
    .join(" ");
  return { points, min, max };
}

/** Bar height % for period PnL bars, relative to the largest absolute bar. */
export function barHeightPct(value: number, all: number[]): number {
  const max = Math.max(...all.map((v) => Math.abs(v)), 0);
  return max === 0 ? 0 : Math.round((Math.abs(value) / max) * 100);
}

export const sampleWarningLabel = (w: string | null | undefined, n: number): string =>
  w === "insufficient"
    ? `نمونه ناکافی (n=${n})`
    : w === "small"
      ? `نمونه کوچک (n=${n})`
      : `n=${n}`;

export function overviewQuery(f: {
  mode: string;
  from: string;
  to: string;
  strategy: string;
  setup: string;
  session: string;
  symbol: string;
  timeframe: string;
  side: string;
}): string {
  const p = new URLSearchParams();
  p.set("mode", f.mode);
  if (f.from) p.set("from", f.from);
  if (f.to) p.set("to", f.to);
  if (f.strategy) p.set("strategy", f.strategy);
  if (f.setup) p.set("setup", f.setup);
  if (f.session) p.set("session", f.session);
  if (f.symbol) p.set("symbol", f.symbol);
  if (f.timeframe) p.set("timeframe", f.timeframe);
  if (f.side) p.set("side", f.side);
  return `/api/trading-journal/overview?${p.toString()}`;
}

/** Gregorian date label for trading dates (never Jalali here). */
export const gregorianLabel = (d: string | null | undefined): string => d ?? "—";

export const fmtSigned = (v: number | null | undefined, digits = 2): string =>
  v === null || v === undefined || !Number.isFinite(v)
    ? "—"
    : `${v > 0 ? "+" : ""}${v.toFixed(digits)}`;
