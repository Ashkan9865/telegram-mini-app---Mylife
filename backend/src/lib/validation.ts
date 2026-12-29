import { z } from "zod";
import { AppError } from "./errors.ts";
import { isValidIsoDateString, isValidTimeZone } from "./time.ts";
import { hasNonLatinDigits, normalizeDateTimeStrings, normalizeDigits, parseLocalizedNumber } from "./digits.ts";

const scoreSchema = z.number().int().min(1).max(5);
const score10Schema = z.number().int().min(0).max(10);
/** Sleep journal 1-10 scores (V1.1.8): 1 is the floor, null = not recorded. */
const score1to10Schema = z.number().int().min(1).max(10);


const isoDateSchema = z
  .string()
  .refine(isValidIsoDateString, "تاریخ باید تاریخ معتبر به فرمت YYYY-MM-DD باشد");

/**
 * Real ISO-8601 timestamp validation (BE-08).
 * Accepted: `YYYY-MM-DD` (UTC midnight) or a full datetime WITH offset/Z,
 * e.g. `2026-12-25T19:40:00.000Z` / `2026-12-25T23:10:00+03:30`.
 * Naive datetimes (no offset) are rejected: their timezone is ambiguous.
 * The frontend must send `new Date(value).toISOString()`.
 * Rejects invalid calendar dates, >10 minutes in the future (clock skew),
 * and absurd past (< 2000-01-01). Output is normalized to UTC ISO.
 */
const ISO_TS_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}:\d{2}))?$/;
const MAX_FUTURE_MS = 10 * 60 * 1000;
const MIN_TIMESTAMP_MS = Date.UTC(2000, 0, 1);

export function parseIsoTimestampMs(value: string): number | null {
  const m = ISO_TS_RE.exec(value);
  if (!m) return null;
  if (!isValidIsoDateString(`${m[1]}-${m[2]}-${m[3]}`)) return null;
  if (m[4] !== undefined) {
    const hh = Number(m[4]);
    const mm = Number(m[5]);
    const ss = m[6] === undefined ? 0 : Number(m[6]);
    if (hh > 23 || mm > 59 || ss > 60) return null;
    if (m[8] && m[8] !== "Z") {
      const offH = Number(m[8].slice(1, 3));
      const offM = Number(m[8].slice(4, 6));
      if (offH > 14 || offM > 59) return null;
    }
  }
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

export const isoDateTimeSchema = z
  .string()
  .max(40)
  .superRefine((value, ctx) => {
    const ms = parseIsoTimestampMs(value);
    if (ms === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "زمان باید ISO معتبر با منطقه زمانی باشد (مثل 2026-12-25T19:40:00.000Z)",
      });
      return;
    }
    if (ms > Date.now() + MAX_FUTURE_MS) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "زمان نمی‌تواند در آینده باشد" });
    }
    if (ms < MIN_TIMESTAMP_MS) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "زمان بیش از حد قدیمی است" });
    }
  })
  .transform((value) => {
    const ms = parseIsoTimestampMs(value);
    return ms === null ? value : new Date(ms).toISOString();
  });

const safeUrlSchema = z
  .string()
  .max(500)
  .refine(
    (v) => v === "" || /^https?:\/\//i.test(v),
    "لینک باید با http:// یا https:// شروع شود"
  );

export const timezoneSchema = z
  .string()
  .max(64)
  .refine(isValidTimeZone, "منطقه زمانی معتبر نیست (نام IANA مثل Asia/Tehran)");

export async function parseBody<T extends z.ZodTypeAny>(
  request: Request,
  schema: T
): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new AppError("بدنه درخواست JSON معتبر نیست", 400, "INVALID_JSON");
  }
  // Phase 13 digit normalization: date/time strings get Latin digits up
  // front; a numeric string ("۱۲٫۵", "1,234") is converted to a number
  // only at paths where the schema actually expects a number, so a
  // free-text field holding "۱۲۳" stays text. Retry a few rounds for
  // nested objects/arrays.
  let current: unknown = normalizeDateTimeStrings(raw);
  let result = schema.safeParse(current);
  for (let round = 0; round < 6 && !result.success; round++) {
    let converted = false;
    const next = structuredClone(current) as Record<string, unknown>;
    for (const issue of result.error.issues) {
      const wantsNumber =
        (issue.code === "invalid_type" &&
          (issue as { expected?: string }).expected === "number") ||
        issue.code === "invalid_literal";
      if (!wantsNumber || issue.path.length === 0) continue;
      let node: unknown = next;
      for (const key of issue.path.slice(0, -1)) {
        node = (node as Record<string, unknown>)?.[key as string];
      }
      const last = issue.path[issue.path.length - 1] as string;
      const value = (node as Record<string, unknown>)?.[last];
      if (
        typeof value === "string" &&
        (hasNonLatinDigits(value) || /[٫٬،]/.test(value))
      ) {
        const n = parseLocalizedNumber(value);
        if (n !== null) {
          (node as Record<string, unknown>)[last] = n;
          converted = true;
        }
      }
    }
    if (!converted) break;
    current = next;
    result = schema.safeParse(current);
  }
  if (!result.success) {
    const first = result.error.issues[0];
    const field = first?.path?.join(".") || "input";
    throw new AppError(`داده نامعتبر (${field}): ${first?.message ?? "invalid"}`, 400, "VALIDATION_ERROR");
  }
  return result.data;
}

