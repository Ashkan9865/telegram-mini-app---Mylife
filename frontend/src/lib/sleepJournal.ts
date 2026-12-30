import { datetimeLocalValue, fromDatetimeLocal } from "./format.ts";
import { optionalNumber } from "./numbers.ts";
import type { SleepLog } from "../types";

/**
 * Sleep journal form state + payload mapping (V1.1.8), pure and tested.
 * Empty string / null = not recorded; explicit "0" stays 0 ("none").
 * V1.2.3: alcohol fields removed from form state and payload (any legacy
 * alcohol data already stored is left untouched — it is simply no longer
 * read into the form or sent back).
 */

// --- Form state ---------------------------------------------------------

export interface SleepFactorState {
  bedtime: string;
  caffeineMg: string; caffeineLast: string;
  exerciseMinutes: string; exerciseLast: string; exerciseIntensity: number | null;
  napMinutes: string;
  stressScore: number | null; eveningMood: number | null;
  screenMinutes: string;
  lastMeal: string; lastMealNote: string;
  medicationStatus: string; medications: string[]; medicationNote: string;
  envNoise: string; envLight: string; envTemp: string; envNote: string;
  factorsNote: string;
}
export const emptySleepFactors = (): SleepFactorState => ({
  bedtime: "", caffeineMg: "", caffeineLast: "",
  exerciseMinutes: "", exerciseLast: "", exerciseIntensity: null, napMinutes: "",
  stressScore: null, eveningMood: null, screenMinutes: "", lastMeal: "", lastMealNote: "",
  medicationStatus: "", medications: [], medicationNote: "",
  envNoise: "", envLight: "", envTemp: "", envNote: "", factorsNote: "",
});

export interface SleepMorningState {
  onset: string; wake: string; outOfBed: string;
  qualityOverall: number | null; satisfaction: number | null;
  restfulness: number | null; morningEnergy: number | null;
  sleepiness: number | null; physicalFatigue: number | null;
  mentalFatigue: number | null; concentration: number | null;
  morningMood: number | null; motivation: number | null;
}
export const emptySleepMorning = (): SleepMorningState => ({
  onset: "", wake: "", outOfBed: "", qualityOverall: null, satisfaction: null,
  restfulness: null, morningEnergy: null, sleepiness: null, physicalFatigue: null,
  mentalFatigue: null, concentration: null, morningMood: null, motivation: null,
});

const dtLocal = (iso?: string | null) => (iso ? datetimeLocalValue(iso) : "");
const numStr = (v?: number | null) => (v === null || v === undefined ? "" : String(v));

export function sleepFactorsFromLog(s: SleepLog): SleepFactorState {
  return {
    bedtime: dtLocal(s.bedtime_at),
    caffeineMg: numStr(s.caffeine_mg), caffeineLast: dtLocal(s.caffeine_last_at),
    exerciseMinutes: numStr(s.exercise_minutes), exerciseLast: dtLocal(s.exercise_last_at),
    exerciseIntensity: s.exercise_intensity_score ?? null,
    napMinutes: numStr(s.nap_minutes_daytime),
    stressScore: s.stress_score ?? null, eveningMood: s.evening_mood_score ?? null,
    screenMinutes: numStr(s.screen_minutes_before_bed),
    lastMeal: dtLocal(s.last_meal_at), lastMealNote: s.last_meal_note ?? "",
    medicationStatus: s.medication_status ?? "", medications: s.medications ?? [],
    medicationNote: s.medication_note ?? "",
    envNoise: s.environment_noise ?? "", envLight: s.environment_light ?? "",
    envTemp: s.environment_temperature ?? "", envNote: s.environment_note ?? "",
    factorsNote: s.factors_note ?? "",
  };
}
export function sleepMorningFromLog(s: SleepLog): SleepMorningState {
  return {
    onset: dtLocal(s.sleep_onset_at), wake: dtLocal(s.wake_at), outOfBed: dtLocal(s.out_of_bed_at),
    qualityOverall: s.quality_overall_score ?? null,
    satisfaction: s.quality_satisfaction_score ?? null,
    restfulness: s.restfulness_score ?? null,
    morningEnergy: s.morning_energy_score ?? null,
    sleepiness: s.morning_sleepiness_score ?? null,
    physicalFatigue: s.physical_fatigue_score ?? null,
    mentalFatigue: s.mental_fatigue_score ?? null,
    concentration: s.concentration_score ?? null,
    morningMood: s.morning_mood_score ?? null,
    motivation: s.motivation_score ?? null,
  };
}
// Compare only known fields, so legacy draft keys (e.g. removed alcohol
// fields) never count as detail or leak back into a payload.
const differsFromEmpty = <T extends object>(value: T, empty: T) =>
  (Object.keys(empty) as (keyof T)[]).some(
    (k) => JSON.stringify(value[k]) !== JSON.stringify(empty[k])
  );
