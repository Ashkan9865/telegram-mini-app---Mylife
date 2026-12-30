import React, { useCallback, useEffect, useState } from "react";
import { Check, ChevronDown, Pencil, Play, Plus, RefreshCw, Repeat, Trash2, X } from "lucide-react";
import { api } from "../lib/api";
import { formatDateShort } from "../lib/format";
import { haptic } from "../lib/telegram";
import { normalizeNumericText } from "../lib/numbers";
import { SectionTitle, SuggestionInput } from "./ui";
import {
  GYM_DAYS, adjustableLegItems, nextVariant, planProgress,
  type GymDayKey, type GymPlan, type GymPlanItem,
} from "../lib/gymProgram";

type ToastFn = (msg: string, err?: boolean, undo?: () => void | Promise<void>) => void;

/** V1.2.2 weekly program; V1.2.4 layout: main gym shows only a clean
 * summary with a start button per day, the full exercise lists live
 * foldable in settings (Push/Pull/Legs each its own section), and the
 * active session shows only that day's exercises. Cards are stacked
 * full-width rows so name/sets never squeeze beside the kg input. */
export function GymWeeklyPlan({ onToast, onChanged, variant = "settings", activeDayKey, canStart = true, onStartDay }: {
  onToast: ToastFn; onChanged: () => void;
  variant?: "summary" | "settings" | "active";
  activeDayKey?: GymDayKey; canStart?: boolean;
  onStartDay?: (day: GymDayKey) => void;
}) {
  const [plan, setPlan] = useState<GymPlan | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<GymPlanItem | null>(null);
  const [editName, setEditName] = useState("");
  const [editSets, setEditSets] = useState("");
  const [editMin, setEditMin] = useState("");
  const [editMax, setEditMax] = useState("");
  const [weights, setWeights] = useState<Record<number, string>>({});
  const [optionalChoice, setOptionalChoice] = useState<GymPlanItem | null>(null);
  const [adjustSlot, setAdjustSlot] = useState("");
  const [addingDay, setAddingDay] = useState<GymDayKey | null>(null);
  const [newName, setNewName] = useState("");
  const [openDays, setOpenDays] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ ok: true; plan: GymPlan | null }>("/api/gym/plan");
      setPlan(r.plan);
      setErr("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "خطا در بارگذاری برنامه هفتگی");
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function act(fn: () => Promise<{ plan?: GymPlan | null; adjustment_note?: string }>, msg: string) {
    setBusy(true);
    try {
      const r = await fn();
      if (r.plan) setPlan(r.plan);
      else await load();
      haptic("success");
      onToast(r.adjustment_note ? `${msg}؛ ${r.adjustment_note}` : msg);
      onChanged();
    } catch (e) {
      haptic("error");
      onToast(e instanceof Error ? e.message : "خطا", true);
    } finally { setBusy(false); }
  }

  const patch = (item: GymPlanItem, body: Record<string, unknown>, msg: string) =>
    act(() => api.patch(`/api/gym/plan/item/${item.id}`, body), msg);

  function startEdit(item: GymPlanItem) {
    setEditing(item);
    setEditName(item.exercise_name);
    setEditSets(String(item.sets));
    setEditMin(String(item.reps_min));
    setEditMax(String(item.reps_max));
  }

  async function saveEdit() {
    if (!editing) return;
    const sets = Number(editSets), mn = Number(editMin), mx = Number(editMax);
    if (!editName.trim() || !(sets >= 1) || !(mn >= 1) || !(mx >= mn)) {
      onToast("نام، ست و بازه تکرار را درست وارد کن", true);
      return;
    }
    await patch(editing, { exercise_name: editName.trim(), sets, reps_min: mn, reps_max: mx }, "برنامه ویرایش شد");
    setEditing(null);
  }

  if (err) {
    return (
      <div className="glass p-4 text-xs text-rose-200 flex items-center justify-between gap-2">
        <span>{err}</span>
        <button type="button" className="min-h-11 px-4 rounded-xl bg-rose-600 text-white font-bold shrink-0"
          onClick={() => { setErr(""); load(); }}>تلاش دوباره</button>
      </div>
    );
  }
  if (!plan) return <div className="skeleton h-40 rounded-3xl" />;

  const progress = planProgress(plan.items);

  if (variant === "summary") {
    return (
      <div className="card p-4 space-y-3">
        <div>
          <SectionTitle>برنامه این هفته باشگاه</SectionTitle>
          <div className="text-[11px] text-zinc-400 mt-0.5">
            شنبه {formatDateShort(plan.week_start)} تا جمعه {formatDateShort(plan.week_end)} • {progress.done} از {progress.total} انجام شده
          </div>
          <div className="text-[11px] text-zinc-500">حرکت‌ها در تنظیمات باشگاه‌اند؛ شروع تمرین، حرکت‌های همان روز را نشان می‌دهد.</div>
        </div>
        {GYM_DAYS.map((day) => {
          const dayItems = plan.items.filter((i) => i.day_key === day.key);
          const dp = planProgress(dayItems);
          return (
            <div key={day.key} className="flex items-center justify-between gap-2 rounded-xl bg-zinc-950/70 px-3 py-2">
              <div className="min-w-0">
                <div className="text-xs font-extrabold text-zinc-100 break-words">{day.label}</div>
                <div className="text-[11px] text-zinc-400 tabular-nums">{dp.done} از {dp.total} حرکت انجام شده</div>
              </div>
              <button type="button" disabled={!canStart || busy} onClick={() => onStartDay?.(day.key)}
                className="min-h-11 px-3 rounded-xl bg-emerald-600 text-white text-[11px] font-bold inline-flex items-center gap-1 shrink-0 whitespace-nowrap disabled:opacity-50">
                <Play className="w-4 h-4" /> شروع تمرین
              </button>
            </div>
          );
        })}
      </div>
    );
  }

  const visibleDays = variant === "active" && activeDayKey
    ? GYM_DAYS.filter((d) => d.key === activeDayKey) : GYM_DAYS;

  return (
    <div className="card p-4 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <SectionTitle>{variant === "active" ? "حرکت‌های این تمرین" : "برنامه این هفته و حرکت‌ها"}</SectionTitle>
          <div className="text-[11px] text-zinc-400 mt-0.5">
            شنبه {formatDateShort(plan.week_start)} تا جمعه {formatDateShort(plan.week_end)} • {progress.done} از {progress.total} انجام شده
          </div>
          <div className="text-[11px] text-zinc-500">هفته بعد برنامه تازه ساخته می‌شود؛ تاریخچه می‌ماند.</div>
        </div>
        {variant !== "active" && <button type="button" disabled={busy}
          onClick={() => act(() => api.post("/api/gym/plan/generate", { regenerate: true }), "برنامه این هفته از نو ساخته شد")}
          className="min-h-11 px-3 rounded-xl bg-zinc-800 text-zinc-200 text-[11px] font-bold inline-flex items-center gap-1 shrink-0 disabled:opacity-50">
          <RefreshCw className="w-4 h-4" /> ساخت دوباره
        </button>}
      </div>

      {visibleDays.map((day) => {
        const items = plan.items.filter((i) => i.day_key === day.key);
        const dayOpen = variant === "active" ? true : Boolean(openDays[day.key]);
        return (
          <div key={day.key} className="space-y-1.5 rounded-xl border border-zinc-800/80 p-2">
            <div className="flex items-center justify-between gap-2">
              <button type="button" aria-expanded={dayOpen}
                onClick={() => setOpenDays((o) => ({ ...o, [day.key]: !dayOpen }))}
                className="min-h-11 flex-1 min-w-0 flex items-center gap-1.5 text-right">
                <ChevronDown className={`w-4 h-4 shrink-0 text-zinc-400 transition-transform ${dayOpen ? "rotate-180" : ""}`} />
                <span className="text-xs font-extrabold text-zinc-200 break-words">{day.label}</span>
                <span className="text-[11px] text-zinc-500 tabular-nums shrink-0">({items.length} حرکت)</span>
              </button>
              <button type="button" onClick={() => { setAddingDay(day.key); setNewName(""); }}
                className="min-h-11 px-2 rounded-lg text-[11px] text-indigo-300 inline-flex items-center gap-1">
                <Plus className="w-4 h-4" /> حرکت
              </button>
            </div>
            {addingDay === day.key && (
              <div className="flex gap-1.5">
                <div className="flex-1">
                  <SuggestionInput ariaLabel="نام حرکت تازه" placeholder="نام حرکت را تایپ کن"
                    value={newName} onChange={setNewName}
                    suggestions={items.flatMap((i) => i.alternatives).map((v) => ({ value: v }))} />
                </div>
                <button type="button" disabled={busy || !newName.trim()}
                  onClick={async () => {
                    await act(() => api.post("/api/gym/plan/item", { day_key: day.key, exercise_name: newName.trim() }), "حرکت به برنامه اضافه شد");
                    setAddingDay(null);
                  }}
                  className="min-h-11 px-3 rounded-xl bg-indigo-600 text-white text-[11px] font-bold disabled:opacity-50">افزودن</button>
                <button type="button" onClick={() => setAddingDay(null)} aria-label="انصراف"
                  className="min-w-11 min-h-11 rounded-xl bg-zinc-800 text-zinc-200 inline-flex items-center justify-center"><X className="w-4 h-4" /></button>
              </div>
            )}
            {dayOpen && <>{items.map((item) => (
              <div key={item.id}
                className={`rounded-xl px-3 py-2 text-xs space-y-1.5 ${item.included ? "bg-zinc-950/70" : "bg-zinc-950/40 opacity-70"}`}>
                <div className="space-y-2">
                  <div className="w-full min-w-0">
                    <div className={`font-medium leading-6 break-words ${item.status === "done" ? "text-emerald-300" : item.status === "skipped" ? "text-zinc-500 line-through" : "text-zinc-200"}`}>
                      {item.exercise_name}
                      {item.optional && <span className="text-[10px] text-amber-300"> • اختیاری</span>}
                      {item.status === "done" && <span className="text-[10px]"> • انجام شد ✓</span>}
                    </div>
                    <div className="text-[11px] text-zinc-400 tabular-nums">
                      {item.sets} ست × {item.reps_min} تا {item.reps_max} تکرار
                      {item.note ? ` • ${item.note}` : ""}
                    </div>
                  </div>
                  {item.included && item.status === "planned" && (
                    <div className="flex items-center gap-1.5 w-full">
                      <input dir="ltr" inputMode="decimal" placeholder="kg" aria-label={`وزنه ${item.exercise_name}`}
                        className="input-base flex-1 min-w-0 min-h-11 text-center tabular-nums"
                        value={weights[item.id] ?? ""}
                        onChange={(e) => setWeights((w) => ({ ...w, [item.id]: normalizeNumericText(e.target.value) }))} />
                      <button type="button" disabled={busy}
                        onClick={() => act(() => api.post(`/api/gym/plan/item/${item.id}/done`,
                          { weight: weights[item.id] ? Number(weights[item.id]) : undefined }),
                          "ثبت شد و به لاگ تمرین رفت")}
                        className="min-h-11 px-3 rounded-xl bg-emerald-600 text-white text-[11px] font-bold inline-flex items-center justify-center gap-1 shrink-0 whitespace-nowrap disabled:opacity-50">
                        <Check className="w-4 h-4" /> انجام شد
                      </button>
                    </div>
                  )}
                </div>
                {item.status !== "done" && (
                  <div className="grid grid-cols-2 min-[420px]:grid-cols-4 gap-1.5">
                    {item.alternatives.length > 1 && (
                      <button type="button" disabled={busy}
                        onClick={() => patch(item, { exercise_name: nextVariant(item) }, "حرکت عوض شد")}
                        className="min-h-11 px-2.5 rounded-lg bg-zinc-800 text-zinc-200 text-[11px] inline-flex items-center gap-1 w-full justify-center whitespace-nowrap">
                        <Repeat className="w-3.5 h-3.5" /> جایگزین
                      </button>
                    )}
                    <button type="button" onClick={() => startEdit(item)}
                      className="min-h-11 px-2.5 rounded-lg bg-zinc-800 text-zinc-200 text-[11px] inline-flex items-center gap-1 w-full justify-center whitespace-nowrap">
                      <Pencil className="w-3.5 h-3.5" /> ویرایش
                    </button>
                    {item.included ? (
                      <button type="button" disabled={busy}
                        onClick={() => patch(item,
                          item.optional ? { included: false } : { status: item.status === "skipped" ? "planned" : "skipped" },
                          item.optional ? "از برنامه این هفته برداشته شد" : item.status === "skipped" ? "به برنامه برگشت" : "این هفته رد شد")}
                        className="min-h-11 px-2.5 rounded-lg bg-zinc-800 text-zinc-300 text-[11px] w-full justify-center whitespace-nowrap">
                        {item.optional ? "برداشتن" : item.status === "skipped" ? "برگرداندن" : "رد کردن"}
                      </button>
                    ) : (
                      <button type="button" onClick={() => { setOptionalChoice(item); setAdjustSlot(adjustableLegItems(plan.items, item.id)[0]?.slot_key ?? ""); }}
                        className="min-h-11 px-2.5 rounded-lg bg-amber-600/25 border border-amber-500/40 text-amber-200 text-[11px] font-bold w-full justify-center whitespace-nowrap">
                        اضافه کردن به این هفته
                      </button>
                    )}
                    <button type="button" disabled={busy} aria-label={`حذف ${item.exercise_name}`}
                      onClick={() => act(async () => { await api.del(`/api/gym/plan/item/${item.id}`); return {}; }, "حرکت حذف شد")}
                      className="min-h-11 px-2.5 rounded-lg bg-rose-600/15 border border-rose-500/40 text-rose-300 text-[11px] inline-flex items-center gap-1 w-full justify-center whitespace-nowrap">
                      <Trash2 className="w-3.5 h-3.5" /> حذف
                    </button>
                  </div>
                )}
                {optionalChoice?.id === item.id && (
                  <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 p-2.5 space-y-2">
                    <div className="text-[11px] text-amber-100">
                      برای اضافه‌کردن «{item.exercise_name}» یک حرکت دیگر پا باید سبک‌تر یا حذف شود. کدام؟
                    </div>
                    <select aria-label="حرکت قابل تنظیم" className="input-base min-h-11 w-full"
                      value={adjustSlot} onChange={(e) => setAdjustSlot(e.target.value)}>
                      {adjustableLegItems(plan.items, item.id).map((t) => (
                        <option key={t.id} value={t.slot_key}>{t.exercise_name} ({t.sets} ست)</option>
                      ))}
                    </select>
                    <div className="flex gap-1.5">
                      <button type="button" disabled={busy || !adjustSlot}
                        onClick={async () => {
                          await patch(item, { included: true, adjust_mode: "lighten", adjust_slot: adjustSlot }, "به برنامه اضافه شد");
                          setOptionalChoice(null);
                        }}
                        className="flex-1 min-h-11 rounded-lg bg-amber-600 text-white text-[11px] font-bold disabled:opacity-50">یک ست سبک‌ترش کن</button>
                      <button type="button" disabled={busy || !adjustSlot}
                        onClick={async () => {
                          await patch(item, { included: true, adjust_mode: "skip", adjust_slot: adjustSlot }, "به برنامه اضافه شد");
                          setOptionalChoice(null);
                        }}
                        className="flex-1 min-h-11 rounded-lg bg-zinc-800 text-zinc-100 text-[11px] font-bold disabled:opacity-50">این هفته حذفش کن</button>
                      <button type="button" onClick={() => setOptionalChoice(null)}
                        className="min-h-11 px-3 rounded-lg bg-zinc-800 text-zinc-300 text-[11px]">انصراف</button>
                    </div>
                  </div>
                )}
                {editing?.id === item.id && (
                  <div className="rounded-lg bg-zinc-900 p-2.5 space-y-2">
                    <SuggestionInput ariaLabel="نام حرکت" placeholder="نام حرکت" value={editName} onChange={setEditName}
                      suggestions={item.alternatives.map((v) => ({ value: v }))} />
                    <div className="grid grid-cols-3 gap-1.5">
                      <label className="text-[11px] text-zinc-400 text-center">ست
                        <input dir="ltr" inputMode="numeric" className="input-base mt-1 min-h-11 text-center tabular-nums"
                          value={editSets} onChange={(e) => setEditSets(normalizeNumericText(e.target.value))} /></label>
                      <label className="text-[11px] text-zinc-400 text-center">تکرار از
                        <input dir="ltr" inputMode="numeric" className="input-base mt-1 min-h-11 text-center tabular-nums"
                          value={editMin} onChange={(e) => setEditMin(normalizeNumericText(e.target.value))} /></label>
                      <label className="text-[11px] text-zinc-400 text-center">تا
                        <input dir="ltr" inputMode="numeric" className="input-base mt-1 min-h-11 text-center tabular-nums"
                          value={editMax} onChange={(e) => setEditMax(normalizeNumericText(e.target.value))} /></label>
                    </div>
                    <div className="flex gap-1.5">
                      <button type="button" disabled={busy} onClick={saveEdit}
                        className="flex-1 min-h-11 rounded-lg bg-indigo-600 text-white text-[11px] font-bold disabled:opacity-50">ذخیره</button>
                      <button type="button" onClick={() => setEditing(null)}
                        className="min-h-11 px-3 rounded-lg bg-zinc-800 text-zinc-200 text-[11px]">انصراف</button>
                    </div>
                  </div>
                )}
              </div>
            ))}</>}
          </div>
        );
      })}
    </div>
  );
}
