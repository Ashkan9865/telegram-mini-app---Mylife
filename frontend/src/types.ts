export type TabId = "today" | "checkin" | "gym" | "trading" | "finance" | "analytics" | "settings";

export type TaskPriority = "low" | "medium" | "high" | "critical";
export type TaskCategory = "trading" | "health" | "work" | "finance" | "learning" | "personal";
export type TaskRecurrence = "none" | "daily" | "weekdays" | "weekly";

export interface DailyTask {
  id: number;
  local_date: string;
  title: string;
  category: TaskCategory;
  priority: TaskPriority;
  is_done: number;
  done_at: string | null;
  due_time: string | null;
  recurrence: TaskRecurrence;
  estimated_minutes: number | null;
  note: string;
}

export interface SleepLog {
  id: number;
  pair_id: string;
  type: "pre_sleep" | "post_sleep";
  timestamp: string;
  local_date: string;
  energy_level: number | null;
  stress_level: number | null;
  quality_score: number | null;
  duration_minutes: number | null;
  wake_count: number | null;
  caffeine_before: boolean;
  screen_before: boolean;
  mood_tags: string[];
  dream_text?: string; dream_mood?: string; awakenings_note?: string;
  sleep_kind?: "night" | "nap";
  started_at?: string | null;
  ended_at?: string | null;
  latency_minutes?: number | null;
  time_in_bed_minutes?: number | null;
  // V1.1.8 sleep journal (all optional; null = not recorded, never zero)
  bedtime_at?: string | null;
  sleep_onset_at?: string | null;
  wake_at?: string | null;
  out_of_bed_at?: string | null;
  sleep_timezone?: string | null;
  quality_overall_score?: number | null;
  quality_satisfaction_score?: number | null;
  restfulness_score?: number | null;
  morning_energy_score?: number | null;
  morning_sleepiness_score?: number | null;
  physical_fatigue_score?: number | null;
  mental_fatigue_score?: number | null;
  concentration_score?: number | null;
  morning_mood_score?: number | null;
  motivation_score?: number | null;
  caffeine_mg?: number | null;
  caffeine_last_at?: string | null;
  alcohol_units?: number | null;
  alcohol_last_at?: string | null;
  exercise_minutes?: number | null;
  exercise_last_at?: string | null;
  exercise_intensity_score?: number | null;
  nap_minutes_daytime?: number | null;
  stress_score?: number | null;
  evening_mood_score?: number | null;
  screen_minutes_before_bed?: number | null;
  last_meal_at?: string | null;
  last_meal_note?: string;
  medication_status?: string;
  medications?: string[];
  medication_note?: string;
  environment_noise?: string;
  environment_light?: string;
  environment_temperature?: string;
  environment_note?: string;
  factors_note?: string;
  efficiency_pct?: number | null;
  awakenings_count?: number | null;
  awakenings_total_minutes?: number | null;
  note: string;
}

export interface MealLog {
  id: number;
  pair_id: string;
  type: "pre_meal" | "post_meal";
  timestamp: string;
  local_date: string;
  meal_slot: "breakfast" | "lunch" | "dinner" | "snack" | "pre_workout" | "post_workout" | "other";
  meal_name: string;
  hunger_level: number | null;
  fullness_level: number | null;
  energy_level: number | null;
  quality_score: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fats_g: number | null;
  attention_level?: number|null; distraction_level?: number|null; satisfaction_level?: number|null; intention?: string; eating_speed?: number|null;
  symptoms?: string[]; foods?: string[]; portion_size?: string;
  hunger_score?: number | null; pre_emotions?: string[]; eating_reason?: string; eating_reasons?: string[];
  mindfulness_score?: number | null; eating_pace?: string; distraction_score?: number | null;
  distraction_sources?: string[]; body_awareness_score?: number | null; satiety_state?: string;
  enjoyment_score?: number | null; post_mood?: string; noticed_satiety?: string;
  note: string;
}

export interface WorkoutExercise {
  id: number;
  session_id: number;
  exercise_name: string;
  sets: number;
  reps: number;
  weight: number;
  weight_unit: "kg" | "lb";
  rpe: number | null;
  note: string;
}

export interface WorkoutSession {
  id: number;
  local_date: string;
  check_in_time: string;
  check_out_time: string | null;
  workout_type: string;
  pre_energy: number | null;
  pre_mood: string;
  pre_stress: number | null;
  post_energy: number | null;
  post_pump: number | null;
  post_soreness: number | null;
  post_mood: string;
  note: string;
  exercise_count?: number;
  total_volume_kg?: number;
}

