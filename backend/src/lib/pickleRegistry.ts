/**
 * Pickle MCP table/column allowlist (V1.2.5), derived from backend/schema.sql
 * plus migrations 0014/0015 (trading/finance journal tables and columns).
 * ONLY tables/columns listed here are reachable through /mcp; everything
 * else (backup_runs, muse_api_log, pickle_mcp_log, idempotency_keys,
 * schema_migrations, ai_reports, finance_import_batches) is excluded by
 * construction, not by a denylist check. Regenerate by hand if the schema
 * gains a table Pickle should reach.
 * `required` = NOT NULL columns without a DB default (create_record must
 * supply them, except created_at/updated_at/timestamp/local_date which the
 * server fills when omitted).
 */
export interface PickleTable {
  module: string;
  pk: string;
  columns: Record<string, string>;
  required: string[];
}

export const PICKLE_TABLES: Record<string, PickleTable> = {
  sleep_logs: { module: "sleep", pk: "id", required: ["pair_id", "type", "timestamp", "local_date", "created_at", "updated_at"],
    columns: { id: "INTEGER", pair_id: "TEXT", type: "TEXT", timestamp: "TEXT", local_date: "TEXT", energy_level: "INTEGER", stress_level: "INTEGER", quality_score: "INTEGER", duration_minutes: "INTEGER", wake_count: "INTEGER", caffeine_before: "INTEGER", screen_before: "INTEGER", mood_tags_json: "TEXT", dream_text: "TEXT", dream_mood: "TEXT", awakenings_note: "TEXT", sleep_kind: "TEXT", started_at: "TEXT", ended_at: "TEXT", latency_minutes: "INTEGER", time_in_bed_minutes: "INTEGER", bedtime_at: "TEXT", sleep_onset_at: "TEXT", wake_at: "TEXT", out_of_bed_at: "TEXT", sleep_timezone: "TEXT", quality_overall_score: "INTEGER", quality_satisfaction_score: "INTEGER", restfulness_score: "INTEGER", morning_energy_score: "INTEGER", morning_sleepiness_score: "INTEGER", physical_fatigue_score: "INTEGER", mental_fatigue_score: "INTEGER", concentration_score: "INTEGER", morning_mood_score: "INTEGER", motivation_score: "INTEGER", caffeine_mg: "REAL", caffeine_last_at: "TEXT", alcohol_units: "REAL", alcohol_last_at: "TEXT", exercise_minutes: "INTEGER", exercise_last_at: "TEXT", exercise_intensity_score: "INTEGER", nap_minutes_daytime: "INTEGER", stress_score: "INTEGER", evening_mood_score: "INTEGER", screen_minutes_before_bed: "INTEGER", last_meal_at: "TEXT", last_meal_note: "TEXT", medication_status: "TEXT", medications_json: "TEXT", medication_note: "TEXT", environment_noise: "TEXT", environment_light: "TEXT", environment_temperature: "TEXT", environment_note: "TEXT", factors_note: "TEXT", note: "TEXT", created_at: "TEXT", updated_at: "TEXT", deleted_at: "TEXT" } },
  sleep_dreams: { module: "sleep", pk: "id", required: ["sleep_log_id", "created_at", "updated_at"],
    columns: { id: "INTEGER", sleep_log_id: "INTEGER", text: "TEXT", mood: "TEXT", sort_order: "INTEGER", created_at: "TEXT", updated_at: "TEXT" } },
  sleep_awakenings: { module: "sleep", pk: "id", required: ["sleep_log_id", "created_at", "updated_at"],
    columns: { id: "INTEGER", sleep_log_id: "INTEGER", time: "TEXT", duration_minutes: "INTEGER", note: "TEXT", sort_order: "INTEGER", created_at: "TEXT", updated_at: "TEXT" } },
  meal_logs: { module: "meals", pk: "id", required: ["pair_id", "type", "timestamp", "local_date", "created_at", "updated_at"],
    columns: { id: "INTEGER", pair_id: "TEXT", type: "TEXT", timestamp: "TEXT", local_date: "TEXT", meal_slot: "TEXT", meal_name: "TEXT", hunger_level: "INTEGER", fullness_level: "INTEGER", energy_level: "INTEGER", quality_score: "INTEGER", protein_g: "REAL", carbs_g: "REAL", fats_g: "REAL", attention_level: "INTEGER", distraction_level: "INTEGER", satisfaction_level: "INTEGER", intention: "TEXT", eating_speed: "INTEGER", symptoms_json: "TEXT", foods_json: "TEXT", portion_size: "TEXT", hunger_score: "INTEGER", pre_emotions_json: "TEXT", eating_reason: "TEXT", eating_reasons_json: "TEXT", mindfulness_score: "INTEGER", eating_pace: "TEXT", distraction_score: "INTEGER", distraction_sources_json: "TEXT", body_awareness_score: "INTEGER", satiety_state: "TEXT", enjoyment_score: "INTEGER", post_mood: "TEXT", noticed_satiety: "TEXT", note: "TEXT", created_at: "TEXT", updated_at: "TEXT", deleted_at: "TEXT" } },
  emotion_journal_entries: { module: "emotion", pk: "id", required: ["local_date", "timestamp", "created_at", "updated_at"],
    columns: { id: "INTEGER", local_date: "TEXT", timestamp: "TEXT", mood_score: "INTEGER", emotion_tags_json: "TEXT", body: "TEXT", created_at: "TEXT", updated_at: "TEXT", deleted_at: "TEXT", emotions_json: "TEXT", triggers_json: "TEXT", behaviors_json: "TEXT", needs_json: "TEXT", thoughts_json: "TEXT", context: "TEXT", entry_kind: "TEXT" } },
  daily_tasks: { module: "tasks", pk: "id", required: ["local_date", "title", "created_at", "updated_at"],
    columns: { id: "INTEGER", local_date: "TEXT", title: "TEXT", category: "TEXT", priority: "TEXT", is_done: "INTEGER", done_at: "TEXT", due_time: "TEXT", recurrence: "TEXT", estimated_minutes: "INTEGER", note: "TEXT", is_template: "INTEGER", template_id: "INTEGER", recurrence_rule_json: "TEXT", created_at: "TEXT", updated_at: "TEXT", deleted_at: "TEXT" } },
  workout_sessions: { module: "workouts", pk: "id", required: ["local_date", "check_in_time", "created_at", "updated_at"],
    columns: { id: "INTEGER", local_date: "TEXT", check_in_time: "TEXT", check_out_time: "TEXT", workout_type: "TEXT", pre_energy: "INTEGER", pre_mood: "TEXT", pre_stress: "INTEGER", post_energy: "INTEGER", post_pump: "INTEGER", post_soreness: "INTEGER", post_mood: "TEXT", note: "TEXT", created_at: "TEXT", updated_at: "TEXT", deleted_at: "TEXT" } },
  workout_exercises: { module: "workouts", pk: "id", required: ["session_id", "exercise_name", "sets", "reps", "created_at"],
    columns: { id: "INTEGER", session_id: "INTEGER", order_index: "INTEGER", exercise_name: "TEXT", sets: "INTEGER", reps: "INTEGER", weight: "REAL", weight_unit: "TEXT", rpe: "REAL", rest_sec: "INTEGER", note: "TEXT", sets_json: "TEXT", muscle_group: "TEXT", created_at: "TEXT" } },
  gym_weekly_plans: { module: "gym", pk: "id", required: ["week_start", "created_at", "updated_at"],
    columns: { id: "INTEGER", week_start: "TEXT", created_at: "TEXT", updated_at: "TEXT" } },
  gym_plan_items: { module: "gym", pk: "id", required: ["plan_id", "day_key", "slot_key", "exercise_name", "created_at", "updated_at"],
    columns: { id: "INTEGER", plan_id: "INTEGER", day_key: "TEXT", slot_key: "TEXT", order_index: "INTEGER", exercise_name: "TEXT", sets: "INTEGER", reps_min: "INTEGER", reps_max: "INTEGER", optional: "INTEGER", included: "INTEGER", status: "TEXT", note: "TEXT", workout_session_id: "INTEGER", workout_exercise_id: "INTEGER", created_at: "TEXT", updated_at: "TEXT" } },
  activity_logs: { module: "activity", pk: "id", required: ["local_date", "timestamp", "title", "created_at"],
    columns: { id: "INTEGER", local_date: "TEXT", timestamp: "TEXT", title: "TEXT", category: "TEXT", duration_minutes: "INTEGER", note: "TEXT", created_at: "TEXT", deleted_at: "TEXT", started_at: "TEXT", ended_at: "TEXT", is_habit: "INTEGER" } },
  wellness_logs: { module: "wellness", pk: "id", required: ["local_date", "timestamp", "kind", "name", "created_at"],
    columns: { id: "INTEGER", local_date: "TEXT", timestamp: "TEXT", kind: "TEXT", name: "TEXT", amount: "REAL", unit: "TEXT", note: "TEXT", created_at: "TEXT", deleted_at: "TEXT", status: "TEXT", scheduled_time: "TEXT", inventory_units: "REAL" } },
  finance_logs: { module: "finance", pk: "id", required: ["timestamp", "local_date", "kind", "category", "amount_minor", "created_at", "updated_at"],
    columns: { id: "INTEGER", timestamp: "TEXT", local_date: "TEXT", kind: "TEXT", currency: "TEXT", category: "TEXT", amount_minor: "INTEGER", payment_method: "TEXT", note: "TEXT", account_id: "INTEGER", goal_id: "INTEGER", is_template: "INTEGER", template_id: "INTEGER", recurrence_rule_json: "TEXT", is_transfer: "INTEGER", created_at: "TEXT", updated_at: "TEXT", deleted_at: "TEXT", subcategory: "TEXT", necessity: "TEXT", merchant: "TEXT", emotion_before: "TEXT", emotion_after: "TEXT", urge_score: "INTEGER", is_planned: "INTEGER", tags_json: "TEXT", original_currency: "TEXT", original_amount_minor: "INTEGER", fx_rate: "REAL", normalized_currency: "TEXT", normalized_amount_minor: "INTEGER", transfer_group_id: "TEXT", counterparty_account_id: "INTEGER", source: "TEXT", import_batch_id: "TEXT", external_id: "TEXT" } },
  finance_accounts: { module: "finance", pk: "id", required: ["name", "created_at", "updated_at"],
    columns: { id: "INTEGER", name: "TEXT", currency: "TEXT", opening_balance_minor: "INTEGER", is_active: "INTEGER", sort_order: "INTEGER", created_at: "TEXT", updated_at: "TEXT", account_type: "TEXT", institution: "TEXT", note: "TEXT", last_reconciled_at: "TEXT", reconciled_balance_minor: "INTEGER" } },
  finance_budgets: { module: "finance", pk: "id", required: ["category", "monthly_limit_minor", "created_at", "updated_at"],
    columns: { id: "INTEGER", category: "TEXT", currency: "TEXT", monthly_limit_minor: "INTEGER", created_at: "TEXT", updated_at: "TEXT" } },
  finance_goals: { module: "finance", pk: "id", required: ["name", "target_minor", "created_at", "updated_at"],
    columns: { id: "INTEGER", name: "TEXT", currency: "TEXT", target_minor: "INTEGER", saved_minor: "INTEGER", deadline: "TEXT", is_active: "INTEGER", created_at: "TEXT", updated_at: "TEXT", monthly_contribution_minor: "INTEGER", priority: "INTEGER", note: "TEXT" } },
  finance_budget_plans: { module: "finance", pk: "id", required: ["limit_minor", "created_at", "updated_at"],
    columns: { id: "INTEGER", name: "TEXT", category: "TEXT", subcategory: "TEXT", necessity: "TEXT", currency: "TEXT", period_type: "TEXT", period_start: "TEXT", period_end: "TEXT", limit_minor: "INTEGER", alert_threshold_pct: "REAL", rollover: "INTEGER", is_template: "INTEGER", is_active: "INTEGER", created_at: "TEXT", updated_at: "TEXT" } },
  finance_budget_history: { module: "finance", pk: "id", required: ["budget_id", "period_start", "period_end", "limit_minor", "spent_minor", "recorded_at"],
    columns: { id: "INTEGER", budget_id: "INTEGER", period_start: "TEXT", period_end: "TEXT", limit_minor: "INTEGER", spent_minor: "INTEGER", recorded_at: "TEXT" } },
  finance_reconciliations: { module: "finance", pk: "id", required: ["account_id", "statement_balance_minor", "computed_balance_minor", "difference_minor", "created_at"],
    columns: { id: "INTEGER", account_id: "INTEGER", currency: "TEXT", statement_balance_minor: "INTEGER", computed_balance_minor: "INTEGER", difference_minor: "INTEGER", adjustment_log_id: "INTEGER", note: "TEXT", created_at: "TEXT" } },
  trades: { module: "trading", pk: "id", required: ["symbol", "side", "entry_at", "entry_local_date", "entry_price", "margin_usdt", "order_value_usdt", "qty", "created_at", "updated_at"],
    columns: { id: "INTEGER", account_id: "INTEGER", trade_number: "INTEGER", tag: "TEXT", ps_tag: "TEXT", exchange: "TEXT", market_type: "TEXT", symbol: "TEXT", strategy: "TEXT", side: "TEXT", order_type: "TEXT", timeframe: "TEXT", entry_at: "TEXT", entry_local_date: "TEXT", entry_price: "REAL", margin_usdt: "REAL", leverage: "REAL", order_value_usdt: "REAL", qty: "REAL", entry_fee_rate_pct: "REAL", stop_loss_price: "REAL", take_profit_price: "REAL", entry_screenshot_url: "TEXT", checklist_json: "TEXT", checklist_score: "REAL", position_to_acc_pct: "REAL", planned_sl_pct: "REAL", risk_amount_usdt: "REAL", acc_risked_pct: "REAL", planned_rr: "REAL", status: "TEXT", closed_pct: "REAL", last_exit_at: "TEXT", avg_exit_price: "REAL", total_gross_pnl_usdt: "REAL", total_fees_usdt: "REAL", total_funding_fee_usdt: "REAL", total_net_pnl_usdt: "REAL", actual_rr: "REAL", trade_gain_pct: "REAL", account_change_pct: "REAL", balance_before_usdt: "REAL", balance_after_usdt: "REAL", duration_minutes: "INTEGER", outcome: "TEXT", primary_tracking: "TEXT", rating: "INTEGER", mistake_tags_json: "TEXT", memo: "TEXT", lesson: "TEXT", created_at: "TEXT", updated_at: "TEXT", deleted_at: "TEXT", session: "TEXT", setup: "TEXT", strategy_id: "INTEGER", setup_id: "INTEGER", strategy_version_id: "INTEGER", setup_version_id: "INTEGER", is_backtest: "INTEGER", backtest_label: "TEXT", execution_json: "TEXT", import_key: "TEXT" } },
  trade_exits: { module: "trading", pk: "id", required: ["trade_id", "exit_at", "exit_local_date", "exit_price", "pct_of_margin_closed", "created_at"],
    columns: { id: "INTEGER", trade_id: "INTEGER", exit_at: "TEXT", exit_local_date: "TEXT", exit_price: "REAL", pct_of_margin_closed: "REAL", exit_type: "TEXT", exit_fee_rate_pct: "REAL", tracking: "TEXT", exit_screenshot_url: "TEXT", gross_pnl_usdt: "REAL", fees_usdt: "REAL", funding_fee_usdt: "REAL", net_pnl_usdt: "REAL", actual_rr: "REAL", note: "TEXT", created_at: "TEXT" } },
  trade_checkins: { module: "trading", pk: "id", required: ["trade_id", "phase", "timestamp", "local_date", "created_at", "updated_at"],
    columns: { id: "INTEGER", trade_id: "INTEGER", phase: "TEXT", timestamp: "TEXT", local_date: "TEXT", primary_emotion: "TEXT", emotion_tags_json: "TEXT", energy_level: "INTEGER", stress_level: "INTEGER", confidence_level: "INTEGER", focus_level: "INTEGER", fomo_urge: "INTEGER", rule_adherence: "INTEGER", followed_checklist: "INTEGER", followed_plan: "INTEGER", body_state_note: "TEXT", trigger_note: "TEXT", self_talk: "TEXT", mistake_tags_json: "TEXT", lesson_learned: "TEXT", created_at: "TEXT", updated_at: "TEXT" } },
  trading_journal_entries: { module: "trading", pk: "id", required: ["local_date", "timestamp", "kind", "created_at"],
    columns: { id: "INTEGER", local_date: "TEXT", timestamp: "TEXT", kind: "TEXT", title: "TEXT", body: "TEXT", symbol: "TEXT", timeframe: "TEXT", created_at: "TEXT", deleted_at: "TEXT" } },
  trading_accounts: { module: "trading", pk: "id", required: ["name", "created_at", "updated_at"],
    columns: { id: "INTEGER", name: "TEXT", currency: "TEXT", starting_balance_cents: "INTEGER", default_risk_pct: "REAL", default_fee_rate_pct: "REAL", is_active: "INTEGER", daily_loss_cap_usdt: "REAL", created_at: "TEXT", updated_at: "TEXT" } },
  trading_transfers: { module: "trading", pk: "id", required: ["timestamp", "local_date", "direction", "amount_cents", "created_at"],
    columns: { id: "INTEGER", account_id: "INTEGER", timestamp: "TEXT", local_date: "TEXT", direction: "TEXT", amount_cents: "INTEGER", screenshot_url: "TEXT", note: "TEXT", created_at: "TEXT", deleted_at: "TEXT" } },
  trading_variables: { module: "trading", pk: "id", required: ["kind", "value"],
    columns: { id: "INTEGER", kind: "TEXT", value: "TEXT", label: "TEXT", meta_json: "TEXT", sort_order: "INTEGER", is_active: "INTEGER" } },
  trading_strategies: { module: "trading", pk: "id", required: ["name", "created_at", "updated_at"],
    columns: { id: "INTEGER", name: "TEXT", description: "TEXT", current_version: "INTEGER", is_active: "INTEGER", created_at: "TEXT", updated_at: "TEXT", deleted_at: "TEXT" } },
  trading_strategy_versions: { module: "trading", pk: "id", required: ["strategy_id", "version", "created_at"],
    columns: { id: "INTEGER", strategy_id: "INTEGER", version: "INTEGER", entry_rules: "TEXT", exit_rules: "TEXT", risk_rules: "TEXT", invalidation: "TEXT", notes: "TEXT", created_at: "TEXT" } },
  trading_setups: { module: "trading", pk: "id", required: ["name", "created_at", "updated_at"],
    columns: { id: "INTEGER", strategy_id: "INTEGER", name: "TEXT", description: "TEXT", current_version: "INTEGER", is_active: "INTEGER", created_at: "TEXT", updated_at: "TEXT", deleted_at: "TEXT" } },
  trading_setup_versions: { module: "trading", pk: "id", required: ["setup_id", "version", "created_at"],
    columns: { id: "INTEGER", setup_id: "INTEGER", version: "INTEGER", entry_rules: "TEXT", exit_rules: "TEXT", risk_rules: "TEXT", invalidation: "TEXT", notes: "TEXT", created_at: "TEXT" } },
  trade_screenshots: { module: "trading", pk: "id", required: ["trade_id", "stage", "url", "created_at"],
    columns: { id: "INTEGER", trade_id: "INTEGER", stage: "TEXT", url: "TEXT", note: "TEXT", taken_at: "TEXT", created_at: "TEXT", deleted_at: "TEXT" } },
  trading_risk_limits: { module: "trading", pk: "account_id", required: ["updated_at"],
    columns: { account_id: "INTEGER", max_risk_per_trade_pct: "REAL", max_daily_loss_usdt: "REAL", max_weekly_loss_usdt: "REAL", max_open_positions: "INTEGER", max_trades_per_day: "INTEGER", max_consecutive_losses: "INTEGER", discipline_weights_json: "TEXT", updated_at: "TEXT" } },
  app_settings: { module: "settings", pk: "key", required: ["value", "updated_at"],
    columns: { key: "TEXT", value: "TEXT", updated_at: "TEXT" } },
  app_lists: { module: "settings", pk: "id", required: ["kind", "value"],
    columns: { id: "INTEGER", kind: "TEXT", value: "TEXT", label: "TEXT", meta_json: "TEXT", sort_order: "INTEGER", is_active: "INTEGER", created_at: "TEXT", updated_at: "TEXT" } },
};
