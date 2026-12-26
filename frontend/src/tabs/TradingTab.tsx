import React, { useCallback, useEffect, useRef, useState } from "react";
import { Calculator, Download, Plus, ArrowLeftRight, Brain, CheckSquare, Trash2, LogOut, Pencil, ChevronDown, Clock } from "lucide-react";
import { api } from "../lib/api";
import { datetimeLocalValue, formatDateFull, formatDateShort, formatDuration, formatNum, formatTime, fromDatetimeLocal, getAppTimezone, timezoneLabel } from "../lib/format";
import { haptic, setBackButtonHandler } from "../lib/telegram";
import { loadDraft, useFormDraft } from "../lib/draft";
import type { Trade, TradingVariable } from "../types";
import { BottomSheet, ChipMultiSelect, ScorePicker, SectionTitle, SubmitButton } from "../components/ui";
import { SectionSettings } from "../components/SectionSettings";
import { PositionCalculator } from "../components/PositionCalculator";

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

const JOURNAL_KINDS: [string, string][] = [
  ["analysis", "تحلیل"], ["scenario", "سناریو"], ["no_position", "روز بدون پوزیشن"],
  ["note", "یادداشت"], ["mistake", "اشتباه"], ["rule", "قانون"],
];
const journalKindLabel = (k: string) => JOURNAL_KINDS.find(([v]) => v === k)?.[1] ?? k;

const TRADES_PAGE = 30;
const JOURNAL_PAGE = 20;

