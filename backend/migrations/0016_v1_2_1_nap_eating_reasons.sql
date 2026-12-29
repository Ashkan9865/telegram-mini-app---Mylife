-- V1.2.1: multi-value eating reasons. Legacy eating_reason is preserved
-- and read compatibly; new writes fill eating_reasons_json.
ALTER TABLE meal_logs ADD COLUMN eating_reasons_json TEXT NOT NULL DEFAULT '[]';
CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0016_v1_2_1_nap_eating_reasons', datetime('now'));
