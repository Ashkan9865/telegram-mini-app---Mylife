import React, { useCallback, useEffect, useState } from "react";
import { CloudUpload, Sparkles, AlertTriangle, CheckCircle2, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { formatTimeTehran } from "../lib/format";
import { haptic } from "../lib/telegram";
import { SectionTitle, SubmitButton } from "../components/ui";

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

export function AnalyticsTab({ onToast }: { onToast: (msg: string, err?: boolean) => void }) {
  const [backups, setBackups] = useState<BackupRun[]>([]);
  const [days, setDays] = useState<DigestDay[]>([]);
  const [reports, setReports] = useState<AiReport[]>([]);
  const [aiConfigured, setAiConfigured] = useState<boolean>(true);
  const [selectedDays, setSelectedDays] = useState<number>(30);
  const [selectedFocus, setSelectedFocus] = useState<AiReport["focus"]>("overview");
  const [analyzing, setAnalyzing] = useState(false);
  const [dataLevel, setDataLevel] = useState<1 | 2 | 3>(2);
  const [running, setRunning] = useState(false);

  const load = useCallback(async () => {
    try {
      const [b, d, r] = await Promise.all([
        api.get<{ ok: true; items: BackupRun[] }>("/api/backups"),
        api.get<{ ok: true; days: DigestDay[] }>("/api/analytics/digest"),
        api.get<{ ok: true; ai_configured: boolean; data_level?: number; items: AiReport[] }>("/api/ai/reports"),
      ]);
      setBackups(b.items);
      setDays(d.days.slice(-14).reverse());
      setReports(r.items);
      setAiConfigured(r.ai_configured);
      if (r.data_level === 1 || r.data_level === 2 || r.data_level === 3) setDataLevel(r.data_level);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در بارگذاری گزارش", true);
    }
  }, [onToast]);

  useEffect(() => {
    load();
  }, [load]);

  async function changeDataLevel(level: 1 | 2 | 3) {
    setDataLevel(level);
    try {
      await api.put("/api/settings/ai-data-level", { level });
      onToast("سطح داده ارسالی به Gemini ذخیره شد");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "ذخیره سطح داده ناموفق بود", true);
    }
  }

  async function runAiNow() {
    setAnalyzing(true);
    try {
      const res = await api.post<{ ok: true; cached?: boolean; report: AiReport }>("/api/ai/analyze", {
        days: selectedDays,
        focus: selectedFocus,
        data_level: dataLevel,
      });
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
    try {
      await api.del(`/api/ai/reports/${id}`);
      setReports((prev) => prev.filter((x) => x.id !== id));
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در حذف گزارش", true);
    }
  }

  async function runBackupNow() {
    setRunning(true);
    try {
      const res = await api.post<{ ok: boolean; status: string; gdriveStatus: string }>("/api/backups/run");
      haptic(res.ok ? "success" : "error");
      onToast(`بکاپ انجام شد (${res.status})`, !res.ok);
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در اجرای بکاپ", true);
    } finally {
      setRunning(false);
    }
  }

  const latest = reports[0];

  return (
    <div className="space-y-4">
      {/* Gemini AI Pattern-Mining Panel */}
      <div className="card p-4 space-y-3 border-indigo-500/30">
        <SectionTitle
          action={
            <span
              className={`text-[10px] px-2 py-0.5 rounded-full border ${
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

        <div className="grid grid-cols-2 gap-2">
          <select
            className="input-base text-xs"
            value={selectedDays}
            onChange={(e) => setSelectedDays(Number(e.target.value))}
          >
            <option value={7}>۷ روز اخیر</option>
            <option value={14}>۱۴ روز اخیر</option>
            <option value={30}>۳۰ روز اخیر</option>
            <option value={90}>۹۰ روز اخیر</option>
          </select>
          <select
            className="input-base text-xs"
            value={selectedFocus}
            onChange={(e) => setSelectedFocus(e.target.value as AiReport["focus"])}
          >
            {Object.entries(FOCUS_LABELS).map(([k, v]) => (
              <option key={k} value={k}>تمرکز: {v}</option>
            ))}
          </select>
        </div>

        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold text-zinc-400">سطح داده ارسالی به Gemini</div>
          <div className="grid grid-cols-3 gap-1.5">
            {([
              { level: 1 as const, label: "۱: فقط اعداد" },
              { level: 2 as const, label: "۲: برچسب‌ها" },
              { level: 3 as const, label: "۳: متن کامل" },
            ]).map((o) => (
              <button
                key={o.level}
                type="button"
                onClick={() => changeDataLevel(o.level)}
                className={`py-1.5 rounded-xl border text-[11px] font-medium transition ${
                  dataLevel === o.level
                    ? "bg-indigo-600/25 border-indigo-500 text-indigo-200"
                    : "bg-zinc-900 border-zinc-800 text-zinc-400"
                }`}
              >
                {o.label}
              </button>
            ))}
          </div>
          <p className="text-[10px] text-zinc-500 leading-relaxed">
            سطح ۲ پیش‌فرض است: نام غذا و یادداشت خام ارسال نمی‌شود و به‌جای آن برچسب‌هایی مثل سنگین/سبک، پروتئین بالا، کافئین‌دار و استرس/خستگی می‌رود تا ارتباط‌سنجی حفظ شود.
          </p>
        </div>

        <SubmitButton variant="primary" loading={analyzing} onClick={runAiNow}>
          اجرای تحلیل همبستگی با Gemini
        </SubmitButton>
      </div>

      {/* Latest AI Report */}
      {latest && (
        <div className="card p-4 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-zinc-100">{latest.headline}</h3>
              <div className="text-[10px] text-zinc-500 mt-0.5 tabular-nums" dir="ltr">
                {latest.range_from} → {latest.range_to} • {latest.model} • {FOCUS_LABELS[latest.focus]}
              </div>
            </div>
            <button
              type="button"
              onClick={() => removeReport(latest.id)}
              className="p-1.5 text-zinc-500 hover:text-rose-400"
              aria-label="حذف گزارش"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>

          <p className="text-xs text-zinc-300 leading-relaxed">{latest.summary_fa}</p>

          {latest.correlations.length > 0 && (
            <div className="space-y-2">
              <div className="text-[11px] font-semibold text-zinc-400">همبستگی‌های کشف‌شده</div>
              {latest.correlations.map((c, idx) => {
                const st = STRENGTH_STYLE[c.strength] ?? STRENGTH_STYLE.weak!;
                return (
                  <div key={idx} className="bg-zinc-950/70 border border-zinc-800 rounded-xl p-2.5 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-indigo-300">{c.domains}</span>
                      <span className={`text-[10px] px-1.5 py-0.5 rounded border ${st.cls}`}>{st.label}</span>
                    </div>
                    <div className="text-xs text-zinc-200 leading-relaxed">{c.finding}</div>
                    <div className="text-[10px] text-zinc-500">{c.evidence}{typeof c.sample_size === "number" ? ` • نمونه: ${c.sample_size}` : ""}</div>
                  </div>
                );
              })}
            </div>
          )}

          {latest.risk_alerts.length > 0 && (
            <div className="bg-rose-950/40 border border-rose-500/30 rounded-xl p-2.5 space-y-1">
              <div className="text-[11px] font-semibold text-rose-300 flex items-center gap-1">
                <AlertTriangle className="w-3.5 h-3.5" /> هشدارهای ریسک
              </div>
              {latest.risk_alerts.map((w, i) => (
                <div key={i} className="text-xs text-rose-200">• {w}</div>
              ))}
            </div>
          )}

          {latest.action_plan.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold text-emerald-300 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" /> برنامه اقدام پیشنهادی
              </div>
              {latest.action_plan.map((a, i) => (
                <div key={i} className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-2.5 text-xs">
                  <div className="font-semibold text-zinc-100">{a.title}</div>
                  <div className="text-zinc-400 mt-0.5">{a.reason}</div>
                </div>
              ))}
            </div>
          )}

          {latest.confidence_note && (
            <div className="text-[10px] text-zinc-500 italic border-t border-zinc-800 pt-2">
              {latest.confidence_note}
            </div>
          )}
        </div>
      )}

      {/* Backup Card */}
      <div className="card p-4 space-y-3">
        <SectionTitle>
          <span className="inline-flex items-center gap-1.5">
            <CloudUpload className="w-4 h-4 text-sky-400" /> بکاپ روزانه (CSV + AI Digest)
          </span>
        </SectionTitle>
        <p className="text-xs text-zinc-400 leading-relaxed">
          کرون خودکار هر شب ساعت ۲۳:۰۰ به وقت تهران، تمام جداول را بدون برش <code dir="ltr">LIMIT</code> به فرمت CSV (با UTF-8 BOM) همراه با
          دو خروجی ترید (کامل و تمیز) و فایل <code dir="ltr">ai_daily_digest.json</code> در R2 و Google Drive ذخیره می‌کند.
        </p>
        <SubmitButton variant="sky" loading={running} onClick={runBackupNow}>
          اجرای دستی بکاپ همین الان
        </SubmitButton>
      </div>

      {/* Daily Digest Preview */}
      <div className="space-y-2">
        <SectionTitle>نمای روزانه داده (۱۴ روز اخیر)</SectionTitle>
        {days.length === 0 ? (
          <div className="card p-5 text-center text-xs text-zinc-500">هنوز داده‌ای برای تحلیل موجود نیست.</div>
        ) : (
          days.map((d) => (
            <div key={d.date} className="card p-3 text-xs flex items-center justify-between gap-2">
              <div>
                <div dir="ltr" className="font-semibold text-zinc-200 text-right tabular-nums">{d.date}</div>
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
                <div className="text-[10px] text-zinc-500">انضباط: {d.trading?.avg_rule_adherence ?? "—"}</div>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Backup History */}
      <div className="space-y-2">
        <SectionTitle>تاریخچه اجراهای بکاپ</SectionTitle>
        {backups.length === 0 ? (
          <div className="card p-5 text-center text-xs text-zinc-500">هنوز بکاپی اجرا نشده است.</div>
        ) : (
          backups.map((b) => (
            <div key={b.id} className="card p-3 text-xs space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-medium text-zinc-200">
                  {b.trigger_source} • {formatTimeTehran(b.started_at)}
                </span>
                <span className={`px-2 py-0.5 rounded-md text-[10px] ${
                  b.status === "ok"
                    ? "bg-emerald-500/20 text-emerald-300"
                    : b.status === "partial"
                      ? "bg-amber-500/20 text-amber-300"
                      : "bg-rose-500/20 text-rose-300"
                }`}>
                  {b.status}
                </span>
              </div>
              <div className="text-[11px] text-zinc-400">Drive: {b.gdrive_status}</div>
              {b.error_message && <div className="text-[10px] text-rose-300">{b.error_message}</div>}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
