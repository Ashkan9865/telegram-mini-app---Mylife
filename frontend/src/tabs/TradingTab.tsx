import React, { useCallback, useEffect, useState } from "react";
import { Calculator, Download, Plus, ArrowLeftRight, Brain, CheckSquare, Trash2, LogOut } from "lucide-react";
import { api } from "../lib/api";
import { formatDuration, formatNum } from "../lib/format";
import { haptic, setBackButtonHandler } from "../lib/telegram";
import { useFormDraft } from "../lib/draft";
import type { Trade, TradingVariable } from "../types";
import { BottomSheet, ChipMultiSelect, ScorePicker, SectionTitle, SubmitButton } from "../components/ui";
import { PositionCalculator } from "../components/PositionCalculator";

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

const MARKET_TYPES = [
  { value: "crypto", label: "کریپتو" },
  { value: "commodity", label: "کامودیتی (طلا/نقره/مس...)" },
  { value: "forex", label: "فارکس" },
  { value: "index", label: "شاخص" },
  { value: "stock", label: "سهام" },
  { value: "other", label: "سایر" },
] as const;

export function TradingTab({ onToast }: { onToast: (msg: string, err?: boolean) => void }) {
  const [subView, setSubView] = useState<"journal" | "new" | "calc">("journal");
  const [stats, setStats] = useState<TradingStatsResponse | null>(null);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [vars, setVars] = useState<Record<string, TradingVariable[]>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // New trade form state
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

  // Pre-trade psychology check-in state
  const [prePrimaryEmotion, setPrePrimaryEmotion] = useState("calm");
  const [preEmotionTags, setPreEmotionTags] = useState<string[]>([]);
  const [preEnergy, setPreEnergy] = useState(4);
  const [preStress, setPreStress] = useState(2);
  const [preConfidence, setPreConfidence] = useState(4);
  const [preFocus, setPreFocus] = useState(4);
  const [preFomo, setPreFomo] = useState(1);
  const [preBodyNote, setPreBodyNote] = useState("");
  const [preSelfTalk, setPreSelfTalk] = useState("");

  // Modals: Exit / Post-position check-in / Transfer
  const [exitTrade, setExitTrade] = useState<Trade | null>(null);
  const [exitPrice, setExitPrice] = useState("");
  const [exitPct, setExitPct] = useState("100");
  const [exitType, setExitType] = useState<"TP" | "SL" | "BE" | "MANUAL" | "LIQ">("TP");
  const [exitTracking, setExitTracking] = useState("hit_tp");
  const [exitFeeRate, setExitFeeRate] = useState("0.05");
  const [exitNote, setExitNote] = useState("");
  // Post-position check-in embedded in exit modal
  const [postEmotion, setPostEmotion] = useState("disciplined");
  const [postEmotionTags, setPostEmotionTags] = useState<string[]>([]);
  const [postEnergy, setPostEnergy] = useState(3);
  const [postStress, setPostStress] = useState(2);
  const [postConfidence, setPostConfidence] = useState(4);
  const [postRuleAdherence, setPostRuleAdherence] = useState(5);
  const [postMistakes, setPostMistakes] = useState<string[]>([]);
  const [postFollowedChecklist, setPostFollowedChecklist] = useState(true);
  const [postFollowedPlan, setPostFollowedPlan] = useState(true);
  const [postLesson, setPostLesson] = useState("");
  const [postSelfTalk, setPostSelfTalk] = useState("");

  const [checkinTrade, setCheckinTrade] = useState<Trade | null>(null);
  const [checkinPhase, setCheckinPhase] = useState<"in_trade" | "post_trade">("post_trade");

  const [transferOpen, setTransferOpen] = useState(false);
  const [trDirection, setTrDirection] = useState<"deposit" | "withdrawal" | "margin_in" | "margin_out">("deposit");
  const [trAmount, setTrAmount] = useState("");
  const [trNote, setTrNote] = useState("");

  // Phase 2 drafts: the long new-trade form and the exit modal survive tab
  // switches and app closes; cleared after a successful save.
  const newTradeDirty =
    entryPrice.trim() !== "" || marginUsdt.trim() !== "" || slPrice.trim() !== "" ||
    tpPrice.trim() !== "" || memo.trim() !== "" || tag.trim() !== "" ||
    preBodyNote.trim() !== "" || preSelfTalk.trim() !== "";
  const clearNewTradeDraft = useFormDraft(
    "trading-new",
    {
      marketType, symbol, exchange, strategy, side, orderType, timeframe, entryPrice,
      marginUsdt, leverage, feeRate, slPrice, tpPrice, tag, screenshot, checklist, memo,
      prePrimaryEmotion, preEmotionTags, preEnergy, preStress, preConfidence, preFocus,
      preFomo, preBodyNote, preSelfTalk,
    },
    newTradeDirty,
    (d) => {
      const rec = d as Record<string, unknown>;
      const str = (k: string, set: (v: string) => void) => { if (typeof rec[k] === "string") set(rec[k] as string); };
      const num = (k: string, set: (v: number) => void) => { if (typeof rec[k] === "number") set(rec[k] as number); };
      str("marketType", (v) => setMarketType(v as Trade["market_type"]));
      str("symbol", setSymbol); str("exchange", setExchange); str("strategy", setStrategy);
      str("side", (v) => setSide(v as "LONG" | "SHORT"));
      str("orderType", (v) => setOrderType(v as "Market" | "Limit" | "Stop"));
      str("timeframe", setTimeframe); str("entryPrice", setEntryPrice);
      str("marginUsdt", setMarginUsdt); str("leverage", setLeverage); str("feeRate", setFeeRate);
      str("slPrice", setSlPrice); str("tpPrice", setTpPrice); str("tag", setTag);
      str("screenshot", setScreenshot); str("memo", setMemo);
      if (d.checklist && typeof d.checklist === "object") setChecklist(d.checklist as Record<string, boolean>);
      str("prePrimaryEmotion", setPrePrimaryEmotion);
      if (Array.isArray(d.preEmotionTags)) setPreEmotionTags(d.preEmotionTags as string[]);
      num("preEnergy", setPreEnergy); num("preStress", setPreStress);
      num("preConfidence", setPreConfidence); num("preFocus", setPreFocus); num("preFomo", setPreFomo);
      str("preBodyNote", setPreBodyNote); str("preSelfTalk", setPreSelfTalk);
    }
  );
  const exitDirty = exitPrice.trim() !== "" || exitNote.trim() !== "" || postLesson.trim() !== "" || postSelfTalk.trim() !== "";
  const clearExitDraft = useFormDraft(
    "trading-exit",
    {
      exitPrice, exitPct, exitType, exitTracking, exitFeeRate, exitNote, postEmotion,
      postEmotionTags, postEnergy, postStress, postConfidence, postRuleAdherence,
      postMistakes, postFollowedChecklist, postFollowedPlan, postLesson, postSelfTalk,
    },
    exitDirty,
    (d) => {
      const rec = d as Record<string, unknown>;
      const str = (k: string, set: (v: string) => void) => { if (typeof rec[k] === "string") set(rec[k] as string); };
      const num = (k: string, set: (v: number) => void) => { if (typeof rec[k] === "number") set(rec[k] as number); };
      str("exitPrice", setExitPrice); str("exitPct", setExitPct);
      str("exitType", (v) => setExitType(v as "TP" | "SL" | "BE" | "MANUAL" | "LIQ"));
      str("exitTracking", setExitTracking); str("exitFeeRate", setExitFeeRate); str("exitNote", setExitNote);
      str("postEmotion", setPostEmotion);
      if (Array.isArray(d.postEmotionTags)) setPostEmotionTags(d.postEmotionTags as string[]);
      num("postEnergy", setPostEnergy); num("postStress", setPostStress);
      num("postConfidence", setPostConfidence); num("postRuleAdherence", setPostRuleAdherence);
      if (Array.isArray(d.postMistakes)) setPostMistakes(d.postMistakes as string[]);
      if (typeof d.postFollowedChecklist === "boolean") setPostFollowedChecklist(d.postFollowedChecklist);
      if (typeof d.postFollowedPlan === "boolean") setPostFollowedPlan(d.postFollowedPlan);
      str("postLesson", setPostLesson); str("postSelfTalk", setPostSelfTalk);
    }
  );

  // Native BackButton closes an open modal before leaving the tab.
  useEffect(() => {
    if (exitTrade) setBackButtonHandler(() => setExitTrade(null));
    else if (checkinTrade) setBackButtonHandler(() => setCheckinTrade(null));
    else if (transferOpen) setBackButtonHandler(() => setTransferOpen(false));
    else setBackButtonHandler(() => window.dispatchEvent(new CustomEvent("mylife:back-to-today")));
    return () => setBackButtonHandler(null);
  }, [exitTrade, checkinTrade, transferOpen]);

  const load = useCallback(async () => {
    try {
      const [s, t, v] = await Promise.all([
        api.get<TradingStatsResponse>("/api/trading/stats"),
        api.get<{ ok: true; items: Trade[] }>("/api/trading/trades?limit=40"),
        api.get<{ ok: true; variables: Record<string, TradingVariable[]> }>("/api/trading/variables"),
      ]);
      setStats(s);
      setTrades(t.items);
      setVars(v.variables);
      setFeeRate(String(s.account.default_fee_rate_pct ?? 0.05));
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در بارگذاری ترید", true);
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    load();
  }, [load]);

  const mentalOptions = (vars.mental_state ?? []).map((m) => ({ value: m.value, label: m.label || m.value }));
  const mistakeOptions = (vars.mistake ?? []).map((m) => ({ value: m.value, label: m.label || m.value }));
  const checkItems = vars.check_item ?? [];
  const symbolOptions = vars.symbol ?? [];

  async function submitNewTrade(e: React.FormEvent) {
    e.preventDefault();
    if (!symbol.trim() || !Number(entryPrice) || !Number(marginUsdt)) {
      onToast("نماد، قیمت ورود و مارجین الزامی است", true);
      return;
    }
    setSaving(true);
    try {
      await api.post("/api/trading/trades", {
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
      });
      haptic("success");
      clearNewTradeDraft();
      onToast("پوزیشن با چک‌این احساسی قبل ترید ثبت شد");
      setEntryPrice("");
      setMarginUsdt("");
      setSlPrice("");
      setTpPrice("");
      setMemo("");
      setPreEmotionTags([]);
      setPreSelfTalk("");
      setSubView("journal");
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت ترید", true);
    } finally {
      setSaving(false);
    }
  }

  async function submitExit() {
    if (!exitTrade || !Number(exitPrice)) return;
    setSaving(true);
    try {
      await api.post(`/api/trading/trades/${exitTrade.id}/exits`, {
        exit_price: Number(exitPrice),
        pct_of_margin_closed: Math.min(100, Math.max(1, Number(exitPct) || 100)),
        exit_type: exitType,
        exit_fee_rate_pct: Number(exitFeeRate) || 0,
        tracking: exitTracking,
        note: exitNote.trim(),
        post_checkin: {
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
        },
      });
      haptic("success");
      clearExitDraft();
      onToast("خروج و چک‌این بعد پوزیشن ثبت شد");
      setExitTrade(null);
      setExitPrice("");
      setExitNote("");
      setPostMistakes([]);
      setPostEmotionTags([]);
      setPostLesson("");
      setPostSelfTalk("");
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
    setSaving(true);
    try {
      await api.post(`/api/trading/trades/${checkinTrade.id}/checkins`, {
        phase: checkinPhase,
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
      });
      haptic("success");
      onToast("چک‌این احساسی ترید ثبت شد");
      setCheckinTrade(null);
      setPostLesson("");
      setPostSelfTalk("");
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت چک‌این", true);
    } finally {
      setSaving(false);
    }
  }

  async function submitTransfer() {
    if (!Number(trAmount)) return;
    setSaving(true);
    try {
      await api.post("/api/trading/transfers", {
        direction: trDirection,
        amount_usdt: Number(trAmount),
        note: trNote.trim(),
      });
      haptic("success");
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

  async function handleExport(mode: "personal" | "external") {
    try {
      await api.downloadCsv(`/api/trading/export?mode=${mode}`, `trades_${mode}.csv`);
      haptic("success");
      onToast(mode === "personal" ? "CSV کامل (با احساسات) دانلود شد" : "CSV تمیز (مناسب کارفرما) دانلود شد");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در دانلود خروجی", true);
    }
  }

  async function deleteTrade(id: number) {
    try {
      await api.del(`/api/trading/trades/${id}`);
      setTrades((prev) => prev.filter((t) => t.id !== id));
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در حذف ترید", true);
    }
  }

  return (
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
        <div className="grid grid-cols-4 gap-1.5 text-center text-[10px] pt-2 border-t border-zinc-800/80">
          <div><div className="text-zinc-500">Win Rate</div><div dir="ltr" className="font-semibold tabular-nums">{stats?.stats.win_rate_pct ?? 0}%</div></div>
          <div><div className="text-zinc-500">PF</div><div dir="ltr" className="font-semibold tabular-nums">{stats?.stats.profit_factor ?? "—"}</div></div>
          <div><div className="text-zinc-500">Avg R</div><div dir="ltr" className="font-semibold tabular-nums">{stats?.stats.avg_rr ?? "—"}</div></div>
          <div><div className="text-zinc-500">DD%</div><div dir="ltr" className="font-semibold tabular-nums text-rose-300">{stats?.stats.max_drawdown_pct ?? 0}%</div></div>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="grid grid-cols-3 gap-1.5 card p-1.5">
        <button type="button" onClick={() => setSubView("journal")} className={`py-2 rounded-xl text-xs font-medium ${subView === "journal" ? "bg-indigo-600 text-white" : "text-zinc-400"}`}>
          ژورنال ({trades.length})
        </button>
        <button type="button" onClick={() => setSubView("new")} className={`py-2 rounded-xl text-xs font-medium flex items-center justify-center gap-1 ${subView === "new" ? "bg-emerald-600 text-white" : "text-zinc-400"}`}>
          <Plus className="w-3.5 h-3.5" /> ترید جدید
        </button>
        <button type="button" onClick={() => setSubView("calc")} className={`py-2 rounded-xl text-xs font-medium flex items-center justify-center gap-1 ${subView === "calc" ? "bg-sky-600 text-white" : "text-zinc-400"}`}>
          <Calculator className="w-3.5 h-3.5" /> ماشین‌حساب
        </button>
      </div>

      {/* Dual Export + Transfer Quick Actions */}
      <div className="grid grid-cols-3 gap-1.5">
        <button type="button" onClick={() => handleExport("personal")} className="card py-2 px-2 text-[10px] font-medium text-indigo-300 flex items-center justify-center gap-1">
          <Download className="w-3.5 h-3.5" /> CSV کامل (احساسات)
        </button>
        <button type="button" onClick={() => handleExport("external")} className="card py-2 px-2 text-[10px] font-medium text-emerald-300 flex items-center justify-center gap-1">
          <Download className="w-3.5 h-3.5" /> CSV تمیز (کارفرما)
        </button>
        <button type="button" onClick={() => setTransferOpen(true)} className="card py-2 px-2 text-[10px] font-medium text-zinc-300 flex items-center justify-center gap-1">
          <ArrowLeftRight className="w-3.5 h-3.5" /> واریز/برداشت
        </button>
      </div>

      {subView === "calc" && (
        <div className="card p-4">
          <SectionTitle>ماشین‌حساب حجم پوزیشن</SectionTitle>
          <PositionCalculator
            defaultBalance={stats?.account.current_balance_usdt || 6000}
            defaultFeePct={stats?.account.default_fee_rate_pct || 0.05}
          />
        </div>
      )}

      {subView === "new" && (
        <form onSubmit={submitNewTrade} className="space-y-3">
          <div className="card p-4 space-y-3">
            <SectionTitle>مشخصات پوزیشن</SectionTitle>
            <div className="grid grid-cols-2 gap-2">
              {(["LONG", "SHORT"] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSide(s)}
                  className={`py-2.5 rounded-xl text-xs font-bold border ${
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
              <select className="input-base text-xs" value={marketType} onChange={(e) => setMarketType(e.target.value as Trade["market_type"])}>
                {MARKET_TYPES.map((m) => (
                  <option key={m.value} value={m.value}>{m.label}</option>
                ))}
              </select>
              <input
                dir="ltr"
                list="symbol-presets"
                className="input-base text-xs uppercase"
                placeholder="BTCUSDT / XAGUSD / HG"
                value={symbol}
                onChange={(e) => setSymbol(e.target.value)}
              />
              <datalist id="symbol-presets">
                {symbolOptions.map((s) => (
                  <option key={s.id} value={s.value}>{s.label}</option>
                ))}
              </datalist>

              <select className="input-base text-xs" value={exchange} onChange={(e) => setExchange(e.target.value)}>
                {(vars.exchange ?? []).map((ex) => <option key={ex.id} value={ex.value}>{ex.label}</option>)}
              </select>
              <select className="input-base text-xs" value={strategy} onChange={(e) => setStrategy(e.target.value)}>
                {(vars.strategy ?? []).map((st) => <option key={st.id} value={st.value}>{st.label}</option>)}
              </select>
              <select className="input-base text-xs" value={orderType} onChange={(e) => setOrderType(e.target.value as Trade["order_type"])}>
                <option value="Limit">Limit</option>
                <option value="Market">Market</option>
                <option value="Stop">Stop</option>
              </select>
              <select className="input-base text-xs" value={timeframe} onChange={(e) => setTimeframe(e.target.value)}>
                {(vars.timeframe ?? []).map((tf) => <option key={tf.id} value={tf.value}>{tf.label}</option>)}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="text-[11px] text-zinc-400">Entry Price
                <input dir="ltr" inputMode="decimal" className="input-base mt-1 tabular-nums" value={entryPrice} onChange={(e) => setEntryPrice(e.target.value)} />
              </label>
              <label className="text-[11px] text-zinc-400">Margin (USDT)
                <input dir="ltr" inputMode="decimal" className="input-base mt-1 tabular-nums" value={marginUsdt} onChange={(e) => setMarginUsdt(e.target.value)} />
              </label>
              <label className="text-[11px] text-zinc-400">Stop Loss
                <input dir="ltr" inputMode="decimal" className="input-base mt-1 tabular-nums" value={slPrice} onChange={(e) => setSlPrice(e.target.value)} />
              </label>
              <label className="text-[11px] text-zinc-400">Take Profit
                <input dir="ltr" inputMode="decimal" className="input-base mt-1 tabular-nums" value={tpPrice} onChange={(e) => setTpPrice(e.target.value)} />
              </label>
              <label className="text-[11px] text-zinc-400">Leverage
                <input dir="ltr" inputMode="decimal" className="input-base mt-1 tabular-nums" value={leverage} onChange={(e) => setLeverage(e.target.value)} />
              </label>
              <label className="text-[11px] text-zinc-400">Entry Fee (%)
                <input dir="ltr" inputMode="decimal" className="input-base mt-1 tabular-nums" value={feeRate} onChange={(e) => setFeeRate(e.target.value)} />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <input className="input-base text-xs" placeholder="تگ (اختیاری)" value={tag} onChange={(e) => setTag(e.target.value)} />
              <input dir="ltr" className="input-base text-xs" placeholder="لینک اسکرین‌شات" value={screenshot} onChange={(e) => setScreenshot(e.target.value)} />
            </div>
          </div>

          {/* Confluence Checklist */}
          <div className="card p-4 space-y-2.5">
            <SectionTitle>
              <span className="inline-flex items-center gap-1.5"><CheckSquare className="w-4 h-4 text-sky-400" /> چک‌لیست قبل از ورود</span>
            </SectionTitle>
            <div className="flex flex-wrap gap-1.5">
              {checkItems.map((item) => {
                const checked = Boolean(checklist[item.value]);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setChecklist((prev) => ({ ...prev, [item.value]: !prev[item.value] }))}
                    className={`px-3 py-1.5 rounded-lg text-xs border transition ${
                      checked ? "bg-sky-600/25 border-sky-500 text-sky-200" : "bg-zinc-950 border-zinc-800 text-zinc-400"
                    }`}
                  >
                    {checked ? "✓ " : ""}{item.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Pre-Trade Deep Psychology Check-in */}
          <div className="card p-4 space-y-3">
            <SectionTitle>
              <span className="inline-flex items-center gap-1.5"><Brain className="w-4 h-4 text-indigo-400" /> احساسات و روان قبل ترید (شخصی)</span>
            </SectionTitle>
            <select className="input-base text-xs" value={prePrimaryEmotion} onChange={(e) => setPrePrimaryEmotion(e.target.value)}>
              {mentalOptions.map((m) => <option key={m.value} value={m.value}>حالت اصلی: {m.label}</option>)}
            </select>
            <ChipMultiSelect
              options={mentalOptions}
              selected={preEmotionTags}
              onToggle={(v) => setPreEmotionTags((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]))}
            />
            <ScorePicker label="انرژی" value={preEnergy} onChange={setPreEnergy} color="emerald" />
            <ScorePicker label="استرس" value={preStress} onChange={setPreStress} color="rose" />
            <ScorePicker label="اعتمادبه‌نفس به ستاپ" value={preConfidence} onChange={setPreConfidence} color="indigo" />
            <ScorePicker label="تمرکز" value={preFocus} onChange={setPreFocus} color="sky" />
            <ScorePicker label="وسوسه FOMO / عجله" value={preFomo} onChange={setPreFomo} color="amber" />
            <input className="input-base text-xs" placeholder="وضعیت جسمی (خواب، گرسنگی، خستگی...)" value={preBodyNote} onChange={(e) => setPreBodyNote(e.target.value)} />
            <textarea className="input-base text-xs min-h-16" placeholder="گفت‌وگوی درونی قبل ورود (چرا این ترید رو می‌گیرم؟)" value={preSelfTalk} onChange={(e) => setPreSelfTalk(e.target.value)} />
            <textarea className="input-base text-xs min-h-14" placeholder="یادداشت / Memo فنی" value={memo} onChange={(e) => setMemo(e.target.value)} />
          </div>

          <SubmitButton type="submit" variant="success" loading={saving}>
            ثبت ترید + چک‌این قبل ورود
          </SubmitButton>
        </form>
      )}

      {subView === "journal" && (
        <div className="space-y-2.5">
          {loading ? (
            <div className="card p-6 text-center text-xs text-zinc-500">در حال بارگذاری ژورنال...</div>
          ) : trades.length === 0 ? (
            <div className="card p-6 text-center text-xs text-zinc-500">هنوز تریدی ثبت نشده است.</div>
          ) : (
            trades.map((t) => {
              const isOpen = t.status !== "closed";
              const pnlColor =
                t.total_net_pnl_usdt > 0
                  ? "text-emerald-400"
                  : t.total_net_pnl_usdt < 0
                    ? "text-rose-400"
                    : "text-zinc-300";
              return (
                <div key={t.id} className="card p-3.5 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-zinc-500 tabular-nums">#{t.trade_number ?? t.id}</span>
                        <span dir="ltr" className="text-sm font-bold">{t.symbol}</span>
                        <span className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${t.side === "LONG" ? "bg-emerald-500/20 text-emerald-300" : "bg-rose-500/20 text-rose-300"}`}>
                          {t.side} {t.leverage}x
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">{t.timeframe}</span>
                      </div>
                      <div className="text-[11px] text-zinc-400 mt-1 tabular-nums">
                        {t.entry_local_date} • {t.exchange || "—"} • {t.strategy || "—"} • چک‌لیست {t.checklist_score}%
                      </div>
                    </div>
                    <div className="text-left">
                      <div dir="ltr" className={`text-sm font-bold tabular-nums ${pnlColor}`}>
                        {t.status === "open" ? "OPEN" : `${t.total_net_pnl_usdt >= 0 ? "+" : ""}${formatNum(t.total_net_pnl_usdt, 2)}$`}
                      </div>
                      <div dir="ltr" className="text-[10px] text-zinc-400 tabular-nums">
                        {t.actual_rr !== null ? `${t.actual_rr}R` : t.planned_rr !== null ? `Plan ${t.planned_rr}R` : ""}
                        {t.closed_pct > 0 && t.closed_pct < 100 ? ` • ${t.closed_pct}%` : ""}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-1 text-[10px] text-zinc-400 bg-zinc-950/60 rounded-xl p-2 tabular-nums" dir="ltr">
                    <div>E: {t.entry_price}</div>
                    <div>SL: {t.stop_loss_price ?? "—"}</div>
                    <div>TP: {t.take_profit_price ?? "—"}</div>
                  </div>

                  {t.checkins.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {t.checkins.map((c) => (
                        <span key={c.id} className="text-[10px] px-2 py-0.5 rounded-md bg-indigo-500/15 text-indigo-300 border border-indigo-500/25">
                          {c.phase === "pre_trade" ? "قبل" : c.phase === "in_trade" ? "حین" : "بعد"}: {c.primary_emotion || "—"}
                        </span>
                      ))}
                    </div>
                  )}

                  {t.duration_minutes !== null && (
                    <div className="text-[10px] text-zinc-500">مدت: {formatDuration(t.duration_minutes)}</div>
                  )}

                  <div className="flex gap-1.5 pt-1">
                    {isOpen && (
                      <button
                        type="button"
                        onClick={() => {
                          setExitTrade(t);
                          setExitPct(String(Math.max(1, Math.round(100 - t.closed_pct))));
                          setExitFeeRate(String(t.entry_fee_rate_pct));
                        }}
                        className="flex-1 py-1.5 rounded-lg bg-emerald-600/20 text-emerald-300 border border-emerald-500/30 text-[11px] font-medium flex items-center justify-center gap-1"
                      >
                        <LogOut className="w-3.5 h-3.5" /> ثبت خروج / پله‌ای
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setCheckinTrade(t);
                        setCheckinPhase(isOpen ? "in_trade" : "post_trade");
                      }}
                      className="flex-1 py-1.5 rounded-lg bg-indigo-600/20 text-indigo-300 border border-indigo-500/30 text-[11px] font-medium flex items-center justify-center gap-1"
                    >
                      <Brain className="w-3.5 h-3.5" /> چک‌این احساسی
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteTrade(t.id)}
                      className="px-2.5 py-1.5 rounded-lg bg-zinc-800/80 text-zinc-400 hover:text-rose-400"
                      aria-label="حذف ترید"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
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
          <label className="text-[11px] text-zinc-400">Exit Price
            <input dir="ltr" inputMode="decimal" className="input-base mt-1 tabular-nums" value={exitPrice} onChange={(e) => setExitPrice(e.target.value)} />
          </label>
          <label className="text-[11px] text-zinc-400">درصد خروج از مارجین (%)
            <input dir="ltr" inputMode="decimal" className="input-base mt-1 tabular-nums" value={exitPct} onChange={(e) => setExitPct(e.target.value)} />
          </label>
          <select className="input-base text-xs" value={exitType} onChange={(e) => setExitType(e.target.value as typeof exitType)}>
            <option value="TP">TP</option>
            <option value="SL">SL</option>
            <option value="BE">Break Even</option>
            <option value="MANUAL">بستن دستی</option>
            <option value="LIQ">Liquidation</option>
          </select>
          <select className="input-base text-xs" value={exitTracking} onChange={(e) => setExitTracking(e.target.value)}>
            {(vars.tracking ?? []).map((tr) => <option key={tr.id} value={tr.value}>{tr.label}</option>)}
          </select>
        </div>
        <input dir="ltr" inputMode="decimal" className="input-base text-xs" placeholder="Exit Fee %" value={exitFeeRate} onChange={(e) => setExitFeeRate(e.target.value)} />
        <input className="input-base text-xs" placeholder="یادداشت خروج" value={exitNote} onChange={(e) => setExitNote(e.target.value)} />

        <div className="pt-2 border-t border-zinc-800 space-y-2.5">
          <div className="text-xs font-semibold text-indigo-300">چک‌این احساسی و انضباط بعد پوزیشن</div>
          <select className="input-base text-xs" value={postEmotion} onChange={(e) => setPostEmotion(e.target.value)}>
            {mentalOptions.map((m) => <option key={m.value} value={m.value}>حس اصلی: {m.label}</option>)}
          </select>
          <ChipMultiSelect
            options={mentalOptions}
            selected={postEmotionTags}
            onToggle={(v) => setPostEmotionTags((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]))}
          />
          <ScorePicker label="پایبندی به قوانین" value={postRuleAdherence} onChange={setPostRuleAdherence} color="emerald" />
          <ScorePicker label="انرژی بعد ترید" value={postEnergy} onChange={setPostEnergy} color="sky" />
          <ScorePicker label="استرس بعد ترید" value={postStress} onChange={setPostStress} color="rose" />
          <ScorePicker label="اعتمادبه‌نفس" value={postConfidence} onChange={setPostConfidence} color="indigo" />
          <div className="flex gap-2 text-xs">
            <button type="button" onClick={() => setPostFollowedChecklist(!postFollowedChecklist)} className={`flex-1 py-1.5 rounded-lg border ${postFollowedChecklist ? "bg-emerald-600/20 border-emerald-500 text-emerald-200" : "bg-zinc-950 border-zinc-800 text-zinc-400"}`}>
              چک‌لیست رعایت شد
            </button>
            <button type="button" onClick={() => setPostFollowedPlan(!postFollowedPlan)} className={`flex-1 py-1.5 rounded-lg border ${postFollowedPlan ? "bg-emerald-600/20 border-emerald-500 text-emerald-200" : "bg-zinc-950 border-zinc-800 text-zinc-400"}`}>
              طبق پلن بود
            </button>
          </div>
          <div className="text-[11px] text-zinc-400">اشتباهات احتمالی:</div>
          <ChipMultiSelect
            options={mistakeOptions}
            selected={postMistakes}
            onToggle={(v) => setPostMistakes((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]))}
          />
          <textarea className="input-base text-xs min-h-14" placeholder="گفت‌وگوی درونی بعد پوزیشن..." value={postSelfTalk} onChange={(e) => setPostSelfTalk(e.target.value)} />
          <textarea className="input-base text-xs min-h-14" placeholder="درس کلیدی این معامله..." value={postLesson} onChange={(e) => setPostLesson(e.target.value)} />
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
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={() => setCheckinPhase("in_trade")} className={`py-2 rounded-xl text-xs border ${checkinPhase === "in_trade" ? "bg-amber-600/20 border-amber-500 text-amber-200" : "bg-zinc-950 border-zinc-800 text-zinc-400"}`}>حین معامله</button>
          <button type="button" onClick={() => setCheckinPhase("post_trade")} className={`py-2 rounded-xl text-xs border ${checkinPhase === "post_trade" ? "bg-indigo-600/20 border-indigo-500 text-indigo-200" : "bg-zinc-950 border-zinc-800 text-zinc-400"}`}>بعد بستن</button>
        </div>
        <select className="input-base text-xs" value={postEmotion} onChange={(e) => setPostEmotion(e.target.value)}>
          {mentalOptions.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
        <ChipMultiSelect
          options={mentalOptions}
          selected={postEmotionTags}
          onToggle={(v) => setPostEmotionTags((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]))}
        />
        <ScorePicker label="پایبندی به قوانین" value={postRuleAdherence} onChange={setPostRuleAdherence} color="emerald" />
        <ScorePicker label="استرس" value={postStress} onChange={setPostStress} color="rose" />
        <textarea className="input-base text-xs min-h-16" placeholder="احساس، محرک یا فکر..." value={postSelfTalk} onChange={(e) => setPostSelfTalk(e.target.value)} />
        <textarea className="input-base text-xs min-h-14" placeholder="درس..." value={postLesson} onChange={(e) => setPostLesson(e.target.value)} />
        <SubmitButton loading={saving} onClick={submitExtraCheckin}>ثبت چک‌این</SubmitButton>
      </BottomSheet>

      {/* Transfer Sheet */}
      <BottomSheet open={transferOpen} title="ثبت واریز / برداشت / Margin In-Out" onClose={() => setTransferOpen(false)}>
        <select className="input-base text-xs" value={trDirection} onChange={(e) => setTrDirection(e.target.value as typeof trDirection)}>
          <option value="deposit">واریز (Deposit)</option>
          <option value="withdrawal">برداشت (Withdrawal)</option>
          <option value="margin_in">افزایش مارجین (Margin In)</option>
          <option value="margin_out">کاهش مارجین (Margin Out)</option>
        </select>
        <input dir="ltr" inputMode="decimal" className="input-base tabular-nums" placeholder="مبلغ (USDT)" value={trAmount} onChange={(e) => setTrAmount(e.target.value)} />
        <input className="input-base text-xs" placeholder="توضیح..." value={trNote} onChange={(e) => setTrNote(e.target.value)} />
        <SubmitButton loading={saving} onClick={submitTransfer}>ثبت انتقال</SubmitButton>
      </BottomSheet>
    </div>
  );
}