/** Readable date+time in the app timezone (format.ts contract). */
const dtLabel = (iso?: string | null) => (iso ? `${formatDateShort(iso)} • ${formatTime(iso)}` : "—");
/** local_date is a bare YYYY-MM-DD; anchor at noon UTC so no tz shifts the day. */
const dateOnlyLabel = (d?: string | null) => (d ? formatDateShort(d) : "—");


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
  const journalScrollRef = useRef(0);
  const defaultsAppliedRef = useRef(false);

  // Position form state (new + edit share the form)
  const [editingTrade, setEditingTrade] = useState<Trade | null>(null);
  const [step, setStep] = useState<1 | 2>(1);
  const [showChecklist, setShowChecklist] = useState(true);
  const [showOptional, setShowOptional] = useState(false);
  const [showPastTime, setShowPastTime] = useState(false);
  const [entryLocal, setEntryLocal] = useState(""); // datetime-local, empty = auto now
  const [now, setNow] = useState(() => new Date());
  const [marketType, setMarketType] = useState<Trade["market_type"]>("crypto");
  const [symbol, setSymbol] = useState("BTCUSDT");
  const [exchange, setExchange] = useState("Toobit");
  const [strategy, setStrategy] = useState("pullback");
  const [side, setSide] = useState<"LONG" | "SHORT">("LONG");
  const [orderType, setOrderType] = useState<"Market" | "Limit" | "Stop">("Limit");
  const [timeframe, setTimeframe] = useState("1h");
  const [entryPrice, setEntryPrice] = useState("");
  const [marginUsdt, setMarginUsdt] = useState("");
  const [leverage, setLeverage] = useState("10");
  const [feeRate, setFeeRate] = useState("0.05");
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
  const [exitPct, setExitPct] = useState("100");
  const [exitType, setExitType] = useState<"TP" | "SL" | "BE" | "MANUAL" | "LIQ">("TP");
  const [exitTracking, setExitTracking] = useState("hit_tp");
  const [exitFeeRate, setExitFeeRate] = useState("0.05");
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

  const [transferOpen, setTransferOpen] = useState(false);
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const [journalHasMore, setJournalHasMore] = useState(false);
  const [loadingMoreJournal, setLoadingMoreJournal] = useState(false);
  const [jKind, setJKind] = useState("analysis");
  const [jTitle, setJTitle] = useState("");
  const [jBody, setJBody] = useState("");
  const [trDirection, setTrDirection] = useState<"deposit" | "withdrawal" | "margin_in" | "margin_out">("deposit");
  const [trAmount, setTrAmount] = useState("");
  const [trNote, setTrNote] = useState("");

  // Complete draft of the new-position form. While editing an existing
  // position the draft snapshot is frozen so edit values never overwrite it.
  const formSnapshot = {
    marketType, symbol, exchange, strategy, side, orderType, timeframe, entryPrice,
    marginUsdt, leverage, feeRate, slPrice, tpPrice, tag, screenshot, checklist, memo,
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
    str("marketType", (v) => setMarketType(v as Trade["market_type"]));
    str("symbol", setSymbol); str("exchange", setExchange); str("strategy", setStrategy);
    str("side", (v) => setSide(v as "LONG" | "SHORT"));
    str("orderType", (v) => setOrderType(v as "Market" | "Limit" | "Stop"));
    str("timeframe", setTimeframe); str("entryPrice", setEntryPrice);
    str("marginUsdt", setMarginUsdt); str("leverage", setLeverage); str("feeRate", setFeeRate);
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
  const clearExitDraft = useFormDraft(
    "trading-exit",
    {
      exitPrice, exitPct, exitType, exitTracking, exitFeeRate, exitNote, exitLocal, postEmotion,
      postEmotionTags, postEnergy, postStress, postConfidence, postRuleAdherence,
      postMistakes, postFollowedChecklist, postFollowedPlan, postLesson, postSelfTalk,
    },
    exitDirty,
    (d) => {
      const rec = d as Record<string, unknown>;
      const str = (k: string, set: (v: string) => void) => { if (typeof rec[k] === "string") set(rec[k] as string); };
      const score = (k: string, set: (v: number | null) => void) => {
        if (typeof rec[k] === "number" || rec[k] === null) set(rec[k] as number | null);
      };
      str("exitPrice", setExitPrice); str("exitPct", setExitPct);
      str("exitType", (v) => setExitType(v as "TP" | "SL" | "BE" | "MANUAL" | "LIQ"));
      str("exitTracking", setExitTracking); str("exitFeeRate", setExitFeeRate); str("exitNote", setExitNote);
      str("exitLocal", setExitLocal); if (rec.exitLocal) setShowExitPastTime(true);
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
    }
  );

  const clearJournalDraft = useFormDraft(
    "trading-journal",
    { jKind, jTitle, jBody },
    jTitle.trim() !== "" || jBody.trim() !== "",
    (d) => {
      if (typeof d.jKind === "string") setJKind(d.jKind);
      if (typeof d.jTitle === "string") setJTitle(d.jTitle);
      if (typeof d.jBody === "string") setJBody(d.jBody);
    }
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

  // Live clock for the auto-timestamp line on the position form.
  useEffect(() => {
    if (subView !== "new") return;
    setNow(new Date());
    const t = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(t);
  }, [subView]);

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

  const load = useCallback(async () => {
    // allSettled: one failing endpoint must not blank the whole tab.
    const [s, t, v, j, de] = await Promise.allSettled([
      api.get<TradingStatsResponse>("/api/trading/stats"),
      api.get<{ ok: true; items: Trade[] }>(`/api/trading/trades?limit=${TRADES_PAGE}`),
      api.getCached<{ ok: true; variables: Record<string, TradingVariable[]> }>("/api/trading/variables"),
      loadJournal(),
      api.getCached<{ ok: true; defaults?: Record<string, unknown> }>("/api/settings/defaults"),
    ]);
    const errs: Record<string, string> = {};
    const msg = (r: PromiseRejectedResult, fallback: string) =>
      r.reason instanceof Error ? r.reason.message : fallback;
    if (s.status === "fulfilled") {
      setStats(s.value);
      if (!defaultsAppliedRef.current) setFeeRate(String(s.value.account.default_fee_rate_pct ?? 0.05));
    } else errs.stats = msg(s, "خطا در بارگذاری آمار ترید");
    if (t.status === "fulfilled") {
      setTrades(Array.isArray(t.value.items) ? t.value.items : []);
      setHasMoreTrades((t.value.items?.length ?? 0) >= TRADES_PAGE);
    } else errs.trades = msg(t, "خطا در بارگذاری ژورنال پوزیشن‌ها");
    if (v.status === "fulfilled") setVars(v.value.variables ?? {});
    else errs.vars = msg(v, "خطا در بارگذاری لیست‌های ترید");
    if (j.status === "rejected") errs.journal = msg(j, "خطا در بارگذاری دفترچه");
    if (de.status === "fulfilled" && !defaultsAppliedRef.current && de.value.defaults?.default_leverage)
      setLeverage(String(de.value.defaults.default_leverage));
    defaultsAppliedRef.current = true;
    setLoadErrs(errs);
    setLoading(false);
  }, [loadJournal]);

  useEffect(() => { load(); }, [load]);

  async function loadMoreTrades() {
    const last = trades[trades.length - 1];
    if (!last || loadingMore) return;
    setLoadingMore(true);
    try {
      const r = await api.get<{ ok: true; items: Trade[] }>(
        `/api/trading/trades?limit=${TRADES_PAGE}&before_id=${last.id}`
      );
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
    setMarketType("crypto"); setSymbol("BTCUSDT"); setExchange("Toobit"); setStrategy("pullback");
    setSide("LONG"); setOrderType("Limit"); setTimeframe("1h"); setEntryPrice(""); setMarginUsdt("");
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
    setTimeframe(t.timeframe || "1h"); setEntryPrice(String(t.entry_price));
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

  const mentalOptions = (vars.mental_state ?? []).map((m) => ({ value: m.value, label: m.label || m.value }));
  const mistakeOptions = (vars.mistake ?? []).map((m) => ({ value: m.value, label: m.label || m.value }));
  const checkItems = vars.check_item ?? [];
  const symbolOptions = vars.symbol ?? [];

  function validatePosition(): boolean {
    if (!symbol.trim() || !Number(entryPrice) || !Number(marginUsdt)) {
      onToast("نماد، قیمت ورود و مارجین الزامی است", true);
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
      market_type: marketType,
      symbol: symbol.trim().toUpperCase(),
      exchange,
      strategy,
      side,
      order_type: orderType,
      timeframe,
      entry_price: Number(entryPrice),
      margin_usdt: Number(marginUsdt),
      leverage: Number(leverage) || 1,
      entry_fee_rate_pct: Number(feeRate) || 0,
      stop_loss_price: slPrice ? Number(slPrice) : null,
      take_profit_price: tpPrice ? Number(tpPrice) : null,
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
                  primary_emotion: prePrimaryEmotion,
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
      primary_emotion: postEmotion,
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

  async function submitExit() {
    if (!exitTrade || !Number(exitPrice)) { onToast("قیمت خروج الزامی است", true); return; }
    const exitIso = exitLocal ? fromDatetimeLocal(exitLocal) ?? undefined : undefined;
    if (exitIso && new Date(exitIso).getTime() > Date.now() + 5 * 60_000) {
      onToast("زمان خروج نمی‌تواند در آینده باشد", true);
      return;
    }
    setSaving(true);
    try {
      await api.post(`/api/trading/trades/${exitTrade.id}/exits`, {
        exit_price: Number(exitPrice),
        pct_of_margin_closed: Math.min(100, Math.max(1, Number(exitPct) || 100)),
        exit_type: exitType,
        exit_fee_rate_pct: Number(exitFeeRate) || 0,
        tracking: exitTracking,
        note: exitNote.trim(),
        ...(exitIso ? { exit_at: exitIso } : {}),
        ...(postTouched ? { post_checkin: postCheckinBody() } : {}),
      });
      haptic("success");
      clearExitDraft();
      onToast(postTouched ? "خروج و چک‌این بعد پوزیشن ثبت شد" : "خروج ثبت شد");
      setHighlightId(exitTrade.id);
      setExitTrade(null);
      setExitPrice(""); setExitNote(""); setExitLocal(""); setShowExitPastTime(false);
      resetPost();
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت خروج", true);
    } finally {
      setSaving(false);
    }
  }

  async function submitExtraCheckin() {
    if (!checkinTrade) return;
    if (!postTouched) { onToast("اول دست‌کم یک مورد از چک‌این را انتخاب کن", true); return; }
    setSaving(true);
    try {
      await api.post(`/api/trading/trades/${checkinTrade.id}/checkins`, {
        phase: checkinPhase,
        ...postCheckinBody(),
      });
      haptic("success");
      onToast("چک‌این احساسی ثبت شد");
      setCheckinTrade(null);
      resetPost();
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت چک‌این", true);
    } finally {
      setSaving(false);
    }
  }

  async function submitTransfer() {
    if (!Number(trAmount)) { onToast("مبلغ انتقال را وارد کن", true); return; }
    setSaving(true);
    try {
      await api.post("/api/trading/transfers", {
        direction: trDirection,
        amount_usdt: Number(trAmount),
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
      await api.post("/api/trading/journal", { kind: jKind, title: jTitle.trim(), body: jBody.trim(), symbol, timeframe });
      haptic("success");
      clearJournalDraft();
      setJTitle(""); setJBody("");
      onToast("در دفترچه ثبت شد");
      await loadJournal();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت دفترچه", true);
    } finally { setSaving(false); }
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
          <span className="text-[11px] text-zinc-500">
            ({checkItems.filter((i) => checklist[i.value]).length}/{checkItems.length})
          </span>
        </span>
        <ChevronDown className={`w-4 h-4 transition-transform ${showChecklist ? "rotate-180" : ""}`} />
      </button>
      {showChecklist && (
        checkItems.length === 0 ? (
          <p className="text-xs text-zinc-500">چک‌لیستی تعریف نشده؛ از «تنظیمات این بخش» اضافه کن.</p>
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

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between"><h2 className="text-base font-extrabold">📈 ترید</h2>
      <SectionSettings title="ترید" onToast={onToast} groups={[{title:"کوین‌ها و نمادها",source:"trade",kind:"symbol",hint:"مثل BTCUSDT"},{title:"صرافی‌ها",source:"trade",kind:"exchange"},{title:"تایم‌فریم‌ها",source:"trade",kind:"timeframe",hint:"مثل 15m یا 4h"},{title:"استراتژی‌ها",source:"trade",kind:"strategy"},{title:"حالت‌های ذهنی",source:"trade",kind:"mental_state"},{title:"اشتباه‌ها",source:"trade",kind:"mistake"},{title:"چک‌لیست قبل ترید",source:"trade",kind:"check_item"},{title:"نوع خروج / Tracking",source:"trade",kind:"tracking"}]} defaults={[{key:"default_leverage",label:"اهرم پیش‌فرض"},{key:"default_rr",label:"R:R پیش‌فرض"}]} tradingAccount /></div>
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
        <div className="grid grid-cols-4 gap-1.5 text-center text-[11px] pt-2 border-t border-zinc-800/80">
          <div><div className="text-zinc-500">Win Rate</div><div dir="ltr" className="font-semibold tabular-nums">{stats?.stats.win_rate_pct ?? 0}%</div></div>
          <div><div className="text-zinc-500">PF</div><div dir="ltr" className="font-semibold tabular-nums">{stats?.stats.profit_factor ?? "—"}</div></div>
          <div><div className="text-zinc-500">Avg R</div><div dir="ltr" className="font-semibold tabular-nums">{stats?.stats.avg_rr ?? "—"}</div></div>
          <div><div className="text-zinc-500">DD%</div><div dir="ltr" className="font-semibold tabular-nums text-rose-300">{stats?.stats.max_drawdown_pct ?? 0}%</div></div>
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

      {/* Dual Export + Transfer Quick Actions */}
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

      {subView === "calc" && (
        <div className="card p-4">
          <SectionTitle>ماشین‌حساب حجم پوزیشن</SectionTitle>
          <PositionCalculator
            defaultBalance={stats?.account.current_balance_usdt || 6000}
            defaultFeePct={stats?.account.default_fee_rate_pct || 0.05}
            defaultRiskPct={stats?.account.default_risk_pct || 1}
            onApply={(v) => {
              setSide(v.side);
              setEntryPrice(String(v.entry));
              setSlPrice(String(v.stopLoss));
              setTpPrice(String(Math.round(v.takeProfit * 1e6) / 1e6));
              setMarginUsdt(String(Math.round(v.marginUsdt * 100) / 100));
              setLeverage(String(v.leverage));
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
            {formDirty && !editingTrade && <span className="text-[11px] text-zinc-500">پیش‌نویس خودکار ذخیره می‌شود</span>}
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
                      <>زمان ورود انتخابی: <b>{formatDateFull(entryIsoPreview)}</b> • ساعت <b className="tabular-nums">{formatTime(entryIsoPreview)}</b> <span className="text-zinc-400">({timezoneLabel(tz)})</span></>
                    ) : (
                      <>ثبت خودکار هنگام ارسال: <b>{formatDateFull(now.toISOString())}</b> • ساعت <b className="tabular-nums">{formatTime(now.toISOString())}</b> <span className="text-zinc-400">({timezoneLabel(tz)})</span></>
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
                <label className="text-[11px] text-zinc-400">بازار
                  <select className="input-base mt-1 min-h-11 text-xs" value={marketType} onChange={(e) => setMarketType(e.target.value as Trade["market_type"])}>
                    {MARKET_TYPES.map((m) => (
                      <option key={m.value} value={m.value}>{m.label}</option>
                    ))}
                  </select>
                </label>
                <label className="text-[11px] text-zinc-400">نماد
                  <input
                    dir="ltr"
                    list="symbol-presets"
                    className="input-base mt-1 min-h-11 text-xs uppercase"
                    placeholder="BTCUSDT / XAGUSD / HG"
                    value={symbol}
                    onChange={(e) => setSymbol(e.target.value)}
                  />
                </label>
                <datalist id="symbol-presets">
                  {symbolOptions.map((s) => (
                    <option key={s.id} value={s.value}>{s.label}</option>
                  ))}
                </datalist>

                <label className="text-[11px] text-zinc-400">صرافی
                  <select className="input-base mt-1 min-h-11 text-xs" value={exchange} onChange={(e) => setExchange(e.target.value)}>
                    {exchange && !(vars.exchange ?? []).some((ex) => ex.value === exchange) && <option value={exchange}>{exchange}</option>}
                    {(vars.exchange ?? []).map((ex) => <option key={ex.id} value={ex.value}>{ex.label}</option>)}
                  </select>
                </label>
                <label className="text-[11px] text-zinc-400">استراتژی
                  <select className="input-base mt-1 min-h-11 text-xs" value={strategy} onChange={(e) => setStrategy(e.target.value)}>
                    {strategy && !(vars.strategy ?? []).some((st) => st.value === strategy) && <option value={strategy}>{strategy}</option>}
                    {(vars.strategy ?? []).map((st) => <option key={st.id} value={st.value}>{st.label}</option>)}
                  </select>
                </label>
                <label className="text-[11px] text-zinc-400">نوع سفارش
                  <select className="input-base mt-1 min-h-11 text-xs" value={orderType} onChange={(e) => setOrderType(e.target.value as Trade["order_type"])}>
                    <option value="Limit">Limit</option>
                    <option value="Market">Market</option>
                    <option value="Stop">Stop</option>
                  </select>
                </label>
                <label className="text-[11px] text-zinc-400">تایم‌فریم
                  <select className="input-base mt-1 min-h-11 text-xs" value={timeframe} onChange={(e) => setTimeframe(e.target.value)}>
                    {timeframe && !(vars.timeframe ?? []).some((tf) => tf.value === timeframe) && <option value={timeframe}>{timeframe}</option>}
                    {(vars.timeframe ?? []).map((tf) => <option key={tf.id} value={tf.value}>{tf.label}</option>)}
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="text-[11px] text-zinc-400">قیمت ورود (Entry Price)
                  <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" value={entryPrice} onChange={(e) => setEntryPrice(e.target.value)} />
                </label>
                <label className="text-[11px] text-zinc-400">مارجین (Margin USDT)
                  <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" value={marginUsdt} onChange={(e) => setMarginUsdt(e.target.value)} />
                </label>
                <label className="text-[11px] text-zinc-400">حد ضرر (Stop Loss)
                  <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" value={slPrice} onChange={(e) => setSlPrice(e.target.value)} />
                </label>
                <label className="text-[11px] text-zinc-400">حد سود (Take Profit)
                  <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" value={tpPrice} onChange={(e) => setTpPrice(e.target.value)} />
                </label>
                <label className="text-[11px] text-zinc-400">اهرم (Leverage)
                  <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" value={leverage} onChange={(e) => setLeverage(e.target.value)} />
                </label>
                <label className="text-[11px] text-zinc-400">کارمزد ورود (Entry Fee %)
                  <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" value={feeRate} onChange={(e) => setFeeRate(e.target.value)} />
                </label>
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
              <p className="text-[11px] text-zinc-500">چک‌این‌های احساسی از دکمه «چک‌این احساسی» روی کارت پوزیشن ویرایش/اضافه می‌شوند.</p>
            </div>
          )}

          {!editingTrade && step === 2 && (
            <>
              {checklistCard}
              <div className="card p-4 space-y-3">
                <SectionTitle>
                  <span className="inline-flex items-center gap-1.5"><Brain className="w-4 h-4 text-indigo-400" /> احساسات و روان قبل ورود (شخصی)</span>
                </SectionTitle>
                <p className="text-[11px] text-zinc-500 leading-5">
                  امتیازها پیش‌فرض ندارند؛ هرچه را انتخاب نکنی «ثبت‌نشده» می‌ماند، نه عدد ساختگی.
                  اگر هیچ‌کدام را پر نکنی، چک‌این اصلاً ارسال نمی‌شود.
                </p>
                <label className="block text-[11px] text-zinc-400">حالت اصلی
                  <select className="input-base mt-1 min-h-11 text-xs" value={prePrimaryEmotion} onChange={(e) => setPrePrimaryEmotion(e.target.value)}>
                    <option value="">انتخاب نشده</option>
                    {mentalOptions.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                  </select>
                </label>
                <div className="space-y-1.5">
                  <div className="text-[11px] text-zinc-400">برچسب‌های احساسی</div>
                  <ChipMultiSelect
                    options={mentalOptions}
                    selected={preEmotionTags}
                    onToggle={(v) => setPreEmotionTags((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]))}
                  />
                </div>
                <ScorePicker label="انرژی" value={preEnergy} onChange={setPreEnergy} color="emerald" />
                <ScorePicker label="استرس" value={preStress} onChange={setPreStress} color="rose" />
                <ScorePicker label="اعتمادبه‌نفس به ستاپ" value={preConfidence} onChange={setPreConfidence} color="indigo" />
                <ScorePicker label="تمرکز" value={preFocus} onChange={setPreFocus} color="sky" />
                <ScorePicker label="وسوسه FOMO / عجله" value={preFomo} onChange={setPreFomo} color="amber" />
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
          <div className="card p-4 space-y-2.5"><SectionTitle>دفترچه: تحلیل، سناریو، روز بدون پوزیشن</SectionTitle>
          <p className="text-[11px] text-zinc-500">ریسک ثابت فعلی: {stats?.account.default_risk_pct ?? 1}٪ — از ⚙ تنظیمات عوضش کن. خروج پله‌ای از دکمه خروج هر پوزیشن با درصد بسته‌شدن ثبت می‌شود.</p>
          {errBanner("journal")}
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="نوع ثبت دفترچه">
            {JOURNAL_KINDS.map(([k, l]) => (
              <button key={k} type="button" aria-pressed={jKind === k} onClick={() => setJKind(k)}
                className={`min-h-11 px-3.5 rounded-full text-xs border ${jKind === k ? "bg-indigo-600 text-white" : "border-zinc-800 text-zinc-300"}`}>{l}</button>
            ))}
          </div>
          <label className="block text-[11px] text-zinc-400">عنوان
            <input className="input-base mt-1 min-h-11" placeholder="مثلاً تحلیل BTC امروز" value={jTitle} onChange={e => setJTitle(e.target.value)} />
          </label>
          <label className="block text-[11px] text-zinc-400">متن
            <textarea className="input-base mt-1" rows={3} placeholder="تحلیل / سناریو / چرا امروز پوزیشن نگرفتم..." value={jBody} onChange={e => setJBody(e.target.value)} />
          </label>
          <SubmitButton loading={saving} onClick={submitJournal}>ثبت در دفترچه</SubmitButton>
          {journal.map((x) => (
            <div key={x.id} className="bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <b>{x.title || journalKindLabel(x.kind)}</b>
                  <span className="text-zinc-500"> • {journalKindLabel(x.kind)} • {x.timestamp ? dtLabel(x.timestamp) : dateOnlyLabel(x.local_date)}</span>
                </div>
                <button type="button" onClick={() => deleteJournalEntry(x)} aria-label="حذف از دفترچه"
                  className="shrink-0 min-w-11 min-h-11 px-2 rounded-xl bg-rose-600/15 border border-rose-500/40 text-rose-300 inline-flex items-center justify-center gap-1 text-[11px] font-semibold">
                  <Trash2 className="w-4 h-4" /> حذف
                </button>
              </div>
              {x.body && <div className="text-zinc-400 mt-1 whitespace-pre-wrap leading-6">{x.body}</div>}
            </div>
          ))}
          {journalHasMore && (
            <button type="button" onClick={loadMoreJournal} disabled={loadingMoreJournal}
              className="w-full min-h-11 rounded-xl border border-zinc-700 text-xs font-bold text-zinc-200 disabled:opacity-50">
              {loadingMoreJournal ? "در حال بارگذاری..." : "نمایش بیشتر دفترچه"}
            </button>
          )}
          </div>

          <SectionTitle>ژورنال پوزیشن‌ها ({trades.length})</SectionTitle>
          {errBanner("trades")}
          {loading ? (
            <div className="space-y-2">{[1, 2, 3].map((i) => <div key={i} className="skeleton h-28 rounded-3xl" />)}</div>
          ) : trades.length === 0 ? (
            <div className="card p-6 text-center space-y-3">
              <p className="text-xs text-zinc-400">هنوز پوزیشنی ثبت نشده است.</p>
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
                        <span className="text-[11px] text-zinc-500 tabular-nums">#{t.trade_number ?? t.id}</span>
                        <span dir="ltr" className="text-sm font-bold">{t.symbol}</span>
                        <span className={`text-[11px] px-1.5 py-0.5 rounded font-semibold ${t.side === "LONG" ? "bg-emerald-500/20 text-emerald-300" : "bg-rose-500/20 text-rose-300"}`}>
                          {t.side} {t.leverage}x
                        </span>
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">{t.timeframe}</span>
                      </div>
                      <div className="text-[11px] text-zinc-400 mt-1 tabular-nums">
                        ورود: {dtLabel(t.entry_at)} • {t.exchange || "—"} • {t.strategy || "—"} • چک‌لیست {t.checklist_score}%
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

                  {t.exits.length > 0 && (
                    <div className="space-y-1">
                      {t.exits.map((ex) => (
                        <div key={ex.id} className="text-[11px] text-zinc-400 flex items-center justify-between gap-2">
                          <span>خروج {ex.exit_type} • {dtLabel(ex.exit_at)} • {ex.pct_of_margin_closed}%</span>
                          <span dir="ltr" className={`tabular-nums font-semibold ${ex.net_pnl_usdt >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                            {ex.net_pnl_usdt >= 0 ? "+" : ""}{formatNum(ex.net_pnl_usdt, 2)}$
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
                    <div className="text-[11px] text-zinc-500">مدت: {formatDuration(t.duration_minutes)}</div>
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
                          onClick={() => {
                            setExitTrade(t);
                            setExitPct(String(Math.max(1, Math.round(100 - t.closed_pct))));
                            setExitFeeRate(String(t.entry_fee_rate_pct));
                          }}
                          className="flex-1 min-h-11 rounded-xl bg-emerald-600/20 text-emerald-300 border border-emerald-500/30 text-[11px] font-medium flex items-center justify-center gap-1"
                        >
                          <LogOut className="w-4 h-4" /> ثبت خروج / پله‌ای
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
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
            <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" value={exitPrice} onChange={(e) => setExitPrice(e.target.value)} />
          </label>
          <label className="text-[11px] text-zinc-400">درصد خروج از مارجین (%)
            <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" value={exitPct} onChange={(e) => setExitPct(e.target.value)} />
          </label>
          <label className="text-[11px] text-zinc-400">نوع خروج
            <select className="input-base mt-1 min-h-11 text-xs" value={exitType} onChange={(e) => setExitType(e.target.value as typeof exitType)}>
              <option value="TP">TP</option>
              <option value="SL">SL</option>
              <option value="BE">Break Even</option>
              <option value="MANUAL">بستن دستی</option>
              <option value="LIQ">Liquidation</option>
            </select>
          </label>
          <label className="text-[11px] text-zinc-400">Tracking
            <select className="input-base mt-1 min-h-11 text-xs" value={exitTracking} onChange={(e) => setExitTracking(e.target.value)}>
              {exitTracking && !(vars.tracking ?? []).some((tr) => tr.value === exitTracking) && <option value={exitTracking}>{exitTracking}</option>}
              {(vars.tracking ?? []).map((tr) => <option key={tr.id} value={tr.value}>{tr.label}</option>)}
            </select>
          </label>
        </div>
        <label className="block text-[11px] text-zinc-400">کارمزد خروج (Exit Fee %)
          <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 text-xs tabular-nums" value={exitFeeRate} onChange={(e) => setExitFeeRate(e.target.value)} />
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
          <p className="text-[11px] text-zinc-500">بدون پیش‌فرض ساختگی؛ پرنکردن یعنی چک‌این ارسال نمی‌شود.</p>
          <label className="block text-[11px] text-zinc-400">حس اصلی
            <select className="input-base mt-1 min-h-11 text-xs" value={postEmotion} onChange={(e) => setPostEmotion(e.target.value)}>
              <option value="">انتخاب نشده</option>
              {mentalOptions.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
          </label>
          <div className="space-y-1.5">
            <div className="text-[11px] text-zinc-400">برچسب‌های احساسی</div>
            <ChipMultiSelect
              options={mentalOptions}
              selected={postEmotionTags}
              onToggle={(v) => setPostEmotionTags((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]))}
            />
          </div>
          <ScorePicker label="پایبندی به قوانین" value={postRuleAdherence} onChange={setPostRuleAdherence} color="emerald" />
          <ScorePicker label="انرژی بعد پوزیشن" value={postEnergy} onChange={setPostEnergy} color="sky" />
          <ScorePicker label="استرس بعد پوزیشن" value={postStress} onChange={setPostStress} color="rose" />
          <ScorePicker label="اعتمادبه‌نفس" value={postConfidence} onChange={setPostConfidence} color="indigo" />
          <div className="flex gap-2">
            {followedBtn("چک‌لیست رعایت شد", postFollowedChecklist, setPostFollowedChecklist)}
            {followedBtn("طبق پلن بود", postFollowedPlan, setPostFollowedPlan)}
          </div>
          <div className="space-y-1.5">
            <div className="text-[11px] text-zinc-400">اشتباهات احتمالی</div>
            <ChipMultiSelect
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
        <label className="block text-[11px] text-zinc-400">حس اصلی
          <select className="input-base mt-1 min-h-11 text-xs" value={postEmotion} onChange={(e) => setPostEmotion(e.target.value)}>
            <option value="">انتخاب نشده</option>
            {mentalOptions.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </label>
        <div className="space-y-1.5">
          <div className="text-[11px] text-zinc-400">برچسب‌های احساسی</div>
          <ChipMultiSelect
            options={mentalOptions}
            selected={postEmotionTags}
            onToggle={(v) => setPostEmotionTags((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]))}
          />
        </div>
        <ScorePicker label="پایبندی به قوانین" value={postRuleAdherence} onChange={setPostRuleAdherence} color="emerald" />
        <ScorePicker label="انرژی" value={postEnergy} onChange={setPostEnergy} color="sky" />
        <ScorePicker label="استرس" value={postStress} onChange={setPostStress} color="rose" />
        <ScorePicker label="اعتمادبه‌نفس" value={postConfidence} onChange={setPostConfidence} color="indigo" />
        <div className="flex gap-2">
          {followedBtn("چک‌لیست رعایت شد", postFollowedChecklist, setPostFollowedChecklist)}
          {followedBtn("طبق پلن بود", postFollowedPlan, setPostFollowedPlan)}
        </div>
        <label className="block text-[11px] text-zinc-400">احساس، محرک یا فکر
          <textarea className="input-base mt-1 text-xs min-h-16" placeholder="اختیاری" value={postSelfTalk} onChange={(e) => setPostSelfTalk(e.target.value)} />
        </label>
        <label className="block text-[11px] text-zinc-400">درس
          <textarea className="input-base mt-1 text-xs min-h-14" placeholder="اختیاری" value={postLesson} onChange={(e) => setPostLesson(e.target.value)} />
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
          <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" placeholder="0.00" value={trAmount} onChange={(e) => setTrAmount(e.target.value)} />
        </label>
        <label className="block text-[11px] text-zinc-400">توضیح
          <input className="input-base mt-1 min-h-11 text-xs" placeholder="اختیاری" value={trNote} onChange={(e) => setTrNote(e.target.value)} />
        </label>
        <SubmitButton loading={saving} onClick={submitTransfer}>ثبت انتقال</SubmitButton>
      </BottomSheet>
    </div></div>
  );
}
