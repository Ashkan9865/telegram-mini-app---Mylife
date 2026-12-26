import React, { useCallback, useEffect, useState } from "react";
import { Settings2, Plus, Trash2, Pencil, Check, X, ChevronDown, ChevronUp } from "lucide-react";
import { api } from "../lib/api";
import { BottomSheet, ErrorCard, Skeleton, SubmitButton } from "./ui";
import { getAppTimezone, setAppTimezone } from "../lib/format";
import { normalizeNumericText, optionalNumber, requiredNumber } from "../lib/numbers";

export type ListGroup = { title: string; source: "app" | "trade"; kind: string; hint?: string; id?: string; metaMarket?: string };
export type DefaultField = { key: string; label: string; step?: string; type?: "number" | "text" | "timezone" };
export const TIMEZONE_OPTIONS = ["Asia/Tehran", "Asia/Dubai", "Asia/Istanbul", "Asia/Kabul", "Europe/London", "Europe/Berlin", "America/New_York", "America/Los_Angeles", "UTC"];

/** Position-form fields, in default order; saved as defaults.trading_field_order. */
const TRADING_FIELDS: { key: string; label: string }[] = [
  { key: "market", label: "بازار" },
  { key: "symbol", label: "نماد" },
  { key: "exchange", label: "صرافی" },
  { key: "strategy", label: "استراتژی" },
  { key: "order_type", label: "نوع سفارش" },
  { key: "timeframe", label: "تایم‌فریم" },
];
function normalizeTradingFieldOrder(raw: unknown): string[] {
  const known = new Set(TRADING_FIELDS.map((f) => f.key));
  const picked: string[] = [];
  if (Array.isArray(raw)) {
    for (const k of raw) if (typeof k === "string" && known.has(k) && !picked.includes(k)) picked.push(k);
  }
  for (const f of TRADING_FIELDS) if (!picked.includes(f.key)) picked.push(f.key);
  return picked;
}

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
  const [openGroup, setOpenGroup] = useState(groups[0]?.id ?? groups[0]?.kind ?? "");
  const [draft, setDraft] = useState("");
  const [editId, setEditId] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  const [editLabel, setEditLabel] = useState("");
  // Pill-only meta (app_lists meta_json {daily_target, dose}), as strings
  // so an empty field means "unset".
  const [draftTarget, setDraftTarget] = useState("");
  const [draftDose, setDraftDose] = useState("");
  const [editTarget, setEditTarget] = useState("");
  const [editDose, setEditDose] = useState("");
  const [defs, setDefs] = useState<any>({});
  const [acct, setAcct] = useState<any>({});
  const [loadError, setLoadError] = useState("");
  const [moving, setMoving] = useState("");

  const load = useCallback(async (force = false) => {
    try {
      const jobs: Promise<any>[] = [];
      if (groups.some(g => g.source === "app")) jobs.push(api.getCached<any>("/api/lists", force ? 0 : 60000).then(r => setApp(r.lists ?? {})));
      if (groups.some(g => g.source === "trade")) jobs.push(api.getCached<any>("/api/trading/variables", force ? 0 : 60000).then(r => setTrade(r.variables ?? {})));
      jobs.push(api.getCached<any>("/api/settings/defaults", force ? 0 : 60000).then(r => { const d = r.defaults ?? {}; setDefs(d); if (typeof d.timezone === "string") setAppTimezone(d.timezone); }));
      if (tradingAccount) jobs.push(api.getCached<any>("/api/trading/stats", force ? 0 : 60000).then(r => setAcct({
        starting_balance_usdt: r.account?.starting_balance_usdt ?? "", default_risk_pct: r.account?.default_risk_pct ?? "",
        default_fee_rate_pct: r.account?.default_fee_rate_pct ?? "", current: r.account?.current_balance_usdt ?? null })));
      const results = await Promise.allSettled(jobs); setLoaded(true);
      const failed = results.find(r => r.status === "rejected") as PromiseRejectedResult | undefined;
      setLoadError(failed ? (failed.reason instanceof Error ? failed.reason.message : "خطا در تنظیمات بخش") : "");
    } catch (e) { setLoaded(true); setLoadError(e instanceof Error ? e.message : "خطا در تنظیمات بخش"); }
  }, [groups, defaults.length, tradingAccount, onToast]);

  useEffect(() => { if (open && !loaded) load(); }, [open, loaded, load]);

  const refresh = async () => { await load(true); onChanged?.(); };
  const isPill = (g: ListGroup) => g.source === "app" && g.kind === "pill";
  const itemMeta = (it: any): { daily_target?: number; dose?: number } => {
    if (it?.meta && typeof it.meta === "object") return it.meta;
    try { return JSON.parse(it?.meta_json || "{}"); } catch { return {}; }
  };
  // Empty = unset; a filled field must be a positive number.
  const buildPillMeta = (target: string, dose: string) => {
    const meta: { daily_target?: number; dose?: number } = {};
    for (const [key, raw] of [["daily_target", target], ["dose", dose]] as const) {
      if (!raw.trim()) continue;
      const parsed = optionalNumber(raw, key === "daily_target" ? "هدف روزانه" : "تعداد هر نوبت", { min: 0, allowZero: false });
      if (!parsed.ok || parsed.value === null) return null;
      meta[key] = parsed.value;
    }
    return meta;
  };
  const pillMetaFields = (target: string, setTarget: (v: string) => void, dose: string, setDose: (v: string) => void) => (
    <div className="grid grid-cols-2 gap-2">
      <label className="text-[11px] text-zinc-400">هدف روزانه (قرص)
        <input dir="ltr" inputMode="decimal" placeholder="مثلاً 3" className="input-base mt-1 min-h-11 tabular-nums"
          value={target} onChange={e => setTarget(normalizeNumericText(e.target.value))} /></label>
      <label className="text-[11px] text-zinc-400">تعداد هر نوبت (قرص)
        <input dir="ltr" inputMode="decimal" placeholder="تعیین نشده" className="input-base mt-1 min-h-11 tabular-nums"
          value={dose} onChange={e => setDose(normalizeNumericText(e.target.value))} /></label>
    </div>
  );
  async function add(g: ListGroup) { if (!draft.trim()) return;
    const meta = isPill(g) ? buildPillMeta(draftTarget, draftDose)
      : g.metaMarket ? { market_type: g.metaMarket } : undefined;
    if (meta === null) { onToast("هدف روزانه و تعداد هر نوبت باید بیشتر از صفر باشند", true); return; }
    try { await api.post(g.source === "app" ? "/api/lists" : "/api/trading/variables",
        { kind: g.kind, value: draft.trim(), label: draft.trim(), ...(meta ? { meta } : {}) });
      setDraft(""); setDraftTarget(""); setDraftDose(""); onToast("به لیست اضافه شد"); refresh(); } catch (e) { onToast(e instanceof Error ? e.message : "خطا", true); } }
  async function saveEdit(g: ListGroup, id: number) { if (!editText.trim()) return;
    const meta = isPill(g) ? buildPillMeta(editTarget, editDose)
      : g.metaMarket ? { market_type: g.metaMarket } : undefined;
    if (meta === null) { onToast("هدف روزانه و تعداد هر نوبت باید بیشتر از صفر باشند", true); return; }
    try { await api.patch(g.source === "app" ? `/api/lists/${id}` : `/api/trading/variables/${id}`,
        // value and label are edited separately; neither overwrites the other.
        { value: editText.trim(), label: editLabel.trim() || editText.trim(), ...(meta ? { meta } : {}) });
      setEditId(null); onToast("ویرایش شد"); refresh(); } catch (e) { onToast(e instanceof Error ? e.message : "خطا", true); } }
  async function remove(g: ListGroup, it: any) {
    const path = g.source === "app" ? `/api/lists/${it.id}` : `/api/trading/variables/${it.id}`;
    try {
      await api.del(path);
      onToast(`«${it.label || it.value}» حذف شد`, false, async () => {
        try { await api.patch(path, { is_active: true }); onToast("بازگردانده شد"); refresh(); }
        catch (e) { onToast(e instanceof Error ? e.message : "بازگردانی نشد", true); }
      });
      refresh();
    } catch (e) { onToast(e instanceof Error ? e.message : "خطا", true); } }

  /** Swap a list item with its neighbour: optimistic local reorder, then
   *  PATCH the two sort_orders. If orders are missing/duplicated (e.g. all
   *  default 50), a plain swap would change nothing, so renumber the whole
   *  list (10, 20, 30…) in the new order instead. */
  async function moveItem(g: ListGroup, items: any[], idx: number, dir: -1 | 1) {
    const j = idx + dir;
    if (j < 0 || j >= items.length || moving) return;
    const next = [...items];
    [next[idx], next[j]] = [next[j], next[idx]];
    const orders = items.map((it: any) => (typeof it.sort_order === "number" ? it.sort_order : null));
    const distinct = orders.every((o) => o !== null) && new Set(orders).size === orders.length;
    const patched = distinct
      ? next.map((it: any, i: number) =>
          i === idx ? { ...it, sort_order: orders[j] } : i === j ? { ...it, sort_order: orders[idx] } : it)
      : next.map((it: any, i: number) => ({ ...it, sort_order: (i + 1) * 10 }));
    const setList = g.source === "app" ? setApp : setTrade;
    setList((prev: Record<string, any[]>) => ({ ...prev, [g.kind]: patched }));
    setMoving(`${g.kind}:${items[idx].id}`);
    try {
      const changed = distinct ? [patched[idx], patched[j]] : patched;
      if (g.source === "app") {
        try {
          // One bulk request instead of up to 50 sequential PATCHes.
          await api.put("/api/lists/reorder", {
            items: changed.map((it: any) => ({ id: it.id, sort_order: it.sort_order })),
          });
        } catch (bulkErr: any) {
          if (bulkErr?.status !== 404) throw bulkErr;
          // Older backend without the bulk endpoint: parallel PATCH fallback.
          await Promise.all(changed.map((it: any) =>
            api.patch(`/api/lists/${it.id}`, { sort_order: it.sort_order })));
        }
      } else {
        await Promise.all(changed.map((it: any) =>
          api.patch(`/api/trading/variables/${it.id}`, { sort_order: it.sort_order })));
      }
      onChanged?.();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "خطا در جابه‌جایی", true);
      refresh();
    } finally { setMoving(""); }
  }

  const tradingFieldOrder = normalizeTradingFieldOrder(defs.trading_field_order);
  async function moveTradingField(idx: number, dir: -1 | 1) {
    const j = idx + dir;
    if (j < 0 || j >= tradingFieldOrder.length || moving) return;
    const next = [...tradingFieldOrder];
    [next[idx], next[j]] = [next[j]!, next[idx]!];
    const prevDefs = defs;
    setDefs({ ...defs, trading_field_order: next });
    setMoving(`trading_field_order:${next[j]}`);
    try {
      await api.put("/api/settings/defaults",
        { ...prevDefs, trading_field_order: next, timezone: prevDefs.timezone ?? getAppTimezone() });
      onToast("ترتیب فیلدهای پوزیشن ذخیره شد");
      onChanged?.();
    } catch (e) {
      setDefs(prevDefs);
      onToast(e instanceof Error ? e.message : "خطا در ذخیره ترتیب فیلدها", true);
      refresh();
    } finally { setMoving(""); }
  }

  const moveButtons = (label: string, idx: number, total: number, busy: boolean, move: (dir: -1 | 1) => void) => (
    <span className="shrink-0 inline-flex gap-1">
      <button type="button" disabled={idx === 0 || busy} onClick={() => move(-1)} aria-label={`بالا بردن ${label}`}
        className="w-11 h-11 rounded-xl bg-zinc-800/80 border border-zinc-700 text-zinc-200 grid place-items-center disabled:opacity-30">
        <ChevronUp className="w-5 h-5" /></button>
      <button type="button" disabled={idx === total - 1 || busy} onClick={() => move(1)} aria-label={`پایین بردن ${label}`}
        className="w-11 h-11 rounded-xl bg-zinc-800/80 border border-zinc-700 text-zinc-200 grid place-items-center disabled:opacity-30">
        <ChevronDown className="w-5 h-5" /></button>
    </span>
  );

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
              onChange={e => setAcct({ ...acct, [k]: normalizeNumericText(e.target.value) })} /></label>)}
        <div className="text-[11px] text-zinc-400">موجودی فعلی محاسبه‌شده: {acct.current ?? "نامشخص"}</div>
        <SubmitButton onClick={async () => {
          const bal = requiredNumber(String(acct.starting_balance_usdt ?? ""), "سرمایه اولیه", { min: 0 });
          const risk = requiredNumber(String(acct.default_risk_pct ?? ""), "ریسک ثابت ٪", { min: 0, allowZero: false });
          const fee = requiredNumber(String(acct.default_fee_rate_pct ?? ""), "کارمزد پیش‌فرض ٪", { min: 0 });
          for (const r of [bal, risk, fee]) if (!r.ok) { onToast(r.error, true); return; }
          try { await api.patch("/api/trading/account", {
            starting_balance_usdt: bal.value, default_risk_pct: risk.value, default_fee_rate_pct: fee.value });
            onToast("سرمایه و ریسک ذخیره شد"); refresh(); }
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
              <input dir={f.type === "text" ? "auto" : "ltr"} inputMode={f.type === "text" ? "text" : "decimal"}
                placeholder={f.key === "gym_push_name" ? "Push" : f.key === "gym_pull_name" ? "Pull" : f.key === "gym_legs_name" ? "Legs" : undefined}
                className="input-base mt-1.5 min-h-12 text-base" value={defs[f.key] ?? ""}
                onChange={e => setDefs({ ...defs, [f.key]: f.type === "text" ? e.target.value : normalizeNumericText(e.target.value) })} />
            )}</label>)}</div>
        <SubmitButton variant="secondary" onClick={async () => { try { const payload = { ...defs, timezone: defs.timezone ?? getAppTimezone() };
          for (const f of defaults) if (f.type !== "text" && f.type !== "timezone") {
            const raw = payload[f.key];
            if (raw === "" || raw === null || raw === undefined) { delete payload[f.key]; continue; }
            const parsed = optionalNumber(String(raw), f.label);
            if (!parsed.ok) { onToast(parsed.error, true); return; }
            payload[f.key] = parsed.value;
          }
          // Blank gym category name resets to its Push/Pull/Legs default.
          for (const f of defaults) if (f.type === "text") {
            const v = String(payload[f.key] ?? "").trim();
            payload[f.key] = v || ({ gym_push_name: "Push", gym_pull_name: "Pull", gym_legs_name: "Legs" } as Record<string, string>)[f.key] || v;
          }
          await api.put("/api/settings/defaults", payload);
          setAppTimezone(payload.timezone); onToast("پیش‌فرض‌ها ذخیره شدند"); refresh(); } catch (e) { onToast(e instanceof Error ? e.message : "خطا", true); } }}>
          ذخیره پیش‌فرض‌ها</SubmitButton>
      </div>}
      {tradingAccount && <div className="glass p-4 space-y-2">
        <div className="text-sm font-bold">ترتیب فیلدهای فرم پوزیشن</div>
        <p className="text-[11px] text-zinc-400">با دکمه‌های بالا/پایین جابه‌جا کن؛ همان لحظه ذخیره می‌شود و فرم پوزیشن با همین ترتیب چیده می‌شود.</p>
        {tradingFieldOrder.map((key, idx) => {
          const f = TRADING_FIELDS.find((x) => x.key === key)!;
          return <div key={key} className="glass-row flex items-center gap-2 min-h-14 px-3 rounded-2xl">
            <span className="flex-1 min-w-0 text-sm font-medium truncate">{idx + 1}. {f.label}</span>
            {moveButtons(f.label, idx, tradingFieldOrder.length, moving !== "", (dir) => moveTradingField(idx, dir))}
          </div>;
        })}
      </div>}
      {groups.map(g => { const allItems = (g.source === "app" ? app[g.kind] : trade[g.kind]) ?? [];
        const items = g.metaMarket ? allItems.filter((it: any) => {
          const m = itemMeta(it) as any;
          const mt = typeof m?.market_type === "string" ? m.market_type : null;
          return g.metaMarket === "other" ? (!mt || mt === "other") : mt === g.metaMarket;
        }) : allItems;
        const gid = g.id ?? g.kind; const isOpen = openGroup === gid;
        return <div key={gid} className="glass overflow-hidden">
          <button type="button" className="w-full min-h-14 px-4 flex items-center justify-between text-sm font-bold"
            onClick={() => { setOpenGroup(isOpen ? "" : gid); setDraft(""); setDraftTarget(""); setDraftDose(""); setEditId(null); }}>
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
            {isPill(g) && pillMetaFields(draftTarget, setDraftTarget, draftDose, setDraftDose)}
            {items.length === 0 && <p className="text-xs text-zinc-400 px-1 py-2">هنوز موردی نیست؛ اولین را اضافه کن.</p>}
            {items.map((it: any, idx: number) => <div key={it.id} className="glass-row min-h-14 px-3 py-2 rounded-2xl space-y-2">
              {editId === it.id ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 gap-2">
                    <label className="text-[11px] text-zinc-400">مقدار (value)
                      <input autoFocus className="input-base mt-1 min-h-11 text-base" value={editText} onChange={e => setEditText(e.target.value)}
                        onKeyDown={e => e.key === "Enter" && saveEdit(g, it.id)} /></label>
                    <label className="text-[11px] text-zinc-400">برچسب نمایشی (label)
                      <input className="input-base mt-1 min-h-11 text-base" value={editLabel} onChange={e => setEditLabel(e.target.value)}
                        onKeyDown={e => e.key === "Enter" && saveEdit(g, it.id)} /></label>
                  </div>
                  {isPill(g) && pillMetaFields(editTarget, setEditTarget, editDose, setEditDose)}
                  <div className="flex gap-1.5">
                    <button type="button" onClick={() => saveEdit(g, it.id)}
                      className="flex-1 min-h-11 rounded-xl bg-emerald-600/25 border border-emerald-500/50 text-emerald-200 inline-flex items-center justify-center gap-1 text-xs font-bold">
                      <Check className="w-4 h-4" /> ذخیره ویرایش</button>
                    <button type="button" onClick={() => setEditId(null)}
                      className="flex-1 min-h-11 rounded-xl bg-zinc-800/80 border border-zinc-700 text-zinc-200 inline-flex items-center justify-center gap-1 text-xs font-bold">
                      <X className="w-4 h-4" /> لغو</button>
                  </div>
                </div>
              ) : <>
                <span className="block min-w-0">
                  <span className="block text-sm font-medium break-words">{it.label || it.value}</span>
                  {it.label && it.label !== it.value &&
                    <span dir="ltr" className="block text-[11px] text-zinc-400 break-all text-right">{it.value}</span>}
                  {isPill(g) && <span className="block text-[11px] text-zinc-400 tabular-nums">
                    {itemMeta(it).daily_target ? `هدف روزانه ${itemMeta(it).daily_target} قرص` : "هدف روزانه تعیین نشده"}
                    {itemMeta(it).dose != null ? ` • هر نوبت ${itemMeta(it).dose} قرص` : " • هر نوبت تعیین نشده"}</span>}
                </span>
                <span className="flex items-center gap-1.5">
                  {moveButtons(it.label || it.value, idx, items.length, moving !== "", (dir) => moveItem(g, items, idx, dir))}
                  <button type="button" onClick={() => { setEditId(it.id); setEditText(it.value); setEditLabel(it.label || it.value);
                      setEditTarget(itemMeta(it).daily_target != null ? String(itemMeta(it).daily_target) : "");
                      setEditDose(itemMeta(it).dose != null ? String(itemMeta(it).dose) : ""); }} aria-label={`ویرایش ${it.label || it.value}`}
                    className="flex-1 min-h-11 px-2.5 rounded-xl bg-indigo-600/20 border border-indigo-500/40 text-indigo-200 inline-flex items-center justify-center gap-1 text-xs font-semibold">
                    <Pencil className="w-4 h-4" /> ویرایش</button>
                  <button type="button" onClick={() => remove(g, it)} aria-label={`حذف ${it.label || it.value}`}
                    className="flex-1 min-h-11 px-2.5 rounded-xl bg-rose-600/15 border border-rose-500/40 text-rose-300 inline-flex items-center justify-center gap-1 text-xs font-semibold">
                    <Trash2 className="w-4 h-4" /> حذف</button>
                </span>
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
