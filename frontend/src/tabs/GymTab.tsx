import React, { useCallback, useEffect, useState } from "react";
import { Plus, Trash2, Dumbbell } from "lucide-react";
import { api } from "../lib/api";
import { formatDuration, formatNum, formatTimeTehran } from "../lib/format";
import { haptic } from "../lib/telegram";
import { useFormDraft } from "../lib/draft";
import type { WorkoutExercise, WorkoutSession } from "../types";
import { ScorePicker, SectionTitle, SubmitButton } from "../components/ui";

export function GymTab({ onToast }: { onToast: (msg: string, err?: boolean) => void }) {
  const [active, setActive] = useState<WorkoutSession | null>(null);
  const [exercises, setExercises] = useState<WorkoutExercise[]>([]);
  const [history, setHistory] = useState<WorkoutSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Pre-workout check-in state
  const [workoutType, setWorkoutType] = useState("بالاتنه / Push");
  const [preEnergy, setPreEnergy] = useState(4);
  const [preStress, setPreStress] = useState(2);
  const [preMood, setPreMood] = useState("");
  const [preNote, setPreNote] = useState("");

  // Exercise entry state
  const [exName, setExName] = useState("");
  const [sets, setSets] = useState("3");
  const [reps, setReps] = useState("10");
  const [weight, setWeight] = useState("0");
  const [rpe, setRpe] = useState("");

  // Post-workout check-in state
  const [postEnergy, setPostEnergy] = useState(3);
  const [postPump, setPostPump] = useState(4);
  const [postSoreness, setPostSoreness] = useState(2);
  const [postMood, setPostMood] = useState("");

  // Phase 2 drafts for pre-workout, exercise entry, and post-workout forms.
  const clearPreDraft = useFormDraft(
    "gym-pre",
    { workoutType, preEnergy, preStress, preMood, preNote },
    preMood.trim() !== "" || preNote.trim() !== "" || workoutType !== "بالاتنه / Push",
    (d) => {
      if (typeof d.workoutType === "string") setWorkoutType(d.workoutType);
      if (typeof d.preEnergy === "number") setPreEnergy(d.preEnergy);
      if (typeof d.preStress === "number") setPreStress(d.preStress);
      if (typeof d.preMood === "string") setPreMood(d.preMood);
      if (typeof d.preNote === "string") setPreNote(d.preNote);
    }
  );
  const clearExerciseDraft = useFormDraft(
    "gym-exercise",
    { exName, sets, reps, weight, rpe },
    exName.trim() !== "",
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
    postMood.trim() !== "",
    (d) => {
      if (typeof d.postEnergy === "number") setPostEnergy(d.postEnergy);
      if (typeof d.postPump === "number") setPostPump(d.postPump);
      if (typeof d.postSoreness === "number") setPostSoreness(d.postSoreness);
      if (typeof d.postMood === "string") setPostMood(d.postMood);
    }
  );

  const load = useCallback(async () => {
    try {
      const [act, hist] = await Promise.all([
        api.get<{ ok: true; session: WorkoutSession | null; exercises: WorkoutExercise[] }>("/api/workout/active"),
        api.get<{ ok: true; items: WorkoutSession[] }>("/api/workouts?limit=10"),
      ]);
      setActive(act.session);
      setExercises(act.exercises);
      setHistory(hist.items.filter((s) => s.check_out_time !== null));
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در بارگذاری باشگاه", true);
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    load();
  }, [load]);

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
      onToast("ورود به باشگاه ثبت شد");
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در شروع جلسه", true);
    } finally {
      setSaving(false);
    }
  }

  async function addExercise(e: React.FormEvent) {
    e.preventDefault();
    if (!active || !exName.trim()) return;
    setSaving(true);
    try {
      await api.post("/api/workout/exercise", {
        session_id: active.id,
        exercise_name: exName.trim(),
        sets: Math.max(1, Number(sets) || 1),
        reps: Math.max(1, Number(reps) || 1),
        weight: Math.max(0, Number(weight) || 0),
        rpe: rpe ? Number(rpe) : null,
      });
      haptic("success");
      clearExerciseDraft();
      setExName("");
      setRpe("");
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در افزودن حرکت", true);
    } finally {
      setSaving(false);
    }
  }

  async function removeExercise(id: number) {
    try {
      await api.del(`/api/workout/exercise/${id}`);
      setExercises((prev) => prev.filter((x) => x.id !== id));
    } catch (err) {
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
      onToast("جلسه تمرین بسته شد");
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در پایان جلسه", true);
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <div className="card p-6 text-center text-xs text-zinc-500">در حال بررسی جلسه فعال...</div>;
  }

  return (
    <div className="space-y-4">
      {!active ? (
        <div className="card p-4 space-y-3.5">
          <SectionTitle>شروع جلسه باشگاه (چک‌این ورود)</SectionTitle>
          <input
            className="input-base"
            placeholder="نوع تمرین (مثلاً Push / پا / هوازی)"
            value={workoutType}
            onChange={(e) => setWorkoutType(e.target.value)}
          />
          <ScorePicker label="انرژی قبل تمرین" value={preEnergy} onChange={setPreEnergy} color="rose" />
          <ScorePicker label="استرس قبل تمرین" value={preStress} onChange={setPreStress} color="amber" />
          <input className="input-base" placeholder="حال و هوای قبل تمرین (اختیاری)" value={preMood} onChange={(e) => setPreMood(e.target.value)} />
          <input className="input-base" placeholder="یادداشت..." value={preNote} onChange={(e) => setPreNote(e.target.value)} />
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
                  {active.workout_type} • شروع: {formatTimeTehran(active.check_in_time)}
                </div>
              </div>
              <span className="text-[11px] bg-emerald-500/15 text-emerald-300 px-2 py-1 rounded-lg tabular-nums">
                {exercises.length} حرکت
              </span>
            </div>

            <form onSubmit={addExercise} className="space-y-2.5">
              <input
                className="input-base"
                placeholder="نام حرکت (مثلاً پرس سینه هالتر)"
                value={exName}
                onChange={(e) => setExName(e.target.value)}
              />
              <div className="grid grid-cols-4 gap-1.5">
                <label className="text-[10px] text-zinc-500 text-center">
                  ست
                  <input dir="ltr" inputMode="numeric" className="input-base text-center mt-0.5 tabular-nums" value={sets} onChange={(e) => setSets(e.target.value)} />
                </label>
                <label className="text-[10px] text-zinc-500 text-center">
                  تکرار
                  <input dir="ltr" inputMode="numeric" className="input-base text-center mt-0.5 tabular-nums" value={reps} onChange={(e) => setReps(e.target.value)} />
                </label>
                <label className="text-[10px] text-zinc-500 text-center">
                  وزنه (kg)
                  <input dir="ltr" inputMode="decimal" className="input-base text-center mt-0.5 tabular-nums" value={weight} onChange={(e) => setWeight(e.target.value)} />
                </label>
                <label className="text-[10px] text-zinc-500 text-center">
                  RPE
                  <input dir="ltr" inputMode="decimal" placeholder="1-10" className="input-base text-center mt-0.5 tabular-nums" value={rpe} onChange={(e) => setRpe(e.target.value)} />
                </label>
              </div>
              <SubmitButton type="submit" loading={saving} disabled={!exName.trim()}>
                <span className="inline-flex items-center gap-1 justify-center">
                  <Plus className="w-4 h-4" /> افزودن حرکت
                </span>
              </SubmitButton>
            </form>

            {exercises.length > 0 && (
              <div className="space-y-1.5 pt-2 border-t border-zinc-800">
                {exercises.map((ex) => (
                  <div key={ex.id} className="flex items-center justify-between bg-zinc-950/70 rounded-xl px-3 py-2 text-xs">
                    <div>
                      <div className="font-medium text-zinc-200">{ex.exercise_name}</div>
                      <div dir="ltr" className="text-[11px] text-zinc-400 tabular-nums text-right">
                        {ex.sets} × {ex.reps} @ {ex.weight}{ex.weight_unit}
                        {ex.rpe ? ` • RPE ${ex.rpe}` : ""}
                      </div>
                    </div>
                    <button type="button" onClick={() => removeExercise(ex.id)} className="text-zinc-500 hover:text-rose-400 p-1">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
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
            <input className="input-base" placeholder="احساس بعد تمرین..." value={postMood} onChange={(e) => setPostMood(e.target.value)} />
            <SubmitButton variant="secondary" loading={saving} onClick={endSession}>
              پایان تمرین و ثبت خروج
            </SubmitButton>
          </div>
        </>
      )}

      {history.length > 0 && (
        <div className="space-y-2">
          <SectionTitle>جلسات اخیر</SectionTitle>
          {history.map((s) => {
            const mins =
              s.check_out_time
                ? Math.round((new Date(s.check_out_time).getTime() - new Date(s.check_in_time).getTime()) / 60000)
                : null;
            return (
              <div key={s.id} className="card p-3 flex items-center justify-between text-xs">
                <div>
                  <div className="font-semibold text-zinc-200">{s.workout_type}</div>
                  <div className="text-zinc-400 mt-0.5 tabular-nums">
                    {s.local_date} • {mins ? formatDuration(mins) : "—"} • {s.exercise_count ?? 0} حرکت • حجم: {formatNum(s.total_volume_kg ?? 0, 0)} kg
                  </div>
                </div>
                <div className="text-left text-[11px] text-zinc-400 tabular-nums">
                  {s.pre_energy ?? "—"} ← {s.post_energy ?? "—"}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
