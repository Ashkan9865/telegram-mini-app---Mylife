-- Phase 0+1 migration for an EXISTING D1 database (2026-12-23).
-- Fresh installs can just run schema.sql; this file upgrades a live DB.
-- Run: wrangler d1 execute life_tracker_db --remote --file=./migrations/0002_phase0_1.sql
-- (from backend/). Take a backup first.

-- 1) backup_runs.status must accept 'not_configured' (CHECK cannot be altered
--    in place in SQLite, so rebuild the table).
CREATE TABLE IF NOT EXISTS backup_runs_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger_source TEXT NOT NULL CHECK(trigger_source IN ('cron', 'bot', 'api')),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK(status IN ('running', 'ok', 'partial', 'failed', 'not_configured')),
  r2_prefix TEXT NOT NULL DEFAULT '',
  gdrive_status TEXT NOT NULL DEFAULT '',
  row_counts_json TEXT NOT NULL DEFAULT '{}',
  error_message TEXT NOT NULL DEFAULT ''
);
INSERT OR IGNORE INTO backup_runs_new
  (id, trigger_source, started_at, finished_at, status, r2_prefix, gdrive_status, row_counts_json, error_message)
  SELECT id, trigger_source, started_at, finished_at, status, r2_prefix, gdrive_status, row_counts_json, error_message
  FROM backup_runs;
DROP TABLE backup_runs;
ALTER TABLE backup_runs_new RENAME TO backup_runs;
CREATE INDEX IF NOT EXISTS idx_backup_runs_started ON backup_runs(started_at DESC);

-- 2) Idempotency keys.
CREATE TABLE IF NOT EXISTS idempotency_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  route TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  response_json TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(route, idempotency_key)
);

-- 3) Clean pre-existing duplicates so the unique pair indexes can be built.
--    Keeps the NEWEST row per (pair_id, type); older duplicates soft-deleted.
--    To inspect first, run:
--    SELECT pair_id, type, COUNT(*) c FROM sleep_logs WHERE deleted_at IS NULL GROUP BY 1,2 HAVING c>1;
UPDATE sleep_logs SET deleted_at = datetime('now')
WHERE deleted_at IS NULL AND id NOT IN (
  SELECT MAX(id) FROM sleep_logs WHERE deleted_at IS NULL GROUP BY pair_id, type
);
UPDATE meal_logs SET deleted_at = datetime('now')
WHERE deleted_at IS NULL AND id NOT IN (
  SELECT MAX(id) FROM meal_logs WHERE deleted_at IS NULL GROUP BY pair_id, type
);

-- 4) Close extra active workout sessions (keep the newest active one).
UPDATE workout_sessions
SET check_out_time = datetime('now'), updated_at = datetime('now')
WHERE check_out_time IS NULL AND deleted_at IS NULL
  AND id NOT IN (SELECT MAX(id) FROM workout_sessions WHERE check_out_time IS NULL AND deleted_at IS NULL);

-- 5) Unique indexes.
CREATE UNIQUE INDEX IF NOT EXISTS uq_sleep_pair_type
  ON sleep_logs(pair_id, type) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_meal_pair_type
  ON meal_logs(pair_id, type) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_one_active_workout
  ON workout_sessions((1)) WHERE check_out_time IS NULL AND deleted_at IS NULL;
