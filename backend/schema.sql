-- =====================================================================
-- Life & Trading Control Center — Schema v2 (Cloudflare D1 / SQLite)
-- All timestamps: UTC ISO-8601. All local_date: Asia/Tehran YYYY-MM-DD.
-- Money: INTEGER minor units (IRT = whole Toman; USD/USDT = cents).
-- =====================================================================

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------
-- 1. Daily Tasks (with priority, category, due_time, recurrence)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS daily_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  local_date TEXT NOT NULL,
  title TEXT NOT NULL CHECK(length(trim(title)) > 0),
  category TEXT NOT NULL DEFAULT 'personal'
    CHECK(category IN ('trading', 'health', 'work', 'finance', 'learning', 'personal')),
  priority TEXT NOT NULL DEFAULT 'medium'
    CHECK(priority IN ('low', 'medium', 'high', 'critical')),
  is_done INTEGER NOT NULL DEFAULT 0 CHECK(is_done IN (0, 1)),
  done_at TEXT,
  due_time TEXT,
  recurrence TEXT NOT NULL DEFAULT 'none'
    CHECK(recurrence IN ('none', 'daily', 'weekdays', 'weekly')),
  estimated_minutes INTEGER CHECK(estimated_minutes IS NULL OR estimated_minutes > 0),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_tasks_date ON daily_tasks(local_date, deleted_at, is_done, priority);

-- ---------------------------------------------------------------------
-- 2. Sleep Logs (paired pre_sleep <-> post_sleep via pair_id)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sleep_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pair_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('pre_sleep', 'post_sleep')),
  timestamp TEXT NOT NULL,
  local_date TEXT NOT NULL,
  energy_level INTEGER CHECK(energy_level BETWEEN 1 AND 5),
  stress_level INTEGER CHECK(stress_level BETWEEN 1 AND 5),
  quality_score INTEGER CHECK(quality_score BETWEEN 1 AND 5),
  duration_minutes INTEGER CHECK(duration_minutes IS NULL OR duration_minutes BETWEEN 0 AND 1440),
  wake_count INTEGER CHECK(wake_count IS NULL OR wake_count >= 0),
  caffeine_before INTEGER NOT NULL DEFAULT 0 CHECK(caffeine_before IN (0, 1)),
  screen_before INTEGER NOT NULL DEFAULT 0 CHECK(screen_before IN (0, 1)),
  mood_tags_json TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_sleep_date ON sleep_logs(local_date, deleted_at, type);
CREATE INDEX IF NOT EXISTS idx_sleep_pair ON sleep_logs(pair_id);

-- ---------------------------------------------------------------------
-- 3. Meal Logs (paired pre_meal <-> post_meal via pair_id)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS meal_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pair_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('pre_meal', 'post_meal')),
  timestamp TEXT NOT NULL,
  local_date TEXT NOT NULL,
  meal_slot TEXT NOT NULL DEFAULT 'other'
    CHECK(meal_slot IN ('breakfast', 'lunch', 'dinner', 'snack', 'pre_workout', 'post_workout', 'other')),
  meal_name TEXT NOT NULL DEFAULT '',
  hunger_level INTEGER CHECK(hunger_level BETWEEN 1 AND 5),
  fullness_level INTEGER CHECK(fullness_level BETWEEN 1 AND 5),
  energy_level INTEGER CHECK(energy_level BETWEEN 1 AND 5),
  quality_score INTEGER CHECK(quality_score BETWEEN 1 AND 5),
  protein_g REAL CHECK(protein_g IS NULL OR protein_g >= 0),
  carbs_g REAL CHECK(carbs_g IS NULL OR carbs_g >= 0),
  fats_g REAL CHECK(fats_g IS NULL OR fats_g >= 0),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_meal_date ON meal_logs(local_date, deleted_at, type);
CREATE INDEX IF NOT EXISTS idx_meal_pair ON meal_logs(pair_id);

