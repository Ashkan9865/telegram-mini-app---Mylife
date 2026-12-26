import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Circle, Plus, Trash2, Clock, Repeat, Pencil, X } from "lucide-react";
import { api, wasQueued } from "../lib/api";
import { datetimeLocalValue, formatDateShort, formatDuration, formatMoney, formatTime, fromDatetimeLocal, toLocalDateString } from "../lib/format";
import { haptic } from "../lib/telegram";
import { useFormDraft } from "../lib/draft";
import type { DailyTask, TaskCategory, TaskPriority, TaskRecurrence, TodaySummary } from "../types";
import { DraftIndicator, EmptyState, ErrorCard, Field, SectionTitle, Skeleton, SubmitButton, SuggestionInput } from "../components/ui";
import { SectionSettings } from "../components/SectionSettings";

type Toast = (msg: string, err?: boolean, undo?: () => void) => void;

interface Activity {
  id: number;
  title: string;
  category?: string;
  duration_minutes: number | null;
  note?: string;
  timestamp?: string;
  local_date?: string;
}

const PRIORITY_STYLE: Record<TaskPriority, { label: string; cls: string }> = {
  critical: { label: "بحرانی", cls: "bg-rose-500/20 text-rose-200 border-rose-500/40" },
  high: { label: "بالا", cls: "bg-amber-500/20 text-amber-200 border-amber-500/40" },
  medium: { label: "متوسط", cls: "bg-indigo-500/20 text-indigo-200 border-indigo-500/40" },
  low: { label: "کم", cls: "bg-zinc-700/40 text-zinc-200 border-zinc-600" },
};

const CATEGORY_LABEL: Record<TaskCategory, string> = {
  trading: "ترید",
  health: "سلامتی",
  work: "کار",
  finance: "مالی",
  learning: "یادگیری",
  personal: "شخصی",
};

interface CardState { loading: boolean; error: string }
const initialCard: CardState = { loading: true, error: "" };

