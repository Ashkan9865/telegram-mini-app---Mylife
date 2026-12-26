-- Phase 9 backend migration (2026-12-26): Muse API audit log.
-- Run BEFORE (or right after) deploying the new backend code, after a backup:
--   wrangler d1 execute life_tracker_db --remote --file=./migrations/0006_muse_api.sql
-- The backend tolerates a missing muse_api_log table (audit insert is
-- best-effort), so deploying code first does not break /api/muse/*.
-- Also set the API token secret (never commit the value):
--   wrangler secret put MUSE_API_TOKEN
-- Idempotent-safe: every statement can be re-run.

-- Audit trail for /api/muse/*: method/endpoint/status only.
-- Never stores payloads, headers, or the token.
CREATE TABLE IF NOT EXISTS muse_api_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  method TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  status INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_muse_api_log_created
  ON muse_api_log(created_at DESC, id DESC);

-- Migration ledger (created in 0005; recreated here so this file also
-- works standalone on a database that somehow skipped 0005).
CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0006_muse_api', datetime('now'));
