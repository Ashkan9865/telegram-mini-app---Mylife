import React, { useCallback, useEffect, useMemo, useState } from "react";
import { CloudUpload, Sparkles, AlertTriangle, CheckCircle2, Trash2, Eye, ShieldCheck } from "lucide-react";
import { api } from "../lib/api";
import { backupStatusFa, destinationFa, formatDateShort, formatTime } from "../lib/format";
import { haptic } from "../lib/telegram";
import { SectionTitle, SubmitButton } from "../components/ui";

type ToastFn = (msg: string, err?: boolean, undo?: () => void | Promise<void>) => void;

interface BackupRun {
  id: number;
  trigger_source: string;
  started_at: string;
  status: string;
  gdrive_status: string;
  r2_prefix: string;
  error_message: string;
}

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

export function AnalyticsTab({ onToast }: { onToast: ToastFn }) {
  const [backups, setBackups] = useState<BackupRun[]>([]);
  const [days, setDays] = useState<DigestDay[]>([]);
  const [reports, setReports] = useState<AiReport[]>([]);
  const [aiConfigured, setAiConfigured] = useState<boolean>(true);
  const [selectedDays, setSelectedDays] = useState<number>(30);
  const [selectedFocus, setSelectedFocus] = useState<AiReport["focus"]>("overview");
  const [analyzing, setAnalyzing] = useState(false);
  const [dataLevel, setDataLevel] = useState<1 | 2 | 3>(2);
  const [running, setRunning] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadErrs, setLoadErrs] = useState<Record<string, string>>({});
  const [confirmDeleteReportId, setConfirmDeleteReportId] = useState<number | null>(null);
  const [showAllReports, setShowAllReports] = useState(false);

  // AI data preview (required confirmation at level 3, summary at level 2)
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewConfirmed, setPreviewConfirmed] = useState(false);
  const [serverPreview, setServerPreview] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [destinations, setDestinations] = useState<{ r2?: boolean; gdrive?: boolean }>({});
  const [previewLoading, setPreviewLoading] = useState(false);

  const load = useCallback(async () => {
    // allSettled: backups/digest/reports fail independently.
    const [b, d, r, bs] = await Promise.allSettled([
      api.get<{ ok: true; items: BackupRun[] }>("/api/backups"),
      api.get<{ ok: true; days: DigestDay[] }>("/api/analytics/digest"),
      api.get<{ ok: true; ai_configured: boolean; data_level?: number; items: AiReport[] }>("/api/ai/reports"),
      api.get<{ ok: true; destinations?: { r2?: boolean; gdrive?: boolean } }>("/api/backups/status"),
    ]);
    if (bs.status === "fulfilled" && bs.value.destinations) setDestinations(bs.value.destinations);
    const errs: Record<string, string> = {};
    const msg = (x: PromiseRejectedResult, fallback: string) =>
      x.reason instanceof Error ? x.reason.message : fallback;
    if (b.status === "fulfilled") setBackups(Array.isArray(b.value.items) ? b.value.items : []);
    else errs.backups = msg(b, "خطا در بارگذاری بکاپ‌ها");
    if (d.status === "fulfilled") setDays((Array.isArray(d.value.days) ? d.value.days : []).slice(-14).reverse());
    else errs.digest = msg(d, "خطا در بارگذاری نمای روزانه");
    if (r.status === "fulfilled") {
      setReports(Array.isArray(r.value.items) ? r.value.items : []);
      setAiConfigured(r.value.ai_configured);
      if (r.value.data_level === 1 || r.value.data_level === 2 || r.value.data_level === 3)
        setDataLevel(r.value.data_level);
    } else errs.reports = msg(r, "خطا در بارگذاری گزارش‌های AI");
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

  async function runBackupNow() {
    setRunning(true);
    try {
      const res = await api.post<{ ok: boolean; status: string; gdriveStatus: string }>("/api/backups/run");
      if (!res.status) throw new Error("وضعیت بکاپ از سرور برنگشت؛ فهرست بکاپ‌ها را چک کن");
      haptic(res.ok ? "success" : "error");
      onToast(`بکاپ انجام شد (${backupStatusFa(res.status)})`, !res.ok);
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در اجرای بکاپ", true);
    } finally {
      setRunning(false);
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
              {aiConfigured ? "Gemini فعال" : "حالت آماری محلی"}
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

        {!aiConfigured && <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs leading-6 text-amber-200">Gemini هنوز وصل نیست: کلید <b dir="ltr">GEMINI_API_KEY</b> روی Worker نیست. در پوشه backend بزن: <code dir="ltr">npx.cmd wrangler secret put GEMINI_API_KEY</code> و کلید را همان‌جا وارد کن، نه در چت. تا آن وقت گزارش آماری محلی کار می‌کند.</div>}
        <SubmitButton variant="primary" loading={analyzing} onClick={runAiNow}
          disabled={dataLevel === 3 && !previewConfirmed}>
          {dataLevel === 3 && !previewConfirmed
            ? "اول پیش‌نمایش سطح ۳ را تأیید کن"
            : "اجرای تحلیل همبستگی با Gemini"}
        </SubmitButton>
      </div>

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

      {/* Backup Card */}
      <div className="card p-4 space-y-3">
        <SectionTitle>
          <span className="inline-flex items-center gap-1.5">
            <CloudUpload className="w-4 h-4 text-sky-400" /> بکاپ روزانه (CSV + AI Digest)
          </span>
        </SectionTitle>
        {errBanner("backups")}
        {backups[0] && (
          <p className="text-xs text-zinc-400">
            آخرین بکاپ: <b className="text-zinc-200">{dtLabel(backups[0].started_at)}</b>
            {" • وضعیت: "}<b className={backups[0].status === "ok" ? "text-emerald-300" : "text-amber-300"}>{backupStatusFa(backups[0].status)}</b>
            {" • Drive: "}{backupStatusFa(backups[0].gdrive_status)}
          </p>
        )}
        <p className="text-xs text-zinc-400 leading-relaxed">
          کرون خودکار هر شب ساعت ۲۳:۰۰ به وقت تهران، تمام جداول را بدون برش <code dir="ltr">LIMIT</code> به فرمت CSV (با UTF-8 BOM) همراه با
          دو خروجی ترید (کامل و تمیز) و فایل <code dir="ltr">ai_daily_digest.json</code> ذخیره می‌کند.
          مقصدها الان: Google Drive {destinationFa(destinations.gdrive)}، R2 {destinationFa(destinations.r2)}.
          {destinations.r2 ? "" : " تا وقتی R2 فعال نشود، بکاپ فقط روی Google Drive می‌نشیند."}
        </p>
        <SubmitButton variant="sky" loading={running} onClick={runBackupNow}>
          اجرای دستی بکاپ همین الان
        </SubmitButton>
      </div>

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

      {/* Backup History */}
      <div className="space-y-2">
        <SectionTitle>تاریخچه اجراهای بکاپ</SectionTitle>
        {backups.length === 0 ? (
          <div className="card p-5 text-center text-xs text-zinc-400">هنوز بکاپی اجرا نشده است.</div>
        ) : (
          backups.map((b) => (
            <div key={b.id} className="card p-3 text-xs space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-zinc-200 tabular-nums">
                  {b.trigger_source} • {dtLabel(b.started_at)}
                </span>
                <span className={`px-2 py-1 rounded-md text-[11px] ${
                  b.status === "ok"
                    ? "bg-emerald-500/20 text-emerald-300"
                    : b.status === "partial"
                      ? "bg-amber-500/20 text-amber-300"
                      : "bg-rose-500/20 text-rose-300"
                }`}>
                  {backupStatusFa(b.status)}
                </span>
              </div>
              <div className="text-[11px] text-zinc-400">Drive: {backupStatusFa(b.gdrive_status)}{b.r2_prefix ? <> • R2: <span dir="ltr">{b.r2_prefix}</span></> : " • R2: —"}</div>
              {b.error_message && <div className="text-[11px] text-rose-300">{b.error_message}</div>}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
