import { z } from "zod";
import { addDaysToLocalDate } from "./time.ts";

/**
 * Phase 3 "middle path" data minimization for Gemini.
 * Level 1 = numbers only. Level 2 (default) = aggregates + category tags,
 * never raw meal names or free notes. Level 3 = full raw text (user opt-in).
 */
export type AiDataLevel = 1 | 2 | 3;
export const DEFAULT_AI_DATA_LEVEL: AiDataLevel = 2;

export function parseAiDataLevel(value: unknown): AiDataLevel {
  const n = Number(value);
  return n === 1 || n === 3 ? (n as AiDataLevel) : DEFAULT_AI_DATA_LEVEL;
}

// ---------------------------------------------------------------------------
// Tagging: free text -> coarse categories. Keyword lists are deliberately
// small and extensible; unknown text yields no tag rather than leaking raw.
// ---------------------------------------------------------------------------

const NOTE_TAG_KEYWORDS: Record<string, string[]> = {
  stress: ["استرس", "stress", "اضطراب", "anxious", "anxiety", "نگران"],
  fatigue: ["خسته", "fatigue", "tired", "بی‌حال", "بی حال", "خواب‌آلود", "خواب آلود"],
  exam: ["امتحان", "exam", "آزمون", "کلاس", "درس", "مطالعه"],
  work: ["کار", "work", "شیفت", "shift", "بیمارستان"],
  pain: ["درد", "pain", "سردرد", "headache", "آسیب"],
  caffeine: ["قهوه", "coffee", "کافئین", "caffeine", "انرژی‌زا", "انرژی زا"],
  illness: ["مریض", "بیمار", "ill", "sick", "سرماخورد"],
  social: ["مهمانی", "party", "دوستان", "خانواده", "family"],
  screen: ["گوشی", "phone", "اسکرول", "scroll", "سوشال", "social media"],
  exercise: ["تمرین", "باشگاه", "gym", "workout", "ورزش"],
};

export function tagsFromText(...texts: (string | null | undefined)[]): string[] {
  const haystack = texts.filter(Boolean).join(" ").toLowerCase();
  if (!haystack.trim()) return [];
  const tags: string[] = [];
  for (const [tag, keywords] of Object.entries(NOTE_TAG_KEYWORDS)) {
    if (keywords.some((k) => haystack.includes(k.toLowerCase()))) tags.push(tag);
  }
  return tags;
}

const CAFFEINE_WORDS = ["قهوه", "coffee", "کافئین", "caffeine", "اسپرسو", "espresso", "انرژی‌زا", "انرژی زا", "چای سیاه"];
const HEAVY_WORDS = ["پیتزا", "برگر", "burger", "pizza", "سرخ", "فست", "چرب", "کباب", "چلو", "برنج زیاد", "ماکارونی"];
const LIGHT_WORDS = ["سالاد", "salad", "سوپ", "soup", "میوه", "fruit", "ماست", "yogurt"];

export interface MealTagInput {
  meal_name?: string | null;
  meal_slot?: string | null;
  fullness_level?: number | null;
  quality_score?: number | null;
  protein_g?: number | null;
  carbs_g?: number | null;
  fats_g?: number | null;
  note?: string | null;
}

/** Coarse meal tags from existing fields; never returns the raw meal name. */
export function mealTags(meal: MealTagInput): string[] {
  const tags = new Set<string>();
  const name = (meal.meal_name ?? "").toLowerCase();
  if (meal.meal_slot) tags.add(`slot:${meal.meal_slot}`);
  if ((meal.fullness_level ?? 0) >= 4 || (meal.fats_g ?? 0) >= 30 || HEAVY_WORDS.some((w) => name.includes(w))) {
    tags.add("heavy");
  }
  if ((meal.fullness_level ?? 99) <= 2 || LIGHT_WORDS.some((w) => name.includes(w))) {
    tags.add("light");
  }
  if ((meal.protein_g ?? 0) >= 30) tags.add("high_protein");
  if ((meal.carbs_g ?? 0) >= 80) tags.add("high_carb");
  if (CAFFEINE_WORDS.some((w) => name.includes(w))) tags.add("caffeine");
  for (const t of tagsFromText(meal.note)) tags.add(t);
  return Array.from(tags);
}

// ---------------------------------------------------------------------------
// Sleep-night attribution: a night is one unit, dated by the morning the
// user wakes up (post_sleep local_date). Pre-sleep caffeine/stress therefore
// attaches to the same night instead of the previous calendar day.
// ---------------------------------------------------------------------------

export interface SleepRowLike {
  pair_id: string;
  type: string;
  timestamp: string;
  local_date: string;
  [key: string]: unknown;
}

function localHour(timestamp: string, timeZone: string): number {
  try {
    const h = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hour12: false }).format(
      new Date(timestamp)
    );
    return Number(h) % 24;
  } catch {
    return 23;
  }
}

/**
 * Returns a map pair_id -> night date (wake-up date). Unpaired pre_sleep in
 * the evening belongs to the next morning; after midnight, to that morning.
 */
export function sleepNightDates(rows: SleepRowLike[], timeZone = "Asia/Tehran"): Map<string, string> {
  const byPair = new Map<string, SleepRowLike[]>();
  for (const r of rows) {
    const list = byPair.get(r.pair_id) ?? [];
    list.push(r);
    byPair.set(r.pair_id, list);
  }
  const out = new Map<string, string>();
  for (const [pairId, list] of byPair) {
    const post = list.find((r) => r.type === "post_sleep");
    if (post) {
      out.set(pairId, post.local_date);
      continue;
    }
    const pre = list.find((r) => r.type === "pre_sleep");
    if (!pre) continue;
    const hour = localHour(pre.timestamp, timeZone);
    out.set(pairId, hour >= 12 ? addDaysToLocalDate(pre.local_date, 1) : pre.local_date);
  }
  return out;
}

/** Every calendar date in [from, to] inclusive, so empty days stay visible. */
export function dateRange(fromDate: string, toDate: string): string[] {
  const out: string[] = [];
  let d = fromDate;
  for (let i = 0; i < 400 && d <= toDate; i++) {
    out.push(d);
    d = addDaysToLocalDate(d, 1);
  }
  return out;
}

// Strict validation of Gemini output (Phase 3): an invalid report is never
// stored as valid; the caller falls back to deterministic stats instead.
export const aiReportOutputSchema = z.object({
  headline: z.string().min(1).max(300),
  summary: z.string().min(1).max(4000),
  correlations: z
    .array(
      z.object({
        domains: z.string().min(1).max(200),
        finding: z.string().min(1).max(1000),
        strength: z.enum(["weak", "moderate", "strong"]),
        evidence: z.string().min(1).max(1000),
        sample_size: z.number().int().min(0).max(100000),
      })
    )
    .max(12),
  risk_alerts: z.array(z.string().min(1).max(500)).max(12),
  next_actions: z
    .array(
      z.object({
        title: z.string().min(1).max(300),
        reason: z.string().min(1).max(1000),
        priority: z.enum(["high", "medium", "low"]),
      })
    )
    .max(8),
  confidence_note: z.string().min(1).max(1000),
});

