import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play, Plus, Square, Timer, Trash2 } from "lucide-react";
import { api, wasQueued } from "../lib/api";
import { formatDateDayMonth, formatDuration, formatNum, toLocalDateString } from "../lib/format";
import { normalizeNumericText, optionalNumber, requiredNumber } from "../lib/numbers";
import { arr, lastNDates, sum, tryGet } from "../lib/phase13";
import { haptic } from "../lib/telegram";
import type { WorkoutExercise, WorkoutSession } from "../types";
import { BarChart } from "./charts";
import type { Toast } from "./healthPanels";
import { Field, SectionTitle, SubmitButton, SuggestionInput } from "./ui";

export interface ActivityLog { id: number; title: string; category?: string; duration_minutes: number | null; note?: string; timestamp?: string; local_date?: string }
export const ACTIVITY_CATEGORIES = ["مطالعه", "ترید", "پژوهش", "برنامه‌نویسی", "ورزش", "خانواده/دوستان", "استراحت", "سایر"];

/** Phase 17: default titles for typing suggestions. Phase 16 removed the
 *  ready-made chip walls above/below the timer (as asked) but the typing
 *  suggestions were bound only to the user's custom preset list, which is
 *  empty until he fills it — so effectively all three modes were gone.
 *  Suggestions now merge these defaults + his custom presets + titles he
 *  actually logged before; they still appear only while typing. */
export const DEFAULT_ACTIVITY_TITLES = [
  "مطالعه فیزیولوژی", "مطالعه آناتومی", "مطالعه بیوشیمی", "زبان تخصصی",
  "تحلیل ترید", "تمرین ترید", "پژوهش", "برنامه‌نویسی", "باشگاه",
  "دوره شریفی زارچی", "استراحت", "خانواده/دوستان",
];

export function mergeActivitySuggestions(
  custom: { value: string; label?: string }[],
  pastTitles: string[],
): { value: string; label?: string }[] {
  const seen = new Set<string>();
  const out: { value: string; label?: string }[] = [];
  const push = (value: string, label?: string) => {
    const key = value.trim().toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(label ? { value, label } : { value });
  };
  // His own presets and history first, defaults fill the rest.
  custom.forEach((x) => push(x.value, x.label));
  pastTitles.forEach((t) => push(t));
  DEFAULT_ACTIVITY_TITLES.forEach((t) => push(t));
  return out;
}

const TIMER_KEY = "mylife-activity-timer-v1";
interface TimerState { title: string; category: string; startedAt: number; accumulatedSec: number; running: boolean }
const readTimer = (): TimerState | null => {
  try { const r = JSON.parse(localStorage.getItem(TIMER_KEY) || "null"); return r && r.title ? r : null; } catch { return null; }
};

