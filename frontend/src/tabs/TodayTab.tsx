import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Circle, Plus, Trash2, Clock, Repeat } from "lucide-react";
import { api } from "../lib/api";
import { formatDuration, formatMoney } from "../lib/format";
import { haptic } from "../lib/telegram";
import { useFormDraft } from "../lib/draft";
import type { DailyTask, TaskCategory, TaskPriority, TaskRecurrence, TodaySummary } from "../types";
import { SectionTitle, SubmitButton } from "../components/ui";

const PRIORITY_STYLE: Record<TaskPriority, { label: string; cls: string }> = {
  critical: { label: "بحرانی", cls: "bg-rose-500/20 text-rose-300 border-rose-500/40" },
  high: { label: "بالا", cls: "bg-amber-500/20 text-amber-300 border-amber-500/40" },
  medium: { label: "متوسط", cls: "bg-indigo-500/20 text-indigo-300 border-indigo-500/40" },
  low: { label: "کم", cls: "bg-zinc-700/40 text-zinc-300 border-zinc-700" },
};

const CATEGORY_LABEL: Record<TaskCategory, string> = {
  trading: "ترید",
  health: "سلامتی",
  work: "کار",
  finance: "مالی",
  learning: "یادگیری",
  personal: "شخصی",
};

export function TodayTab({ onToast }: { onToast: (msg: string, err?: boolean) => void }) {
  const [summary, setSummary] = useState<TodaySummary | null>(null);
  const [tasks, setTasks] = useState<DailyTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("high");
  const [category, setCategory] = useState<TaskCategory>("trading");
  const [recurrence, setRecurrence] = useState<TaskRecurrence>("none");
  const [dueTime, setDueTime] = useState("");

  const clearDraft = useFormDraft(
    "today-task",
    { title, priority, category, recurrence, dueTime },
    title.trim() !== "",
    (d) => {
      if (typeof d.title === "string") setTitle(d.title);
      if (typeof d.priority === "string") setPriority(d.priority as TaskPriority);
      if (typeof d.category === "string") setCategory(d.category as TaskCategory);
      if (typeof d.recurrence === "string") setRecurrence(d.recurrence as TaskRecurrence);
      if (typeof d.dueTime === "string") setDueTime(d.dueTime);
    }
  );

  const load = useCallback(async () => {
    try {
      const [s, t] = await Promise.all([
        api.get<TodaySummary & { ok: true }>("/api/summary"),
        api.get<{ ok: true; items: DailyTask[] }>("/api/tasks"),
      ]);
      setSummary(s);
      setTasks(t.items);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در بارگذاری امروز", true);
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    load();
  }, [load]);

  async function addTask(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setSubmitting(true);
    try {
      await api.post("/api/tasks", {
        title: title.trim(),
        priority,
        category,
        recurrence,
        due_time: dueTime || null,
      });
      haptic("success");
      clearDraft();
      setTitle("");
      setDueTime("");
      onToast("تسک ثبت شد");
      await load();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت تسک", true);
    } finally {
      setSubmitting(false);
    }
  }

  async function toggleTask(task: DailyTask) {
    haptic("select");
    try {
      await api.patch(`/api/tasks/${task.id}`, { is_done: task.is_done === 0 });
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در بروزرسانی", true);
    }
  }

  async function removeTask(id: number) {
    try {
      await api.del(`/api/tasks/${id}`);
      haptic("light");
      setTasks((prev) => prev.filter((t) => t.id !== id));
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در حذف", true);
    }
  }

  return (
    <div className="space-y-4">
      {/* KPI strip */}
      <div className="grid grid-cols-3 gap-2">
        <div className="card p-3 text-center">
          <div className="text-[10px] text-zinc-400">تسک‌های امروز</div>
          <div className="text-base font-bold tabular-nums mt-0.5">
            {summary ? `${summary.tasks.done}/${summary.tasks.total}` : "—"}
          </div>
          {summary && summary.tasks.high_pending > 0 && (
            <div className="text-[10px] text-amber-400 mt-0.5">{summary.tasks.high_pending} مهم مانده</div>
          )}
        </div>
        <div className="card p-3 text-center">
          <div className="text-[10px] text-zinc-400">ترید امروز</div>
          <div
            dir="ltr"
            className={`text-sm font-bold tabular-nums mt-1 ${
              (summary?.trades_today.net_pnl_usdt ?? 0) > 0
                ? "text-emerald-400"
                : (summary?.trades_today.net_pnl_usdt ?? 0) < 0
                  ? "text-rose-400"
                  : "text-zinc-200"
            }`}
          >
            {summary ? `${summary.trades_today.net_pnl_usdt > 0 ? "+" : ""}${summary.trades_today.net_pnl_usdt}$` : "—"}
          </div>
          <div className="text-[10px] text-zinc-500">{summary?.trades_today.open_count ?? 0} باز</div>
        </div>
        <div className="card p-3 text-center">
          <div className="text-[10px] text-zinc-400">آخرین خواب</div>
          <div className="text-sm font-bold tabular-nums mt-1">
            {summary?.last_sleep?.duration_minutes
              ? formatDuration(summary.last_sleep.duration_minutes)
              : summary?.last_sleep?.energy_level
                ? `انرژی ${summary.last_sleep.energy_level}/5`
                : "—"}
          </div>
          <div className="text-[10px] text-zinc-500">
            {summary?.active_workout ? "باشگاه فعال 🏋️" : "خارج از باشگاه"}
          </div>
        </div>
      </div>

      {/* Add Task */}
      <form onSubmit={addTask} className="card p-3.5 space-y-2.5">
        <SectionTitle>تسک جدید با اولویت</SectionTitle>
        <input
          className="input-base"
          placeholder="عنوان کار امروز..."
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <div className="grid grid-cols-3 gap-2">
          <select className="input-base text-xs" value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority)}>
            <option value="critical">بحرانی</option>
            <option value="high">اولویت بالا</option>
            <option value="medium">متوسط</option>
            <option value="low">کم</option>
          </select>
          <select className="input-base text-xs" value={category} onChange={(e) => setCategory(e.target.value as TaskCategory)}>
            {Object.entries(CATEGORY_LABEL).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
          <select className="input-base text-xs" value={recurrence} onChange={(e) => setRecurrence(e.target.value as TaskRecurrence)}>
            <option value="none">یک‌بار</option>
            <option value="daily">روزانه</option>
            <option value="weekdays">روزهای کاری</option>
            <option value="weekly">هفتگی</option>
          </select>
        </div>
        <div className="flex gap-2 items-center">
          <input
            type="time"
            dir="ltr"
            className="input-base text-xs w-32"
            value={dueTime}
            onChange={(e) => setDueTime(e.target.value)}
          />
          <SubmitButton type="submit" loading={submitting} disabled={!title.trim()}>
            <span className="inline-flex items-center justify-center gap-1">
              <Plus className="w-4 h-4" /> افزودن تسک
            </span>
          </SubmitButton>
        </div>
      </form>

      {/* Task List */}
      <div className="space-y-2">
        <SectionTitle>برنامه امروز ({tasks.length})</SectionTitle>
        {loading ? (
          <div className="card p-6 text-center text-xs text-zinc-500">در حال بارگذاری...</div>
        ) : tasks.length === 0 ? (
          <div className="card p-6 text-center text-xs text-zinc-500">هنوز تسکی برای امروز ثبت نشده است.</div>
        ) : (
          tasks.map((task) => {
            const pStyle = PRIORITY_STYLE[task.priority];
            const done = task.is_done === 1;
            return (
              <div
                key={task.id}
                className={`card p-3 flex items-start gap-2.5 transition ${done ? "opacity-55" : ""}`}
              >
                <button
                  type="button"
                  onClick={() => toggleTask(task)}
                  className="mt-0.5 text-zinc-400 hover:text-emerald-400"
                  aria-label="تغییر وضعیت"
                >
                  {done ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                  ) : (
                    <Circle className="w-5 h-5" />
                  )}
                </button>
                <div className="flex-1 min-w-0">
                  <div className={`text-sm font-medium ${done ? "line-through text-zinc-400" : "text-zinc-100"}`}>
                    {task.title}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                    <span className={`text-[10px] px-1.5 py-0.5 rounded-md border ${pStyle.cls}`}>
                      {pStyle.label}
                    </span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-zinc-800 text-zinc-300">
                      {CATEGORY_LABEL[task.category]}
                    </span>
                    {task.due_time && (
                      <span dir="ltr" className="text-[10px] text-zinc-400 inline-flex items-center gap-0.5">
                        <Clock className="w-3 h-3" /> {task.due_time}
                      </span>
                    )}
                    {task.recurrence !== "none" && (
                      <span className="text-[10px] text-sky-400 inline-flex items-center gap-0.5">
                        <Repeat className="w-3 h-3" /> تکراری
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => removeTask(task.id)}
                  className="p-1.5 text-zinc-500 hover:text-rose-400"
                  aria-label="حذف تسک"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            );
          })
        )}
      </div>

      {/* Weekly Finance snippet */}
      {summary && summary.finance_week.length > 0 && (
        <div className="card p-3.5">
          <SectionTitle>خلاصه ۷ روز گذشته مالی</SectionTitle>
          <div className="flex flex-wrap gap-2 text-xs">
            {summary.finance_week.map((f, idx) => (
              <div key={idx} className="bg-zinc-950 border border-zinc-800 rounded-xl px-2.5 py-1.5">
                <span className="text-zinc-400 ml-1">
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
