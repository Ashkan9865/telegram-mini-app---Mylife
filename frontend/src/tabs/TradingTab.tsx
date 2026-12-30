import React, { useCallback, useEffect, useRef, useState } from "react";
import { Calculator, Download, Plus, ArrowLeftRight, Brain, CheckSquare, Trash2, LogOut, Pencil, ChevronDown, Clock } from "lucide-react";
import { api } from "../lib/api";
import { datetimeLocalValue, formatDateFullGregorian, formatDateGregorian, formatDuration, formatNum, formatTime, fromDatetimeLocal, getAppTimezone, timezoneLabel, toLocalDateString } from "../lib/format";
import { haptic, setBackButtonHandler } from "../lib/telegram";
import { loadDraft, useFormDraft } from "../lib/draft";
import type { Trade, TradingVariable } from "../types";
import { BottomSheet, ChipMultiSelect, LiveClock, ScorePicker, SectionTitle, SubmitButton, SuggestionInput } from "../components/ui";
import { SectionSettings } from "../components/SectionSettings";
import { PositionCalculator } from "../components/PositionCalculator";
import { TradingInsights, tradeScore } from "../components/moneyPanels";
import { TradingJournalPanel } from "../components/tradingJournal";
import { normalizeNumericText, numberOrNull, optionalNumber, requiredNumber } from "../lib/numbers";
import { calcPositionRisk, symbolsForMarket, type MarketType } from "../lib/positionRisk";

type ToastFn = (msg: string, err?: boolean, undo?: () => void | Promise<void>) => void;

interface TradingStatsResponse {
  ok: true;
  account: {
    starting_balance_usdt: number;
    net_transfers_usdt: number;
    realized_pnl_usdt: number;
    total_fees_usdt: number;
    current_balance_usdt: number;
    default_risk_pct: number;
    default_fee_rate_pct: number;
  };
  stats: {
    total_trades: number;
    wins: number;
    losses: number;
    breakevens: number;
    open_positions: number;
    win_rate_pct: number;
    profit_factor: number | null;
    avg_rr: number | null;
    avg_duration_min: number | null;
    max_drawdown_pct: number;
  };
}

interface TransferEntry {
  id: number;
  direction: string;
  amount_usdt: number;
  note?: string;
  timestamp?: string;
  local_date?: string;
}
const TRANSFER_LABEL: Record<string, string> = {
  deposit: "واریز", withdrawal: "برداشت", margin_in: "افزایش مارجین", margin_out: "کاهش مارجین",
};

interface JournalEntry {
  id: number;
  kind: string;
  title: string;
  body: string;
  symbol?: string;
  timeframe?: string;
  local_date?: string;
  timestamp?: string;
}

const MARKET_TYPES = [
  { value: "crypto", label: "کریپتو" },
  { value: "commodity", label: "کامودیتی (طلا/نقره/مس...)" },
  { value: "forex", label: "فارکس" },
  { value: "index", label: "شاخص" },
  { value: "stock", label: "سهام" },
  { value: "other", label: "سایر" },
] as const;

const ORDER_TYPES = [
  { value: "Limit", label: "Limit (لیمیت)" },
  { value: "Market", label: "Market (مارکت)" },
  { value: "Stop", label: "Stop (استاپ)" },
] as const;

const EXIT_TYPES = [
  { value: "TP", label: "TP (حد سود)" },
  { value: "SL", label: "SL (حد ضرر)" },
  { value: "BE", label: "BE (سربه‌سر)" },
  { value: "MANUAL", label: "MANUAL (بستن دستی)" },
  { value: "LIQ", label: "LIQ (لیکویید)" },
] as const;

/** Position-form fields whose order is user-configurable (defaults.trading_field_order). */
export type TradingFieldKey = "market" | "symbol" | "exchange" | "strategy" | "order_type" | "timeframe";
const TRADING_FIELD_ORDER_DEFAULT: TradingFieldKey[] = [
  "market", "symbol", "exchange", "strategy", "order_type", "timeframe",
];
function normalizeTradingFieldOrder(raw: unknown): TradingFieldKey[] {
  const known = new Set<string>(TRADING_FIELD_ORDER_DEFAULT);
  const picked: TradingFieldKey[] = [];
  if (Array.isArray(raw)) {
    for (const k of raw) {
      if (typeof k === "string" && known.has(k) && !picked.includes(k as TradingFieldKey))
        picked.push(k as TradingFieldKey);
    }
  }
  for (const k of TRADING_FIELD_ORDER_DEFAULT) if (!picked.includes(k)) picked.push(k);
  return picked;
}

const normSuggestion = (t: string) =>
  t.trim().toLowerCase().replace(/\u064a/g, "\u06cc").replace(/\u0643/g, "\u06a9").replace(/[\u200c\s]+/g, " ");

/**
 * SuggestionInputs hold the stored value (e.g. "crypto", "calm") while the
 * chips show Persian labels; typing filters by label too. On submit, an
 * exactly-typed label resolves back to its stored value, a custom typed
 * value is kept as-is, and fixed sets fall back when invalid.
 */
function resolveSuggestionValue(
  input: string,
  options: readonly { value: string; label?: string }[],
  fallback?: string
): string {
  const q = normSuggestion(input);
  const hit = options.find((o) => normSuggestion(o.value) === q || normSuggestion(o.label || o.value) === q);
  if (hit) return hit.value;
  return fallback !== undefined ? fallback : input.trim();
}
const resolveMarketType = (input: string): Trade["market_type"] =>
  resolveSuggestionValue(input, MARKET_TYPES, "crypto") as Trade["market_type"];
const resolveOrderType = (input: string): Trade["order_type"] =>
  resolveSuggestionValue(input, ORDER_TYPES, "Limit") as Trade["order_type"];
const resolveExitType = (input: string): TradeExitType =>
  resolveSuggestionValue(input, EXIT_TYPES, "TP") as TradeExitType;
type TradeExitType = "TP" | "SL" | "BE" | "MANUAL" | "LIQ";

const JOURNAL_KINDS: [string, string][] = [
  ["analysis", "تحلیل"], ["scenario", "سناریو"], ["no_position", "روز بدون پوزیشن"],
  ["note", "یادداشت"], ["mistake", "اشتباه"], ["rule", "قانون"],
];
const journalKindLabel = (k: string) => JOURNAL_KINDS.find(([v]) => v === k)?.[1] ?? k;

const TRADES_PAGE = 30;
const JOURNAL_PAGE = 20;

/** Readable date+time in the app timezone (format.ts contract). */
const dtLabel = (iso?: string | null) => (iso ? `${formatDateGregorian(iso)} • ${formatTime(iso)}` : "—");
/** local_date is a bare YYYY-MM-DD; anchor at noon UTC so no tz shifts the day. */
const dateOnlyLabel = (d?: string | null) => (d ? formatDateGregorian(d) : "—");

/**
 * V1.2.3 declutter: categorized foldable section. Children mount lazily on
 * first open (heavy analysis panels do not fetch on the main view) and stay
 * mounted afterwards, so their internal state survives closing/reopening.
 */