export function TodayTab({ onToast }: { onToast: Toast }) {
  const [summary, setSummary] = useState<TodaySummary | null>(null);
  const [tasks, setTasks] = useState<DailyTask[]>([]);
  const [lists, setLists] = useState<Record<string, any[]>>({});
  const [activities, setActivities] = useState<Activity[]>([]);
  // هر کارت وضعیت خودش را دارد؛ خرابی یک درخواست بقیه را نمی‌خواباند.
  const [summaryState, setSummaryState] = useState<CardState>(initialCard);
  const [tasksState, setTasksState] = useState<CardState>(initialCard);
  const [activityState, setActivityState] = useState<CardState>(initialCard);
  const [submitting, setSubmitting] = useState(false);
  const [actSaving, setActSaving] = useState(false);

  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("high");
  const [category, setCategory] = useState<TaskCategory>("trading");
  const [recurrence, setRecurrence] = useState<TaskRecurrence>("none");
  const [dueTime, setDueTime] = useState("");
  const [editingTask, setEditingTask] = useState<DailyTask | null>(null);

  const [actTitle, setActTitle] = useState("");
  const [actMins, setActMins] = useState("25");
  const [actNote, setActNote] = useState("");
  const [actTime, setActTime] = useState(""); // «زمان دیگر» برای ثبت گذشته
  const [editingActivity, setEditingActivity] = useState<Activity | null>(null);

  const taskDraft = useFormDraft(
    "today-task",
    { title, priority, category, recurrence, dueTime },
    title.trim() !== "",
    (d) => {
      if (typeof d.title === "string") setTitle(d.title);
      if (typeof d.priority === "string") setPriority(d.priority as TaskPriority);
      if (typeof d.category === "string") setCategory(d.category as TaskCategory);
      if (typeof d.recurrence === "string") setRecurrence(d.recurrence as TaskRecurrence);
      if (typeof d.dueTime === "string") setDueTime(d.dueTime);
    },
    { paused: editingTask !== null }
  );

  const activityDraft = useFormDraft(
    "today-activity",
    { actTitle, actMins, actNote, actTime },
    actTitle.trim() !== "" || actNote.trim() !== "" || actTime !== "",
    (d) => {
      if (typeof d.actTitle === "string") setActTitle(d.actTitle);
      if (typeof d.actMins === "string") setActMins(d.actMins);
      if (typeof d.actNote === "string") setActNote(d.actNote);
      if (typeof d.actTime === "string") setActTime(d.actTime);
    },
    { paused: editingActivity !== null }
  );

  const loadSummary = useCallback(async () => {
    setSummaryState({ loading: true, error: "" });
    try {
      setSummary(await api.get<TodaySummary & { ok: true }>("/api/summary"));
      setSummaryState({ loading: false, error: "" });
    } catch (err) {
      setSummaryState({ loading: false, error: err instanceof Error ? err.message : "خطا در بارگذاری خلاصه امروز" });
    }
  }, []);

  const loadTasks = useCallback(async () => {
    setTasksState({ loading: true, error: "" });
    try {
      const t = await api.get<{ ok: true; items: DailyTask[] }>("/api/tasks");
      setTasks(t.items);
      setTasksState({ loading: false, error: "" });
    } catch (err) {
      setTasksState({ loading: false, error: err instanceof Error ? err.message : "خطا در بارگذاری تسک‌ها" });
    }
  }, []);

  const loadActivity = useCallback(async () => {
    setActivityState({ loading: true, error: "" });
    try {
      const [li, ac] = await Promise.allSettled([
        api.getCached<any>("/api/lists", 60000),
        api.get<{ ok: true; items: Activity[] }>("/api/activity"),
      ]);
      if (li.status === "fulfilled") setLists(li.value.lists ?? {});
      if (ac.status === "fulfilled") {
        setActivities(ac.value.items);
        setActivityState({ loading: false, error: "" });
      } else {
        setActivityState({ loading: false, error: ac.reason instanceof Error ? ac.reason.message : "خطا در بارگذاری فعالیت‌ها" });
      }
    } catch (err) {
      setActivityState({ loading: false, error: err instanceof Error ? err.message : "خطا در بارگذاری فعالیت‌ها" });
    }
  }, []);

  useEffect(() => {
    void Promise.allSettled([loadSummary(), loadTasks(), loadActivity()]);
  }, [loadSummary, loadTasks, loadActivity]);

  async function addTask(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setSubmitting(true);
    try {
      const payload = {
        title: title.trim(),
        priority,
        category,
        recurrence,
        due_time: dueTime || null,
      };
      if (editingTask) {
        await api.patch(`/api/tasks/${editingTask.id}`, payload);
        haptic("success");
        setEditingTask(null);
        setTitle("");
        setDueTime("");
        onToast("تسک ویرایش شد");
      } else {
        const res = await api.post("/api/tasks", payload);
        haptic("success");
        taskDraft();
        setTitle("");
        setDueTime("");
        onToast(wasQueued(res) ? "آفلاین ذخیره شد؛ در انتظار ارسال می‌ماند" : "تسک ثبت شد");
      }
      await Promise.allSettled([loadTasks(), loadSummary()]);
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت تسک", true);
    } finally {
      setSubmitting(false);
    }
  }

  function startEditTask(task: DailyTask) {
    setEditingTask(task);
    setTitle(task.title);
    setPriority(task.priority);
    setCategory(task.category);
    setRecurrence(task.recurrence);
    setDueTime(task.due_time ?? "");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function toggleTask(task: DailyTask) {
    haptic("select");
    const next = task.is_done === 0;
    setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, is_done: next ? 1 : 0 } : t)));
    try {
      await api.patch(`/api/tasks/${task.id}`, { is_done: next });
      void loadSummary();
    } catch (err) {
      setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, is_done: task.is_done } : t)));
      onToast(err instanceof Error ? err.message : "خطا در بروزرسانی", true);
    }
  }

  async function removeTask(id: number) {
    const removed = tasks.find((t) => t.id === id);
    setTasks((prev) => prev.filter((t) => t.id !== id));
    try {
      await api.del(`/api/tasks/${id}`);
      haptic("light");
      onToast("تسک حذف شد", false, () => {
        void api.post(`/api/restore/tasks/${id}`).then(() => loadTasks())
          .catch((e) => onToast(e instanceof Error ? e.message : "بازگردانی نشد", true));
      });
      void loadSummary();
    } catch (err) {
      if (removed) setTasks((prev) => [removed, ...prev]);
      onToast(err instanceof Error ? err.message : "خطا در حذف", true);
    }
  }

  async function submitActivity() {
    if (!actTitle.trim()) return;
    setActSaving(true);
    const iso = actTime ? fromDatetimeLocal(actTime) : null;
    const payload = {
      title: actTitle.trim(),
      duration_minutes: actMins === "" ? null : Number(actMins),
      note: actNote.trim(),
      ...(iso ? { timestamp: iso, local_date: toLocalDateString(iso) } : {}),
    };
    try {
      const res = editingActivity
        ? await api.patch(`/api/activity/${editingActivity.id}`, payload)
        : await api.post("/api/activity", payload);
      haptic("success");
      activityDraft();
      setActTitle(""); setActNote(""); setActTime("");
      const wasEditing = editingActivity !== null;
      setEditingActivity(null);
      onToast(wasQueued(res) ? "آفلاین ذخیره شد؛ در انتظار ارسال می‌ماند" : wasEditing ? "ویرایش فعالیت ذخیره شد" : "فعالیت ثبت شد");
      await loadActivity();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت فعالیت", true);
    } finally {
      setActSaving(false);
    }
  }

  function editActivity(a: Activity) {
    setEditingActivity(a);
    setActTitle(a.title);
    setActMins(a.duration_minutes == null ? "" : String(a.duration_minutes));
    setActNote(a.note ?? "");
    setActTime(a.timestamp ? datetimeLocalValue(a.timestamp) : "");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function deleteActivity(a: Activity) {
    setActivities((prev) => prev.filter((x) => x.id !== a.id));
    try {
      await api.del(`/api/activity/${a.id}`);
      haptic("light");
      onToast("فعالیت حذف شد", false, () => {
        void api.post(`/api/restore/activity/${a.id}`).then(() => loadActivity())
          .catch((e) => onToast(e instanceof Error ? e.message : "بازگردانی نشد", true));
      });
    } catch (err) {
      setActivities((prev) => [a, ...prev]);
      onToast(err instanceof Error ? err.message : "خطا در حذف فعالیت", true);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-extrabold">☀️ امروز</h2>
        <SectionSettings title="امروز" onToast={onToast}
          onChanged={() => { void Promise.allSettled([loadActivity(), loadSummary()]); }}
          groups={[{ title: "پیش‌تنظیم فعالیت روز", source: "app", kind: "activity_preset" }, { title: "قرص‌ها", source: "app", kind: "pill" }]}
          defaults={[{ key: "timezone", label: "منطقه زمانی", type: "timezone" }]} />
      </div>

      {/* KPI strip */}
      {summaryState.loading && !summary ? <Skeleton rows={1} />
        : summaryState.error && !summary ? <ErrorCard message={summaryState.error} onRetry={loadSummary} />
        : (
          <div className="grid grid-cols-3 gap-2">
            <div className="card p-3 text-center">
              <div className="text-[11px] text-zinc-300">تسک‌های امروز</div>
              <div className="ring mx-auto mt-1" style={{ "--p": summary && summary.tasks.total ? Math.round((summary.tasks.done / summary.tasks.total) * 100) : 0 } as React.CSSProperties}>
                <span className="text-sm font-bold tabular-nums">{summary ? `${summary.tasks.done}/${summary.tasks.total}` : "—"}</span>
              </div>
              {summary && summary.tasks.high_pending > 0 && (
                <div className="text-[11px] text-amber-300 mt-0.5">{summary.tasks.high_pending} مهم مانده</div>
              )}
            </div>
            <div className="card p-3 text-center">
              <div className="text-[11px] text-zinc-300">ترید امروز</div>
              <div dir="ltr" className={`text-sm font-bold tabular-nums mt-1 ${
                (summary?.trades_today.net_pnl_usdt ?? 0) > 0 ? "text-emerald-400"
                : (summary?.trades_today.net_pnl_usdt ?? 0) < 0 ? "text-rose-400" : "text-zinc-100"}`}>
                {summary ? `${summary.trades_today.net_pnl_usdt > 0 ? "+" : ""}${summary.trades_today.net_pnl_usdt}$` : "—"}
              </div>
              <div className="text-[11px] text-zinc-400">{summary?.trades_today.open_count ?? 0} باز</div>
            </div>
            <div className="card p-3 text-center">
              <div className="text-[11px] text-zinc-300">آخرین خواب</div>
              <div className="text-sm font-bold tabular-nums mt-1">
                {summary?.last_sleep?.duration_minutes
                  ? formatDuration(summary.last_sleep.duration_minutes)
                  : summary?.last_sleep?.energy_level
                    ? `انرژی ${summary.last_sleep.energy_level}/5`
                    : "—"}
              </div>
              <div className="text-[11px] text-zinc-400">
                {summary?.last_sleep ? formatDateShort(summary.last_sleep.timestamp) : ""}
                {summary?.active_workout ? " • باشگاه فعال 🏋️" : ""}
              </div>
            </div>
          </div>
        )}
      {summaryState.error && summary && <ErrorCard message={summaryState.error} onRetry={loadSummary} />}

      {/* ثبت سریع فعالیت روز */}
      <div className="card p-3.5 space-y-2.5">
        <SectionTitle>{editingActivity ? "ویرایش فعالیت" : "ثبت سریع فعالیت روز"}</SectionTitle>
        <Field label="فعالیت">
          <SuggestionInput ariaLabel="فعالیت" placeholder="مثلاً مطالعه فیزیولوژی" value={actTitle} onChange={setActTitle}
            suggestions={(lists.activity_preset ?? []).map((x: any) => ({ value: x.value, label: x.label }))} />
        </Field>
        <Field label="مدت (دقیقه)">
          <input dir="ltr" inputMode="numeric" className="input-base" placeholder="مثلاً ۲۵" value={actMins} onChange={(e) => setActMins(e.target.value)} />
        </Field>
        <div className="flex flex-wrap gap-1.5">
          {[10, 25, 50, 90].map((m) => (
            <button key={m} type="button" aria-pressed={actMins === String(m)} onClick={() => setActMins(String(m))}
              className={`min-h-11 px-3.5 rounded-xl text-xs font-semibold border ${actMins === String(m) ? "bg-indigo-600/30 border-indigo-400 text-indigo-100" : "border-zinc-700 text-zinc-200"}`}>
              {m} دقیقه
            </button>
          ))}
        </div>
        <Field label="یادداشت فعالیت">
          <input className="input-base" placeholder="اختیاری" value={actNote} onChange={(e) => setActNote(e.target.value)} />
        </Field>
        {actTime === "" && !editingActivity ? (
          <button type="button" onClick={() => setActTime(datetimeLocalValue())}
            className="min-h-11 px-3.5 rounded-xl border border-zinc-700 text-zinc-200 text-xs font-semibold">
            زمان دیگر (ثبت گذشته)
          </button>
        ) : (
          <Field label="زمان فعالیت" hint="پیش‌فرض «الان» است؛ فقط برای ثبت دیرهنگام عوضش کن.">
            <div className="flex gap-2">
              <input type="datetime-local" dir="ltr" className="input-base flex-1" value={actTime}
                onChange={(e) => setActTime(e.target.value)} aria-label="زمان فعالیت" />
              <button type="button" onClick={() => setActTime("")}
                className="shrink-0 min-h-11 px-3.5 rounded-xl border border-zinc-700 text-zinc-200 text-xs font-semibold">
                الان
              </button>
            </div>
          </Field>
        )}
        <DraftIndicator dirty={activityDraft.dirty} restored={activityDraft.restored} />
        <SubmitButton disabled={!actTitle.trim()} loading={actSaving} onClick={submitActivity}>
          {editingActivity ? "ذخیره ویرایش فعالیت" : "ثبت فعالیت"}
        </SubmitButton>
        {editingActivity && (
          <button type="button" onClick={() => { setEditingActivity(null); setActTitle(""); setActNote(""); setActTime(""); }}
            className="w-full min-h-11 rounded-xl border border-rose-500/50 text-rose-200 text-xs font-semibold inline-flex items-center justify-center gap-1">
            <X className="w-4 h-4" /> لغو ویرایش
          </button>
        )}

        {activityState.loading && activities.length === 0 ? <Skeleton rows={2} />
          : activityState.error && activities.length === 0 ? <ErrorCard message={activityState.error} onRetry={loadActivity} />
          : activities.length === 0 ? <p className="text-xs text-zinc-400">امروز هنوز فعالیتی ثبت نشده است.</p>
          : (
            <div className="space-y-2">
              {activities.map((a) => (
                <div key={a.id} className="glass-row rounded-2xl px-3 py-2 space-y-2">
                  <div className="min-w-0">
                    <div className="text-sm font-medium truncate">{a.title}</div>
                    <div className="text-[11px] text-zinc-400 tabular-nums">
                      {a.timestamp ? `${formatDateShort(a.timestamp)}، ${formatTime(a.timestamp)}` : a.local_date ? formatDateShort(a.local_date) : ""}
                      {a.duration_minutes ? ` • ${formatDuration(a.duration_minutes)}` : ""}
                      {a.note ? ` • ${a.note}` : ""}
                    </div>
                  </div>
                  <div className="flex gap-1.5">
                    <button type="button" onClick={() => editActivity(a)} aria-label={`ویرایش ${a.title}`}
                      className="flex-1 min-h-11 px-2 rounded-xl bg-indigo-600/20 border border-indigo-500/40 text-indigo-100 inline-flex items-center justify-center gap-1 text-xs font-semibold">
                      <Pencil className="w-4 h-4" /> ویرایش
                    </button>
                    <button type="button" onClick={() => deleteActivity(a)} aria-label={`حذف ${a.title}`}
                      className="flex-1 min-h-11 px-2 rounded-xl bg-rose-600/15 border border-rose-500/40 text-rose-200 inline-flex items-center justify-center gap-1 text-xs font-semibold">
                      <Trash2 className="w-4 h-4" /> حذف
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        {activityState.error && activities.length > 0 && <ErrorCard message={activityState.error} onRetry={loadActivity} />}
      </div>

      {/* Add Task */}
      <form onSubmit={addTask} className="card p-3.5 space-y-2.5">
        <SectionTitle>{editingTask ? "ویرایش تسک" : "تسک جدید با اولویت"}</SectionTitle>
        <Field label="عنوان کار امروز">
          <input className="input-base" placeholder="مثلاً مرور آناتومی" value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <div className="grid grid-cols-3 gap-2">
          <Field label="اولویت">
            <select className="input-base text-sm" value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority)}>
              <option value="critical">بحرانی</option>
              <option value="high">اولویت بالا</option>
              <option value="medium">متوسط</option>
              <option value="low">کم</option>
            </select>
          </Field>
          <Field label="دسته">
            <select className="input-base text-sm" value={category} onChange={(e) => setCategory(e.target.value as TaskCategory)}>
              {Object.entries(CATEGORY_LABEL).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </Field>
          <Field label="تکرار">
            <select className="input-base text-sm" value={recurrence} onChange={(e) => setRecurrence(e.target.value as TaskRecurrence)}>
              <option value="none">یک‌بار</option>
              <option value="daily">روزانه</option>
              <option value="weekdays">روزهای کاری</option>
              <option value="weekly">هفتگی</option>
            </select>
          </Field>
        </div>
        <Field label="ساعت سررسید (اختیاری)">
          <input type="time" dir="ltr" className="input-base w-36" value={dueTime} onChange={(e) => setDueTime(e.target.value)} />
        </Field>
        {!editingTask && <DraftIndicator dirty={taskDraft.dirty} restored={taskDraft.restored} />}
        <SubmitButton type="submit" loading={submitting} disabled={!title.trim()}>
          <span className="inline-flex items-center justify-center gap-1">
            {editingTask ? <><Pencil className="w-4 h-4" /> ذخیره ویرایش تسک</> : <><Plus className="w-4 h-4" /> افزودن تسک</>}
          </span>
        </SubmitButton>
        {editingTask && (
          <button type="button" onClick={() => { setEditingTask(null); setTitle(""); setDueTime(""); }}
            className="w-full min-h-11 rounded-xl border border-rose-500/50 text-rose-200 text-xs font-semibold inline-flex items-center justify-center gap-1">
            <X className="w-4 h-4" /> لغو ویرایش تسک
          </button>
        )}
      </form>

      {/* Task List */}
      <div className="space-y-2">
        <SectionTitle>برنامه امروز ({tasks.length})</SectionTitle>
        {tasksState.loading && tasks.length === 0 ? <Skeleton rows={3} />
          : tasksState.error && tasks.length === 0 ? <ErrorCard message={tasksState.error} onRetry={loadTasks} />
          : tasks.length === 0 ? <EmptyState title="هنوز تسکی برای امروز ثبت نشده است" hint="اولین کار امروز را در فرم بالا اضافه کن." />
          : tasks.map((task) => {
              const pStyle = PRIORITY_STYLE[task.priority];
              const done = task.is_done === 1;
              return (
                <div key={task.id} className={`card p-3 flex items-start gap-2 transition ${done ? "opacity-60" : ""}`}>
                  <button type="button" onClick={() => toggleTask(task)}
                    className="min-w-11 min-h-11 grid place-items-center text-zinc-300 hover:text-emerald-300"
                    aria-label={done ? "برگرداندن به انجام‌نشده" : "علامت انجام‌شده"}>
                    {done ? <CheckCircle2 className="w-6 h-6 text-emerald-400" /> : <Circle className="w-6 h-6" />}
                  </button>
                  <div className="flex-1 min-w-0 pt-1.5">
                    <div className={`text-sm font-medium ${done ? "line-through text-zinc-400" : "text-zinc-100"}`}>{task.title}</div>
                    <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                      <span className={`text-[11px] px-2 py-1 rounded-md border ${pStyle.cls}`}>{pStyle.label}</span>
                      <span className="text-[11px] px-2 py-1 rounded-md bg-zinc-800 text-zinc-200">{CATEGORY_LABEL[task.category]}</span>
                      <span className="text-[11px] px-2 py-1 rounded-md bg-zinc-800/60 text-zinc-300">{formatDateShort(task.local_date)}</span>
                      {task.due_time && (
                        <span dir="ltr" className="text-[11px] text-zinc-300 inline-flex items-center gap-0.5">
                          <Clock className="w-3.5 h-3.5" /> {task.due_time}
                        </span>
                      )}
                      {task.recurrence !== "none" && (
                        <span className="text-[11px] text-sky-300 inline-flex items-center gap-0.5">
                          <Repeat className="w-3.5 h-3.5" /> تکراری
                        </span>
                      )}
                    </div>
                  </div>
                  <button type="button" onClick={() => startEditTask(task)} aria-label={`ویرایش ${task.title}`}
                    className="min-w-11 min-h-11 px-2 rounded-xl bg-indigo-600/20 border border-indigo-500/40 text-indigo-100 inline-flex items-center gap-1 text-xs font-semibold">
                    <Pencil className="w-4 h-4" /> ویرایش
                  </button>
                  <button type="button" onClick={() => removeTask(task.id)} aria-label={`حذف ${task.title}`}
                    className="min-w-11 min-h-11 px-2 rounded-xl bg-rose-600/15 border border-rose-500/40 text-rose-200 inline-flex items-center gap-1 text-xs font-semibold">
                    <Trash2 className="w-4 h-4" /> حذف
                  </button>
                </div>
              );
            })}
        {tasksState.error && tasks.length > 0 && <ErrorCard message={tasksState.error} onRetry={loadTasks} />}
      </div>

      {/* Weekly Finance snippet */}
      {summary && summary.finance_week.length > 0 && (
        <div className="card p-3.5">
          <SectionTitle>خلاصه ۷ روز گذشته مالی</SectionTitle>
          <div className="flex flex-wrap gap-2 text-xs">
            {summary.finance_week.map((f, idx) => (
              <div key={idx} className="bg-zinc-950/70 border border-zinc-700/80 rounded-xl px-3 py-2">
                <span className="text-zinc-300 ml-1">
                  {f.kind === "income" ? "درآمد" : f.kind === "expense" ? "هزینه" : "پس‌انداز"}:
                </span>
                <span dir="ltr" className="font-semibold tabular-nums">
                  {formatMoney(f.total, f.currency as "IRT" | "USD" | "USDT")}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
