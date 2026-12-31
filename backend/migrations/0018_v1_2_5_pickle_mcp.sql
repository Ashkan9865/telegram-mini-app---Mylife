-- V1.2.5: Pickle MCP server audit log. Run once only, after 0017, after a
-- backup:
--   wrangler d1 execute life_tracker_db --remote --file=./migrations/0018_v1_2_5_pickle_mcp.sql
-- Additive only: one new table. Stores tool/table/record_id/status/time
-- ONLY -- never the tool payload and never the PICKLE_MCP_TOKEN. The /mcp
-- endpoint itself works before this migration (audit is best-effort), but
-- run it so every Pickle write/delete leaves a trail.
CREATE TABLE IF NOT EXISTS pickle_mcp_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tool TEXT NOT NULL,
  table_name TEXT,
  record_id TEXT,
  status TEXT NOT NULL CHECK(status IN ('ok', 'error')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pickle_mcp_log_created
  ON pickle_mcp_log(created_at DESC, id DESC);
CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0018_v1_2_5_pickle_mcp', datetime('now'));