function Fold({ title, hint, defaultOpen = false, children }: {
  title: string; hint?: string; defaultOpen?: boolean; children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [mounted, setMounted] = useState(defaultOpen);
  return (
    <div className="card p-4 space-y-3">
      <button type="button" aria-expanded={open}
        onClick={() => { setMounted(true); setOpen(!open); }}
        className="w-full min-h-11 flex items-center justify-between gap-2 text-right">
        <span>
          <span className="block text-sm font-bold text-zinc-100">{title}</span>
          {hint && <span className="block text-[11px] text-zinc-400 mt-0.5">{hint}</span>}
        </span>
        <ChevronDown className={`w-5 h-5 shrink-0 text-zinc-400 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {mounted && <div hidden={!open} className="space-y-3">{children}</div>}
    </div>
  );
}


export function TradingTab({ onToast }: { onToast: ToastFn }) {
  const tz = getAppTimezone();
  const [subView, setSubView] = useState<"journal" | "new" | "calc">("journal");
  const [stats, setStats] = useState<TradingStatsResponse | null>(null);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [vars, setVars] = useState<Record<string, TradingVariable[]>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadErrs, setLoadErrs] = useState<Record<string, string>>({});
  const [hasMoreTrades, setHasMoreTrades] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [highlightId, setHighlightId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  // V1.2.3: screenshot/exits/check-ins live only in the expanded trade detail.
  const [expandedTradeId, setExpandedTradeId] = useState<number | null>(null);
  const [confirmDeleteExitId, setConfirmDeleteExitId] = useState<number | null>(null);
  // Journal filters (backend: status=open|closed, market_type, symbol exact)
  const [filterStatus, setFilterStatus] = useState<"" | "open" | "closed">("");
  const [filterMarket, setFilterMarket] = useState("");
  const [filterSymbol, setFilterSymbol] = useState("");
  const [appliedFilter, setAppliedFilter] = useState({ status: "", market: "", symbol: "" });
  const [transfers, setTransfers] = useState<TransferEntry[]>([]);
  const [calcDefaults, setCalcDefaults] = useState<{ leverage?: number; rr?: number }>({});
  const journalScrollRef = useRef(0);
  const defaultsAppliedRef = useRef(false);

  // Position form state (new + edit share the form)
  const [editingTrade, setEditingTrade] = useState<Trade | null>(null);
  const [step, setStep] = useState<1 | 2>(1);
  const [showChecklist, setShowChecklist] = useState(true);
  const [showOptional, setShowOptional] = useState(false);
  const [showPastTime, setShowPastTime] = useState(false);
  const [entryLocal, setEntryLocal] = useState(""); // datetime-local, empty = auto now
  const [marketType, setMarketType] = useState("");
  const [symbol, setSymbol] = useState("");
  const [exchange, setExchange] = useState("");
  const [strategy, setStrategy] = useState("");
  const [side, setSide] = useState<"LONG" | "SHORT">("LONG");
  const [orderType, setOrderType] = useState("");
  const [timeframe, setTimeframe] = useState("");
  const [entryPrice, setEntryPrice] = useState("");
  const [marginUsdt, setMarginUsdt] = useState("");
  const [leverage, setLeverage] = useState("");
  const [feeRate, setFeeRate] = useState("");
  const [riskPct, setRiskPct] = useState("");
  const marginManualRef = useRef(false);
  const [slPrice, setSlPrice] = useState("");
  const [tpPrice, setTpPrice] = useState("");
  const [tag, setTag] = useState("");
  const [screenshot, setScreenshot] = useState("");
  const [checklist, setChecklist] = useState<Record<string, boolean>>({});
  const [memo, setMemo] = useState("");

  // Pre-trade psychology: NO fake defaults — untouched scores stay null and an
  // untouched psychology section is not sent at all.
  const [prePrimaryEmotion, setPrePrimaryEmotion] = useState("");
  const [preEmotionTags, setPreEmotionTags] = useState<string[]>([]);
  const [preEnergy, setPreEnergy] = useState<number | null>(null);
  const [preStress, setPreStress] = useState<number | null>(null);
  const [preConfidence, setPreConfidence] = useState<number | null>(null);
  const [preFocus, setPreFocus] = useState<number | null>(null);
  const [preFomo, setPreFomo] = useState<number | null>(null);
  const [preBodyNote, setPreBodyNote] = useState("");
  const [preSelfTalk, setPreSelfTalk] = useState("");
  const preTouched =
    prePrimaryEmotion !== "" || preEmotionTags.length > 0 || preEnergy !== null || preStress !== null ||
    preConfidence !== null || preFocus !== null || preFomo !== null ||
    preBodyNote.trim() !== "" || preSelfTalk.trim() !== "";

  // Modals: Exit / Post-position check-in / Transfer
  const [exitTrade, setExitTrade] = useState<Trade | null>(null);
  const [exitPrice, setExitPrice] = useState("");
  const [exitPct, setExitPct] = useState("");
  const [exitType, setExitType] = useState("");
  const [exitTracking, setExitTracking] = useState("");
  const [exitFeeRate, setExitFeeRate] = useState("");
  const [exitNote, setExitNote] = useState("");
  const [exitLocal, setExitLocal] = useState("");
  const [showExitPastTime, setShowExitPastTime] = useState(false);
  const [postEmotion, setPostEmotion] = useState("");
  const [postEmotionTags, setPostEmotionTags] = useState<string[]>([]);
  const [postEnergy, setPostEnergy] = useState<number | null>(null);
  const [postStress, setPostStress] = useState<number | null>(null);
  const [postConfidence, setPostConfidence] = useState<number | null>(null);
  const [postRuleAdherence, setPostRuleAdherence] = useState<number | null>(null);
  const [postMistakes, setPostMistakes] = useState<string[]>([]);
  const [postFollowedChecklist, setPostFollowedChecklist] = useState<boolean | null>(null);
  const [postFollowedPlan, setPostFollowedPlan] = useState<boolean | null>(null);
  const [postLesson, setPostLesson] = useState("");
  const [postSelfTalk, setPostSelfTalk] = useState("");
  const postTouched =
    postEmotion !== "" || postEmotionTags.length > 0 || postEnergy !== null || postStress !== null ||
    postConfidence !== null || postRuleAdherence !== null || postMistakes.length > 0 ||
    postFollowedChecklist !== null || postFollowedPlan !== null ||
    postLesson.trim() !== "" || postSelfTalk.trim() !== "";

  const [checkinTrade, setCheckinTrade] = useState<Trade | null>(null);
  const [checkinPhase, setCheckinPhase] = useState<"in_trade" | "post_trade">("post_trade");
  // Extra check-in sheet has its OWN state — never shared with the exit
  // sheet's post-* fields, so opening one cannot leak into the other.
  const [extraEmotion, setExtraEmotion] = useState("");
  const [extraEmotionTags, setExtraEmotionTags] = useState<string[]>([]);
  const [extraEnergy, setExtraEnergy] = useState<number | null>(null);
  const [extraStress, setExtraStress] = useState<number | null>(null);
  const [extraConfidence, setExtraConfidence] = useState<number | null>(null);
  const [extraRuleAdherence, setExtraRuleAdherence] = useState<number | null>(null);
  const [extraMistakes, setExtraMistakes] = useState<string[]>([]);
  const [extraFollowedChecklist, setExtraFollowedChecklist] = useState<boolean | null>(null);
  const [extraFollowedPlan, setExtraFollowedPlan] = useState<boolean | null>(null);
  const [extraLesson, setExtraLesson] = useState("");
  const [extraSelfTalk, setExtraSelfTalk] = useState("");
  const extraTouched =
    extraEmotion !== "" || extraEmotionTags.length > 0 || extraEnergy !== null || extraStress !== null ||
    extraConfidence !== null || extraRuleAdherence !== null || extraMistakes.length > 0 ||
    extraFollowedChecklist !== null || extraFollowedPlan !== null ||
    extraLesson.trim() !== "" || extraSelfTalk.trim() !== "";

  const [transferOpen, setTransferOpen] = useState(false);
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const [journalHasMore, setJournalHasMore] = useState(false);
  const [loadingMoreJournal, setLoadingMoreJournal] = useState(false);
  const [jKind, setJKind] = useState("analysis");
  const [jTitle, setJTitle] = useState("");
  const [jBody, setJBody] = useState("");
  const [jSymbol, setJSymbol] = useState("");
  const [jTimeframe, setJTimeframe] = useState("");
  const [editingJournal, setEditingJournal] = useState<JournalEntry | null>(null);
  const [tradingFieldOrder, setTradingFieldOrder] = useState<TradingFieldKey[]>(TRADING_FIELD_ORDER_DEFAULT);
  const [trDirection, setTrDirection] = useState<"deposit" | "withdrawal" | "margin_in" | "margin_out">("deposit");
  const [trAmount, setTrAmount] = useState("");
  const [trNote, setTrNote] = useState("");

  // Complete draft of the new-position form. While editing an existing
  // position the draft snapshot is frozen so edit values never overwrite it.
  const formSnapshot = {
    marketType, symbol, exchange, strategy, side, orderType, timeframe, entryPrice,
    marginUsdt, leverage, feeRate, riskPct, slPrice, tpPrice, tag, screenshot, checklist, memo,
    entryLocal, step, prePrimaryEmotion, preEmotionTags, preEnergy, preStress,
    preConfidence, preFocus, preFomo, preBodyNote, preSelfTalk,
  };
  const formDirty =
    entryPrice.trim() !== "" || marginUsdt.trim() !== "" || slPrice.trim() !== "" ||
    tpPrice.trim() !== "" || memo.trim() !== "" || tag.trim() !== "" || screenshot.trim() !== "" ||
    entryLocal !== "" || preTouched || Object.values(checklist).some(Boolean) ||
    symbol !== "BTCUSDT" || side !== "LONG";
  const frozenDraftRef = useRef<{ snapshot: typeof formSnapshot; dirty: boolean } | null>(null);
  if (!editingTrade) frozenDraftRef.current = { snapshot: formSnapshot, dirty: formDirty };

  const restoreForm = useCallback((d: Record<string, unknown>) => {
    const str = (k: string, set: (v: string) => void) => { if (typeof d[k] === "string") set(d[k] as string); };
    const score = (k: string, set: (v: number | null) => void) => {
      if (typeof d[k] === "number" || d[k] === null) set(d[k] as number | null);
    };
    str("marketType", setMarketType);
    str("symbol", setSymbol); str("exchange", setExchange); str("strategy", setStrategy);
    str("side", (v) => setSide(v as "LONG" | "SHORT"));
    str("orderType", setOrderType);
    str("timeframe", setTimeframe); str("entryPrice", setEntryPrice);
    str("marginUsdt", setMarginUsdt); str("leverage", setLeverage); str("feeRate", setFeeRate); str("riskPct", setRiskPct);
    str("slPrice", setSlPrice); str("tpPrice", setTpPrice); str("tag", setTag);
    str("screenshot", setScreenshot); str("memo", setMemo); str("entryLocal", setEntryLocal);
    if (d.entryLocal) setShowPastTime(true);
    if (d.step === 1 || d.step === 2) setStep(d.step);
    if (d.checklist && typeof d.checklist === "object") setChecklist(d.checklist as Record<string, boolean>);
    str("prePrimaryEmotion", setPrePrimaryEmotion);
    if (Array.isArray(d.preEmotionTags)) setPreEmotionTags(d.preEmotionTags as string[]);
    score("preEnergy", setPreEnergy); score("preStress", setPreStress);
    score("preConfidence", setPreConfidence); score("preFocus", setPreFocus); score("preFomo", setPreFomo);
    str("preBodyNote", setPreBodyNote); str("preSelfTalk", setPreSelfTalk);
  }, []);

  const clearNewTradeDraft = useFormDraft(
    "trading-new",
    editingTrade && frozenDraftRef.current ? frozenDraftRef.current.snapshot : formSnapshot,
    editingTrade && frozenDraftRef.current ? frozenDraftRef.current.dirty : formDirty,
    (d) => restoreForm(d as Record<string, unknown>)
  );

  const exitDirty =
    exitPrice.trim() !== "" || exitNote.trim() !== "" || exitLocal !== "" || postTouched;
  const applyExitDraft = useCallback((d: Record<string, unknown>) => {
    const str = (k: string, set: (v: string) => void) => { if (typeof d[k] === "string") set(d[k] as string); };
    const score = (k: string, set: (v: number | null) => void) => {
      if (typeof d[k] === "number" || d[k] === null) set(d[k] as number | null);
    };
    str("exitPrice", setExitPrice); str("exitPct", setExitPct);
    str("exitType", setExitType);
    str("exitTracking", setExitTracking); str("exitFeeRate", setExitFeeRate); str("exitNote", setExitNote);
    str("exitLocal", setExitLocal); setShowExitPastTime(Boolean(d.exitLocal));
    str("postEmotion", setPostEmotion);
    if (Array.isArray(d.postEmotionTags)) setPostEmotionTags(d.postEmotionTags as string[]);
    score("postEnergy", setPostEnergy); score("postStress", setPostStress);
    score("postConfidence", setPostConfidence); score("postRuleAdherence", setPostRuleAdherence);
    if (Array.isArray(d.postMistakes)) setPostMistakes(d.postMistakes as string[]);
    if (typeof d.postFollowedChecklist === "boolean" || d.postFollowedChecklist === null)
      setPostFollowedChecklist(d.postFollowedChecklist as boolean | null);
    if (typeof d.postFollowedPlan === "boolean" || d.postFollowedPlan === null)
      setPostFollowedPlan(d.postFollowedPlan as boolean | null);
    str("postLesson", setPostLesson); str("postSelfTalk", setPostSelfTalk);
  }, []);
  // Exit draft is keyed by trade.id (C3): trade A's typed exit price and
  // emotions can never appear on trade B. Paused while no sheet is open.
  const clearExitDraft = useFormDraft(
    exitTrade ? `trading-exit-${exitTrade.id}` : "trading-exit-none",
    {
      exitPrice, exitPct, exitType, exitTracking, exitFeeRate, exitNote, exitLocal, postEmotion,
      postEmotionTags, postEnergy, postStress, postConfidence, postRuleAdherence,
      postMistakes, postFollowedChecklist, postFollowedPlan, postLesson, postSelfTalk,
    },
    exitDirty,
    (d) => applyExitDraft(d as Record<string, unknown>),
    { paused: !exitTrade }
  );

  const clearJournalDraft = useFormDraft(
    "trading-journal",
    { jKind, jTitle, jBody, jSymbol, jTimeframe },
    jTitle.trim() !== "" || jBody.trim() !== "" || jSymbol.trim() !== "" || jTimeframe.trim() !== "",
    (d) => {
      if (typeof d.jKind === "string") setJKind(d.jKind);
      if (typeof d.jTitle === "string") setJTitle(d.jTitle);
      if (typeof d.jBody === "string") setJBody(d.jBody);
      if (typeof d.jSymbol === "string") setJSymbol(d.jSymbol);
      if (typeof d.jTimeframe === "string") setJTimeframe(d.jTimeframe);
    },
    { paused: editingJournal !== null }
  );

  const clearTransferDraft = useFormDraft(
    "trading-transfer",
    { trDirection, trAmount, trNote },
    trAmount.trim() !== "" || trNote.trim() !== "",
    (d) => {
      if (typeof d.trDirection === "string") setTrDirection(d.trDirection as typeof trDirection);
      if (typeof d.trAmount === "string") setTrAmount(d.trAmount);
      if (typeof d.trNote === "string") setTrNote(d.trNote);
    }
  );

  // Native BackButton closes an open modal / sub-view before leaving the tab.
  useEffect(() => {
    if (exitTrade) setBackButtonHandler(() => setExitTrade(null));
    else if (checkinTrade) setBackButtonHandler(() => setCheckinTrade(null));
    else if (transferOpen) setBackButtonHandler(() => setTransferOpen(false));
    else if (subView !== "journal") setBackButtonHandler(() => goJournal(true));
    else setBackButtonHandler(() => window.dispatchEvent(new CustomEvent("mylife:back-to-today")));
    return () => setBackButtonHandler(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exitTrade, checkinTrade, transferOpen, subView]);

  const loadJournal = useCallback(async () => {
    const j = await api.get<{ ok: true; items: JournalEntry[] }>(`/api/trading/journal?limit=${JOURNAL_PAGE}`);
    setJournal(Array.isArray(j.items) ? j.items : []);
    setJournalHasMore((j.items?.length ?? 0) >= JOURNAL_PAGE);
  }, []);

  const tradesQuery = useCallback((beforeId?: number) => {
    const q = new URLSearchParams({ limit: String(TRADES_PAGE) });
    if (appliedFilter.status) q.set("status", appliedFilter.status);
    if (appliedFilter.market) q.set("market_type", appliedFilter.market);
    if (appliedFilter.symbol) q.set("symbol", appliedFilter.symbol);
    if (beforeId) q.set("before_id", String(beforeId));
    return `/api/trading/trades?${q.toString()}`;
  }, [appliedFilter]);

  const load = useCallback(async () => {
    // allSettled: one failing endpoint must not blank the whole tab.
    const [s, t, v, j, de, tr] = await Promise.allSettled([
      api.get<TradingStatsResponse>("/api/trading/stats"),
      api.get<{ ok: true; items: Trade[] }>(tradesQuery()),
      api.getCached<{ ok: true; variables: Record<string, TradingVariable[]> }>("/api/trading/variables"),
      loadJournal(),
      api.getCached<{ ok: true; defaults?: Record<string, unknown> }>("/api/settings/defaults"),
      api.get<{ ok: true; items: TransferEntry[] }>("/api/trading/transfers?limit=20"),
    ]);
    if (tr.status === "fulfilled") setTransfers(Array.isArray(tr.value.items) ? tr.value.items : []);
    const errs: Record<string, string> = {};
    const msg = (r: PromiseRejectedResult, fallback: string) =>
      r.reason instanceof Error ? r.reason.message : fallback;
    if (s.status === "fulfilled") {
      setStats(s.value);
      if (!defaultsAppliedRef.current && s.value.account.default_fee_rate_pct != null) setFeeRate(String(s.value.account.default_fee_rate_pct));
      if (!defaultsAppliedRef.current && s.value.account.default_risk_pct != null) setRiskPct(String(s.value.account.default_risk_pct));
    } else errs.stats = msg(s, "خطا در بارگذاری آمار ترید");
    if (t.status === "fulfilled") {
      setTrades(Array.isArray(t.value.items) ? t.value.items : []);
      setHasMoreTrades((t.value.items?.length ?? 0) >= TRADES_PAGE);
    } else errs.trades = msg(t, "خطا در بارگذاری ژورنال پوزیشن‌ها");
    if (v.status === "fulfilled") setVars(v.value.variables ?? {});
    else errs.vars = msg(v, "خطا در بارگذاری لیست‌های ترید");
    if (j.status === "rejected") errs.journal = msg(j, "خطا در بارگذاری دفترچه");
    if (de.status === "fulfilled") {
      setTradingFieldOrder(normalizeTradingFieldOrder(de.value.defaults?.trading_field_order));
      if (!defaultsAppliedRef.current && de.value.defaults?.default_leverage)
        setLeverage(String(de.value.defaults.default_leverage));
      setCalcDefaults({
        leverage: numberOrNull(de.value.defaults?.default_leverage as string) ?? undefined,
        rr: numberOrNull(de.value.defaults?.default_rr as string) ?? undefined,
      });
    }
    defaultsAppliedRef.current = true;
    setLoadErrs(errs);
    setLoading(false);
  }, [loadJournal, tradesQuery]);

  useEffect(() => { load(); }, [load]);

  async function loadMoreTrades() {
    const last = trades[trades.length - 1];
    if (!last || loadingMore) return;
    setLoadingMore(true);
    try {
      const r = await api.get<{ ok: true; items: Trade[] }>(tradesQuery(last.id));
      const fresh = (r.items ?? []).filter((x) => !trades.some((y) => y.id === x.id));
      setTrades((prev) => [...prev, ...fresh]);
      setHasMoreTrades(fresh.length >= TRADES_PAGE);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در بارگذاری بیشتر", true);
    } finally { setLoadingMore(false); }
  }

  async function loadMoreJournal() {
    const last = journal[journal.length - 1];
    if (!last || loadingMoreJournal) return;
    setLoadingMoreJournal(true);
    try {
      const r = await api.get<{ ok: true; items: JournalEntry[] }>(
        `/api/trading/journal?limit=${JOURNAL_PAGE}&before_id=${last.id}`
      );
      const fresh = (r.items ?? []).filter((x) => !journal.some((y) => y.id === x.id));
      setJournal((prev) => [...prev, ...fresh]);
      setJournalHasMore(fresh.length >= JOURNAL_PAGE);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در بارگذاری بیشتر دفترچه", true);
    } finally { setLoadingMoreJournal(false); }
  }

  // --- Scroll management: entering the form goes to top; returning to the
  // journal restores exactly where the user was reading. ---
  function scrollTop() {
    window.scrollTo({ top: 0, behavior: window.scrollY < 1500 ? "smooth" : "auto" });
  }
  function goNew() {
    if (subView === "journal") journalScrollRef.current = window.scrollY;
    setSubView("new");
    requestAnimationFrame(scrollTop);
  }
  function goCalc() {
    if (subView === "journal") journalScrollRef.current = window.scrollY;
    setSubView("calc");
    requestAnimationFrame(scrollTop);
  }
  function goJournal(restoreScroll: boolean) {
    setSubView("journal");
    requestAnimationFrame(() => {
      window.setTimeout(() => window.scrollTo({ top: restoreScroll ? journalScrollRef.current : 0 }), 30);
    });
  }

  function resetFormToDraftOrDefaults() {
    setMarketType(""); setSymbol(""); setExchange(""); setStrategy("");
    setSide("LONG"); setOrderType(""); setTimeframe(""); setEntryPrice(""); setMarginUsdt("");
    marginManualRef.current = false;
    // Re-apply editable defaults (settings) instead of blanking them.
    setLeverage(calcDefaults.leverage != null ? String(calcDefaults.leverage) : "");
    setFeeRate(stats?.account.default_fee_rate_pct != null ? String(stats.account.default_fee_rate_pct) : "");
    setRiskPct(stats?.account.default_risk_pct != null ? String(stats.account.default_risk_pct) : "");
    setSlPrice(""); setTpPrice(""); setTag(""); setScreenshot(""); setChecklist({}); setMemo("");
    setEntryLocal(""); setShowPastTime(false); setShowOptional(false); setStep(1);
    setPrePrimaryEmotion(""); setPreEmotionTags([]); setPreEnergy(null); setPreStress(null);
    setPreConfidence(null); setPreFocus(null); setPreFomo(null); setPreBodyNote(""); setPreSelfTalk("");
    const draft = loadDraft<Record<string, unknown>>("trading-new");
    if (draft) restoreForm(draft);
  }

  function startEdit(t: Trade) {
    setEditingTrade(t);
    setMarketType(t.market_type); setSymbol(t.symbol); setExchange(t.exchange || "");
    setStrategy(t.strategy || ""); setSide(t.side); setOrderType(t.order_type);
    setTimeframe(t.timeframe || ""); setEntryPrice(String(t.entry_price));
    setMarginUsdt(String(t.margin_usdt)); setLeverage(String(t.leverage));
    setFeeRate(String(t.entry_fee_rate_pct));
    setSlPrice(t.stop_loss_price != null ? String(t.stop_loss_price) : "");
    setTpPrice(t.take_profit_price != null ? String(t.take_profit_price) : "");
    setTag(t.tag || ""); setScreenshot(t.entry_screenshot_url || "");
    setChecklist(t.checklist || {}); setMemo(t.memo || "");
    setEntryLocal(datetimeLocalValue(t.entry_at)); setShowPastTime(true); setShowOptional(true);
    setStep(1);
    goNew();
  }

  function cancelEdit() {
    setEditingTrade(null);
    resetFormToDraftOrDefaults();
    goJournal(true);
  }

  const varOptions = (kind: string) =>
    (vars[kind] ?? []).map((m) => ({ value: m.value, label: m.label || m.value }));
  const mentalOptions = varOptions("mental_state");
  const mistakeOptions = varOptions("mistake");
  const resolvedMarket = (marketType.trim()
    ? resolveSuggestionValue(marketType, MARKET_TYPES, "")
    : "") as MarketType | "";
  const symbolOptions = symbolsForMarket(resolvedMarket, vars.symbol ?? []);
  const allSymbolOptions = symbolsForMarket("", vars.symbol ?? []);
  const exchangeOptions = varOptions("exchange");
  const strategyOptions = varOptions("strategy");
  const timeframeOptions = varOptions("timeframe");
  const trackingOptions = varOptions("tracking");
  const checkItems = vars.check_item ?? [];

  // Phase 14: risk-based sizing INSIDE the position form.
  // balance(current) + entry + SL + risk% + leverage + fee -> margin auto.
  const riskCalc = calcPositionRisk({
    balance: stats?.account.current_balance_usdt ?? null,
    entry: numberOrNull(entryPrice),
    stopLoss: numberOrNull(slPrice),
    riskPct: numberOrNull(riskPct),
    leverage: numberOrNull(leverage),
    feePct: numberOrNull(feeRate),
  });
  useEffect(() => {
    if (!editingTrade && riskCalc && !marginManualRef.current) {
      const v = String(Math.round(riskCalc.marginUsdt * 100) / 100);
      setMarginUsdt((prev) => (prev === v ? prev : v));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [riskCalc?.marginUsdt, editingTrade]);

  function validatePosition(): boolean {
    if (!symbol.trim()) { onToast("نماد را وارد کن", true); return false; }
    if (!marketType.trim()) { onToast("بازار را انتخاب کن؛ پیش‌فرض حدسی نداریم", true); return false; }
    const checks = [
      requiredNumber(entryPrice, "قیمت ورود", { min: 0, allowZero: false }),
      requiredNumber(marginUsdt, "مارجین", { min: 0, allowZero: false }),
      requiredNumber(leverage, "اهرم", { min: 1 }),
      requiredNumber(feeRate, "کارمزد ورود ٪", { min: 0 }),
      optionalNumber(slPrice, "حد ضرر", { min: 0, allowZero: false }),
      optionalNumber(tpPrice, "حد سود", { min: 0, allowZero: false }),
    ];
    for (const c of checks) if (!c.ok) { onToast(c.error, true); return false; }
    // Free typing stays in the field, but the server only stores
    // Market/Limit/Stop — say so instead of silently converting to Limit.
    if (!ORDER_TYPES.some((o) => normSuggestion(o.value) === normSuggestion(orderType) || normSuggestion(o.label) === normSuggestion(orderType))) {
      onToast(`نوع سفارش «${orderType}» قابل ذخیره نیست؛ یکی از Limit / Market / Stop را انتخاب کن (متنت سر جایش ماند)`, true);
      return false;
    }
    if (entryLocal) {
      const iso = fromDatetimeLocal(entryLocal) ?? undefined;
      if (!iso) { onToast("زمان ورود معتبر نیست", true); return false; }
      if (new Date(iso).getTime() > Date.now() + 5 * 60_000) {
        onToast("زمان ورود نمی‌تواند در آینده باشد", true);
        return false;
      }
    }
    return true;
  }

  async function submitPosition(e: React.FormEvent) {
    e.preventDefault();
    if (!validatePosition()) return;
    const entryIso = entryLocal ? fromDatetimeLocal(entryLocal) ?? undefined : undefined;
    const base = {
      market_type: resolveMarketType(marketType),
      symbol: symbol.trim().toUpperCase(),
      exchange: resolveSuggestionValue(exchange, exchangeOptions),
      strategy: resolveSuggestionValue(strategy, strategyOptions),
      side,
      order_type: resolveOrderType(orderType),
      timeframe: resolveSuggestionValue(timeframe, timeframeOptions),
      entry_price: requiredNumber(entryPrice, "قیمت ورود").value!,
      margin_usdt: requiredNumber(marginUsdt, "مارجین").value!,
      leverage: requiredNumber(leverage, "اهرم").value!,
      entry_fee_rate_pct: requiredNumber(feeRate, "کارمزد ورود ٪").value!,
      stop_loss_price: optionalNumber(slPrice, "حد ضرر").value,
      take_profit_price: optionalNumber(tpPrice, "حد سود").value,
      tag: tag.trim(),
      entry_screenshot_url: screenshot.trim(),
      checklist,
      memo: memo.trim(),
    };
    setSaving(true);
    try {
      if (editingTrade) {
        const timeChanged = entryIso && Math.abs(new Date(entryIso).getTime() - new Date(editingTrade.entry_at).getTime()) > 60_000;
        try {
          await api.patch(`/api/trading/trades/${editingTrade.id}`, {
            ...base, ...(timeChanged ? { entry_at: entryIso } : {}),
          });
        } catch (err) {
          if (!timeChanged) throw err;
          // Older backend may reject entry_at on PATCH: save the rest, say so.
          await api.patch(`/api/trading/trades/${editingTrade.id}`, base);
          onToast("ویرایش ذخیره شد، ولی سرور تغییر زمان ورود را نپذیرفت", true);
        }
        haptic("success");
        setHighlightId(editingTrade.id);
        setEditingTrade(null);
        resetFormToDraftOrDefaults();
        onToast("پوزیشن ویرایش شد");
        goJournal(true);
      } else {
        const res = await api.post<{ ok: true; id?: number; trade?: { id: number } }>("/api/trading/trades", {
          ...base,
          ...(entryIso ? { entry_at: entryIso } : {}),
          ...(preTouched
            ? {
                pre_checkin: {
                  primary_emotion: resolveSuggestionValue(prePrimaryEmotion, mentalOptions),
                  emotion_tags: preEmotionTags,
                  energy_level: preEnergy,
                  stress_level: preStress,
                  confidence_level: preConfidence,
                  focus_level: preFocus,
                  fomo_urge: preFomo,
                  body_state_note: preBodyNote.trim(),
                  self_talk: preSelfTalk.trim(),
                },
              }
            : {}),
        });
        haptic("success");
        clearNewTradeDraft();
        setHighlightId(res.id ?? res.trade?.id ?? null);
        onToast(preTouched ? "پوزیشن با چک‌این قبل ورود ثبت شد" : "پوزیشن ثبت شد");
        resetFormToDraftOrDefaults();
        journalScrollRef.current = 0;
        goJournal(false);
      }
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت پوزیشن", true);
    } finally {
      setSaving(false);
    }
  }

  function postCheckinBody() {
    return {
      primary_emotion: resolveSuggestionValue(postEmotion, mentalOptions),
      emotion_tags: postEmotionTags,
      energy_level: postEnergy,
      stress_level: postStress,
      confidence_level: postConfidence,
      rule_adherence: postRuleAdherence,
      followed_checklist: postFollowedChecklist,
      followed_plan: postFollowedPlan,
      mistake_tags: postMistakes,
      lesson_learned: postLesson.trim(),
      self_talk: postSelfTalk.trim(),
    };
  }

  function resetPost() {
    setPostEmotion(""); setPostEmotionTags([]); setPostEnergy(null); setPostStress(null);
    setPostConfidence(null); setPostRuleAdherence(null); setPostMistakes([]);
    setPostFollowedChecklist(null); setPostFollowedPlan(null); setPostLesson(""); setPostSelfTalk("");
  }

  function resetExitFields() {
    setExitPrice(""); setExitPct(""); setExitType(""); setExitTracking("");
    setExitFeeRate(""); setExitNote(""); setExitLocal(""); setShowExitPastTime(false);
    resetPost();
  }
  /** Open exit sheet (C3): reset first, then restore THIS trade's draft. */
  function openExit(t: Trade) {
    resetExitFields();
    setExitPct(String(Math.max(1, Math.round(100 - t.closed_pct))));
    setExitFeeRate(String(t.entry_fee_rate_pct));
    const draft = loadDraft<Record<string, unknown>>(`trading-exit-${t.id}`);
    if (draft) applyExitDraft(draft);
    setExitTrade(t);
  }

  async function submitExit() {
    if (!exitTrade) return;
    const exitChecks = [
      requiredNumber(exitPrice, "قیمت خروج", { min: 0, allowZero: false }),
      requiredNumber(exitPct, "درصد بستن", { min: 1, max: 100 }),
      requiredNumber(exitFeeRate, "کارمزد خروج ٪", { min: 0 }),
    ];
    for (const c of exitChecks) if (!c.ok) { onToast(c.error, true); return; }
    if (!exitType.trim()) { onToast("نوع خروج را انتخاب کن", true); return; }
    const exitIso = exitLocal ? fromDatetimeLocal(exitLocal) ?? undefined : undefined;
    if (exitIso && new Date(exitIso).getTime() > Date.now() + 5 * 60_000) {
      onToast("زمان خروج نمی‌تواند در آینده باشد", true);
      return;
    }
    setSaving(true);
    try {
      await api.post(`/api/trading/trades/${exitTrade.id}/exits`, {
        exit_price: requiredNumber(exitPrice, "قیمت خروج").value!,
        pct_of_margin_closed: requiredNumber(exitPct, "درصد بستن").value!,
        exit_type: resolveExitType(exitType),
        exit_fee_rate_pct: requiredNumber(exitFeeRate, "کارمزد خروج ٪").value!,
        tracking: resolveSuggestionValue(exitTracking, trackingOptions),
        note: exitNote.trim(),
        ...(exitIso ? { exit_at: exitIso } : {}),
        ...(postTouched ? { post_checkin: postCheckinBody() } : {}),
      });
      haptic("success");
      clearExitDraft();
      onToast(postTouched ? "خروج و چک‌این بعد پوزیشن ثبت شد" : "خروج ثبت شد");
      setHighlightId(exitTrade.id);
      setExitTrade(null);
      resetExitFields();
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت خروج", true);
    } finally {
      setSaving(false);
    }
  }

  function resetExtra() {
    setExtraEmotion(""); setExtraEmotionTags([]); setExtraEnergy(null); setExtraStress(null);
    setExtraConfidence(null); setExtraRuleAdherence(null); setExtraMistakes([]);
    setExtraFollowedChecklist(null); setExtraFollowedPlan(null); setExtraLesson(""); setExtraSelfTalk("");
  }

  async function submitExtraCheckin() {
    if (!checkinTrade) return;
    if (!extraTouched) { onToast("اول دست‌کم یک مورد از چک‌این را انتخاب کن", true); return; }
    setSaving(true);
    try {
      await api.post(`/api/trading/trades/${checkinTrade.id}/checkins`, {
        phase: checkinPhase,
        primary_emotion: resolveSuggestionValue(extraEmotion, mentalOptions),
        emotion_tags: extraEmotionTags,
        energy_level: extraEnergy,
        stress_level: extraStress,
        confidence_level: extraConfidence,
        rule_adherence: extraRuleAdherence,
        followed_checklist: extraFollowedChecklist,
        followed_plan: extraFollowedPlan,
        mistake_tags: extraMistakes,
        lesson_learned: extraLesson.trim(),
        self_talk: extraSelfTalk.trim(),
      });
      haptic("success");
      onToast("چک‌این احساسی ثبت شد");
      setCheckinTrade(null);
      resetExtra();
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت چک‌این", true);
    } finally {
      setSaving(false);
    }
  }

  async function deleteExit(exitId: number) {
    setConfirmDeleteExitId(null);
    setSaving(true);
    try {
      await api.del(`/api/trading/exits/${exitId}`);
      haptic("success");
      onToast("خروج حذف شد و مجموع پوزیشن دوباره حساب شد");
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در حذف خروج", true);
    } finally { setSaving(false); }
  }

  async function submitTransfer() {
    const trParsed = requiredNumber(trAmount, "مبلغ انتقال", { min: 0, allowZero: false });
    if (!trParsed.ok) { onToast(trParsed.error, true); return; }
    setSaving(true);
    try {
      await api.post("/api/trading/transfers", {
        direction: trDirection,
        amount_usdt: trParsed.value!,
        note: trNote.trim(),
      });
      haptic("success");
      clearTransferDraft();
      setTransferOpen(false);
      setTrAmount("");
      setTrNote("");
      onToast("انتقال حساب ثبت شد");
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در ثبت انتقال", true);
    } finally {
      setSaving(false);
    }
  }

  async function submitJournal() {
    if (!jTitle.trim() && !jBody.trim()) { onToast("عنوان یا متن دفترچه را بنویس", true); return; }
    setSaving(true);
    try {
      const payload = {
        kind: jKind, title: jTitle.trim(), body: jBody.trim(),
        symbol: jSymbol.trim().toUpperCase(),
        timeframe: resolveSuggestionValue(jTimeframe.trim(), timeframeOptions),
      };
      if (editingJournal) {
        await api.patch(`/api/trading/journal/${editingJournal.id}`, payload);
        setEditingJournal(null);
        onToast("دفترچه ویرایش شد");
      } else {
        await api.post("/api/trading/journal", payload);
        clearJournalDraft();
        onToast("در دفترچه ثبت شد");
      }
      haptic("success");
      setJTitle(""); setJBody(""); setJSymbol(""); setJTimeframe("");
      await loadJournal();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت دفترچه", true);
    } finally { setSaving(false); }
  }

  function startEditJournal(entry: JournalEntry) {
    setEditingJournal(entry);
    setJKind(entry.kind); setJTitle(entry.title ?? ""); setJBody(entry.body ?? "");
    setJSymbol(entry.symbol ?? ""); setJTimeframe(entry.timeframe ?? "");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function handleExport(mode: "personal" | "external") {
    try {
      await api.downloadCsv(`/api/trading/export?mode=${mode}`, `trades_${mode}.csv`);
      haptic("success");
      onToast(mode === "personal" ? "CSV کامل (با احساسات) دانلود شد" : "CSV تمیز (مناسب کارفرما) دانلود شد");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در دانلود خروجی", true);
    }
  }

  async function deleteTrade(t: Trade) {
    const idx = trades.findIndex((x) => x.id === t.id);
    setConfirmDeleteId(null);
    setTrades((prev) => prev.filter((x) => x.id !== t.id));
    try {
      await api.del(`/api/trading/trades/${t.id}`);
      haptic("success");
      onToast(`پوزیشن ${t.symbol} حذف شد`, false, async () => {
        try {
          await api.post(`/api/restore/trades/${t.id}`);
          onToast("پوزیشن بازگردانده شد");
          await load();
        } catch (err) {
          onToast(err instanceof Error ? err.message : "بازگردانی ناموفق بود", true);
        }
      });
      void load();
    } catch (err) {
      setTrades((prev) => {
        const next = [...prev];
        next.splice(Math.max(0, idx), 0, t);
        return next;
      });
      onToast(err instanceof Error ? err.message : "خطا در حذف پوزیشن", true);
    }
  }

  async function deleteJournalEntry(entry: JournalEntry) {
    const idx = journal.findIndex((x) => x.id === entry.id);
    setJournal((prev) => prev.filter((x) => x.id !== entry.id));
    try {
      await api.del(`/api/trading/journal/${entry.id}`);
      onToast("از دفترچه حذف شد", false, async () => {
        try {
          await api.post(`/api/restore/journal/${entry.id}`);
          onToast("به دفترچه برگشت");
          await loadJournal();
        } catch (err) {
          onToast(err instanceof Error ? err.message : "بازگردانی ناموفق بود", true);
        }
      });
    } catch (err) {
      setJournal((prev) => {
        const next = [...prev];
        next.splice(Math.max(0, idx), 0, entry);
        return next;
      });
      onToast(err instanceof Error ? err.message : "خطا در حذف از دفترچه", true);
    }
  }

  const entryIsoPreview = entryLocal ? fromDatetimeLocal(entryLocal) ?? undefined : undefined;
  const errBanner = (key: string) =>
    loadErrs[key] ? (
      <div className="glass p-3.5 text-xs text-rose-200 flex items-center justify-between gap-2">
        <span>{loadErrs[key]}</span>
        <button type="button" className="min-h-11 px-4 rounded-xl bg-rose-600 text-white font-bold shrink-0"
          onClick={() => { setLoading(true); load(); }}>تلاش دوباره</button>
      </div>
    ) : null;

  const followedBtn = (label: string, value: boolean | null, set: (v: boolean | null) => void) => (
    <button type="button"
      onClick={() => set(value === null ? true : value ? false : null)}
      aria-label={`${label}: ${value === null ? "ثبت نشده" : value ? "بله" : "نه"}`}
      className={`flex-1 min-h-11 px-2 rounded-xl border text-xs font-medium ${
        value === true
          ? "bg-emerald-600/20 border-emerald-500 text-emerald-200"
          : value === false
            ? "bg-rose-600/20 border-rose-500 text-rose-200"
            : "bg-zinc-950 border-zinc-800 text-zinc-400"
      }`}>
      {label}: {value === null ? "—" : value ? "✓ بله" : "✗ نه"}
    </button>
  );

  const checklistCard = (
    <div className="card p-4 space-y-2.5">
      <button type="button" onClick={() => setShowChecklist(!showChecklist)}
        className="w-full min-h-11 flex items-center justify-between text-sm font-semibold text-zinc-200"
        aria-expanded={showChecklist}>
        <span className="inline-flex items-center gap-1.5">
          <CheckSquare className="w-4 h-4 text-sky-400" /> چک‌لیست قبل از ورود
          <span className="text-[11px] text-zinc-400">
            ({checkItems.filter((i) => checklist[i.value]).length}/{checkItems.length})
          </span>
        </span>
        <ChevronDown className={`w-4 h-4 transition-transform ${showChecklist ? "rotate-180" : ""}`} />
      </button>
      {showChecklist && (
        checkItems.length === 0 ? (
          <p className="text-xs text-zinc-400">چک‌لیستی تعریف نشده؛ از «تنظیمات این بخش» اضافه کن.</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {checkItems.map((item) => {
              const checked = Boolean(checklist[item.value]);
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={checked}
                  onClick={() => setChecklist((prev) => ({ ...prev, [item.value]: !prev[item.value] }))}
                  className={`min-h-11 px-3.5 rounded-xl text-xs border transition ${
                    checked ? "bg-sky-600/25 border-sky-500 text-sky-200" : "bg-zinc-950 border-zinc-800 text-zinc-400"
                  }`}
                >
                  {checked ? "✓ " : ""}{item.label}
                </button>
              );
            })}
          </div>
        )
      )}
    </div>
  );

  const suggestionField = (label: string, node: React.ReactNode) => (
    <div className="space-y-1">
      <div className="text-[11px] text-zinc-400">{label}</div>
      {node}
    </div>
  );
  // The 6 configurable fields, rendered below in tradingFieldOrder.
  const tradingFields: Record<TradingFieldKey, React.ReactNode> = {
    market: suggestionField("بازار", (
      <SuggestionInput ariaLabel="بازار" placeholder="crypto / کریپتو، فارکس..."
        value={marketType} onChange={(v) => {
          setMarketType(v);
          const m = (v.trim() ? resolveSuggestionValue(v, MARKET_TYPES, "") : "") as MarketType | "";
          if (m && symbol.trim() && !symbolsForMarket(m, vars.symbol ?? []).some((x) => x.value === symbol.trim().toUpperCase()))
            setSymbol("");
        }}
        suggestions={MARKET_TYPES.map((m) => ({ value: m.value, label: m.label }))} />
    )),
    symbol: suggestionField("نماد", (
      <SuggestionInput ariaLabel="نماد" placeholder={resolvedMarket === "commodity" ? "XAUUSD / XAGUSD / HG" : resolvedMarket === "forex" ? "EURUSD / GBPUSD" : resolvedMarket === "stock" ? "AAPL / NVDA" : "BTCUSDT / ETHUSDT"}
        value={symbol} onChange={setSymbol} suggestions={symbolOptions} />
    )),
    exchange: suggestionField("صرافی", (
      <SuggestionInput ariaLabel="صرافی" placeholder="Toobit..."
        value={exchange} onChange={setExchange} suggestions={exchangeOptions} />
    )),
    strategy: suggestionField("استراتژی", (
      <SuggestionInput ariaLabel="استراتژی" placeholder="pullback..."
        value={strategy} onChange={setStrategy} suggestions={strategyOptions} />
    )),
    order_type: suggestionField("نوع سفارش", (
      <SuggestionInput ariaLabel="نوع سفارش" placeholder="Limit / Market / Stop"
        value={orderType} onChange={setOrderType}
        suggestions={ORDER_TYPES.map((o) => ({ value: o.value, label: o.label }))} />
    )),
    timeframe: suggestionField("تایم‌فریم", (
      <SuggestionInput ariaLabel="تایم‌فریم" placeholder="1h / 15m / 4h"
        value={timeframe} onChange={setTimeframe} suggestions={timeframeOptions} />
    )),
  };
  // Journal title suggestions: previous titles + a kind/symbol template
  // (e.g. «سناریو BTCUSDT»), deduplicated.
  const journalTitleSuggestions = Array.from(new Set([
    ...(jSymbol.trim() ? [`${journalKindLabel(jKind)} ${jSymbol.trim().toUpperCase()}`] : []),
    ...journal.map((x) => x.title.trim()).filter(Boolean),
  ])).map((t) => ({ value: t, label: t }));

  // V1.2.3: main view shows today's notebook entries; older ones fold away.
  const todayStr = toLocalDateString();
  const journalEntryDate = (x: JournalEntry) =>
    x.local_date ?? (x.timestamp ? toLocalDateString(x.timestamp) : "");
  const todayJournal = journal.filter((x) => journalEntryDate(x) === todayStr);
  const olderJournal = journal.filter((x) => journalEntryDate(x) !== todayStr);
  const journalEntryCard = (x: JournalEntry) => (
            <div key={x.id} className="bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <b>{x.title || journalKindLabel(x.kind)}</b>
                  <span className="text-zinc-400"> • {journalKindLabel(x.kind)}{x.symbol ? ` • ${x.symbol}` : ""}{x.timeframe ? ` • ${x.timeframe}` : ""} • {x.timestamp ? dtLabel(x.timestamp) : dateOnlyLabel(x.local_date)}</span>
                </div>
                <span className="flex shrink-0 gap-1.5">
                <button type="button" onClick={() => startEditJournal(x)} aria-label="ویرایش دفترچه"
                  className="min-w-11 min-h-11 px-2 rounded-xl bg-indigo-600/20 border border-indigo-500/40 text-indigo-200 inline-flex items-center justify-center gap-1 text-[11px] font-semibold">
                  <Pencil className="w-4 h-4" /> ویرایش
                </button>
                <button type="button" onClick={() => deleteJournalEntry(x)} aria-label="حذف از دفترچه"
                  className="shrink-0 min-w-11 min-h-11 px-2 rounded-xl bg-rose-600/15 border border-rose-500/40 text-rose-300 inline-flex items-center justify-center gap-1 text-[11px] font-semibold">
                  <Trash2 className="w-4 h-4" /> حذف
                </button>
                </span>
              </div>
              {x.body && <div className="text-zinc-400 mt-1 whitespace-pre-wrap leading-6">{x.body}</div>}
            </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between"><h2 className="text-base font-extrabold">📈 ترید</h2>
      <SectionSettings title="ترید" onToast={onToast} groups={[{title:"نمادهای کریپتو",source:"trade",kind:"symbol",id:"symbol-crypto",metaMarket:"crypto",hint:"مثل BTCUSDT"},{title:"نمادهای کامودیتی",source:"trade",kind:"symbol",id:"symbol-commodity",metaMarket:"commodity",hint:"مثل XAUUSD"},{title:"نمادهای فارکس",source:"trade",kind:"symbol",id:"symbol-forex",metaMarket:"forex",hint:"مثل EURUSD"},{title:"نمادهای سهام",source:"trade",kind:"symbol",id:"symbol-stock",metaMarket:"stock",hint:"مثل AAPL"},{title:"نمادهای شاخص",source:"trade",kind:"symbol",id:"symbol-index",metaMarket:"index",hint:"مثل NAS100"},{title:"نمادهای سایر",source:"trade",kind:"symbol",id:"symbol-other",metaMarket:"other",hint:"نماد سفارشی"},{title:"صرافی‌ها",source:"trade",kind:"exchange"},{title:"تایم‌فریم‌ها",source:"trade",kind:"timeframe",hint:"مثل 15m یا 4h"},{title:"استراتژی‌ها",source:"trade",kind:"strategy"},{title:"حالت‌های ذهنی",source:"trade",kind:"mental_state"},{title:"اشتباه‌ها",source:"trade",kind:"mistake"},{title:"چک‌لیست قبل ترید",source:"trade",kind:"check_item"},{title:"نوع خروج / Tracking",source:"trade",kind:"tracking"}]} defaults={[{key:"default_leverage",label:"اهرم پیش‌فرض"},{key:"default_rr",label:"R:R پیش‌فرض"}]} tradingAccount onChanged={() => { void load(); }} /></div>
    <div className="space-y-4">
      {/* Account Summary Strip */}
      <div className="card p-3.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-[11px] text-zinc-400">موجودی فعلی (USDT)</div>
            <div dir="ltr" className="text-xl font-bold tabular-nums text-white text-right">
              {stats ? formatNum(stats.account.current_balance_usdt, 2) : "—"} <span className="text-xs text-zinc-400">USDT</span>
            </div>
          </div>
          <div className="text-left">
            <div className="text-[11px] text-zinc-400">Realized PnL</div>
            <div
              dir="ltr"
              className={`text-sm font-bold tabular-nums ${
                (stats?.account.realized_pnl_usdt ?? 0) >= 0 ? "text-emerald-400" : "text-rose-400"
              }`}
            >
              {stats
                ? `${stats.account.realized_pnl_usdt >= 0 ? "+" : ""}${formatNum(stats.account.realized_pnl_usdt, 2)}`
                : "—"}
            </div>
          </div>
        </div>
      </div>
      {errBanner("stats")}
      {errBanner("vars")}

      {/* Sub-navigation */}
      <div className="grid grid-cols-3 gap-1.5 card p-1.5">
        <button type="button" onClick={() => goJournal(true)} className={`min-h-11 rounded-xl text-xs font-medium ${subView === "journal" ? "bg-indigo-600 text-white" : "text-zinc-400"}`}>
          ژورنال ({trades.length})
        </button>
        <button type="button" onClick={goNew} className={`min-h-11 rounded-xl text-xs font-medium flex items-center justify-center gap-1 ${subView === "new" ? "bg-emerald-600 text-white" : "text-zinc-400"}`}>
          <Plus className="w-4 h-4" /> پوزیشن جدید
        </button>
        <button type="button" onClick={goCalc} className={`min-h-11 rounded-xl text-xs font-medium flex items-center justify-center gap-1 ${subView === "calc" ? "bg-sky-600 text-white" : "text-zinc-400"}`}>
          <Calculator className="w-4 h-4" /> ماشین‌حساب
        </button>
      </div>

      {/* Dual Export + Transfer: tools, folded away from the main view */}
      {subView === "journal" && (
      <Fold title="ابزارها و حساب" hint="خروجی CSV و واریز/برداشت">
      <div className="grid grid-cols-3 gap-1.5">
        <button type="button" onClick={() => handleExport("personal")} className="card min-h-11 py-2 px-2 text-[11px] font-medium text-indigo-300 flex items-center justify-center gap-1">
          <Download className="w-4 h-4" /> CSV کامل (احساسات)
        </button>
        <button type="button" onClick={() => handleExport("external")} className="card min-h-11 py-2 px-2 text-[11px] font-medium text-emerald-300 flex items-center justify-center gap-1">
          <Download className="w-4 h-4" /> CSV تمیز (کارفرما)
        </button>
        <button type="button" onClick={() => setTransferOpen(true)} className="card min-h-11 py-2 px-2 text-[11px] font-medium text-zinc-300 flex items-center justify-center gap-1">
          <ArrowLeftRight className="w-4 h-4" /> واریز/برداشت
        </button>
      </div>
      </Fold>
      )}

      {subView === "calc" && (
        <div className="card p-4">
          <SectionTitle>ماشین‌حساب حجم پوزیشن</SectionTitle>
          <PositionCalculator
            defaultBalance={stats?.account.current_balance_usdt}
            defaultFeePct={stats?.account.default_fee_rate_pct}
            defaultRiskPct={stats?.account.default_risk_pct}
            defaultLeverage={calcDefaults.leverage}
            defaultRr={calcDefaults.rr}
            onApply={(v) => {
              setSide(v.side);
              setEntryPrice(String(v.entry));
              setSlPrice(String(v.stopLoss));
              setTpPrice(String(Math.round(v.takeProfit * 1e6) / 1e6));
              setMarginUsdt(String(Math.round(v.marginUsdt * 100) / 100));
              setLeverage(String(v.leverage));
              marginManualRef.current = true;
              onToast("مقادیر ماشین‌حساب در فرم پوزیشن جدید نشست");
              goNew();
            }}
          />
        </div>
      )}

      {subView === "new" && (
        <form onSubmit={submitPosition} className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-extrabold">
              {editingTrade ? `ویرایش پوزیشن #${editingTrade.trade_number ?? editingTrade.id} (${editingTrade.symbol})` : "پوزیشن جدید"}
            </h3>
            {formDirty && !editingTrade && <span className="text-[11px] text-zinc-400">پیش‌نویس خودکار ذخیره می‌شود</span>}
          </div>

          {!editingTrade && (
            <div className="grid grid-cols-2 gap-1.5 card p-1.5" role="tablist" aria-label="مراحل فرم پوزیشن">
              <button type="button" role="tab" aria-selected={step === 1} onClick={() => setStep(1)}
                className={`min-h-11 rounded-xl text-xs font-bold ${step === 1 ? "bg-emerald-600 text-white" : "text-zinc-400"}`}>
                ۱) مشخصات پوزیشن
              </button>
              <button type="button" role="tab" aria-selected={step === 2}
                onClick={() => { if (validatePosition()) setStep(2); }}
                className={`min-h-11 rounded-xl text-xs font-bold ${step === 2 ? "bg-indigo-600 text-white" : "text-zinc-400"}`}>
                ۲) چک‌لیست و احساسات
              </button>
            </div>
          )}

          {(editingTrade || step === 1) && (
            <div className="card p-4 space-y-3">
              <SectionTitle>مشخصات پوزیشن</SectionTitle>

              {/* Auto timestamp line (live) + optional past entry time */}
              <div className="glass-row rounded-2xl p-3 space-y-2">
                <div className="flex items-start gap-2 text-xs leading-6">
                  <Clock className="w-4 h-4 mt-1 shrink-0 text-sky-300" />
                  <span>
                    {entryIsoPreview ? (
                      <>زمان ورود انتخابی: <b>{formatDateFullGregorian(entryIsoPreview)}</b> • ساعت <b className="tabular-nums">{formatTime(entryIsoPreview)}</b> <span className="text-zinc-400">({timezoneLabel(tz)})</span></>
                    ) : (
                      <>ثبت خودکار هنگام ارسال: <LiveClock intervalMs={1000}>{(now) => (
                        <><b>{formatDateFullGregorian(now.toISOString())}</b> • ساعت <b className="tabular-nums">{formatTime(now.toISOString())}</b></>
                      )}</LiveClock> <span className="text-zinc-400">({timezoneLabel(tz)})</span></>
                    )}
                  </span>
                </div>
                <button type="button" onClick={() => setShowPastTime(!showPastTime)} aria-expanded={showPastTime}
                  className="min-h-11 px-3 rounded-xl border border-zinc-700 text-xs font-medium text-zinc-300 inline-flex items-center gap-1">
                  {editingTrade ? "تغییر زمان ورود" : "ثبت با زمان گذشته (اختیاری)"}
                  <ChevronDown className={`w-4 h-4 transition-transform ${showPastTime ? "rotate-180" : ""}`} />
                </button>
                {showPastTime && (
                  <div className="flex items-end gap-2">
                    <label className="flex-1 text-[11px] text-zinc-400">تاریخ و ساعت ورود
                      <input dir="ltr" type="datetime-local" className="input-base mt-1 min-h-11 tabular-nums"
                        value={entryLocal} onChange={(e) => setEntryLocal(e.target.value)} />
                    </label>
                    {entryLocal && !editingTrade && (
                      <button type="button" onClick={() => setEntryLocal("")}
                        className="min-h-11 px-3 rounded-xl bg-zinc-800 text-xs text-zinc-300">الان</button>
                    )}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2" role="group" aria-label="جهت پوزیشن">
                {(["LONG", "SHORT"] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={side === s}
                    onClick={() => setSide(s)}
                    className={`min-h-11 rounded-xl text-xs font-bold border ${
                      side === s
                        ? s === "LONG"
                          ? "bg-emerald-600/20 border-emerald-500 text-emerald-300"
                          : "bg-rose-600/20 border-rose-500 text-rose-300"
                        : "bg-zinc-950 border-zinc-800 text-zinc-400"
                    }`}
                  >
                    {s}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-2">
                {tradingFieldOrder.map((k) => (
                  <React.Fragment key={k}>{tradingFields[k]}</React.Fragment>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="text-[11px] text-zinc-400">قیمت ورود (Entry Price)
                  <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" value={entryPrice} onChange={(e) => setEntryPrice(normalizeNumericText(e.target.value))} />
                </label>
                <label className="text-[11px] text-zinc-400">مارجین (Margin USDT) — خودکار از ریسک
                  <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" value={marginUsdt} onChange={(e) => { marginManualRef.current = true; setMarginUsdt(normalizeNumericText(e.target.value)); }} />
                </label>
                <label className="text-[11px] text-zinc-400">حد ضرر (Stop Loss)
                  <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" value={slPrice} onChange={(e) => setSlPrice(normalizeNumericText(e.target.value))} />
                </label>
                <label className="text-[11px] text-zinc-400">حد سود (Take Profit)
                  <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" value={tpPrice} onChange={(e) => setTpPrice(normalizeNumericText(e.target.value))} />
                </label>
                <label className="text-[11px] text-zinc-400">اهرم (Leverage)
                  <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" value={leverage} onChange={(e) => setLeverage(normalizeNumericText(e.target.value))} />
                </label>
                <label className="text-[11px] text-zinc-400">کارمزد ورود (Entry Fee %)
                  <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" value={feeRate} onChange={(e) => setFeeRate(normalizeNumericText(e.target.value))} />
                </label>
                <label className="text-[11px] text-zinc-400">درصد ریسک (Risk % از موجودی)
                  <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" value={riskPct} onChange={(e) => { marginManualRef.current = false; setRiskPct(normalizeNumericText(e.target.value)); }} />
                </label>
              </div>

              {/* Risk sizing result + formulas (phase 14) */}
              <div className="glass-row rounded-2xl p-3 space-y-2 text-xs leading-6">
                <div className="font-bold">محاسبه حجم از ریسک</div>
                {riskCalc ? (<>
                  <div className="grid grid-cols-2 gap-2">
                    <div>موجودی مبنا<div dir="ltr" className="font-bold tabular-nums text-right">{formatNum(stats?.account.current_balance_usdt ?? 0, 2)} USDT</div></div>
                    <div>ریسک دلاری<div dir="ltr" className="font-bold tabular-nums text-rose-300 text-right">{formatNum(riskCalc.riskUsd, 2)} USDT</div></div>
                    <div>حجم (Qty)<div dir="ltr" className="font-bold tabular-nums text-right">{formatNum(riskCalc.qty, 6)}</div></div>
                    <div>حجم سرمایه درگیر (ارزش سفارش)<div dir="ltr" className="font-bold tabular-nums text-right">{formatNum(riskCalc.orderValueUsdt, 2)} USDT</div></div>
                    <div>مارجین لازم<div dir="ltr" className="font-bold tabular-nums text-indigo-300 text-right">{formatNum(riskCalc.marginUsdt, 2)} USDT ({formatNum(riskCalc.marginPctOfBalance, 1)}٪ حساب)</div></div>
                    <div>فاصله SL<div dir="ltr" className="font-bold tabular-nums text-right">{formatNum(riskCalc.slDistancePct, 2)}%</div></div>
                    <div>کارمزد ورود + خروج در SL<div dir="ltr" className="tabular-nums text-right">{formatNum(riskCalc.estEntryFeeUsdt, 2)} + {formatNum(riskCalc.estExitFeeAtSlUsdt, 2)} USDT</div></div>
                    <div>ضرر کل در SL (با کارمزد)<div dir="ltr" className="font-bold tabular-nums text-rose-300 text-right">-{formatNum(riskCalc.estLossAtSlUsdt, 2)} USDT</div></div>
                  </div>
                  {marginManualRef.current && (
                    <button type="button" onClick={() => { marginManualRef.current = false; setMarginUsdt(String(Math.round(riskCalc.marginUsdt * 100) / 100)); }}
                      className="min-h-11 px-3 rounded-xl bg-indigo-600/25 border border-indigo-500/50 text-indigo-200 text-xs font-bold">
                      برگرداندن مارجین به مقدار خودکار ({formatNum(riskCalc.marginUsdt, 2)})
                    </button>
                  )}
                </>) : (
                  <p className="text-zinc-400">قیمت ورود، حد ضرر، درصد ریسک، اهرم و کارمزد را وارد کن تا مارجین و حجم خودکار حساب شود. پیش‌فرض ریسک و اهرم و کارمزد از ⚙ تنظیمات ترید قابل تغییر است.</p>
                )}
                <p dir="ltr" className="text-[11px] text-zinc-500 text-left leading-5">
                  risk$ = balance × risk% · qty = risk$ ÷ (|entry−SL| + entry×fee + SL×fee) · orderValue = qty × entry · margin = orderValue ÷ leverage
                </p>
              </div>

              <button type="button" onClick={() => setShowOptional(!showOptional)} aria-expanded={showOptional}
                className="min-h-11 px-3 rounded-xl border border-zinc-700 text-xs font-medium text-zinc-300 inline-flex items-center gap-1">
                فیلدهای اختیاری (تگ، اسکرین‌شات)
                <ChevronDown className={`w-4 h-4 transition-transform ${showOptional ? "rotate-180" : ""}`} />
              </button>
              {showOptional && (
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-[11px] text-zinc-400">تگ
                    <input className="input-base mt-1 min-h-11 text-xs" placeholder="اختیاری" value={tag} onChange={(e) => setTag(e.target.value)} />
                  </label>
                  <label className="text-[11px] text-zinc-400">لینک اسکرین‌شات
                    <input dir="ltr" className="input-base mt-1 min-h-11 text-xs" placeholder="https://…" value={screenshot} onChange={(e) => setScreenshot(e.target.value)} />
                  </label>
                </div>
              )}
            </div>
          )}

          {editingTrade && checklistCard}
          {editingTrade && (
            <div className="card p-4 space-y-2">
              <label className="block text-[11px] text-zinc-400">یادداشت فنی (Memo)
                <textarea className="input-base mt-1 text-xs min-h-16" placeholder="یادداشت فنی پوزیشن" value={memo} onChange={(e) => setMemo(e.target.value)} />
              </label>
              <p className="text-[11px] text-zinc-400">چک‌این‌های احساسی از دکمه «چک‌این احساسی» روی کارت پوزیشن ویرایش/اضافه می‌شوند.</p>
            </div>
          )}

          {!editingTrade && step === 2 && (
            <>
              {checklistCard}
              <div className="card p-4 space-y-3">
                <SectionTitle>
                  <span className="inline-flex items-center gap-1.5"><Brain className="w-4 h-4 text-indigo-400" /> احساسات و روان قبل ورود (شخصی)</span>
                </SectionTitle>
                <p className="text-[11px] text-zinc-400 leading-5">
                  امتیازها پیش‌فرض ندارند؛ هرچه را انتخاب نکنی «ثبت‌نشده» می‌ماند، نه عدد ساختگی.
                  اگر هیچ‌کدام را پر نکنی، چک‌این اصلاً ارسال نمی‌شود.
                </p>
                <div className="space-y-1">
                  <div className="text-[11px] text-zinc-400">حالت اصلی</div>
                  <SuggestionInput ariaLabel="حالت اصلی قبل ورود" placeholder="آرام، متمرکز، FOMO... یا خودت تایپ کن"
                    value={prePrimaryEmotion} onChange={setPrePrimaryEmotion} suggestions={mentalOptions} />
                </div>
                <div className="space-y-1.5">
                  <div className="text-[11px] text-zinc-400">برچسب‌های احساسی</div>
                  <ChipMultiSelect justify="between"
                    options={mentalOptions}
                    selected={preEmotionTags}
                    onToggle={(v) => setPreEmotionTags((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]))}
                  />
                </div>
                <ScorePicker label="انرژی" value={preEnergy} onChange={setPreEnergy} onClear={() => setPreEnergy(null)} color="emerald" />
                <ScorePicker label="استرس" value={preStress} onChange={setPreStress} onClear={() => setPreStress(null)} color="rose" />
                <ScorePicker label="اعتمادبه‌نفس به ستاپ" value={preConfidence} onChange={setPreConfidence} onClear={() => setPreConfidence(null)} color="indigo" />
                <ScorePicker label="تمرکز" value={preFocus} onChange={setPreFocus} onClear={() => setPreFocus(null)} color="sky" />
                <ScorePicker label="وسوسه FOMO / عجله" value={preFomo} onChange={setPreFomo} onClear={() => setPreFomo(null)} color="amber" />
                <label className="block text-[11px] text-zinc-400">وضعیت جسمی
                  <input className="input-base mt-1 min-h-11 text-xs" placeholder="خواب، گرسنگی، خستگی..." value={preBodyNote} onChange={(e) => setPreBodyNote(e.target.value)} />
                </label>
                <label className="block text-[11px] text-zinc-400">گفت‌وگوی درونی قبل ورود
                  <textarea className="input-base mt-1 text-xs min-h-16" placeholder="چرا این پوزیشن رو می‌گیرم؟" value={preSelfTalk} onChange={(e) => setPreSelfTalk(e.target.value)} />
                </label>
                <label className="block text-[11px] text-zinc-400">یادداشت فنی (Memo)
                  <textarea className="input-base mt-1 text-xs min-h-14" placeholder="یادداشت فنی" value={memo} onChange={(e) => setMemo(e.target.value)} />
                </label>
              </div>
            </>
          )}

          {/* Sticky action bar: always reachable, above the bottom nav */}
          <div className="sticky z-30 glass p-2 flex gap-2"
            style={{ bottom: "calc(5.25rem + env(safe-area-inset-bottom))" }}>
            {editingTrade ? (
              <>
                <button type="button" onClick={cancelEdit}
                  className="min-h-11 px-4 rounded-xl bg-zinc-800 text-zinc-200 text-xs font-bold">انصراف</button>
                <div className="flex-1">
                  <SubmitButton type="submit" variant="success" loading={saving}>ذخیره ویرایش پوزیشن</SubmitButton>
                </div>
              </>
            ) : step === 1 ? (
              <>
                <button type="button" onClick={() => goJournal(true)}
                  className="min-h-11 px-4 rounded-xl bg-zinc-800 text-zinc-200 text-xs font-bold">بازگشت</button>
                <button type="button" onClick={() => { if (validatePosition()) { setStep(2); scrollTop(); } }}
                  className="flex-1 min-h-11 rounded-xl bg-indigo-600 text-white text-sm font-bold">
                  ادامه: چک‌لیست و احساسات
                </button>
              </>
            ) : (
              <>
                <button type="button" onClick={() => { setStep(1); scrollTop(); }}
                  className="min-h-11 px-4 rounded-xl bg-zinc-800 text-zinc-200 text-xs font-bold">مرحله قبل</button>
                <div className="flex-1">
                  <SubmitButton type="submit" variant="success" loading={saving}>
                    ثبت پوزیشن + چک‌این قبل ورود
                  </SubmitButton>
                </div>
              </>
            )}
          </div>
        </form>
      )}

      {subView === "journal" && (
        <div className="space-y-2.5">
          <div className="card p-4 space-y-2.5"><SectionTitle>دفترچه امروز: تحلیل، سناریو، روز بدون پوزیشن</SectionTitle>
          <p className="text-[11px] text-zinc-400">ریسک ثابت فعلی: {stats?.account.default_risk_pct ?? 1}٪ — از ⚙ تنظیمات عوضش کن. خروج پله‌ای از دکمه خروج هر پوزیشن با درصد بسته‌شدن ثبت می‌شود.</p>
          {errBanner("journal")}
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="نوع ثبت دفترچه">
            {JOURNAL_KINDS.map(([k, l]) => (
              <button key={k} type="button" aria-pressed={jKind === k} onClick={() => setJKind(k)}
                className={`min-h-11 px-3.5 rounded-full text-xs border ${jKind === k ? "bg-indigo-600 text-white" : "border-zinc-800 text-zinc-300"}`}>{l}</button>
            ))}
          </div>
          <div className="space-y-1">
            <div className="text-[11px] text-zinc-400">عنوان</div>
            <SuggestionInput ariaLabel="عنوان دفترچه" placeholder="مثلاً تحلیل BTC امروز — عنوان‌های قبلی هنگام تایپ می‌آیند"
              value={jTitle} onChange={setJTitle} suggestions={journalTitleSuggestions} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            {suggestionField("نماد", (
              <SuggestionInput ariaLabel="نماد دفترچه" placeholder="BTCUSDT..."
                value={jSymbol} onChange={setJSymbol} suggestions={allSymbolOptions} />
            ))}
            {suggestionField("تایم‌فریم", (
              <SuggestionInput ariaLabel="تایم‌فریم دفترچه" placeholder="1h / 4h..."
                value={jTimeframe} onChange={setJTimeframe} suggestions={timeframeOptions} />
            ))}
          </div>
          <label className="block text-[11px] text-zinc-400">متن
            <textarea className="input-base mt-1" rows={3} placeholder="تحلیل / سناریو / چرا امروز پوزیشن نگرفتم..." value={jBody} onChange={e => setJBody(e.target.value)} />
          </label>
          <SubmitButton loading={saving} onClick={submitJournal}>{editingJournal ? "ذخیره ویرایش دفترچه" : "ثبت در دفترچه"}</SubmitButton>
          {editingJournal && (
            <button type="button" onClick={() => { setEditingJournal(null); setJTitle(""); setJBody(""); setJSymbol(""); setJTimeframe(""); }}
              className="w-full min-h-11 rounded-xl border border-rose-500/50 text-rose-200 text-xs font-semibold">
              لغو ویرایش دفترچه
            </button>
          )}
          {todayJournal.length === 0 && !editingJournal && (
            <p className="text-[11px] text-zinc-400">امروز هنوز چیزی در دفترچه ننوشته‌ای.</p>
          )}
          {todayJournal.map(journalEntryCard)}
          {(olderJournal.length > 0 || journalHasMore) && (
            <Fold title={`نوشته‌های قبلی دفترچه (${olderJournal.length})`} hint="تحلیل و سناریوهای روزهای قبل">
              {olderJournal.map(journalEntryCard)}
              {journalHasMore && (
                <button type="button" onClick={loadMoreJournal} disabled={loadingMoreJournal}
                  className="w-full min-h-11 rounded-xl border border-zinc-700 text-xs font-bold text-zinc-200 disabled:opacity-50">
                  {loadingMoreJournal ? "در حال بارگذاری..." : "نمایش بیشتر دفترچه"}
                </button>
              )}
            </Fold>
          )}
          </div>

          <SectionTitle>پوزیشن‌های اخیر ({trades.length})</SectionTitle>
          <div className="card p-3 space-y-2">
            <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="فیلتر وضعیت پوزیشن">
              {([["", "همه"], ["open", "باز"], ["closed", "بسته"]] as const).map(([v, l]) => (
                <button key={l} type="button" aria-pressed={filterStatus === v}
                  onClick={() => { setFilterStatus(v); setAppliedFilter((p) => ({ ...p, status: v })); }}
                  className={`min-h-11 rounded-xl text-xs font-semibold border ${filterStatus === v ? "bg-indigo-600 border-indigo-400 text-white" : "border-zinc-800 text-zinc-400"}`}>
                  {l}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[11px] text-zinc-400">بازار
                <select className="input-base mt-1 min-h-11 text-xs" value={filterMarket}
                  onChange={(e) => { setFilterMarket(e.target.value); setAppliedFilter((p) => ({ ...p, market: e.target.value })); }}>
                  <option value="">همه بازارها</option>
                  {MARKET_TYPES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                </select>
              </label>
              <label className="text-[11px] text-zinc-400">نماد دقیق (مثل BTCUSDT)
                <input dir="ltr" className="input-base mt-1 min-h-11 text-xs" placeholder="BTCUSDT"
                  value={filterSymbol} onChange={(e) => setFilterSymbol(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") setAppliedFilter((p) => ({ ...p, symbol: filterSymbol.trim().toUpperCase() })); }} />
              </label>
            </div>
            <div className="flex gap-1.5">
              <button type="button"
                onClick={() => setAppliedFilter({ status: filterStatus, market: filterMarket, symbol: filterSymbol.trim().toUpperCase() })}
                className="flex-1 min-h-11 rounded-xl bg-indigo-600 text-white text-xs font-bold">
                اعمال جستجو
              </button>
              <button type="button"
                onClick={() => { setFilterStatus(""); setFilterMarket(""); setFilterSymbol(""); setAppliedFilter({ status: "", market: "", symbol: "" }); }}
                className="flex-1 min-h-11 rounded-xl border border-zinc-700 text-zinc-200 text-xs font-bold">
                پاک‌کردن فیلترها
              </button>
            </div>
            {(appliedFilter.status || appliedFilter.market || appliedFilter.symbol) && (
              <p className="text-[11px] text-zinc-400">
                فیلتر فعال: {appliedFilter.status === "open" ? "باز" : appliedFilter.status === "closed" ? "بسته" : "همه وضعیت‌ها"}
                {appliedFilter.market ? ` • ${MARKET_TYPES.find((m) => m.value === appliedFilter.market)?.label ?? appliedFilter.market}` : ""}
                {appliedFilter.symbol ? ` • ${appliedFilter.symbol}` : ""}
              </p>
            )}
          </div>
          {errBanner("trades")}
          {loading ? (
            <div className="space-y-2">{[1, 2, 3].map((i) => <div key={i} className="skeleton h-28 rounded-3xl" />)}</div>
          ) : trades.length === 0 ? (
            <div className="card p-6 text-center space-y-3">
              <p className="text-xs text-zinc-400">{(appliedFilter.status || appliedFilter.market || appliedFilter.symbol) ? "با این فیلتر پوزیشنی نیست؛ فیلترها را پاک کن." : "هنوز پوزیشنی ثبت نشده است."}</p>
              <button type="button" onClick={goNew}
                className="min-h-11 px-5 rounded-xl bg-emerald-600 text-white text-sm font-bold inline-flex items-center gap-1.5">
                <Plus className="w-4 h-4" /> پوزیشن جدید
              </button>
            </div>
          ) : (
            <>
            {trades.map((t) => {
              const isOpen = t.status !== "closed";
              const pnlColor =
                t.total_net_pnl_usdt > 0
                  ? "text-emerald-400"
                  : t.total_net_pnl_usdt < 0
                    ? "text-rose-400"
                    : "text-zinc-300";
              return (
                <div key={t.id} className={`card p-3.5 space-y-2 ${highlightId === t.id ? "ring-2 ring-emerald-500/60" : ""}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[11px] text-zinc-400 tabular-nums">#{t.trade_number ?? t.id}</span>
                        <span dir="ltr" className="text-sm font-bold">{t.symbol}</span>
                        <span className={`text-[11px] px-1.5 py-0.5 rounded font-semibold ${t.side === "LONG" ? "bg-emerald-500/20 text-emerald-300" : "bg-rose-500/20 text-rose-300"}`}>
                          {t.side} {t.leverage}x
                        </span>
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">{t.timeframe}</span>
                      </div>
                      <div className="text-[11px] text-zinc-400 mt-1 tabular-nums">
                        ورود: {dtLabel(t.entry_at)} • {t.exchange || "—"} • {t.strategy || "—"} • چک‌لیست {t.checklist_score}% • امتیاز ترید {tradeScore(t) ?? "—"}/۱۰۰
                      </div>
                    </div>
                    <div className="text-left shrink-0">
                      <div dir="ltr" className={`text-sm font-bold tabular-nums ${pnlColor}`}>
                        {t.status === "open" ? "OPEN" : `${t.total_net_pnl_usdt >= 0 ? "+" : ""}${formatNum(t.total_net_pnl_usdt, 2)}$`}
                      </div>
                      <div dir="ltr" className="text-[11px] text-zinc-400 tabular-nums">
                        {t.actual_rr !== null ? `${t.actual_rr}R` : t.planned_rr !== null ? `Plan ${t.planned_rr}R` : ""}
                        {t.closed_pct > 0 && t.closed_pct < 100 ? ` • ${t.closed_pct}%` : ""}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-1 text-[11px] text-zinc-400 bg-zinc-950/60 rounded-xl p-2 tabular-nums" dir="ltr">
                    <div>E: {t.entry_price}</div>
                    <div>SL: {t.stop_loss_price ?? "—"}</div>
                    <div>TP: {t.take_profit_price ?? "—"}</div>
                  </div>

                  <button type="button" aria-expanded={expandedTradeId === t.id}
                    onClick={() => setExpandedTradeId(expandedTradeId === t.id ? null : t.id)}
                    className="w-full min-h-11 rounded-xl border border-zinc-700 text-xs font-semibold text-zinc-200 inline-flex items-center justify-center gap-1">
                    جزئیات پوزیشن (اسکرین‌شات، خروج‌ها، چک‌این‌ها)
                    <ChevronDown className={`w-4 h-4 transition-transform ${expandedTradeId === t.id ? "rotate-180" : ""}`} />
                  </button>
                  {expandedTradeId === t.id && (
                  <div className="space-y-2">
                  {/^https?:\/\//i.test(t.entry_screenshot_url || "") && (
                    <a href={t.entry_screenshot_url} target="_blank" rel="noreferrer"
                      className="block rounded-xl overflow-hidden border border-zinc-800">
                      <img src={t.entry_screenshot_url} alt={`اسکرین‌شات ورود ${t.symbol}`}
                        loading="lazy" className="w-full max-h-44 object-cover" />
                      <span className="block px-2.5 py-1.5 text-[11px] text-sky-300">مشاهده اسکرین‌شات ورود ↗</span>
                    </a>
                  )}
                  {t.exits.length > 0 && (
                    <div className="space-y-1">
                      {t.exits.map((ex) => (
                        <div key={ex.id} className="text-[11px] text-zinc-400 flex items-center justify-between gap-2">
                          <span>خروج {ex.exit_type} • {dtLabel(ex.exit_at)} • {ex.pct_of_margin_closed}%</span>
                          <span className="flex items-center gap-1.5 shrink-0">
                            <span dir="ltr" className={`tabular-nums font-semibold ${ex.net_pnl_usdt >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                              {ex.net_pnl_usdt >= 0 ? "+" : ""}{formatNum(ex.net_pnl_usdt, 2)}$
                            </span>
                            {confirmDeleteExitId === ex.id ? (
                              <>
                                <button type="button" disabled={saving} onClick={() => deleteExit(ex.id)}
                                  className="min-h-11 px-2.5 rounded-lg bg-rose-600 text-white font-bold disabled:opacity-50">حذف قطعی؟</button>
                                <button type="button" onClick={() => setConfirmDeleteExitId(null)}
                                  className="min-h-11 px-2.5 rounded-lg bg-zinc-800 text-zinc-200 font-bold">انصراف</button>
                              </>
                            ) : (
                              <button type="button" onClick={() => setConfirmDeleteExitId(ex.id)}
                                aria-label={`حذف خروج ${ex.exit_type}`}
                                className="min-w-11 min-h-11 px-2 rounded-lg bg-rose-600/15 border border-rose-500/40 text-rose-300 inline-flex items-center justify-center gap-1 font-semibold">
                                <Trash2 className="w-3.5 h-3.5" /> حذف خروج
                              </button>
                            )}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {t.checkins.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {t.checkins.map((c) => (
                        <span key={c.id} className="text-[11px] px-2 py-1 rounded-md bg-indigo-500/15 text-indigo-300 border border-indigo-500/25">
                          {c.phase === "pre_trade" ? "قبل" : c.phase === "in_trade" ? "حین" : "بعد"}: {c.primary_emotion || "—"} • {dtLabel(c.timestamp)}
                        </span>
                      ))}
                    </div>
                  )}

                  {t.duration_minutes !== null && (
                    <div className="text-[11px] text-zinc-400">مدت: {formatDuration(t.duration_minutes)}</div>
                  )}
                  </div>
                  )}

                  {confirmDeleteId === t.id ? (
                    <div className="flex items-center gap-1.5 pt-1">
                      <span className="flex-1 text-xs text-rose-200">پوزیشن {t.symbol} حذف شود؟ (بعدش بازگردانی هم هست)</span>
                      <button type="button" onClick={() => deleteTrade(t)}
                        className="min-h-11 px-4 rounded-xl bg-rose-600 text-white text-xs font-bold">بله، حذف</button>
                      <button type="button" onClick={() => setConfirmDeleteId(null)}
                        className="min-h-11 px-4 rounded-xl bg-zinc-800 text-zinc-200 text-xs font-bold">انصراف</button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {isOpen && (
                        <button
                          type="button"
                          onClick={() => openExit(t)}
                          className="flex-1 min-h-11 rounded-xl bg-emerald-600/20 text-emerald-300 border border-emerald-500/30 text-[11px] font-medium flex items-center justify-center gap-1"
                        >
                          <LogOut className="w-4 h-4" /> ثبت خروج / پله‌ای
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          resetExtra();
                          setCheckinTrade(t);
                          setCheckinPhase(isOpen ? "in_trade" : "post_trade");
                        }}
                        className="flex-1 min-h-11 rounded-xl bg-indigo-600/20 text-indigo-300 border border-indigo-500/30 text-[11px] font-medium flex items-center justify-center gap-1"
                      >
                        <Brain className="w-4 h-4" /> چک‌این احساسی
                      </button>
                      <button
                        type="button"
                        onClick={() => startEdit(t)}
                        className="min-h-11 px-3 rounded-xl bg-zinc-800/80 text-zinc-200 text-[11px] font-medium flex items-center justify-center gap-1"
                      >
                        <Pencil className="w-4 h-4" /> ویرایش
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(t.id)}
                        className="min-h-11 px-3 rounded-xl bg-rose-600/15 border border-rose-500/40 text-rose-300 text-[11px] font-medium flex items-center justify-center gap-1"
                        aria-label={`حذف پوزیشن ${t.symbol}`}
                      >
                        <Trash2 className="w-4 h-4" /> حذف
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
            {hasMoreTrades && (
              <button type="button" onClick={loadMoreTrades} disabled={loadingMore}
                className="w-full min-h-11 rounded-xl border border-zinc-700 text-xs font-bold text-zinc-200 disabled:opacity-50">
                {loadingMore ? "در حال بارگذاری..." : "نمایش پوزیشن‌های قدیمی‌تر"}
              </button>
            )}
            </>
          )}

          {/* Analysis lives in folded report sections, not the main view.
              Components are preserved unchanged; they mount on first open. */}
          <Fold title="تحلیل و گزارش‌ها" hint="عملکرد، منحنی موجودی، تفکیک‌ها و مرور هفتگی">
            <div className="grid grid-cols-4 gap-1.5 text-center text-[11px]">
              <div><div className="text-zinc-400">Win Rate</div><div dir="ltr" className="font-semibold tabular-nums">{stats?.stats.win_rate_pct ?? 0}%</div></div>
              <div><div className="text-zinc-400">PF</div><div dir="ltr" className="font-semibold tabular-nums">{stats?.stats.profit_factor ?? "—"}</div></div>
              <div><div className="text-zinc-400">Avg R</div><div dir="ltr" className="font-semibold tabular-nums">{stats?.stats.avg_rr ?? "—"}</div></div>
              <div><div className="text-zinc-400">DD%</div><div dir="ltr" className="font-semibold tabular-nums text-rose-300">{stats?.stats.max_drawdown_pct ?? 0}%</div></div>
            </div>
            <TradingInsights trades={trades} stats={stats} onToast={onToast} onChanged={load} />
          </Fold>
          <Fold title="ژورنال پیشرفته: بک‌تست، استراتژی و ریسک" hint="تحلیل عمیق، سقف‌های ریسک، استراتژی/ستاپ و ورود CSV">
            <TradingJournalPanel onToast={onToast} />
          </Fold>
        </div>
      )}

      {/* Exit + Post-Position Psychology Sheet */}
      <BottomSheet
        open={Boolean(exitTrade)}
        title={`خروج پوزیشن #${exitTrade?.trade_number ?? ""} (${exitTrade?.symbol ?? ""})`}
        onClose={() => setExitTrade(null)}
      >
        <div className="grid grid-cols-2 gap-2">
          <label className="text-[11px] text-zinc-400">قیمت خروج (Exit Price)
            <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" value={exitPrice} onChange={(e) => setExitPrice(normalizeNumericText(e.target.value))} />
          </label>
          <label className="text-[11px] text-zinc-400">درصد خروج از مارجین (%)
            <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" value={exitPct} onChange={(e) => setExitPct(normalizeNumericText(e.target.value))} />
          </label>
          {suggestionField("نوع خروج", (
            <SuggestionInput ariaLabel="نوع خروج" placeholder="TP / SL / BE..."
              value={exitType} onChange={setExitType}
              suggestions={EXIT_TYPES.map((o) => ({ value: o.value, label: o.label }))} />
          ))}
          {suggestionField("Tracking", (
            <SuggestionInput ariaLabel="Tracking" placeholder="hit_tp..."
              value={exitTracking} onChange={setExitTracking} suggestions={trackingOptions} />
          ))}
        </div>
        <label className="block text-[11px] text-zinc-400">کارمزد خروج (Exit Fee %)
          <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 text-xs tabular-nums" value={exitFeeRate} onChange={(e) => setExitFeeRate(normalizeNumericText(e.target.value))} />
        </label>
        <button type="button" onClick={() => setShowExitPastTime(!showExitPastTime)} aria-expanded={showExitPastTime}
          className="min-h-11 px-3 rounded-xl border border-zinc-700 text-xs font-medium text-zinc-300 inline-flex items-center gap-1">
          زمان خروج گذشته (اختیاری)
          <ChevronDown className={`w-4 h-4 transition-transform ${showExitPastTime ? "rotate-180" : ""}`} />
        </button>
        {showExitPastTime && (
          <label className="block text-[11px] text-zinc-400">تاریخ و ساعت خروج
            <input dir="ltr" type="datetime-local" className="input-base mt-1 min-h-11 tabular-nums"
              value={exitLocal} onChange={(e) => setExitLocal(e.target.value)} />
          </label>
        )}
        <label className="block text-[11px] text-zinc-400">یادداشت خروج
          <input className="input-base mt-1 min-h-11 text-xs" placeholder="اختیاری" value={exitNote} onChange={(e) => setExitNote(e.target.value)} />
        </label>

        <div className="pt-2 border-t border-zinc-800 space-y-2.5">
          <div className="text-xs font-semibold text-indigo-300">چک‌این احساسی و انضباط بعد پوزیشن</div>
          <p className="text-[11px] text-zinc-400">بدون پیش‌فرض ساختگی؛ پرنکردن یعنی چک‌این ارسال نمی‌شود.</p>
          <div className="space-y-1">
            <div className="text-[11px] text-zinc-400">حس اصلی</div>
            <SuggestionInput ariaLabel="حس اصلی" placeholder="آرام، پشیمان، مطمئن... یا خودت تایپ کن"
              value={postEmotion} onChange={setPostEmotion} suggestions={mentalOptions} />
          </div>
          <div className="space-y-1.5">
            <div className="text-[11px] text-zinc-400">برچسب‌های احساسی</div>
            <ChipMultiSelect justify="between"
              options={mentalOptions}
              selected={postEmotionTags}
              onToggle={(v) => setPostEmotionTags((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]))}
            />
          </div>
          <ScorePicker label="پایبندی به قوانین" value={postRuleAdherence} onChange={setPostRuleAdherence} onClear={() => setPostRuleAdherence(null)} color="emerald" />
          <ScorePicker label="انرژی بعد پوزیشن" value={postEnergy} onChange={setPostEnergy} onClear={() => setPostEnergy(null)} color="sky" />
          <ScorePicker label="استرس بعد پوزیشن" value={postStress} onChange={setPostStress} onClear={() => setPostStress(null)} color="rose" />
          <ScorePicker label="اعتمادبه‌نفس" value={postConfidence} onChange={setPostConfidence} onClear={() => setPostConfidence(null)} color="indigo" />
          <div className="flex gap-2">
            {followedBtn("چک‌لیست رعایت شد", postFollowedChecklist, setPostFollowedChecklist)}
            {followedBtn("طبق پلن بود", postFollowedPlan, setPostFollowedPlan)}
          </div>
          <div className="space-y-1.5">
            <div className="text-[11px] text-zinc-400">اشتباهات احتمالی</div>
            <ChipMultiSelect justify="between"
              options={mistakeOptions}
              selected={postMistakes}
              onToggle={(v) => setPostMistakes((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]))}
            />
          </div>
          <label className="block text-[11px] text-zinc-400">گفت‌وگوی درونی بعد پوزیشن
            <textarea className="input-base mt-1 text-xs min-h-14" placeholder="اختیاری" value={postSelfTalk} onChange={(e) => setPostSelfTalk(e.target.value)} />
          </label>
          <label className="block text-[11px] text-zinc-400">درس کلیدی این پوزیشن
            <textarea className="input-base mt-1 text-xs min-h-14" placeholder="اختیاری" value={postLesson} onChange={(e) => setPostLesson(e.target.value)} />
          </label>
        </div>
        <SubmitButton variant="success" loading={saving} onClick={submitExit}>
          ثبت خروج و چک‌این
        </SubmitButton>
      </BottomSheet>

      {/* Extra Psychology Check-in Sheet */}
      <BottomSheet
        open={Boolean(checkinTrade)}
        title={`چک‌این احساسی #${checkinTrade?.trade_number ?? ""}`}
        onClose={() => setCheckinTrade(null)}
      >
        <div className="grid grid-cols-2 gap-2" role="group" aria-label="مرحله چک‌این">
          <button type="button" aria-pressed={checkinPhase === "in_trade"} onClick={() => setCheckinPhase("in_trade")} className={`min-h-11 rounded-xl text-xs border ${checkinPhase === "in_trade" ? "bg-amber-600/20 border-amber-500 text-amber-200" : "bg-zinc-950 border-zinc-800 text-zinc-400"}`}>حین پوزیشن</button>
          <button type="button" aria-pressed={checkinPhase === "post_trade"} onClick={() => setCheckinPhase("post_trade")} className={`min-h-11 rounded-xl text-xs border ${checkinPhase === "post_trade" ? "bg-indigo-600/20 border-indigo-500 text-indigo-200" : "bg-zinc-950 border-zinc-800 text-zinc-400"}`}>بعد بستن</button>
        </div>
        <div className="space-y-1">
          <div className="text-[11px] text-zinc-400">حس اصلی</div>
          <SuggestionInput ariaLabel="حس اصلی" placeholder="آرام، پشیمان، مطمئن... یا خودت تایپ کن"
            value={extraEmotion} onChange={setExtraEmotion} suggestions={mentalOptions} />
        </div>
        <div className="space-y-1.5">
          <div className="text-[11px] text-zinc-400">برچسب‌های احساسی</div>
          <ChipMultiSelect justify="between"
            options={mentalOptions}
            selected={extraEmotionTags}
            onToggle={(v) => setExtraEmotionTags((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]))}
          />
        </div>
        <ScorePicker label="پایبندی به قوانین" value={extraRuleAdherence} onChange={setExtraRuleAdherence} onClear={() => setExtraRuleAdherence(null)} color="emerald" />
        <ScorePicker label="انرژی" value={extraEnergy} onChange={setExtraEnergy} onClear={() => setExtraEnergy(null)} color="sky" />
        <ScorePicker label="استرس" value={extraStress} onChange={setExtraStress} onClear={() => setExtraStress(null)} color="rose" />
        <ScorePicker label="اعتمادبه‌نفس" value={extraConfidence} onChange={setExtraConfidence} onClear={() => setExtraConfidence(null)} color="indigo" />
        <div className="flex gap-2">
          {followedBtn("چک‌لیست رعایت شد", extraFollowedChecklist, setExtraFollowedChecklist)}
          {followedBtn("طبق پلن بود", extraFollowedPlan, setExtraFollowedPlan)}
        </div>
        <div className="space-y-1.5">
          <div className="text-[11px] text-zinc-400">اشتباهات احتمالی</div>
          <ChipMultiSelect justify="between"
            options={mistakeOptions}
            selected={extraMistakes}
            onToggle={(v) => setExtraMistakes((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]))}
          />
        </div>
        <label className="block text-[11px] text-zinc-400">احساس، محرک یا فکر
          <textarea className="input-base mt-1 text-xs min-h-16" placeholder="اختیاری" value={extraSelfTalk} onChange={(e) => setExtraSelfTalk(e.target.value)} />
        </label>
        <label className="block text-[11px] text-zinc-400">درس
          <textarea className="input-base mt-1 text-xs min-h-14" placeholder="اختیاری" value={extraLesson} onChange={(e) => setExtraLesson(e.target.value)} />
        </label>
        <SubmitButton loading={saving} onClick={submitExtraCheckin}>ثبت چک‌این</SubmitButton>
      </BottomSheet>

      {/* Transfer Sheet */}
      <BottomSheet open={transferOpen} title="ثبت واریز / برداشت / Margin In-Out" onClose={() => setTransferOpen(false)}>
        <label className="block text-[11px] text-zinc-400">نوع انتقال
          <select className="input-base mt-1 min-h-11 text-xs" value={trDirection} onChange={(e) => setTrDirection(e.target.value as typeof trDirection)}>
            <option value="deposit">واریز (Deposit)</option>
            <option value="withdrawal">برداشت (Withdrawal)</option>
            <option value="margin_in">افزایش مارجین (Margin In)</option>
            <option value="margin_out">کاهش مارجین (Margin Out)</option>
          </select>
        </label>
        <label className="block text-[11px] text-zinc-400">مبلغ (USDT)
          <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" placeholder="0.00" value={trAmount} onChange={(e) => setTrAmount(normalizeNumericText(e.target.value))} />
        </label>
        <label className="block text-[11px] text-zinc-400">توضیح
          <input className="input-base mt-1 min-h-11 text-xs" placeholder="اختیاری" value={trNote} onChange={(e) => setTrNote(e.target.value)} />
        </label>
        <SubmitButton loading={saving} onClick={submitTransfer}>ثبت انتقال</SubmitButton>
        <div className="pt-2 border-t border-zinc-800 space-y-1.5">
          <div className="text-xs font-semibold text-zinc-200">انتقال‌های اخیر ({transfers.length})</div>
          {transfers.length === 0 ? (
            <p className="text-[11px] text-zinc-400">هنوز انتقالی ثبت نشده است.</p>
          ) : transfers.map((tr) => (
            <div key={tr.id} className="flex items-center justify-between gap-2 bg-zinc-950/70 rounded-xl px-3 py-2 text-xs">
              <span className="min-w-0">
                <span className="font-medium text-zinc-200">{TRANSFER_LABEL[tr.direction] ?? tr.direction}</span>
                <span className="block text-[11px] text-zinc-400 tabular-nums">
                  {tr.timestamp ? dtLabel(tr.timestamp) : dateOnlyLabel(tr.local_date)}{tr.note ? ` • ${tr.note}` : ""}
                </span>
              </span>
              <span dir="ltr" className={`shrink-0 font-bold tabular-nums ${tr.direction === "deposit" || tr.direction === "margin_in" ? "text-emerald-400" : "text-rose-400"}`}>
                {tr.direction === "deposit" || tr.direction === "margin_in" ? "+" : "-"}{formatNum(tr.amount_usdt, 2)}$
              </span>
            </div>
          ))}
        </div>
      </BottomSheet>
    </div></div>
  );
}
