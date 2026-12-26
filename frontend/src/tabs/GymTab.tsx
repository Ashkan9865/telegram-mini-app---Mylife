import React, { useCallback, useEffect, useState } from "react";
import { Plus, Trash2, Dumbbell, Pencil, X } from "lucide-react";
import { api } from "../lib/api";
import { datetimeLocalValue, formatDateShort, formatDuration, formatNum, formatTime, fromDatetimeLocal } from "../lib/format";
import { haptic } from "../lib/telegram";
import { useFormDraft } from "../lib/draft";
import type { WorkoutExercise, WorkoutSession } from "../types";
import { BottomSheet, ScorePicker, SectionTitle, SubmitButton, SuggestionInput } from "../components/ui";
import { SectionSettings } from "../components/SectionSettings";

type ToastFn = (msg: string, err?: boolean, undo?: () => void | Promise<void>) => void;

const HISTORY_PAGE = 15;
const dtLabel = (iso?: string | null) => (iso ? `${formatDateShort(iso)} • ${formatTime(iso)}` : "—");
const dateOnlyLabel = (d?: string | null) => (d ? formatDateShort(d) : "—");


export function GymTab({ onToast }: { onToast: ToastFn }) {
  const [active, setActive] = useState<WorkoutSession | null>(null);
  const [exercises, setExercises] = useState<WorkoutExercise[]>([]);
  const [history, setHistory] = useState<WorkoutSession[]>([]);
  const [lists, setLists] = useState<Record<string, { id: number; value: string; label?: string }[]>>({});
  const [split, setSplit] = useState<"exercise_push" | "exercise_pull" | "exercise_legs">("exercise_push");
  const [wellness, setWellness] = useState<{ id: number; kind: string; name: string; timestamp?: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [waterGoal, setWaterGoal] = useState(8);
  const [loadErr, setLoadErr] = useState("");
  const [historyErr, setHistoryErr] = useState("");
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [saving, setSaving] = useState(false);
  const [highlightId, setHighlightId] = useState<number | null>(null);

  // Pre-workout check-in: no fake score defaults (untouched = null).
  const [workoutType, setWorkoutType] = useState("بالاتنه / Push");
  const [preEnergy, setPreEnergy] = useState<number | null>(null);
  const [preStress, setPreStress] = useState<number | null>(null);
  const [preMood, setPreMood] = useState("");
  const [preNote, setPreNote] = useState("");

  // Exercise entry / edit
  const [editingExercise, setEditingExercise] = useState<WorkoutExercise | null>(null);
  const [confirmDeleteExerciseId, setConfirmDeleteExerciseId] = useState<number | null>(null);
  const [exName, setExName] = useState("");
  const [sets, setSets] = useState("3");
  const [reps, setReps] = useState("10");
  const [weight, setWeight] = useState("0");
  const [rpe, setRpe] = useState("");

  // Post-workout check-in
  const [postEnergy, setPostEnergy] = useState<number | null>(null);
  const [postPump, setPostPump] = useState<number | null>(null);
  const [postSoreness, setPostSoreness] = useState<number | null>(null);
  const [postMood, setPostMood] = useState("");

  // Edit a finished session
  const [editingSession, setEditingSession] = useState<WorkoutSession | null>(null);
  const [editType, setEditType] = useState("");
  const [editCheckIn, setEditCheckIn] = useState("");
  const [editCheckOut, setEditCheckOut] = useState("");
  const [editPreEnergy, setEditPreEnergy] = useState<number | null>(null);
  const [editPreStress, setEditPreStress] = useState<number | null>(null);
  const [editPostEnergy, setEditPostEnergy] = useState<number | null>(null);
  const [editPostPump, setEditPostPump] = useState<number | null>(null);
  const [editPostSoreness, setEditPostSoreness] = useState<number | null>(null);
  const [editPreMood, setEditPreMood] = useState("");
  const [editPostMood, setEditPostMood] = useState("");
  const [editNote, setEditNote] = useState("");

  const scoreRestore = (v: unknown, set: (n: number | null) => void) => {
    if (typeof v === "number" || v === null) set(v as number | null);
  };
  const clearPreDraft = useFormDraft(
    "gym-pre",
    { workoutType, preEnergy, preStress, preMood, preNote },
    preMood.trim() !== "" || preNote.trim() !== "" || preEnergy !== null || preStress !== null ||
      workoutType !== "بالاتنه / Push",
    (d) => {
      if (typeof d.workoutType === "string") setWorkoutType(d.workoutType);
      scoreRestore(d.preEnergy, setPreEnergy);
      scoreRestore(d.preStress, setPreStress);
      if (typeof d.preMood === "string") setPreMood(d.preMood);
      if (typeof d.preNote === "string") setPreNote(d.preNote);
    }
  );
  const clearExerciseDraft = useFormDraft(
    "gym-exercise",
    { exName, sets, reps, weight, rpe },
    exName.trim() !== "" && !editingExercise,
    (d) => {
      if (typeof d.exName === "string") setExName(d.exName);
      if (typeof d.sets === "string") setSets(d.sets);
      if (typeof d.reps === "string") setReps(d.reps);
      if (typeof d.weight === "string") setWeight(d.weight);
      if (typeof d.rpe === "string") setRpe(d.rpe);
    }
  );
  const clearPostDraft = useFormDraft(
    "gym-post",
    { postEnergy, postPump, postSoreness, postMood },
    postMood.trim() !== "" || postEnergy !== null || postPump !== null || postSoreness !== null,
    (d) => {
      scoreRestore(d.postEnergy, setPostEnergy);
      scoreRestore(d.postPump, setPostPump);
      scoreRestore(d.postSoreness, setPostSoreness);
      if (typeof d.postMood === "string") setPostMood(d.postMood);
    }
  );

  const load = useCallback(async () => {
    // allSettled: one failing endpoint must never blank the whole Gym tab.
    const [act, hist, li, we, de] = await Promise.allSettled([
      api.get<{ ok: true; session: WorkoutSession | null; exercises: WorkoutExercise[] }>("/api/workout/active"),
      api.get<{ ok: true; items: WorkoutSession[] }>(`/api/workouts?limit=${HISTORY_PAGE}`),
      api.getCached<{ ok: true; lists: Record<string, { id: number; value: string; label?: string }[]> }>("/api/lists"),
      api.get<{ ok: true; items: typeof wellness }>("/api/wellness"),
      api.getCached<{ ok: true; defaults?: Record<string, unknown> }>("/api/settings/defaults"),
    ]);
    if (act.status === "fulfilled") {
      setActive(act.value?.session ?? null);
      setExercises(Array.isArray(act.value?.exercises) ? act.value.exercises : []);
      setLoadErr("");
    } else setLoadErr(act.reason instanceof Error ? act.reason.message : "خطا در بارگذاری باشگاه");
    if (hist.status === "fulfilled") {
      const items = Array.isArray(hist.value?.items) ? hist.value.items : [];
      setHistory(items.filter((x) => x?.check_out_time !== null));
      setHasMoreHistory(items.length >= HISTORY_PAGE);
      setHistoryErr("");
    } else setHistoryErr(hist.reason instanceof Error ? hist.reason.message : "خطا در بارگذاری تاریخچه");
    if (li.status === "fulfilled") setLists(li.value?.lists ?? {});
    if (we.status === "fulfilled") setWellness(Array.isArray(we.value?.items) ? we.value.items : []);
    if (de.status === "fulfilled" && de.value?.defaults) {
      setSets(String(de.value.defaults.default_sets ?? 3));
      setReps(String(de.value.defaults.default_reps ?? 10));
      setWaterGoal(Number(de.value.defaults.water_goal ?? 8));
    }
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  async function loadMoreHistory() {
    const last = history[history.length - 1];
    if (!last || loadingMore) return;
    setLoadingMore(true);
    try {
      const r = await api.get<{ ok: true; items: WorkoutSession[] }>(
        `/api/workouts?limit=${HISTORY_PAGE}&before_id=${last.id}`
      );
      const raw = Array.isArray(r.items) ? r.items : [];
      const fresh = raw.filter((x) => x.check_out_time !== null && !history.some((y) => y.id === x.id));
      setHistory((prev) => [...prev, ...fresh]);
      setHasMoreHistory(raw.length >= HISTORY_PAGE && fresh.length > 0);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در بارگذاری بیشتر", true);
    } finally { setLoadingMore(false); }
  }

  async function startSession() {
    setSaving(true);
    try {
      await api.post("/api/workout/start", {
        workout_type: workoutType.trim() || "strength",
        pre_energy: preEnergy,
        pre_stress: preStress,
        pre_mood: preMood.trim(),
        note: preNote.trim(),
      });
      haptic("success");
      clearPreDraft();
      setPreEnergy(null); setPreStress(null); setPreMood(""); setPreNote("");
      onToast("ورود به باشگاه ثبت شد");
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در شروع جلسه", true);
    } finally {
      setSaving(false);
    }
  }

  async function submitExercise(e: React.FormEvent) {
    e.preventDefault();
    if (!active || !exName.trim()) return;
    const body = {
      exercise_name: exName.trim(),
      sets: Math.max(1, Number(sets) || 1),
      reps: Math.max(1, Number(reps) || 1),
      weight: Math.max(0, Number(weight) || 0),
      rpe: rpe ? Number(rpe) : null,
    };
    setSaving(true);
    try {
      if (editingExercise) {
        await api.patch(`/api/workout/exercise/${editingExercise.id}`, body);
        onToast("حرکت ویرایش شد");
        setEditingExercise(null);
      } else {
        await api.post("/api/workout/exercise", { session_id: active.id, ...body });
        clearExerciseDraft();
      }
      haptic("success");
      setExName("");
      setRpe("");
      setWeight("0");
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت حرکت", true);
    } finally {
      setSaving(false);
    }
  }

  function startEditExercise(ex: WorkoutExercise) {
    setEditingExercise(ex);
    setExName(ex.exercise_name); setSets(String(ex.sets)); setReps(String(ex.reps));
    setWeight(String(ex.weight)); setRpe(ex.rpe != null ? String(ex.rpe) : "");
  }

  async function removeExercise(id: number) {
    // Exercise delete is a hard delete server-side (no restore resource),
    // so it asks for an explicit second tap instead of offering Undo.
    setConfirmDeleteExerciseId(null);
    const idx = exercises.findIndex((x) => x.id === id);
    const removed = exercises[idx];
    setExercises((prev) => prev.filter((x) => x.id !== id));
    try {
      await api.del(`/api/workout/exercise/${id}`);
      onToast("حرکت حذف شد");
    } catch (err) {
      if (removed) setExercises((prev) => {
        const next = [...prev];
        next.splice(Math.max(0, idx), 0, removed);
        return next;
      });
      onToast(err instanceof Error ? err.message : "خطا در حذف حرکت", true);
    }
  }

  async function endSession() {
    if (!active) return;
    setSaving(true);
    try {
      await api.post("/api/workout/end", {
        session_id: active.id,
        post_energy: postEnergy,
        post_pump: postPump,
        post_soreness: postSoreness,
        post_mood: postMood.trim(),
      });
      haptic("success");
      clearPostDraft();
      setHighlightId(active.id);
      setPostEnergy(null); setPostPump(null); setPostSoreness(null); setPostMood("");
      onToast("جلسه تمرین بسته شد");
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در پایان جلسه", true);
    } finally {
      setSaving(false);
    }
  }

  function startEditSession(s: WorkoutSession) {
    setEditingSession(s);
    setEditType(s.workout_type);
    setEditCheckIn(datetimeLocalValue(s.check_in_time));
    setEditCheckOut(s.check_out_time ? datetimeLocalValue(s.check_out_time) : "");
    setEditPreEnergy(s.pre_energy); setEditPreStress(s.pre_stress);
    setEditPostEnergy(s.post_energy); setEditPostPump(s.post_pump); setEditPostSoreness(s.post_soreness);
    setEditPreMood(s.pre_mood || ""); setEditPostMood(s.post_mood || ""); setEditNote(s.note || "");
  }

  async function submitEditSession() {
    if (!editingSession) return;
    const checkInIso = editCheckIn ? fromDatetimeLocal(editCheckIn) ?? undefined : undefined;
    const checkOutIso = editCheckOut ? fromDatetimeLocal(editCheckOut) ?? undefined : undefined;
    if (checkInIso && checkOutIso && new Date(checkOutIso) <= new Date(checkInIso)) {
      onToast("ساعت خروج باید بعد از ورود باشد", true);
      return;
    }
    setSaving(true);
    try {
      await api.patch(`/api/workouts/${editingSession.id}`, {
        workout_type: editType.trim() || editingSession.workout_type,
        pre_energy: editPreEnergy,
        pre_stress: editPreStress,
        pre_mood: editPreMood.trim(),
        post_energy: editPostEnergy,
        post_pump: editPostPump,
        post_soreness: editPostSoreness,
        post_mood: editPostMood.trim(),
        note: editNote.trim(),
        ...(checkInIso ? { check_in_time: checkInIso } : {}),
        ...(checkOutIso ? { check_out_time: checkOutIso } : {}),
      });
      haptic("success");
      setHighlightId(editingSession.id);
      setEditingSession(null);
      onToast("جلسه تمرین ویرایش شد");
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ویرایش جلسه", true);
    } finally { setSaving(false); }
  }

  async function removeSession(s: WorkoutSession) {
    const idx = history.findIndex((x) => x.id === s.id);
    setHistory((prev) => prev.filter((x) => x.id !== s.id));
    try {
      await api.del(`/api/workouts/${s.id}`);
      haptic("success");
      onToast("جلسه تمرین حذف شد", false, async () => {
        try {
          await api.post(`/api/restore/workouts/${s.id}`);
          onToast("جلسه تمرین بازگردانده شد");
          await load();
        } catch (err) {
          onToast(err instanceof Error ? err.message : "بازگردانی ناموفق بود", true);
        }
      });
    } catch (err) {
      setHistory((prev) => {
        const next = [...prev];
        next.splice(Math.max(0, idx), 0, s);
        return next;
      });
      onToast(err instanceof Error ? err.message : "خطا در حذف جلسه", true);
    }
  }

  async function addWellness(kind: string, name: string) {
    try {
      await api.post("/api/wellness", kind === "water"
        ? { kind, name, amount: 1, unit: "لیوان" }
        : { kind, name });
      haptic("success");
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در ثبت", true);
    }
  }

  if (loading) return <div className="space-y-3">{[1, 2, 3].map(i => <div key={i} className="skeleton h-28 rounded-3xl" />)}</div>;

  const splitBtn = (k: typeof split, l: string, onPick?: () => void) => (
    <button key={k} type="button" aria-pressed={split === k}
      onClick={() => { setSplit(k); onPick?.(); }}
      className={`min-h-11 rounded-xl text-xs border ${split === k ? "bg-rose-600 text-white" : "border-zinc-800 text-zinc-400"}`}>{l}</button>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between"><h2 className="text-base font-extrabold">🏋️ باشگاه</h2>
      <SectionSettings title="باشگاه" onToast={onToast} onChanged={load}
        groups={[{title:"حرکات Push",source:"app",kind:"exercise_push"},{title:"حرکات Pull",source:"app",kind:"exercise_pull"},{title:"حرکات پا (Legs)",source:"app",kind:"exercise_legs"},{title:"مکمل‌ها",source:"app",kind:"supplement"},{title:"قرص‌ها",source:"app",kind:"pill"}]}
        defaults={[{key:"default_sets",label:"ست پیش‌فرض"},{key:"default_reps",label:"تکرار پیش‌فرض"},{key:"water_goal",label:"هدف لیوان آب روزانه"}]} /></div>
      {loadErr && <div className="glass p-4 text-xs text-rose-200 flex items-center justify-between gap-2"><span>{loadErr}</span><button type="button" className="min-h-11 px-4 rounded-xl bg-rose-600 text-white font-bold" onClick={() => { setLoadErr(""); setLoading(true); load(); }}>تلاش دوباره</button></div>}
      {!active ? (
        <div className="card p-4 space-y-3.5">
          <SectionTitle>شروع جلسه باشگاه (چک‌این ورود)</SectionTitle>
          <div className="grid grid-cols-3 gap-2">
            {splitBtn("exercise_push", "Push", () => setWorkoutType("Push"))}
            {splitBtn("exercise_pull", "Pull", () => setWorkoutType("Pull"))}
            {splitBtn("exercise_legs", "Legs / پا", () => setWorkoutType("Legs / پا"))}
          </div>
          <label className="block text-[11px] text-zinc-400">نوع تمرین
            <input
              className="input-base mt-1 min-h-11"
              placeholder="مثلاً Push / پا / هوازی"
              value={workoutType}
              onChange={(e) => setWorkoutType(e.target.value)}
            />
          </label>
          <ScorePicker label="انرژی قبل تمرین" value={preEnergy} onChange={setPreEnergy} color="rose" />
          <ScorePicker label="استرس قبل تمرین" value={preStress} onChange={setPreStress} color="amber" />
          <p className="text-[11px] text-zinc-500">امتیازها پیش‌فرض ندارند؛ انتخاب‌نکردن یعنی ثبت‌نشده.</p>
          <label className="block text-[11px] text-zinc-400">حال و هوای قبل تمرین
            <input className="input-base mt-1 min-h-11" placeholder="اختیاری" value={preMood} onChange={(e) => setPreMood(e.target.value)} />
          </label>
          <label className="block text-[11px] text-zinc-400">یادداشت
            <input className="input-base mt-1 min-h-11" placeholder="اختیاری" value={preNote} onChange={(e) => setPreNote(e.target.value)} />
          </label>
          <SubmitButton variant="danger" loading={saving} onClick={startSession}>
            <span className="inline-flex items-center gap-1.5 justify-center">
              <Dumbbell className="w-4 h-4" /> ثبت ورود و شروع تمرین
            </span>
          </SubmitButton>
        </div>
      ) : (
        <>
          <div className="card p-4 space-y-3 border-emerald-500/30">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-sm font-semibold text-emerald-400">جلسه فعال #{active.id}</div>
                <div className="text-[11px] text-zinc-400">
                  {active.workout_type} • شروع: {dtLabel(active.check_in_time)}
                </div>
              </div>
              <span className="text-[11px] bg-emerald-500/15 text-emerald-300 px-2 py-1 rounded-lg tabular-nums">
                {exercises.length} حرکت
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {splitBtn("exercise_push", "Push")}
              {splitBtn("exercise_pull", "Pull")}
              {splitBtn("exercise_legs", "Legs")}
            </div>
            <form onSubmit={submitExercise} className="space-y-2.5">
              {editingExercise && (
                <div className="flex items-center justify-between gap-2 text-xs text-indigo-200">
                  <span>در حال ویرایش «{editingExercise.exercise_name}»</span>
                  <button type="button" onClick={() => { setEditingExercise(null); setExName(""); setRpe(""); }}
                    className="min-h-11 px-3 rounded-xl bg-zinc-800 text-zinc-200 font-bold inline-flex items-center gap-1">
                    <X className="w-4 h-4" /> انصراف
                  </button>
                </div>
              )}
              <div className="block text-[11px] text-zinc-400"><span className="block mb-1">نام حرکت</span>
                <SuggestionInput ariaLabel="نام حرکت" placeholder="مثلاً پرس سینه هالتر — پیشنهادها هنگام تایپ می‌آیند" value={exName} onChange={setExName}
                  suggestions={(lists[split] ?? []).map((x) => ({ value: x.value, label: x.label }))} />
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                <label className="text-[11px] text-zinc-400 text-center">
                  ست
                  <input dir="ltr" inputMode="numeric" className="input-base text-center mt-1 min-h-11 tabular-nums" value={sets} onChange={(e) => setSets(e.target.value)} />
                </label>
                <label className="text-[11px] text-zinc-400 text-center">
                  تکرار
                  <input dir="ltr" inputMode="numeric" className="input-base text-center mt-1 min-h-11 tabular-nums" value={reps} onChange={(e) => setReps(e.target.value)} />
                </label>
                <label className="text-[11px] text-zinc-400 text-center">
                  وزنه (kg)
                  <input dir="ltr" inputMode="decimal" className="input-base text-center mt-1 min-h-11 tabular-nums" value={weight} onChange={(e) => setWeight(e.target.value)} />
                </label>
                <label className="text-[11px] text-zinc-400 text-center">
                  RPE
                  <input dir="ltr" inputMode="decimal" placeholder="1-10" className="input-base text-center mt-1 min-h-11 tabular-nums" value={rpe} onChange={(e) => setRpe(e.target.value)} />
                </label>
              </div>
              <SubmitButton type="submit" loading={saving} disabled={!exName.trim()}>
                <span className="inline-flex items-center gap-1 justify-center">
                  {editingExercise ? <><Pencil className="w-4 h-4" /> ذخیره ویرایش حرکت</> : <><Plus className="w-4 h-4" /> افزودن حرکت</>}
                </span>
              </SubmitButton>
            </form>

            {exercises.length > 0 && (
              <div className="space-y-1.5 pt-2 border-t border-zinc-800">
                {exercises.map((ex) => (
                  <div key={ex.id} className="flex items-center justify-between gap-2 bg-zinc-950/70 rounded-xl px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-medium text-zinc-200">{ex.exercise_name}</div>
                      <div dir="ltr" className="text-[11px] text-zinc-400 tabular-nums text-right">
                        {ex.sets} × {ex.reps} @ {ex.weight}{ex.weight_unit}
                        {ex.rpe ? ` • RPE ${ex.rpe}` : ""}
                      </div>
                    </div>
                    {confirmDeleteExerciseId === ex.id ? (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button type="button" onClick={() => removeExercise(ex.id)}
                          className="min-h-11 px-3 rounded-xl bg-rose-600 text-white text-[11px] font-bold">حذف قطعی؟</button>
                        <button type="button" onClick={() => setConfirmDeleteExerciseId(null)}
                          className="min-h-11 px-3 rounded-xl bg-zinc-800 text-zinc-200 text-[11px] font-bold">انصراف</button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button type="button" onClick={() => startEditExercise(ex)} aria-label={`ویرایش ${ex.exercise_name}`}
                          className="min-w-11 min-h-11 px-2 rounded-xl bg-indigo-600/20 border border-indigo-500/40 text-indigo-200 inline-flex items-center justify-center gap-1 text-[11px] font-semibold">
                          <Pencil className="w-4 h-4" /> ویرایش
                        </button>
                        <button type="button" onClick={() => setConfirmDeleteExerciseId(ex.id)} aria-label={`حذف ${ex.exercise_name}`}
                          className="min-w-11 min-h-11 px-2 rounded-xl bg-rose-600/15 border border-rose-500/40 text-rose-300 inline-flex items-center justify-center gap-1 text-[11px] font-semibold">
                          <Trash2 className="w-4 h-4" /> حذف
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card p-4 space-y-3">
            <SectionTitle>چک‌این بعد تمرین و ثبت خروج</SectionTitle>
            <ScorePicker label="انرژی بعد تمرین" value={postEnergy} onChange={setPostEnergy} color="emerald" />
            <ScorePicker label="پمپ / کیفیت تمرین" value={postPump} onChange={setPostPump} color="indigo" />
            <ScorePicker label="خستگی / کوفتگی" value={postSoreness} onChange={setPostSoreness} color="amber" />
            <label className="block text-[11px] text-zinc-400">احساس بعد تمرین
              <input className="input-base mt-1 min-h-11" placeholder="اختیاری" value={postMood} onChange={(e) => setPostMood(e.target.value)} />
            </label>
            <SubmitButton variant="secondary" loading={saving} onClick={endSession}>
              پایان تمرین و ثبت خروج
            </SubmitButton>
          </div>
        </>
      )}

      <div className="card p-4 space-y-3"><SectionTitle>آب، مکمل و قرص امروز</SectionTitle>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className="min-h-11 px-3.5 rounded-xl bg-sky-600 text-white text-xs font-medium"
            onClick={() => addWellness("water", "آب")}>
            💧 +۱ لیوان آب ({wellness.filter(w => w.kind === "water").length}/{waterGoal})
          </button>
          {(lists.supplement ?? []).map((x) => (
            <button key={x.id} type="button" className="min-h-11 px-3.5 rounded-xl border border-zinc-800 text-xs"
              onClick={() => addWellness("supplement", x.value)}>+ {x.label || x.value}</button>
          ))}
          {(lists.pill ?? []).map((x) => (
            <button key={x.id} type="button" className="min-h-11 px-3.5 rounded-xl border border-zinc-800 text-xs"
              onClick={() => addWellness("pill", x.value)}>💊 {x.label || x.value}</button>
          ))}
        </div>
        {wellness.length > 0 && (
          <div className="text-xs text-zinc-400 leading-6">
            {wellness.map(w => w.timestamp ? `${w.name} (${formatTime(w.timestamp)})` : w.name).join(" • ")}
          </div>
        )}
      </div>

      <div className="space-y-2">
        <SectionTitle>جلسات اخیر ({history.length})</SectionTitle>
        {historyErr && (
          <div className="glass p-3.5 text-xs text-rose-200 flex items-center justify-between gap-2">
            <span>{historyErr}</span>
            <button type="button" className="min-h-11 px-4 rounded-xl bg-rose-600 text-white font-bold shrink-0" onClick={load}>تلاش دوباره</button>
          </div>
        )}
        {history.length === 0 && !historyErr ? (
          <div className="card p-6 text-center text-xs text-zinc-400">هنوز جلسه تمرینی ثبت نشده است.</div>
        ) : (
          <>
            {history.map((s) => {
              const mins =
                s.check_out_time
                  ? Math.round((new Date(s.check_out_time).getTime() - new Date(s.check_in_time).getTime()) / 60000)
                  : null;
              return (
                <div key={s.id} className={`card p-3 space-y-2 text-xs ${highlightId === s.id ? "ring-2 ring-emerald-500/60" : ""}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-semibold text-zinc-200">{s.workout_type}</div>
                      <div className="text-zinc-400 mt-0.5 tabular-nums">
                        {dtLabel(s.check_in_time)}
                        {s.check_out_time ? ` تا ${formatTime(s.check_out_time)}` : ""} • {dateOnlyLabel(s.local_date)}
                      </div>
                      <div className="text-zinc-400 mt-0.5 tabular-nums">
                        {mins ? formatDuration(mins) : "—"} • {s.exercise_count ?? 0} حرکت • حجم: {formatNum(s.total_volume_kg ?? 0, 0)} kg
                      </div>
                    </div>
                    <div className="text-left text-[11px] text-zinc-400 tabular-nums shrink-0">
                      انرژی {s.pre_energy ?? "—"} ← {s.post_energy ?? "—"}
                    </div>
                  </div>
                  <div className="flex gap-1.5">
                    <button type="button" onClick={() => startEditSession(s)}
                      className="flex-1 min-h-11 rounded-xl bg-indigo-600/20 border border-indigo-500/40 text-indigo-200 text-[11px] font-semibold inline-flex items-center justify-center gap-1">
                      <Pencil className="w-4 h-4" /> ویرایش جلسه
                    </button>
                    <button type="button" onClick={() => removeSession(s)} aria-label={`حذف جلسه ${s.workout_type}`}
                      className="flex-1 min-h-11 rounded-xl bg-rose-600/15 border border-rose-500/40 text-rose-300 text-[11px] font-semibold inline-flex items-center justify-center gap-1">
                      <Trash2 className="w-4 h-4" /> حذف (با بازگردانی)
                    </button>
                  </div>
                </div>
              );
            })}
            {hasMoreHistory && (
              <button type="button" onClick={loadMoreHistory} disabled={loadingMore}
                className="w-full min-h-11 rounded-xl border border-zinc-700 text-xs font-bold text-zinc-200 disabled:opacity-50">
                {loadingMore ? "در حال بارگذاری..." : "نمایش جلسات قدیمی‌تر"}
              </button>
            )}
          </>
        )}
      </div>

      {/* Edit finished session */}
      <BottomSheet
        open={Boolean(editingSession)}
        title={`ویرایش جلسه تمرین${editingSession ? ` • ${dtLabel(editingSession.check_in_time)}` : ""}`}
        onClose={() => setEditingSession(null)}
      >
        <label className="block text-[11px] text-zinc-400">نوع تمرین
          <input className="input-base mt-1 min-h-11" value={editType} onChange={(e) => setEditType(e.target.value)} />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-[11px] text-zinc-400">ورود
            <input dir="ltr" type="datetime-local" className="input-base mt-1 min-h-11 tabular-nums"
              value={editCheckIn} onChange={(e) => setEditCheckIn(e.target.value)} />
          </label>
          <label className="text-[11px] text-zinc-400">خروج
            <input dir="ltr" type="datetime-local" className="input-base mt-1 min-h-11 tabular-nums"
              value={editCheckOut} onChange={(e) => setEditCheckOut(e.target.value)} />
          </label>
        </div>
        <ScorePicker label="انرژی قبل تمرین" value={editPreEnergy} onChange={setEditPreEnergy} color="rose" />
        <ScorePicker label="استرس قبل تمرین" value={editPreStress} onChange={setEditPreStress} color="amber" />
        <ScorePicker label="انرژی بعد تمرین" value={editPostEnergy} onChange={setEditPostEnergy} color="emerald" />
        <ScorePicker label="پمپ / کیفیت تمرین" value={editPostPump} onChange={setEditPostPump} color="indigo" />
        <ScorePicker label="خستگی / کوفتگی" value={editPostSoreness} onChange={setEditPostSoreness} color="amber" />
        <label className="block text-[11px] text-zinc-400">حال و هوای قبل تمرین
          <input className="input-base mt-1 min-h-11" value={editPreMood} onChange={(e) => setEditPreMood(e.target.value)} />
        </label>
        <label className="block text-[11px] text-zinc-400">احساس بعد تمرین
          <input className="input-base mt-1 min-h-11" value={editPostMood} onChange={(e) => setEditPostMood(e.target.value)} />
        </label>
        <label className="block text-[11px] text-zinc-400">یادداشت
          <textarea className="input-base mt-1 min-h-14" value={editNote} onChange={(e) => setEditNote(e.target.value)} />
        </label>
        <SubmitButton loading={saving} onClick={submitEditSession}>ذخیره ویرایش جلسه</SubmitButton>
      </BottomSheet>
    </div>
  );
}
