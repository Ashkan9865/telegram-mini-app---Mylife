-- V1.1.9 Emotion Journal. Run once only, after 0012, after a backup:
--   wrangler d1 execute life_tracker_db --remote --file=./migrations/0013_v1_1_9_emotion_journal.sql
-- Additive only: new columns on emotion_journal_entries, all defaulting to
-- '[]'/'{}'/''/'quick', so existing rows keep their exact values. The
-- legacy mood_score (1-5) and emotion_tags_json stay untouched; old tags
-- are mapped to structured emotions at read time with intensity NULL
-- (not recorded), which is different from zero. ALTER TABLE ADD COLUMN
-- is not idempotent in SQLite; do not re-run (check schema_migrations).

-- Structured emotions: [{"name","group","order","intensity"}]. "group" is
-- a neutral internal ordering key (g1..g5 or custom) and is never shown;
-- "order" is the fixed catalog position; intensity is 1-10 or null.
ALTER TABLE emotion_journal_entries ADD COLUMN emotions_json TEXT NOT NULL DEFAULT '[]';
-- Structured, user-extensible lists of names.
ALTER TABLE emotion_journal_entries ADD COLUMN triggers_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE emotion_journal_entries ADD COLUMN behaviors_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE emotion_journal_entries ADD COLUMN needs_json TEXT NOT NULL DEFAULT '[]';
-- Optional thoughts + daily-reflection answers (sensitive free text;
-- shown only inside the journal and Ashkan's own full weekly review).
ALTER TABLE emotion_journal_entries ADD COLUMN thoughts_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE emotion_journal_entries ADD COLUMN context TEXT NOT NULL DEFAULT '';
ALTER TABLE emotion_journal_entries ADD COLUMN entry_kind TEXT NOT NULL DEFAULT 'quick'
  CHECK(entry_kind IN ('quick', 'detailed', 'reflection'));

CREATE INDEX IF NOT EXISTS idx_emotion_journal_kind
  ON emotion_journal_entries(entry_kind, local_date, deleted_at);

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0013_v1_1_9_emotion_journal', datetime('now'));