export function parsePositiveIntId(raw: string | undefined): number {
  const n = Number(raw === undefined ? raw : normalizeDigits(raw));
  if (!Number.isInteger(n) || n <= 0) {
    throw new AppError("شناسه نامعتبر است", 400, "INVALID_ID");
  }
  return n;
}

// --- Recurrence rule (phase 13: tasks + recurring finance) ---
export const recurrenceRuleSchema = z
  .object({
    type: z.enum(["none", "daily", "weekdays", "weekly", "monthly", "custom"]).default("none"),
    interval: z.number().int().min(1).max(52).default(1),
    /** JS weekday numbers 0=Sunday..6=Saturday, for type=custom. */
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).default([]),
    month_day: z.number().int().min(1).max(31).optional().nullable(),
    end_date: isoDateSchema.optional().nullable(),
    skip_holidays: z.boolean().default(false),
    skip_weekends: z.boolean().default(false),
  })
  .strict();
export type RecurrenceRule = z.infer<typeof recurrenceRuleSchema>;

// --- Tasks ---
export const createTaskSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    local_date: isoDateSchema.optional(),
    category: z.enum(["trading", "health", "work", "finance", "learning", "personal"]).default("personal"),
    priority: z.enum(["low", "medium", "high", "critical"]).default("medium"),
    due_time: z.string().max(10).optional().nullable(),
    recurrence: z.enum(["none", "daily", "weekdays", "weekly"]).default("none"),
    estimated_minutes: z.number().int().positive().max(1440).optional().nullable(),
    note: z.string().max(1000).default(""),
    recurrence_rule: recurrenceRuleSchema.optional(),
    /** true = store only the template, no first occurrence. */
    is_template: z.boolean().default(false),
  })
  .strict();

export const updateTaskSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    local_date: isoDateSchema.optional(),
    category: z.enum(["trading", "health", "work", "finance", "learning", "personal"]).optional(),
    priority: z.enum(["low", "medium", "high", "critical"]).optional(),
    is_done: z.boolean().optional(),
    due_time: z.string().max(10).optional().nullable(),
    recurrence: z.enum(["none", "daily", "weekdays", "weekly"]).optional(),
    estimated_minutes: z.number().int().positive().max(1440).optional().nullable(),
    note: z.string().max(1000).optional(),
    recurrence_rule: recurrenceRuleSchema.optional(),
  })
  .strict();

// --- Sleep: pre/post questionnaires are separate (BE-02/BE-03) ---
// Legacy scalar fields of the *other* questionnaire are accepted for
// backward compatibility but forced to null/'' by normalizeSleepFields and
// never stored. The new dreams/awakenings arrays exist ONLY on post_sleep:
// a non-empty array on pre_sleep is rejected outright.
export const dreamSchema = z
  .object({
    text: z.string().trim().max(3000).default(""),
    mood: z.string().trim().max(60).default(""),
  })
  .strict()
  .refine((d) => d.text.length > 0 || d.mood.length > 0, {
    message: "رویا باید متن یا حس داشته باشد",
  });

const awakeningTimeSchema = z
  .string()
  .max(40)
  .refine(
    (v) =>
      /^([01]\d|2[0-3]):[0-5]\d$/.test(v) || parseIsoTimestampMs(v) !== null,
    "ساعت بیداری باید HH:MM یا ISO معتبر باشد"
  );

export const awakeningSchema = z
  .object({
    time: awakeningTimeSchema.optional().nullable(),
    duration_minutes: z.number().int().min(0).max(720).optional().nullable(),
    note: z.string().max(500).default(""),
  })
  .strict();

export type DreamInput = z.infer<typeof dreamSchema>;
export type AwakeningInput = z.infer<typeof awakeningSchema>;


/**
 * Sleep journal fields (V1.1.8). All optional; null/'' = not recorded
 * (never zero). Factors are accepted on both pre and post (evening entry
 * or morning recall; post wins when merging a session). Quality/morning
 * scores and onset/wake/out-of-bed are post-only and nulled on pre.
 * bedtime_at is accepted on both. Explicit 0 for caffeine_mg /
 * alcohol_units / exercise_minutes / nap_minutes_daytime /
 * screen_minutes_before_bed means "none", distinct from missing.
 */
