import { z } from "zod";
import { AppError } from "./errors";

const scoreSchema = z.number().int().min(1).max(5);
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "تاریخ باید به فرمت YYYY-MM-DD باشد");
const isoDateTimeSchema = z.string().min(10).max(40);
const safeUrlSchema = z
  .string()
  .max(500)
  .refine(
    (v) => v === "" || /^https?:\/\//i.test(v),
    "لینک باید با http:// یا https:// شروع شود"
  );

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
  const result = schema.safeParse(raw);
  if (!result.success) {
    const first = result.error.issues[0];
    const field = first?.path?.join(".") || "input";
    throw new AppError(`داده نامعتبر (${field}): ${first?.message ?? "invalid"}`, 400, "VALIDATION_ERROR");
  }
  return result.data;
}

export function parsePositiveIntId(raw: string | undefined): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new AppError("شناسه نامعتبر است", 400, "INVALID_ID");
  }
  return n;
}

// --- Tasks ---
export const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(200),
  local_date: isoDateSchema.optional(),
  category: z.enum(["trading", "health", "work", "finance", "learning", "personal"]).default("personal"),
  priority: z.enum(["low", "medium", "high", "critical"]).default("medium"),
  due_time: z.string().max(10).optional().nullable(),
  recurrence: z.enum(["none", "daily", "weekdays", "weekly"]).default("none"),
  estimated_minutes: z.number().int().positive().max(1440).optional().nullable(),
  note: z.string().max(1000).default(""),
});

export const updateTaskSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  category: z.enum(["trading", "health", "work", "finance", "learning", "personal"]).optional(),
  priority: z.enum(["low", "medium", "high", "critical"]).optional(),
  is_done: z.boolean().optional(),
  due_time: z.string().max(10).optional().nullable(),
  recurrence: z.enum(["none", "daily", "weekdays", "weekly"]).optional(),
  estimated_minutes: z.number().int().positive().max(1440).optional().nullable(),
  note: z.string().max(1000).optional(),
});

// --- Sleep ---
export const createSleepSchema = z.object({
  type: z.enum(["pre_sleep", "post_sleep"]),
  pair_id: z.string().max(80).optional(),
  timestamp: isoDateTimeSchema.optional(),
  energy_level: scoreSchema.optional().nullable(),
  stress_level: scoreSchema.optional().nullable(),
  quality_score: scoreSchema.optional().nullable(),
  duration_minutes: z.number().int().min(0).max(1440).optional().nullable(),
  wake_count: z.number().int().min(0).max(50).optional().nullable(),
  caffeine_before: z.boolean().default(false),
  screen_before: z.boolean().default(false),
  mood_tags: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
  note: z.string().max(1000).default(""),
});

export const updateSleepSchema = createSleepSchema.partial().omit({ type: true });

// --- Meals ---
export const createMealSchema = z.object({
  type: z.enum(["pre_meal", "post_meal"]),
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
  note: z.string().max(1000).default(""),
});

export const updateMealSchema = createMealSchema.partial().omit({ type: true });

// --- Workouts ---
export const startWorkoutSchema = z.object({
  workout_type: z.string().trim().min(1).max(80).default("strength"),
  pre_energy: scoreSchema.optional().nullable(),
  pre_mood: z.string().max(60).default(""),
  pre_stress: scoreSchema.optional().nullable(),
  note: z.string().max(1000).default(""),
});

export const addExerciseSchema = z.object({
  session_id: z.number().int().positive(),
  exercise_name: z.string().trim().min(1).max(120),
  sets: z.number().int().positive().max(100),
  reps: z.number().int().positive().max(1000),
  weight: z.number().min(0).max(2000).default(0),
  weight_unit: z.enum(["kg", "lb"]).default("kg"),
  rpe: z.number().min(1).max(10).optional().nullable(),
  rest_sec: z.number().int().min(0).max(1800).optional().nullable(),
  note: z.string().max(500).default(""),
});

export const updateExerciseSchema = addExerciseSchema.omit({ session_id: true }).partial();

export const endWorkoutSchema = z.object({
  session_id: z.number().int().positive(),
  post_energy: scoreSchema.optional().nullable(),
  post_pump: scoreSchema.optional().nullable(),
  post_soreness: scoreSchema.optional().nullable(),
  post_mood: z.string().max(60).default(""),
  note: z.string().max(1000).optional(),
});

// --- Trading ---
export const createVariableSchema = z.object({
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
});

export const updateTradingAccountSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  starting_balance_usdt: z.number().min(0).max(100_000_000).optional(),
  default_risk_pct: z.number().gt(0).max(100).optional(),
  default_fee_rate_pct: z.number().min(0).max(5).optional(),
});

