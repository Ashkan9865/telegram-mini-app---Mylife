import React, { useCallback, useEffect, useState } from "react";
import { Settings2, Plus, Trash2, Pencil, Check, X, ChevronDown } from "lucide-react";
import { api } from "../lib/api";
import { BottomSheet, ErrorCard, Skeleton, SubmitButton } from "./ui";
import { getAppTimezone, setAppTimezone } from "../lib/format";

export type ListGroup = { title: string; source: "app" | "trade"; kind: string; hint?: string };
export type DefaultField = { key: string; label: string; step?: string; type?: "number" | "text" | "timezone" };
export const TIMEZONE_OPTIONS = ["Asia/Tehran", "Asia/Dubai", "Asia/Istanbul", "Asia/Kabul", "Europe/London", "Europe/Berlin", "America/New_York", "America/Los_Angeles", "UTC"];

/** Per-section settings: lazy-loads ONLY this section's data when opened,
 *  cached 60s, big 48px+ touch targets, glass rows. */
export function SectionSettings({ title, groups, defaults = [], tradingAccount = false, onToast, onChanged }: {
  title: string; groups: ListGroup[]; defaults?: DefaultField[]; tradingAccount?: boolean;
  onToast: (m: string, e?: boolean, undo?: () => void) => void; onChanged?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [app, setApp] = useState<Record<string, any[]>>({});
  const [trade, setTrade] = useState<Record<string, any[]>>({});
  const [openGroup, setOpenGroup] = useState(groups[0]?.kind ?? "");
  const [draft, setDraft] = useState("");
  const [editId, setEditId] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  const [defs, setDefs] = useState<any>({});
  const [acct, setAcct] = useState<any>({});
  const [loadError, setLoadError] = useState("");

  const load = useCallback(async (force = false) => {
    try {
      const jobs: Promise<any>[] = [];
      if (groups.some(g => g.source === "app")) jobs.push(api.getCached<any>("/api/lists", force ? 0 : 60000).then(r => setApp(r.lists ?? {})));
      if (groups.some(g => g.source === "trade")) jobs.push(api.getCached<any>("/api/trading/variables", force ? 0 : 60000).then(r => setTrade(r.variables ?? {})));
      jobs.push(api.getCached<any>("/api/settings/defaults", force ? 0 : 60000).then(r => { const d = r.defaults ?? {}; setDefs(d); if (typeof d.timezone === "string") setAppTimezone(d.timezone); }));
      if (tradingAccount) jobs.push(api.getCached<any>("/api/trading/stats", force ? 0 : 60000).then(r => setAcct({
        starting_balance_usdt: r.account?.starting_balance_usdt ?? "", default_risk_pct: r.account?.default_risk_pct ?? 1,
        default_fee_rate_pct: r.account?.default_fee_rate_pct ?? 0.05, current: r.account?.current_balance_usdt ?? 0 })));
      const results = await Promise.allSettled(jobs); setLoaded(true);
      const failed = results.find(r => r.status === "rejected") as PromiseRejectedResult | undefined;
      setLoadError(failed ? (failed.reason instanceof Error ? failed.reason.message : "خطا در تنظیمات بخش") : "");
    } catch (e) { setLoaded(true); setLoadError(e instanceof Error ? e.message : "خطا در تنظیمات بخش"); }
  }, [groups, defaults.length, tradingAccount, onToast]);

  useEffect(() => { if (open && !loaded) load(); }, [open, loaded, load]);

  const refresh = async () => { await load(true); onChanged?.(); };
  async function add(g: ListGroup) { if (!draft.trim()) return;
    try { await api.post(g.source === "app" ? "/api/lists" : "/api/trading/variables", { kind: g.kind, value: draft.trim(), label: draft.trim() });
      setDraft(""); onToast("به لیست اضافه شد"); refresh(); } catch (e) { onToast(e instanceof Error ? e.message : "خطا", true); } }
  async function saveEdit(g: ListGroup, id: number) { if (!editText.trim()) return;
    try { await api.patch(g.source === "app" ? `/api/lists/${id}` : `/api/trading/variables/${id}`, { value: editText.trim(), label: editText.trim() });
      setEditId(null); onToast("ویرایش شد"); refresh(); } catch (e) { onToast(e instanceof Error ? e.message : "خطا", true); } }
  async function remove(g: ListGroup, id: number) {
    try { await api.del(g.source === "app" ? `/api/lists/${id}` : `/api/trading/variables/${id}`); onToast("حذف شد"); refresh(); }
    catch (e) { onToast(e instanceof Error ? e.message : "خطا", true); } }

  return <>
    <button type="button" onClick={() => setOpen(true)} aria-label={`تنظیمات ${title}`}
      className="glass-btn inline-flex items-center gap-1.5 min-h-11 px-3.5 rounded-2xl text-xs font-semibold text-indigo-200">
      <Settings2 className="w-4 h-4" /> تنظیمات این بخش
    </button>
    <BottomSheet open={open} title={`⚙ تنظیمات ${title}`} onClose={() => setOpen(false)}>
      {!loaded ? <Skeleton rows={3} /> : <>
      {loadError && <ErrorCard message={loadError} onRetry={() => { setLoaded(false); load(true); }} />}
      {tradingAccount && <div className="glass p-4 space-y-3">
        <div className="text-sm font-bold">سرمایه و ریسک</div>
        {([["starting_balance_usdt","حجم/مبلغ سرمایه اولیه USDT"],["default_risk_pct","ریسک ثابت هر معامله ٪"],["default_fee_rate_pct","کارمزد پیش‌فرض ٪"]] as [string,string][]).map(([k,l]) =>
          <label key={k} className="block text-xs text-zinc-400">{l}
            <input dir="ltr" inputMode="decimal" className="input-base mt-1.5 min-h-12 text-base" value={acct[k] ?? ""}
              onChange={e => setAcct({ ...acct, [k]: e.target.value })} /></label>)}
        <div className="text-[11px] text-zinc-400">موجودی فعلی محاسبه‌شده: {acct.current ?? 0}</div>
        <SubmitButton onClick={async () => { try { await api.patch("/api/trading/account", {
          starting_balance_usdt: Number(acct.starting_balance_usdt || 0), default_risk_pct: Number(acct.default_risk_pct),
          default_fee_rate_pct: Number(acct.default_fee_rate_pct) }); onToast("سرمایه و ریسک ذخیره شد"); refresh(); }
          catch (e) { onToast(e instanceof Error ? e.message : "خطا", true); } }}>ذخیره سرمایه و ریسک</SubmitButton>
      </div>}
      {defaults.length > 0 && <div className="glass p-4 space-y-3">
        <div className="text-sm font-bold">پیش‌فرض‌های این بخش</div>
        <div className="grid grid-cols-2 gap-2.5">{defaults.map(f =>
          <label key={f.key} className="text-xs text-zinc-300">{f.label}
            {f.type === "timezone" ? (
              <select dir="ltr" className="input-base mt-1.5 min-h-12 text-base" value={defs[f.key] ?? getAppTimezone()}
                onChange={e => setDefs({ ...defs, [f.key]: e.target.value })}>
                {TIMEZONE_OPTIONS.map(tz => <option key={tz} value={tz}>{tz}</option>)}
              </select>
            ) : (
              <input dir="ltr" inputMode={f.type === "text" ? "text" : "decimal"} className="input-base mt-1.5 min-h-12 text-base" value={defs[f.key] ?? ""}
                onChange={e => setDefs({ ...defs, [f.key]: f.type === "text" ? e.target.value : Number(e.target.value) })} />
            )}</label>)}</div>
        <SubmitButton variant="secondary" onClick={async () => { try { const payload = { ...defs, timezone: defs.timezone ?? getAppTimezone() }; await api.put("/api/settings/defaults", payload);
          setAppTimezone(payload.timezone); onToast("پیش‌فرض‌ها ذخیره شدند"); refresh(); } catch (e) { onToast(e instanceof Error ? e.message : "خطا", true); } }}>
          ذخیره پیش‌فرض‌ها</SubmitButton>
      </div>}
      {groups.map(g => { const items = (g.source === "app" ? app[g.kind] : trade[g.kind]) ?? []; const isOpen = openGroup === g.kind;
        return <div key={g.kind} className="glass overflow-hidden">
          <button type="button" className="w-full min-h-14 px-4 flex items-center justify-between text-sm font-bold"
            onClick={() => { setOpenGroup(isOpen ? "" : g.kind); setDraft(""); setEditId(null); }}>
            <span>{g.title}</span>
            <span className="flex items-center gap-1.5 text-zinc-400 text-xs font-medium">{items.length} مورد
              <ChevronDown className={`w-4 h-4 transition-transform ${isOpen ? "rotate-180" : ""}`} /></span>
          </button>
          {isOpen && <div className="px-3 pb-3 space-y-2">
            <div className="flex gap-2">
              <input className="input-base min-h-12 text-base" placeholder={g.hint ?? "مورد جدید..."} value={draft}
                onChange={e => setDraft(e.target.value)} onKeyDown={e => e.key === "Enter" && add(g)} />
              <button type="button" onClick={() => add(g)} aria-label="افزودن"
                className="shrink-0 w-12 min-h-12 rounded-2xl bg-gradient-to-b from-indigo-500 to-indigo-700 text-white grid place-items-center shadow-lg shadow-indigo-950/50">
                <Plus className="w-5 h-5" /></button>
            </div>
            {items.length === 0 && <p className="text-xs text-zinc-400 px-1 py-2">هنوز موردی نیست؛ اولین را اضافه کن.</p>}
            {items.map((it: any) => <div key={it.id} className="glass-row flex items-center gap-2 min-h-14 px-3 rounded-2xl">
              {editId === it.id ? <>
                <input autoFocus className="input-base min-h-11 flex-1 text-base" value={editText} onChange={e => setEditText(e.target.value)}
                  onKeyDown={e => e.key === "Enter" && saveEdit(g, it.id)} />
                <button type="button" onClick={() => saveEdit(g, it.id)} aria-label="ذخیره ویرایش"
                  className="shrink-0 w-11 h-11 rounded-xl bg-emerald-600/25 border border-emerald-500/50 text-emerald-300 grid place-items-center"><Check className="w-5 h-5" /></button>
                <button type="button" onClick={() => setEditId(null)} aria-label="لغو"
                  className="shrink-0 w-11 h-11 rounded-xl bg-zinc-800/80 border border-zinc-700 text-zinc-300 grid place-items-center"><X className="w-5 h-5" /></button>
              </> : <>
                <span className="flex-1 text-sm font-medium truncate">{it.label || it.value}</span>
                <button type="button" onClick={() => { setEditId(it.id); setEditText(it.value); }} aria-label={`ویرایش ${it.label || it.value}`}
                  className="shrink-0 min-w-11 h-11 px-2.5 rounded-xl bg-indigo-600/20 border border-indigo-500/40 text-indigo-200 inline-flex items-center gap-1 text-xs font-semibold">
                  <Pencil className="w-4 h-4" /> ویرایش</button>
                <button type="button" onClick={() => remove(g, it.id)} aria-label={`حذف ${it.label || it.value}`}
                  className="shrink-0 min-w-11 h-11 px-2.5 rounded-xl bg-rose-600/15 border border-rose-500/40 text-rose-300 inline-flex items-center gap-1 text-xs font-semibold">
                  <Trash2 className="w-4 h-4" /> حذف</button>
              </>}
            </div>)}
          </div>}
        </div>; })}
      </>}
    </BottomSheet>
  </>;
}

export class TabErrorBoundary extends React.Component<{ children: React.ReactNode; onReset?: () => void }, { err: Error | null }> {
  state = { err: null as Error | null };
  static getDerivedStateFromError(err: Error) { return { err }; }
  render() {
    if (!this.state.err) return this.props.children;
    return <div className="glass p-6 text-center space-y-3">
      <div className="text-3xl">⚠️</div>
      <div className="text-sm font-bold">این بخش باز نشد</div>
      <p className="text-xs text-zinc-400 leading-6">{this.state.err.message || "خطای ناشناخته"}<br/>داده‌ات سر جایش است؛ دوباره تلاش کن.</p>
      <button type="button" className="min-h-12 px-5 rounded-2xl bg-indigo-600 text-white text-sm font-bold"
        onClick={() => { this.setState({ err: null }); this.props.onReset?.(); }}>تلاش دوباره</button>
    </div>;
  }
}
