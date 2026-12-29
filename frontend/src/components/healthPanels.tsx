import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Bell, BellOff, Pencil, Plus, Trash2, X } from "lucide-react";
import { api, wasQueued } from "../lib/api";
import { datetimeLocalValue, formatDateShort, formatDuration, formatNum, formatTime, fromDatetimeLocal, toLocalDateString } from "../lib/format";
import { normalizeNumericText, optionalNumber, requiredNumber } from "../lib/numbers";
import { arr, avg, lastNDates, num, stddev, tryGet } from "../lib/phase13";
import { haptic } from "../lib/telegram";
import type { MealLog, SleepLog } from "../types";
import { BottomSheet, ChipMultiSelect, Field, JalaliDateInput, SectionTitle, SubmitButton, SuggestionInput } from "./ui";

export type Toast = (msg: string, err?: boolean, undo?: () => void | Promise<void>) => void;

export interface MedMeta {
  daily_target?: number; dose?: number;
  times?: string[]; reminder_enabled?: boolean; reminder_minutes_before?: number;
  inventory_count?: number; low_stock_threshold?: number; unit?: string;
  // Legacy phase-13 keys, read-only fallback (normalized in metaOf).
  schedule_times?: string[]; reminder?: boolean; inventory?: number; inventory_low?: number;
}
export interface MedItem { id: number; value: string; label?: string; meta?: MedMeta }
export interface WellnessLog { id: number; kind: string; name: string; amount?: number | null; unit?: string; timestamp?: string; local_date?: string }
const metaOf = (x: MedItem): MedMeta => {
  const m: MedMeta = x.meta && typeof x.meta === "object" ? { ...x.meta } : {};
  // Normalize legacy keys so panel + plan sheet always see canonical names.
  if (!m.times && m.schedule_times) m.times = m.schedule_times;
  if (m.reminder_enabled === undefined && m.reminder !== undefined) m.reminder_enabled = m.reminder;
  if (m.inventory_count === undefined && m.inventory !== undefined) m.inventory_count = m.inventory;
  if (m.low_stock_threshold === undefined && m.inventory_low !== undefined) m.low_stock_threshold = m.inventory_low;
  delete m.schedule_times; delete m.reminder; delete m.inventory; delete m.inventory_low;
  return m;
};

/** Pills + supplements (moved Gym -> سلامت): schedule, reminder, adherence,
 *  inventory warning, log/edit/delete. Meta lives in app_lists meta_json. */
