-- Phase A-D backend migration (2026-12-25): sleep dreams/awakenings child
-- tables, schema_migrations ledger, unique trade_number (with dedupe),
-- pagination indexes.
-- Run BEFORE deploying the new backend code, after a backup:
--   wrangler d1 execute life_tracker_db --remote --file=./migrations/0005_dreams_awakenings_pagination.sql
-- Idempotent-safe: every statement can be re-run (IF NOT EXISTS / guarded
-- backfill / dedupe is a no-op once numbers are unique).

-- 1) Migration ledger (BE-18). Prior migrations are recorded as applied:
--    they were run manually before this ledger existed.
CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0002_phase0_1', datetime('now')),
  ('0003_phase3', datetime('now')),
  ('0004_customizable_lists', datetime('now')),
  ('0005_dreams_awakenings_pagination', datetime('now'));

-- 2) Dreams & awakenings as child rows of the post_sleep log (BE-02).
--    Absence of rows means "not recorded", never zero. Legacy columns
--    dream_text/dream_mood/awakenings_note on sleep_logs stay as a mirror
--    of the first dream / joined awakening notes for older readers.
CREATE TABLE IF NOT EXISTS sleep_dreams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sleep_log_id INTEGER NOT NULL,
  text TEXT NOT NULL DEFAULT '' CHECK(length(trim(text)) > 0 OR length(trim(mood)) > 0),
  mood TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (sleep_log_id) REFERENCES sleep_logs(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_sleep_dreams_log ON sleep_dreams(sleep_log_id, sort_order, id);

CREATE TABLE IF NOT EXISTS sleep_awakenings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sleep_log_id INTEGER NOT NULL,
  time TEXT,
  duration_minutes INTEGER CHECK(duration_minutes IS NULL OR duration_minutes BETWEEN 0 AND 720),
  note TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (sleep_log_id) REFERENCES sleep_logs(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_sleep_awakenings_log ON sleep_awakenings(sleep_log_id, sort_order, id);

-- Backfill legacy dream/awakening text (post_sleep only). Guarded by
-- NOT EXISTS so re-running never duplicates. Pre-sleep legacy values are
-- left untouched in their columns (polluted data is not silently erased).
INSERT INTO sleep_dreams (sleep_log_id, text, mood, sort_order, created_at, updated_at)
SELECT s.id, s.dream_text, s.dream_mood, 0, s.created_at, s.updated_at
FROM sleep_logs s
WHERE s.type = 'post_sleep' AND trim(s.dream_text) <> ''
  AND NOT EXISTS (SELECT 1 FROM sleep_dreams d WHERE d.sleep_log_id = s.id);

INSERT INTO sleep_awakenings (sleep_log_id, time, duration_minutes, note, sort_order, created_at, updated_at)
SELECT s.id, NULL, NULL, s.awakenings_note, 0, s.created_at, s.updated_at
FROM sleep_logs s
WHERE s.type = 'post_sleep' AND trim(s.awakenings_note) <> ''
  AND NOT EXISTS (SELECT 1 FROM sleep_awakenings a WHERE a.sleep_log_id = s.id);

-- 3) Unique trade_number (BE-06). Dedupe first (no temp tables: D1 file
--    execution semantics stay trivially safe). The lowest id keeps its
--    number. Step 1 marks later duplicates as -id (unique negatives);
--    step 2 renumbers them above the current maximum. Two steps because
--    a single MAX+1 UPDATE can assign the same value to several rows.
--    No-op when numbers are already unique.
UPDATE trades
SET trade_number = -id
WHERE trade_number IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM trades earlier
    WHERE earlier.trade_number = trades.trade_number AND earlier.id < trades.id
  );
UPDATE trades
SET trade_number = (SELECT COALESCE(MAX(trade_number), 0) FROM trades WHERE trade_number > 0)
                 + (-trade_number)
WHERE trade_number < 0;

CREATE UNIQUE INDEX IF NOT EXISTS uq_trades_trade_number
  ON trades(trade_number) WHERE trade_number IS NOT NULL;

-- 4) Cursor-pagination indexes: (deleted_at, timestamp DESC, id DESC)
--    matches list ordering + (timestamp, id) tuple cursor.
CREATE INDEX IF NOT EXISTS idx_sleep_page ON sleep_logs(deleted_at, timestamp DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_meal_page ON meal_logs(deleted_at, timestamp DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_finance_page ON finance_logs(deleted_at, timestamp DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_trades_page ON trades(deleted_at, entry_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_journal_page ON trading_journal_entries(deleted_at, timestamp DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_workout_page ON workout_sessions(deleted_at, check_in_time DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_activity_page ON activity_logs(deleted_at, local_date, timestamp DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_wellness_page ON wellness_logs(deleted_at, local_date, timestamp DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_idempotency_created ON idempotency_keys(created_at);