/** Activity timer + weekly-by-category + habit streak. */
export function ActivityPanel({ activities, suggestions, onToast, onChanged }: {
  activities: ActivityLog[]; suggestions: { value: string; label?: string }[]; onToast: Toast; onChanged: () => void;
}) {
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("");
  const [timer, setTimer] = useState<TimerState | null>(() => readTimer());
  const [now, setNow] = useState(Date.now());
  const [saving, setSaving] = useState(false);
  const [weekActs, setWeekActs] = useState<ActivityLog[]>(activities);

  useEffect(() => { setWeekActs((p) => (activities.length >= p.length ? activities : p)); }, [activities]);
  useEffect(() => {
    tryGet<{ ok: true; items: ActivityLog[] }>("/api/activity?days=30").then((r) => {
      if (r?.items?.length) setWeekActs(r.items);
    });
  }, []);
  useEffect(() => {
    if (!timer?.running) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [timer?.running]);
  const persist = (t: TimerState | null) => {
    setTimer(t);
    try { t ? localStorage.setItem(TIMER_KEY, JSON.stringify(t)) : localStorage.removeItem(TIMER_KEY); } catch {}
  };
  const elapsedSec = timer ? timer.accumulatedSec + (timer.running ? Math.floor((now - timer.startedAt) / 1000) : 0) : 0;
  const clock = `${String(Math.floor(elapsedSec / 3600)).padStart(2, "0")}:${String(Math.floor((elapsedSec % 3600) / 60)).padStart(2, "0")}:${String(elapsedSec % 60).padStart(2, "0")}`;

  function startWith(name: string) {
    if (!name.trim()) return onToast("نام فعالیت را وارد کن", true);
    persist({ title: name.trim(), category, startedAt: Date.now(), accumulatedSec: 0, running: true });
    setNow(Date.now()); haptic("select");
  }
  function start() { startWith(title); }
  async function finish() {
    if (!timer) return;
    const mins = Math.max(1, Math.round(elapsedSec / 60));
    setSaving(true);
    try {
      const res = await api.post("/api/activity", {
        title: timer.title, duration_minutes: mins,
        ...(timer.category ? { category: timer.category } : {}),
        note: timer.category ? `دسته: ${timer.category}` : "",
      });
      haptic("success"); persist(null); setTitle("");
      onToast(wasQueued(res) ? "آفلاین ذخیره شد" : `فعالیت ${formatDuration(mins)} ثبت شد`);
      onChanged();
    } catch (e) { onToast(e instanceof Error ? e.message : "خطا در ثبت فعالیت", true); }
    finally { setSaving(false); }
  }

  const weekly = useMemo(() => {
    const days = lastNDates(7);
    const inWeek = weekActs.filter((a) => days.includes(a.local_date || (a.timestamp ? toLocalDateString(a.timestamp) : "")));
    const byCat = new Map<string, number>();
    for (const a of inWeek) {
      const cat = a.category || /دسته:\s*([^•]+)/.exec(a.note || "")?.[1]?.trim() || "بدون دسته";
      byCat.set(cat, (byCat.get(cat) ?? 0) + (a.duration_minutes ?? 0));
    }
    const perDay = days.map((d) => sum(inWeek.filter((a) => (a.local_date || (a.timestamp ? toLocalDateString(a.timestamp) : "")) === d).map((a) => a.duration_minutes ?? 0)));
    // Habit streak: consecutive days (ending today/yesterday) with any activity.
    const activeDays = new Set(weekActs.map((a) => a.local_date || (a.timestamp ? toLocalDateString(a.timestamp) : "")));
    let streak = 0; const cursor = new Date(`${toLocalDateString()}T12:00:00Z`);
    if (!activeDays.has(cursor.toISOString().slice(0, 10))) cursor.setUTCDate(cursor.getUTCDate() - 1);
    while (activeDays.has(cursor.toISOString().slice(0, 10))) { streak++; cursor.setUTCDate(cursor.getUTCDate() - 1); }
    return { byCat: [...byCat.entries()].sort((a, b) => b[1] - a[1]), perDay, days, streak, total: sum(perDay) };
  }, [weekActs]);

  return (
    <div className="card p-4 space-y-3">
      <SectionTitle><span className="inline-flex items-center gap-1.5"><Timer className="w-4 h-4 text-indigo-300" /> تایمر فعالیت و عادت</span></SectionTitle>
      {timer ? (
        <div className="glass-row rounded-2xl p-3 space-y-2 text-center">
          <div className="text-sm font-semibold">{timer.title}{timer.category ? <span className="text-zinc-400 text-xs"> • {timer.category}</span> : null}</div>
          <div dir="ltr" className="text-3xl font-extrabold tabular-nums">{clock}</div>
          <div className="flex gap-2">
            {timer.running ? (
              <button type="button" onClick={() => persist({ ...timer, accumulatedSec: elapsedSec, running: false })}
                className="flex-1 min-h-11 rounded-xl border border-amber-500/50 text-amber-200 text-xs font-bold inline-flex items-center justify-center gap-1"><Pause className="w-4 h-4" /> مکث</button>
            ) : (
              <button type="button" onClick={() => { persist({ ...timer, startedAt: Date.now(), running: true }); setNow(Date.now()); }}
                className="flex-1 min-h-11 rounded-xl border border-emerald-500/50 text-emerald-200 text-xs font-bold inline-flex items-center justify-center gap-1"><Play className="w-4 h-4" /> ادامه</button>
            )}
            <button type="button" disabled={saving} onClick={finish}
              className="flex-1 min-h-11 rounded-xl bg-indigo-600 text-white text-xs font-bold inline-flex items-center justify-center gap-1 disabled:opacity-50"><Square className="w-4 h-4" /> پایان و ثبت</button>
            <button type="button" aria-label="لغو تایمر" onClick={() => persist(null)}
              className="min-w-11 min-h-11 rounded-xl border border-rose-500/50 text-rose-200 grid place-items-center"><Trash2 className="w-4 h-4" /></button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <Field label="فعالیت"><SuggestionInput ariaLabel="فعالیت تایمر" placeholder="تایپ کن؛ پیشنهادها هنگام تایپ می‌آیند" onlyWhileTyping value={title} onChange={setTitle}
            suggestions={mergeActivitySuggestions(suggestions, weekActs.map((a) => a.title))} /></Field>
          <Field label="دسته (اختیاری)"><SuggestionInput ariaLabel="دسته فعالیت" placeholder="تایپ کن؛ مثلاً مطالعه" onlyWhileTyping value={category} onChange={setCategory}
            suggestions={ACTIVITY_CATEGORIES.map((c) => ({ value: c }))} /></Field>
          <SubmitButton disabled={!title.trim()} onClick={start}><span className="inline-flex items-center justify-center gap-1"><Play className="w-4 h-4" /> شروع تایمر</span></SubmitButton>
        </div>
      )}
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="glass-row rounded-2xl p-2.5"><div className="text-[11px] text-zinc-400">مجموع ۷ روز</div><div className="text-sm font-bold tabular-nums">{formatDuration(weekly.total)}</div></div>
        <div className="glass-row rounded-2xl p-2.5"><div className="text-[11px] text-zinc-400">رشته عادت</div><div className="text-sm font-bold tabular-nums">{weekly.streak} روز 🔥</div></div>
        <div className="glass-row rounded-2xl p-2.5"><div className="text-[11px] text-zinc-400">میانگین روزانه</div><div className="text-sm font-bold tabular-nums">{formatDuration(Math.round(weekly.total / 7))}</div></div>
      </div>
      <BarChart points={weekly.days.map((d, i) => ({ label: formatDateDayMonth(d), value: weekly.perDay[i] ?? 0 }))} format={(v) => `${v}د`} />
      {weekly.byCat.length > 0 && (
        <div className="space-y-1">
          <div className="text-[11px] font-semibold text-zinc-400">دسته‌های هفته</div>
          {weekly.byCat.map(([cat, mins]) => (
            <div key={cat} className="flex items-center gap-2 text-xs">
              <span className="w-24 shrink-0 truncate">{cat}</span>
              <span className="progress flex-1"><i style={{ width: `${weekly.total ? (mins / weekly.total) * 100 : 0}%` }} /></span>
              <span className="tabular-nums text-zinc-300">{formatDuration(mins)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Gym: last-time, set-by-set entry, PR/e1RM, rest timer, muscle volume.
 * V1.2.3 declutter sections:
 *  - "session": set-by-set entry + rest timer only (inside the active session)
 *  - "reports": last-time/PR/e1RM records + muscle-volume chart (folded reports)
 *  - "all" (default): everything, as before.
 */
export function GymInsights({ active, exercises, history, lists, onToast, onChanged, section = "all" }: {
  active: WorkoutSession | null; exercises: WorkoutExercise[]; history: WorkoutSession[];
  lists: Record<string, { id: number; value: string; label?: string }[]>; onToast: Toast; onChanged: () => void;
  section?: "session" | "reports" | "all";
}) {
  const showSets = section !== "reports";
  const showRecords = section !== "session";
  const [past, setPast] = useState<WorkoutExercise[]>([]);
  const [name, setName] = useState("");
  const [rows, setRows] = useState<{ reps: string; weight: string; rpe: string }[]>([{ reps: "", weight: "", rpe: "" }]);
  const [saving, setSaving] = useState(false);
  const [restSec, setRestSec] = useState<number | null>(null);
  const [restLeft, setRestLeft] = useState(0);
  const restRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    // Optional exercise-history endpoint; fallback = current session only.
    tryGet<{ ok: true; items: WorkoutExercise[] }>("/api/workouts/exercises?limit=200").then((r) => {
      if (r?.items?.length) setPast(r.items);
    });
  }, []);
  useEffect(() => () => window.clearInterval(restRef.current), []);

  const all = useMemo(() => {
    const seen = new Set<number>(); const out: WorkoutExercise[] = [];
    for (const e of [...exercises, ...past]) if (!seen.has(e.id)) { seen.add(e.id); out.push(e); }
    return out;
  }, [exercises, past]);
  const e1rm = (w: number, reps: number) => (reps > 0 ? w * (1 + reps / 30) : w);
  const forName = name.trim() ? all.filter((e) => e.exercise_name.trim().toLowerCase() === name.trim().toLowerCase()) : [];
  const lastTime = forName.filter((e) => !active || e.session_id !== active.id).at(-1) ?? forName.at(-1);
  const pr = forName.length ? Math.max(...forName.map((e) => e.weight)) : null;
  const bestE1rm = forName.length ? Math.max(...forName.map((e) => e1rm(e.weight, e.reps))) : null;

  const muscleVolume = useMemo(() => {
    // Prefer exercise->split mapping from lists; fallback workout_type volume.
    const splitOf = new Map<string, string>();
    for (const [kind, label] of [["exercise_push", "Push"], ["exercise_pull", "Pull"], ["exercise_legs", "Legs"]] as const)
      for (const x of arr<{ value: string }>(lists[kind])) splitOf.set(x.value.trim().toLowerCase(), label);
    const by = new Map<string, number>();
    if (all.length) {
      for (const e of all) {
        const g = splitOf.get(e.exercise_name.trim().toLowerCase()) ?? "نامشخص";
        by.set(g, (by.get(g) ?? 0) + e.sets * e.reps * e.weight);
      }
    } else {
      for (const s of history) by.set(s.workout_type, (by.get(s.workout_type) ?? 0) + (s.total_volume_kg ?? 0));
    }
    return [...by.entries()].sort((a, b) => b[1] - a[1]);
  }, [all, history, lists]);
  const maxVol = Math.max(1, ...muscleVolume.map(([, v]) => v));

  function startRest(sec: number) {
    window.clearInterval(restRef.current);
    setRestSec(sec); setRestLeft(sec);
    restRef.current = window.setInterval(() => {
      setRestLeft((p) => {
        if (p <= 1) { window.clearInterval(restRef.current); haptic("success"); onToast("استراحت تمام شد؛ ست بعدی 💪"); return 0; }
        return p - 1;
      });
    }, 1000);
  }

  async function submitSets() {
    if (!active) return onToast("اول جلسه تمرین را شروع کن", true);
    if (!name.trim()) return onToast("نام حرکت را وارد کن", true);
    const parsed: { reps: number; weight: number; rpe: number | null }[] = [];
    for (let i = 0; i < rows.length; i++) {
      const reps = requiredNumber(rows[i]!.reps, `تکرار ست ${i + 1}`, { min: 1, integer: true });
      const weight = requiredNumber(rows[i]!.weight, `وزنه ست ${i + 1}`, { min: 0 });
      const rpe = optionalNumber(rows[i]!.rpe, `RPE ست ${i + 1}`, { min: 1, max: 10 });
      if (!reps.ok) return onToast(reps.error, true);
      if (!weight.ok) return onToast(weight.error, true);
      if (!rpe.ok) return onToast(rpe.error, true);
      parsed.push({ reps: reps.value!, weight: weight.value!, rpe: rpe.value });
    }
    setSaving(true);
    try {
      for (const s of parsed)
        await api.post("/api/workout/exercise", { session_id: active.id, exercise_name: name.trim(), sets: 1, reps: s.reps, weight: s.weight, rpe: s.rpe });
      haptic("success"); onToast(`${parsed.length} ست «${name.trim()}» ثبت شد`);
      setRows([{ reps: "", weight: "", rpe: "" }]); onChanged();
    } catch (e) { onToast(e instanceof Error ? e.message : "خطا در ثبت ست‌ها", true); }
    finally { setSaving(false); }
  }

  const suggestions = ["exercise_push", "exercise_pull", "exercise_legs"]
    .flatMap((k) => (lists[k] ?? []).map((x) => ({ value: x.value, label: x.label })));
  return (
    <div className="card p-4 space-y-3">
      <SectionTitle>{section === "reports" ? "رکوردها و حجم عضلانی" : section === "session" ? "ست‌به‌ست و تایمر استراحت" : "ست‌به‌ست، رکورد و استراحت"}</SectionTitle>
      <Field label="حرکت"><SuggestionInput ariaLabel="حرکت ست‌به‌ست" placeholder="نام حرکت" value={name} onChange={setName} suggestions={suggestions} /></Field>
      {showRecords && name.trim() && (
        <div className="grid grid-cols-3 gap-2 text-center text-xs">
          <div className="glass-row rounded-2xl p-2.5"><div className="text-[11px] text-zinc-400">آخرین بار</div>
            <div dir="ltr" className="font-bold tabular-nums">{lastTime ? `${lastTime.sets}×${lastTime.reps} @ ${formatNum(lastTime.weight)}kg` : "—"}</div></div>
          <div className="glass-row rounded-2xl p-2.5"><div className="text-[11px] text-zinc-400">PR وزنه</div>
            <div dir="ltr" className="font-bold tabular-nums">{pr === null ? "—" : `${formatNum(pr)}kg`}</div></div>
          <div className="glass-row rounded-2xl p-2.5"><div className="text-[11px] text-zinc-400">بهترین e1RM</div>
            <div dir="ltr" className="font-bold tabular-nums">{bestE1rm === null ? "—" : `${formatNum(bestE1rm, 1)}kg`}</div></div>
        </div>
      )}
      {showRecords && name.trim() && !past.length && <p className="text-[11px] text-zinc-400">تاریخچه حرکت‌ها از سرور نیامد؛ رکورد فقط از جلسه فعلی حساب می‌شود.</p>}
      {showSets && (<>
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-[auto_1fr_1fr_1fr_auto] gap-1.5 items-end">
            <span className="text-xs text-zinc-400 pb-3">ست {i + 1}</span>
            <Field label="تکرار"><input dir="ltr" inputMode="numeric" className="input-base text-center tabular-nums" value={r.reps}
              onChange={(e) => setRows(rows.map((x, j) => j === i ? { ...x, reps: normalizeNumericText(e.target.value) } : x))} /></Field>
            <Field label="وزنه kg"><input dir="ltr" inputMode="decimal" className="input-base text-center tabular-nums" value={r.weight}
              onChange={(e) => setRows(rows.map((x, j) => j === i ? { ...x, weight: normalizeNumericText(e.target.value) } : x))} /></Field>
            <Field label="RPE"><input dir="ltr" inputMode="decimal" placeholder="اختیاری" className="input-base text-center tabular-nums" value={r.rpe}
              onChange={(e) => setRows(rows.map((x, j) => j === i ? { ...x, rpe: normalizeNumericText(e.target.value) } : x))} /></Field>
            <button type="button" aria-label={`حذف ست ${i + 1}`} disabled={rows.length === 1}
              onClick={() => setRows(rows.filter((_, j) => j !== i))}
              className="min-w-11 min-h-11 rounded-xl border border-rose-500/40 text-rose-200 grid place-items-center disabled:opacity-30"><Trash2 className="w-4 h-4" /></button>
          </div>
        ))}
        <button type="button" onClick={() => setRows([...rows, { ...rows[rows.length - 1]! }])}
          className="w-full min-h-11 rounded-xl border border-dashed border-zinc-600 text-xs font-semibold inline-flex items-center justify-center gap-1"><Plus className="w-4 h-4" /> ست بعدی (کپی قبلی)</button>
      </div>
      <SubmitButton loading={saving} disabled={!active || !name.trim()} onClick={submitSets}>
        {active ? "ثبت همه ست‌ها" : "برای ثبت ست، جلسه را شروع کن"}
      </SubmitButton>
      <div className="space-y-1.5 border-t border-zinc-800 pt-3">
        <div className="text-xs font-medium text-zinc-300">تایمر استراحت {restLeft > 0 && <span dir="ltr" className="tabular-nums font-bold text-indigo-200">{Math.floor(restLeft / 60)}:{String(restLeft % 60).padStart(2, "0")}</span>}</div>
        <div className="flex flex-wrap gap-1.5">
          {[60, 90, 120, 180].map((s) => (
            <button key={s} type="button" aria-pressed={restSec === s && restLeft > 0} onClick={() => startRest(s)}
              className={`min-h-11 px-3.5 rounded-xl text-xs font-semibold border ${restSec === s && restLeft > 0 ? "bg-indigo-600/30 border-indigo-400 text-indigo-100" : "border-zinc-700 text-zinc-200"}`}>{s} ثانیه</button>
          ))}
          {restLeft > 0 && <button type="button" onClick={() => { window.clearInterval(restRef.current); setRestLeft(0); }}
            className="min-h-11 px-3.5 rounded-xl border border-rose-500/50 text-rose-200 text-xs font-semibold">توقف استراحت</button>}
        </div>
      </div>
      </>)}
      {showRecords && muscleVolume.length > 0 && (
        <div className="space-y-1 border-t border-zinc-800 pt-3">
          <div className="text-[11px] font-semibold text-zinc-400">حجم عضلانی (ست×تکرار×وزنه)</div>
          {muscleVolume.map(([g, v]) => (
            <div key={g} className="flex items-center gap-2 text-xs">
              <span className="w-20 shrink-0 truncate">{g}</span>
              <span className="progress flex-1"><i style={{ width: `${(v / maxVol) * 100}%` }} /></span>
              <span dir="ltr" className="tabular-nums text-zinc-300">{formatNum(v, 0)}kg</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
