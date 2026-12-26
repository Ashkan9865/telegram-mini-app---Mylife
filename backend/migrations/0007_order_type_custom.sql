-- Phase 10+ backend migration: free-typing trades.order_type.
-- The suggestion input lets the user type any order type; the old CHECK
-- (Market/Limit/Stop) silently forced unknown values back to Limit.
-- SQLite cannot alter a CHECK in place, so trades is rebuilt preserving
-- every row, index and foreign key (trade_exits/trade_checkins reference
-- trades(id); ids are copied verbatim).
-- Run AFTER a backup, BEFORE deploying the new backend:
--   wrangler d1 execute life_tracker_db --remote --file=./migrations/0007_order_type_custom.sql
-- NOT idempotent by design (table rebuild): run exactly once. If it is
-- interrupted, restore from the pre-migration backup instead of re-running.

PRAGMA foreign_keys = OFF;

CREATE TABLE trades_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL DEFAULT 1,
  trade_number INTEGER,
  tag TEXT NOT NULL DEFAULT '',
  ps_tag TEXT NOT NULL DEFAULT '',
  exchange TEXT NOT NULL DEFAULT '',
  market_type TEXT NOT NULL DEFAULT 'crypto'
    CHECK(market_type IN ('crypto', 'commodity', 'forex', 'stock', 'index', 'other')),
  symbol TEXT NOT NULL CHECK(length(trim(symbol)) > 0),
  strategy TEXT NOT NULL DEFAULT '',
  side TEXT NOT NULL CHECK(side IN ('LONG', 'SHORT')),
  order_type TEXT NOT NULL DEFAULT 'Market' CHECK(length(trim(order_type)) BETWEEN 1 AND 40),
  timeframe TEXT NOT NULL DEFAULT '1h',
  entry_at TEXT NOT NULL,
  entry_local_date TEXT NOT NULL,
  entry_price REAL NOT NULL CHECK(entry_price > 0),
  margin_usdt REAL NOT NULL CHECK(margin_usdt > 0),
  leverage REAL NOT NULL DEFAULT 1 CHECK(leverage > 0),
  order_value_usdt REAL NOT NULL CHECK(order_value_usdt > 0),
  qty REAL NOT NULL CHECK(qty > 0),
  entry_fee_rate_pct REAL NOT NULL DEFAULT 0 CHECK(entry_fee_rate_pct >= 0),
  stop_loss_price REAL CHECK(stop_loss_price IS NULL OR stop_loss_price > 0),
  take_profit_price REAL CHECK(take_profit_price IS NULL OR take_profit_price > 0),
  entry_screenshot_url TEXT NOT NULL DEFAULT '',
  checklist_json TEXT NOT NULL DEFAULT '{}',
  checklist_score REAL NOT NULL DEFAULT 0,
  -- Computed risk plan metrics
  position_to_acc_pct REAL,
  planned_sl_pct REAL,
  risk_amount_usdt REAL,
  acc_risked_pct REAL,
  planned_rr REAL,
  -- Aggregated execution results (recomputed from trade_exits)
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'partial', 'closed')),
  closed_pct REAL NOT NULL DEFAULT 0 CHECK(closed_pct >= 0 AND closed_pct <= 100.01),
  last_exit_at TEXT,
  avg_exit_price REAL,
  total_gross_pnl_usdt REAL NOT NULL DEFAULT 0,
  total_fees_usdt REAL NOT NULL DEFAULT 0,
  total_net_pnl_usdt REAL NOT NULL DEFAULT 0,
  actual_rr REAL,
  trade_gain_pct REAL,
  account_change_pct REAL,
  balance_before_usdt REAL,
  balance_after_usdt REAL,
  duration_minutes INTEGER,
  outcome TEXT NOT NULL DEFAULT 'open' CHECK(outcome IN ('open', 'win', 'loss', 'breakeven')),
  primary_tracking TEXT NOT NULL DEFAULT '',
  -- Personal fields (EXCLUDED from external/employer CSV export)
  rating INTEGER CHECK(rating IS NULL OR rating BETWEEN 1 AND 5),
  mistake_tags_json TEXT NOT NULL DEFAULT '[]',
  memo TEXT NOT NULL DEFAULT '',
  lesson TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  FOREIGN KEY (account_id) REFERENCES trading_accounts(id) ON DELETE CASCADE
);

INSERT INTO trades_new (id, account_id, trade_number, tag, ps_tag, exchange, market_type, symbol, strategy, side, order_type, timeframe, entry_at, entry_local_date, entry_price, margin_usdt, leverage, order_value_usdt, qty, entry_fee_rate_pct, stop_loss_price, take_profit_price, entry_screenshot_url, checklist_json, checklist_score, position_to_acc_pct, planned_sl_pct, risk_amount_usdt, acc_risked_pct, planned_rr, status, closed_pct, last_exit_at, avg_exit_price, total_gross_pnl_usdt, total_fees_usdt, total_net_pnl_usdt, actual_rr, trade_gain_pct, account_change_pct, balance_before_usdt, balance_after_usdt, duration_minutes, outcome, primary_tracking, rating, mistake_tags_json, memo, lesson, created_at, updated_at, deleted_at)
SELECT id, account_id, trade_number, tag, ps_tag, exchange, market_type, symbol, strategy, side, order_type, timeframe, entry_at, entry_local_date, entry_price, margin_usdt, leverage, order_value_usdt, qty, entry_fee_rate_pct, stop_loss_price, take_profit_price, entry_screenshot_url, checklist_json, checklist_score, position_to_acc_pct, planned_sl_pct, risk_amount_usdt, acc_risked_pct, planned_rr, status, closed_pct, last_exit_at, avg_exit_price, total_gross_pnl_usdt, total_fees_usdt, total_net_pnl_usdt, actual_rr, trade_gain_pct, account_change_pct, balance_before_usdt, balance_after_usdt, duration_minutes, outcome, primary_tracking, rating, mistake_tags_json, memo, lesson, created_at, updated_at, deleted_at FROM trades;

DROP TABLE trades;
ALTER TABLE trades_new RENAME TO trades;

CREATE INDEX IF NOT EXISTS idx_trades_date ON trades(entry_local_date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_trades_symbol ON trades(symbol, market_type, deleted_at);
CREATE INDEX IF NOT EXISTS idx_trades_status ON trades(status, deleted_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_trades_trade_number
  ON trades(trade_number) WHERE trade_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_trades_page ON trades(deleted_at, entry_at DESC, id DESC);

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0007_order_type_custom', datetime('now'));
