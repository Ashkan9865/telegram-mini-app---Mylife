/** V1.2.2 weekly gym programming — Ashkan's exercise pool only.
 * No barbell bench/incline, no barbell/smith squat (he dislikes them).
 * Legs: ONE main (leg press OR machine squat), extension, hamstring, calf.
 * Inner/outer thigh are optional and off by default; including one requires
 * lightening or skipping another leg movement (enforced in the route). */

export type GymDayKey = "push" | "legs" | "pull";

export interface PlanTemplateItem {
  day_key: GymDayKey;
  slot_key: string;
  exercise_name: string;
  sets: number;
  reps_min: number;
  reps_max: number;
  optional: boolean;
  included: boolean;
  note: string;
  alternatives: string[];
}

/** Variant pools per slot; weekly rotation picks from these. */
export const SLOT_POOLS: Record<string, string[]> = {
  chest_1: ["پرس بالاسینه دستگاه", "پرس بالاسینه دمبل"],
  chest_2: ["فلای", "کراس زیرسینه", "کراس بالاسینه"],
  shoulder_1: ["پرس سرشانه دستگاه", "پرس سرشانه اسمیت"],
  shoulder_2: ["نشر جانب", "سرشونه قدامی کراس"],
  triceps_1: ["پشت‌بازو طناب کراس", "پشت‌بازو میله کراس", "پشت‌بازو بالای سر کراس"],
  legs_main: ["پرس پا", "اسکات دستگاه"],
  legs_ext: ["جلو ران دستگاه"],
  legs_ham: ["پشت ران دستگاه"],
  legs_calf: ["ساق پا دستگاه"],
  legs_inner: ["داخل ران دستگاه"],
  legs_outer: ["خارج ران دستگاه"],
  pull_lat: ["لت دست باز", "لت دست خیلی باز", "لت دست برعکس", "لت دستگیره V"],
  pull_row: ["قایقی"],
  pull_rear: ["فلای پشت", "فیس‌پول", "دمبل روی بنچ (دست عمود)", "دمبل روی بنچ (دست موازی بدن)"],
  biceps_1: ["جلوبازو دمبل", "جلوبازو هالتر مواج", "جلوبازو هالتر صاف", "جلوبازو کراس"],
  biceps_2: ["جلوبازو چکشی"],
};

const pick = (pool: string[], seed: number) => pool[((seed % pool.length) + pool.length) % pool.length]!;

/** Week index from a Saturday week_start (ISO date) — drives variant rotation. */
export function weekSeed(weekStart: string): number {
  const ms = Date.parse(`${weekStart}T12:00:00Z`);
  return Math.floor(ms / (7 * 24 * 3600 * 1000));
}

/** Saturday (start of Jalali week) on/before a local ISO date. */
export function weekStartOf(localDate: string): string {
  const d = new Date(`${localDate}T12:00:00Z`);
  const dow = d.getUTCDay(); // 0 Sun .. 6 Sat
  const back = (dow + 1) % 7; // days since Saturday
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}

export function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function generateWeekPlan(weekStart: string): PlanTemplateItem[] {
  const s = weekSeed(weekStart);
  const item = (
    day_key: GymDayKey, slot_key: string, seed: number,
    sets: number, reps_min: number, reps_max: number,
    extra: Partial<PlanTemplateItem> = {}
  ): PlanTemplateItem => ({
    day_key, slot_key,
    exercise_name: pick(SLOT_POOLS[slot_key]!, seed),
    sets, reps_min, reps_max,
    optional: false, included: true, note: "",
    alternatives: SLOT_POOLS[slot_key]!,
    ...extra,
  });
  return [
    // Push — chest 2, shoulder 2, triceps 1
    item("push", "chest_1", s, 3, 8, 12),
    item("push", "chest_2", s, 2, 12, 15),
    item("push", "shoulder_1", s, 3, 8, 12),
    // Front-delt cable only on weeks the shoulder press rotates; lateral raise is staple.
    item("push", "shoulder_2", s % 3 === 2 ? 1 : 0, 3, 12, 20,
      s % 3 === 2 ? { note: "این هفته پرس سرشانه را سبک‌تر بزن" } : {}),
    item("push", "triceps_1", s, 3, 10, 15),
    // Legs — one main only, reduced volume
    item("legs", "legs_main", s, 3, 8, 12, { note: "فقط یکی از پرس پا و اسکات دستگاه" }),
    item("legs", "legs_ext", s, 2, 12, 15),
    item("legs", "legs_ham", s, 3, 10, 15),
    item("legs", "legs_calf", s, 4, 10, 20),
    item("legs", "legs_inner", s, 2, 12, 20, {
      optional: true, included: false,
      note: "اختیاری؛ اگر اضافه شود یک حرکت پا سبک‌تر یا حذف می‌شود",
    }),
    item("legs", "legs_outer", s, 2, 12, 20, {
      optional: true, included: false,
      note: "اختیاری؛ اگر اضافه شود یک حرکت پا سبک‌تر یا حذف می‌شود",
    }),
    // Pull — lat, row, rear delt, biceps 2
    item("pull", "pull_lat", s, 3, 8, 12),
    item("pull", "pull_row", s, 3, 10, 12),
    item("pull", "pull_rear", s, 2, 15, 20),
    item("pull", "biceps_1", s, 2, 10, 12),
    item("pull", "biceps_2", s, 2, 10, 12),
  ];
}

export const DAY_LABELS: Record<GymDayKey, string> = {
  push: "سینه، سرشانه، پشت‌بازو",
  legs: "پا",
  pull: "لت، پشت، سرشانه خلفی، جلوبازو",
};