const sleepJournalFields = {
  bedtime_at: isoDateTimeSchema.optional().nullable(),
  sleep_onset_at: isoDateTimeSchema.optional().nullable(),
  wake_at: isoDateTimeSchema.optional().nullable(),
  out_of_bed_at: isoDateTimeSchema.optional().nullable(),
  sleep_timezone: timezoneSchema.optional().nullable(),
  // Quality 1-10, separate dimensions (post only)
  quality_overall_score: score1to10Schema.optional().nullable(),
  quality_satisfaction_score: score1to10Schema.optional().nullable(),
  restfulness_score: score1to10Schema.optional().nullable(),
  morning_energy_score: score1to10Schema.optional().nullable(),
  // Morning condition 1-10 (post only; energy is morning_energy_score)
  morning_sleepiness_score: score1to10Schema.optional().nullable(),
  physical_fatigue_score: score1to10Schema.optional().nullable(),
  mental_fatigue_score: score1to10Schema.optional().nullable(),
  concentration_score: score1to10Schema.optional().nullable(),
  morning_mood_score: score1to10Schema.optional().nullable(),
  motivation_score: score1to10Schema.optional().nullable(),
  // Evening factors (pre or post recall)
  caffeine_mg: z.number().min(0).max(2000).optional().nullable(),
  caffeine_last_at: isoDateTimeSchema.optional().nullable(),
  alcohol_units: z.number().min(0).max(30).optional().nullable(),
  alcohol_last_at: isoDateTimeSchema.optional().nullable(),
  exercise_minutes: z.number().int().min(0).max(1440).optional().nullable(),
  exercise_last_at: isoDateTimeSchema.optional().nullable(),
  exercise_intensity_score: score1to10Schema.optional().nullable(),
  nap_minutes_daytime: z.number().int().min(0).max(720).optional().nullable(),
  stress_score: score1to10Schema.optional().nullable(),
  evening_mood_score: score1to10Schema.optional().nullable(),
  screen_minutes_before_bed: z.number().int().min(0).max(1440).optional().nullable(),
  last_meal_at: isoDateTimeSchema.optional().nullable(),
  last_meal_note: z.string().max(300).default(""),
  medication_status: z.enum(["", "none", "taken"]).default(""),
  medications: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  medication_note: z.string().max(500).default(""),
  environment_noise: z.enum(["", "quiet", "moderate", "noisy"]).default(""),
  environment_light: z.enum(["", "dark", "dim", "bright"]).default(""),
  environment_temperature: z.enum(["", "cold", "comfortable", "warm", "hot"]).default(""),
  environment_note: z.string().max(500).default(""),
  factors_note: z.string().max(1000).default(""),
};
export const SLEEP_JOURNAL_KEYS = Object.keys(sleepJournalFields) as (keyof typeof sleepJournalFields)[];
const SLEEP_POST_ONLY_JOURNAL_KEYS = [
  "sleep_onset_at", "wake_at", "out_of_bed_at",
  "quality_overall_score", "quality_satisfaction_score", "restfulness_score",
  "morning_energy_score", "morning_sleepiness_score", "physical_fatigue_score",
  "mental_fatigue_score", "concentration_score", "morning_mood_score",
  "motivation_score",
] as const;

/** Ordered-timestamp sanity for a sleep session (cross-midnight is fine:
 *  these are absolute UTC instants, so order is plain comparison). */
function checkSleepTimestampOrder(
  body: Record<string, unknown>,
  ctx: z.RefinementCtx
) {
  const chain: [string, string][] = [
    ["bedtime_at", "sleep_onset_at"],
    ["sleep_onset_at", "wake_at"],
    ["wake_at", "out_of_bed_at"],
    ["bedtime_at", "wake_at"],
    ["bedtime_at", "out_of_bed_at"],
  ];
  for (const [a, b] of chain) {
    const va = body[a] as string | null | undefined;
    const vb = body[b] as string | null | undefined;
    if (va && vb && Date.parse(vb) < Date.parse(va)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [b],
        message: `زمان ${b} نمی‌تواند قبل از ${a} باشد`,
      });
    }
  }
  const bed = body.bedtime_at as string | null | undefined;
  const out = body.out_of_bed_at as string | null | undefined;
  if (bed && out && Date.parse(out) - Date.parse(bed) > 24 * 3600000) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["out_of_bed_at"], message: "فاصله رفتن به تخت تا بیرون‌آمدن بیش از ۲۴ ساعت است" });
  }
}

const sleepFields = {
  ...sleepJournalFields,
  pair_id: z.string().max(80).optional(),
  timestamp: isoDateTimeSchema.optional(),
  energy_level: scoreSchema.optional().nullable(),
  stress_level: scoreSchema.optional().nullable(),
  // post_sleep only
  quality_score: scoreSchema.optional().nullable(),
  duration_minutes: z.number().int().min(0).max(1440).optional().nullable(),
  wake_count: z.number().int().min(0).max(50).optional().nullable(),
  dream_text: z.string().max(3000).default(""),
  dream_mood: z.string().trim().max(60).default(""),
  awakenings_note: z.string().max(1000).default(""),
  dreams: z.array(dreamSchema).max(20).optional(),
  awakenings: z.array(awakeningSchema).max(30).optional(),
  // pre_sleep only
  sleep_kind: z.enum(["night", "nap"]).default("night"),
  latency_minutes: z.number().int().min(0).max(600).optional().nullable(),
  time_in_bed_minutes: z.number().int().min(0).max(1440).optional().nullable(),
  caffeine_before: z.boolean().default(false),
  screen_before: z.boolean().default(false),
  mood_tags: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
  note: z.string().max(1000).default(""),
};

