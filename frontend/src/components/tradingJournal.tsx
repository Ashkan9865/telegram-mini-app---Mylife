import React, { useCallback, useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { api } from "../lib/api";
import { SectionTitle, SuggestionInput } from "./ui";
import {
  DISCIPLINE_CRITERIA,
  SCREENSHOT_STAGES,
  SESSION_SUGGESTIONS,
  barHeightPct,
  chartPoints,
  disciplineScore,
  emptyExecution,
  fmtSigned,
  gregorianLabel,
  overviewQuery,
  qualityLabel,
  sampleWarningLabel,
  type ExecutionEvaluation,
} from "../lib/tradingJournal";

/**
 * Trading journal V1.2.0 panel, mounted inside TradingTab.
 * Trade creation / exits / psychology check-ins stay in the existing tab;
 * this panel adds analytics, versioned strategies/setups, execution &
 * discipline evaluation, staged screenshots, risk limits, backtest
 * separation and CSV/TSV import. Trading dates are Gregorian.
 */

type ToastFn = (msg: string, err?: boolean) => void;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/**
 * V1.2.3 declutter: categorized foldable section. Children mount on first
 * open and stay mounted (hidden) afterwards, preserving form state.
 */
function Fold({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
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

function LineChart({ title, values, color }: { title: string; values: number[]; color: string }) {
  const { points, min, max } = chartPoints(values, 320, 90);
  return (
    <div className="card p-3 space-y-1">
      <div className="flex justify-between text-[11px] text-zinc-400">
        <span className="font-semibold text-zinc-200">{title}</span>
        <span dir="ltr" className="tabular-nums">{fmtSigned(min)} … {fmtSigned(max)}</span>
      </div>
      {values.length < 2 ? (
        <p className="text-[11px] text-zinc-500">برای نمودار حداقل ۲ معامله بسته لازم است.</p>
      ) : (
        <svg viewBox="0 0 320 90" className="w-full h-20" role="img" aria-label={title}>
          <polyline points={points} fill="none" stroke={color} strokeWidth="2" />
        </svg>
      )}
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-zinc-950/70 rounded-xl px-2 py-2 text-center">
      <div className="text-[11px] text-zinc-400">{label}</div>
      <div dir="ltr" className="text-sm font-bold tabular-nums text-zinc-100">{value}</div>
    </div>
  );
}

export function TradingJournalPanel({ onToast }: { onToast: ToastFn }) {
  const [data, setData] = useState<Any>(null);
  const [err, setErr] = useState("");
  const [mode, setMode] = useState("live");
  const [filters, setFilters] = useState({ from: "", to: "", strategy: "", setup: "", session: "", symbol: "", timeframe: "", side: "" });
  const [period, setPeriod] = useState<"daily" | "weekly" | "monthly">("daily");
  const [strategies, setStrategies] = useState<Any[]>([]);
  const [setups, setSetups] = useState<Any[]>([]);
  const [selectedTrade, setSelectedTrade] = useState<Any>(null);
  const [execution, setExecution] = useState<ExecutionEvaluation>(emptyExecution());
  const [tradeFields, setTradeFields] = useState({ session: "", setup: "", strategy_id: "", setup_id: "", is_backtest: false, backtest_label: "" });
  const [screenshots, setScreenshots] = useState<Any[]>([]);
  const [shot, setShot] = useState({ stage: "pre", url: "", note: "" });
  const [defForm, setDefForm] = useState({ kind: "strategies", id: "", name: "", description: "", strategy_id: "", entry_rules: "", exit_rules: "", risk_rules: "", invalidation: "", notes: "" });
  const [versions, setVersions] = useState<Any[]>([]);
  const [riskForm, setRiskForm] = useState<Record<string, string>>({});
  const [weightsForm, setWeightsForm] = useState<Record<string, string>>({});
  const [importText, setImportText] = useState("");
  const [preview, setPreview] = useState<Any>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [overview, strats, stps] = await Promise.all([
        api.get<Any>(overviewQuery({ mode, ...filters })),
        api.get<Any>("/api/trading-journal/strategies"),
        api.get<Any>("/api/trading-journal/setups"),
      ]);
      setData(overview);
      setStrategies(strats.items ?? []);
      setSetups(stps.items ?? []);
      setErr("");
      const lim = overview.risk_limits ?? {};
      setRiskForm({
        max_risk_per_trade_pct: lim.maxRiskPerTradePct ?? "",
        max_daily_loss_usdt: lim.maxDailyLossUsdt ?? "",
        max_weekly_loss_usdt: lim.maxWeeklyLossUsdt ?? "",
        max_open_positions: lim.maxOpenPositions ?? "",
        max_trades_per_day: lim.maxTradesPerDay ?? "",
        max_consecutive_losses: lim.maxConsecutiveLosses ?? "",
      });
      setWeightsForm(Object.fromEntries(DISCIPLINE_CRITERIA.map((c) => [c.key, lim.disciplineWeights?.[c.key] ?? ""])));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "خطا در بارگذاری ژورنال ترید");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, JSON.stringify(filters)]);

  useEffect(() => { void load(); }, [load]);

  const run = async (fn: () => Promise<void>, okMsg: string) => {
    setBusy(true);
    try { await fn(); onToast(okMsg); await load(); }
    catch (e) { onToast(e instanceof Error ? e.message : "خطا", true); }
    finally { setBusy(false); }
  };

  const pickTrade = async (t: Any) => {
    setSelectedTrade(t);
    setExecution({ ...emptyExecution(), ...(t.execution ?? {}) });
    setTradeFields({
      session: t.session ?? "", setup: t.setup ?? "",
      strategy_id: t.strategy_id ? String(t.strategy_id) : "",
      setup_id: t.setup_id ? String(t.setup_id) : "",
      is_backtest: Boolean(t.is_backtest), backtest_label: "",
    });
    try {
      const res = await api.get<Any>(`/api/trading-journal/trades/${t.id}/screenshots`);
      setScreenshots(res.items ?? []);
    } catch { setScreenshots([]); }
  };

  if (err && !data) {
    return (
      <div className="card p-4 space-y-2">
        <SectionTitle>ژورنال پیشرفته ترید (V1.2.0)</SectionTitle>
        <p className="text-xs text-rose-300">{err}</p>
        <button type="button" className="min-h-11 px-4 rounded-xl bg-zinc-800 text-xs" onClick={() => void load()}>تلاش دوباره</button>
      </div>
    );
  }
  if (!data) return <div className="card p-4 text-xs text-zinc-400">در حال بارگذاری ژورنال ترید…</div>;

  const m = data.metrics;
  const opts = data.filter_options ?? {};
  const toSuggestions = (xs: string[] = []) => xs.map((v) => ({ value: v }));
  const periods: Any[] = data.periods?.[period] ?? [];
  const disc = disciplineScore(execution.scores, execution.weights, data.risk_limits?.disciplineWeights ?? {});

  const groupTable = (title: string, rows: Any[] = []) => (
    <div className="card p-3 space-y-1.5">
      <SectionTitle>{title}</SectionTitle>
      {rows.length === 0 ? <p className="text-[11px] text-zinc-500">داده‌ای نیست.</p> : rows.map((r) => (
        <div key={r.value} className="flex items-center justify-between gap-2 text-[11px] bg-zinc-950/60 rounded-lg px-2 py-1.5">
          <span className="min-w-0 truncate text-zinc-200">{r.value}
            <span className="text-zinc-500"> • {sampleWarningLabel(r.sampleWarning, r.n)}</span></span>
          <span dir="ltr" className="shrink-0 tabular-nums text-zinc-300">
            WR {r.winRatePct ?? "—"}% • ExpR {fmtSigned(r.expectancyR, 3)} • PF {r.profitFactor ?? "—"} • {fmtSigned(r.netPnl)}$
          </span>
        </div>
      ))}
      <p className="text-[11px] text-zinc-500">رتبه‌بندی بر اساس حجم نمونه و امید ریاضی R است، نه فقط Win Rate.</p>
    </div>
  );

  const patternBlock = (title: string, rows: Any[] = []) => (
    <div className="space-y-1">
      <div className="text-xs font-semibold text-zinc-200">{title}</div>
      {rows.length === 0 ? <p className="text-[11px] text-zinc-500">داده ثبت نشده است.</p> : rows.map((r) => (
        <div key={r.bucket} className="flex justify-between gap-2 text-[11px] bg-zinc-950/60 rounded-lg px-2 py-1.5">
          <span className="text-zinc-200">{r.bucket}
            {r.insufficientData && <span className="text-amber-300"> • داده ناکافی</span>}</span>
          <span dir="ltr" className="tabular-nums text-zinc-300">
            n={r.n} • WR {r.winRatePct ?? "—"}% • avgR {fmtSigned(r.avgR, 3)} • range {fmtSigned(r.minNetPnl)}…{fmtSigned(r.maxNetPnl)}
          </span>
        </div>
      ))}
    </div>
  );

  const saveDefinition = () => run(async () => {
    const payload: Any = {
      name: defForm.name, description: defForm.description,
      entry_rules: defForm.entry_rules, exit_rules: defForm.exit_rules,
      risk_rules: defForm.risk_rules, invalidation: defForm.invalidation, notes: defForm.notes,
    };
    if (defForm.kind === "setups") payload.strategy_id = defForm.strategy_id ? Number(defForm.strategy_id) : null;
    if (defForm.id) await api.patch(`/api/trading-journal/${defForm.kind}/${defForm.id}`, payload);
    else await api.post(`/api/trading-journal/${defForm.kind}`, payload);
    setDefForm({ ...defForm, id: "", name: "", description: "", entry_rules: "", exit_rules: "", risk_rules: "", invalidation: "", notes: "" });
    setVersions([]);
  }, "ذخیره شد؛ ویرایش قوانین نسخه جدید می‌سازد و تاریخچه حفظ می‌شود");

  const editDefinition = async (kind: string, item: Any) => {
    setDefForm({
      kind, id: String(item.id), name: item.name ?? "", description: item.description ?? "",
      strategy_id: item.strategy_id ? String(item.strategy_id) : "",
      entry_rules: item.entry_rules ?? "", exit_rules: item.exit_rules ?? "",
      risk_rules: item.risk_rules ?? "", invalidation: item.invalidation ?? "", notes: item.notes ?? "",
    });
    try {
      const res = await api.get<Any>(`/api/trading-journal/${kind}/${item.id}/versions`);
      setVersions(res.items ?? []);
    } catch { setVersions([]); }
  };

  return (
    <div className="space-y-4">
      <Fold title="تحلیل و گزارش‌ها" hint="عملکرد واقعی/بک‌تست، نمودارها، تفکیک‌ها و الگوها">
      <div className="card p-3.5 space-y-3">
        <SectionTitle>عملکرد و مقایسه واقعی / بک‌تست</SectionTitle>
        <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="حالت داده">
          {([["live", "معاملات واقعی"], ["backtest", "بک‌تست"], ["all", "همه"]] as const).map(([v, label]) => (
            <button key={v} type="button" aria-pressed={mode === v} onClick={() => setMode(v)}
              className={`min-h-11 rounded-xl text-xs border ${mode === v ? "bg-indigo-600 text-white border-indigo-500" : "bg-zinc-950 border-zinc-800 text-zinc-400"}`}>{label}</button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-[11px] text-zinc-400">از تاریخ (میلادی)
            <input type="date" dir="ltr" className="input-base mt-1 min-h-11" value={filters.from}
              onChange={(e) => setFilters({ ...filters, from: e.target.value })} /></label>
          <label className="text-[11px] text-zinc-400">تا تاریخ (میلادی)
            <input type="date" dir="ltr" className="input-base mt-1 min-h-11" value={filters.to}
              onChange={(e) => setFilters({ ...filters, to: e.target.value })} /></label>
          <div className="text-[11px] text-zinc-400">استراتژی
            <SuggestionInput onlyWhileTyping ariaLabel="فیلتر استراتژی" placeholder="تایپ کن…" value={filters.strategy}
              onChange={(v) => setFilters({ ...filters, strategy: v })} suggestions={toSuggestions(opts.strategies)} /></div>
          <div className="text-[11px] text-zinc-400">ستاپ
            <SuggestionInput onlyWhileTyping ariaLabel="فیلتر ستاپ" placeholder="تایپ کن…" value={filters.setup}
              onChange={(v) => setFilters({ ...filters, setup: v })} suggestions={toSuggestions(opts.setups)} /></div>
          <div className="text-[11px] text-zinc-400">سشن
            <SuggestionInput onlyWhileTyping ariaLabel="فیلتر سشن" placeholder="لندن، نیویورک…" value={filters.session}
              onChange={(v) => setFilters({ ...filters, session: v })} suggestions={[...SESSION_SUGGESTIONS, ...toSuggestions(opts.sessions)]} /></div>
          <div className="text-[11px] text-zinc-400">نماد
            <SuggestionInput onlyWhileTyping ariaLabel="فیلتر نماد" placeholder="BTCUSDT…" value={filters.symbol}
              onChange={(v) => setFilters({ ...filters, symbol: v })} suggestions={toSuggestions(opts.symbols)} /></div>
          <div className="text-[11px] text-zinc-400">تایم‌فریم
            <SuggestionInput onlyWhileTyping ariaLabel="فیلتر تایم‌فریم" placeholder="1h…" value={filters.timeframe}
              onChange={(v) => setFilters({ ...filters, timeframe: v })} suggestions={toSuggestions(opts.timeframes)} /></div>
          <label className="text-[11px] text-zinc-400">جهت
            <select className="input-base mt-1 min-h-11" value={filters.side}
              onChange={(e) => setFilters({ ...filters, side: e.target.value })}>
              <option value="">همه</option><option value="LONG">LONG</option><option value="SHORT">SHORT</option>
            </select></label>
        </div>
        <div className="grid grid-cols-4 gap-1.5">
          <Metric label="بسته / باز" value={`${m.closed} / ${m.open}`} />
          <Metric label="Win Rate" value={m.winRatePct === null ? "—" : `${m.winRatePct}%`} />
          <Metric label="Profit Factor" value={m.profitFactor ?? "—"} />
          <Metric label="Net PnL $" value={fmtSigned(m.netPnl)} />
          <Metric label="Avg Win $" value={fmtSigned(m.avgWin)} />
          <Metric label="Avg Loss $" value={fmtSigned(m.avgLoss)} />
          <Metric label="Expectancy $" value={fmtSigned(m.expectancyUsdt)} />
          <Metric label="Expectancy R" value={fmtSigned(m.expectancyR, 3)} />
          <Metric label="Total R" value={fmtSigned(m.totalR, 2)} />
          <Metric label="Max DD $" value={fmtSigned(-m.maxDrawdownUsdt)} />
          <Metric label="Max DD %" value={m.maxDrawdownPct === null ? "—" : `${m.maxDrawdownPct}%`} />
          <Metric label="رشته برد/ضرر" value={`${m.maxWinStreak} / ${m.maxLossStreak}`} />
          <Metric label="Gross $" value={fmtSigned(m.grossPnl)} />
          <Metric label="Fees+Funding $" value={fmtSigned(-(m.fees + m.funding))} />
          <Metric label="میانگین انضباط" value={m.avgDiscipline === null ? "—" : `${m.avgDiscipline} (n=${m.disciplineSample})`} />
          <Metric label="برد/ضرر/سربه‌سر" value={`${m.wins}/${m.losses}/${m.breakevens}`} />
        </div>
        <p className="text-[11px] text-zinc-500">
          مقایسه واقعی و بک‌تست — واقعی: n={data.comparison.live.closed}، ExpR={fmtSigned(data.comparison.live.expectancyR, 3)}؛
          بک‌تست: n={data.comparison.backtest.closed}، ExpR={fmtSigned(data.comparison.backtest.expectancyR, 3)}.
          بک‌تست جدا نگه داشته می‌شود و وارد آمار واقعی نمی‌شود.
        </p>
      </div>

      <LineChart title="Equity (سود تجمعی)" values={(data.equity ?? []).map((p: Any) => p.equity)} color="#818cf8" />
      <LineChart title="Drawdown ($)" values={(data.equity ?? []).map((p: Any) => -p.drawdownUsdt)} color="#fb7185" />
      <LineChart title="Cumulative R" values={(data.equity ?? []).map((p: Any) => p.cumR)} color="#34d399" />
      <LineChart title="روند Win Rate (۱۰ معامله آخر)" values={(data.trend ?? []).map((p: Any) => p.winRatePct ?? 0)} color="#fbbf24" />
      <LineChart title="روند Expectancy R (۱۰ معامله آخر)" values={(data.trend ?? []).map((p: Any) => p.expectancyR ?? 0)} color="#38bdf8" />

      <div className="card p-3 space-y-2">
        <div className="grid grid-cols-3 gap-1.5">
          {([["daily", "روزانه"], ["weekly", "هفتگی"], ["monthly", "ماهانه"]] as const).map(([v, label]) => (
            <button key={v} type="button" aria-pressed={period === v} onClick={() => setPeriod(v)}
              className={`min-h-11 rounded-xl text-xs border ${period === v ? "bg-indigo-600 text-white border-indigo-500" : "bg-zinc-950 border-zinc-800 text-zinc-400"}`}>PnL {label}</button>
          ))}
        </div>
        {periods.length === 0 ? <p className="text-[11px] text-zinc-500">معامله بسته‌ای نیست.</p> : (
          <div className="flex items-end gap-1 h-24 overflow-x-auto" dir="ltr">
            {periods.slice(-60).map((p) => (
              <div key={p.period} className="flex flex-col items-center gap-1 shrink-0 w-8" title={`${p.period}: ${fmtSigned(p.netPnl)}$ (${p.trades})`}>
                <div className={`w-5 rounded-t ${p.netPnl >= 0 ? "bg-emerald-500/70" : "bg-rose-500/70"}`}
                  style={{ height: `${Math.max(4, barHeightPct(p.netPnl, periods.map((x) => x.netPnl)) * 0.7)}px` }} />
                <span className="text-[9px] text-zinc-500 rotate-0">{String(p.period).slice(5)}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {groupTable("تحلیل استراتژی‌ها", data.groups?.by_strategy)}
      {groupTable("تحلیل ستاپ‌ها", data.groups?.by_setup)}
      {groupTable("تحلیل سشن‌ها", data.groups?.by_session)}
      {groupTable("تحلیل نماد / تایم‌فریم / جهت", [...(data.groups?.by_symbol ?? []), ...(data.groups?.by_timeframe ?? []), ...(data.groups?.by_side ?? [])])}

      <div className="card p-3.5 space-y-2">
        <SectionTitle>ماتریس اجرا × نتیجه</SectionTitle>
        <div className="grid grid-cols-3 gap-1.5 text-center text-[11px]">
          <div className="text-zinc-500">اجرا \ نتیجه</div><div className="text-emerald-300">برد</div><div className="text-rose-300">ضرر</div>
          {(["good", "poor"] as const).map((q) => (
            <React.Fragment key={q}>
              <div className="text-zinc-300 py-2">{qualityLabel(q)}</div>
              {(["win", "loss"] as const).map((o) => (
                <div key={o} className="bg-zinc-950/70 rounded-xl py-2 tabular-nums" dir="ltr">
                  n={data.matrix[q][o].n} • {fmtSigned(data.matrix[q][o].netPnl)}$ • avgR {fmtSigned(data.matrix[q][o].avgR, 2)}
                </div>
              ))}
            </React.Fragment>
          ))}
        </div>
        <p className="text-[11px] text-zinc-500">
          اجرای متوسط: {data.matrix.neutral} • ارزیابی‌نشده: {data.matrix.unrated}.
          برد با اجرای ضعیف شانس است، ضرر با اجرای خوب هزینه‌ی سیستم.
        </p>
      </div>

      <div className="card p-3.5 space-y-3">
        <SectionTitle>الگوها (خواب، استرس، حال، رشته، سشن…)</SectionTitle>
        <p className="text-[11px] text-amber-200/80">{data.patterns?.note}</p>
        {patternBlock("خواب شب قبل", data.patterns?.sleep)}
        {patternBlock("استرس قبل از معامله", data.patterns?.stress)}
        {patternBlock("حال / مود", data.patterns?.mood)}
        {patternBlock("اعتمادبه‌نفس قبل از معامله", data.patterns?.confidence)}
        {patternBlock("رشته قبل از معامله", data.patterns?.streakBefore)}
        {patternBlock("سشن", data.patterns?.session)}
        {patternBlock("تعداد معامله در روز", data.patterns?.tradesPerDay)}
      </div>

      </Fold>

      <Fold title="ریسک و سقف‌ها" hint="تنظیمات: سقف ضرر، ریسک هر معامله و وزن انضباط">
      <div className="card p-3.5 space-y-3">
        <SectionTitle>ریسک و سقف‌ها</SectionTitle>
        <div className="grid grid-cols-3 gap-1.5">
          <Metric label="میانگین ریسک ٪" value={data.risk.avgRiskPct ?? "—"} />
          <Metric label="بیشترین ریسک ٪" value={data.risk.maxRiskPct ?? "—"} />
          <Metric label="پوزیشن باز" value={String(data.risk.openPositions)} />
          <Metric label="معامله امروز" value={String(data.risk.tradesToday)} />
          <Metric label="PnL امروز $" value={fmtSigned(data.risk.pnlToday)} />
          <Metric label="PnL هفته $" value={fmtSigned(data.risk.pnlThisWeek)} />
        </div>
        {(data.risk.alerts ?? []).map((a: Any) => (
          <p key={a.code} className={`text-xs rounded-xl px-3 py-2 ${a.level === "breach" ? "bg-rose-600/15 text-rose-200" : "bg-amber-600/15 text-amber-200"}`}>
            ⚠ {a.message} (مقدار: {a.value}، سقف: {a.limit})
          </p>
        ))}
        <div className="grid grid-cols-2 gap-2">
          {([
            ["max_risk_per_trade_pct", "سقف ریسک هر معامله (٪ حساب)"],
            ["max_daily_loss_usdt", "سقف ضرر روزانه ($)"],
            ["max_weekly_loss_usdt", "سقف ضرر هفتگی ($)"],
            ["max_open_positions", "سقف پوزیشن باز"],
            ["max_trades_per_day", "سقف معامله در روز"],
            ["max_consecutive_losses", "سقف ضرر پیاپی"],
          ] as const).map(([key, label]) => (
            <label key={key} className="text-[11px] text-zinc-400">{label}
              <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" placeholder="بدون سقف"
                value={riskForm[key] ?? ""} onChange={(e) => setRiskForm({ ...riskForm, [key]: e.target.value })} /></label>
          ))}
        </div>
        <div className="space-y-1.5">
          <div className="text-[11px] text-zinc-400">وزن معیارهای انضباط (خالی = وزن برابر)</div>
          <div className="grid grid-cols-2 gap-2">
            {DISCIPLINE_CRITERIA.map((c) => (
              <label key={c.key} className="text-[11px] text-zinc-400">{c.label}
                <input dir="ltr" inputMode="decimal" className="input-base mt-1 min-h-11 tabular-nums" placeholder="1"
                  value={weightsForm[c.key] ?? ""} onChange={(e) => setWeightsForm({ ...weightsForm, [c.key]: e.target.value })} /></label>
            ))}
          </div>
        </div>
        <button type="button" disabled={busy} className="min-h-11 w-full rounded-xl bg-indigo-600 text-white text-xs font-semibold"
          onClick={() => run(async () => {
            const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));
            await api.put("/api/trading-journal/risk-limits", {
              account_id: 1,
              max_risk_per_trade_pct: numOrNull(riskForm.max_risk_per_trade_pct ?? ""),
              max_daily_loss_usdt: numOrNull(riskForm.max_daily_loss_usdt ?? ""),
              max_weekly_loss_usdt: numOrNull(riskForm.max_weekly_loss_usdt ?? ""),
              max_open_positions: numOrNull(riskForm.max_open_positions ?? ""),
              max_trades_per_day: numOrNull(riskForm.max_trades_per_day ?? ""),
              max_consecutive_losses: numOrNull(riskForm.max_consecutive_losses ?? ""),
              discipline_weights: Object.fromEntries(
                Object.entries(weightsForm).filter(([, v]) => v.trim() !== "").map(([k, v]) => [k, Number(v)])
              ),
            });
          }, "سقف‌های ریسک ذخیره شد")}>ذخیره سقف‌های ریسک</button>
      </div>

      </Fold>

      <Fold title="استراتژی‌ها و ستاپ‌ها" hint="تنظیمات: تعریف نسخه‌دار قوانین ورود، خروج و ریسک">
      <div className="card p-3.5 space-y-3">
        <SectionTitle>استراتژی‌ها و ستاپ‌ها (نسخه‌دار)</SectionTitle>
        {([["strategies", "استراتژی", strategies], ["setups", "ستاپ", setups]] as const).map(([kind, label, items]) => (
          <div key={kind} className="space-y-1.5">
            <div className="text-xs font-semibold text-zinc-200">{label}‌ها</div>
            {items.length === 0 ? <p className="text-[11px] text-zinc-500">هنوز {label}ی تعریف نشده است.</p> : items.map((item: Any) => (
              <div key={item.id} className="flex items-center justify-between gap-2 bg-zinc-950/60 rounded-xl px-3 py-2 text-xs">
                <span className="min-w-0 truncate text-zinc-200">{item.name}
                  <span className="text-zinc-500"> • نسخه {item.current_version}{item.is_active ? "" : " • غیرفعال"}</span></span>
                <span className="flex gap-1.5 shrink-0">
                  <button type="button" className="min-h-11 px-3 rounded-lg bg-zinc-800 text-[11px]" onClick={() => void editDefinition(kind, item)}>ویرایش/نسخه‌ها</button>
                  <button type="button" className="min-h-11 px-3 rounded-lg bg-rose-600/20 text-rose-200 text-[11px]"
                    onClick={() => run(async () => { await api.del(`/api/trading-journal/${kind}/${item.id}`); }, "حذف شد (تاریخچه معاملات حفظ می‌شود)")}>حذف</button>
                </span>
              </div>
            ))}
          </div>
        ))}
        <div className="grid grid-cols-2 gap-1.5">
          {([["strategies", "استراتژی جدید/ویرایش"], ["setups", "ستاپ جدید/ویرایش"]] as const).map(([kind, label]) => (
            <button key={kind} type="button" aria-pressed={defForm.kind === kind}
              onClick={() => setDefForm({ ...defForm, kind, id: "" })}
              className={`min-h-11 rounded-xl text-xs border ${defForm.kind === kind ? "bg-indigo-600 text-white border-indigo-500" : "bg-zinc-950 border-zinc-800 text-zinc-400"}`}>{label}</button>
          ))}
        </div>
        <label className="block text-[11px] text-zinc-400">نام
          <input className="input-base mt-1 min-h-11" value={defForm.name} onChange={(e) => setDefForm({ ...defForm, name: e.target.value })} /></label>
        {defForm.kind === "setups" && (
          <label className="block text-[11px] text-zinc-400">استراتژی والد (اختیاری)
            <select className="input-base mt-1 min-h-11" value={defForm.strategy_id}
              onChange={(e) => setDefForm({ ...defForm, strategy_id: e.target.value })}>
              <option value="">بدون استراتژی</option>
              {strategies.map((s: Any) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select></label>
        )}
        {([
          ["description", "توضیح"], ["entry_rules", "قوانین ورود"], ["exit_rules", "قوانین خروج"],
          ["risk_rules", "قوانین ریسک"], ["invalidation", "ابطال ستاپ"], ["notes", "یادداشت"],
        ] as const).map(([key, label]) => (
          <label key={key} className="block text-[11px] text-zinc-400">{label}
            <textarea className="input-base mt-1 text-xs min-h-12" value={defForm[key]}
              onChange={(e) => setDefForm({ ...defForm, [key]: e.target.value })} /></label>
        ))}
        <button type="button" disabled={busy || !defForm.name.trim()}
          className="min-h-11 w-full rounded-xl bg-emerald-600 text-white text-xs font-semibold disabled:opacity-50"
          onClick={saveDefinition}>{defForm.id ? "ذخیره (قوانین جدید = نسخه جدید)" : "ساخت"}</button>
        {versions.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-zinc-200">تاریخچه نسخه‌ها</div>
            {versions.map((v: Any) => (
              <div key={v.id} className="text-[11px] bg-zinc-950/60 rounded-lg px-2 py-1.5 text-zinc-300">
                نسخه {v.version} • {gregorianLabel(String(v.created_at ?? "").slice(0, 10))}
                {v.entry_rules ? ` • ورود: ${v.entry_rules}` : ""}{v.risk_rules ? ` • ریسک: ${v.risk_rules}` : ""}
              </div>
            ))}
          </div>
        )}
      </div>

      </Fold>

      <Fold title="ارزیابی اجرا و جزئیات هر معامله" hint="اسکرین‌شات‌ها فقط داخل جزئیات همان معامله دیده می‌شوند">
      <div className="card p-3.5 space-y-2">
        <SectionTitle>معاملات (برای ارزیابی اجرا و اسکرین‌شات انتخاب کن)</SectionTitle>
        {(data.trades ?? []).length === 0 ? <p className="text-[11px] text-zinc-500">معامله‌ای با این فیلتر نیست.</p> :
          (data.trades as Any[]).map((t) => (
            <button key={t.id} type="button" onClick={() => void pickTrade(t)}
              className={`w-full text-right rounded-xl px-3 py-2 text-xs border ${selectedTrade?.id === t.id ? "border-indigo-500 bg-indigo-600/10" : "border-zinc-800 bg-zinc-950/60"}`}>
              <span className="flex justify-between gap-2">
                <span className="text-zinc-200">#{t.trade_number ?? t.id} {t.symbol} {t.side}
                  {t.is_backtest ? " • بک‌تست" : ""} • {gregorianLabel(t.date)} • {t.session || "بدون سشن"}</span>
                <span dir="ltr" className={`tabular-nums font-bold ${t.net_pnl_usdt >= 0 ? "text-emerald-400" : "text-rose-400"}`}>{fmtSigned(t.net_pnl_usdt)}$</span>
              </span>
              <span className="block text-[11px] text-zinc-500">
                {t.strategy || "بدون استراتژی"} / {t.setup || "بدون ستاپ"} • {t.timeframe} • ورود {t.entry_price}
                {t.stop_loss_price ? ` • SL ${t.stop_loss_price}` : ""}{t.take_profit_price ? ` • TP ${t.take_profit_price}` : ""}
                {t.avg_exit_price ? ` • خروج ${t.avg_exit_price}` : ""} • ریسک {t.risk_amount_usdt ?? "—"}$
                • کارمزد {fmtSigned(-t.fees_usdt)}$ • انضباط {t.discipline ?? "—"} ({qualityLabel(t.quality)})
              </span>
            </button>
          ))}
        <p className="text-[11px] text-zinc-500">خروج‌های جزئی و روان‌شناسی قبل/حین/بعد در فرم اصلی معامله (بالای همین تب) ثبت می‌شوند.</p>
      </div>

      {selectedTrade && (
        <div className="card p-3.5 space-y-3">
          <SectionTitle>ژورنال معامله #{selectedTrade.trade_number ?? selectedTrade.id} — {selectedTrade.symbol}</SectionTitle>
          <div className="grid grid-cols-2 gap-2">
            <div className="text-[11px] text-zinc-400">سشن
              <SuggestionInput onlyWhileTyping ariaLabel="سشن معامله" placeholder="لندن، نیویورک…" value={tradeFields.session}
                onChange={(v) => setTradeFields({ ...tradeFields, session: v })} suggestions={SESSION_SUGGESTIONS} /></div>
            <div className="text-[11px] text-zinc-400">ستاپ (متن آزاد)
              <SuggestionInput onlyWhileTyping ariaLabel="ستاپ معامله" placeholder="تایپ کن…" value={tradeFields.setup}
                onChange={(v) => setTradeFields({ ...tradeFields, setup: v })} suggestions={toSuggestions(opts.setups)} /></div>
            <label className="text-[11px] text-zinc-400">استراتژی تعریف‌شده
              <select className="input-base mt-1 min-h-11" value={tradeFields.strategy_id}
                onChange={(e) => setTradeFields({ ...tradeFields, strategy_id: e.target.value })}>
                <option value="">بدون پیوند</option>
                {strategies.map((s: Any) => <option key={s.id} value={s.id}>{s.name} (نسخه {s.current_version})</option>)}
              </select></label>
            <label className="text-[11px] text-zinc-400">ستاپ تعریف‌شده
              <select className="input-base mt-1 min-h-11" value={tradeFields.setup_id}
                onChange={(e) => setTradeFields({ ...tradeFields, setup_id: e.target.value })}>
                <option value="">بدون پیوند</option>
                {setups.map((s: Any) => <option key={s.id} value={s.id}>{s.name} (نسخه {s.current_version})</option>)}
              </select></label>
          </div>
          <label className="flex items-center gap-2 text-xs text-zinc-300 min-h-11">
            <input type="checkbox" className="w-5 h-5" checked={tradeFields.is_backtest}
              onChange={(e) => setTradeFields({ ...tradeFields, is_backtest: e.target.checked })} />
            این معامله بک‌تست است (از آمار واقعی جدا می‌شود)
          </label>
          <div className="space-y-2">
            <div className="text-xs font-semibold text-zinc-200">
              ارزیابی اجرا و انضباط — مستقل از سود/ضرر
              <span dir="ltr" className="tabular-nums text-indigo-300"> {disc.score === null ? "—" : `${disc.score}/100`} ({qualityLabel(disc.quality)})</span>
            </div>
            {DISCIPLINE_CRITERIA.map((c) => (
              <div key={c.key} className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-zinc-300">{c.label}</span>
                <span className="flex gap-1">
                  {[0, 1, 2].map((v) => (
                    <button key={v} type="button" aria-pressed={execution.scores[c.key] === v}
                      aria-label={`${c.label}: ${v}`}
                      onClick={() => setExecution({
                        ...execution,
                        scores: { ...execution.scores, [c.key]: execution.scores[c.key] === v ? null : v },
                      })}
                      className={`min-w-11 min-h-11 rounded-lg text-xs border ${execution.scores[c.key] === v ? "bg-indigo-600 text-white border-indigo-500" : "bg-zinc-950 border-zinc-800 text-zinc-400"}`}>{v}</button>
                  ))}
                </span>
              </div>
            ))}
            <p className="text-[11px] text-zinc-500">۰ = نقض شد، ۱ = نصفه، ۲ = طبق پلن. معیار ارزیابی‌نشده صفر حساب نمی‌شود.</p>
            {([
              ["strengths", "نقاط قوت اجرا"], ["improvements", "چه چیزی را اصلاح می‌کنم"], ["note", "یادداشت ارزیابی"],
            ] as const).map(([key, label]) => (
              <label key={key} className="block text-[11px] text-zinc-400">{label}
                <textarea className="input-base mt-1 text-xs min-h-12" value={execution[key]}
                  onChange={(e) => setExecution({ ...execution, [key]: e.target.value })} /></label>
            ))}
          </div>
          <button type="button" disabled={busy}
            className="min-h-11 w-full rounded-xl bg-indigo-600 text-white text-xs font-semibold"
            onClick={() => run(async () => {
              await api.patch(`/api/trading-journal/trades/${selectedTrade.id}/journal`, {
                session: tradeFields.session,
                setup: tradeFields.setup,
                strategy_id: tradeFields.strategy_id ? Number(tradeFields.strategy_id) : null,
                setup_id: tradeFields.setup_id ? Number(tradeFields.setup_id) : null,
                is_backtest: tradeFields.is_backtest,
                backtest_label: tradeFields.backtest_label,
                execution,
              });
            }, "ژورنال معامله ذخیره شد")}>ذخیره ژورنال معامله</button>

          <div className="space-y-2 pt-2 border-t border-zinc-800">
            <div className="text-xs font-semibold text-zinc-200">اسکرین‌شات‌ها (لینک + یادداشت)</div>
            {screenshots.length === 0 ? <p className="text-[11px] text-zinc-500">اسکرین‌شاتی ثبت نشده است.</p> :
              screenshots.map((s: Any, i: number) => (
                <div key={s.id ?? `legacy-${i}`} className="flex items-center justify-between gap-2 bg-zinc-950/60 rounded-xl px-3 py-2 text-[11px]">
                  <span className="min-w-0 truncate">
                    {SCREENSHOT_STAGES.find((x) => x.value === s.stage)?.label ?? s.stage}
                    {s.legacy ? " (لینک قبلی)" : ""} —{" "}
                    <a href={s.url} target="_blank" rel="noreferrer" className="text-indigo-300 underline" dir="ltr">{s.url}</a>
                    {s.note ? <span className="block text-zinc-400">{s.note}</span> : null}
                  </span>
                  {!s.legacy && (
                    <button type="button" className="min-h-11 px-3 rounded-lg bg-rose-600/20 text-rose-200 shrink-0"
                      onClick={() => run(async () => {
                        await api.del(`/api/trading-journal/screenshots/${s.id}`);
                        const res = await api.get<Any>(`/api/trading-journal/trades/${selectedTrade.id}/screenshots`);
                        setScreenshots(res.items ?? []);
                      }, "اسکرین‌شات حذف شد")}>حذف</button>
                  )}
                </div>
              ))}
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[11px] text-zinc-400">مرحله
                <select className="input-base mt-1 min-h-11" value={shot.stage}
                  onChange={(e) => setShot({ ...shot, stage: e.target.value })}>
                  {SCREENSHOT_STAGES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select></label>
              <label className="text-[11px] text-zinc-400">لینک تصویر
                <input dir="ltr" className="input-base mt-1 min-h-11 text-xs" placeholder="https://…" value={shot.url}
                  onChange={(e) => setShot({ ...shot, url: e.target.value })} /></label>
            </div>
            <label className="block text-[11px] text-zinc-400">یادداشت اسکرین‌شات
              <input className="input-base mt-1 min-h-11" value={shot.note}
                onChange={(e) => setShot({ ...shot, note: e.target.value })} /></label>
            <button type="button" disabled={busy || !shot.url.trim()}
              className="min-h-11 w-full rounded-xl bg-zinc-800 text-xs font-semibold disabled:opacity-50"
              onClick={() => run(async () => {
                await api.post(`/api/trading-journal/trades/${selectedTrade.id}/screenshots`, shot);
                setShot({ ...shot, url: "", note: "" });
                const res = await api.get<Any>(`/api/trading-journal/trades/${selectedTrade.id}/screenshots`);
                setScreenshots(res.items ?? []);
              }, "اسکرین‌شات ثبت شد")}>افزودن اسکرین‌شات</button>
            <p className="text-[11px] text-zinc-500">فعلاً فقط لینک و یادداشت ذخیره می‌شود؛ آپلود مستقیم فایل در برنامه نیست.</p>
          </div>
        </div>
      )}

      </Fold>

      <Fold title="ورود و خروج CSV" hint="وارد کردن معاملات و دانلود خروجی ژورنال">
      <div className="card p-3.5 space-y-3">
        <SectionTitle>ورود / خروج CSV</SectionTitle>
        <p className="text-[11px] text-zinc-400">
          ستون‌ها: symbol, side, entry_at, entry_price, margin_usdt (یا qty), exit_at, exit_price,
          stop_loss, take_profit, strategy, setup, session, timeframe, fees_usdt, net_pnl_usdt, is_backtest.
          تاریخ‌ها میلادی. فایل اکسل را با Save As به CSV یا TSV تبدیل کن؛ خروجی CSV است و در اکسل باز می‌شود.
        </p>
        <textarea dir="ltr" className="input-base text-[11px] min-h-28 font-mono" placeholder={"symbol,side,entry_at,entry_price,margin_usdt,exit_price\nBTCUSDT,LONG,2026-12-01,90000,100,92000"}
          value={importText} onChange={(e) => { setImportText(e.target.value); setPreview(null); }} />
        <div className="grid grid-cols-2 gap-1.5">
          <button type="button" disabled={busy || !importText.trim()}
            className="min-h-11 rounded-xl bg-zinc-800 text-xs font-semibold disabled:opacity-50"
            onClick={() => run(async () => {
              setPreview(await api.post("/api/trading-journal/import/preview", { csv: importText, account_id: 1 }));
            }, "پیش‌نمایش آماده شد")}>پیش‌نمایش و اعتبارسنجی</button>
          <button type="button" disabled={busy || !preview || preview.valid_count === 0}
            className="min-h-11 rounded-xl bg-emerald-600 text-white text-xs font-semibold disabled:opacity-50"
            onClick={() => run(async () => {
              const res = await api.post<Any>("/api/trading-journal/import", { csv: importText, account_id: 1 });
              setPreview(null);
              onToast(`${res.imported} معامله وارد شد؛ ${res.skipped_duplicates} تکراری رد شد`);
            }, "ورود انجام شد")}>وارد کردن ردیف‌های معتبر</button>
        </div>
        {preview && (
          <div className="text-[11px] space-y-1 bg-zinc-950/60 rounded-xl px-3 py-2">
            <p className="text-zinc-200">قالب: {preview.delimiter} • کل ردیف: {preview.total_rows} • معتبر: {preview.valid_count}
              • تکراری: {(preview.duplicate_lines ?? []).join(", ") || "—"}</p>
            {(preview.errors ?? []).map((e: Any) => (
              <p key={e.line} className="text-rose-300">خط {e.line}: {e.message}</p>
            ))}
            {(preview.rows ?? []).slice(0, 5).map((r: Any) => (
              <p key={r.line} dir="ltr" className="text-zinc-400 tabular-nums">
                {r.symbol} {r.side} {String(r.entryAt).slice(0, 10)} @{r.entryPrice} margin {r.marginUsdt}
                {r.exitPrice ? ` → ${r.exitPrice}` : " (open)"}{r.isBacktest ? " [backtest]" : ""}
              </p>
            ))}
          </div>
        )}
        <button type="button" disabled={busy}
          className="min-h-11 w-full rounded-xl bg-indigo-600 text-white text-xs font-semibold"
          onClick={() => run(async () => {
            const res = await api.get<Any>(`/api/trading-journal/export?mode=${mode}`);
            const blob = new Blob([res.csv], { type: "text/csv;charset=utf-8" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = res.filename ?? "trading-journal.csv";
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
          }, "خروجی CSV دانلود شد")}>دانلود خروجی CSV ژورنال</button>
      </div>
      </Fold>
    </div>
  );
}
