import React, { useCallback, useEffect, useRef, useState } from "react";
import { CloudUpload, Search } from "lucide-react";
import { api } from "../lib/api";
import { backupStatusFa, destinationFa, formatDateShort, formatTime } from "../lib/format";
import { tryGet } from "../lib/phase13";
import { haptic } from "../lib/telegram";
import type { TabId } from "../types";
import type { Toast } from "./healthPanels";
import { BottomSheet, SectionTitle, SubmitButton } from "./ui";

interface BackupRun { id: number; trigger_source: string; started_at: string; status: string; gdrive_status: string; r2_prefix?: string; error_message?: string }
const dtLabel = (iso?: string | null) => (iso ? `${formatDateShort(iso)} • ${formatTime(iso)}` : "—");

/** Full backup UI — moved Analytics -> Settings (phase13). */
export function BackupPanel({ onToast }: { onToast: Toast }) {
  const [backups, setBackups] = useState<BackupRun[]>([]);
  const [destinations, setDestinations] = useState<{ r2?: boolean; gdrive?: boolean }>({});
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    const [b, bs] = await Promise.allSettled([
      api.get<{ ok: true; items: BackupRun[] }>("/api/backups"),
      api.get<{ ok: true; destinations?: { r2?: boolean; gdrive?: boolean } }>("/api/backups/status"),
    ]);
    if (b.status === "fulfilled") { setBackups(Array.isArray(b.value.items) ? b.value.items : []); setErr(""); }
    else setErr(b.reason instanceof Error ? b.reason.message : "خطا در بارگذاری بکاپ‌ها");
    if (bs.status === "fulfilled" && bs.value.destinations) setDestinations(bs.value.destinations);
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function runNow() {
    setRunning(true);
    try {
      const res = await api.post<{ ok: boolean; status: string; gdriveStatus: string }>("/api/backups/run");
      if (!res.status) throw new Error("وضعیت بکاپ از سرور برنگشت؛ فهرست بکاپ‌ها را چک کن");
      haptic(res.ok ? "success" : "error");
      onToast(`بکاپ انجام شد (${backupStatusFa(res.status)})`, !res.ok);
      await load();
    } catch (e) { haptic("error"); onToast(e instanceof Error ? e.message : "خطا در اجرای بکاپ", true); }
    finally { setRunning(false); }
  }

  return (
    <div className="card p-4 space-y-3">
      <SectionTitle><span className="inline-flex items-center gap-1.5"><CloudUpload className="w-4 h-4 text-sky-300" /> بکاپ روزانه (CSV + AI Digest)</span></SectionTitle>
      {err && <div className="glass p-3 text-xs text-rose-200 flex items-center justify-between gap-2"><span>{err}</span>
        <button type="button" className="min-h-11 px-4 rounded-xl bg-rose-600 text-white font-bold shrink-0" onClick={() => { setLoading(true); void load(); }}>تلاش دوباره</button></div>}
      {backups[0] && (
        <p className="text-xs text-zinc-400">آخرین بکاپ: <b className="text-zinc-200">{dtLabel(backups[0].started_at)}</b>
          {" • وضعیت: "}<b className={backups[0].status === "ok" ? "text-emerald-300" : "text-amber-300"}>{backupStatusFa(backups[0].status)}</b>
          {" • Drive: "}{backupStatusFa(backups[0].gdrive_status)}</p>
      )}
      <p className="text-xs text-zinc-400 leading-relaxed">
        کرون خودکار هر شب ساعت ۲۳:۰۰ به وقت تهران، تمام جداول را به CSV همراه با خروجی‌های ترید و
        فایل <code dir="ltr">ai_daily_digest.json</code> ذخیره می‌کند.
        مقصدها الان: Google Drive {destinationFa(destinations.gdrive)}، R2 {destinationFa(destinations.r2)}.
        {destinations.r2 ? "" : " تا وقتی R2 فعال نشود، بکاپ فقط روی Google Drive می‌نشیند."}
      </p>
      <SubmitButton variant="sky" loading={running} onClick={runNow}>اجرای دستی بکاپ همین الان</SubmitButton>
      <div className="space-y-2 border-t border-zinc-800 pt-3">
        <div className="text-xs font-semibold text-zinc-200">تاریخچه اجراهای بکاپ</div>
        {loading ? <div className="skeleton h-16 rounded-2xl" />
          : backups.length === 0 ? <p className="text-xs text-zinc-400">هنوز بکاپی اجرا نشده است.</p>
          : backups.map((b) => (
            <div key={b.id} className="glass-row rounded-xl p-3 text-xs space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-zinc-200 tabular-nums">{b.trigger_source} • {dtLabel(b.started_at)}</span>
                <span className={`px-2 py-1 rounded-md text-[11px] ${b.status === "ok" ? "bg-emerald-500/20 text-emerald-300" : b.status === "partial" ? "bg-amber-500/20 text-amber-300" : "bg-rose-500/20 text-rose-300"}`}>
                  {backupStatusFa(b.status)}
                </span>
              </div>
              <div className="text-[11px] text-zinc-400">Drive: {backupStatusFa(b.gdrive_status)}{b.r2_prefix ? <> • R2: <span dir="ltr">{b.r2_prefix}</span></> : " • R2: —"}</div>
              {b.error_message && <div className="text-[11px] text-rose-300">{b.error_message}</div>}
            </div>
          ))}
      </div>
    </div>
  );
}

interface Hit { id: string; tab: TabId; kind: string; title: string; sub?: string }
const norm = (t: string) => t.toLowerCase().replace(/ي/g, "ی").replace(/ك/g, "ک").replace(/[‌\s]+/g, " ").trim();