export function MedicationPanel({ onToast, compact = false }: { onToast: Toast; compact?: boolean }) {
  const [lists, setLists] = useState<Record<string, MedItem[]>>({});
  const [logs, setLogs] = useState<WellnessLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const busyRef = useRef<Set<string>>(new Set());
  const [editing, setEditing] = useState<WellnessLog | null>(null);
  const [editName, setEditName] = useState(""); const [editAmount, setEditAmount] = useState(""); const [editTime, setEditTime] = useState("");
  const [planFor, setPlanFor] = useState<{ kind: "pill" | "supplement"; item: MedItem } | null>(null);
  const [confirmDel, setConfirmDel] = useState<number | null>(null);
  const today = toLocalDateString();

  const load = useCallback(async () => {
    const [li, we] = await Promise.allSettled([
      api.getCached<{ ok: true; lists: Record<string, MedItem[]> }>("/api/lists", 60000),
      // Optional wider window for adherence; older backend ignores/fails -> today list.
      tryGet<{ ok: true; items: WellnessLog[] }>("/api/wellness?days=30").then(async (r) =>
        r?.items?.length ? r : api.get<{ ok: true; items: WellnessLog[] }>("/api/wellness")),
    ]);
    if (li.status === "fulfilled") setLists(li.value.lists ?? {});
    if (we.status === "fulfilled") setLogs(Array.isArray(we.value.items) ? we.value.items : []);
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const todayLogs = logs.filter((w) => !w.local_date || w.local_date === today || (w.timestamp && toLocalDateString(w.timestamp) === today));
  const takenToday = (kind: string, name: string) =>
    todayLogs.filter((w) => w.kind === kind && w.name === name).reduce((s, w) => s + (w.amount ?? 1), 0);

  async function logDose(kind: "pill" | "supplement", item: MedItem) {
    const key = `${kind}:${item.value}`;
    if (busyRef.current.has(key)) return;
    const m = metaOf(item);
    const dose = num(m.dose);
    if (kind === "pill" && dose === null) {
      onToast(`تعداد هر نوبت «${item.label || item.value}» تعیین نشده؛ از برنامه‌اش وارد کن تا چیزی حدس زده نشود`, true);
      setPlanFor({ kind, item }); return;
    }
    busyRef.current.add(key); setBusy((p) => ({ ...p, [key]: true }));
    try {
      const res = await api.post("/api/wellness", { kind, name: item.value, amount: dose ?? 1, unit: m.unit || (kind === "pill" ? "قرص" : "") });
      haptic("success");
      if (wasQueued(res)) onToast("آفلاین ذخیره شد؛ در انتظار ارسال می‌ماند");
      // Decrement inventory in meta when tracked.
      if (num(m.inventory_count) !== null) {
        await api.patch(`/api/lists/${item.id}`, { meta: { ...m, inventory_count: Math.max(0, (m.inventory_count ?? 0) - (dose ?? 1)) } }).catch(() => {});
      }
      await load();
    } catch (e) { onToast(e instanceof Error ? e.message : "خطا در ثبت مصرف", true); }
    finally { busyRef.current.delete(key); setBusy((p) => ({ ...p, [key]: false })); }
  }

  async function removeLog(w: WellnessLog) {
    setConfirmDel(null);
    setLogs((p) => p.filter((x) => x.id !== w.id));
    try {
      await api.del(`/api/wellness/${w.id}`); haptic("light");
      onToast("ثبت مصرف حذف شد", false, async () => {
        try { await api.post(`/api/restore/wellness/${w.id}`); await load(); }
        catch (e) { onToast(e instanceof Error ? e.message : "بازگردانی نشد", true); }
      });
    } catch (e) { setLogs((p) => [w, ...p]); onToast(e instanceof Error ? e.message : "خطا در حذف", true); }
  }

  async function saveEdit() {
    if (!editing) return;
    const amt = requiredNumber(editAmount, "تعداد", { min: 0, allowZero: false });
    if (!editName.trim()) return onToast("نام را وارد کن", true);
    if (!amt.ok) return onToast(amt.error, true);
    const ts = editTime ? fromDatetimeLocal(editTime) : null;
    if (editTime && !ts) return onToast("ساعت معتبر نیست", true);
    try {
      await api.patch(`/api/wellness/${editing.id}`, {
        kind: editing.kind, name: editName.trim(), amount: amt.value,
        unit: editing.unit || (editing.kind === "pill" ? "قرص" : ""), ...(ts ? { timestamp: ts } : {}),
      });
      setEditing(null); onToast("ویرایش ذخیره شد"); await load();
    } catch (e) { onToast(e instanceof Error ? e.message : "خطا در ویرایش", true); }
  }

  const adherence = (kind: string, item: MedItem): string => {
    const m = metaOf(item); const target = num(m.daily_target);
    if (!target) return "هدف روزانه تعیین نشده";
    const days = lastNDates(7);
    const perDay = days.map((d) => logs.filter((w) => w.kind === kind && w.name === item.value &&
      (w.local_date === d || (w.timestamp && toLocalDateString(w.timestamp) === d))).reduce((s, w) => s + (w.amount ?? 1), 0));
    const pct = Math.min(100, Math.round((avg(perDay)! / target) * 100));
    return `پایبندی ۷ روز: ${pct}٪ (میانگین ${formatNum(avg(perDay), 1)}/${formatNum(target)})`;
  };

  const section = (kind: "pill" | "supplement", title: string, icon: string) => {
    const items = lists[kind] ?? [];
    const kindLogs = todayLogs.filter((w) => w.kind === kind);
    return (
      <div className="card p-4 space-y-3">
        <SectionTitle>{icon} {title} امروز</SectionTitle>
        {loading ? <div className="skeleton h-14 rounded-2xl" />
          : items.length === 0 ? <p className="text-xs text-zinc-400">{title}ی تعریف نشده؛ از «تنظیمات این بخش» اضافه کن.</p>
          : <div className="space-y-2">{items.map((x) => {
              const m = metaOf(x); const taken = takenToday(kind, x.value); const target = num(m.daily_target);
              const inv = num(m.inventory_count); const lowAt = num(m.low_stock_threshold);
              const low = inv !== null && lowAt !== null && inv <= lowAt;
              const done = target !== null && taken >= target;
              return (
                <div key={x.id} className={`glass-row rounded-2xl p-3 space-y-1.5 ${low ? "border-amber-500/60" : ""}`}>
                  <div className="flex items-center gap-2">
                    <button type="button" disabled={busy[`${kind}:${x.value}`]} onClick={() => logDose(kind, x)}
                      aria-label={`ثبت مصرف ${x.label || x.value}`}
                      className={`flex-1 min-h-11 px-3 rounded-xl border text-xs font-semibold text-right disabled:opacity-50 ${done ? "border-emerald-500/60 bg-emerald-500/10 text-emerald-200" : "border-zinc-700"}`}>
                      {icon} {x.label || x.value} • <span className="tabular-nums">{formatNum(taken)}{target !== null ? `/${formatNum(target)}` : ""}</span>
                      {num(m.dose) !== null ? <span className="text-zinc-400"> (+{formatNum(m.dose)})</span> : <span className="text-amber-300"> (دوز نامشخص)</span>}
                    </button>
                    <button type="button" onClick={() => setPlanFor({ kind, item: x })}
                      className="min-h-11 px-3 rounded-xl bg-indigo-600/20 border border-indigo-500/40 text-indigo-100 text-xs font-semibold">
                      برنامه
                    </button>
                  </div>
                  <div className="text-[11px] text-zinc-400 leading-5">
                    {arr<string>(m.times).length ? `ساعت‌ها: ${arr<string>(m.times).join("، ")}` : "ساعت مصرف تعیین نشده"}
                    {m.reminder_enabled ? ` • یادآوری ${m.reminder_minutes_before ? `${m.reminder_minutes_before} دقیقه قبل` : "فعال"}` : " • یادآوری خاموش"}
                    {" • "}{adherence(kind, x)}
                    {inv !== null ? ` • موجودی: ${formatNum(inv)}${lowAt !== null ? ` (هشدار ≤ ${formatNum(lowAt)})` : ""}` : " • موجودی پیگیری نمی‌شود"}
                  </div>
                  {low && <p role="alert" className="text-[11px] text-amber-200 inline-flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5" /> موجودی کم است؛ وقت تهیه دوباره است.</p>}
                </div>
              );
            })}</div>}
        {!compact && (kindLogs.length === 0
          ? <p className="text-xs text-zinc-400">امروز هنوز مصرفی ثبت نشده است.</p>
          : <div className="space-y-1.5 pt-1 border-t border-zinc-800">{kindLogs.map((w) => (
              <div key={w.id} className="flex items-center justify-between gap-2 bg-zinc-950/70 rounded-xl px-3 py-2 text-xs">
                <span className="min-w-0"><b>{w.name}</b> <span className="text-zinc-400 tabular-nums">{formatNum(w.amount ?? 1)} {w.unit || ""}{w.timestamp ? ` • ${formatTime(w.timestamp)}` : ""}</span></span>
                {confirmDel === w.id ? (
                  <span className="flex gap-1.5 shrink-0">
                    <button type="button" onClick={() => removeLog(w)} className="min-h-11 px-3 rounded-xl bg-rose-600 text-white text-[11px] font-bold">حذف قطعی؟</button>
                    <button type="button" onClick={() => setConfirmDel(null)} className="min-h-11 px-3 rounded-xl bg-zinc-800 text-[11px] font-bold">انصراف</button>
                  </span>
                ) : (
                  <span className="flex gap-1.5 shrink-0">
                    <button type="button" aria-label={`ویرایش ${w.name}`} onClick={() => { setEditing(w); setEditName(w.name); setEditAmount(String(w.amount ?? "")); setEditTime(w.timestamp ? datetimeLocalValue(w.timestamp) : ""); }}
                      className="min-w-11 min-h-11 px-2 rounded-xl bg-indigo-600/20 border border-indigo-500/40 text-indigo-100 inline-flex items-center gap-1 text-[11px] font-semibold"><Pencil className="w-4 h-4" /> ویرایش</button>
                    <button type="button" aria-label={`حذف ${w.name}`} onClick={() => setConfirmDel(w.id)}
                      className="min-w-11 min-h-11 px-2 rounded-xl bg-rose-600/15 border border-rose-500/40 text-rose-200 inline-flex items-center gap-1 text-[11px] font-semibold"><Trash2 className="w-4 h-4" /> حذف</button>
                  </span>
                )}
              </div>))}</div>)}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {section("pill", "قرص‌ها", "💊")}
      {section("supplement", "مکمل‌ها", "🧴")}
      <BottomSheet open={Boolean(editing)} title="ویرایش مصرف" onClose={() => setEditing(null)}>
        <Field label="نام"><SuggestionInput ariaLabel="نام" value={editName} onChange={setEditName}
          suggestions={((editing?.kind === "supplement" ? lists.supplement : lists.pill) ?? []).map((x) => ({ value: x.value, label: x.label }))} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="تعداد"><input dir="ltr" inputMode="decimal" className="input-base tabular-nums" value={editAmount}
            onChange={(e) => setEditAmount(normalizeNumericText(e.target.value))} /></Field>
          <Field label="زمان مصرف (شمسی)"><JalaliDateInput withTime ariaLabel="زمان مصرف شمسی" value={editTime || datetimeLocalValue()} onChange={setEditTime} /></Field>
        </div>
        <SubmitButton onClick={saveEdit}>ذخیره ویرایش</SubmitButton>
      </BottomSheet>
      {planFor && <MedPlanSheet kind={planFor.kind} item={planFor.item} onToast={onToast}
        onClose={() => setPlanFor(null)} onSaved={() => { setPlanFor(null); void load(); }} />}
    </div>
  );
}

function MedPlanSheet({ kind, item, onToast, onClose, onSaved }: {
  kind: "pill" | "supplement"; item: MedItem; onToast: Toast; onClose: () => void; onSaved: () => void;
}) {
  const m = metaOf(item);
  const [target, setTarget] = useState(m.daily_target != null ? String(m.daily_target) : "");
  const [dose, setDose] = useState(m.dose != null ? String(m.dose) : "");
  const [times, setTimes] = useState<string[]>(arr<string>(m.times));
  const [newTime, setNewTime] = useState("");
  const [reminder, setReminder] = useState(Boolean(m.reminder_enabled));
  const [remindBefore, setRemindBefore] = useState(m.reminder_minutes_before != null ? String(m.reminder_minutes_before) : "");
  const [inventory, setInventory] = useState(m.inventory_count != null ? String(m.inventory_count) : "");
  const [inventoryLow, setInventoryLow] = useState(m.low_stock_threshold != null ? String(m.low_stock_threshold) : "");
  const [saving, setSaving] = useState(false);

  async function save() {
    const fields: [string, string, boolean][] = [
      ["هدف روزانه", target, false], ["تعداد هر نوبت", dose, false],
      ["یادآوری (دقیقه قبل)", remindBefore, true], ["موجودی فعلی", inventory, true], ["آستانه هشدار موجودی", inventoryLow, true],
    ];
    const parsed: (number | null)[] = [];
    for (const [label, raw, integer] of fields) {
      const r = optionalNumber(raw, label, { min: 0, integer });
      if (!r.ok) return onToast(r.error, true);
      if (r.value !== null && r.value <= 0 && label !== "موجودی فعلی" && label !== "یادآوری (دقیقه قبل)")
        return onToast(`${label} باید بیشتر از صفر باشد`, true);
      parsed.push(r.value);
    }
    const meta: MedMeta = { ...m, times, reminder_enabled: reminder };
    const keys: (keyof MedMeta)[] = ["daily_target", "dose", "reminder_minutes_before", "inventory_count", "low_stock_threshold"];
    keys.forEach((k, i) => { if (parsed[i] === null) delete meta[k]; else (meta as Record<string, unknown>)[k] = parsed[i]; });
    setSaving(true);
    try {
      await api.patch(`/api/lists/${item.id}`, { meta });
      onToast(`برنامه ${kind === "pill" ? "قرص" : "مکمل"} ذخیره شد`); onSaved();
    } catch (e) { onToast(e instanceof Error ? e.message : "خطا در ذخیره برنامه", true); }
    finally { setSaving(false); }
  }

  return (
    <BottomSheet open title={`برنامه ${item.label || item.value}`} onClose={onClose}>
      <div className="grid grid-cols-2 gap-2">
        <Field label="هدف روزانه"><input dir="ltr" inputMode="decimal" className="input-base tabular-nums" placeholder="تعیین نشده" value={target} onChange={(e) => setTarget(normalizeNumericText(e.target.value))} /></Field>
        <Field label="تعداد هر نوبت"><input dir="ltr" inputMode="decimal" className="input-base tabular-nums" placeholder="تعیین نشده" value={dose} onChange={(e) => setDose(normalizeNumericText(e.target.value))} /></Field>
      </div>
      <div className="space-y-1.5">
        <div className="text-xs font-medium text-zinc-300">ساعت‌های مصرف</div>
        <div className="flex flex-wrap gap-1.5">
          {times.map((t) => (
            <button key={t} type="button" onClick={() => setTimes(times.filter((x) => x !== t))}
              className="min-h-11 px-3 rounded-xl border border-indigo-500/50 bg-indigo-600/15 text-xs tabular-nums inline-flex items-center gap-1" dir="ltr">
              {t} <X className="w-3.5 h-3.5" />
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <input type="time" dir="ltr" className="input-base flex-1" value={newTime} onChange={(e) => setNewTime(e.target.value)} aria-label="ساعت مصرف جدید" />
          <button type="button" disabled={!newTime || times.includes(newTime)} onClick={() => { setTimes([...times, newTime].sort()); setNewTime(""); }}
            className="min-h-11 px-4 rounded-xl bg-indigo-600 text-white text-xs font-bold disabled:opacity-50 inline-flex items-center gap-1"><Plus className="w-4 h-4" /> افزودن ساعت</button>
        </div>
      </div>
      <button type="button" aria-pressed={reminder} onClick={() => setReminder(!reminder)}
        className={`w-full min-h-11 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 ${reminder ? "border-indigo-400 bg-indigo-600/20 text-indigo-100" : "border-zinc-700 text-zinc-300"}`}>
        {reminder ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />} یادآوری {reminder ? "فعال" : "خاموش"}
      </button>
      {reminder && <Field label="چند دقیقه قبل یادآوری شود؟"><input dir="ltr" inputMode="numeric" className="input-base tabular-nums" placeholder="مثلاً ۱۵" value={remindBefore} onChange={(e) => setRemindBefore(normalizeNumericText(e.target.value))} /></Field>}
      <div className="grid grid-cols-2 gap-2">
        <Field label="موجودی فعلی"><input dir="ltr" inputMode="decimal" className="input-base tabular-nums" placeholder="پیگیری نمی‌شود" value={inventory} onChange={(e) => setInventory(normalizeNumericText(e.target.value))} /></Field>
        <Field label="هشدار وقتی موجودی ≤"><input dir="ltr" inputMode="decimal" className="input-base tabular-nums" placeholder="بدون هشدار" value={inventoryLow} onChange={(e) => setInventoryLow(normalizeNumericText(e.target.value))} /></Field>
      </div>
      <p className="text-[11px] text-zinc-400 leading-5">خالی یعنی تعیین‌نشده؛ هیچ عددی حدس زده نمی‌شود. با هر ثبت مصرف، موجودی کم می‌شود.</p>
      <SubmitButton loading={saving} onClick={save}>ذخیره برنامه</SubmitButton>
    </BottomSheet>
  );
}

/** Sleep efficiency / regularity / nap / reminder setting from sleep logs. */
export function SleepInsights({ logs, onToast, onChanged }: { logs: SleepLog[]; onToast: Toast; onChanged: () => void }) {
  const [napStart, setNapStart] = useState(() => datetimeLocalValue(new Date(Date.now() - 30 * 60000)));
  const [napEnd, setNapEnd] = useState(() => datetimeLocalValue());
  const [saving, setSaving] = useState(false);

  const stats = useMemo(() => {
    const isNap = (s: SleepLog) => s.sleep_kind === "nap" || (s.note || "").includes("چرت");
    const posts = logs.filter((s) => s.type === "post_sleep" && s.duration_minutes && !isNap(s));
    const pres = logs.filter((s) => s.type === "pre_sleep");
    // Efficiency: asleep / time-in-bed, awake minutes from awakenings when present.
    const effs: number[] = [];
    for (const p of posts as (SleepLog & { awakenings?: { duration_minutes?: number | null }[] })[]) {
      const awake = (p.awakenings ?? []).reduce((s, a) => s + (a.duration_minutes ?? 0), 0);
      const inBed = (p.duration_minutes ?? 0) + awake;
      if (inBed > 0) effs.push(Math.min(100, ((p.duration_minutes ?? 0) / inBed) * 100));
    }
    const toMins = (ts: string) => { const d = new Date(ts); return d.getHours() * 60 + d.getMinutes(); };
    const bed = pres.map((s) => { const m = toMins(s.timestamp); return m < 720 ? m + 1440 : m; });
    const wake = posts.map((s) => toMins(s.timestamp));
    const fmtClock = (m: number | null) => m === null ? "—" : `${String(Math.floor((m % 1440) / 60)).padStart(2, "0")}:${String(Math.round(m % 60)).padStart(2, "0")}`;
    return {
      efficiency: avg(effs), effN: effs.length,
      bedAvg: avg(bed), bedSd: stddev(bed), wakeAvg: avg(wake), wakeSd: stddev(wake),
      durationAvg: avg(posts.map((s) => s.duration_minutes!)), fmtClock,
      naps: logs.filter(isNap).length,
    };
  }, [logs]);

  async function postNap(payload: Record<string, unknown>, label: string) {
    setSaving(true);
    try {
      const res = await api.post("/api/sleep/nap", payload);
      onToast(wasQueued(res) ? "آفلاین ذخیره شد" : label);
      setNapStart(""); setNapEnd(""); onChanged();
    } catch (e) { onToast(e instanceof Error ? e.message : "خطا در ثبت چرت", true); }
    finally { setSaving(false); }
  }
  /** One tap: nap of N minutes ending right now (start/end both recorded). */
  function quickNap(minutes: number) {
    const end = new Date();
    const start = new Date(end.getTime() - minutes * 60_000);
    void postNap(
      { started_at: start.toISOString(), ended_at: end.toISOString() },
      `چرت ${minutes} دقیقه‌ای ثبت شد`
    );
  }
  function logNapWithTimes() {
    if (!napStart || !napEnd) return onToast("ساعت شروع و پایان چرت را هر دو وارد کن", true);
    const startIso = fromDatetimeLocal(napStart);
    const endIso = fromDatetimeLocal(napEnd);
    if (!startIso || !endIso) return onToast("ساعت چرت معتبر نیست", true);
    if (Date.parse(endIso) <= Date.parse(startIso))
      return onToast("ساعت پایان چرت باید بعد از شروع باشد", true);
    void postNap({ started_at: startIso, ended_at: endIso }, "چرت با ساعت شروع و پایان ثبت شد");
  }
  const recentNaps = logs
    .filter((s) => s.sleep_kind === "nap" || (s.note || "").includes("چرت"))
    .slice(0, 5);

  const cell = (label: string, value: string, hint?: string) => (
    <div className="glass-row rounded-2xl p-2.5 text-center">
      <div className="text-[11px] text-zinc-400">{label}</div>
      <div dir="ltr" className="text-sm font-bold tabular-nums mt-0.5">{value}</div>
      {hint && <div className="text-[10px] text-zinc-400">{hint}</div>}
    </div>
  );
  return (
    <div className="card p-4 space-y-3">
      <SectionTitle>کیفیت و نظم خواب</SectionTitle>
      <div className="grid grid-cols-3 gap-2">
        {cell("بازده خواب", stats.efficiency === null ? "—" : `${formatNum(stats.efficiency, 0)}٪`, stats.effN ? `از ${stats.effN} شب` : "بیداری وسط خواب ثبت نشده")}
        {cell("میانگین مدت", stats.durationAvg === null ? "—" : formatDuration(Math.round(stats.durationAvg)))}
        {cell("چرت‌های ثبت‌شده", String(stats.naps))}
        {cell("میانگین خوابیدن", stats.fmtClock(stats.bedAvg), stats.bedSd === null ? undefined : `پراکندگی ±${formatNum(stats.bedSd, 0)} دقیقه`)}
        {cell("میانگین بیداری", stats.fmtClock(stats.wakeAvg), stats.wakeSd === null ? undefined : `پراکندگی ±${formatNum(stats.wakeSd, 0)} دقیقه`)}
        {cell("نظم خواب", stats.bedSd === null && stats.wakeSd === null ? "—" : formatNum(100 - Math.min(100, ((stats.bedSd ?? 0) + (stats.wakeSd ?? 0)) / 2), 0), "۱۰۰ = کاملاً منظم")}
      </div>
      <div className="space-y-2 border-t border-zinc-800 pt-3">
        <div className="text-xs font-medium text-zinc-300">ثبت چرت — با ساعت شروع و پایان</div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="چرت سریع، پایانش الان">
          {[20, 30, 45, 60, 90].map((m) => (
            <button key={m} type="button" disabled={saving} onClick={() => quickNap(m)}
              className="min-h-11 px-3.5 rounded-xl text-xs font-semibold border border-sky-500/40 bg-sky-600/10 text-sky-100 disabled:opacity-50">
              چرت {m} دقیقه‌ای تا الان
            </button>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-2">
          <Field label="شروع چرت (تاریخ شمسی و ساعت)">
            <JalaliDateInput withTime ariaLabel="شروع چرت" value={napStart} onChange={setNapStart} />
          </Field>
          <Field label="پایان چرت (تاریخ شمسی و ساعت)">
            <JalaliDateInput withTime ariaLabel="پایان چرت" value={napEnd} onChange={setNapEnd} />
          </Field>
          <button type="button" onClick={() => setNapEnd(datetimeLocalValue())}
            className="min-h-11 px-3 rounded-xl border border-zinc-700 text-xs font-semibold">پایان = الان</button>
          {napStart && napEnd && (
            <p className="text-xs text-zinc-300">مدت چرت: <b className="tabular-nums">{(() => { const a = fromDatetimeLocal(napStart); const b = fromDatetimeLocal(napEnd); const m = a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 60000) : 0; return m > 0 ? formatDuration(m) : "پایان باید بعد از شروع باشد"; })()}</b></p>
          )}
        </div>
        <SubmitButton variant="secondary" loading={saving} disabled={!napStart || !napEnd} onClick={logNapWithTimes}>
          ثبت چرت با این ساعت‌ها
        </SubmitButton>
        {recentNaps.length > 0 && (
          <div className="space-y-1">
            <div className="text-[11px] font-semibold text-zinc-400">چرت‌های اخیر</div>
            {recentNaps.map((n) => (
              <div key={n.id} className="glass-row rounded-xl px-3 py-2 text-xs flex items-center justify-between gap-2">
                <span className="tabular-nums" dir="ltr">
                  {n.started_at && n.ended_at
                    ? `${formatTime(n.started_at)} – ${formatTime(n.ended_at)}`
                    : formatTime(n.timestamp)}
                </span>
                <span className="text-zinc-300">
                  {n.duration_minutes ? formatDuration(n.duration_minutes) : ""} • {formatDateShort(n.local_date)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
      <p className="text-[11px] text-zinc-400 leading-5 border-t border-zinc-800 pt-3">
        🔔 یادآوری قبل و بعد خواب و وعده‌ها در «تنظیمات» → «یادآوری‌های تلگرام» تنظیم می‌شود؛ هر کدام ساعت و روشن/خاموش خودش را دارد.
      </p>
    </div>
  );
}

const SYMPTOMS = ["نفخ", "سنگینی", "رفلاکس", "دل‌درد", "تهوع", "خواب‌آلودگی", "سرگیجه", "تشنگی زیاد", "بدون علامت"];

/** Repeat a recent meal + post-meal symptoms appended to the note. */
export function MealExtras({ logs, onRepeat, symptoms, setSymptoms }: {
  logs: MealLog[]; onRepeat: (m: MealLog) => void;
  /** Post-meal only. Undefined in the pre-meal form: symptoms never show there. */
  symptoms?: string[]; setSymptoms?: (v: string[]) => void;
}) {
  const recent = useMemo(() => {
    const seen = new Set<string>(); const out: MealLog[] = [];
    for (const m of logs) {
      const name = (m.meal_name || "").trim();
      if (!name || seen.has(name)) continue;
      seen.add(name); out.push(m);
      if (out.length >= 6) break;
    }
    return out;
  }, [logs]);
  const selected = symptoms ?? [];
  const toggle = (s: string) => {
    if (!setSymptoms) return;
    setSymptoms(selected.includes(s) ? selected.filter((x) => x !== s) : [...selected, s]);
  };
  return (
    <div className="space-y-3">
      {recent.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-zinc-300">تکرار غذای اخیر</div>
          <div className="flex flex-wrap gap-1.5">
            {recent.map((m) => (
              <button key={m.id} type="button" onClick={() => onRepeat(m)}
                className="min-h-11 px-3.5 rounded-xl border border-amber-500/40 bg-amber-600/10 text-amber-100 text-xs font-medium">
                ↻ {m.meal_name}
              </button>
            ))}
          </div>
        </div>
      )}
      {symptoms !== undefined && (
        <ChipMultiSelect label="علائم بعد غذا" options={SYMPTOMS.map((s) => ({ value: s, label: s }))}
          selected={selected} onToggle={toggle} />
      )}
    </div>
  );
}

/** Phase 16: check-in reminder settings — every slot its own time + on/off.
 *  Stored in phase13 settings (reminders.checkins); the Worker cron sends
 *  them via the My Life bot and skips slots already logged that day. */
export const CHECKIN_REMINDER_SLOTS = [
  { slot: "post_sleep", label: "بعد خواب (بیداری)" },
  { slot: "pre_breakfast", label: "قبل صبحانه" },
  { slot: "post_breakfast", label: "بعد صبحانه" },
  { slot: "pre_lunch", label: "قبل ناهار" },
  { slot: "post_lunch", label: "بعد ناهار" },
  { slot: "pre_dinner", label: "قبل شام" },
  { slot: "post_dinner", label: "بعد شام" },
  { slot: "pre_sleep", label: "قبل خواب" },
] as const;
type CheckinSlotKey = (typeof CHECKIN_REMINDER_SLOTS)[number]["slot"];
type SlotSetting = { enabled: boolean; time: string };
const SLOT_DEFAULTS: Record<CheckinSlotKey, SlotSetting> = {
  post_sleep: { enabled: true, time: "07:30" },
  pre_breakfast: { enabled: true, time: "07:45" },
  post_breakfast: { enabled: true, time: "08:30" },
  pre_lunch: { enabled: true, time: "12:30" },
  post_lunch: { enabled: true, time: "13:15" },
  pre_dinner: { enabled: true, time: "19:30" },
  post_dinner: { enabled: true, time: "20:15" },
  pre_sleep: { enabled: true, time: "22:00" },
};

export function CheckinReminderSettings({ onToast }: { onToast: Toast }) {
  const [slots, setSlots] = useState<Record<CheckinSlotKey, SlotSetting>>(SLOT_DEFAULTS);
  const [medication, setMedication] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api.get<{ ok: true; settings?: { reminders?: { medication?: boolean; checkins?: Partial<Record<CheckinSlotKey, Partial<SlotSetting>>> } } }>(
      "/api/settings/phase13"
    ).then((r) => {
      const c = r.settings?.reminders?.checkins ?? {};
      setSlots(Object.fromEntries(
        CHECKIN_REMINDER_SLOTS.map(({ slot }) => [slot, { ...SLOT_DEFAULTS[slot], ...(c[slot] ?? {}) }])
      ) as Record<CheckinSlotKey, SlotSetting>);
      setMedication(r.settings?.reminders?.medication !== false);
      setLoaded(true);
    }).catch(() => setLoaded(true));
  }, []);
  async function save() {
    for (const { slot, label } of CHECKIN_REMINDER_SLOTS) {
      if (slots[slot].enabled && !/^([01]\d|2[0-3]):[0-5]\d$/.test(slots[slot].time))
        return onToast(`ساعت یادآوری «${label}» معتبر نیست`, true);
    }
    setSaving(true);
    try {
      await api.put("/api/settings/phase13", { reminders: { medication, checkins: slots } });
      onToast("یادآوری‌های چک‌این ذخیره شد");
    } catch (e) { onToast(e instanceof Error ? e.message : "خطا در ذخیره یادآوری‌ها", true); }
    finally { setSaving(false); }
  }
  return (
    <div className="card p-4 space-y-3">
      <SectionTitle>🔔 یادآوری‌های تلگرام</SectionTitle>
      <p className="text-[11px] text-zinc-400 leading-5">
        هر یادآوری ساعت و روشن/خاموش خودش را دارد. اگر آن چک‌این را همان روز ثبت کرده باشی، یادآوری‌اش نمی‌آید.
        یادآوری قرص‌ها از «برنامه» هر قرص تنظیم می‌شود.
      </p>
      {!loaded ? <div className="skeleton h-24 rounded-2xl" /> : (
        <div className="space-y-1.5">
          {CHECKIN_REMINDER_SLOTS.map(({ slot, label }) => (
            <div key={slot} className="glass-row rounded-2xl p-3 space-y-2">
              <div className="text-xs font-semibold">{label}</div>
              <div className="flex items-center gap-2">
              <button type="button" aria-pressed={slots[slot].enabled}
                aria-label={`یادآوری ${label} ${slots[slot].enabled ? "فعال" : "خاموش"}`}
                onClick={() => setSlots((p) => ({ ...p, [slot]: { ...p[slot], enabled: !p[slot].enabled } }))}
                className={`min-h-11 px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 ${slots[slot].enabled ? "border-indigo-400 bg-indigo-600/20 text-indigo-100" : "border-zinc-700 text-zinc-400"}`}>
                {slots[slot].enabled ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
                {slots[slot].enabled ? "فعال" : "خاموش"}
              </button>
              <input type="time" dir="ltr" aria-label={`ساعت یادآوری ${label}`}
                className="input-base tabular-nums flex-1 min-w-0 disabled:opacity-40"
                disabled={!slots[slot].enabled} value={slots[slot].time}
                onChange={(e) => setSlots((p) => ({ ...p, [slot]: { ...p[slot], time: e.target.value } }))} />
              </div>
            </div>
          ))}
          <div className="glass-row rounded-2xl px-3 py-2 flex items-center gap-2">
            <button type="button" aria-pressed={medication}
              aria-label={`یادآوری قرص‌ها ${medication ? "فعال" : "خاموش"}`}
              onClick={() => setMedication(!medication)}
              className={`min-h-11 px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 ${medication ? "border-indigo-400 bg-indigo-600/20 text-indigo-100" : "border-zinc-700 text-zinc-400"}`}>
              {medication ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
              {medication ? "فعال" : "خاموش"}
            </button>
            <span className="flex-1 text-xs font-medium">💊 یادآوری قرص و مکمل (ساعت‌ها در برنامه هر قرص)</span>
          </div>
        </div>
      )}
      <SubmitButton loading={saving} disabled={!loaded} onClick={save}>ذخیره یادآوری‌ها</SubmitButton>
    </div>
  );
}

/** Food pattern analysis (phase 17): four indices, trend, sleep/mood links. */
export function FoodInsightsPanel() {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let live = true;
    tryGet<any>(`/api/meals/insights?days=${days}`).then((r) => { if (live) { setData(r); setErr(r ? "" : "تحلیل غذا در دسترس نیست"); } });
    return () => { live = false; };
  }, [days]);
  const corrLabel: Record<string, string> = {
    sleep_duration_hunger: "مدت خواب شب قبل و گرسنگی",
    sleep_quality_mindfulness: "کیفیت خواب و ذهن‌آگاهی غذا",
    sleep_duration_distraction: "مدت خواب و حواس‌پرتی",
    stress_pace: "استرس و سرعت خوردن",
    emotion_mood_enjoyment: "خلق ثبت‌شده و لذت از غذا",
  };
  const idx = data?.indices ?? {};
  const cell = (label: string, v: number | null | undefined) => (
    <div className="glass-row rounded-2xl p-2.5 text-center">
      <div className="text-[11px] text-zinc-400">{label}</div>
      <div className="text-sm font-bold tabular-nums mt-0.5">{v === null || v === undefined ? "—" : `${v} از ۱۰`}</div>
    </div>
  );
  return (
    <div className="card p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <SectionTitle>تحلیل الگوی غذا</SectionTitle>
        <div className="flex gap-1.5" role="group" aria-label="بازه تحلیل غذا">
          {[7, 30].map((d) => (
            <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)}
              className={`min-h-11 px-3 rounded-xl text-xs font-semibold border ${days === d ? "bg-amber-600/25 border-amber-400 text-amber-100" : "border-zinc-700 text-zinc-300"}`}>{d} روز</button>
          ))}
        </div>
      </div>
      {err && !data ? <p className="text-xs text-zinc-400">{err}</p> : !data ? <p className="text-xs text-zinc-400">در حال بارگذاری…</p> : (
        <>
          <div className="grid grid-cols-2 min-[420px]:grid-cols-4 gap-2">
            {cell("ذهن‌آگاهی", idx.mindfulness)}{cell("سرعت خوردن", idx.pace)}
            {cell("آگاهی بدن", idx.body_awareness)}{cell("لذت از غذا", idx.enjoyment)}
          </div>
          <p className="text-[11px] text-zinc-400 leading-5">
            میانگین کلی {data.overall === null ? "—" : `${data.overall} از ۱۰`} — {data.overall_formula}. نمره پایین شکست نیست؛ فقط الگو را نشان می‌دهد.
          </p>
          {!data.enough_data && <p className="text-xs text-amber-200">داده کافی نیست: {data.post_meals} وعده بعد غذا در این بازه ثبت شده؛ برای الگوی قابل اعتماد حداقل ۵ وعده لازم است.</p>}
          {Array.isArray(data.trend) && data.trend.length > 1 && (
            <div className="space-y-1">
              <div className="text-[11px] font-semibold text-zinc-400">روند ذهن‌آگاهی روزانه</div>
              <div className="flex items-end gap-1 h-16" dir="ltr">
                {data.trend.map((t: any) => (
                  <div key={t.date} title={`${formatDateShort(t.date)}: ${t.mindfulness ?? "—"}`}
                    className="flex-1 rounded-t bg-amber-500/70 min-w-1" style={{ height: `${Math.max(4, (t.mindfulness ?? 0) * 10)}%` }} />
                ))}
              </div>
            </div>
          )}
          <div className="space-y-1.5 border-t border-zinc-800 pt-3">
            <div className="text-[11px] font-semibold text-zinc-400">همراهی با خواب و خلق</div>
            {Object.entries(data.correlations ?? {}).map(([k, v]: [string, any]) => (
              <div key={k} className="flex justify-between gap-2 text-xs">
                <span>{corrLabel[k] || k}</span>
                <span className="tabular-nums text-zinc-300">{v.enough ? `r=${v.r} (${v.n} روز)` : `داده کافی نیست (${v.n} روز)`}</span>
              </div>
            ))}
            <p className="text-[11px] text-zinc-400 leading-5">{data.note}</p>
          </div>
        </>
      )}
    </div>
  );
}