export const hasFactorDetail = (f: SleepFactorState) =>
  differsFromEmpty(f, emptySleepFactors());
export const hasMorningDetail = (m: SleepMorningState) =>
  differsFromEmpty(m, emptySleepMorning());

type PayloadResult = { ok: true; payload: Record<string, unknown> } | { ok: false; error: string };

const isoOrNull = (local: string) => (local ? fromDatetimeLocal(local) : null);

export function sleepFactorPayload(f: SleepFactorState): PayloadResult {
  const nums: [string, string, { min: number; integer?: boolean }][] = [
    ["caffeine_mg", f.caffeineMg, { min: 0 }],
    ["exercise_minutes", f.exerciseMinutes, { min: 0, integer: true }],
    ["nap_minutes_daytime", f.napMinutes, { min: 0, integer: true }],
    ["screen_minutes_before_bed", f.screenMinutes, { min: 0, integer: true }],
  ];
  const payload: Record<string, unknown> = {
    bedtime_at: isoOrNull(f.bedtime),
    caffeine_last_at: isoOrNull(f.caffeineLast),
    exercise_last_at: isoOrNull(f.exerciseLast),
    exercise_intensity_score: f.exerciseIntensity,
    stress_score: f.stressScore,
    evening_mood_score: f.eveningMood,
    last_meal_at: isoOrNull(f.lastMeal),
    last_meal_note: f.lastMealNote.trim(),
    medication_status: f.medicationStatus,
    medications: f.medications,
    medication_note: f.medicationNote.trim(),
    environment_noise: f.envNoise,
    environment_light: f.envLight,
    environment_temperature: f.envTemp,
    environment_note: f.envNote.trim(),
    factors_note: f.factorsNote.trim(),
  };
  const labels: Record<string, string> = {
    caffeine_mg: "کافئین (میلی‌گرم)",
    exercise_minutes: "دقیقه ورزش", nap_minutes_daytime: "چرت روزانه (دقیقه)",
    screen_minutes_before_bed: "صفحه‌نمایش قبل تخت (دقیقه)",
  };
  for (const [key, raw, opts] of nums) {
    const r = optionalNumber(raw, labels[key]!, opts);
    if (!r.ok) return { ok: false, error: r.error };
    payload[key] = r.value;
  }
  return { ok: true, payload };
}

export function sleepMorningPayload(m: SleepMorningState): Record<string, unknown> {
  return {
    sleep_onset_at: isoOrNull(m.onset),
    wake_at: isoOrNull(m.wake),
    out_of_bed_at: isoOrNull(m.outOfBed),
    quality_overall_score: m.qualityOverall,
    quality_satisfaction_score: m.satisfaction,
    restfulness_score: m.restfulness,
    morning_energy_score: m.morningEnergy,
    morning_sleepiness_score: m.sleepiness,
    physical_fatigue_score: m.physicalFatigue,
    mental_fatigue_score: m.mentalFatigue,
    concentration_score: m.concentration,
    morning_mood_score: m.morningMood,
    motivation_score: m.motivation,
  };
}

