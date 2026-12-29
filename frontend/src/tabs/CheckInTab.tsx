import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Moon, Utensils, Trash2, Pencil, Plus, X } from "lucide-react";
import { api, wasQueued } from "../lib/api";
import { datetimeLocalValue, formatDateShort, formatDuration, formatTime, fromDatetimeLocal } from "../lib/format";
import { haptic } from "../lib/telegram";
import { loadDraft, useFormDraft } from "../lib/draft";
import type { MealLog, SleepLog } from "../types";
import { DraftIndicator, EmptyState, ErrorCard, Field, JalaliDateInput, ScorePicker, SectionTitle, Segmented, Skeleton, Slider10, SubmitButton, SuggestionInput, TypingMultiInput } from "../components/ui";
import { SectionSettings } from "../components/SectionSettings";
import { FoodInsightsPanel, MealExtras, MedicationPanel, SleepInsights } from "../components/healthPanels";
import { EmotionJournalPanel } from "../components/emotionJournal";
import {
  SleepAnalyticsPanel, SleepFactorFields, SleepMorningFields,
  emptySleepFactors, emptySleepMorning, hasFactorDetail, hasMorningDetail,
  sleepFactorPayload, sleepFactorsFromLog, sleepMorningFromLog, sleepMorningPayload,
  type SleepFactorState, type SleepMorningState,
} from "../components/sleepJournal";
import { normalizeNumericText, optionalNumber } from "../lib/numbers";

type Toast = (msg: string, err?: boolean, undo?: () => void) => void;
type SleepMode = "pre_sleep" | "post_sleep";
type MealMode = "pre_meal" | "post_meal";

interface DreamRow { id: string; text: string; mood: string }
interface AwakeningRow { id: string; time: string; duration_minutes: string; note: string }
const rowId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto
  ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
const withDreamIds = (rows: unknown): DreamRow[] =>
  (Array.isArray(rows) ? rows : []).map((d: any) => ({
    id: typeof d?.id === "string" && d.id ? d.id : rowId(),
    text: d?.text ?? "", mood: d?.mood ?? "",
  }));
const withAwakeningIds = (rows: unknown): AwakeningRow[] =>
  (Array.isArray(rows) ? rows : []).map((a: any) => ({
    id: typeof a?.id === "string" && a.id ? a.id : rowId(),
    time: a?.time ?? "",
    duration_minutes: a?.duration_minutes == null ? "" : String(a.duration_minutes),
    note: a?.note ?? "",
  }));
type SleepRecord = SleepLog & {
  dreams?: { text?: string; mood?: string }[];
  awakenings?: { time?: string; duration_minutes?: number | null; note?: string }[];
};

const EATING_REASON_SUGGESTIONS = ["گرسنگی جسمی", "عادت و زمان غذا", "استرس یا احساسات", "میل به طعم خاص"];
const EATING_REASON_LABELS: Record<string, string> = {
  physical: "گرسنگی جسمی", habit: "عادت و زمان غذا",
  emotion: "استرس یا احساسات", stress_emotion: "استرس یا احساسات",
  craving: "میل به طعم خاص",
};
/** Legacy single value (or old draft) -> multi list; old "mixed" is dropped. */
const eatingReasonsOf = (value: unknown, legacy?: unknown): string[] => {
  const raw = Array.isArray(value) ? value : value ? [value] : legacy ? [legacy] : [];
  const out: string[] = [];
  for (const item of raw) {
    const v = String(item ?? "").trim();
    if (!v || v === "mixed" || v === "ترکیبی") continue;
    const label = EATING_REASON_LABELS[v] ?? v;
    if (!out.includes(label)) out.push(label);
  }
  return out;
};

const SLEEP_MOODS = [
  { value: "calm", label: "آرام" },
  { value: "refreshed", label: "سرحال" },
  { value: "tired", label: "خسته" },
  { value: "anxious", label: "مضطرب" },
  { value: "groggy", label: "گیج" },
  { value: "stressed", label: "پراسترس" },
];

/** Phase 16: mood tags by typing only (compact suggestions like trading
 *  symbols); no ready-made chip wall. Selected tags show as removable chips. */
function MoodTagInput({ selected, onChange }: { selected: string[]; onChange: (v: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const labelOf = (v: string) => SLEEP_MOODS.find((m) => m.value === v)?.label ?? v;
  const add = (raw: string) => {
    const v = raw.trim();
    if (!v) return;
    const known = SLEEP_MOODS.find((m) => m.label === v || m.value === v);
    const value = known ? known.value : v;
    if (!selected.includes(value)) onChange([...selected, value]);
    setDraft("");
  };
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-medium text-zinc-300">حال‌وهوا</div>
      {selected.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {selected.map((v) => (
            <button key={v} type="button" aria-label={`حذف حال‌وهوای ${labelOf(v)}`}
              onClick={() => onChange(selected.filter((x) => x !== v))}
              className="min-h-11 px-3.5 rounded-xl text-xs font-medium border bg-indigo-600/30 border-indigo-400 text-indigo-100 inline-flex items-center gap-1">
              {labelOf(v)} <X className="w-3.5 h-3.5" />
            </button>
          ))}
        </div>
      )}
      <SuggestionInput ariaLabel="حال‌وهوا" placeholder="تایپ کن؛ مثلاً آرام" onlyWhileTyping
        value={draft}
        onChange={(v) => {
          // Picking a suggestion adds the tag immediately.
          if (SLEEP_MOODS.some((m) => m.value === v)) add(v);
          else setDraft(v);
        }}
        suggestions={SLEEP_MOODS.filter((m) => !selected.includes(m.value))} />
      {draft.trim() && (
        <button type="button" onClick={() => add(draft)}
          className="min-h-11 px-3.5 rounded-xl text-xs font-semibold border border-indigo-500/40 bg-indigo-600/15 text-indigo-100">
          افزودن «{draft.trim()}»
        </button>
      )}
    </div>
  );
}

const MEAL_SLOTS = [
  { value: "breakfast", label: "صبحانه" },
  { value: "lunch", label: "ناهار" },
  { value: "dinner", label: "شام" },
  { value: "snack", label: "میان‌وعده" },
  { value: "pre_workout", label: "قبل تمرین" },
  { value: "post_workout", label: "بعد تمرین" },
] as const;
type MealSlot = (typeof MEAL_SLOTS)[number]["value"];
const slotLabel = (v: string) => MEAL_SLOTS.find((s) => s.value === v)?.label ?? v;