export const createSleepSchema = z
  .object({ type: z.enum(["pre_sleep", "post_sleep"]), ...sleepFields })
  .strict()
  .superRefine((body, ctx) => {
    checkSleepTimestampOrder(body as unknown as Record<string, unknown>, ctx);
    if (body.type === "pre_sleep") {
      if (body.dreams && body.dreams.length > 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["dreams"], message: "رویا فقط در ثبت بعد از خواب قابل ثبت است" });
      }
      if (body.awakenings && body.awakenings.length > 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["awakenings"], message: "بیداری فقط در ثبت بعد از خواب قابل ثبت است" });
      }
    }
  });

export type CreateSleepBody = z.infer<typeof createSleepSchema>;

/** Canonical sleep fields for storage: irrelevant questionnaire fields nulled. */
export function normalizeSleepFields(body: CreateSleepBody) {
  const isPost = body.type === "post_sleep";
  // Legacy single-dream fields fold into the dreams array when no array sent.
  const dreams: DreamInput[] = isPost
    ? body.dreams ??
      (body.dream_text.trim()
        ? [{ text: body.dream_text, mood: body.dream_mood }]
        : [])
    : [];
  const awakenings: AwakeningInput[] = isPost
    ? body.awakenings ??
      (body.awakenings_note.trim()
        ? [{ time: null, duration_minutes: null, note: body.awakenings_note }]
        : [])
    : [];
  const journal: Record<string, unknown> = {};
  for (const k of SLEEP_JOURNAL_KEYS) {
    const v = (body as unknown as Record<string, unknown>)[k];
    if (!isPost && (SLEEP_POST_ONLY_JOURNAL_KEYS as readonly string[]).includes(k)) {
      journal[k] = null;
    } else if (k === "medications") {
      journal[k] = Array.isArray(v) ? v : [];
    } else {
      journal[k] = v ?? (typeof v === "string" ? "" : null);
    }
  }
  // Legacy booleans stay in sync with structured factors on pre rows.
  const caffeineBefore = isPost
    ? false
    : body.caffeine_before ||
      (typeof journal.caffeine_mg === "number" && journal.caffeine_mg > 0) ||
      Boolean(journal.caffeine_last_at);
  const screenBefore = isPost
    ? false
    : body.screen_before ||
      (typeof journal.screen_minutes_before_bed === "number" &&
        journal.screen_minutes_before_bed > 0);
  return {
    ...journal,
    energy_level: body.energy_level ?? null,
    stress_level: body.stress_level ?? null,
    quality_score: isPost ? (body.quality_score ?? null) : null,
    duration_minutes: isPost ? (body.duration_minutes ?? null) : null,
    wake_count: isPost ? (body.wake_count ?? null) : null,
    caffeine_before: caffeineBefore,
    screen_before: screenBefore,
    mood_tags: body.mood_tags,
    // Legacy columns mirror the first dream / joined notes for old readers.
    dream_text: isPost ? (dreams[0]?.text ?? "") : "",
    dream_mood: isPost ? (dreams[0]?.mood ?? "") : "",
    awakenings_note: isPost
      ? awakenings.map((a) => a.note).filter(Boolean).join("\n") || body.awakenings_note
      : "",
    dreams,
    awakenings,
    note: body.note,
  };
}

const sleepJournalUpdateFields = Object.fromEntries(
  Object.entries(sleepJournalFields).map(([k, v]) => [
    k,
    // Strip create-time defaults: on PATCH, absent must mean untouched.
    ((v as z.ZodDefault<z.ZodTypeAny>).removeDefault?.() ?? v).optional(),
  ])
) as { [K in keyof typeof sleepJournalFields]: z.ZodOptional<(typeof sleepJournalFields)[K]> };

export const updateSleepSchema = z
  .object({
    ...sleepJournalUpdateFields,
    timestamp: isoDateTimeSchema.optional(),
    energy_level: scoreSchema.optional().nullable(),
    stress_level: scoreSchema.optional().nullable(),
    quality_score: scoreSchema.optional().nullable(),
    duration_minutes: z.number().int().min(0).max(1440).optional().nullable(),
    wake_count: z.number().int().min(0).max(50).optional().nullable(),
    sleep_kind: z.enum(["night", "nap"]).optional(),
    started_at: isoDateTimeSchema.optional().nullable(),
    ended_at: isoDateTimeSchema.optional().nullable(),
    latency_minutes: z.number().int().min(0).max(600).optional().nullable(),
    time_in_bed_minutes: z.number().int().min(0).max(1440).optional().nullable(),
    caffeine_before: z.boolean().optional(),
    screen_before: z.boolean().optional(),
    mood_tags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
    dream_text: z.string().max(3000).optional(),
    dream_mood: z.string().trim().max(60).optional(),
    awakenings_note: z.string().max(1000).optional(),
    // Present (even empty) = replace the whole child collection.
    dreams: z.array(dreamSchema).max(20).optional(),
    awakenings: z.array(awakeningSchema).max(30).optional(),
    note: z.string().max(1000).optional(),
  })
  .strict()
  .superRefine((body, ctx) =>
    checkSleepTimestampOrder(body as unknown as Record<string, unknown>, ctx)
  );

export type UpdateSleepBody = z.infer<typeof updateSleepSchema>;

