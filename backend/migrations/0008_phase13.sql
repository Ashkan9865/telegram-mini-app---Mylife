-- Phase 13 backend migration (run ONCE, after a backup, in the same
-- deploy window as 0007 if that has not run yet: 0007 first, then 0008,
-- then deploy the new backend).
--   wrangler d1 execute life_tracker_db --remote --file=./migrations/0007_order_type_custom.sql
--   wrangler d1 execute life_tracker_db --remote --file=./migrations/0008_phase13.sql
-- Additive only: new columns with defaults + new tables. Existing rows
-- keep working; templates/settings live in app_settings/app_lists.
-- NOT idempotent (ADD COLUMN): if interrupted, check
--   SELECT id FROM schema_migrations WHERE id='0008_phase13';
-- before deciding whether to re-run or restore.

-- Tasks: template/occurrence separation + customizable recurrence rule.
ALTER TABLE daily_tasks ADD COLUMN is_template INTEGER NOT NULL DEFAULT 0;
ALTER TABLE daily_tasks ADD COLUMN template_id INTEGER;
ALTER TABLE daily_tasks ADD COLUMN recurrence_rule_json TEXT NOT NULL DEFAULT '{}';

-- Sleep: night vs nap, latency / time-in-bed for efficiency.
ALTER TABLE sleep_logs ADD COLUMN sleep_kind TEXT NOT NULL DEFAULT 'night'
  CHECK(sleep_kind IN ('night', 'nap'));
ALTER TABLE sleep_logs ADD COLUMN latency_minutes INTEGER
  CHECK(latency_minutes IS NULL OR latency_minutes BETWEEN 0 AND 600);
ALTER TABLE sleep_logs ADD COLUMN time_in_bed_minutes INTEGER
  CHECK(time_in_bed_minutes IS NULL OR time_in_bed_minutes BETWEEN 0 AND 1440);

-- Meals: post-meal symptoms.
ALTER TABLE meal_logs ADD COLUMN symptoms_json TEXT NOT NULL DEFAULT '[]';

-- Gym: set-by-set detail + muscle group.
ALTER TABLE workout_exercises ADD COLUMN sets_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE workout_exercises ADD COLUMN muscle_group TEXT NOT NULL DEFAULT '';

-- Activity: timer + habit flag.
ALTER TABLE activity_logs ADD COLUMN started_at TEXT;
ALTER TABLE activity_logs ADD COLUMN ended_at TEXT;
ALTER TABLE activity_logs ADD COLUMN is_habit INTEGER NOT NULL DEFAULT 0;

-- Wellness (pills/supplements in health): schedule status + inventory.
ALTER TABLE wellness_logs ADD COLUMN status TEXT NOT NULL DEFAULT 'taken'
  CHECK(status IN ('taken', 'skipped', 'missed'));
ALTER TABLE wellness_logs ADD COLUMN scheduled_time TEXT;
ALTER TABLE wellness_logs ADD COLUMN inventory_units REAL NOT NULL DEFAULT 0;

-- Finance: accounts, recurring templates, transfers, savings goals.
ALTER TABLE finance_logs ADD COLUMN account_id INTEGER;
ALTER TABLE finance_logs ADD COLUMN goal_id INTEGER;
ALTER TABLE finance_logs ADD COLUMN is_template INTEGER NOT NULL DEFAULT 0;
ALTER TABLE finance_logs ADD COLUMN template_id INTEGER;
ALTER TABLE finance_logs ADD COLUMN recurrence_rule_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE finance_logs ADD COLUMN is_transfer INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS finance_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK(length(trim(name)) > 0),
  currency TEXT NOT NULL DEFAULT 'IRT' CHECK(currency IN ('IRT', 'USD', 'USDT')),
  opening_balance_minor INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 50,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO finance_accounts (id, name, currency, opening_balance_minor, sort_order, created_at, updated_at)
VALUES (1, 'نقدی', 'IRT', 0, 1, datetime('now'), datetime('now'));

CREATE TABLE IF NOT EXISTS finance_budgets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL CHECK(length(trim(category)) > 0),
  currency TEXT NOT NULL DEFAULT 'IRT' CHECK(currency IN ('IRT', 'USD', 'USDT')),
  monthly_limit_minor INTEGER NOT NULL CHECK(monthly_limit_minor > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(category, currency)
);

CREATE TABLE IF NOT EXISTS finance_goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK(length(trim(name)) > 0),
  currency TEXT NOT NULL DEFAULT 'IRT' CHECK(currency IN ('IRT', 'USD', 'USDT')),
  target_minor INTEGER NOT NULL CHECK(target_minor > 0),
  saved_minor INTEGER NOT NULL DEFAULT 0,
  deadline TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Trading: funding fees, multi-account, per-account daily loss cap.
ALTER TABLE trades ADD COLUMN total_funding_fee_usdt REAL NOT NULL DEFAULT 0;
ALTER TABLE trade_exits ADD COLUMN funding_fee_usdt REAL NOT NULL DEFAULT 0
  CHECK(funding_fee_usdt >= 0);
ALTER TABLE trading_accounts ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;
ALTER TABLE trading_accounts ADD COLUMN daily_loss_cap_usdt REAL
  CHECK(daily_loss_cap_usdt IS NULL OR daily_loss_cap_usdt > 0);

CREATE INDEX IF NOT EXISTS idx_tasks_template ON daily_tasks(template_id, local_date);
CREATE INDEX IF NOT EXISTS idx_tasks_overdue ON daily_tasks(is_done, local_date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_finance_account ON finance_logs(account_id, local_date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_finance_template ON finance_logs(template_id, local_date);
CREATE INDEX IF NOT EXISTS idx_trades_account ON trades(account_id, entry_at, deleted_at);
CREATE INDEX IF NOT EXISTS idx_trade_exits_date ON trade_exits(exit_local_date, exit_at);
CREATE INDEX IF NOT EXISTS idx_wellness_name ON wellness_logs(kind, name, local_date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_activity_title ON activity_logs(title, local_date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_exercises_name ON workout_exercises(exercise_name, session_id);
CREATE INDEX IF NOT EXISTS idx_meal_name ON meal_logs(meal_name, local_date, deleted_at);

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0008_phase13', datetime('now'));
