-- V1.2.2: weekly gym program. One plan per Jalali week (Saturday start,
-- stored as Gregorian ISO week_start). New week = fresh plan; old plans and
-- workout history are preserved. Additive only.
CREATE TABLE IF NOT EXISTS gym_weekly_plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  week_start TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS gym_plan_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id INTEGER NOT NULL REFERENCES gym_weekly_plans(id) ON DELETE CASCADE,
  day_key TEXT NOT NULL CHECK(day_key IN ('push','legs','pull')),
  slot_key TEXT NOT NULL,
  order_index INTEGER NOT NULL DEFAULT 0,
  exercise_name TEXT NOT NULL CHECK(length(trim(exercise_name)) > 0),
  sets INTEGER NOT NULL DEFAULT 3 CHECK(sets > 0),
  reps_min INTEGER NOT NULL DEFAULT 8 CHECK(reps_min > 0),
  reps_max INTEGER NOT NULL DEFAULT 12 CHECK(reps_max >= reps_min),
  optional INTEGER NOT NULL DEFAULT 0,
  included INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','done','skipped')),
  note TEXT NOT NULL DEFAULT '',
  workout_session_id INTEGER,
  workout_exercise_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(plan_id, slot_key)
);
CREATE INDEX IF NOT EXISTS idx_gym_plan_items_plan ON gym_plan_items(plan_id, day_key, order_index);
CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0017_v1_2_2_gym_weekly_plan', datetime('now'));
