-- Phase 15: emotional journal (separate from trading journal) + nap
-- start/end times on sleep_logs. Run once, after 0009.
-- NOTE: the two ALTER TABLEs are not idempotent in SQLite; if this file
-- was already applied, do not run it again (check schema_migrations).

CREATE TABLE IF NOT EXISTS emotion_journal_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  local_date TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  mood_score INTEGER CHECK(mood_score IS NULL OR mood_score BETWEEN 1 AND 5),
  emotion_tags_json TEXT NOT NULL DEFAULT '[]',
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_emotion_journal_date
  ON emotion_journal_entries(local_date, deleted_at);

ALTER TABLE sleep_logs ADD COLUMN started_at TEXT;
ALTER TABLE sleep_logs ADD COLUMN ended_at TEXT;

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0010_phase15_emotion_nap', datetime('now'));
