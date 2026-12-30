import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Sparkles, AlertTriangle, CheckCircle2, Trash2, Eye, ShieldCheck } from "lucide-react";
import { api } from "../lib/api";
import { formatDateShort, formatMoney, formatNum, formatTime, toLocalDateString } from "../lib/format";
import { BarChart, Sparkline, type ChartPoint } from "../components/charts";
import { dayLabel, dayLabelGregorian, lastNDates, sum, tryGet } from "../lib/phase13";
import { haptic } from "../lib/telegram";
import { SectionTitle, SubmitButton } from "../components/ui";
import { SleepAnalyticsPanel } from "../components/sleepJournal";
import { EmotionInsightsPanel } from "../components/emotionInsights";
import { FoodInsightsPanel } from "../components/healthPanels";
import { TradingJournalPanel } from "../components/tradingJournal";
import { FinanceInsights, FinanceMonthlyReport, TradingInsights } from "../components/moneyPanels";
import { GymInsights } from "../components/activityGymPanels";
import type { FinanceLog, Trade, WorkoutExercise, WorkoutSession } from "../types";

type ToastFn = (msg: string, err?: boolean, undo?: () => void | Promise<void>) => void;

interface DigestDay {
  date: string;
  has_data: boolean;
  tasks: { total: number; done: number } | null;
  sleep: { duration_minutes: number | null; quality_score: number | null; morning_energy: number | null } | null;
  gym: { sessions: number } | null;
  trading: { trades_count: number; net_pnl_usdt: number; avg_rule_adherence: number | null } | null;
}

interface AiReport {
  id: number;
  range_from: string;
  range_to: string;
  focus: "overview" | "trading" | "health" | "finance";
  model: string;
  headline: string;
  summary_fa: string;
  correlations: {
    domains: string;
    finding: string;
    strength: "weak" | "moderate" | "strong";
    evidence: string;
    sample_size?: number;
  }[];
  risk_alerts: string[];
  action_plan: { title: string; reason: string; priority: "high" | "medium" | "low" }[];
  confidence_note: string;
  data_points_count: number;
  created_at: string;
  data_level?: number | null;
}