// Eating reasons are multi-value (V1.2.1). Legacy single codes are read
// compatibly; the old "mixed" value is dropped because its components are
// unknown and the option no longer exists.
export const EATING_REASON_LABELS: Record<string,string> = {
  physical: "گرسنگی جسمی", habit: "عادت و زمان غذا",
  emotion: "استرس یا احساسات", stress_emotion: "استرس یا احساسات",
  craving: "میل به طعم خاص",
};
export function normalizeEatingReasons(input: unknown, legacy?: unknown): string[] {
  const raw: unknown[] = Array.isArray(input) && input.length ? input : input && !Array.isArray(input) ? [input] : legacy ? [legacy] : [];
  const out: string[] = [];
  for (const item of raw) {
    let v = String(item ?? "").trim();
    if (!v || v === "mixed" || v === "ترکیبی") continue;
    v = EATING_REASON_LABELS[v] ?? v;
    if (!out.includes(v)) out.push(v.slice(0,80));
  }
  return out.slice(0,15);
}

// --- Meals: pre/post questionnaires are separate (BE-03) ---
// Irrelevant legacy fields are accepted but forced null/'' on storage:
// pre_meal keeps hunger+intention; post_meal keeps fullness/quality/macros/
// attention/distraction/satisfaction/eating_speed. energy is asked in both.
const mealFields = {
  pair_id: z.string().max(80).optional(),
  timestamp: isoDateTimeSchema.optional(),
  meal_slot: z
    .enum(["breakfast", "lunch", "dinner", "snack", "pre_workout", "post_workout", "other"])
    .default("other"),
  meal_name: z.string().trim().max(150).default(""),
  hunger_level: scoreSchema.optional().nullable(),
  fullness_level: scoreSchema.optional().nullable(),
  energy_level: scoreSchema.optional().nullable(),
  quality_score: scoreSchema.optional().nullable(),
  protein_g: z.number().min(0).max(500).optional().nullable(),
  carbs_g: z.number().min(0).max(1000).optional().nullable(),
  fats_g: z.number().min(0).max(500).optional().nullable(),
  attention_level: scoreSchema.optional().nullable(),
  distraction_level: scoreSchema.optional().nullable(),
  satisfaction_level: scoreSchema.optional().nullable(),
  intention: z.string().trim().max(300).default(""),
  eating_speed: scoreSchema.optional().nullable(),
  foods: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
  portion_size: z.string().trim().max(80).default(""),
  hunger_score: score10Schema.optional().nullable(),
  pre_emotions: z.array(z.string().trim().min(1).max(60)).max(15).default([]),
  eating_reason: z.union([z.string().trim().max(80), z.array(z.string().trim().min(1).max(80)).max(15)]).default(""),
  eating_reasons: z.array(z.string().trim().min(1).max(80)).max(15).default([]),
  mindfulness_score: score10Schema.optional().nullable(),
  eating_pace: z.enum(["", "very_fast", "medium", "slow", "very_slow"]).default(""),
  distraction_score: score10Schema.optional().nullable(),
  distraction_sources: z.array(z.string().trim().min(1).max(60)).max(15).default([]),
  body_awareness_score: score10Schema.optional().nullable(),
  satiety_state: z.enum(["", "still_hungry", "enough", "too_full", "heavy"]).default(""),
  enjoyment_score: score10Schema.optional().nullable(),
  post_mood: z.string().trim().max(80).default(""),
  noticed_satiety: z.enum(["", "yes", "no", "unsure"]).default(""),
  symptoms: z.array(z.string().trim().min(1).max(60)).max(15).default([]),
  note: z.string().max(1000).default(""),
};

export const createMealSchema = z
  .object({ type: z.enum(["pre_meal", "post_meal"]), ...mealFields })
  .strict();

export type CreateMealBody = z.infer<typeof createMealSchema>;

export function normalizeMealFields(body: CreateMealBody) {
  const isPost = body.type === "post_meal";
  return {
    hunger_level: isPost ? null : (body.hunger_level ?? null),
    fullness_level: isPost ? (body.fullness_level ?? null) : null,
    energy_level: body.energy_level ?? null,
    quality_score: isPost ? (body.quality_score ?? null) : null,
    protein_g: isPost ? (body.protein_g ?? null) : null,
    carbs_g: isPost ? (body.carbs_g ?? null) : null,
    fats_g: isPost ? (body.fats_g ?? null) : null,
    attention_level: isPost ? (body.attention_level ?? null) : null,
    distraction_level: isPost ? (body.distraction_level ?? null) : null,
    satisfaction_level: isPost ? (body.satisfaction_level ?? null) : null,
    intention: isPost ? "" : body.intention,
    eating_speed: isPost ? (body.eating_speed ?? null) : null,
    note: body.note,
  };
}