export const createTransferSchema = z.object({
  direction: z.enum(["deposit", "withdrawal", "margin_in", "margin_out"]),
  amount_usdt: z.number().positive().max(100_000_000),
  timestamp: isoDateTimeSchema.optional(),
  screenshot_url: safeUrlSchema.default(""),
  note: z.string().max(500).default(""),
});

export const psychologyCheckinSchema = z.object({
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
});

export const createTradeSchema = z.object({
  tag: z.string().trim().max(60).default(""),
  ps_tag: z.string().trim().max(20).default(""),
  exchange: z.string().trim().max(60).default(""),
  market_type: z
    .enum(["crypto", "commodity", "forex", "stock", "index", "other"])
    .default("crypto"),
  symbol: z.string().trim().min(1).max(30),
  strategy: z.string().trim().max(80).default(""),
  side: z.enum(["LONG", "SHORT"]),
  order_type: z.enum(["Market", "Limit", "Stop"]).default("Market"),
  timeframe: z.string().trim().max(20).default("1h"),
  entry_at: isoDateTimeSchema.optional(),
  entry_price: z.number().positive().max(100_000_000),
  margin_usdt: z.number().positive().max(100_000_000),
  leverage: z.number().positive().max(500).default(1),
  entry_fee_rate_pct: z.number().min(0).max(5).default(0.05),
  stop_loss_price: z.number().positive().max(100_000_000).optional().nullable(),
  take_profit_price: z.number().positive().max(100_000_000).optional().nullable(),
  entry_screenshot_url: safeUrlSchema.default(""),
  checklist: z.record(z.boolean()).default({}),
  memo: z.string().max(2000).default(""),
  pre_checkin: psychologyCheckinSchema.omit({ phase: true }).optional(),
});

export const updateTradeSchema = z.object({
  tag: z.string().trim().max(60).optional(),
  ps_tag: z.string().trim().max(20).optional(),
  exchange: z.string().trim().max(60).optional(),
  market_type: z.enum(["crypto", "commodity", "forex", "stock", "index", "other"]).optional(),
  symbol: z.string().trim().min(1).max(30).optional(),
  strategy: z.string().trim().max(80).optional(),
  side: z.enum(["LONG", "SHORT"]).optional(),
  order_type: z.enum(["Market", "Limit", "Stop"]).optional(),
  timeframe: z.string().trim().max(20).optional(),
  entry_price: z.number().positive().max(100_000_000).optional(),
  margin_usdt: z.number().positive().max(100_000_000).optional(),
  leverage: z.number().positive().max(500).optional(),
  entry_fee_rate_pct: z.number().min(0).max(5).optional(),
  stop_loss_price: z.number().positive().max(100_000_000).optional().nullable(),
  take_profit_price: z.number().positive().max(100_000_000).optional().nullable(),
  entry_screenshot_url: safeUrlSchema.optional(),
  checklist: z.record(z.boolean()).optional(),
  primary_tracking: z.string().trim().max(60).optional(),
  rating: scoreSchema.optional().nullable(),
  mistake_tags: z.array(z.string().trim().min(1).max(60)).max(15).optional(),
  memo: z.string().max(2000).optional(),
  lesson: z.string().max(2000).optional(),
});

export const createTradeExitSchema = z.object({
  exit_at: isoDateTimeSchema.optional(),
  exit_price: z.number().positive().max(100_000_000),
  pct_of_margin_closed: z.number().positive().max(100),
  exit_type: z.enum(["TP", "SL", "BE", "MANUAL", "LIQ"]).default("MANUAL"),
  exit_fee_rate_pct: z.number().min(0).max(5).default(0.05),
  tracking: z.string().trim().max(60).default(""),
  exit_screenshot_url: safeUrlSchema.default(""),
  note: z.string().max(1000).default(""),
  post_checkin: psychologyCheckinSchema.omit({ phase: true }).optional(),
});

// --- Finance ---
export const createFinanceSchema = z.object({
  kind: z.enum(["expense", "income", "saving"]),
  currency: z.enum(["IRT", "USD", "USDT"]).default("IRT"),
  category: z.string().trim().min(1).max(80),
  /** Major unit from UI (Toman for IRT, dollars for USD/USDT) — converted server-side to INTEGER minor units */
  amount: z.number().positive().max(100_000_000_000),
  payment_method: z.string().trim().max(60).default(""),
  timestamp: isoDateTimeSchema.optional(),
  note: z.string().max(1000).default(""),
});

export const updateFinanceSchema = createFinanceSchema.partial();
