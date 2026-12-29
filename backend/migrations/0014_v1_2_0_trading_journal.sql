-- V1.2.0 Trading Journal. Run once only, after 0013, after a backup:
--   wrangler d1 execute life_tracker_db --remote --file=./migrations/0014_v1_2_0_trading_journal.sql
-- Additive only: new columns on trades (all defaulted, existing rows keep
-- their exact values and stay live/non-backtest), plus new tables for
-- versioned strategies/setups, staged screenshots and risk limits.
-- The legacy trades.strategy free text, entry/exit screenshot URLs and
-- trade_checkins psychology rows are untouched and keep working.
-- ALTER TABLE ADD COLUMN is not idempotent in SQLite; do not re-run
-- (check schema_migrations).

-- Trade-log fields that had no home before: session + setup as free text
-- (typing-only suggestions in the UI), links to the versioned strategy /
-- setup definitions, backtest separation, execution evaluation and the
-- CSV-import duplicate key.
ALTER TABLE trades ADD COLUMN session TEXT NOT NULL DEFAULT '';
ALTER TABLE trades ADD COLUMN setup TEXT NOT NULL DEFAULT '';
ALTER TABLE trades ADD COLUMN strategy_id INTEGER REFERENCES trading_strategies(id);
ALTER TABLE trades ADD COLUMN setup_id INTEGER REFERENCES trading_setups(id);
-- The exact definition version the trade was taken under; editing a
-- strategy creates a new version row and never rewrites history.
ALTER TABLE trades ADD COLUMN strategy_version_id INTEGER REFERENCES trading_strategy_versions(id);
ALTER TABLE trades ADD COLUMN setup_version_id INTEGER REFERENCES trading_setup_versions(id);
ALTER TABLE trades ADD COLUMN is_backtest INTEGER NOT NULL DEFAULT 0 CHECK(is_backtest IN (0, 1));
ALTER TABLE trades ADD COLUMN backtest_label TEXT NOT NULL DEFAULT '';
-- {"scores":{criterion:0|1|2|null},"weights":{...},"note","strengths","improvements"}
ALTER TABLE trades ADD COLUMN execution_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE trades ADD COLUMN import_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_trades_import_key
  ON trades(import_key) WHERE import_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_trades_backtest
  ON trades(is_backtest, entry_local_date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_trades_strategy_setup
  ON trades(strategy_id, setup_id, deleted_at);

-- Versioned strategy definitions. current_version points at the latest
-- row in trading_strategy_versions; old versions are preserved forever.
CREATE TABLE IF NOT EXISTS trading_strategies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK(length(trim(name)) > 0),
  description TEXT NOT NULL DEFAULT '',
  current_version INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_trading_strategies_name
  ON trading_strategies(name) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS trading_strategy_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  strategy_id INTEGER NOT NULL REFERENCES trading_strategies(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  entry_rules TEXT NOT NULL DEFAULT '',
  exit_rules TEXT NOT NULL DEFAULT '',
  risk_rules TEXT NOT NULL DEFAULT '',
  invalidation TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE(strategy_id, version)
);

CREATE TABLE IF NOT EXISTS trading_setups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  strategy_id INTEGER REFERENCES trading_strategies(id),
  name TEXT NOT NULL CHECK(length(trim(name)) > 0),
  description TEXT NOT NULL DEFAULT '',
  current_version INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_trading_setups_name
  ON trading_setups(name) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS trading_setup_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  setup_id INTEGER NOT NULL REFERENCES trading_setups(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  entry_rules TEXT NOT NULL DEFAULT '',
  exit_rules TEXT NOT NULL DEFAULT '',
  risk_rules TEXT NOT NULL DEFAULT '',
  invalidation TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE(setup_id, version)
);

-- Staged screenshots: URL + metadata + note only. There is no file
-- attachment storage in the app today (entry/exit screenshots were already
-- plain URLs), so images live wherever the URL points; see the gap doc.
CREATE TABLE IF NOT EXISTS trade_screenshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trade_id INTEGER NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK(stage IN ('pre', 'entry', 'during', 'exit', 'post')),
  url TEXT NOT NULL CHECK(url LIKE 'http://%' OR url LIKE 'https://%'),
  note TEXT NOT NULL DEFAULT '',
  taken_at TEXT,
  created_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_trade_screenshots_trade
  ON trade_screenshots(trade_id, stage, deleted_at);

-- Per-account risk limits + configurable discipline weights (JSON).
-- NULL limit = not set (no alert), never zero.
CREATE TABLE IF NOT EXISTS trading_risk_limits (
  account_id INTEGER PRIMARY KEY REFERENCES trading_accounts(id) ON DELETE CASCADE,
  max_risk_per_trade_pct REAL CHECK(max_risk_per_trade_pct IS NULL OR max_risk_per_trade_pct > 0),
  max_daily_loss_usdt REAL CHECK(max_daily_loss_usdt IS NULL OR max_daily_loss_usdt > 0),
  max_weekly_loss_usdt REAL CHECK(max_weekly_loss_usdt IS NULL OR max_weekly_loss_usdt > 0),
  max_open_positions INTEGER CHECK(max_open_positions IS NULL OR max_open_positions > 0),
  max_trades_per_day INTEGER CHECK(max_trades_per_day IS NULL OR max_trades_per_day > 0),
  max_consecutive_losses INTEGER CHECK(max_consecutive_losses IS NULL OR max_consecutive_losses > 0),
  discipline_weights_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0014_v1_2_0_trading_journal', datetime('now'));