export interface TradingVariable {
  id: number;
  kind: string;
  value: string;
  label: string;
  meta: Record<string, unknown>;
}

export interface TradeExit {
  id: number;
  trade_id: number;
  exit_at: string;
  exit_price: number;
  pct_of_margin_closed: number;
  exit_type: "TP" | "SL" | "BE" | "MANUAL" | "LIQ";
  exit_fee_rate_pct: number;
  tracking: string;
  gross_pnl_usdt: number;
  fees_usdt: number;
  net_pnl_usdt: number;
  actual_rr: number | null;
  note: string;
}

export interface TradeCheckin {
  id: number;
  trade_id: number;
  phase: "pre_trade" | "in_trade" | "post_trade";
  timestamp: string;
  primary_emotion: string;
  emotion_tags: string[];
  energy_level: number | null;
  stress_level: number | null;
  confidence_level: number | null;
  focus_level: number | null;
  fomo_urge: number | null;
  rule_adherence: number | null;
  followed_checklist: boolean | null;
  followed_plan: boolean | null;
  body_state_note: string;
  trigger_note: string;
  self_talk: string;
  mistake_tags: string[];
  lesson_learned: string;
}

export interface Trade {
  id: number;
  trade_number: number | null;
  tag: string;
  ps_tag: string;
  exchange: string;
  market_type: "crypto" | "commodity" | "forex" | "stock" | "index" | "other";
  symbol: string;
  strategy: string;
  side: "LONG" | "SHORT";
  order_type: "Market" | "Limit" | "Stop";
  timeframe: string;
  entry_at: string;
  entry_local_date: string;
  entry_price: number;
  margin_usdt: number;
  leverage: number;
  order_value_usdt: number;
  qty: number;
  entry_fee_rate_pct: number;
  stop_loss_price: number | null;
  take_profit_price: number | null;
  entry_screenshot_url: string;
  checklist: Record<string, boolean>;
  checklist_score: number;
  position_to_acc_pct: number | null;
  planned_sl_pct: number | null;
  risk_amount_usdt: number | null;
  acc_risked_pct: number | null;
  planned_rr: number | null;
  status: "open" | "partial" | "closed";
  closed_pct: number;
  avg_exit_price: number | null;
  total_gross_pnl_usdt: number;
  total_fees_usdt: number;
  total_net_pnl_usdt: number;
  actual_rr: number | null;
  trade_gain_pct: number | null;
  duration_minutes: number | null;
  outcome: "open" | "win" | "loss" | "breakeven";
  primary_tracking: string;
  rating: number | null;
  mistake_tags: string[];
  memo: string;
  lesson: string;
  exits: TradeExit[];
  checkins: TradeCheckin[];
}

export interface FinanceLog {
  id: number;
  timestamp: string;
  local_date: string;
  kind: "expense" | "income" | "saving";
  currency: "IRT" | "USD" | "USDT";
  category: string;
  amount: number;
  payment_method: string;
  note: string;
  is_transfer?: boolean;
}

export interface TodaySummary {
  today: string;
  tasks: { total: number; done: number; high_pending: number };
  last_sleep: SleepLog | null;
  last_meal: MealLog | null;
  active_workout: { id: number; check_in_time: string; workout_type: string } | null;
  finance_week: { currency: string; kind: string; total: number }[];
  trades_today: { total: number; net_pnl_usdt: number; open_count: number };
  last_backup: {
    id: number;
    started_at: string;
    status: string;
    gdrive_status: string;
    error_message: string;
  } | null;
}

export interface AppListItem{id:number;kind:string;value:string;label:string;sort_order:number}

/** Emotion journal (V1.1.9). Intensity null = not recorded, never zero.
 *  `group` is a neutral internal ordering key and is never displayed. */
export interface EmotionItem {
  name: string;
  group: "g1" | "g2" | "g3" | "g4" | "g5" | "custom";
  order: number | null;
  intensity: number | null;
}

export interface EmotionThoughts {
  thought: string;
  before: string;
  fact_or_assumption: "" | "fact" | "assumption";
  unmet_expectation: string;
  alternative: string;
  reflection: {
    biggest_effect: string;
    helped: string;
    next_time: string;
    carry_tomorrow: string;
  };
}

export interface EmotionEntry {
  id: number;
  local_date: string;
  timestamp: string;
  mood_score: number | null;
  emotion_tags: string[];
  emotions: EmotionItem[];
  triggers: string[];
  behaviors: string[];
  needs: string[];
  thoughts: EmotionThoughts;
  context: string;
  entry_kind: "quick" | "detailed" | "reflection";
  body: string;
}