const STRENGTH_STYLE: Record<string, { label: string; cls: string }> = {
  strong: { label: "قوی", cls: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30" },
  moderate: { label: "متوسط", cls: "bg-amber-500/20 text-amber-300 border-amber-500/30" },
  weak: { label: "ضعیف / داده کم", cls: "bg-zinc-700/40 text-zinc-300 border-zinc-700" },
};

const FOCUS_LABELS: Record<AiReport["focus"], string> = {
  overview: "جامع",
  trading: "ترید و روان",
  health: "خواب/غذا/باشگاه",
  finance: "مالی و استرس",
};

/** What each AI data level actually sends — shown in the preview (BE-16). */
const LEVEL_PREVIEW: Record<1 | 2 | 3, { title: string; included: string[]; excluded: string[] }> = {
  1: {
    title: "سطح ۱ — فقط اعداد و آمار تجمیعی",
    included: ["امتیازها و میانگین‌های روزانه (خواب، انرژی، استرس)", "تعداد تسک/جلسه باشگاه/پوزیشن و PnL تجمیعی", "مبالغ تجمیعی مالی به تفکیک دسته"],
    excluded: ["نام غذا، یادداشت‌ها و متن خام", "احساسات و گفت‌وگوی درونی ترید", "رویا و یادداشت خواب"],
  },
  2: {
    title: "سطح ۲ — آمار + برچسب‌ها (پیش‌فرض)",
    included: ["همه آمار سطح ۱", "برچسب‌های ساخته‌شده از متن، مثل سنگین/سبک، پروتئین بالا، کافئین‌دار", "برچسب حالت ذهنی و اشتباه‌های ترید، بدون متن آزاد"],
    excluded: ["نام دقیق غذا و یادداشت خام", "گفت‌وگوی درونی و درس‌های متنی ترید", "متن رویا و یادداشت‌های شخصی"],
  },
  3: {
    title: "سطح ۳ — متن کامل",
    included: ["همه آمار و برچسب‌های سطح ۲", "نام غذا و یادداشت‌های خواب/غذا", "احساسات، گفت‌وگوی درونی، اشتباه‌ها و درس‌های ترید", "متن رویا و یادداشت‌های دفترچه"],
    excluded: ["کلیدها و اطلاعات حساب (هرگز ارسال نمی‌شود)"],
  },
};

const dtLabel = (iso?: string | null) => (iso ? `${formatDateShort(iso)} • ${formatTime(iso)}` : "—");
const dateOnlyLabel = (d?: string | null) => (d ? formatDateShort(d) : "—");

/* ---- V1.2.3 part C: per-journal report pages ----
 * Each journal (sleep/emotion/food/trading/finance/gym) is its own
 * selectable section; cross-journal analysis (charts, AI, reports, daily
 * digest) is a separate section. The shared range filter (selectedDays)
 * drives the summary numbers below and the AI analysis. The existing
 * panels take no range prop, so they keep their own internal range
 * controls — that is stated in the UI rather than faked. */
type ReportSection = "sleep" | "emotion" | "food" | "trading" | "finance" | "gym" | "cross";

const REPORT_SECTIONS: { key: ReportSection; label: string }[] = [
  { key: "sleep", label: "🌙 خواب" },
  { key: "emotion", label: "💭 احساس" },
  { key: "food", label: "🍽️ غذا" },
  { key: "trading", label: "📈 ترید" },
  { key: "finance", label: "💰 مالی" },
  { key: "gym", label: "🏋️ باشگاه" },
  { key: "cross", label: "🔀 بین‌ژورنالی" },
];

interface SectionSummary {
  numbers: { label: string; value: string; hint?: string }[];
  conclusion: string;
}

/** Foldable detail block; children mount only once opened (lazy panels). */
function Fold({ title, defaultOpen = false, children }: {
  title: string; defaultOpen?: boolean; children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [mounted, setMounted] = useState(defaultOpen);
  return (
    <div className="space-y-2">
      <button type="button" aria-expanded={open}
        onClick={() => { setOpen(!open); setMounted(true); }}
        className="w-full min-h-11 rounded-2xl border border-zinc-700 bg-zinc-900/60 px-3.5 text-xs font-bold text-zinc-100 flex items-center justify-between gap-2">
        <span>{title}</span>
        <span aria-hidden="true" className="text-zinc-400">{open ? "▾ بستن" : "▸ باز کردن"}</span>
      </button>
      {open && mounted && children}
    </div>
  );
}

const numOrDash = (v: unknown, digits = 1) =>
  typeof v === "number" && Number.isFinite(v) ? formatNum(v, digits) : "—";

export function AnalyticsTab({ onToast }: { onToast: ToastFn }) {
  const [chartData, setChartData] = useState<{ sleep: ChartPoint[]; equity: ChartPoint[]; spending: ChartPoint[] } | null>(null);
  const [days, setDays] = useState<DigestDay[]>([]);
  const [reports, setReports] = useState<AiReport[]>([]);
  const [aiConfigured, setAiConfigured] = useState<boolean | null>(null);
  const [selectedDays, setSelectedDays] = useState<number>(30);
  const [selectedFocus, setSelectedFocus] = useState<AiReport["focus"]>("overview");
  const [analyzing, setAnalyzing] = useState(false);
  const [dataLevel, setDataLevel] = useState<1 | 2 | 3>(2);
  const [loading, setLoading] = useState(true);
  const [loadErrs, setLoadErrs] = useState<Record<string, string>>({});
  const [confirmDeleteReportId, setConfirmDeleteReportId] = useState<number | null>(null);
  const [showAllReports, setShowAllReports] = useState(false);
  const [section, setSection] = useState<ReportSection>("sleep");
  // Raw rows the existing trading/finance/gym panels need as props, plus the
  // per-journal summary payloads; all scoped by the shared range filter.
  const [trades, setTrades] = useState<Trade[]>([]);
  const [tradeStats, setTradeStats] = useState<any>(null);
  const [financeItems, setFinanceItems] = useState<FinanceLog[]>([]);
  const [gymActive, setGymActive] = useState<WorkoutSession | null>(null);
  const [gymExercises, setGymExercises] = useState<WorkoutExercise[]>([]);
  const [gymHistory, setGymHistory] = useState<WorkoutSession[]>([]);
  const [lists, setLists] = useState<Record<string, { id: number; value: string; label?: string }[]>>({});
  const [journalData, setJournalData] = useState<{ sleep: any; emotion: any; food: any }>({
    sleep: null, emotion: null, food: null,
  });
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryTick, setSummaryTick] = useState(0);

  useEffect(() => {
    let live = true;
    setSummaryLoading(true);
    Promise.all([
      tryGet<any>(`/api/sleep/analytics?days=${selectedDays}`),
      tryGet<any>(`/api/emotion-journal/insights?days=${selectedDays}`),
      tryGet<any>(`/api/meals/insights?days=${selectedDays}`),
      tryGet<{ ok: true; items: Trade[] }>("/api/trading/trades?limit=200"),
      tryGet<any>("/api/trading/stats"),
      tryGet<{ ok: true; items: FinanceLog[] }>("/api/finance?range=all&limit=200"),
      tryGet<{ ok: true; session: WorkoutSession | null; exercises: WorkoutExercise[] }>("/api/workout/active"),
      tryGet<{ ok: true; items: WorkoutSession[] }>("/api/workouts?limit=200"),
      tryGet<{ ok: true; lists: Record<string, { id: number; value: string; label?: string }[]> }>("/api/lists"),
    ]).then(([sleep, emotion, food, tr, stats, fin, active, workouts, ls]) => {
      if (!live) return;
      setJournalData({ sleep, emotion, food });
      setTrades(tr?.items ?? []);
      setTradeStats(stats);
      setFinanceItems(fin?.items ?? []);
      setGymActive(active?.session ?? null);
      setGymExercises(active?.exercises ?? []);
      setGymHistory(workouts?.items ?? []);
      setLists(ls?.lists ?? {});
      setSummaryLoading(false);
    });
    return () => { live = false; };
  }, [selectedDays, summaryTick]);

  const reloadSummaries = useCallback(() => setSummaryTick((t) => t + 1), []);

  // AI data preview (required confirmation at level 3, summary at level 2)
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewConfirmed, setPreviewConfirmed] = useState(false);
  const [serverPreview, setServerPreview] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);

  const load = useCallback(async () => {
    // Optional /api/reports/charts; fallback computes from digest + lists.
    const [charts, d, r] = await Promise.allSettled([
      tryGet<any>("/api/reports/charts?days=30"),
      api.get<{ ok: true; days: DigestDay[] }>("/api/analytics/digest"),
      api.get<{ ok: true; ai_configured: boolean; data_level?: number; items: AiReport[] }>("/api/ai/reports"),
    ]);
    const errs: Record<string, string> = {};
    const msg = (x: PromiseRejectedResult, fallback: string) =>
      x.reason instanceof Error ? x.reason.message : fallback;
    let digest: DigestDay[] = [];
    if (d.status === "fulfilled") { digest = Array.isArray(d.value.days) ? d.value.days : []; setDays(digest.slice(-14).reverse()); }
    else errs.digest = msg(d, "خطا در بارگذاری نمای روزانه");
    if (r.status === "fulfilled") {
      setReports(Array.isArray(r.value.items) ? r.value.items : []);
      setAiConfigured(r.value.ai_configured);
      if (r.value.data_level === 1 || r.value.data_level === 2 || r.value.data_level === 3)
        setDataLevel(r.value.data_level);
    } else errs.reports = msg(r, "خطا در بارگذاری گزارش‌های AI");
    const remote = charts.status === "fulfilled" ? charts.value : null;
    const toPoints = (rows: any): ChartPoint[] | null => Array.isArray(rows) && rows.length
      ? rows.map((x: any) => ({ label: dayLabel(String(x.date ?? x.label ?? "")), value: typeof x.value === "number" ? x.value : null }))
      : null;
    const remoteSleep = toPoints(remote?.sleep ?? remote?.charts?.sleep);
    const remoteEquity = toPoints(remote?.equity ?? remote?.charts?.equity);
    const remoteSpending = toPoints(remote?.spending ?? remote?.charts?.spending);
    if (remoteSleep || remoteEquity || remoteSpending) {
      setChartData({ sleep: remoteSleep ?? [], equity: remoteEquity ?? [], spending: remoteSpending ?? [] });
    } else {
      const [fin, trades] = await Promise.allSettled([
        api.get<{ ok: true; items: any[] }>("/api/finance?range=month&limit=200"),
        api.get<{ ok: true; items: any[] }>("/api/trading/trades?limit=100"),
      ]);
      const dates = lastNDates(14);
      const byDate = new Map(digest.map((x) => [x.date, x]));
      let run = 0;
      const tradeItems = trades.status === "fulfilled" ? (trades.value.items ?? []) : [];
      const finItems = fin.status === "fulfilled" ? (fin.value.items ?? []) : [];
      setChartData({
        sleep: dates.map((dt) => ({ label: dayLabel(dt), value: byDate.get(dt)?.sleep?.duration_minutes ? Math.round((byDate.get(dt)!.sleep!.duration_minutes! / 60) * 10) / 10 : null })),
        equity: dates.map((dt) => { run += sum(tradeItems.filter((t) => t.entry_local_date === dt).map((t) => t.total_net_pnl_usdt ?? 0)); return { label: dayLabelGregorian(dt), value: Math.round(run * 100) / 100 }; }),
        spending: dates.map((dt) => ({ label: dayLabel(dt), value: sum(finItems.filter((f) => f.kind === "expense" && f.currency === "IRT" && f.local_date === dt).map((f) => f.amount ?? 0)) })),
      });
    }
    setLoadErrs(errs);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  // Any change to scope invalidates a previous level-3 confirmation.
  useEffect(() => {
    setPreviewConfirmed(false);
    setServerPreview(null);
    setPreviewError("");
  }, [dataLevel, selectedDays, selectedFocus]);

  async function changeDataLevel(level: 1 | 2 | 3) {
    setDataLevel(level);
    if (level === 3) void openPreview(level);
    try {
      await api.put("/api/settings/ai-data-level", { level });
      onToast("سطح داده ارسالی به Gemini ذخیره شد");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "ذخیره سطح داده ناموفق بود", true);
    }
  }

  /** Real server-side exact preview: GET /api/ai/preview?days&focus&data_level.
   *  Failure is shown, not silently replaced by the client summary. */
  async function openPreview(levelOverride?: 1 | 2 | 3) {
    setPreviewOpen(true);
    setPreviewLoading(true);
    setPreviewError("");
    try {
      const r = await api.get<Record<string, unknown>>(
        `/api/ai/preview?days=${selectedDays}&focus=${selectedFocus}&data_level=${levelOverride ?? dataLevel}`
      );
      const payload = (r.preview_text ?? r.preview ?? r.text ?? r.digest ?? r.data ?? r) as unknown;
      setServerPreview(
        typeof payload === "string" ? payload : JSON.stringify(payload, null, 2).slice(0, 8000)
      );
    } catch (err) {
      setServerPreview(null);
      setPreviewConfirmed(false);
      setPreviewError(err instanceof Error ? err.message : "پیش‌نمایش سرور در دسترس نیست");
    } finally {
      setPreviewLoading(false);
    }
  }

  async function runAiNow() {
    if (dataLevel === 3 && !previewConfirmed) {
      setPreviewOpen(true);
      onToast("سطح ۳ متن کامل می‌فرستد؛ اول پیش‌نمایش را ببین و تأیید کن", true);
      return;
    }
    setAnalyzing(true);
    try {
      const res = await api.post<{ ok: true; cached?: boolean; report: AiReport }>("/api/ai/analyze", {
        days: selectedDays,
        focus: selectedFocus,
        data_level: dataLevel,
      });
      if (!res.report) throw new Error("پاسخ تحلیل کامل برنگشت؛ دوباره تلاش کن");
      haptic("success");
      setReports((prev) => [res.report, ...prev.filter((r) => r.id !== res.report.id)]);
      onToast(res.cached ? "گزارش کش‌شده ۲۴ ساعته برگشت (بدون هزینه جدید)" : "تحلیل هوشمند آماده شد");
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در تحلیل AI", true);
    } finally {
      setAnalyzing(false);
    }
  }

  async function removeReport(id: number) {
    setConfirmDeleteReportId(null);
    const idx = reports.findIndex((x) => x.id === id);
    const removed = reports[idx];
    setReports((prev) => prev.filter((x) => x.id !== id));
    try {
      await api.del(`/api/ai/reports/${id}`);
      onToast("گزارش حذف شد");
    } catch (err) {
      if (removed) setReports((prev) => {
        const next = [...prev];
        next.splice(Math.max(0, idx), 0, removed);
        return next;
      });
      onToast(err instanceof Error ? err.message : "خطا در حذف گزارش", true);
    }
  }

  const latest = reports[0];
  const olderReports = showAllReports ? reports.slice(1) : reports.slice(1, 4);
  const previewInfo = LEVEL_PREVIEW[dataLevel];
  const digestStats = useMemo(() => {
    const withData = days.filter((d) => d.has_data);
    return {
      shown: days.length,
      withData: withData.length,
      trades: withData.reduce((a, d) => a + (d.trading?.trades_count ?? 0), 0),
      gym: withData.reduce((a, d) => a + (d.gym?.sessions ?? 0), 0),
      from: days[days.length - 1]?.date,
      to: days[0]?.date,
    };
  }, [days]);

  /** 3 key numbers + one honest conclusion per section, from existing
   *  endpoints only. Below each journal's own minimum sample the
   *  conclusion says data is insufficient instead of inventing a pattern. */
  const summaries = useMemo<Record<ReportSection, SectionSummary>>(() => {
    const cutoff = toLocalDateString(new Date(Date.now() - (selectedDays - 1) * 86400000));
    const inRange = (d?: string | null) => Boolean(d && d >= cutoff);
    const capped = (n: number) => (n >= 200 ? " (بر اساس آخرین ۲۰۰ رکورد)" : "");

    const sl = journalData.sleep;
    const sleep: SectionSummary = {
      numbers: [
        { label: "میانگین مدت خواب", value: sl?.summary?.tst_minutes?.avg != null ? `${numOrDash(sl.summary.tst_minutes.avg / 60)} ساعت` : "—", hint: sl ? `${sl.nights_complete ?? 0} شب کامل` : undefined },
        { label: "بازده خواب", value: sl?.summary?.efficiency_pct?.avg != null ? `${numOrDash(sl.summary.efficiency_pct.avg, 0)}٪` : "—" },
        { label: "کیفیت کلی (از ۱۰)", value: numOrDash(sl?.summary?.quality_overall?.avg) },
      ],
      conclusion: !sl
        ? "داده تحلیل خواب در دسترس نیست؛ نتیجه‌ای نمی‌شود گرفت."
        : !sl.enough_data
          ? `داده کافی نیست: ${sl.nights_complete ?? 0} شب کامل در این بازه ثبت شده و برای الگوی قابل اعتماد دست‌کم ۵ شب کامل لازم است.`
          : `در ${sl.nights_complete} شب کامل، میانگین خواب ${numOrDash((sl.summary?.tst_minutes?.avg ?? 0) / 60)} ساعت با بازده ${numOrDash(sl.summary?.efficiency_pct?.avg, 0)}٪ بوده است.`,
    };

    const em = journalData.emotion;
    const emotion: SectionSummary = {
      numbers: [
        { label: "ثبت‌ها", value: em?.summary ? String(em.summary.entries) : "—", hint: em?.summary ? `${em.summary.days_with_entries} روز از ${em.summary.days_in_range} روز` : undefined },
        { label: "میانگین حال کلی (از ۵)", value: numOrDash(em?.summary?.mood?.avg, 2), hint: em?.summary ? `n=${em.summary.mood.n}` : undefined },
        { label: "میانگین شدت احساس‌ها (از ۱۰)", value: numOrDash(em?.summary?.intensity?.avg), hint: em?.summary ? `n=${em.summary.intensity.n}` : undefined },
      ],
      conclusion: !em?.summary
        ? "داده تحلیل احساس در دسترس نیست؛ نتیجه‌ای نمی‌شود گرفت."
        : !em.enough_data
          ? `داده کافی نیست: در این بازه ${em.summary.entries} ثبت داری و الگوها از ۵ جفت داده به بعد عدد می‌دهند.`
          : `در این بازه ${em.summary.entries} ثبت در ${em.summary.days_with_entries} روز داری؛ میانگین حال کلی ${numOrDash(em.summary.mood.avg, 2)} از ۵ و میانگین شدت احساس‌ها ${numOrDash(em.summary.intensity.avg)} از ۱۰ است.`,
    };

    const fd = journalData.food;
    const food: SectionSummary = {
      numbers: [
        { label: "میانگین کلی غذا (از ۱۰)", value: numOrDash(fd?.overall) },
        { label: "ذهن‌آگاهی (از ۱۰)", value: numOrDash(fd?.indices?.mindfulness) },
        { label: "وعده‌های بعد غذا", value: fd ? String(fd.post_meals ?? 0) : "—" },
      ],
      conclusion: !fd
        ? "داده تحلیل غذا در دسترس نیست؛ نتیجه‌ای نمی‌شود گرفت."
        : !fd.enough_data
          ? `داده کافی نیست: ${fd.post_meals ?? 0} وعده بعد غذا در این بازه ثبت شده و برای الگوی قابل اعتماد حداقل ۵ وعده لازم است.`
          : `میانگین کلی غذا ${numOrDash(fd.overall)} از ۱۰ است و ذهن‌آگاهی ${numOrDash(fd.indices?.mindfulness)} از ۱۰؛ این فقط الگو را نشان می‌دهد، نه موفقیت یا شکست.`,
    };

    const rangedTrades = trades.filter((t) => inRange(t.entry_local_date));
    const closed = rangedTrades.filter((t) => t.status === "closed" || t.outcome === "win" || t.outcome === "loss");
    const netPnl = sum(closed.map((t) => t.total_net_pnl_usdt ?? 0));
    const winRate = closed.length ? (closed.filter((t) => t.total_net_pnl_usdt > 0).length / closed.length) * 100 : null;
    const trading: SectionSummary = {
      numbers: [
        { label: "پوزیشن‌های بسته", value: String(closed.length), hint: `${rangedTrades.length} پوزیشن در بازه` },
        { label: "PnL خالص", value: closed.length ? `${netPnl >= 0 ? "+" : ""}${formatNum(netPnl, 2)}$` : "—" },
        { label: "نرخ برد", value: winRate === null ? "—" : `${formatNum(winRate, 0)}٪` },
      ],
      conclusion: closed.length < 5
        ? `داده کافی نیست: فقط ${closed.length} پوزیشن بسته در این بازه داری و از روی کمتر از ۵ پوزیشن الگوی قابل اعتمادی درنمی‌آید${capped(trades.length)}.`
        : `از ${closed.length} پوزیشن بسته، PnL خالص ${netPnl >= 0 ? "+" : ""}${formatNum(netPnl, 2)}$ با نرخ برد ${formatNum(winRate ?? 0, 0)}٪ بوده است${capped(trades.length)}.`,
    };

    const rangedFin = financeItems.filter((i) => inRange(i.local_date) && !i.is_transfer);
    const irt = rangedFin.filter((i) => i.currency === "IRT");
    const expense = sum(irt.filter((i) => i.kind === "expense").map((i) => i.amount));
    const income = sum(irt.filter((i) => i.kind === "income").map((i) => i.amount));
    const finance: SectionSummary = {
      numbers: [
        { label: "خرج (تومان)", value: irt.length ? formatMoney(expense, "IRT") : "—" },
        { label: "درآمد (تومان)", value: irt.length ? formatMoney(income, "IRT") : "—" },
        { label: "تراز خرج/درآمد", value: irt.length ? formatMoney(income - expense, "IRT") : "—", hint: `${rangedFin.length} تراکنش در بازه` },
      ],
      conclusion: irt.length === 0
        ? "داده کافی نیست: در این بازه تراکنش تومانی ثبت نشده تا خرج و درآمد مقایسه شود."
        : `در این بازه خرج تومانی ${formatMoney(expense, "IRT")} و درآمد ${formatMoney(income, "IRT")} بوده؛ تراز ${formatMoney(income - expense, "IRT")} است${capped(financeItems.length)}.`,
    };

    const rangedGym = gymHistory.filter((s) => inRange(s.local_date));
    const gymVolume = sum(rangedGym.map((s) => s.total_volume_kg ?? 0));
    const gymPerWeek = (rangedGym.length / selectedDays) * 7;
    const gym: SectionSummary = {
      numbers: [
        { label: "جلسه‌های باشگاه", value: String(rangedGym.length) },
        { label: "میانگین در هفته", value: formatNum(gymPerWeek, 1) },
        { label: "حجم کل تمرین", value: gymVolume > 0 ? `${formatNum(gymVolume, 0)} kg` : "—" },
      ],
      conclusion: rangedGym.length < 3
        ? `داده کافی نیست: فقط ${rangedGym.length} جلسه در این بازه ثبت شده و برای دیدن الگوی تمرین دست‌کم ۳ جلسه لازم است${capped(gymHistory.length)}.`
        : `در این بازه ${rangedGym.length} جلسه تمرین داشتی، یعنی میانگین ${formatNum(gymPerWeek, 1)} جلسه در هفته${capped(gymHistory.length)}.`,
    };

    const cross: SectionSummary = {
      numbers: [
        { label: "روز دارای ثبت (۱۴ روز اخیر)", value: `${digestStats.withData} از ${digestStats.shown}` },
        { label: "پوزیشن‌ها (۱۴ روز اخیر)", value: String(digestStats.trades) },
        { label: "جلسه باشگاه (۱۴ روز اخیر)", value: String(digestStats.gym) },
      ],
      conclusion: latest
        ? `آخرین گزارش بین‌ژورنالی: ${latest.headline}`
        : "هنوز گزارش بین‌ژورنالی ساخته نشده؛ از بخش تحلیل هوشمند پایین همین صفحه می‌توانی اولین گزارش را بسازی.",
    };

    return { sleep, emotion, food, trading, finance, gym, cross };
  }, [journalData, trades, financeItems, gymHistory, selectedDays, digestStats, latest]);

  const summaryCard = (key: ReportSection) => {
    const s = summaries[key];
    return (
      <div className="card p-4 space-y-3">
        <div className="grid grid-cols-3 gap-2">
          {s.numbers.map((n) => (
            <div key={n.label} className="glass-row rounded-2xl p-2.5 text-center">
              <div className="text-[11px] text-zinc-400">{n.label}</div>
              <div className="text-sm font-bold tabular-nums mt-0.5 break-words">{summaryLoading ? "…" : n.value}</div>
              {n.hint && <div className="text-[10px] text-zinc-500 tabular-nums">{n.hint}</div>}
            </div>
          ))}
        </div>
        <p className="text-xs text-zinc-200 leading-6">
          <span className="font-bold text-indigo-300">نتیجه: </span>
          {summaryLoading ? "در حال بارگذاری اعداد این بازه…" : s.conclusion}
        </p>
      </div>
    );
  };

  const errBanner = (key: string) =>
    loadErrs[key] ? (
      <div className="glass p-3.5 text-xs text-rose-200 flex items-center justify-between gap-2">
        <span>{loadErrs[key]}</span>
        <button type="button" className="min-h-11 px-4 rounded-xl bg-rose-600 text-white font-bold shrink-0"
          onClick={() => { setLoading(true); load(); }}>تلاش دوباره</button>
      </div>
    ) : null;

  const reportCard = (report: AiReport, isLatest: boolean) => (
    <div key={report.id} className="card p-4 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-zinc-100">{report.headline}</h3>
          <div className="text-[11px] text-zinc-400 mt-0.5 tabular-nums">
            {dateOnlyLabel(report.range_from)} تا {dateOnlyLabel(report.range_to)} • {FOCUS_LABELS[report.focus]}
            {report.data_level ? ` • سطح داده ${report.data_level}` : ""} • ساخته‌شده {dtLabel(report.created_at)}
          </div>
          <div dir="ltr" className="text-[11px] text-zinc-400 text-right">{report.model}</div>
        </div>
        {confirmDeleteReportId === report.id ? (
          <div className="flex items-center gap-1.5 shrink-0">
            <button type="button" onClick={() => removeReport(report.id)}
              className="min-h-11 px-3 rounded-xl bg-rose-600 text-white text-[11px] font-bold">حذف قطعی؟</button>
            <button type="button" onClick={() => setConfirmDeleteReportId(null)}
              className="min-h-11 px-3 rounded-xl bg-zinc-800 text-zinc-200 text-[11px] font-bold">انصراف</button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmDeleteReportId(report.id)}
            className="min-w-11 min-h-11 px-2 rounded-xl bg-rose-600/15 border border-rose-500/40 text-rose-300 inline-flex items-center justify-center gap-1 text-[11px] font-semibold shrink-0"
            aria-label="حذف گزارش"
          >
            <Trash2 className="w-4 h-4" /> حذف
          </button>
        )}
      </div>

      <p className="text-xs text-zinc-300 leading-relaxed">{report.summary_fa}</p>

      {isLatest && report.correlations.length > 0 && (
        <div className="space-y-2">
          <div className="text-[11px] font-semibold text-zinc-400">همبستگی‌های کشف‌شده</div>
          {report.correlations.map((c, idx) => {
            const st = STRENGTH_STYLE[c.strength] ?? STRENGTH_STYLE.weak!;
            return (
              <div key={idx} className="bg-zinc-950/70 border border-zinc-800 rounded-xl p-2.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-indigo-300">{c.domains}</span>
                  <span className={`text-[11px] px-1.5 py-0.5 rounded border ${st.cls}`}>{st.label}</span>
                </div>
                <div className="text-xs text-zinc-200 leading-relaxed">{c.finding}</div>
                <div className="text-[11px] text-zinc-400">{c.evidence}{typeof c.sample_size === "number" ? ` • نمونه: ${c.sample_size}` : ""}</div>
              </div>
            );
          })}
        </div>
      )}

      {isLatest && report.risk_alerts.length > 0 && (
        <div className="bg-rose-950/40 border border-rose-500/30 rounded-xl p-2.5 space-y-1">
          <div className="text-[11px] font-semibold text-rose-300 flex items-center gap-1">
            <AlertTriangle className="w-3.5 h-3.5" /> هشدارهای ریسک
          </div>
          {report.risk_alerts.map((w, i) => (
            <div key={i} className="text-xs text-rose-200">• {w}</div>
          ))}
        </div>
      )}

      {isLatest && report.action_plan.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold text-emerald-300 flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5" /> برنامه اقدام پیشنهادی
          </div>
          {report.action_plan.map((a, i) => (
            <div key={i} className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-2.5 text-xs">
              <div className="font-semibold text-zinc-100">{a.title}</div>
              <div className="text-zinc-400 mt-0.5">{a.reason}</div>
            </div>
          ))}
        </div>
      )}

      {isLatest && report.confidence_note && (
        <div className="text-[11px] text-zinc-400 italic border-t border-zinc-800 pt-2">
          {report.confidence_note}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-4">
      <h2 className="text-base font-extrabold">📊 گزارش‌ها</h2>

      {/* Shared range filter: drives summary numbers + AI analysis.
          Existing panels take no range prop and keep their own internal
          range controls, stated here instead of pretending otherwise. */}
      <div className="card p-4 space-y-2">
        <div className="text-[11px] font-semibold text-zinc-400">بازه گزارش (مشترک همه بخش‌ها)</div>
        <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="بازه گزارش">
          {[7, 14, 30, 90].map((d) => (
            <button key={d} type="button" aria-pressed={selectedDays === d}
              onClick={() => setSelectedDays(d)}
              className={`min-h-11 rounded-xl border text-xs font-bold transition ${
                selectedDays === d
                  ? "bg-indigo-600/25 border-indigo-500 text-indigo-100"
                  : "bg-zinc-900 border-zinc-800 text-zinc-400"
              }`}>
              {d} روز
            </button>
          ))}
        </div>
        <p className="text-[11px] text-zinc-400 leading-5">
          این بازه اعداد بالای هر بخش و تحلیل هوشمند بین‌ژورنالی را تعیین می‌کند.
          پنل‌های جزئیات پایین هر بخش کنترل بازه داخلی خودشان را دارند (خواب و احساس: ۷/۳۰/۹۰ روز و بازه دلخواه؛ غذا: ۷/۳۰ روز؛ مالی: ماه شمسی).
        </p>
      </div>

      {/* Journal list: each journal is its own selectable report page;
          cross-journal analysis is separate. */}
      <nav className="grid grid-cols-3 min-[420px]:grid-cols-4 gap-1.5" aria-label="بخش‌های گزارش">
        {REPORT_SECTIONS.map((s) => (
          <button key={s.key} type="button" aria-pressed={section === s.key}
            onClick={() => setSection(s.key)}
            className={`min-h-11 rounded-xl border text-xs font-bold transition ${
              section === s.key
                ? "bg-indigo-600/25 border-indigo-500 text-indigo-100"
                : "bg-zinc-900 border-zinc-800 text-zinc-300"
            }`}>
            {s.label}
          </button>
        ))}
      </nav>

      {summaryCard(section)}

      {section === "sleep" && (
        <>
          <Fold title="جزئیات: تحلیل کامل ژورنال خواب" defaultOpen>
            <SleepAnalyticsPanel onToast={onToast} />
          </Fold>
          <Fold title="نمودار: خواب (ساعت در شب)">
            <div className="card p-4">
              <BarChart points={chartData?.sleep ?? []} color="#38BDF8" format={(v) => `${formatNum(v, 1)}h`} />
            </div>
          </Fold>
        </>
      )}

      {section === "emotion" && (
        <Fold title="جزئیات: تحلیل کامل ژورنال احساسی" defaultOpen>
          <EmotionInsightsPanel onToast={onToast} full />
        </Fold>
      )}

      {section === "food" && (
        <Fold title="جزئیات: تحلیل الگوی غذا" defaultOpen>
          <FoodInsightsPanel />
        </Fold>
      )}

      {section === "trading" && (
        <>
          <Fold title="جزئیات: عملکرد و شکست‌بندی ترید" defaultOpen>
            <TradingInsights trades={trades} stats={tradeStats} onToast={onToast} onChanged={reloadSummaries} />
          </Fold>
          <Fold title="جزئیات: ژورنال ترید (استراتژی، انضباط، ریسک)">
            <TradingJournalPanel onToast={onToast} />
          </Fold>
          <Fold title="نمودار: روند موجودی/PnL تجمعی ترید ($)">
            <div className="card p-4">
              <Sparkline points={chartData?.equity ?? []} height={72} format={(v) => `${formatNum(v, 0)}$`} />
            </div>
          </Fold>
        </>
      )}

      {section === "finance" && (
        <>
          <Fold title="جزئیات: گزارش مالی ماهانه" defaultOpen>
            <FinanceMonthlyReport items={financeItems} />
          </Fold>
          <Fold title="جزئیات: حساب‌ها، بودجه و هدف">
            <FinanceInsights items={financeItems} onToast={onToast} onChanged={reloadSummaries} />
          </Fold>
          <Fold title="نمودار: خرج روزانه (تومان)">
            <div className="card p-4">
              <BarChart points={chartData?.spending ?? []} color="#F59E0B" format={(v) => formatMoney(v, "IRT")} />
            </div>
          </Fold>
        </>
      )}

      {section === "gym" && (
        <Fold title="جزئیات: ست‌به‌ست، رکورد و حجم عضلانی" defaultOpen>
          <GymInsights active={gymActive} exercises={gymExercises} history={gymHistory}
            lists={lists} onToast={onToast} onChanged={reloadSummaries} />
        </Fold>
      )}

      {section === "cross" && (
        <>
          <Fold title="نمودارها (خواب، ترید، خرج)">
            <div className="card p-4 space-y-3">
              <SectionTitle>نمودارها</SectionTitle>
              <div>
                <div className="text-[11px] font-semibold text-zinc-400 mb-1">خواب (ساعت در شب)</div>
                <BarChart points={chartData?.sleep ?? []} color="#38BDF8" format={(v) => `${formatNum(v, 1)}h`} />
              </div>
              <div>
                <div className="text-[11px] font-semibold text-zinc-400 mb-1">روند موجودی/PnL تجمعی ترید ($)</div>
                <Sparkline points={chartData?.equity ?? []} height={72} format={(v) => `${formatNum(v, 0)}$`} />
              </div>
              <div>
                <div className="text-[11px] font-semibold text-zinc-400 mb-1">خرج روزانه (تومان)</div>
                <BarChart points={chartData?.spending ?? []} color="#F59E0B" format={(v) => formatMoney(v, "IRT")} />
              </div>
            </div>
          </Fold>
          <Fold title="کشف الگوی هوشمند بین‌ژورنالی (AI)" defaultOpen>
      {/* Gemini AI Pattern-Mining Panel */}
      <div className="card p-4 space-y-3 border-indigo-500/30">
        <SectionTitle
          action={
            <span
              className={`text-[11px] px-2 py-1 rounded-full border ${
                aiConfigured
                  ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                  : "bg-amber-500/15 text-amber-300 border-amber-500/30"
              }`}
            >
              {aiConfigured === null ? "وضعیت Gemini نامشخص" : aiConfigured ? "Gemini فعال" : "حالت آماری محلی"}
            </span>
          }
        >
          <span className="inline-flex items-center gap-1.5">
            <Sparkles className="w-4 h-4 text-indigo-400" /> کشف الگوی هوشمند (AI Layer)
          </span>
        </SectionTitle>
        {errBanner("reports")}

        <div className="grid grid-cols-2 gap-2">
          <label className="text-[11px] text-zinc-400">بازه تحلیل
            <select
              className="input-base mt-1 min-h-11 text-xs"
              value={selectedDays}
              onChange={(e) => setSelectedDays(Number(e.target.value))}
            >
              <option value={7}>۷ روز اخیر</option>
              <option value={14}>۱۴ روز اخیر</option>
              <option value={30}>۳۰ روز اخیر</option>
              <option value={90}>۹۰ روز اخیر</option>
            </select>
          </label>
          <label className="text-[11px] text-zinc-400">تمرکز تحلیل
            <select
              className="input-base mt-1 min-h-11 text-xs"
              value={selectedFocus}
              onChange={(e) => setSelectedFocus(e.target.value as AiReport["focus"])}
            >
              {Object.entries(FOCUS_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </label>
        </div>

        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold text-zinc-400">سطح داده ارسالی به Gemini</div>
          <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="سطح داده AI">
            {([
              { level: 1 as const, label: "۱: فقط اعداد" },
              { level: 2 as const, label: "۲: برچسب‌ها" },
              { level: 3 as const, label: "۳: متن کامل" },
            ]).map((o) => (
              <button
                key={o.level}
                type="button"
                aria-pressed={dataLevel === o.level}
                onClick={() => changeDataLevel(o.level)}
                className={`min-h-11 rounded-xl border text-[11px] font-medium transition ${
                  dataLevel === o.level
                    ? o.level === 3
                      ? "bg-rose-600/25 border-rose-500 text-rose-200"
                      : "bg-indigo-600/25 border-indigo-500 text-indigo-200"
                    : "bg-zinc-900 border-zinc-800 text-zinc-400"
                }`}
              >
                {o.label}
              </button>
            ))}
          </div>
          <p className="text-[11px] text-zinc-400 leading-relaxed">
            سطح ۲ پیش‌فرض است: نام غذا و یادداشت خام ارسال نمی‌شود و به‌جای آن برچسب‌هایی مثل سنگین/سبک، پروتئین بالا، کافئین‌دار و استرس/خستگی می‌رود تا ارتباط‌سنجی حفظ شود.
          </p>
        </div>

        {/* Data preview: summary at level 2, explicit confirmation at level 3 */}
        <button type="button" onClick={() => (previewOpen ? setPreviewOpen(false) : openPreview())}
          aria-expanded={previewOpen}
          className="w-full min-h-11 rounded-xl border border-indigo-500/40 bg-indigo-600/10 text-indigo-200 text-xs font-bold inline-flex items-center justify-center gap-1.5">
          <Eye className="w-4 h-4" />
          {previewOpen ? "بستن پیش‌نمایش داده ارسالی" : "پیش‌نمایش داده‌ای که به Gemini می‌رود"}
        </button>

        {previewOpen && (
          <div className={`rounded-2xl border p-3.5 space-y-2.5 text-xs leading-6 ${
            dataLevel === 3 ? "border-rose-500/40 bg-rose-500/5" : "border-zinc-700 bg-zinc-950/50"
          }`}>
            <div className="font-bold flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-emerald-300" /> {previewInfo.title}
            </div>
            <div className="text-zinc-400">
              بازه: {selectedDays} روز اخیر • تمرکز: {FOCUS_LABELS[selectedFocus]}
              {digestStats.from && digestStats.to
                ? ` • در نمای روزانه فعلی: ${dateOnlyLabel(digestStats.from)} تا ${dateOnlyLabel(digestStats.to)}، ${digestStats.withData} روز دارای ثبت، ${digestStats.trades} پوزیشن، ${digestStats.gym} جلسه باشگاه`
                : ""}
            </div>
            <div>
              <div className="text-emerald-300 font-semibold">ارسال می‌شود:</div>
              <ul className="list-disc pr-5 text-zinc-300">
                {previewInfo.included.map((x) => <li key={x}>{x}</li>)}
              </ul>
            </div>
            <div>
              <div className="text-zinc-400 font-semibold">ارسال نمی‌شود:</div>
              <ul className="list-disc pr-5 text-zinc-400">
                {previewInfo.excluded.map((x) => <li key={x}>{x}</li>)}
              </ul>
            </div>
            {previewLoading ? (
              <div className="skeleton h-16 rounded-2xl" />
            ) : serverPreview ? (
              <div className="space-y-1">
                <div className="text-zinc-400 font-semibold">پیش‌نمایش دقیق سرور:</div>
                <pre dir="ltr" className="max-h-56 overflow-auto rounded-xl bg-black/50 border border-zinc-800 p-2.5 text-[11px] leading-5 whitespace-pre-wrap break-words">{serverPreview}</pre>
              </div>
            ) : (
              <p role="alert" className="text-[11px] text-rose-300 leading-6">
                پیش‌نمایش دقیق سرور گرفته نشد{previewError ? `: ${previewError}` : ""}.
                خلاصه بالا فقط توضیح کلی سطح است، نه متن واقعی ارسالی.
                {dataLevel === 3 ? " تا پیش‌نمایش واقعی نیاید، تأیید سطح ۳ ممکن نیست." : ""}
              </p>
            )}
            {dataLevel === 3 && (
              <label className="flex items-center gap-2.5 min-h-11 rounded-xl border border-rose-500/40 bg-rose-600/10 px-3 cursor-pointer">
                <input type="checkbox" className="w-5 h-5 accent-rose-500"
                  disabled={!serverPreview}
                  checked={previewConfirmed && Boolean(serverPreview)}
                  onChange={(e) => setPreviewConfirmed(e.target.checked)} />
                <span className="font-semibold text-rose-100">
                  دیدم؛ متن کامل یادداشت‌ها و احساساتم به Gemini ارسال شود
                </span>
              </label>
            )}
          </div>
        )}

        {aiConfigured === false && <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs leading-6 text-amber-200">Gemini هنوز وصل نیست: کلید <b dir="ltr">GEMINI_API_KEY</b> روی Worker نیست. در پوشه backend بزن: <code dir="ltr">npx.cmd wrangler secret put GEMINI_API_KEY</code> و کلید را همان‌جا وارد کن، نه در چت. تا آن وقت گزارش آماری محلی کار می‌کند.</div>}
        <SubmitButton variant="primary" loading={analyzing} onClick={runAiNow}
          disabled={dataLevel === 3 && !previewConfirmed}>
          {dataLevel === 3 && !previewConfirmed
            ? "اول پیش‌نمایش سطح ۳ را تأیید کن"
            : "اجرای تحلیل همبستگی با Gemini"}
        </SubmitButton>
      </div>

          </Fold>
          <Fold title="گزارش‌های AI ساخته‌شده" defaultOpen>
      {/* AI Reports */}
      {loading ? (
        <div className="space-y-2">{[1, 2].map((i) => <div key={i} className="skeleton h-32 rounded-3xl" />)}</div>
      ) : latest ? (
        <>
          {reportCard(latest, true)}
          {olderReports.length > 0 && (
            <div className="space-y-2">
              <SectionTitle>گزارش‌های قبلی</SectionTitle>
              {olderReports.map((r) => reportCard(r, false))}
              {reports.length > 4 && (
                <button type="button" onClick={() => setShowAllReports(!showAllReports)}
                  className="w-full min-h-11 rounded-xl border border-zinc-700 text-xs font-bold text-zinc-200">
                  {showAllReports ? "نمایش کمتر" : `نمایش همه گزارش‌ها (${reports.length - 1})`}
                </button>
              )}
            </div>
          )}
        </>
      ) : (
        !loadErrs.reports && (
          <div className="card p-6 text-center text-xs text-zinc-400">
            هنوز گزارش AI ساخته نشده؛ بازه و تمرکز را انتخاب کن و تحلیل را اجرا کن.
          </div>
        )
      )}

          </Fold>
          <Fold title="نمای روزانه داده (۱۴ روز اخیر)">
      {/* Daily Digest Preview */}
      <div className="space-y-2">
        <SectionTitle>نمای روزانه داده (۱۴ روز اخیر)</SectionTitle>
        {errBanner("digest")}
        {loading ? (
          <div className="space-y-2">{[1, 2, 3].map((i) => <div key={i} className="skeleton h-16 rounded-3xl" />)}</div>
        ) : days.length === 0 ? (
          <div className="card p-5 text-center text-xs text-zinc-400">هنوز داده‌ای برای تحلیل موجود نیست.</div>
        ) : (
          days.map((d) => (
            <div key={d.date} className="card p-3 text-xs flex items-center justify-between gap-2">
              <div>
                <div className="font-semibold text-zinc-200 tabular-nums">{dateOnlyLabel(d.date)}</div>
                <div className="text-[11px] text-zinc-400 mt-0.5 tabular-nums">
                  {d.has_data
                    ? `تسک: ${d.tasks ? `${d.tasks.done}/${d.tasks.total}` : "—"} • خواب: ${d.sleep?.quality_score ?? "—"}/5 • باشگاه: ${d.gym?.sessions ?? 0}`
                    : "بدون ثبت"}
                </div>
              </div>
              <div className="text-left tabular-nums">
                <div dir="ltr" className={`font-bold ${(d.trading?.net_pnl_usdt ?? 0) >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                  {d.trading && d.trading.trades_count > 0 ? `${d.trading.net_pnl_usdt >= 0 ? "+" : ""}${d.trading.net_pnl_usdt}$` : "—"}
                </div>
                <div className="text-[11px] text-zinc-400">انضباط: {d.trading?.avg_rule_adherence ?? "—"}</div>
              </div>
            </div>
          ))
        )}
      </div>
          </Fold>
        </>
      )}
    </div>
  );
}