export const updateMealSchema = z
  .object({
    timestamp: isoDateTimeSchema.optional(),
    meal_slot: z
      .enum(["breakfast", "lunch", "dinner", "snack", "pre_workout", "post_workout", "other"])
      .optional(),
    meal_name: z.string().trim().max(150).optional(),
    hunger_level: scoreSchema.optional().nullable(),
    fullness_level: scoreSchema.optional().nullable(),
    energy_level: scoreSchema.optional().nullable(),
    quality_score: scoreSchema.optional().nullable(),
    protein_g: z.number().min(0).max(500).optional().nullable(),
    carbs_g: z.number().min(0).max(1000).optional().nullable(),
    fats_g: z.number().min(0).max(500).optional().nullable(),
    attention_level: scoreSchema.optional().nullable(),
    distraction_level: scoreSchema.optional().nullable(),
    satisfaction_level: scoreSchema.optional().nullable(),
    intention: z.string().trim().max(300).optional(),
    eating_speed: scoreSchema.optional().nullable(),
    foods: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
    portion_size: z.string().trim().max(80).optional(),
    hunger_score: score10Schema.optional().nullable(),
    pre_emotions: z.array(z.string().trim().min(1).max(60)).max(15).optional(),
    eating_reason: z.union([z.string().trim().max(80), z.array(z.string().trim().min(1).max(80)).max(15)]).optional(),
    eating_reasons: z.array(z.string().trim().min(1).max(80)).max(15).optional(),
    mindfulness_score: score10Schema.optional().nullable(),
    eating_pace: z.enum(["", "very_fast", "medium", "slow", "very_slow"]).optional(),
    distraction_score: score10Schema.optional().nullable(),
    distraction_sources: z.array(z.string().trim().min(1).max(60)).max(15).optional(),
    body_awareness_score: score10Schema.optional().nullable(),
    satiety_state: z.enum(["", "still_hungry", "enough", "too_full", "heavy"]).optional(),
    enjoyment_score: score10Schema.optional().nullable(),
    post_mood: z.string().trim().max(80).optional(),
    noticed_satiety: z.enum(["", "yes", "no", "unsure"]).optional(),
    symptoms: z.array(z.string().trim().min(1).max(60)).max(15).optional(),
    note: z.string().max(1000).optional(),
  })
  .strict();

// --- Workouts ---
export const setDetailSchema = z
  .object({
    reps: z.number().int().positive().max(1000),
    weight: z.number().min(0).max(2000).default(0),
    weight_unit: z.enum(["kg", "lb"]).optional(),
    rpe: z.number().min(1).max(10).optional().nullable(),
    rest_sec: z.number().int().min(0).max(1800).optional().nullable(),
    completed: z.boolean().default(true),
  })
  .strict();
export type SetDetail = z.infer<typeof setDetailSchema>;
export const startWorkoutSchema = z
  .object({
    workout_type: z.string().trim().min(1).max(80).default("strength"),
    timestamp: isoDateTimeSchema.optional(),
    pre_energy: scoreSchema.optional().nullable(),
    pre_mood: z.string().max(60).default(""),
    pre_stress: scoreSchema.optional().nullable(),
    note: z.string().max(1000).default(""),
  })
  .strict();

export const addExerciseSchema = z
  .object({
    session_id: z.number().int().positive(),
    exercise_name: z.string().trim().min(1).max(120),
    sets: z.number().int().positive().max(100).optional(),
    reps: z.number().int().positive().max(1000).optional(),
    weight: z.number().min(0).max(2000).default(0),
    weight_unit: z.enum(["kg", "lb"]).default("kg"),
    rpe: z.number().min(1).max(10).optional().nullable(),
    rest_sec: z.number().int().min(0).max(1800).optional().nullable(),
    note: z.string().max(500).default(""),
    set_details: z.array(setDetailSchema).max(30).optional(),
    muscle_group: z.string().trim().max(60).default(""),
  })
  .strict();

export const updateExerciseSchema = z
  .object({
    exercise_name: z.string().trim().min(1).max(120).optional(),
    sets: z.number().int().positive().max(100).optional(),
    reps: z.number().int().positive().max(1000).optional(),
    weight: z.number().min(0).max(2000).optional(),
    weight_unit: z.enum(["kg", "lb"]).optional(),
    rpe: z.number().min(1).max(10).optional().nullable(),
    rest_sec: z.number().int().min(0).max(1800).optional().nullable(),
    note: z.string().max(500).optional(),
    set_details: z.array(setDetailSchema).max(30).optional(),
    muscle_group: z.string().trim().max(60).optional(),
  })
  .strict();

export const endWorkoutSchema = z
  .object({
    session_id: z.number().int().positive(),
    timestamp: isoDateTimeSchema.optional(),
    post_energy: scoreSchema.optional().nullable(),
    post_pump: scoreSchema.optional().nullable(),
    post_soreness: scoreSchema.optional().nullable(),
    post_mood: z.string().max(60).default(""),
    note: z.string().max(1000).optional(),
  })
  .strict();

export const updateWorkoutSchema = z
  .object({
    workout_type: z.string().trim().min(1).max(80).optional(),
    check_in_time: isoDateTimeSchema.optional(),
    check_out_time: isoDateTimeSchema.optional().nullable(),
    pre_energy: scoreSchema.optional().nullable(),
    pre_mood: z.string().max(60).optional(),
    pre_stress: scoreSchema.optional().nullable(),
    post_energy: scoreSchema.optional().nullable(),
    post_pump: scoreSchema.optional().nullable(),
    post_soreness: scoreSchema.optional().nullable(),
    post_mood: z.string().max(60).optional(),
    note: z.string().max(1000).optional(),
  })
  .strict();