const PAGE = 10;
const scoreOrNull = (v: unknown): number | null => (typeof v === "number" && v >= 1 && v <= 5 ? v : null);
const score10OrNull = (v: unknown): number | null => (typeof v === "number" && v >= 0 && v <= 10 ? v : null);
const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** «زمان دیگر» — default is automatic now; expand only for past entries. */
function CustomTime({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(value !== "");
  useEffect(() => { if (value) setOpen(true); }, [value]);
  if (!open) {
    return (
      <button type="button" onClick={() => { setOpen(true); onChange(datetimeLocalValue()); }}
        className="min-h-11 px-3.5 rounded-xl border border-zinc-700 text-zinc-200 text-xs font-semibold">
        زمان دیگر (ثبت گذشته)
      </button>
    );
  }
  return (
    <Field label="زمان ثبت" hint="پیش‌فرض «الان» است؛ فقط برای ثبت دیرهنگام عوضش کن.">
      <div className="space-y-2">
        <JalaliDateInput withTime ariaLabel="زمان ثبت شمسی" value={value} onChange={onChange} />
        <button type="button" onClick={() => { onChange(""); setOpen(false); }}
          className="shrink-0 min-h-11 px-3.5 rounded-xl border border-zinc-700 text-zinc-200 text-xs font-semibold">
          الان
        </button>
      </div>
    </Field>
  );
}

const tsPayload = (custom: string) => (custom ? { timestamp: fromDatetimeLocal(custom) ?? undefined } : {});

export function CheckInTab({ onToast }: { onToast: Toast }) {
  const [section, setSection] = useState<"sleep" | "meal" | "meds" | "emotion">("sleep");
  const [medsKey, setMedsKey] = useState(0);
  const [sleepMode, setSleepMode] = useState<SleepMode>("pre_sleep");
  const [mealMode, setMealMode] = useState<MealMode>("pre_meal");

  /* ---- قبل خواب ---- */
  const [preEnergy, setPreEnergy] = useState<number | null>(null);
  const [preStress, setPreStress] = useState<number | null>(null);
  const [caffeine, setCaffeine] = useState(false);
  const [screen, setScreen] = useState(false);
  const [preMoods, setPreMoods] = useState<string[]>([]);
  const [preNote, setPreNote] = useState("");
  const [preTime, setPreTime] = useState("");
  /* V1.1.8 detailed journal (all optional; quick entry unchanged) */
  const [preFactors, setPreFactors] = useState<SleepFactorState>(emptySleepFactors);
  const [showPreDetail, setShowPreDetail] = useState(false);

  /* ---- بعد خواب (بیداری) ---- */
  const [postQuality, setPostQuality] = useState<number | null>(null);
  const [postEnergy, setPostEnergy] = useState<number | null>(null);
  const [postStress, setPostStress] = useState<number | null>(null);
  const [postMoods, setPostMoods] = useState<string[]>([]);
  const [dreams, setDreams] = useState<DreamRow[]>([]);
  const [awakenings, setAwakenings] = useState<AwakeningRow[]>([]);
  const [postNote, setPostNote] = useState("");
  const [postTime, setPostTime] = useState("");
  const [postFactors, setPostFactors] = useState<SleepFactorState>(emptySleepFactors);
  const [postMorning, setPostMorning] = useState<SleepMorningState>(emptySleepMorning);
  const [showPostDetail, setShowPostDetail] = useState(false);
  const [sleepRefreshKey, setSleepRefreshKey] = useState(0);

  /* ---- قبل غذا ---- */
  const [preSlot, setPreSlot] = useState<MealSlot>("lunch");
  const [preMealName, setPreMealName] = useState("");
  const [hunger, setHunger] = useState<number | null>(null);
  const [preMealEnergy, setPreMealEnergy] = useState<number | null>(null);
  const [intention, setIntention] = useState("");
  const [preMealNote, setPreMealNote] = useState("");
  const [preMealTime, setPreMealTime] = useState("");
  const [hungerScore, setHungerScore] = useState<number | null>(null);
  const [preEmotions, setPreEmotions] = useState<string[]>([]);
  const [eatingReasons, setEatingReasons] = useState<string[]>([]);
  const [preFoods, setPreFoods] = useState<string[]>([]);
  const [prePortion, setPrePortion] = useState("");

  /* ---- بعد غذا ---- */
  const [postSlot, setPostSlot] = useState<MealSlot>("lunch");
  const [postMealName, setPostMealName] = useState("");
  const [fullness, setFullness] = useState<number | null>(null);
  const [attention, setAttention] = useState<number | null>(null);
  const [distraction, setDistraction] = useState<number | null>(null);
  const [speed, setSpeed] = useState<number | null>(null);
  const [satisfaction, setSatisfaction] = useState<number | null>(null);
  const [mealQuality, setMealQuality] = useState<number | null>(null);
  const [postMealEnergy, setPostMealEnergy] = useState<number | null>(null);
  const [postMealNote, setPostMealNote] = useState("");
  const [postMealTime, setPostMealTime] = useState("");
  const [mindfulness, setMindfulness] = useState<number | null>(null);
  const [pace, setPace] = useState("");
  const [distractionScore, setDistractionScore] = useState<number | null>(null);
  const [distractionSources, setDistractionSources] = useState<string[]>([]);
  const [bodyAwareness, setBodyAwareness] = useState<number | null>(null);
  const [satietyState, setSatietyState] = useState("");
  const [enjoyment, setEnjoyment] = useState<number | null>(null);
  const [postMood, setPostMood] = useState("");
  const [noticedSatiety, setNoticedSatiety] = useState("");
  const [symptoms, setSymptoms] = useState<string[]>([]);
  const [postFoods, setPostFoods] = useState<string[]>([]);
  const [postPortion, setPostPortion] = useState("");

  const [saving, setSaving] = useState(false);
  const [editingSleep, setEditingSleep] = useState<SleepRecord | null>(null);
  const [editingMeal, setEditingMeal] = useState<MealLog | null>(null);

  /* ---- تاریخچه: هر کارت مستقل (allSettled + اسکلتون + تلاش دوباره) ---- */
  const [sleepLogs, setSleepLogs] = useState<SleepRecord[]>([]);
  const [mealLogs, setMealLogs] = useState<MealLog[]>([]);
  const [sleepState, setSleepState] = useState<{ loading: boolean; error: string; hasMore: boolean }>({ loading: true, error: "", hasMore: false });
  const [mealState, setMealState] = useState<{ loading: boolean; error: string; hasMore: boolean }>({ loading: true, error: "", hasMore: false });

  const sleepLogsRef = useRef<SleepRecord[]>([]);
  const mealLogsRef = useRef<MealLog[]>([]);
  const loadSleep = useCallback(async (beforeId?: number) => {
    setSleepState((s) => ({ ...s, loading: true, error: "" }));
    try {
      const q = beforeId ? `/api/sleep?limit=${PAGE}&before_id=${beforeId}` : `/api/sleep?limit=${PAGE}`;
      const r = await api.get<{ ok: true; items: SleepRecord[] }>(q);
      const prev = sleepLogsRef.current;
      const merged = beforeId ? [...prev, ...r.items.filter((x) => !prev.some((p) => p.id === x.id))] : r.items;
      sleepLogsRef.current = merged;
      setSleepLogs(merged);
      setSleepState({ loading: false, error: "", hasMore: r.items.length === PAGE && merged.length > (beforeId ? prev.length : 0) });
    } catch (err) {
      setSleepState((s) => ({ ...s, loading: false, error: err instanceof Error ? err.message : "خطا در بارگذاری خواب" }));
    }
  }, []);

  const loadMeals = useCallback(async (beforeId?: number) => {
    setMealState((s) => ({ ...s, loading: true, error: "" }));
    try {
      const q = beforeId ? `/api/meals?limit=${PAGE}&before_id=${beforeId}` : `/api/meals?limit=${PAGE}`;
      const r = await api.get<{ ok: true; items: MealLog[] }>(q);
      const prev = mealLogsRef.current;
      const merged = beforeId ? [...prev, ...r.items.filter((x) => !prev.some((p) => p.id === x.id))] : r.items;
      mealLogsRef.current = merged;
      setMealLogs(merged);
      setMealState({ loading: false, error: "", hasMore: r.items.length === PAGE && merged.length > (beforeId ? prev.length : 0) });
    } catch (err) {
      setMealState((s) => ({ ...s, loading: false, error: err instanceof Error ? err.message : "خطا در بارگذاری غذا" }));
    }
  }, []);

  useEffect(() => { sleepLogsRef.current = sleepLogs; }, [sleepLogs]);
  useEffect(() => { mealLogsRef.current = mealLogs; }, [mealLogs]);
  useEffect(() => {
    void Promise.allSettled([loadSleep(), loadMeals()]);
  }, [loadSleep, loadMeals]);


  /* ---- اعمال پیش‌نویس / پاک‌کردن هر پرسشنامه (لغو ویرایش، C3) ---- */
  const applyPreSleep = (d: any) => { setPreEnergy(scoreOrNull(d.preEnergy)); setPreStress(scoreOrNull(d.preStress)); setCaffeine(d.caffeine === true); setScreen(d.screen === true); setPreMoods(strArr(d.preMoods)); if (typeof d.preNote === "string") setPreNote(d.preNote); if (typeof d.preTime === "string") setPreTime(d.preTime); if (d.preFactors && typeof d.preFactors === "object") { const f = { ...emptySleepFactors(), ...d.preFactors }; setPreFactors(f); if (hasFactorDetail(f)) setShowPreDetail(true); } };
  const applyPostSleep = (d: any) => { setPostQuality(scoreOrNull(d.postQuality)); setPostEnergy(scoreOrNull(d.postEnergy)); setPostStress(scoreOrNull(d.postStress)); setPostMoods(strArr(d.postMoods)); if (Array.isArray(d.dreams)) setDreams(withDreamIds(d.dreams)); if (Array.isArray(d.awakenings)) setAwakenings(withAwakeningIds(d.awakenings)); if (typeof d.postNote === "string") setPostNote(d.postNote); if (typeof d.postTime === "string") setPostTime(d.postTime); if (d.postFactors && typeof d.postFactors === "object") setPostFactors({ ...emptySleepFactors(), ...d.postFactors }); if (d.postMorning && typeof d.postMorning === "object") { const m = { ...emptySleepMorning(), ...d.postMorning }; setPostMorning(m); if (hasMorningDetail(m)) setShowPostDetail(true); } };
  const applyPreMeal = (d: any) => { if (typeof d.preSlot === "string") setPreSlot(d.preSlot as MealSlot); if (typeof d.preMealName === "string") setPreMealName(d.preMealName); setHunger(scoreOrNull(d.hunger)); setPreMealEnergy(scoreOrNull(d.preMealEnergy)); if (typeof d.intention === "string") setIntention(d.intention); if (typeof d.preMealNote === "string") setPreMealNote(d.preMealNote); if (typeof d.preMealTime === "string") setPreMealTime(d.preMealTime); setHungerScore(score10OrNull(d.hungerScore)); setPreEmotions(strArr(d.preEmotions)); setEatingReasons(eatingReasonsOf(d.eatingReasons, d.eatingReason)); setPreFoods(strArr(d.preFoods)); if (typeof d.prePortion === "string") setPrePortion(d.prePortion); };
  const applyPostMeal = (d: any) => { if (typeof d.postSlot === "string") setPostSlot(d.postSlot as MealSlot); if (typeof d.postMealName === "string") setPostMealName(d.postMealName); setFullness(scoreOrNull(d.fullness)); setAttention(scoreOrNull(d.attention)); setDistraction(scoreOrNull(d.distraction)); setSpeed(scoreOrNull(d.speed)); setSatisfaction(scoreOrNull(d.satisfaction)); setMealQuality(scoreOrNull(d.mealQuality)); setPostMealEnergy(scoreOrNull(d.postMealEnergy)); if (typeof d.postMealNote === "string") setPostMealNote(d.postMealNote); if (typeof d.postMealTime === "string") setPostMealTime(d.postMealTime); setMindfulness(score10OrNull(d.mindfulness)); if (typeof d.pace === "string") setPace(d.pace); setDistractionScore(score10OrNull(d.distractionScore)); setDistractionSources(strArr(d.distractionSources)); setBodyAwareness(score10OrNull(d.bodyAwareness)); if (typeof d.satietyState === "string") setSatietyState(d.satietyState); setEnjoyment(score10OrNull(d.enjoyment)); if (typeof d.postMood === "string") setPostMood(d.postMood); if (typeof d.noticedSatiety === "string") setNoticedSatiety(d.noticedSatiety); setSymptoms(strArr(d.symptoms)); setPostFoods(strArr(d.postFoods)); if (typeof d.postPortion === "string") setPostPortion(d.postPortion); };
  const resetPreSleep = () => { setPreEnergy(null); setPreStress(null); setCaffeine(false); setScreen(false); setPreMoods([]); setPreNote(""); setPreTime(""); setPreFactors(emptySleepFactors()); setShowPreDetail(false); };
  const resetPostSleep = () => { setPostQuality(null); setPostEnergy(null); setPostStress(null); setPostMoods([]); setDreams([]); setAwakenings([]); setPostNote(""); setPostTime(""); setPostFactors(emptySleepFactors()); setPostMorning(emptySleepMorning()); setShowPostDetail(false); };
  const resetPreMeal = () => { setPreMealName(""); setHunger(null); setPreMealEnergy(null); setIntention(""); setPreMealNote(""); setPreMealTime(""); setHungerScore(null); setPreEmotions([]); setEatingReasons([]); setPreFoods([]); setPrePortion(""); };
  const resetPostMeal = () => { setPostMealName(""); setFullness(null); setAttention(null); setDistraction(null); setSpeed(null); setSatisfaction(null); setMealQuality(null); setPostMealEnergy(null); setPostMealNote(""); setPostMealTime(""); setMindfulness(null); setPace(""); setDistractionScore(null); setDistractionSources([]); setBodyAwareness(null); setSatietyState(""); setEnjoyment(null); setPostMood(""); setNoticedSatiety(""); setSymptoms([]); setPostFoods([]); setPostPortion(""); };
  /** Cancel edit (C3): edited record values must not stay as a new entry.
   *  Clear the form, then restore the untouched new-entry draft if any. */
  function cancelSleepEdit() {
    const type = editingSleep?.type;
    setEditingSleep(null);
    if (type === "pre_sleep") { resetPreSleep(); const d = loadDraft<any>("checkin-pre-sleep"); if (d) applyPreSleep(d); }
    if (type === "post_sleep") { resetPostSleep(); const d = loadDraft<any>("checkin-post-sleep"); if (d) applyPostSleep(d); }
  }
  function cancelMealEdit() {
    const type = editingMeal?.type;
    setEditingMeal(null);
    if (type === "pre_meal") { resetPreMeal(); const d = loadDraft<any>("checkin-pre-meal"); if (d) applyPreMeal(d); }
    if (type === "post_meal") { resetPostMeal(); const d = loadDraft<any>("checkin-post-meal"); if (d) applyPostMeal(d); }
  }

  /* ---- پیش‌نویس کامل هر پرسشنامه (در حالت ویرایش متوقف) ---- */
  const preSleepDraft = useFormDraft("checkin-pre-sleep",
    { preEnergy, preStress, caffeine, screen, preMoods, preNote, preTime, preFactors },
    preEnergy !== null || preStress !== null || caffeine || screen || preMoods.length > 0 || preNote.trim() !== "" || preTime !== "" || hasFactorDetail(preFactors),
    applyPreSleep,
    { paused: editingSleep?.type === "pre_sleep" });

  const postSleepDraft = useFormDraft("checkin-post-sleep",
    { postQuality, postEnergy, postStress, postMoods, dreams, awakenings, postNote, postTime, postFactors, postMorning },
    postQuality !== null || postEnergy !== null || postStress !== null || postMoods.length > 0 || dreams.length > 0 || awakenings.length > 0 || postNote.trim() !== "" || postTime !== "" || hasFactorDetail(postFactors) || hasMorningDetail(postMorning),
    applyPostSleep,
    { paused: editingSleep?.type === "post_sleep" });

  const preMealDraft = useFormDraft("checkin-pre-meal",
    { preSlot, preMealName, hunger, preMealEnergy, intention, preMealNote, preMealTime, hungerScore, preEmotions, eatingReasons, preFoods, prePortion },
    preMealName.trim() !== "" || hunger !== null || preMealEnergy !== null || intention.trim() !== "" || preMealNote.trim() !== "" || preMealTime !== "",
    applyPreMeal,
    { paused: editingMeal?.type === "pre_meal" });

  const postMealDraft = useFormDraft("checkin-post-meal",
    { postSlot, postMealName, fullness, attention, distraction, speed, satisfaction, mealQuality, postMealEnergy, postMealNote, postMealTime, mindfulness, pace, distractionScore, distractionSources, bodyAwareness, satietyState, enjoyment, postMood, noticedSatiety, symptoms, postFoods, postPortion },
    postMealName.trim() !== "" || fullness !== null || attention !== null || distraction !== null || speed !== null || satisfaction !== null || mealQuality !== null || postMealEnergy !== null || postMealNote.trim() !== "" || postMealTime !== "",
    applyPostMeal,
    { paused: editingMeal?.type === "post_meal" });

  /* ---- جفت‌های باز برای راهنمای بعد خواب / بعد غذا ---- */
  const openPreSleep = useMemo(() => sleepLogs.find((s) => s.type === "pre_sleep" && !sleepLogs.some((p) => p.type === "post_sleep" && p.pair_id === s.pair_id)), [sleepLogs]);
  const openPreMeal = useMemo(() => mealLogs.find((m) => m.type === "pre_meal" && !mealLogs.some((p) => p.type === "post_meal" && p.pair_id === m.pair_id)), [mealLogs]);

  function switchMealMode(mode: MealMode) {
    setMealMode(mode);
    if (mode === "post_meal" && openPreMeal && !editingMeal) {
      if (!postMealName) setPostMealName(openPreMeal.meal_name || "");
      setPostSlot((openPreMeal.meal_slot === "other" ? "lunch" : openPreMeal.meal_slot) as MealSlot);
    }
  }

  /* ---- ارسال ---- */
  async function submitSleep(skipScores = false) {
    if (!skipScores) {
      if (sleepMode === "pre_sleep" && preEnergy === null) return onToast("امتیاز انرژی را انتخاب کن، یا «بدون امتیاز» را بزن", true);
      if (sleepMode === "post_sleep" && (postQuality === null || postEnergy === null)) return onToast("کیفیت خواب و انرژی بیداری را انتخاب کن، یا «بدون امتیاز» را بزن", true);
    }
    const cleanDreams = dreams.filter((d) => d.text.trim() !== "" || d.mood.trim() !== "")
      .map((d) => ({ text: d.text.trim(), mood: d.mood.trim() }));
    const cleanAwakenings: { time: string | null; duration_minutes: number | null; note: string }[] = [];
    for (const a of awakenings.filter((x) => x.time !== "" || x.duration_minutes !== "" || x.note.trim() !== "")) {
      const mins = optionalNumber(a.duration_minutes, "مدت بیدار ماندن (دقیقه)", { min: 0, integer: true });
      if (!mins.ok) return onToast(mins.error, true);
      cleanAwakenings.push({ time: a.time || null, duration_minutes: mins.value, note: a.note.trim() });
    }
    // V1.1.8 detailed journal payload (optional; validated numbers).
    const factorResult = sleepFactorPayload(sleepMode === "pre_sleep" ? preFactors : postFactors);
    if (!factorResult.ok) return onToast(factorResult.error, true);
    // فقط فیلدهای همان لحظه؛ رویا/بیداری هرگز روی قبل خواب نمی‌نشینند.
    const payload: Record<string, unknown> = sleepMode === "pre_sleep"
      ? { energy_level: preEnergy, stress_level: preStress, caffeine_before: caffeine, screen_before: screen, mood_tags: preMoods, note: preNote.trim(), ...factorResult.payload, ...tsPayload(preTime) }
      : { quality_score: postQuality, energy_level: postEnergy, stress_level: postStress, mood_tags: postMoods,
          wake_count: cleanAwakenings.length > 0 ? cleanAwakenings.length : null,
          dreams: cleanDreams, awakenings: cleanAwakenings, note: postNote.trim(),
          ...factorResult.payload, ...sleepMorningPayload(postMorning), ...tsPayload(postTime) };
    setSaving(true);
    try {
      const res = editingSleep
        ? await api.patch<{ ok: true; duration_minutes?: number | null }>(`/api/sleep/${editingSleep.id}`, payload)
        : await api.post<{ ok: true; duration_minutes?: number | null }>("/api/sleep", { type: sleepMode, ...payload });
      haptic("success");
      if (sleepMode === "pre_sleep") { if (!editingSleep) preSleepDraft(); resetPreSleep(); const d = editingSleep ? loadDraft<any>("checkin-pre-sleep") : null; if (d) applyPreSleep(d); }
      else { if (!editingSleep) postSleepDraft(); resetPostSleep(); const d = editingSleep ? loadDraft<any>("checkin-post-sleep") : null; if (d) applyPostSleep(d); }
      const wasEditing = editingSleep !== null;
      setEditingSleep(null);
      if (wasQueued(res)) onToast("آفلاین ذخیره شد؛ در انتظار ارسال می‌ماند");
      else onToast(wasEditing ? "ویرایش خواب ذخیره شد" : sleepMode === "pre_sleep" ? "چک‌این قبل خواب ثبت شد" : `چک‌این بیداری ثبت شد${res.duration_minutes ? ` (${formatDuration(res.duration_minutes)})` : ""}`);
      setSleepRefreshKey((k) => k + 1);
      await loadSleep();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت خواب", true);
    } finally { setSaving(false); }
  }

  async function submitMeal(skipScores = false) {
    void skipScores; // Phase 17: partial meal entries are valid.
    const payload: Record<string, unknown> = mealMode === "pre_meal"
      ? { meal_slot: preSlot, meal_name: preMealName.trim(), hunger_level: hunger, energy_level: preMealEnergy, intention: intention.trim(), note: preMealNote.trim(), hunger_score: hungerScore, pre_emotions: preEmotions, eating_reasons: eatingReasons, eating_reason: eatingReasons[0] ?? "", foods: preFoods, portion_size: prePortion.trim(), ...tsPayload(preMealTime) }
      : { meal_slot: postSlot, meal_name: postMealName.trim(), fullness_level: fullness, attention_level: attention, distraction_level: distraction, eating_speed: speed, satisfaction_level: satisfaction, quality_score: mealQuality, energy_level: postMealEnergy, note: postMealNote.trim(), mindfulness_score: mindfulness, eating_pace: pace, distraction_score: distractionScore, distraction_sources: distractionSources, body_awareness_score: bodyAwareness, satiety_state: satietyState, enjoyment_score: enjoyment, post_mood: postMood, noticed_satiety: noticedSatiety, symptoms, foods: postFoods, portion_size: postPortion.trim(), ...tsPayload(postMealTime) };
    setSaving(true);
    try {
      const res = editingMeal
        ? await api.patch("/api/meals/" + editingMeal.id, payload)
        : await api.post("/api/meals", { type: mealMode, ...payload });
      haptic("success");
      if (mealMode === "pre_meal") { if (!editingMeal) preMealDraft(); resetPreMeal(); const d = editingMeal ? loadDraft<any>("checkin-pre-meal") : null; if (d) applyPreMeal(d); }
      else { if (!editingMeal) postMealDraft(); resetPostMeal(); const d = editingMeal ? loadDraft<any>("checkin-post-meal") : null; if (d) applyPostMeal(d); }
      const wasEditing = editingMeal !== null;
      setEditingMeal(null);
      onToast(wasQueued(res) ? "آفلاین ذخیره شد؛ در انتظار ارسال می‌ماند" : wasEditing ? "ویرایش غذا ذخیره شد" : mealMode === "pre_meal" ? "چک‌این قبل غذا ثبت شد" : "چک‌این بعد غذا ثبت شد");
      await loadMeals();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت غذا", true);
    } finally { setSaving(false); }
  }

  /* ---- ویرایش / حذف با بازگردانی ---- */
  function editSleep(s: SleepRecord) {
    setSection("sleep"); setSleepMode(s.type); setEditingSleep(s);
    if (s.type === "pre_sleep") {
      setPreEnergy(s.energy_level); setPreStress(s.stress_level); setCaffeine(!!s.caffeine_before);
      setScreen(!!s.screen_before); setPreMoods(s.mood_tags ?? []); setPreNote(s.note ?? ""); setPreTime(datetimeLocalValue(s.timestamp));
      const f = sleepFactorsFromLog(s); setPreFactors(f); setShowPreDetail(hasFactorDetail(f));
    } else {
      const f = sleepFactorsFromLog(s); setPostFactors(f);
      const m = sleepMorningFromLog(s); setPostMorning(m);
      setShowPostDetail(hasFactorDetail(f) || hasMorningDetail(m));
      setPostQuality(s.quality_score); setPostEnergy(s.energy_level); setPostStress(s.stress_level);
      setPostMoods(s.mood_tags ?? []); setPostNote(s.note ?? ""); setPostTime(datetimeLocalValue(s.timestamp));
      setDreams(s.dreams?.length ? withDreamIds(s.dreams)
        : s.dream_text || s.dream_mood ? [{ id: rowId(), text: s.dream_text ?? "", mood: s.dream_mood ?? "" }] : []);
      setAwakenings(s.awakenings?.length ? withAwakeningIds(s.awakenings)
        : s.awakenings_note ? [{ id: rowId(), time: "", duration_minutes: "", note: s.awakenings_note }] : []);
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function editMeal(m: MealLog) {
    setSection("meal"); setMealMode(m.type); setEditingMeal(m);
    const slot = (m.meal_slot === "other" ? "lunch" : m.meal_slot) as MealSlot;
    if (m.type === "pre_meal") {
      setPreSlot(slot); setPreMealName(m.meal_name ?? ""); setHunger(m.hunger_level);
      setPreMealEnergy(m.energy_level); setIntention(m.intention ?? ""); setPreMealNote(m.note ?? ""); setPreMealTime(datetimeLocalValue(m.timestamp));
      setHungerScore(m.hunger_score ?? null); setPreEmotions(m.pre_emotions ?? []); setEatingReasons(eatingReasonsOf(m.eating_reasons, m.eating_reason)); setPreFoods(m.foods ?? []); setPrePortion(m.portion_size ?? "");
    } else {
      setPostSlot(slot); setPostMealName(m.meal_name ?? ""); setFullness(m.fullness_level);
      setAttention(m.attention_level ?? null); setDistraction(m.distraction_level ?? null); setSpeed(m.eating_speed ?? null);
      setSatisfaction(m.satisfaction_level ?? null); setMealQuality(m.quality_score); setPostMealEnergy(m.energy_level);
      setPostMealNote(m.note ?? ""); setPostMealTime(datetimeLocalValue(m.timestamp));
      setMindfulness(m.mindfulness_score ?? null); setPace(m.eating_pace ?? ""); setDistractionScore(m.distraction_score ?? null);
      setDistractionSources(m.distraction_sources ?? []); setBodyAwareness(m.body_awareness_score ?? null); setSatietyState(m.satiety_state ?? "");
      setEnjoyment(m.enjoyment_score ?? null); setPostMood(m.post_mood ?? ""); setNoticedSatiety(m.noticed_satiety ?? "");
      setSymptoms(m.symptoms ?? []); setPostFoods(m.foods ?? []); setPostPortion(m.portion_size ?? "");
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function deleteSleep(s: SleepRecord) {
    setSleepLogs((prev) => prev.filter((x) => x.id !== s.id));
    try {
      await api.del(`/api/sleep/${s.id}`);
      haptic("light");
      onToast("رکورد خواب حذف شد", false, () => {
        void api.post(`/api/restore/sleep/${s.id}`).then(() => loadSleep())
          .catch((e) => onToast(e instanceof Error ? e.message : "بازگردانی نشد", true));
      });
    } catch (err) {
      setSleepLogs((prev) => [s, ...prev]);
      onToast(err instanceof Error ? err.message : "خطا در حذف", true);
    }
  }

  async function deleteMeal(m: MealLog) {
    setMealLogs((prev) => prev.filter((x) => x.id !== m.id));
    try {
      await api.del(`/api/meals/${m.id}`);
      haptic("light");
      onToast("رکورد غذا حذف شد", false, () => {
        void api.post(`/api/restore/meals/${m.id}`).then(() => loadMeals())
          .catch((e) => onToast(e instanceof Error ? e.message : "بازگردانی نشد", true));
      });
    } catch (err) {
      setMealLogs((prev) => [m, ...prev]);
      onToast(err instanceof Error ? err.message : "خطا در حذف", true);
    }
  }

  const slotPicker = (value: MealSlot, set: (s: MealSlot) => void) => (
    <div className="space-y-1.5">
      <div className="text-xs font-medium text-zinc-300">وعده</div>
      <div className="grid grid-cols-3 gap-1.5">
        {MEAL_SLOTS.map((slot) => (
          <button key={slot.value} type="button" aria-pressed={value === slot.value} onClick={() => set(slot.value)}
            className={`min-h-11 rounded-xl text-xs font-semibold border ${value === slot.value ? "bg-amber-600/25 border-amber-400 text-amber-100" : "bg-zinc-950/60 border-zinc-700/80 text-zinc-300"}`}>
            {slot.label}
          </button>
        ))}
      </div>
    </div>
  );

  const choiceRow = (label: string, value: string, set: (v: string) => void, options: [string, string][]) => (
    <div className="space-y-1.5">
      <div className="text-xs font-medium text-zinc-300">{label}</div>
      <div className="flex flex-wrap gap-1.5">
        {options.map(([v, l]) => (
          <button key={v} type="button" aria-pressed={value === v} onClick={() => set(value === v ? "" : v)}
            className={`min-h-11 px-3.5 rounded-xl text-xs font-semibold border ${value === v ? "bg-amber-600/25 border-amber-400 text-amber-100" : "bg-zinc-950/60 border-zinc-700/80 text-zinc-300"}`}>{l}</button>
        ))}
      </div>
    </div>
  );

  const submitRow = (label: string, variant: "primary" | "sky" | "warning" | "success", submit: (skip: boolean) => void, editing: boolean, cancel: () => void) => (
    <div className="space-y-2">
      <SubmitButton variant={variant} loading={saving} onClick={() => submit(false)}>
        {editing ? "ذخیره ویرایش" : label}
      </SubmitButton>
      <div className="flex gap-2">
        <button type="button" onClick={() => submit(true)} disabled={saving}
          className="flex-1 min-h-11 rounded-xl border border-zinc-700 text-zinc-200 text-xs font-semibold disabled:opacity-50">
          بدون امتیاز ثبت کن
        </button>
        {editing && (
          <button type="button" onClick={cancel}
            className="flex-1 min-h-11 rounded-xl border border-rose-500/50 text-rose-200 text-xs font-semibold">
            لغو ویرایش
          </button>
        )}
      </div>
    </div>
  );

  const recordActions = (onEdit: () => void, onDelete: () => void) => (
    <div className="flex gap-1.5">
      <button type="button" onClick={onEdit} aria-label="ویرایش رکورد"
        className="flex-1 min-h-11 px-2 rounded-xl bg-indigo-600/20 border border-indigo-500/40 text-indigo-100 inline-flex items-center justify-center gap-1 text-xs font-semibold">
        <Pencil className="w-4 h-4" /> ویرایش
      </button>
      <button type="button" onClick={onDelete} aria-label="حذف رکورد"
        className="flex-1 min-h-11 px-2 rounded-xl bg-rose-600/15 border border-rose-500/40 text-rose-200 inline-flex items-center justify-center gap-1 text-xs font-semibold">
        <Trash2 className="w-4 h-4" /> حذف
      </button>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-extrabold">🩺 سلامت</h2>
        <SectionSettings title="سلامت" onToast={onToast} onChanged={() => setMedsKey((k) => k + 1)}
          groups={[{ title: "قرص‌ها", source: "app", kind: "pill" }, { title: "مکمل‌ها", source: "app", kind: "supplement" }]}
          defaults={[{ key: "timezone", label: "منطقه زمانی", type: "timezone" }]} />
      </div>

      <Segmented label="بخش" value={section} onChange={setSection}
        options={[{ value: "sleep", label: "🌙 خواب" }, { value: "meal", label: "🍽 تغذیه" }, { value: "meds", label: "💊 قرص" }, { value: "emotion", label: "💗 احساس" }]} />

      {section === "meds" && (
        <>
          <MedicationPanel key={medsKey} onToast={onToast} />
        </>
      )}
      {section === "emotion" && <EmotionJournalPanel onToast={onToast} />}

      {section === "meds" || section === "emotion" ? null : section === "sleep" ? (
        <>
          <Segmented label="پرسشنامه خواب" value={sleepMode} color="sky"
            onChange={(m) => { if (editingSleep && editingSleep.type !== m) cancelSleepEdit(); setSleepMode(m); }}
            options={[{ value: "pre_sleep", label: "قبل خواب" }, { value: "post_sleep", label: "بعد خواب (بیداری)" }]} />

          {sleepMode === "pre_sleep" ? (
            <div className="card p-4 space-y-3.5">
              <SectionTitle>{editingSleep ? "ویرایش قبل خواب" : "قبل خواب"}</SectionTitle>
              <ScorePicker label="سطح انرژی / خستگی" required value={preEnergy} onChange={setPreEnergy} onClear={() => setPreEnergy(null)} color="indigo" />
              <ScorePicker label="سطح استرس" value={preStress} onChange={setPreStress} onClear={() => setPreStress(null)} color="rose" />
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-zinc-300">قبل خواب</div>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" aria-pressed={caffeine} onClick={() => setCaffeine(!caffeine)}
                    className={`min-h-11 px-3.5 rounded-xl text-xs font-semibold border ${caffeine ? "bg-amber-600/25 border-amber-400 text-amber-100" : "bg-zinc-950/60 border-zinc-700/80 text-zinc-300"}`}>
                    کافئین خوردم
                  </button>
                  <button type="button" aria-pressed={screen} onClick={() => setScreen(!screen)}
                    className={`min-h-11 px-3.5 rounded-xl text-xs font-semibold border ${screen ? "bg-rose-600/25 border-rose-400 text-rose-100" : "bg-zinc-950/60 border-zinc-700/80 text-zinc-300"}`}>
                    صفحه‌نمایش داشتم
                  </button>
                </div>
              </div>
              <MoodTagInput selected={preMoods} onChange={setPreMoods} />
              <Field label="نیت / یادداشت کوتاه">
                <input className="input-base" placeholder="مثلاً فردا ۷ بیدار می‌شم" value={preNote} onChange={(e) => setPreNote(e.target.value)} />
              </Field>
              <button type="button" aria-expanded={showPreDetail} onClick={() => setShowPreDetail(!showPreDetail)}
                className="w-full min-h-11 rounded-xl border border-zinc-700 text-zinc-100 text-xs font-bold">
                {showPreDetail ? "بستن جزئیات عامل‌های امشب" : "جزئیات بیشتر: عامل‌های امشب (اختیاری)"}
              </button>
              {showPreDetail && (
                <div className="border-t border-zinc-800 pt-3">
                  <SleepFactorFields value={preFactors} onChange={setPreFactors} />
                </div>
              )}
              <CustomTime value={preTime} onChange={setPreTime} />
              <DraftIndicator dirty={preSleepDraft.dirty} restored={preSleepDraft.restored} />
              {submitRow("ثبت قبل خواب", "primary", submitSleep, editingSleep?.type === "pre_sleep", cancelSleepEdit)}
            </div>
          ) : (
            <div className="card p-4 space-y-3.5">
              <SectionTitle>{editingSleep ? "ویرایش بیداری" : "بعد خواب (بیداری)"}</SectionTitle>
              {openPreSleep && !editingSleep && (
                <p className="text-xs text-zinc-300">قبل خواب: {formatDateShort(openPreSleep.timestamp)}، {formatTime(openPreSleep.timestamp)}
                  {" "}• تا الان حدود {formatDuration(Math.max(0, Math.round((Date.now() - new Date(openPreSleep.timestamp).getTime()) / 60000)))}</p>
              )}
              <ScorePicker label="کیفیت خواب" required value={postQuality} onChange={setPostQuality} onClear={() => setPostQuality(null)} color="sky" />
              <ScorePicker label="انرژی هنگام بیداری" required value={postEnergy} onChange={setPostEnergy} onClear={() => setPostEnergy(null)} color="indigo" />
              <ScorePicker label="سطح استرس" value={postStress} onChange={setPostStress} onClear={() => setPostStress(null)} color="rose" />
              <MoodTagInput selected={postMoods} onChange={setPostMoods} />

              <div className="space-y-2">
                <div className="text-xs font-medium text-zinc-300">رویا (اختیاری)</div>
                {dreams.map((d, i) => (
                  <div key={d.id} className="glass-row rounded-2xl p-3 space-y-2">
                    <Field label={`رویای ${i + 1}`}>
                      <textarea className="input-base" rows={2} placeholder="رویا چه بود؟" value={d.text}
                        onChange={(e) => setDreams(dreams.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
                    </Field>
                    <Field label="حس رویا">
                      <input className="input-base" placeholder="مثلاً آرام، عجیب، ترسناک" value={d.mood}
                        onChange={(e) => setDreams(dreams.map((x, j) => (j === i ? { ...x, mood: e.target.value } : x)))} />
                    </Field>
                    <button type="button" onClick={() => setDreams(dreams.filter((_, j) => j !== i))}
                      className="min-h-11 px-3 rounded-xl border border-rose-500/50 text-rose-200 text-xs font-semibold inline-flex items-center gap-1">
                      <X className="w-4 h-4" /> حذف این رویا
                    </button>
                  </div>
                ))}
                <button type="button" onClick={() => setDreams([...dreams, { id: rowId(), text: "", mood: "" }])}
                  className="w-full min-h-11 rounded-xl border border-dashed border-zinc-600 text-zinc-200 text-sm font-semibold inline-flex items-center justify-center gap-1.5">
                  <Plus className="w-4 h-4" /> افزودن رویا
                </button>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-medium text-zinc-300">بیداری وسط خواب (اختیاری)</div>
                {awakenings.map((a, i) => (
                  <div key={a.id} className="glass-row rounded-2xl p-3 space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <Field label="ساعت تقریبی">
                        <input type="time" dir="ltr" className="input-base" value={a.time} aria-label="ساعت تقریبی بیداری"
                          onChange={(e) => setAwakenings(awakenings.map((x, j) => (j === i ? { ...x, time: e.target.value } : x)))} />
                      </Field>
                      <Field label="مدت بیدار ماندن (دقیقه)">
                        <input dir="ltr" inputMode="numeric" className="input-base" placeholder="مثلاً ۱۵" value={a.duration_minutes}
                          onChange={(e) => setAwakenings(awakenings.map((x, j) => (j === i ? { ...x, duration_minutes: normalizeNumericText(e.target.value) } : x)))} />
                      </Field>
                    </div>
                    <Field label="یادداشت بیداری">
                      <input className="input-base" placeholder="اختیاری" value={a.note}
                        onChange={(e) => setAwakenings(awakenings.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))} />
                    </Field>
                    <button type="button" onClick={() => setAwakenings(awakenings.filter((_, j) => j !== i))}
                      className="min-h-11 px-3 rounded-xl border border-rose-500/50 text-rose-200 text-xs font-semibold inline-flex items-center gap-1">
                      <X className="w-4 h-4" /> حذف این بیداری
                    </button>
                  </div>
                ))}
                <button type="button" onClick={() => setAwakenings([...awakenings, { id: rowId(), time: "", duration_minutes: "", note: "" }])}
                  className="w-full min-h-11 rounded-xl border border-dashed border-zinc-600 text-zinc-200 text-sm font-semibold inline-flex items-center justify-center gap-1.5">
                  <Plus className="w-4 h-4" /> افزودن بیداری
                </button>
              </div>

              <Field label="یادداشت بیداری">
                <input className="input-base" placeholder="اختیاری" value={postNote} onChange={(e) => setPostNote(e.target.value)} />
              </Field>
              <button type="button" aria-expanded={showPostDetail} onClick={() => setShowPostDetail(!showPostDetail)}
                className="w-full min-h-11 rounded-xl border border-zinc-700 text-zinc-100 text-xs font-bold">
                {showPostDetail ? "بستن جزئیات خواب و وضعیت صبح" : "جزئیات بیشتر: ساعت‌ها، کیفیت ۱ تا ۱۰ و وضعیت صبح (اختیاری)"}
              </button>
              {showPostDetail && (
                <div className="border-t border-zinc-800 pt-3 space-y-4">
                  <SleepMorningFields value={postMorning} onChange={setPostMorning} />
                  <div className="border-t border-zinc-800 pt-3">
                    <div className="text-xs font-semibold text-zinc-200 mb-2">عامل‌های دیشب (اگر قبل خواب ثبت نشده)</div>
                    <SleepFactorFields value={postFactors} onChange={setPostFactors} />
                  </div>
                </div>
              )}
              <CustomTime value={postTime} onChange={setPostTime} />
              <DraftIndicator dirty={postSleepDraft.dirty} restored={postSleepDraft.restored} />
              {submitRow("ثبت بیداری", "sky", submitSleep, editingSleep?.type === "post_sleep", cancelSleepEdit)}
            </div>
          )}

          <SleepAnalyticsPanel onToast={onToast} refreshKey={sleepRefreshKey}
            onEditLog={(id) => { const rec = sleepLogs.find((x) => x.id === id); if (rec) editSleep(rec); else onToast("این رکورد در فهرست فعلی نیست؛ از تاریخچه پایین پیداش کن", true); }} />
          <SleepInsights logs={sleepLogs} onToast={onToast} onChanged={() => { setSleepRefreshKey((k) => k + 1); void loadSleep(); }} />
          <div className="space-y-2">
            <SectionTitle>آخرین لاگ‌های خواب</SectionTitle>
            {sleepState.loading && sleepLogs.length === 0 ? <Skeleton rows={3} />
              : sleepState.error && sleepLogs.length === 0 ? <ErrorCard message={sleepState.error} onRetry={() => loadSleep()} />
              : sleepLogs.length === 0 ? <EmptyState title="هنوز لاگ خوابی نیست" hint="اولین چک‌این قبل خواب یا بیداری را همین بالا ثبت کن." />
              : sleepLogs.map((s) => (
                <div key={s.id} className="card p-3.5 space-y-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-sm flex flex-wrap items-center gap-2">
                      <span className={s.type === "pre_sleep" ? "text-indigo-300" : "text-sky-300"}>
                        {s.type === "pre_sleep" ? "قبل خواب" : "بیداری"}
                      </span>
                      <span className="text-zinc-300 text-xs">{formatDateShort(s.timestamp)}، {formatTime(s.timestamp)}</span>
                    </div>
                    <div className="text-xs text-zinc-300 mt-1 tabular-nums leading-6">
                      انرژی: {s.energy_level ?? "—"}/5 • استرس: {s.stress_level ?? "—"}/5
                      {s.quality_score ? ` • کیفیت: ${s.quality_score}/5` : ""}
                      {s.quality_overall_score ? ` • کیفیت کلی: ${s.quality_overall_score}/10` : ""}
                      {s.duration_minutes ? ` • مدت: ${formatDuration(s.duration_minutes)}` : ""}
                      {s.efficiency_pct ? ` • بازده: ${s.efficiency_pct}٪` : ""}
                      {s.awakenings_count ? ` • بیداری: ${s.awakenings_count}` : s.wake_count ? ` • بیداری: ${s.wake_count}` : ""}
                      {s.awakenings_total_minutes ? ` (${s.awakenings_total_minutes} دقیقه)` : ""}
                    </div>
                    {(s.dreams?.length ? s.dreams.map((d) => d.text).filter(Boolean).join("؛ ") : s.dream_text) && (
                      <div className="text-xs text-zinc-400 mt-0.5 leading-6">رویا: {s.dreams?.length ? s.dreams.map((d) => d.text).filter(Boolean).join("؛ ") : s.dream_text}</div>
                    )}
                    {s.note && <div className="text-xs text-zinc-400 mt-0.5 leading-6">{s.note}</div>}
                  </div>
                  {recordActions(() => editSleep(s), () => deleteSleep(s))}
                </div>
              ))}
            {sleepState.error && sleepLogs.length > 0 && <ErrorCard message={sleepState.error} onRetry={() => loadSleep()} />}
            {sleepState.hasMore && (
              <button type="button" disabled={sleepState.loading}
                onClick={() => loadSleep(sleepLogs[sleepLogs.length - 1]?.id)}
                className="w-full min-h-11 rounded-xl border border-zinc-700 text-zinc-100 text-sm font-semibold disabled:opacity-50">
                {sleepState.loading ? "در حال بارگذاری..." : "نمایش بیشتر"}
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <Segmented label="پرسشنامه غذا" value={mealMode} color="amber"
            onChange={(m) => { if (editingMeal && editingMeal.type !== m) cancelMealEdit(); switchMealMode(m); }}
            options={[{ value: "pre_meal", label: "قبل غذا" }, { value: "post_meal", label: "بعد غذا" }]} />

          {mealMode === "pre_meal" ? (
            <div className="card p-4 space-y-3.5">
              <SectionTitle>{editingMeal ? "ویرایش قبل غذا" : "قبل غذا"}</SectionTitle>
              {slotPicker(preSlot, setPreSlot)}
              <Field label="نام غذا">
                <input className="input-base" placeholder="مثلاً مرغ و برنج" value={preMealName} onChange={(e) => setPreMealName(e.target.value)} />
              </Field>
              <Slider10 label="گرسنگی جسمی" value={hungerScore} onChange={setHungerScore} lowLabel="اصلاً گرسنه نیستم" highLabel="بسیار گرسنه‌ام" />
              <TypingMultiInput label="احساس فعلی" selected={preEmotions} onChange={setPreEmotions}
                suggestions={["آرامش", "استرس", "اضطراب", "خستگی", "بی‌حوصلگی", "ناراحتی", "عصبانیت", "خوشحالی", "هیجان"]} placeholder="تایپ کن؛ مثلاً استرس" />
              <TypingMultiInput label="دلیل تمایل به غذا (چند دلیل هم می‌شود)" selected={eatingReasons} onChange={setEatingReasons}
                suggestions={EATING_REASON_SUGGESTIONS} placeholder="تایپ کن؛ مثلاً گرسنگی جسمی" />
              <TypingMultiInput label="مواد غذایی (اختیاری)" selected={preFoods} onChange={setPreFoods}
                suggestions={["برنج", "مرغ", "نان", "تخم‌مرغ", "سالاد", "ماست", "سوپ", "میوه"]} placeholder="تایپ کن و اضافه کن" />
              <Field label="حجم تقریبی (اختیاری)"><input className="input-base" placeholder="مثلاً یک بشقاب متوسط" value={prePortion} onChange={(e) => setPrePortion(e.target.value)} /></Field>
              <ScorePicker label="سطح انرژی فعلی" value={preMealEnergy} onChange={setPreMealEnergy} onClear={() => setPreMealEnergy(null)} color="indigo" />
              <MealExtras logs={mealLogs}
                onRepeat={(m) => { setPreMealName(m.meal_name || ""); setPreSlot((m.meal_slot === "other" ? "lunch" : m.meal_slot) as MealSlot); onToast("غذای قبلی تکرار شد"); }} />
              <Field label="نیت قبل غذا">
                <SuggestionInput ariaLabel="نیت قبل غذا" onlyWhileTyping placeholder="تایپ کن؛ یا نیت شخصی بنویس" value={intention} onChange={setIntention}
                  suggestions={["قرار نیست عجله کنم", "به طعم و بو و بافت غذا توجه می‌کنم", "بین لقمه‌ها مکث می‌کنم", "به نشانه‌های سیری بدنم توجه می‌کنم", "قرار نیست تمام بشقاب را بخورم"].map((x) => ({ value: x }))} />
              </Field>
              <Field label="یادداشت">
                <input className="input-base" placeholder="اختیاری" value={preMealNote} onChange={(e) => setPreMealNote(e.target.value)} />
              </Field>
              <CustomTime value={preMealTime} onChange={setPreMealTime} />
              <DraftIndicator dirty={preMealDraft.dirty} restored={preMealDraft.restored} />
              {submitRow("ثبت قبل غذا", "warning", submitMeal, editingMeal?.type === "pre_meal", cancelMealEdit)}
            </div>
          ) : (
            <div className="card p-4 space-y-3.5">
              <SectionTitle>{editingMeal ? "ویرایش بعد غذا" : "بعد غذا"}</SectionTitle>
              {openPreMeal && !editingMeal && (
                <p className="text-xs text-zinc-300">وعده قبل: {slotLabel(openPreMeal.meal_slot)}
                  {openPreMeal.meal_name ? ` — ${openPreMeal.meal_name}` : ""}، {formatTime(openPreMeal.timestamp)}</p>
              )}
              {slotPicker(postSlot, setPostSlot)}
              <Field label="نام غذا">
                <input className="input-base" placeholder="مثلاً مرغ و برنج" value={postMealName} onChange={(e) => setPostMealName(e.target.value)} />
              </Field>
              <Slider10 label="آگاهی هنگام غذا خوردن" value={mindfulness} onChange={setMindfulness} lowLabel="بدون حضور ذهن" highLabel="کاملاً حاضر" />
              {choiceRow("سرعت غذا خوردن", pace, setPace, [["very_fast", "خیلی سریع و با عجله"], ["medium", "متوسط"], ["slow", "آرام و با مکث"], ["very_slow", "بسیار آرام"]])}
              <Slider10 label="میزان حواس‌پرتی" value={distractionScore} onChange={setDistractionScore} lowLabel="بدون حواس‌پرتی" highLabel="حواس‌پرتی بسیار زیاد" />
              <TypingMultiInput label="عوامل حواس‌پرتی" selected={distractionSources} onChange={setDistractionSources}
                suggestions={["موبایل", "تلویزیون یا فیلم", "فکر و خیال", "صحبت با دیگران", "عجله و مشغله ذهنی", "سایر", "هیچ‌کدام"]} placeholder="تایپ کن؛ مثلاً موبایل" />
              <Slider10 label="آگاهی از نشانه‌های بدن" value={bodyAwareness} onChange={setBodyAwareness} lowLabel="کم" highLabel="زیاد" />
              {choiceRow("وضعیت سیری", satietyState, setSatietyState, [["still_hungry", "هنوز گرسنه‌ام"], ["enough", "به‌اندازه کافی سیرم"], ["too_full", "بیش از حد سیرم"], ["heavy", "احساس سنگینی دارم"]])}
              <Slider10 label="لذت از غذا" value={enjoyment} onChange={setEnjoyment} lowLabel="کم" highLabel="زیاد" />
              {choiceRow("احساس بعد غذا", postMood, setPostMood, [["calm", "رضایت و آرامش"], ["sleepy", "سنگینی و خواب‌آلودگی"], ["guilt", "احساس گناه"], ["still_craving", "هنوز میل به خوردن دارم"], ["neutral", "خنثی و معمولی"], ["other", "سایر"]])}
              {choiceRow("لحظه سیری را متوجه شدم؟", noticedSatiety, setNoticedSatiety, [["yes", "بله"], ["no", "خیر"], ["unsure", "مطمئن نیستم"]])}
              <TypingMultiInput label="مواد غذایی (اختیاری)" selected={postFoods} onChange={setPostFoods}
                suggestions={["برنج", "مرغ", "نان", "تخم‌مرغ", "سالاد", "ماست", "سوپ", "میوه"]} placeholder="تایپ کن و اضافه کن" />
              <Field label="حجم تقریبی (اختیاری)"><input className="input-base" placeholder="مثلاً یک بشقاب متوسط" value={postPortion} onChange={(e) => setPostPortion(e.target.value)} /></Field>
              <ScorePicker label="کیفیت / سلامت وعده" value={mealQuality} onChange={setMealQuality} onClear={() => setMealQuality(null)} color="sky" />
              <ScorePicker label="انرژی بعد غذا" value={postMealEnergy} onChange={setPostMealEnergy} onClear={() => setPostMealEnergy(null)} color="indigo" />
              <MealExtras logs={mealLogs} symptoms={symptoms} setSymptoms={setSymptoms}
                onRepeat={(m) => { setPostMealName(m.meal_name || ""); setPostSlot((m.meal_slot === "other" ? "lunch" : m.meal_slot) as MealSlot); onToast("غذای قبلی تکرار شد؛ امتیازها را تازه انتخاب کن"); }} />
              <Field label="یادداشت">
                <input className="input-base" placeholder="اختیاری" value={postMealNote} onChange={(e) => setPostMealNote(e.target.value)} />
              </Field>
              <CustomTime value={postMealTime} onChange={setPostMealTime} />
              <DraftIndicator dirty={postMealDraft.dirty} restored={postMealDraft.restored} />
              {submitRow("ثبت بعد غذا", "success", submitMeal, editingMeal?.type === "post_meal", cancelMealEdit)}
            </div>
          )}

          <FoodInsightsPanel />
          <div className="space-y-2">
            <SectionTitle>آخرین لاگ‌های تغذیه</SectionTitle>
            {mealState.loading && mealLogs.length === 0 ? <Skeleton rows={3} />
              : mealState.error && mealLogs.length === 0 ? <ErrorCard message={mealState.error} onRetry={() => loadMeals()} />
              : mealLogs.length === 0 ? <EmptyState title="هنوز لاگ غذایی نیست" hint="اولین چک‌این قبل یا بعد غذا را همین بالا ثبت کن." />
              : mealLogs.map((m) => (
                <div key={m.id} className="card p-3.5 space-y-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-sm flex flex-wrap items-center gap-2">
                      <span className={m.type === "pre_meal" ? "text-amber-300" : "text-emerald-300"}>
                        {m.type === "pre_meal" ? "قبل غذا" : "بعد غذا"}
                      </span>
                      <span className="text-zinc-100">{m.meal_name || slotLabel(m.meal_slot)}</span>
                      <span className="text-zinc-300 text-xs">{formatDateShort(m.timestamp)}، {formatTime(m.timestamp)}</span>
                    </div>
                    <div className="text-xs text-zinc-300 mt-1 tabular-nums leading-6">
                      انرژی: {m.energy_level ?? "—"}/5
                      {m.hunger_level ? ` • گرسنگی: ${m.hunger_level}/5` : ""}
                      {m.fullness_level ? ` • سیری: ${m.fullness_level}/5` : ""}
                      {m.attention_level ? ` • توجه: ${m.attention_level}/5` : ""}
                      {m.satisfaction_level ? ` • رضایت: ${m.satisfaction_level}/5` : ""}
                    </div>
                    {m.note && <div className="text-xs text-zinc-400 mt-0.5 leading-6">{m.note}</div>}
                  </div>
                  {recordActions(() => editMeal(m), () => deleteMeal(m))}
                </div>
              ))}
            {mealState.error && mealLogs.length > 0 && <ErrorCard message={mealState.error} onRetry={() => loadMeals()} />}
            {mealState.hasMore && (
              <button type="button" disabled={mealState.loading}
                onClick={() => loadMeals(mealLogs[mealLogs.length - 1]?.id)}
                className="w-full min-h-11 rounded-xl border border-zinc-700 text-zinc-100 text-sm font-semibold disabled:opacity-50">
                {mealState.loading ? "در حال بارگذاری..." : "نمایش بیشتر"}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