/** Global search: optional /api/search, else client-side over existing lists. */
export function GlobalSearch({ open, onClose, onNavigate }: {
  open: boolean; onClose: () => void; onNavigate: (t: TabId) => void;
}) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [busy, setBusy] = useState(false);
  const [source, setSource] = useState("");
  const seq = useRef(0);

  useEffect(() => { if (open) { setQ(""); setHits([]); setSource(""); } }, [open ]);
  useEffect(() => {
    const query = q.trim();
    if (!open || query.length < 2) { setHits([]); return; }
    const my = ++seq.current;
    setBusy(true);
    const timer = window.setTimeout(async () => {
      const remote = await tryGet<{ ok: true; items?: Record<string, unknown>[]; results?: Record<string, unknown>[] }>(
        `/api/search?q=${encodeURIComponent(query)}`);
      const remoteItems = remote?.items ?? remote?.results;
      if (seq.current !== my) return;
      if (Array.isArray(remoteItems)) {
        setHits(remoteItems.slice(0, 40).map((r, i) => ({
          id: String(r.id ?? i),
          tab: (typeof r.tab === "string" ? r.tab : "today") as TabId,
          kind: String(r.kind ?? r.type ?? "نتیجه"),
          title: String(r.title ?? r.name ?? r.label ?? "بدون عنوان"),
          sub: typeof r.subtitle === "string" ? r.subtitle : typeof r.note === "string" ? r.note : undefined,
        })));
        setSource("جست‌وجوی سرور"); setBusy(false); return;
      }
      // Fallback: existing list endpoints, filtered locally.
      const [tasks, acts, sleep, meals, fin, trades, journal, workouts, wellness] = await Promise.allSettled([
        api.getCached<any>("/api/tasks", 60000), api.getCached<any>("/api/activity", 60000),
        api.getCached<any>("/api/sleep?limit=30", 60000), api.getCached<any>("/api/meals?limit=30", 60000),
        api.getCached<any>("/api/finance?range=all&limit=50", 60000),
        api.getCached<any>("/api/trading/trades?limit=50", 60000),
        api.getCached<any>("/api/trading/journal?limit=30", 60000),
        api.getCached<any>("/api/workouts?limit=30", 60000),
        api.getCached<any>("/api/wellness", 60000),
      ]);
      if (seq.current !== my) return;
      const nq = norm(query); const out: Hit[] = [];
      const push = (tab: TabId, kind: string, items: any[] | undefined, title: (x: any) => string, sub?: (x: any) => string) => {
        for (const x of items ?? []) {
          const t = title(x); const s = sub?.(x) ?? "";
          if (norm(`${t} ${s}`).includes(nq)) out.push({ id: `${kind}-${x.id}`, tab, kind, title: t || "بدون عنوان", sub: s || undefined });
        }
      };
      const val = (r: PromiseSettledResult<any>) => (r.status === "fulfilled" ? r.value?.items : undefined);
      push("today", "تسک", val(tasks), (x) => x.title, (x) => x.local_date ?? "");
      push("today", "فعالیت", val(acts), (x) => x.title, (x) => x.note ?? "");
      push("checkin", "خواب", val(sleep), (x) => x.type === "pre_sleep" ? "قبل خواب" : "بیداری", (x) => `${x.local_date ?? ""} ${x.note ?? ""}`);
      push("checkin", "غذا", val(meals), (x) => x.meal_name || x.meal_slot, (x) => x.note ?? "");
      push("finance", "تراکنش", val(fin), (x) => x.category, (x) => `${x.amount} ${x.currency} ${x.note ?? ""}`);
      push("trading", "پوزیشن", val(trades), (x) => `${x.symbol} ${x.side}`, (x) => `${x.strategy ?? ""} ${x.memo ?? ""}`);
      push("trading", "دفترچه", val(journal), (x) => x.title || x.kind, (x) => x.body ?? "");
      push("gym", "تمرین", val(workouts), (x) => x.workout_type, (x) => x.local_date ?? "");
      push("checkin", "قرص/مکمل", val(wellness), (x) => x.name, (x) => x.kind ?? "");
      setHits(out.slice(0, 40)); setSource("جست‌وجوی محلی از لیست‌های موجود"); setBusy(false);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [q, open]);

  return (
    <BottomSheet open={open} title="جست‌وجوی سراسری" onClose={onClose}>
      <div className="relative">
        <Search className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400" />
        <input autoFocus className="input-base pr-9" placeholder="تسک، غذا، نماد، تراکنش، یادداشت…" value={q}
          onChange={(e) => setQ(e.target.value)} aria-label="جست‌وجو" />
      </div>
      {q.trim().length < 2 ? <p className="text-xs text-zinc-400">دست‌کم دو حرف بنویس.</p>
        : busy ? <div className="skeleton h-16 rounded-2xl" />
        : hits.length === 0 ? <p className="text-xs text-zinc-400">چیزی پیدا نشد.</p>
        : <>
            <p className="text-[11px] text-zinc-400">{hits.length} نتیجه • {source}</p>
            <div className="space-y-1.5">
              {hits.map((h) => (
                <button key={h.id} type="button" onClick={() => { onNavigate(h.tab); onClose(); }}
                  className="w-full min-h-11 text-right glass-row rounded-xl px-3 py-2">
                  <span className="text-[11px] px-1.5 py-0.5 rounded bg-indigo-600/25 text-indigo-200 ml-1.5">{h.kind}</span>
                  <span className="text-sm font-medium">{h.title}</span>
                  {h.sub && <span className="block text-[11px] text-zinc-400 truncate mt-0.5">{h.sub}</span>}
                </button>
              ))}
            </div>
          </>}
    </BottomSheet>
  );
}