// --- Trading ---
export const createVariableSchema = z
  .object({
    kind: z.enum([
      "symbol",
      "exchange",
      "strategy",
      "mental_state",
      "mistake",
      "tracking",
      "check_item",
      "timeframe",
    ]),
    value: z.string().trim().min(1).max(60),
    label: z.string().trim().max(80).default(""),
    meta: z.record(z.unknown()).default({}),
    sort_order: z.number().int().min(0).max(999).default(50),
    is_active: z.boolean().optional(),
  })
  .strict();

export const updateTradingAccountSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    starting_balance_usdt: z.number().min(0).max(100_000_000).optional(),
    default_risk_pct: z.number().gt(0).max(100).optional(),
    default_fee_rate_pct: z.number().min(0).max(5).optional(),
    daily_loss_cap_usdt: z.number().positive().max(100_000_000).optional().nullable(),
    is_active: z.boolean().optional(),
  })
  .strict();

export const createTradingAccountSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    currency: z.enum(["USDT", "USD"]).default("USDT"),
    starting_balance_usdt: z.number().min(0).max(100_000_000).default(0),
    default_risk_pct: z.number().gt(0).max(100).default(1),
    default_fee_rate_pct: z.number().min(0).max(5).default(0.05),
    daily_loss_cap_usdt: z.number().positive().max(100_000_000).optional().nullable(),
  })
  .strict();

export const createTransferSchema = z
  .object({
    account_id: z.number().int().positive().optional(),
    direction: z.enum(["deposit", "withdrawal", "margin_in", "margin_out"]),
    amount_usdt: z.number().positive().max(100_000_000),
    timestamp: isoDateTimeSchema.optional(),
    screenshot_url: safeUrlSchema.default(""),
    note: z.string().max(500).default(""),
  })
  .strict();

export const updateTransferSchema = z
  .object({
    account_id: z.number().int().positive().optional(),
    direction: z.enum(["deposit", "withdrawal", "margin_in", "margin_out"]).optional(),
    amount_usdt: z.number().positive().max(100_000_000).optional(),
    timestamp: isoDateTimeSchema.optional(),
    screenshot_url: safeUrlSchema.optional(),
    note: z.string().max(500).optional(),
  })
  .strict();

export const psychologyCheckinSchema = z
  .object({
    phase: z.enum(["pre_trade", "in_trade", "post_trade"]),
    timestamp: isoDateTimeSchema.optional(),
    primary_emotion: z.string().trim().max(60).default(""),
    emotion_tags: z.array(z.string().trim().min(1).max(40)).max(15).default([]),
    energy_level: scoreSchema.optional().nullable(),
    stress_level: scoreSchema.optional().nullable(),
    confidence_level: scoreSchema.optional().nullable(),
    focus_level: scoreSchema.optional().nullable(),
    fomo_urge: scoreSchema.optional().nullable(),
    rule_adherence: scoreSchema.optional().nullable(),
    followed_checklist: z.boolean().optional().nullable(),
    followed_plan: z.boolean().optional().nullable(),
    body_state_note: z.string().max(500).default(""),
    trigger_note: z.string().max(800).default(""),
    self_talk: z.string().max(1500).default(""),
    mistake_tags: z.array(z.string().trim().min(1).max(60)).max(15).default([]),
    lesson_learned: z.string().max(1500).default(""),
  })
  .strict();

/** Free-typing order type (phase 9 suggestion input): any short label the
 *  user types is stored as-is; Market/Limit/Stop are just suggestions. */
export const orderTypeSchema = z.string().trim().min(1).max(40);

export function slTpDirectionError(
  side: "LONG" | "SHORT",
  entryPrice: number,
  stopLoss: number | null | undefined,
  takeProfit: number | null | undefined
): string | null {
  if (side === "LONG") {
    if (stopLoss != null && stopLoss >= entryPrice) return "حد ضرر در LONG باید پایین‌تر از قیمت ورود باشد";
    if (takeProfit != null && takeProfit <= entryPrice) return "حد سود در LONG باید بالاتر از قیمت ورود باشد";
  } else {
    if (stopLoss != null && stopLoss <= entryPrice) return "حد ضرر در SHORT باید بالاتر از قیمت ورود باشد";
    if (takeProfit != null && takeProfit >= entryPrice) return "حد سود در SHORT باید پایین‌تر از قیمت ورود باشد";
  }
  return null;
}

