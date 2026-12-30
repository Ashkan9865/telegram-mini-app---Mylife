/** V1.2.2 weekly gym plan — frontend helpers (Jalali week Sat–Fri). */

export type GymDayKey = "push" | "legs" | "pull";

export interface GymPlanItem {
  id: number;
  day_key: GymDayKey;
  day_label: string;
  slot_key: string;
  exercise_name: string;
  sets: number;
  reps_min: number;
  reps_max: number;
  optional: boolean;
  included: boolean;
  status: "planned" | "done" | "skipped";
  note: string;
  alternatives: string[];
  workout_session_id: number | null;
  workout_exercise_id: number | null;
}

export interface GymPlan {
  id: number;
  week_start: string;
  week_end: string;
  items: GymPlanItem[];
}

export const GYM_DAYS: { key: GymDayKey; label: string }[] = [
  { key: "push", label: "سینه، سرشانه، پشت‌بازو" },
  { key: "legs", label: "پا" },
  { key: "pull", label: "لت، پشت، سرشانه خلفی، جلوبازو" },
];

/** Next variant in the slot pool (weekly swap button). */
export function nextVariant(item: Pick<GymPlanItem, "exercise_name" | "alternatives">): string {
  const pool = item.alternatives;
  if (!pool.length) return item.exercise_name;
  const i = pool.indexOf(item.exercise_name);
  return pool[(i + 1) % pool.length]!;
}

/** Progress counts only included items; optional-off items never count. */
export function planProgress(items: GymPlanItem[]): { done: number; total: number } {
  const included = items.filter((i) => i.included && i.status !== "skipped");
  return { done: included.filter((i) => i.status === "done").length, total: included.length };
}

/** Leg movements that can be lightened/skipped to make room for optional
 * inner/outer thigh (non-optional, not done, not the item itself). */
export function adjustableLegItems(items: GymPlanItem[], selfId: number): GymPlanItem[] {
  return items.filter(
    (i) => i.day_key === "legs" && !i.optional && i.status === "planned" && i.id !== selfId
  );
}
