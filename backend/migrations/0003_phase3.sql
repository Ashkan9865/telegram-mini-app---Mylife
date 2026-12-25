-- Phase 3 migration: AI data-level setting + report cache columns.
-- Run BEFORE deploying Phase 3 code:
--   wrangler d1 execute life_tracker_db --remote --file=./migrations/0003_phase3.sql
-- Safe to re-run except the two ALTER TABLE statements (SQLite has no
-- ADD COLUMN IF NOT EXISTS; if they error with "duplicate column", the
-- migration already ran and the rest is idempotent).

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Default: level 2 (aggregates + tags, no raw meal names / free notes).
INSERT OR IGNORE INTO app_settings (key, value, updated_at)
VALUES ('ai_data_level', '2', datetime('now'));

ALTER TABLE ai_reports ADD COLUMN data_level INTEGER CHECK(data_level IS NULL OR data_level IN (1, 2, 3));
ALTER TABLE ai_reports ADD COLUMN cache_key TEXT;

CREATE INDEX IF NOT EXISTS idx_ai_reports_cache ON ai_reports(cache_key, created_at DESC);