export const createTradeSchema = z
  .object({
    account_id: z.number().int().positive().optional(),
    tag: z.string().trim().max(60).default(""),
    ps_tag: z.string().trim().max(20).default(""),
    exchange: z.string().trim().max(60).default(""),
    market_type: z
      .enum(["crypto", "commodity", "forex", "stock", "index", "other"])
      .default("crypto"),
    symbol: z.string().trim().min(1).max(30),
    strategy: z.string().trim().max(80).default(""),
    side: z.enum(["LONG", "SHORT"]),
    order_type: orderTypeSchema.default("Market"),
    timeframe: z.string().trim().max(20).default("1h"),
    entry_at: isoDateTimeSchema.optional(),
    entry_price: z.number().positive().max(100_000_000),
    margin_usdt: z.number().positive().max(100_000_000),
    leverage: z.number().positive().max(500).default(1),
    entry_fee_rate_pct: z.number().min(0).max(5).default(0.05),
    stop_loss_price: z.number().positive().max(100_000_000).optional().nullable(),
    take_profit_price: z.number().positive().max(100_000_000).optional().nullable(),
    entry_screenshot_url: safeUrlSchema.default(""),
    /** Alias of entry_screenshot_url (phase 13 screenshot field). */
    screenshot_url: safeUrlSchema.optional(),
    checklist: z.record(z.boolean()).default({}),
    memo: z.string().max(2000).default(""),
    pre_checkin: psychologyCheckinSchema.omit({ phase: true }).optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    const err = slTpDirectionError(body.side, body.entry_price, body.stop_loss_price, body.take_profit_price);
    if (err) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["stop_loss_price"], message: err });
  });

export const updateTradeSchema = z
  .object({
    tag: z.string().trim().max(60).optional(),
    ps_tag: z.string().trim().max(20).optional(),
    exchange: z.string().trim().max(60).optional(),
    market_type: z.enum(["crypto", "commodity", "forex", "stock", "index", "other"]).optional(),
    symbol: z.string().trim().min(1).max(30).optional(),
    strategy: z.string().trim().max(80).optional(),
    side: z.enum(["LONG", "SHORT"]).optional(),
    order_type: orderTypeSchema.optional(),
    timeframe: z.string().trim().max(20).optional(),
    entry_at: isoDateTimeSchema.optional(),
    entry_price: z.number().positive().max(100_000_000).optional(),
    margin_usdt: z.number().positive().max(100_000_000).optional(),
    leverage: z.number().positive().max(500).optional(),
    entry_fee_rate_pct: z.number().min(0).max(5).optional(),
    stop_loss_price: z.number().positive().max(100_000_000).optional().nullable(),
    take_profit_price: z.number().positive().max(100_000_000).optional().nullable(),
    entry_screenshot_url: safeUrlSchema.optional(),
    screenshot_url: safeUrlSchema.optional(),
    account_id: z.number().int().positive().optional(),
    checklist: z.record(z.boolean()).optional(),
    primary_tracking: z.string().trim().max(60).optional(),
    rating: scoreSchema.optional().nullable(),
    mistake_tags: z.array(z.string().trim().min(1).max(60)).max(15).optional(),
    memo: z.string().max(2000).optional(),
    lesson: z.string().max(2000).optional(),
  })
  .strict();

export const createTradeExitSchema = z
  .object({
    exit_at: isoDateTimeSchema.optional(),
    exit_price: z.number().positive().max(100_000_000),
    pct_of_margin_closed: z.number().positive().max(100).optional(),
    /** Close exactly the remaining percentage (phase 13). */
    close_remaining: z.boolean().default(false),
    funding_fee_usdt: z.number().min(0).max(1_000_000).default(0),
    exit_type: z.enum(["TP", "SL", "BE", "MANUAL", "LIQ"]).default("MANUAL"),
    exit_fee_rate_pct: z.number().min(0).max(5).default(0.05),
    tracking: z.string().trim().max(60).default(""),
    exit_screenshot_url: safeUrlSchema.default(""),
    note: z.string().max(1000).default(""),
    post_checkin: psychologyCheckinSchema.omit({ phase: true }).optional(),
  })
  .strict();

// --- Finance ---
export const createFinanceSchema = z
  .object({
    kind: z.enum(["expense", "income", "saving"]),
    currency: z.enum(["IRT", "USD", "USDT"]).default("IRT"),
    category: z.string().trim().min(1).max(80),
    /** Major unit from UI (Toman for IRT, dollars for USD/USDT) — converted server-side to INTEGER minor units */
    amount: z.number().positive().max(100_000_000_000),
    payment_method: z.string().trim().max(60).default(""),
    timestamp: isoDateTimeSchema.optional(),
    note: z.string().max(1000).default(""),
    account_id: z.number().int().positive().optional().nullable(),
    goal_id: z.number().int().positive().optional().nullable(),
    recurrence_rule: recurrenceRuleSchema.optional(),
    is_template: z.boolean().default(false),
  })
  .strict();

export const updateFinanceSchema = z
  .object({
    kind: z.enum(["expense", "income", "saving"]).optional(),
    currency: z.enum(["IRT", "USD", "USDT"]).optional(),
    category: z.string().trim().min(1).max(80).optional(),
    amount: z.number().positive().max(100_000_000_000).optional(),
    payment_method: z.string().trim().max(60).optional(),
    timestamp: isoDateTimeSchema.optional(),
    note: z.string().max(1000).optional(),
    account_id: z.number().int().positive().optional().nullable(),
    goal_id: z.number().int().positive().optional().nullable(),
    recurrence_rule: recurrenceRuleSchema.optional(),
  })
  .strict();
