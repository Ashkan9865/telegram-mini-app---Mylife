import React, { useCallback, useEffect, useState } from "react";
import { Moon, Utensils, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { formatDuration, formatTimeTehran } from "../lib/format";
import { haptic } from "../lib/telegram";
import { useFormDraft } from "../lib/draft";
import type { MealLog, SleepLog } from "../types";
import { ChipMultiSelect, ScorePicker, SectionTitle, SubmitButton } from "../components/ui";

const SLEEP_MOODS = [
  { value: "calm", label: "آرام" },
  { value: "refreshed", label: "سرحال" },
  { value: "tired", label: "خسته" },
  { value: "anxious", label: "مضطرب" },
  { value: "groggy", label: "گیج" },
  { value: "stressed", label: "پراسترس" },
];

const MEAL_SLOTS = [
  { value: "breakfast", label: "صبحانه" },
  { value: "lunch", label: "ناهار" },
  { value: "dinner", label: "شام" },
  { value: "snack", label: "میان‌وعده" },
  { value: "pre_workout", label: "قبل تمرین" },
  { value: "post_workout", label: "بعد تمرین" },
] as const;

export function CheckInTab({ onToast }: { onToast: (msg: string, err?: boolean) => void }) {
  const [section, setSection] = useState<"sleep" | "meal">("sleep");

  // Completely isolated Sleep state
  const [sleepEnergy, setSleepEnergy] = useState<number>(3);
  const [sleepStress, setSleepStress] = useState<number>(2);
  const [sleepQuality, setSleepQuality] = useState<number>(3);
  const [wakeCount, setWakeCount] = useState("");
  const [caffeine, setCaffeine] = useState(false);
  const [screen, setScreen] = useState(false);
  const [sleepMoods, setSleepMoods] = useState<string[]>([]);
  const [sleepNote, setSleepNote] = useState("");
  const [sleepSaving, setSleepSaving] = useState(false);
  const [sleepLogs, setSleepLogs] = useState<SleepLog[]>([]);

  // Completely isolated Meal state
  const [mealSlot, setMealSlot] = useState<MealLog["meal_slot"]>("lunch");
  const [mealName, setMealName] = useState("");
  const [hungerLevel, setHungerLevel] = useState<number>(3);
  const [fullnessLevel, setFullnessLevel] = useState<number>(4);
  const [mealEnergy, setMealEnergy] = useState<number>(3);
  const [mealQuality, setMealQuality] = useState<number>(3);
  const [mealNote, setMealNote] = useState("");
  const [mealSaving, setMealSaving] = useState(false);
  const [mealLogs, setMealLogs] = useState<MealLog[]>([]);

  // Phase 2 drafts: survive tab switch / app close; cleared after save.
  const sleepDirty = sleepNote.trim() !== "" || sleepMoods.length > 0 || wakeCount !== "" || caffeine || screen;
  const clearSleepDraft = useFormDraft(
    "checkin-sleep",
    { sleepEnergy, sleepStress, sleepQuality, wakeCount, caffeine, screen, sleepMoods, sleepNote },
    sleepDirty,
    (d) => {
      if (typeof d.sleepEnergy === "number") setSleepEnergy(d.sleepEnergy);
      if (typeof d.sleepStress === "number") setSleepStress(d.sleepStress);
      if (typeof d.sleepQuality === "number") setSleepQuality(d.sleepQuality);
      if (typeof d.wakeCount === "string") setWakeCount(d.wakeCount);
      if (typeof d.caffeine === "boolean") setCaffeine(d.caffeine);
      if (typeof d.screen === "boolean") setScreen(d.screen);
      if (Array.isArray(d.sleepMoods)) setSleepMoods(d.sleepMoods as string[]);
      if (typeof d.sleepNote === "string") setSleepNote(d.sleepNote);
    }
  );
  const mealDirty = mealName.trim() !== "" || mealNote.trim() !== "";
  const clearMealDraft = useFormDraft(
    "checkin-meal",
    { mealSlot, mealName, hungerLevel, fullnessLevel, mealEnergy, mealQuality, mealNote },
    mealDirty,
    (d) => {
      if (typeof d.mealSlot === "string") setMealSlot(d.mealSlot as MealLog["meal_slot"]);
      if (typeof d.mealName === "string") setMealName(d.mealName);
      if (typeof d.hungerLevel === "number") setHungerLevel(d.hungerLevel);
      if (typeof d.fullnessLevel === "number") setFullnessLevel(d.fullnessLevel);
      if (typeof d.mealEnergy === "number") setMealEnergy(d.mealEnergy);
      if (typeof d.mealQuality === "number") setMealQuality(d.mealQuality);
      if (typeof d.mealNote === "string") setMealNote(d.mealNote);
    }
  );

  const loadHistory = useCallback(async () => {
    try {
      const [s, m] = await Promise.all([
        api.get<{ ok: true; items: SleepLog[] }>("/api/sleep?limit=10"),
        api.get<{ ok: true; items: MealLog[] }>("/api/meals?limit=10"),
      ]);
      setSleepLogs(s.items);
      setMealLogs(m.items);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در بارگذاری چک‌این‌ها", true);
    }
  }, [onToast]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  async function submitSleep(type: "pre_sleep" | "post_sleep") {
    setSleepSaving(true);
    try {
      const res = await api.post<{ duration_minutes: number | null }>("/api/sleep", {
        type,
        energy_level: sleepEnergy,
        stress_level: sleepStress,
        quality_score: type === "post_sleep" ? sleepQuality : null,
        wake_count: type === "post_sleep" && wakeCount !== "" ? Number(wakeCount) : null,
        caffeine_before: type === "pre_sleep" ? caffeine : false,
        screen_before: type === "pre_sleep" ? screen : false,
        mood_tags: sleepMoods,
        note: sleepNote.trim(),
      });
      haptic("success");
      clearSleepDraft();
      setSleepNote("");
      setSleepMoods([]);
      setWakeCount("");
      const durMsg = res.duration_minutes ? ` (${formatDuration(res.duration_minutes)})` : "";
      onToast(type === "pre_sleep" ? "چک‌این قبل خواب ثبت شد" : `چک‌این بیداری ثبت شد${durMsg}`);
      await loadHistory();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت خواب", true);
    } finally {
      setSleepSaving(false);
    }
  }

  async function submitMeal(type: "pre_meal" | "post_meal") {
    setMealSaving(true);
    try {
      await api.post("/api/meals", {
        type,
        meal_slot: mealSlot,
        meal_name: mealName.trim(),
        hunger_level: type === "pre_meal" ? hungerLevel : null,
        fullness_level: type === "post_meal" ? fullnessLevel : null,
        energy_level: mealEnergy,
        quality_score: type === "post_meal" ? mealQuality : null,
        note: mealNote.trim(),
      });
      haptic("success");
      clearMealDraft();
      setMealNote("");
      if (type === "post_meal") setMealName("");
      onToast(type === "pre_meal" ? "چک‌این قبل غذا ثبت شد" : "چک‌این بعد غذا ثبت شد");
      await loadHistory();
    } catch (err) {
      haptic("error");
      onToast(err instanceof Error ? err.message : "خطا در ثبت غذا", true);
    } finally {
      setMealSaving(false);
    }
  }

  async function deleteSleep(id: number) {
    try {
      await api.del(`/api/sleep/${id}`);
      setSleepLogs((prev) => prev.filter((x) => x.id !== id));
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در حذف", true);
    }
  }

  async function deleteMeal(id: number) {
    try {
      await api.del(`/api/meals/${id}`);
      setMealLogs((prev) => prev.filter((x) => x.id !== id));
    } catch (err) {
      onToast(err instanceof Error ? err.message : "خطا در حذف", true);
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 card p-1.5">
        <button
          type="button"
          onClick={() => setSection("sleep")}
          className={`py-2 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
            section === "sleep" ? "bg-indigo-600 text-white" : "text-zinc-400"
          }`}
        >
          <Moon className="w-4 h-4" /> خواب
        </button>
        <button
          type="button"
          onClick={() => setSection("meal")}
          className={`py-2 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
            section === "meal" ? "bg-amber-600 text-white" : "text-zinc-400"
          }`}
        >
          <Utensils className="w-4 h-4" /> تغذیه
        </button>
      </div>

      {section === "sleep" ? (
        <>
          <div className="card p-4 space-y-3.5">
            <SectionTitle>چک‌این خواب (قبل / بعد جفت‌شده)</SectionTitle>
            <ScorePicker label="سطح انرژی / سرحالی" value={sleepEnergy} onChange={setSleepEnergy} color="indigo" />
            <ScorePicker label="سطح استرس" value={sleepStress} onChange={setSleepStress} color="rose" />
            <ScorePicker label="کیفیت خواب (برای بیداری)" value={sleepQuality} onChange={setSleepQuality} color="sky" />

            <div className="flex flex-wrap gap-2 text-xs">
              <button
                type="button"
                onClick={() => setCaffeine(!caffeine)}
                className={`px-3 py-1.5 rounded-lg border ${
                  caffeine ? "bg-amber-600/20 border-amber-500 text-amber-200" : "bg-zinc-950 border-zinc-800 text-zinc-400"
                }`}
              >
                کافئین قبل خواب
              </button>
              <button
                type="button"
                onClick={() => setScreen(!screen)}
                className={`px-3 py-1.5 rounded-lg border ${
                  screen ? "bg-rose-600/20 border-rose-500 text-rose-200" : "bg-zinc-950 border-zinc-800 text-zinc-400"
                }`}
              >
                صفحه‌نمایش قبل خواب
              </button>
              <input
                dir="ltr"
                inputMode="numeric"
                placeholder="تعداد بیداری"
                value={wakeCount}
                onChange={(e) => setWakeCount(e.target.value)}
                className="input-base w-28 py-1.5 text-xs text-center"
              />
            </div>

            <ChipMultiSelect
              options={SLEEP_MOODS}
              selected={sleepMoods}
              onToggle={(v) => setSleepMoods((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]))}
            />

            <input
              placeholder="یادداشت خواب..."
              value={sleepNote}
              onChange={(e) => setSleepNote(e.target.value)}
              className="input-base"
            />

            <div className="grid grid-cols-2 gap-2">
              <SubmitButton variant="primary" loading={sleepSaving} onClick={() => submitSleep("pre_sleep")}>
                ثبت قبل از خواب
              </SubmitButton>
              <SubmitButton variant="sky" loading={sleepSaving} onClick={() => submitSleep("post_sleep")}>
                ثبت بیداری
              </SubmitButton>
            </div>
          </div>

          <div className="space-y-2">
            <SectionTitle>آخرین لاگ‌های خواب</SectionTitle>
            {sleepLogs.map((s) => (
              <div key={s.id} className="card p-3 flex items-center justify-between text-xs">
                <div>
                  <div className="font-semibold flex items-center gap-2">
                    <span className={s.type === "pre_sleep" ? "text-indigo-300" : "text-sky-300"}>
                      {s.type === "pre_sleep" ? "قبل خواب" : "بیداری"}
                    </span>
                    <span className="text-zinc-500">{s.local_date} • {formatTimeTehran(s.timestamp)}</span>
                  </div>
                  <div className="text-zinc-400 mt-1 tabular-nums">
                    انرژی: {s.energy_level ?? "—"}/5 • استرس: {s.stress_level ?? "—"}/5
                    {s.duration_minutes ? ` • مدت: ${formatDuration(s.duration_minutes)}` : ""}
                  </div>
                  {s.note && <div className="text-zinc-500 mt-0.5">{s.note}</div>}
                </div>
                <button type="button" onClick={() => deleteSleep(s.id)} className="p-1.5 text-zinc-500 hover:text-rose-400">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="card p-4 space-y-3.5">
            <SectionTitle>چک‌این تغذیه (قبل / بعد جفت‌شده)</SectionTitle>
            <div className="grid grid-cols-3 gap-1.5">
              {MEAL_SLOTS.map((slot) => (
                <button
                  key={slot.value}
                  type="button"
                  onClick={() => setMealSlot(slot.value)}
                  className={`py-1.5 rounded-lg text-[11px] font-medium border ${
                    mealSlot === slot.value
                      ? "bg-amber-600/20 border-amber-500 text-amber-200"
                      : "bg-zinc-950 border-zinc-800 text-zinc-400"
                  }`}
                >
                  {slot.label}
                </button>
              ))}
            </div>
            <input
              placeholder="نام وعده (مثلاً مرغ و برنج)"
              value={mealName}
              onChange={(e) => setMealName(e.target.value)}
              className="input-base"
            />
            <ScorePicker label="میزان گرسنگی (قبل غذا)" value={hungerLevel} onChange={setHungerLevel} color="amber" />
            <ScorePicker label="میزان سیری (بعد غذا)" value={fullnessLevel} onChange={setFullnessLevel} color="emerald" />
            <ScorePicker label="سطح انرژی فعلی" value={mealEnergy} onChange={setMealEnergy} color="indigo" />
            <ScorePicker label="کیفیت / سلامت وعده" value={mealQuality} onChange={setMealQuality} color="sky" />
            <input
              placeholder="یادداشت تغذیه..."
              value={mealNote}
              onChange={(e) => setMealNote(e.target.value)}
              className="input-base"
            />
            <div className="grid grid-cols-2 gap-2">
              <SubmitButton variant="warning" loading={mealSaving} onClick={() => submitMeal("pre_meal")}>
                قبل از غذا
              </SubmitButton>
              <SubmitButton variant="success" loading={mealSaving} onClick={() => submitMeal("post_meal")}>
                بعد از غذا
              </SubmitButton>
            </div>
          </div>

          <div className="space-y-2">
            <SectionTitle>آخرین لاگ‌های تغذیه</SectionTitle>
            {mealLogs.map((m) => (
              <div key={m.id} className="card p-3 flex items-center justify-between text-xs">
                <div>
                  <div className="font-semibold flex items-center gap-2">
                    <span className={m.type === "pre_meal" ? "text-amber-300" : "text-emerald-300"}>
                      {m.type === "pre_meal" ? "قبل غذا" : "بعد غذا"}
                    </span>
                    <span className="text-zinc-200">{m.meal_name || m.meal_slot}</span>
                    <span className="text-zinc-500">{formatTimeTehran(m.timestamp)}</span>
                  </div>
                  <div className="text-zinc-400 mt-1 tabular-nums">
                    انرژی: {m.energy_level ?? "—"}/5
                    {m.hunger_level ? ` • گرسنگی: ${m.hunger_level}/5` : ""}
                    {m.fullness_level ? ` • سیری: ${m.fullness_level}/5` : ""}
                  </div>
                </div>
                <button type="button" onClick={() => deleteMeal(m.id)} className="p-1.5 text-zinc-500 hover:text-rose-400">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