-- ---------------------------------------------------------------------
-- 4. Workout Sessions & Exercises (rich pre/post check-in)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS workout_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  local_date TEXT NOT NULL,
  check_in_time TEXT NOT NULL,
  check_out_time TEXT,
  workout_type TEXT NOT NULL DEFAULT 'strength',
  pre_energy INTEGER CHECK(pre_energy BETWEEN 1 AND 5),
  pre_mood TEXT NOT NULL DEFAULT '',
  pre_stress INTEGER CHECK(pre_stress BETWEEN 1 AND 5),
  post_energy INTEGER CHECK(post_energy BETWEEN 1 AND 5),
  post_pump INTEGER CHECK(post_pump BETWEEN 1 AND 5),
  post_soreness INTEGER CHECK(post_soreness BETWEEN 1 AND 5),
  post_mood TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_workout_date ON workout_sessions(local_date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_workout_open ON workout_sessions(check_out_time, deleted_at);

CREATE TABLE IF NOT EXISTS workout_exercises (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL,
  order_index INTEGER NOT NULL DEFAULT 0,
  exercise_name TEXT NOT NULL CHECK(length(trim(exercise_name)) > 0),
  sets INTEGER NOT NULL CHECK(sets > 0),
  reps INTEGER NOT NULL CHECK(reps > 0),
  weight REAL NOT NULL DEFAULT 0 CHECK(weight >= 0),
  weight_unit TEXT NOT NULL DEFAULT 'kg' CHECK(weight_unit IN ('kg', 'lb')),
  rpe REAL CHECK(rpe IS NULL OR rpe BETWEEN 1 AND 10),
  rest_sec INTEGER CHECK(rest_sec IS NULL OR rest_sec >= 0),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES workout_sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_exercises_session ON workout_exercises(session_id, order_index);

-- ---------------------------------------------------------------------
-- 5. Trading Journal (inspired by Trade City Pro v1.51 + deep psychology)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS trading_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USDT' CHECK(currency IN ('USDT', 'USD')),
  starting_balance_cents INTEGER NOT NULL DEFAULT 0,
  default_risk_pct REAL NOT NULL DEFAULT 1.0 CHECK(default_risk_pct > 0 AND default_risk_pct <= 100),
  default_fee_rate_pct REAL NOT NULL DEFAULT 0.05 CHECK(default_fee_rate_pct >= 0 AND default_fee_rate_pct <= 5),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO trading_accounts (id, name, currency, starting_balance_cents, default_risk_pct, default_fee_rate_pct, created_at, updated_at)
VALUES (1, 'Main USDT', 'USDT', 600000, 1.0, 0.05, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

CREATE TABLE IF NOT EXISTS trading_variables (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK(kind IN (
    'symbol', 'exchange', 'strategy', 'mental_state', 'mistake', 'tracking', 'check_item', 'timeframe'
  )),
  value TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0, 1)),
  UNIQUE(kind, value)
);

CREATE INDEX IF NOT EXISTS idx_trading_vars_kind ON trading_variables(kind, is_active, sort_order);

-- Seed Symbols (Crypto + Commodities/Metals + Forex/Indices)
INSERT OR IGNORE INTO trading_variables (kind, value, label, meta_json, sort_order) VALUES
  ('symbol', 'BTCUSDT', 'BTC', '{"market_type":"crypto"}', 1),
  ('symbol', 'ETHUSDT', 'ETH', '{"market_type":"crypto"}', 2),
  ('symbol', 'SOLUSDT', 'SOL', '{"market_type":"crypto"}', 3),
  ('symbol', 'BNBUSDT', 'BNB', '{"market_type":"crypto"}', 4),
  ('symbol', 'XRPUSDT', 'XRP', '{"market_type":"crypto"}', 5),
  ('symbol', 'ADAUSDT', 'ADA', '{"market_type":"crypto"}', 6),
  ('symbol', 'ENAUSDT', 'ENA', '{"market_type":"crypto"}', 7),
  ('symbol', 'LTCUSDT', 'LTC', '{"market_type":"crypto"}', 8),
  ('symbol', 'LITUSDT', 'LIT', '{"market_type":"crypto"}', 9),
  ('symbol', 'XAUUSD', 'Gold (XAU)', '{"market_type":"commodity"}', 20),
  ('symbol', 'XAGUSD', 'Silver (XAG)', '{"market_type":"commodity"}', 21),
  ('symbol', 'HG', 'Copper (HG)', '{"market_type":"commodity"}', 22),
  ('symbol', 'CL', 'Crude Oil (WTI)', '{"market_type":"commodity"}', 23),
  ('symbol', 'NG', 'Natural Gas', '{"market_type":"commodity"}', 24),
  ('symbol', 'EURUSD', 'EUR/USD', '{"market_type":"forex"}', 40),
  ('symbol', 'NAS100', 'NASDAQ 100', '{"market_type":"index"}', 50);

-- Seed Exchanges
INSERT OR IGNORE INTO trading_variables (kind, value, label, sort_order) VALUES
  ('exchange', 'Toobit', 'Toobit', 1),
  ('exchange', 'BingX', 'BingX', 2),
  ('exchange', 'Bybit', 'Bybit', 3),
  ('exchange', 'Binance', 'Binance', 4),
  ('exchange', 'Other', 'Other', 99);

-- Seed Strategies
INSERT OR IGNORE INTO trading_variables (kind, value, label, sort_order) VALUES
  ('strategy', 'breakout_candle', 'Breakout Candle', 1),
  ('strategy', 'breakout_stop', 'Breakout Stop', 2),
  ('strategy', 'pullback', 'Pullback', 3),
  ('strategy', 'after_b_cs', 'After B CS', 4),
  ('strategy', 'pullback_cs', 'Pullback CS', 5),
  ('strategy', 'fake_breakout', 'Fake Breakout', 6),
  ('strategy', 'stop_hunt', 'Stop', 7);

-- Seed Expanded Mental States
INSERT OR IGNORE INTO trading_variables (kind, value, label, meta_json, sort_order) VALUES
  ('mental_state', 'calm', 'آرام', '{"polarity":"positive"}', 1),
  ('mental_state', 'focused', 'متمرکز', '{"polarity":"positive"}', 2),
  ('mental_state', 'confident', 'مطمئن', '{"polarity":"positive"}', 3),
  ('mental_state', 'disciplined', 'منضبط', '{"polarity":"positive"}', 4),
  ('mental_state', 'neutral', 'خنثی', '{"polarity":"neutral"}', 10),
  ('mental_state', 'tired', 'خسته', '{"polarity":"negative"}', 20),
  ('mental_state', 'very_tired', 'بسیار خسته', '{"polarity":"negative"}', 21),
  ('mental_state', 'sad', 'غمگین / بی‌حوصله', '{"polarity":"negative"}', 22),
  ('mental_state', 'angry', 'عصبانی', '{"polarity":"negative"}', 23),
  ('mental_state', 'stressful', 'پراسترس', '{"polarity":"negative"}', 24),
  ('mental_state', 'anxious', 'مضطرب', '{"polarity":"negative"}', 25),
  ('mental_state', 'fomo', 'FOMO / عجله', '{"polarity":"negative"}', 26),
  ('mental_state', 'revenge', 'انتقامی (Revenge)', '{"polarity":"negative"}', 27),
  ('mental_state', 'greedy', 'طمع', '{"polarity":"negative"}', 28),
  ('mental_state', 'fearful', 'ترس / تردید', '{"polarity":"negative"}', 29),
  ('mental_state', 'overconfident', 'اعتمادبه‌نفس کاذب', '{"polarity":"negative"}', 30),
  ('mental_state', 'impatient', 'بی‌صبر', '{"polarity":"negative"}', 31),
  ('mental_state', 'regretful', 'پشیمان', '{"polarity":"negative"}', 32);

-- Seed Mistakes
INSERT OR IGNORE INTO trading_variables (kind, value, label, sort_order) VALUES
  ('mistake', 'large_sl', 'استاپ بیش‌ازحد بزرگ', 1),
  ('mistake', 'small_sl', 'استاپ خیلی تنگ', 2),
  ('mistake', 'enter_too_soon', 'ورود زودهنگام', 3),
  ('mistake', 'fake_breakout', 'تله شکست جعلی', 4),
  ('mistake', 'in_higher_cycle_range', 'داخل رنج سایکل بالاتر', 5),
  ('mistake', 'moved_sl', 'جابه‌جایی استاپ', 6),
  ('mistake', 'closed_early', 'بستن زودتر از پلن', 7),
  ('mistake', 'overleveraged', 'اهرم/ریسک بالا', 8),
  ('mistake', 'fomo_entry', 'ورود از روی FOMO', 9),
  ('mistake', 'revenge_entry', 'ورود انتقامی', 10),
  ('mistake', 'no_plan', 'بدون پلن مشخص', 11);

-- Seed Trackings
INSERT OR IGNORE INTO trading_variables (kind, value, label, sort_order) VALUES
  ('tracking', 'stopped', 'Stopped (SL)', 1),
  ('tracking', 'entry_point_stop', 'Entry Point Stop (BE)', 2),
  ('tracking', 'benefit_stop', 'Benefit Stop (Trailing)', 3),
  ('tracking', 'closed_by_me', 'Closed by Me', 4),
  ('tracking', 'hit_tp', 'Hit TP', 5);

-- Seed Pre-Trade Check Items
INSERT OR IGNORE INTO trading_variables (kind, value, label, sort_order) VALUES
  ('check_item', 'volume', 'Volume', 1),
  ('check_item', 'adx', 'ADX', 2),
  ('check_item', 'rsi', 'RSI', 3),
  ('check_item', 'd_plus', 'D+', 4),
  ('check_item', 'd_minus', 'D-', 5),
  ('check_item', 'rsi_bs', 'RSI BS', 6),
  ('check_item', 'candle', 'Candle', 7);

-- Seed Timeframes
INSERT OR IGNORE INTO trading_variables (kind, value, label, sort_order) VALUES
  ('timeframe', '5m', '5 min', 1),
  ('timeframe', '15m', '15 min', 2),
  ('timeframe', '1h', '1 h', 3),
  ('timeframe', '4h', '4 h', 4),
  ('timeframe', '1d', '1 day', 5),
  ('timeframe', '1w', '1 week', 6);

-- Account deposits / withdrawals / margin in-out (keeps PnL pure)
CREATE TABLE IF NOT EXISTS trading_transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL DEFAULT 1,
  timestamp TEXT NOT NULL,
  local_date TEXT NOT NULL,
  direction TEXT NOT NULL CHECK(direction IN ('deposit', 'withdrawal', 'margin_in', 'margin_out')),
  amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
  screenshot_url TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  deleted_at TEXT,
  FOREIGN KEY (account_id) REFERENCES trading_accounts(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_transfers_date ON trading_transfers(local_date, deleted_at);

-- Core Trade Log
CREATE TABLE IF NOT EXISTS trades (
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
  order_type TEXT NOT NULL DEFAULT 'Market' CHECK(order_type IN ('Market', 'Limit', 'Stop')),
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

CREATE INDEX IF NOT EXISTS idx_trades_date ON trades(entry_local_date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_trades_symbol ON trades(symbol, market_type, deleted_at);
CREATE INDEX IF NOT EXISTS idx_trades_status ON trades(status, deleted_at);

-- Partial or full exits for a trade
CREATE TABLE IF NOT EXISTS trade_exits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trade_id INTEGER NOT NULL,
  exit_at TEXT NOT NULL,
  exit_local_date TEXT NOT NULL,
  exit_price REAL NOT NULL CHECK(exit_price > 0),
  pct_of_margin_closed REAL NOT NULL CHECK(pct_of_margin_closed > 0 AND pct_of_margin_closed <= 100),
  exit_type TEXT NOT NULL DEFAULT 'MANUAL' CHECK(exit_type IN ('TP', 'SL', 'BE', 'MANUAL', 'LIQ')),
  exit_fee_rate_pct REAL NOT NULL DEFAULT 0 CHECK(exit_fee_rate_pct >= 0),
  tracking TEXT NOT NULL DEFAULT '',
  exit_screenshot_url TEXT NOT NULL DEFAULT '',
  gross_pnl_usdt REAL NOT NULL DEFAULT 0,
  fees_usdt REAL NOT NULL DEFAULT 0,
  net_pnl_usdt REAL NOT NULL DEFAULT 0,
  actual_rr REAL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (trade_id) REFERENCES trades(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_trade_exits_trade ON trade_exits(trade_id, exit_at);

-- Deep pre / in / post-position psychology check-ins
CREATE TABLE IF NOT EXISTS trade_checkins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trade_id INTEGER NOT NULL,
  phase TEXT NOT NULL CHECK(phase IN ('pre_trade', 'in_trade', 'post_trade')),
  timestamp TEXT NOT NULL,
  local_date TEXT NOT NULL,
  primary_emotion TEXT NOT NULL DEFAULT '',
  emotion_tags_json TEXT NOT NULL DEFAULT '[]',
  energy_level INTEGER CHECK(energy_level BETWEEN 1 AND 5),
  stress_level INTEGER CHECK(stress_level BETWEEN 1 AND 5),
  confidence_level INTEGER CHECK(confidence_level BETWEEN 1 AND 5),
  focus_level INTEGER CHECK(focus_level BETWEEN 1 AND 5),
  fomo_urge INTEGER CHECK(fomo_urge BETWEEN 1 AND 5),
  rule_adherence INTEGER CHECK(rule_adherence BETWEEN 1 AND 5),
  followed_checklist INTEGER CHECK(followed_checklist IS NULL OR followed_checklist IN (0, 1)),
  followed_plan INTEGER CHECK(followed_plan IS NULL OR followed_plan IN (0, 1)),
  body_state_note TEXT NOT NULL DEFAULT '',
  trigger_note TEXT NOT NULL DEFAULT '',
  self_talk TEXT NOT NULL DEFAULT '',
  mistake_tags_json TEXT NOT NULL DEFAULT '[]',
  lesson_learned TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (trade_id) REFERENCES trades(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_trade_checkins_trade ON trade_checkins(trade_id, phase);
CREATE INDEX IF NOT EXISTS idx_trade_checkins_date ON trade_checkins(local_date, phase);

-- ---------------------------------------------------------------------
-- 6. Personal Finance (IRT whole Toman, USD/USDT in cents)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS finance_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT NOT NULL,
  local_date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('expense', 'income', 'saving')),
  currency TEXT NOT NULL DEFAULT 'IRT' CHECK(currency IN ('IRT', 'USD', 'USDT')),
  category TEXT NOT NULL CHECK(length(trim(category)) > 0),
  amount_minor INTEGER NOT NULL CHECK(amount_minor > 0),
  payment_method TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_finance_date ON finance_logs(local_date, deleted_at, currency, kind);

-- ---------------------------------------------------------------------
-- 7. Backup Execution Audit Log
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS backup_runs (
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

CREATE INDEX IF NOT EXISTS idx_backup_runs_started ON backup_runs(started_at DESC);

-- ---------------------------------------------------------------------
-- 8. AI Pattern-Mining Reports (Gemini Interactions API)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  range_from TEXT NOT NULL,
  range_to TEXT NOT NULL,
  focus TEXT NOT NULL DEFAULT 'overview'
    CHECK(focus IN ('overview', 'trading', 'health', 'finance')),
  model TEXT NOT NULL,
  headline TEXT NOT NULL,
  summary_fa TEXT NOT NULL,
  correlations_json TEXT NOT NULL DEFAULT '[]',
  risk_alerts_json TEXT NOT NULL DEFAULT '[]',
  action_plan_json TEXT NOT NULL DEFAULT '[]',
  deterministic_stats_json TEXT NOT NULL DEFAULT '{}',
  confidence_note TEXT NOT NULL DEFAULT '',
  data_points_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  data_level INTEGER CHECK(data_level IS NULL OR data_level IN (1, 2, 3)),
  cache_key TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_reports_created ON ai_reports(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_reports_cache ON ai_reports(cache_key, created_at DESC);

-- ---------------------------------------------------------------------
-- 9. Idempotency keys (Phase 1): one row per client submit attempt.
-- response_json NULL = in progress; filled = replayable original response.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS idempotency_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  route TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  response_json TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(route, idempotency_key)
);

-- One pre/post record per pair (soft-deleted rows excluded).
CREATE UNIQUE INDEX IF NOT EXISTS uq_sleep_pair_type
  ON sleep_logs(pair_id, type) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_meal_pair_type
  ON meal_logs(pair_id, type) WHERE deleted_at IS NULL;

-- At most one active (not checked out) workout session.
CREATE UNIQUE INDEX IF NOT EXISTS uq_one_active_workout
  ON workout_sessions((1)) WHERE check_out_time IS NULL AND deleted_at IS NULL;

-- ---------------------------------------------------------------------
-- 10. App settings (Phase 3): key/value, e.g. ai_data_level (1|2|3).
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
