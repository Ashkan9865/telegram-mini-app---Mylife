import React, { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { CheckCircle2, ChevronDown, ChevronUp, Circle, Clock, Pencil, Plus, Repeat, Settings2, Trash2, X } from "lucide-react";
import { api, wasQueued } from "../lib/api";
import { datetimeLocalValue, formatDateShort, formatDateToday, formatDuration, formatMoney, formatNum, formatTime, fromDatetimeLocal, toLocalDateString } from "../lib/format";
import { normalizeNumericText, optionalNumber, requiredNumber } from "../lib/numbers";
import { arr, dayLabel, dayLabelGregorian, hourInAppTz, lastNDates, loadDefaults, minutesOfDayInAppTz, num, saveDefaults, sum, tryGet } from "../lib/phase13";
import { haptic } from "../lib/telegram";
import { useFormDraft } from "../lib/draft";
import type { DailyTask, FinanceLog, SleepLog, TabId, TaskCategory, TaskPriority, TaskRecurrence, TodaySummary, Trade } from "../types";
import { ActivityPanel, type ActivityLog } from "../components/activityGymPanels";
import { MiniTrend } from "../components/charts";
import { MedicationPanel } from "../components/healthPanels";
import { EmotionJournalPanel } from "../components/emotionJournal";
import { BottomSheet, DraftIndicator, EmptyState, ErrorCard, Field, JalaliDateInput, SectionTitle, Skeleton, SubmitButton, SuggestionInput } from "../components/ui";
import { SectionSettings } from "../components/SectionSettings";

type Toast = (msg: string, err?: boolean, undo?: () => void) => void;
type SectionId = "now" | "today" | "status" | "trend" | "activity";
const SECTION_LABEL: Record<SectionId, string> = {
  now: "الان چه کاری مانده", today: "امروز", status: "وضعیت", trend: "روند ۷ روزه", activity: "فعالیت و عادت",
};
const DEFAULT_SECTIONS: { id: SectionId; visible: boolean }[] =
  (["now", "today", "status", "trend", "activity"] as SectionId[]).map((id) => ({ id, visible: true }));

const PRIORITY_STYLE: Record<TaskPriority, { label: string; cls: string }> = {
  critical: { label: "بحرانی", cls: "bg-rose-500/20 text-rose-200 border-rose-500/40" },
  high: { label: "بالا", cls: "bg-amber-500/20 text-amber-200 border-amber-500/40" },
  medium: { label: "متوسط", cls: "bg-indigo-500/20 text-indigo-200 border-indigo-500/40" },
  low: { label: "کم", cls: "bg-zinc-700/40 text-zinc-200 border-zinc-600" },
};
const CATEGORY_LABEL: Record<TaskCategory, string> = {
  trading: "ترید", health: "سلامتی", work: "کار", finance: "مالی", learning: "یادگیری", personal: "شخصی",
};
interface CardState { loading: boolean; error: string }
const initialCard: CardState = { loading: true, error: "" };

/** Dashboard A «الان چه کاری مانده»: Now CTA / Today / Status / 7d trend /
 *  + quick-add sheet. Long forms live in their own tabs, not here. */
export function TodayTab({ onToast, onNavigate }: { onToast: Toast; onNavigate?: (t: TabId) => void }) {
  const [summary, setSummary] = useState<TodaySummary | null>(null);
  const [tasks, setTasks] = useState<DailyTask[]>([]);
  const [lists, setLists] = useState<Record<string, any[]>>({});
  const [activities, setActivities] = useState<ActivityLog[]>([]);
  const [wellness, setWellness] = useState<any[]>([]);
  const [finance, setFinance] = useState<FinanceLog[]>([]);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [sleeps, setSleeps] = useState<SleepLog[]>([]);
  const [dashboard, setDashboard] = useState<Record<string, unknown> | null>(null);
  const [sections, setSections] = useState(DEFAULT_SECTIONS);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickKind, setQuickKind] = useState<"task" | "activity" | "expense" | "pill" | "emotion">("task");
  const [summaryState, setSummaryState] = useState<CardState>(initialCard);
  const [tasksState, setTasksState] = useState<CardState>(initialCard);
  const [activityState, setActivityState] = useState<CardState>(initialCard);
  const [submitting, setSubmitting] = useState(false);
  const [actSaving, setActSaving] = useState(false);
  const today = toLocalDateString();
  const activitySuggestions = (() => {
    const seen = new Set<string>(); const out: { value: string; label?: string }[] = [];
    const push = (v: string, label?: string) => { const t = v.trim(); if (t && !seen.has(t)) { seen.add(t); out.push({ value: t, label }); } };
    for (const a of activities) push(a.title);
    for (const x of lists.activity_preset ?? []) push(String(x.value), x.label);
    for (const v of ["مطالعه", "مطالعه فیزیولوژی", "ترید", "پژوهش", "برنامه‌نویسی", "ورزش", "استراحت"]) push(v);
    return out;
  })();

  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [category, setCategory] = useState<TaskCategory>("personal");
  const [recurrence, setRecurrence] = useState<TaskRecurrence>("none");
  const [dueTime, setDueTime] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [editingTask, setEditingTask] = useState<DailyTask | null>(null);
  const [actTitle, setActTitle] = useState("");
  const [actMins, setActMins] = useState("");
  const [actNote, setActNote] = useState("");
  const [actTime, setActTime] = useState("");
  const [editingActivity, setEditingActivity] = useState<ActivityLog | null>(null);
  const [expAmount, setExpAmount] = useState("");
  const [expCategory, setExpCategory] = useState("");
  const [expCurrency, setExpCurrency] = useState<"IRT" | "USD" | "USDT">("IRT");

  const taskDraft = useFormDraft("today-task", { title, priority, category, recurrence, dueTime, dueDate },
    title.trim() !== "", (d) => {
      if (typeof d.title === "string") setTitle(d.title);
      if (typeof d.priority === "string") setPriority(d.priority as TaskPriority);
      if (typeof d.category === "string") setCategory(d.category as TaskCategory);
      if (typeof d.recurrence === "string") setRecurrence(d.recurrence as TaskRecurrence);
      if (typeof d.dueTime === "string") setDueTime(d.dueTime);
      if (typeof d.dueDate === "string") setDueDate(d.dueDate);
    }, { paused: editingTask !== null });
  const activityDraft = useFormDraft("today-activity", { actTitle, actMins, actNote, actTime },
    actTitle.trim() !== "" || actNote.trim() !== "" || actTime !== "", (d) => {
      if (typeof d.actTitle === "string") setActTitle(d.actTitle);
      if (typeof d.actMins === "string") setActMins(d.actMins);
      if (typeof d.actNote === "string") setActNote(d.actNote);
      if (typeof d.actTime === "string") setActTime(d.actTime);
    }, { paused: editingActivity !== null });

  const loadAll = useCallback(async () => {
    // Optional /api/dashboard first-class, existing lists as fallback/complement.
    const [dash, sumR, taskR, listR, actR, wellR, finR, tradeR, sleepR, defs] = await Promise.allSettled([
      tryGet<Record<string, unknown>>("/api/dashboard"),
      api.get<TodaySummary & { ok: true }>("/api/summary"),
      api.get<{ ok: true; items: DailyTask[] }>("/api/tasks?include_overdue=1").catch(() => api.get<{ ok: true; items: DailyTask[] }>("/api/tasks")),
      api.getCached<any>("/api/lists", 60000),
      api.get<{ ok: true; items: ActivityLog[] }>("/api/activity?days=30").catch(() => api.get<{ ok: true; items: ActivityLog[] }>("/api/activity")),
      api.get<{ ok: true; items: any[] }>("/api/wellness"),
      api.get<{ ok: true; items: FinanceLog[] }>("/api/finance?range=week&limit=100"),
      api.get<{ ok: true; items: Trade[] }>("/api/trading/trades?limit=50"),
      api.get<{ ok: true; items: SleepLog[] }>("/api/sleep?limit=30"),
      loadDefaults(),
    ]);
    if (dash.status === "fulfilled" && dash.value) setDashboard(dash.value);
    if (sumR.status === "fulfilled") { setSummary(sumR.value); setSummaryState({ loading: false, error: "" }); }
    else setSummaryState({ loading: false, error: sumR.reason instanceof Error ? sumR.reason.message : "خطا در بارگذاری خلاصه" });
    if (taskR.status === "fulfilled") { setTasks(taskR.value.items ?? []); setTasksState({ loading: false, error: "" }); }
    else setTasksState({ loading: false, error: taskR.reason instanceof Error ? taskR.reason.message : "خطا در بارگذاری تسک‌ها" });
    if (listR.status === "fulfilled") setLists(listR.value.lists ?? {});
    if (actR.status === "fulfilled") { setActivities(actR.value.items ?? []); setActivityState({ loading: false, error: "" }); }
    else setActivityState({ loading: false, error: actR.reason instanceof Error ? actR.reason.message : "خطا در بارگذاری فعالیت‌ها" });
    if (wellR.status === "fulfilled") setWellness(wellR.value.items ?? []);
    if (finR.status === "fulfilled") setFinance(finR.value.items ?? []);
    if (tradeR.status === "fulfilled") setTrades(tradeR.value.items ?? []);
    if (sleepR.status === "fulfilled") setSleeps(sleepR.value.items ?? []);
    if (defs.status === "fulfilled") {
      const saved = arr<{ id: SectionId; visible: boolean }>(defs.value.dashboard_sections)
        .filter((s) => s.id in SECTION_LABEL);
      if (saved.length) {
        const missing = DEFAULT_SECTIONS.filter((d) => !saved.some((s) => s.id === d.id));
        setSections([...saved, ...missing]);
      }
    }
  }, []);
  useEffect(() => { void loadAll(); }, [loadAll]);

  async function saveSections(next: typeof sections) {
    setSections(next);
    try { await saveDefaults({ dashboard_sections: next }); }
    catch (e) { onToast(e instanceof Error ? e.message : "چیدمان داشبورد ذخیره نشد", true); }
  }

  const overdue = useMemo(() => tasks.filter((t) => !t.is_done && (
    t.local_date < today ||
    (t.local_date === today && t.due_time && minutesOfDayInAppTz() > Number(t.due_time.slice(0, 2)) * 60 + Number(t.due_time.slice(3, 5)))
  )), [tasks, today]);
  const todayTasks = useMemo(() => tasks.filter((t) => t.local_date === today), [tasks, today]);
  const pendingToday = todayTasks.filter((t) => !t.is_done);
  const pillDue = useMemo(() => (lists.pill ?? []).filter((x: any) => {
    const target = num(x.meta?.daily_target);
    if (!target) return false;
    const taken = wellness.filter((w) => w.kind === "pill" && w.name === x.value).reduce((s, w) => s + (w.amount ?? 1), 0);
    return taken < target;
  }), [lists, wellness]);
  const openTrades = trades.filter((t) => t.status !== "closed");
  const riskUsdt = sum(openTrades.map((t) => t.risk_amount_usdt ?? 0));
  const spendToday = sum(finance.filter((f) => f.kind === "expense" && f.currency === "IRT" && f.local_date === today).map((f) => f.amount));

  const cta = useMemo((): { title: string; hint: string; action: string; run: () => void } => {
    const hour = hourInAppTz();
    const dashCta = dashboard?.cta as { title?: string; hint?: string } | undefined;
    if (overdue.length) return {
      title: dashCta?.title || `${overdue.length} کار عقب‌افتاده داری`,
      hint: dashCta?.hint || `اول «${overdue[0]!.title}» را ببند یا زمانش را جابه‌جا کن.`,
      action: "دیدن عقب‌افتاده‌ها", run: () => document.getElementById("dash-today")?.scrollIntoView({ behavior: "smooth" }),
    };
    if (summary?.active_workout) return { title: "جلسه باشگاه فعال است", hint: "تمرین را ادامه بده و خروج را ثبت کن.", action: "رفتن به باشگاه", run: () => onNavigate?.("gym") };
    if (pillDue.length) return { title: `قرص «${pillDue[0].label || pillDue[0].value}» مانده`, hint: "هنوز به هدف روزانه‌اش نرسیده‌ای.", action: "ثبت قرص", run: () => { setQuickKind("pill"); setQuickOpen(true); } };
    if (hour >= 21 || hour < 4) return { title: "وقت جمع‌کردن روز است", hint: "چک‌این قبل خواب را ثبت کن و فردا را سبک شروع کن.", action: "چک‌این خواب", run: () => onNavigate?.("checkin") };
    if (hour < 11 && !sleeps.some((s) => s.type === "post_sleep" && s.local_date === today))
      return { title: "بیداری امروز ثبت نشده", hint: "کیفیت خواب دیشب را همین حالا ثبت کن تا یادت نرود.", action: "ثبت بیداری", run: () => onNavigate?.("checkin") };
    if (openTrades.length) return { title: `${openTrades.length} پوزیشن باز داری`, hint: riskUsdt ? `ریسک باز: ${formatNum(riskUsdt, 2)} USDT` : "پلن خروج را مرور کن.", action: "مرور پوزیشن‌ها", run: () => onNavigate?.("trading") };
    if (pendingToday.length) return { title: `کار بعدی: ${pendingToday[0]!.title}`, hint: `${pendingToday.length} کار امروز مانده است.`, action: "شروعش کن", run: () => document.getElementById("dash-today")?.scrollIntoView({ behavior: "smooth" }) };
    return { title: "الان چیزی نمانده 🎉", hint: "یک فعالیت کوتاه ثبت کن یا کار بعدی را اضافه کن.", action: "ثبت سریع", run: () => setQuickOpen(true) };
  }, [overdue, summary, pillDue, sleeps, today, openTrades, riskUsdt, pendingToday, dashboard, onNavigate]);

  async function addTask(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setSubmitting(true);
    try {
      const payload = { title: title.trim(), priority, category, recurrence, due_time: dueTime || null, ...(dueDate ? { local_date: dueDate } : {}) };
      if (editingTask) {
        await api.patch(`/api/tasks/${editingTask.id}`, payload);
        setEditingTask(null); onToast("تسک ویرایش شد");
      } else {
        const res = await api.post("/api/tasks", payload);
        taskDraft(); onToast(wasQueued(res) ? "آفلاین ذخیره شد؛ در انتظار ارسال می‌ماند" : "تسک ثبت شد");
      }
      haptic("success"); setTitle(""); setDueTime(""); setDueDate(""); setQuickOpen(false);
      await loadAll();
    } catch (err) { haptic("error"); onToast(err instanceof Error ? err.message : "خطا در ثبت تسک", true); }
    finally { setSubmitting(false); }
  }
  function startEditTask(task: DailyTask) {
    setEditingTask(task); setTitle(task.title); setPriority(task.priority);
    setCategory(task.category); setRecurrence(task.recurrence); setDueTime(task.due_time ?? ""); setDueDate(task.local_date);
    setQuickKind("task"); setQuickOpen(true);
  }
  async function toggleTask(task: DailyTask) {
    haptic("select");
    const next = task.is_done === 0;
    setTasks((p) => p.map((t) => (t.id === task.id ? { ...t, is_done: next ? 1 : 0 } : t)));
    try { await api.patch(`/api/tasks/${task.id}`, { is_done: next }); void loadAll(); }
    catch (err) {
      setTasks((p) => p.map((t) => (t.id === task.id ? { ...t, is_done: task.is_done } : t)));
      onToast(err instanceof Error ? err.message : "خطا در بروزرسانی", true);
    }
  }
  async function removeTask(id: number) {
    const removed = tasks.find((t) => t.id === id);
    setTasks((p) => p.filter((t) => t.id !== id));
    try {
      await api.del(`/api/tasks/${id}`); haptic("light");
      onToast("تسک حذف شد", false, () => {
        void api.post(`/api/restore/tasks/${id}`).then(() => loadAll())
          .catch((e) => onToast(e instanceof Error ? e.message : "بازگردانی نشد", true));
      });
    } catch (err) {
      if (removed) setTasks((p) => [removed, ...p]);
      onToast(err instanceof Error ? err.message : "خطا در حذف", true);
    }
  }
  async function submitActivity() {
    if (!actTitle.trim()) return;
    const mins = optionalNumber(actMins, "مدت فعالیت (دقیقه)", { min: 1, integer: true });
    if (!mins.ok) return onToast(mins.error, true);
    setActSaving(true);
    const iso = actTime ? fromDatetimeLocal(actTime) : null;
    if (actTime && !iso) { setActSaving(false); return onToast("زمان فعالیت معتبر نیست", true); }
    const payload = {
      title: actTitle.trim(), duration_minutes: mins.value, note: actNote.trim(),
      ...(iso ? { timestamp: iso, local_date: toLocalDateString(iso) } : {}),
    };
    try {
      const res = editingActivity ? await api.patch(`/api/activity/${editingActivity.id}`, payload) : await api.post("/api/activity", payload);
      haptic("success"); activityDraft();
      const wasEditing = editingActivity !== null;
      setActTitle(""); setActMins(""); setActNote(""); setActTime(""); setEditingActivity(null); setQuickOpen(false);
      onToast(wasQueued(res) ? "آفلاین ذخیره شد" : wasEditing ? "ویرایش فعالیت ذخیره شد" : "فعالیت ثبت شد");
      await loadAll();
    } catch (err) { haptic("error"); onToast(err instanceof Error ? err.message : "خطا در ثبت فعالیت", true); }
    finally { setActSaving(false); }
  }
  function editActivity(a: ActivityLog) {
    setEditingActivity(a); setActTitle(a.title);
    setActMins(a.duration_minutes == null ? "" : String(a.duration_minutes));
    setActNote(a.note ?? ""); setActTime(a.timestamp ? datetimeLocalValue(a.timestamp) : "");
    setQuickKind("activity"); setQuickOpen(true);
  }
  async function deleteActivity(a: ActivityLog) {
    setActivities((p) => p.filter((x) => x.id !== a.id));
    try {
      await api.del(`/api/activity/${a.id}`); haptic("light");
      onToast("فعالیت حذف شد", false, () => {
        void api.post(`/api/restore/activity/${a.id}`).then(() => loadAll())
          .catch((e) => onToast(e instanceof Error ? e.message : "بازگردانی نشد", true));
      });
    } catch (err) { setActivities((p) => [a, ...p]); onToast(err instanceof Error ? err.message : "خطا در حذف فعالیت", true); }
  }
  async function submitExpense() {
    const amount = requiredNumber(expAmount, "مبلغ خرج", { min: 0, allowZero: false });
    if (!amount.ok) return onToast(amount.error, true);
    if (!expCategory.trim()) return onToast("دسته خرج را وارد کن؛ چیزی حدس زده نمی‌شود", true);
    setSubmitting(true);
    try {
      const res = await api.post("/api/finance", { kind: "expense", currency: expCurrency, amount: amount.value, category: expCategory.trim(), payment_method: "", note: "" });
      haptic("success"); setExpAmount(""); setQuickOpen(false);
      onToast(wasQueued(res) ? "آفلاین ذخیره شد" : "خرج ثبت شد");
      await loadAll();
    } catch (err) { onToast(err instanceof Error ? err.message : "خطا در ثبت خرج", true); }
    finally { setSubmitting(false); }
  }

  const [pillBusy, setPillBusy] = useState<string>("");
  /** One tap from the dashboard: log the pill's configured dose now.
   *  Unknown dose is never guessed — opens the pill sheet instead. */
  async function logPillNow(item: any) {
    const dose = num(item.meta?.dose);
    if (dose === null) { setQuickKind("pill"); setQuickOpen(true); return; }
    if (pillBusy) return;
    setPillBusy(item.value);
    try {
      const res = await api.post("/api/wellness", {
        kind: "pill", name: item.value, amount: dose, unit: item.meta?.unit || "قرص",
      });
      haptic("success");
      onToast(wasQueued(res) ? "آفلاین ذخیره شد" : `«${item.label || item.value}» ثبت شد 💊`);
      await loadAll();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت قرص", true);
    } finally { setPillBusy(""); }
  }

  const trend = useMemo(() => {
    const days = lastNDates(7);
    const sleepPts = days.map((d) => {
      const s = sleeps.find((x) => x.type === "post_sleep" && x.local_date === d && x.duration_minutes);
      return { label: dayLabel(d), value: s?.duration_minutes ? Math.round((s.duration_minutes / 60) * 10) / 10 : null };
    });
    const pnlPts = days.map((d) => ({ label: dayLabelGregorian(d), value: Math.round(sum(trades.filter((t) => t.entry_local_date === d).map((t) => t.total_net_pnl_usdt)) * 100) / 100 }));
    const spendPts = days.map((d) => ({ label: dayLabel(d), value: sum(finance.filter((f) => f.kind === "expense" && f.currency === "IRT" && f.local_date === d).map((f) => f.amount)) }));
    const actPts = days.map((d) => ({ label: dayLabel(d), value: sum(activities.filter((a) => (a.local_date || (a.timestamp ? toLocalDateString(a.timestamp) : "")) === d).map((a) => a.duration_minutes ?? 0)) }));
    return { sleepPts, pnlPts, spendPts, actPts };
  }, [sleeps, trades, finance, activities]);

  const taskRow = (task: DailyTask, isOverdue = false) => {
    const p = PRIORITY_STYLE[task.priority]; const done = task.is_done === 1;
    return (
      <div key={task.id} className={`card p-3 flex items-start gap-2 ${done ? "opacity-60" : ""} ${isOverdue && !done ? "border-rose-500/60" : ""}`}>
        <button type="button" onClick={() => toggleTask(task)} className="min-w-11 min-h-11 grid place-items-center text-zinc-300"
          aria-label={done ? "برگرداندن به انجام‌نشده" : "علامت انجام‌شده"}>
          {done ? <CheckCircle2 className="w-6 h-6 text-emerald-400" /> : <Circle className="w-6 h-6" />}
        </button>
        <div className="flex-1 min-w-0 pt-1.5">
          <div className={`text-sm font-medium ${done ? "line-through text-zinc-400" : "text-zinc-100"}`}>{task.title}</div>
          <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
            {isOverdue && !done && <span className="text-[11px] px-2 py-1 rounded-md border bg-rose-600/25 text-rose-100 border-rose-500/60 font-bold">عقب‌افتاده</span>}
            <span className={`text-[11px] px-2 py-1 rounded-md border ${p.cls}`}>{p.label}</span>
            <span className="text-[11px] px-2 py-1 rounded-md bg-zinc-800 text-zinc-200">{CATEGORY_LABEL[task.category]}</span>
            <span className="text-[11px] px-2 py-1 rounded-md bg-zinc-800/60 text-zinc-300">{formatDateShort(task.local_date)}</span>
            {task.due_time && <span dir="ltr" className="text-[11px] text-zinc-300 inline-flex items-center gap-0.5"><Clock className="w-3.5 h-3.5" /> {task.due_time}</span>}
            {task.recurrence !== "none" && <span className="text-[11px] text-sky-300 inline-flex items-center gap-0.5"><Repeat className="w-3.5 h-3.5" /> تکراری</span>}
          </div>
        </div>
        <button type="button" onClick={() => startEditTask(task)} aria-label={`ویرایش ${task.title}`}
          className="min-w-11 min-h-11 px-2 rounded-xl bg-indigo-600/20 border border-indigo-500/40 text-indigo-100 inline-flex items-center gap-1 text-xs font-semibold"><Pencil className="w-4 h-4" /> ویرایش</button>
        <button type="button" onClick={() => removeTask(task.id)} aria-label={`حذف ${task.title}`}
          className="min-w-11 min-h-11 px-2 rounded-xl bg-rose-600/15 border border-rose-500/40 text-rose-200 inline-flex items-center gap-1 text-xs font-semibold"><Trash2 className="w-4 h-4" /> حذف</button>
      </div>
    );
  };

  const renderSection = (id: SectionId) => {
    switch (id) {
      case "now": return (
        <div key={id} className="card p-4 space-y-2 border-indigo-500/40">
          <div className="text-[11px] font-semibold text-indigo-200">الان چه کاری مانده؟</div>
          <div className="text-base font-extrabold leading-7">{cta.title}</div>
          <p className="text-xs text-zinc-300 leading-6">{cta.hint}</p>
          <SubmitButton onClick={cta.run}>{cta.action}</SubmitButton>
        </div>
      );
      case "today": return (
        <div key={id} id="dash-today" className="space-y-2 scroll-mt-4">
          <SectionTitle>امروز — عقب‌افتاده، کارها و قرص‌ها</SectionTitle>
          {tasksState.loading && tasks.length === 0 ? <Skeleton rows={3} />
            : tasksState.error && tasks.length === 0 ? <ErrorCard message={tasksState.error} onRetry={loadAll} />
            : <>
                {overdue.length > 0 && <div className="space-y-2">
                  <div className="text-xs font-bold text-rose-200">⏰ عقب‌افتاده ({overdue.length})</div>
                  {overdue.map((t) => taskRow(t, true))}
                </div>}
                {todayTasks.length === 0 && overdue.length === 0
                  ? <EmptyState title="هنوز تسکی برای امروز نیست" hint="با دکمه + ثبت سریع، اولین کار را اضافه کن." />
                  : todayTasks.map((t) => taskRow(t))}
              </>}
          {pillDue.length > 0 && (
            <div className="card p-3 space-y-1.5">
              <div className="text-xs font-bold">💊 قرص‌های مانده امروز</div>
              {pillDue.map((x: any) => (
                <button key={x.id} type="button" disabled={pillBusy === x.value}
                  onClick={() => logPillNow(x)}
                  aria-label={`ثبت مصرف ${x.label || x.value} با یک لمس`}
                  className="w-full min-h-11 text-right rounded-xl border border-amber-500/40 bg-amber-600/10 px-3 text-xs font-medium disabled:opacity-50">
                  💊 {x.label || x.value} — برای ثبت مصرف همین‌جا بزن
                  {num(x.meta?.dose) !== null ? ` (+${num(x.meta?.dose)})` : " (دوز نامشخص)"}
                </button>
              ))}
            </div>
          )}
          {activities.filter((a) => (a.local_date || (a.timestamp ? toLocalDateString(a.timestamp) : "")) === today).length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-zinc-300">فعالیت‌های امروز</div>
              {activities.filter((a) => (a.local_date || (a.timestamp ? toLocalDateString(a.timestamp) : "")) === today).map((a) => (
                <div key={a.id} className="glass-row rounded-2xl px-3 py-2 flex items-center gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium truncate">{a.title}</div>
                    <div className="text-[11px] text-zinc-400 tabular-nums">
                      {a.timestamp ? formatTime(a.timestamp) : ""}{a.duration_minutes ? ` • ${formatDuration(a.duration_minutes)}` : ""}{a.note ? ` • ${a.note}` : ""}
                    </div>
                  </div>
                  <button type="button" onClick={() => editActivity(a)} aria-label={`ویرایش ${a.title}`} className="min-w-11 min-h-11 px-2 rounded-xl bg-indigo-600/20 border border-indigo-500/40 text-indigo-100 inline-flex items-center gap-1 text-xs font-semibold"><Pencil className="w-4 h-4" /></button>
                  <button type="button" onClick={() => deleteActivity(a)} aria-label={`حذف ${a.title}`} className="min-w-11 min-h-11 px-2 rounded-xl bg-rose-600/15 border border-rose-500/40 text-rose-200 inline-flex items-center gap-1 text-xs font-semibold"><Trash2 className="w-4 h-4" /></button>
                </div>
              ))}
            </div>
          )}
          {activityState.error && <ErrorCard message={activityState.error} onRetry={loadAll} />}
        </div>
      );
      case "status": return (
        <div key={id} className="space-y-2">
          <SectionTitle>وضعیت</SectionTitle>
          {summaryState.loading && !summary ? <Skeleton rows={1} />
            : summaryState.error && !summary ? <ErrorCard message={summaryState.error} onRetry={loadAll} />
            : <div className="grid grid-cols-2 min-[420px]:grid-cols-4 gap-2">
                <div className="card p-3 text-center">
                  <div className="text-[11px] text-zinc-300">خواب دیشب</div>
                  <div className="text-sm font-bold tabular-nums mt-1">
                    {summary?.last_sleep?.duration_minutes ? formatDuration(summary.last_sleep.duration_minutes)
                      : summary?.last_sleep?.energy_level ? `انرژی ${summary.last_sleep.energy_level}/5` : "—"}
                  </div>
                  <div className="text-[11px] text-zinc-400">{summary?.last_sleep ? formatDateShort(summary.last_sleep.timestamp) : "ثبت نشده"}</div>
                </div>
                <div className="card p-3 text-center">
                  <div className="text-[11px] text-zinc-300">PnL امروز</div>
                  <div dir="ltr" className={`text-sm font-bold tabular-nums mt-1 ${(summary?.trades_today.net_pnl_usdt ?? 0) > 0 ? "text-emerald-400" : (summary?.trades_today.net_pnl_usdt ?? 0) < 0 ? "text-rose-400" : ""}`}>
                    {summary ? `${summary.trades_today.net_pnl_usdt > 0 ? "+" : ""}${formatNum(summary.trades_today.net_pnl_usdt, 2)}$` : "—"}
                  </div>
                  <div className="text-[11px] text-zinc-400">{openTrades.length} پوزیشن باز</div>
                </div>
                <div className="card p-3 text-center">
                  <div className="text-[11px] text-zinc-300">ریسک باز</div>
                  <div dir="ltr" className="text-sm font-bold tabular-nums mt-1">{openTrades.length ? `${formatNum(riskUsdt, 2)}$` : "—"}</div>
                  <div className="text-[11px] text-zinc-400">{summary?.active_workout ? "باشگاه فعال 🏋️" : "بدون جلسه فعال"}</div>
                </div>
                <div className="card p-3 text-center">
                  <div className="text-[11px] text-zinc-300">خرج امروز</div>
                  <div dir="ltr" className="text-sm font-bold tabular-nums mt-1">{formatMoney(spendToday, "IRT")}</div>
                  <div className="text-[11px] text-zinc-400">تسک: {summary ? `${summary.tasks.done}/${summary.tasks.total}` : "—"}</div>
                </div>
              </div>}
        </div>
      );
      case "trend": return (
        <div key={id} className="space-y-2">
          <SectionTitle>روند ۷ روزه</SectionTitle>
          <div className="grid grid-cols-2 gap-2">
            <MiniTrend title="خواب (ساعت)" points={trend.sleepPts} color="#38BDF8" format={(v) => `${formatNum(v, 1)}h`} />
            <MiniTrend title="PnL روزانه ($)" points={trend.pnlPts} format={(v) => `${formatNum(v, 0)}$`} />
            <MiniTrend title="خرج روزانه (تومان)" points={trend.spendPts} color="#F59E0B" format={(v) => formatMoney(v, "IRT")} />
            <MiniTrend title="فعالیت (دقیقه)" points={trend.actPts} color="#34D399" format={(v) => `${formatNum(v, 0)}د`} />
          </div>
        </div>
      );
      case "activity": return (
        <ActivityPanel key={id} activities={activities} onToast={onToast} onChanged={loadAll}
          suggestions={activitySuggestions} />
      );
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div><h2 className="text-base font-extrabold">☀️ امروز</h2><div className="text-[11px] text-zinc-400">{formatDateToday(today)}</div></div>
        <div className="flex gap-1.5">
          <button type="button" onClick={() => setCustomizeOpen(true)}
            className="glass-btn inline-flex items-center gap-1.5 min-h-11 px-3.5 rounded-2xl text-xs font-semibold text-indigo-200">
            <Settings2 className="w-4 h-4" /> چیدمان
          </button>
          <SectionSettings title="امروز" onToast={onToast} onChanged={loadAll}
            groups={[{ title: "پیش‌تنظیم فعالیت روز", source: "app", kind: "activity_preset" }]}
            defaults={[{ key: "timezone", label: "منطقه زمانی", type: "timezone" }]} />
        </div>
      </div>

      {sections.filter((s) => s.visible).map((s) => renderSection(s.id))}

      {/* Spacer: last card scrolls clear of the floating + button. */}
      <div aria-hidden className="h-20" />
      {createPortal(
        <button type="button" onClick={() => setQuickOpen(true)} aria-label="ثبت سریع"
          className="fixed bottom-24 left-4 z-40 w-14 h-14 rounded-full bg-indigo-600 text-white shadow-xl shadow-indigo-950/60 grid place-items-center">
          <Plus className="w-7 h-7" />
        </button>,
        document.body
      )}

      <BottomSheet open={customizeOpen} title="چیدمان داشبورد" onClose={() => setCustomizeOpen(false)}>
        <p className="text-xs text-zinc-400 leading-6">بخش‌ها را روشن/خاموش و جابه‌جا کن؛ چیدمان ذخیره می‌شود.</p>
        {sections.map((s, i) => (
          <div key={s.id} className="glass-row rounded-2xl px-3 py-2 flex items-center gap-2">
            <button type="button" aria-pressed={s.visible}
              onClick={() => saveSections(sections.map((x, j) => j === i ? { ...x, visible: !x.visible } : x))}
              className={`flex-1 min-h-11 text-right text-sm font-medium ${s.visible ? "" : "text-zinc-500 line-through"}`}>
              {SECTION_LABEL[s.id]} {s.visible ? "" : "(پنهان)"}
            </button>
            <button type="button" aria-label={`بالا بردن ${SECTION_LABEL[s.id]}`} disabled={i === 0}
              onClick={() => { const n = [...sections]; [n[i - 1], n[i]] = [n[i]!, n[i - 1]!]; void saveSections(n); }}
              className="min-w-11 min-h-11 rounded-xl bg-zinc-800 grid place-items-center disabled:opacity-30"><ChevronUp className="w-5 h-5" /></button>
            <button type="button" aria-label={`پایین بردن ${SECTION_LABEL[s.id]}`} disabled={i === sections.length - 1}
              onClick={() => { const n = [...sections]; [n[i + 1], n[i]] = [n[i]!, n[i + 1]!]; void saveSections(n); }}
              className="min-w-11 min-h-11 rounded-xl bg-zinc-800 grid place-items-center disabled:opacity-30"><ChevronDown className="w-5 h-5" /></button>
          </div>
        ))}
      </BottomSheet>

      <BottomSheet open={quickOpen} title="ثبت سریع" onClose={() => { setQuickOpen(false); setEditingTask(null); setEditingActivity(null); }}>
        <div className="grid grid-cols-5 gap-1.5" role="group" aria-label="نوع ثبت سریع">
          {([["task", "تسک"], ["activity", "فعالیت"], ["expense", "خرج"], ["pill", "قرص"], ["emotion", "احساس"]] as const).map(([k, l]) => (
            <button key={k} type="button" aria-pressed={quickKind === k} onClick={() => setQuickKind(k)}
              className={`min-h-11 rounded-xl text-xs font-semibold border ${quickKind === k ? "bg-indigo-600 text-white border-indigo-400" : "border-zinc-700 text-zinc-300"}`}>{l}</button>
          ))}
        </div>

        {quickKind === "task" && (
          <form onSubmit={addTask} className="space-y-2.5">
            <Field label="عنوان کار"><input autoFocus className="input-base" placeholder="مثلاً مرور آناتومی" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
            <div className="grid grid-cols-3 gap-2">
              <Field label="اولویت"><select className="input-base text-sm" value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority)}>
                <option value="critical">بحرانی</option><option value="high">بالا</option><option value="medium">متوسط</option><option value="low">کم</option></select></Field>
              <Field label="دسته"><select className="input-base text-sm" value={category} onChange={(e) => setCategory(e.target.value as TaskCategory)}>
                {Object.entries(CATEGORY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
              <Field label="تکرار"><select className="input-base text-sm" value={recurrence} onChange={(e) => setRecurrence(e.target.value as TaskRecurrence)}>
                <option value="none">یک‌بار</option><option value="daily">روزانه</option><option value="weekdays">روزهای کاری</option><option value="weekly">هفتگی</option></select></Field>
            </div>
            <Field label="تاریخ سررسید (شمسی)"><JalaliDateInput ariaLabel="تاریخ سررسید شمسی" value={dueDate || today} onChange={setDueDate} /></Field>
            <div className="flex flex-wrap gap-1.5">
              {([["امروز", today], ["فردا", toLocalDateString(new Date(Date.now() + 86400000))]] as [string, string][]).map(([l, v]) => (
                <button key={l} type="button" aria-pressed={dueDate === v} onClick={() => setDueDate(v)}
                  className={`min-h-11 px-3.5 rounded-xl text-xs font-semibold border ${dueDate === v ? "bg-indigo-600/30 border-indigo-400 text-indigo-100" : "border-zinc-700 text-zinc-200"}`}>{l}</button>
              ))}
            </div>
            <Field label="ساعت سررسید (اختیاری)"><input type="time" dir="ltr" className="input-base w-full" value={dueTime} onChange={(e) => setDueTime(e.target.value)} /></Field>
            {!editingTask && <DraftIndicator dirty={taskDraft.dirty} restored={taskDraft.restored} />}
            <SubmitButton type="submit" loading={submitting} disabled={!title.trim()}>
              {editingTask ? "ذخیره ویرایش تسک" : "افزودن تسک"}
            </SubmitButton>
            {editingTask && <button type="button" onClick={() => { setEditingTask(null); setTitle(""); setDueTime(""); setDueDate(""); }}
              className="w-full min-h-11 rounded-xl border border-rose-500/50 text-rose-200 text-xs font-semibold inline-flex items-center justify-center gap-1"><X className="w-4 h-4" /> لغو ویرایش</button>}
          </form>
        )}

        {quickKind === "activity" && (
          <div className="space-y-2.5">
            <Field label="فعالیت"><SuggestionInput ariaLabel="فعالیت" placeholder="مثلاً مطالعه فیزیولوژی" onlyWhileTyping value={actTitle} onChange={setActTitle}
              suggestions={activitySuggestions} /></Field>
            <Field label="مدت (دقیقه) — خالی یعنی نامشخص">
              <input dir="ltr" inputMode="numeric" className="input-base tabular-nums" placeholder="مثلاً ۲۵" value={actMins}
                onChange={(e) => setActMins(normalizeNumericText(e.target.value))} />
            </Field>
            <div className="flex flex-wrap gap-1.5">
              {[10, 25, 50, 90].map((m) => (
                <button key={m} type="button" aria-pressed={actMins === String(m)} onClick={() => setActMins(String(m))}
                  className={`min-h-11 px-3.5 rounded-xl text-xs font-semibold border ${actMins === String(m) ? "bg-indigo-600/30 border-indigo-400 text-indigo-100" : "border-zinc-700 text-zinc-200"}`}>{m} دقیقه</button>
              ))}
            </div>
            <Field label="یادداشت"><input className="input-base" placeholder="اختیاری" value={actNote} onChange={(e) => setActNote(e.target.value)} /></Field>
            {actTime === "" && !editingActivity ? (
              <button type="button" onClick={() => setActTime(datetimeLocalValue())}
                className="min-h-11 px-3.5 rounded-xl border border-zinc-700 text-zinc-200 text-xs font-semibold">زمان دیگر (ثبت گذشته)</button>
            ) : (
              <Field label="زمان فعالیت">
                <div className="flex gap-2">
                  <JalaliDateInput withTime ariaLabel="زمان فعالیت شمسی" value={actTime || datetimeLocalValue()} onChange={setActTime} />
                  <button type="button" onClick={() => setActTime("")} className="shrink-0 min-h-11 px-3.5 rounded-xl border border-zinc-700 text-xs font-semibold">الان</button>
                </div>
              </Field>
            )}
            <DraftIndicator dirty={activityDraft.dirty} restored={activityDraft.restored} />
            <SubmitButton disabled={!actTitle.trim()} loading={actSaving} onClick={submitActivity}>
              {editingActivity ? "ذخیره ویرایش فعالیت" : "ثبت فعالیت"}
            </SubmitButton>
            {editingActivity && <button type="button" onClick={() => { setEditingActivity(null); setActTitle(""); setActMins(""); setActNote(""); setActTime(""); }}
              className="w-full min-h-11 rounded-xl border border-rose-500/50 text-rose-200 text-xs font-semibold inline-flex items-center justify-center gap-1"><X className="w-4 h-4" /> لغو ویرایش</button>}
          </div>
        )}

        {quickKind === "expense" && (
          <div className="space-y-2.5">
            <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="ارز">
              {(["IRT", "USD", "USDT"] as const).map((c) => (
                <button key={c} type="button" aria-pressed={expCurrency === c} onClick={() => setExpCurrency(c)}
                  className={`min-h-11 rounded-xl text-xs font-semibold border ${expCurrency === c ? "bg-emerald-600/20 border-emerald-500 text-emerald-300" : "border-zinc-700 text-zinc-300"}`}>
                  {c === "IRT" ? "تومان" : c}
                </button>
              ))}
            </div>
            <Field label={`مبلغ (${expCurrency === "IRT" ? "تومان" : expCurrency})`}>
              <input dir="ltr" inputMode="decimal" className="input-base tabular-nums" placeholder="مثلاً ۱۵۰۰۰۰" value={expAmount}
                onChange={(e) => setExpAmount(normalizeNumericText(e.target.value))} />
            </Field>
            <Field label="دسته خرج">
              <SuggestionInput ariaLabel="دسته خرج" placeholder="دسته را تایپ یا انتخاب کن" value={expCategory} onChange={setExpCategory}
                suggestions={(lists.finance_expense ?? []).map((x: any) => ({ value: x.value, label: x.label }))} />
            </Field>
            <SubmitButton variant="success" loading={submitting} disabled={!expAmount.trim() || !expCategory.trim()} onClick={submitExpense}>ثبت خرج</SubmitButton>
            <button type="button" onClick={() => { setQuickOpen(false); onNavigate?.("finance"); }}
              className="w-full min-h-11 rounded-xl border border-zinc-700 text-xs font-semibold">فرم کامل مالی ←</button>
          </div>
        )}

        {quickKind === "pill" && <MedicationPanel compact onToast={onToast} />}
        {quickKind === "emotion" && (
          <EmotionJournalPanel compact onToast={onToast} onSaved={() => setQuickOpen(false)} />
        )}

        <div className="grid grid-cols-3 gap-1.5 border-t border-zinc-800 pt-3">
          {([["checkin", "خواب/غذا"], ["gym", "تمرین"], ["trading", "پوزیشن"]] as [TabId, string][]).map(([t, l]) => (
            <button key={t} type="button" onClick={() => { setQuickOpen(false); onNavigate?.(t); }}
              className="min-h-11 rounded-xl border border-zinc-700 text-xs font-semibold">{l} ←</button>
          ))}
        </div>
      </BottomSheet>
    </div>
  );
}
