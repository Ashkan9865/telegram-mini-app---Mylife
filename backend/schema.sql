-- =====================================================================
-- Life & Trading Control Center — Schema v2 (Cloudflare D1 / SQLite)
-- All timestamps: UTC ISO-8601. local_date: YYYY-MM-DD in the user timezone
-- (app_settings.ui_defaults.timezone, default Asia/Tehran).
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
  is_template INTEGER NOT NULL DEFAULT 0,
  template_id INTEGER,
  recurrence_rule_json TEXT NOT NULL DEFAULT '{}',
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
  dream_text TEXT NOT NULL DEFAULT '', dream_mood TEXT NOT NULL DEFAULT '', awakenings_note TEXT NOT NULL DEFAULT '',
  sleep_kind TEXT NOT NULL DEFAULT 'night' CHECK(sleep_kind IN ('night', 'nap')),
  started_at TEXT,
  ended_at TEXT,
  latency_minutes INTEGER CHECK(latency_minutes IS NULL OR latency_minutes BETWEEN 0 AND 600),
  time_in_bed_minutes INTEGER CHECK(time_in_bed_minutes IS NULL OR time_in_bed_minutes BETWEEN 0 AND 1440),
  -- V1.1.8 sleep journal (parity with migration 0012)
  bedtime_at TEXT,
  sleep_onset_at TEXT,
  wake_at TEXT,
  out_of_bed_at TEXT,
  sleep_timezone TEXT,
  quality_overall_score INTEGER CHECK(quality_overall_score IS NULL OR quality_overall_score BETWEEN 1 AND 10),
  quality_satisfaction_score INTEGER CHECK(quality_satisfaction_score IS NULL OR quality_satisfaction_score BETWEEN 1 AND 10),
  restfulness_score INTEGER CHECK(restfulness_score IS NULL OR restfulness_score BETWEEN 1 AND 10),
  morning_energy_score INTEGER CHECK(morning_energy_score IS NULL OR morning_energy_score BETWEEN 1 AND 10),
  morning_sleepiness_score INTEGER CHECK(morning_sleepiness_score IS NULL OR morning_sleepiness_score BETWEEN 1 AND 10),
  physical_fatigue_score INTEGER CHECK(physical_fatigue_score IS NULL OR physical_fatigue_score BETWEEN 1 AND 10),
  mental_fatigue_score INTEGER CHECK(mental_fatigue_score IS NULL OR mental_fatigue_score BETWEEN 1 AND 10),
  concentration_score INTEGER CHECK(concentration_score IS NULL OR concentration_score BETWEEN 1 AND 10),
  morning_mood_score INTEGER CHECK(morning_mood_score IS NULL OR morning_mood_score BETWEEN 1 AND 10),
  motivation_score INTEGER CHECK(motivation_score IS NULL OR motivation_score BETWEEN 1 AND 10),
  caffeine_mg REAL CHECK(caffeine_mg IS NULL OR caffeine_mg >= 0),
  caffeine_last_at TEXT,
  alcohol_units REAL CHECK(alcohol_units IS NULL OR alcohol_units >= 0),
  alcohol_last_at TEXT,
  exercise_minutes INTEGER CHECK(exercise_minutes IS NULL OR exercise_minutes BETWEEN 0 AND 1440),
  exercise_last_at TEXT,
  exercise_intensity_score INTEGER CHECK(exercise_intensity_score IS NULL OR exercise_intensity_score BETWEEN 1 AND 10),
  nap_minutes_daytime INTEGER CHECK(nap_minutes_daytime IS NULL OR nap_minutes_daytime BETWEEN 0 AND 720),
  stress_score INTEGER CHECK(stress_score IS NULL OR stress_score BETWEEN 1 AND 10),
  evening_mood_score INTEGER CHECK(evening_mood_score IS NULL OR evening_mood_score BETWEEN 1 AND 10),
  screen_minutes_before_bed INTEGER CHECK(screen_minutes_before_bed IS NULL OR screen_minutes_before_bed BETWEEN 0 AND 1440),
  last_meal_at TEXT,
  last_meal_note TEXT NOT NULL DEFAULT '',
  medication_status TEXT NOT NULL DEFAULT '' CHECK(medication_status IN ('', 'none', 'taken')),
  medications_json TEXT NOT NULL DEFAULT '[]',
  medication_note TEXT NOT NULL DEFAULT '',
  environment_noise TEXT NOT NULL DEFAULT '' CHECK(environment_noise IN ('', 'quiet', 'moderate', 'noisy')),
  environment_light TEXT NOT NULL DEFAULT '' CHECK(environment_light IN ('', 'dark', 'dim', 'bright')),
  environment_temperature TEXT NOT NULL DEFAULT '' CHECK(environment_temperature IN ('', 'cold', 'comfortable', 'warm', 'hot')),
  environment_note TEXT NOT NULL DEFAULT '',
  factors_note TEXT NOT NULL DEFAULT '',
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
  attention_level INTEGER, distraction_level INTEGER, satisfaction_level INTEGER, intention TEXT NOT NULL DEFAULT '', eating_speed INTEGER,
  symptoms_json TEXT NOT NULL DEFAULT '[]',
  foods_json TEXT NOT NULL DEFAULT '[]', portion_size TEXT NOT NULL DEFAULT '',
  hunger_score INTEGER, pre_emotions_json TEXT NOT NULL DEFAULT '[]', eating_reason TEXT NOT NULL DEFAULT '', eating_reasons_json TEXT NOT NULL DEFAULT '[]',
  mindfulness_score INTEGER, eating_pace TEXT NOT NULL DEFAULT '', distraction_score INTEGER,
  distraction_sources_json TEXT NOT NULL DEFAULT '[]', body_awareness_score INTEGER,
  satiety_state TEXT NOT NULL DEFAULT '', enjoyment_score INTEGER, post_mood TEXT NOT NULL DEFAULT '',
  noticed_satiety TEXT NOT NULL DEFAULT '',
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
  sets_json TEXT NOT NULL DEFAULT '[]',
  muscle_group TEXT NOT NULL DEFAULT '',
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
  is_active INTEGER NOT NULL DEFAULT 1,
  daily_loss_cap_usdt REAL CHECK(daily_loss_cap_usdt IS NULL OR daily_loss_cap_usdt > 0),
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
  total_funding_fee_usdt REAL NOT NULL DEFAULT 0,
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
  funding_fee_usdt REAL NOT NULL DEFAULT 0 CHECK(funding_fee_usdt >= 0),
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
  account_id INTEGER,
  goal_id INTEGER,
  is_template INTEGER NOT NULL DEFAULT 0,
  template_id INTEGER,
  recurrence_rule_json TEXT NOT NULL DEFAULT '{}',
  is_transfer INTEGER NOT NULL DEFAULT 0,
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

-- Phase 4 customizable lists (parity with migration 0004)
-- Phase 4 feature batch: customizable lists, mindful meals, activity/wellness/trading journal
CREATE TABLE IF NOT EXISTS app_lists (
 id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, value TEXT NOT NULL, label TEXT NOT NULL DEFAULT '',
 meta_json TEXT NOT NULL DEFAULT '{}', sort_order INTEGER NOT NULL DEFAULT 50, is_active INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '', UNIQUE(kind,value));
CREATE INDEX IF NOT EXISTS idx_app_lists_kind ON app_lists(kind,is_active,sort_order,id);
CREATE TABLE IF NOT EXISTS activity_logs (
 id INTEGER PRIMARY KEY AUTOINCREMENT, local_date TEXT NOT NULL, timestamp TEXT NOT NULL, title TEXT NOT NULL,
 category TEXT NOT NULL DEFAULT '', duration_minutes INTEGER, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, deleted_at TEXT,
 started_at TEXT, ended_at TEXT, is_habit INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS wellness_logs (
 id INTEGER PRIMARY KEY AUTOINCREMENT, local_date TEXT NOT NULL, timestamp TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('pill','supplement','water')), name TEXT NOT NULL, amount REAL, unit TEXT NOT NULL DEFAULT '',
 note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, deleted_at TEXT,
 status TEXT NOT NULL DEFAULT 'taken' CHECK(status IN ('taken','skipped','missed')),
 scheduled_time TEXT, inventory_units REAL NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS trading_journal_entries (
 id INTEGER PRIMARY KEY AUTOINCREMENT, local_date TEXT NOT NULL, timestamp TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('analysis','scenario','no_position','note','mistake','rule')),
 title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '', symbol TEXT NOT NULL DEFAULT '', timeframe TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL, deleted_at TEXT);

INSERT OR IGNORE INTO app_lists(kind,value,label,sort_order) VALUES
('exercise_push','پرس سینه هالتر','پرس سینه هالتر',1),('exercise_push','پرس بالا سینه دمبل','پرس بالا سینه دمبل',2),('exercise_push','پرس سرشانه دمبل','پرس سرشانه دمبل',3),('exercise_push','نشر جانب','نشر جانب',4),('exercise_push','فلای سینه دستگاه','فلای سینه دستگاه',5),('exercise_push','پشت بازو سیم‌کش','پشت بازو سیم‌کش',6),('exercise_push','پشت بازو طناب','پشت بازو طناب',7),('exercise_push','دیپ','دیپ',8),('exercise_push','شنا سوئدی','شنا سوئدی',9),('exercise_push','پرس سینه دستگاه','پرس سینه دستگاه',10),
('exercise_pull','لت سیم‌کش','لت سیم‌کش',1),('exercise_pull','زیربغل قایقی','زیربغل قایقی',2),('exercise_pull','بارفیکس','بارفیکس',3),('exercise_pull','زیربغل هالتر خم','زیربغل هالتر خم',4),('exercise_pull','فیس پول','فیس پول',5),('exercise_pull','نشر خم','نشر خم',6),('exercise_pull','جلو بازو هالتر','جلو بازو هالتر',7),('exercise_pull','جلو بازو دمبل','جلو بازو دمبل',8),('exercise_pull','جلو بازو چکشی','جلو بازو چکشی',9),('exercise_pull','ددلیفت','ددلیفت',10),
('exercise_legs','اسکوات','اسکوات',1),('exercise_legs','پرس پا','پرس پا',2),('exercise_legs','جلو پا دستگاه','جلو پا دستگاه',3),('exercise_legs','پشت پا دستگاه','پشت پا دستگاه',4),('exercise_legs','لانج','لانج',5),('exercise_legs','ددلیفت رومانیایی','ددلیفت رومانیایی',6),('exercise_legs','هیپ تراست','هیپ تراست',7),('exercise_legs','ساق پا ایستاده','ساق پا ایستاده',8),('exercise_legs','ساق پا نشسته','ساق پا نشسته',9),('exercise_legs','هاک اسکوات','هاک اسکوات',10),
('finance_expense','غذا','غذا',1),('finance_expense','کافه','کافه',2),('finance_expense','رفت‌وآمد','رفت‌وآمد',3),('finance_expense','مکمل و دارو','مکمل و دارو',4),('finance_expense','باشگاه','باشگاه',5),('finance_expense','ابزار و اشتراک','ابزار و اشتراک',6),('finance_expense','کتاب و آموزش','کتاب و آموزش',7),('finance_expense','تفریح','تفریح',8),('finance_expense','سلامت','سلامت',9),('finance_expense','سایر خرج','سایر خرج',99),
('finance_income','حقوق','حقوق',1),('finance_income','درآمد ترید','درآمد ترید',2),('finance_income','پروژه','پروژه',3),('finance_income','هدیه','هدیه',4),('finance_income','فروش','فروش',5),('finance_income','سایر درآمد','سایر درآمد',99),
('finance_saving','پس‌انداز اضطراری','پس‌انداز اضطراری',1),('finance_saving','سرمایه ترید','سرمایه ترید',2),('finance_saving','هدف خرید','هدف خرید',3),('finance_saving','سرمایه‌گذاری بلندمدت','سرمایه‌گذاری بلندمدت',4),('finance_saving','سایر پس‌انداز','سایر پس‌انداز',99),
('activity_preset','مطالعه پزشکی','مطالعه پزشکی',1),('activity_preset','ترید و تحلیل','ترید و تحلیل',2),('activity_preset','باشگاه','باشگاه',3),('activity_preset','زبان','زبان',4),('activity_preset','برنامه‌نویسی','برنامه‌نویسی',5),('activity_preset','پیاده‌روی','پیاده‌روی',6),('activity_preset','استراحت','استراحت',7),('activity_preset','خانواده و خانوم','خانواده و خانوم',8),
('pill','قرص روزانه','قرص روزانه',1),('supplement','کراتین','کراتین',1),('supplement','پروتئین','پروتئین',2),('supplement','ویتامین D','ویتامین D',3),('supplement','منیزیم','منیزیم',4),('supplement','امگا ۳','امگا ۳',5);

INSERT OR IGNORE INTO trading_variables(kind,value,label,meta_json,sort_order) VALUES
('symbol','DOGEUSDT','DOGE','{"market_type":"crypto"}',10),('symbol','AVAXUSDT','AVAX','{"market_type":"crypto"}',11),('symbol','LINKUSDT','LINK','{"market_type":"crypto"}',12),('symbol','DOTUSDT','DOT','{"market_type":"crypto"}',13),('symbol','MATICUSDT','MATIC','{"market_type":"crypto"}',14),('symbol','NEARUSDT','NEAR','{"market_type":"crypto"}',15),('symbol','APTUSDT','APT','{"market_type":"crypto"}',16),('symbol','ARBUSDT','ARB','{"market_type":"crypto"}',17),('symbol','OPUSDT','OP','{"market_type":"crypto"}',18),('symbol','SUIUSDT','SUI','{"market_type":"crypto"}',19),('symbol','PEPEUSDT','PEPE','{"market_type":"crypto"}',20),('symbol','WIFUSDT','WIF','{"market_type":"crypto"}',21),('symbol','TONUSDT','TON','{"market_type":"crypto"}',22),('symbol','TRXUSDT','TRX','{"market_type":"crypto"}',23),('symbol','XLMUSDT','XLM','{"market_type":"crypto"}',24),('symbol','ATOMUSDT','ATOM','{"market_type":"crypto"}',25),('symbol','INJUSDT','INJ','{"market_type":"crypto"}',26),('symbol','FILUSDT','FIL','{"market_type":"crypto"}',27),('symbol','AAVEUSDT','AAVE','{"market_type":"crypto"}',28),('symbol','UNIUSDT','UNI','{"market_type":"crypto"}',29),('symbol','SHIBUSDT','SHIB','{"market_type":"crypto"}',30),('symbol','BCHUSDT','BCH','{"market_type":"crypto"}',31),('symbol','ETCUSDT','ETC','{"market_type":"crypto"}',32),('symbol','HBARUSDT','HBAR','{"market_type":"crypto"}',33),('symbol','VETUSDT','VET','{"market_type":"crypto"}',34),('symbol','ICPUSDT','ICP','{"market_type":"crypto"}',35),('symbol','RENDERUSDT','RENDER','{"market_type":"crypto"}',36),('symbol','TAOUSDT','TAO','{"market_type":"crypto"}',37),('symbol','FETUSDT','FET','{"market_type":"crypto"}',38),('symbol','SEIUSDT','SEI','{"market_type":"crypto"}',39),('symbol','TIAUSDT','TIA','{"market_type":"crypto"}',40),('symbol','JUPUSDT','JUP','{"market_type":"crypto"}',41),('symbol','PYTHUSDT','PYTH','{"market_type":"crypto"}',42),('symbol','ONDOUSDT','ONDO','{"market_type":"crypto"}',43),('symbol','ENAUSDT','ENA','{"market_type":"crypto"}',44),('symbol','WLDUSDT','WLD','{"market_type":"crypto"}',45),('symbol','ORDIUSDT','ORDI','{"market_type":"crypto"}',46),('symbol','STXUSDT','STX','{"market_type":"crypto"}',47),('symbol','IMXUSDT','IMX','{"market_type":"crypto"}',48),('symbol','GRTUSDT','GRT','{"market_type":"crypto"}',49),('symbol','SANDUSDT','SAND','{"market_type":"crypto"}',50);
INSERT OR IGNORE INTO trading_variables(kind,value,label,sort_order) VALUES
('exchange','OKX','OKX',5),('exchange','KuCoin','KuCoin',6),('exchange','Gate.io','Gate.io',7),('exchange','MEXC','MEXC',8),('exchange','Bitget','Bitget',9),('exchange','Hyperliquid','Hyperliquid',10),
('timeframe','1m','1 min',0),('timeframe','3m','3 min',1),('timeframe','30m','30 min',4),('timeframe','2h','2 h',6),('timeframe','6h','6 h',7),('timeframe','12h','12 h',8),('timeframe','3d','3 day',10),('timeframe','1M','1 month',12);

-- ---------------------------------------------------------------------
-- 11. Phase A-D parity with migration 0005 (dreams/awakenings child
-- tables, migration ledger, unique trade_number, pagination indexes).
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0002_phase0_1', datetime('now')),
  ('0003_phase3', datetime('now')),
  ('0004_customizable_lists', datetime('now')),
  ('0005_dreams_awakenings_pagination', datetime('now'));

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

CREATE UNIQUE INDEX IF NOT EXISTS uq_trades_trade_number
  ON trades(trade_number) WHERE trade_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sleep_page ON sleep_logs(deleted_at, timestamp DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_meal_page ON meal_logs(deleted_at, timestamp DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_finance_page ON finance_logs(deleted_at, timestamp DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_trades_page ON trades(deleted_at, entry_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_journal_page ON trading_journal_entries(deleted_at, timestamp DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_workout_page ON workout_sessions(deleted_at, check_in_time DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_activity_page ON activity_logs(deleted_at, local_date, timestamp DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_wellness_page ON wellness_logs(deleted_at, local_date, timestamp DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_idempotency_created ON idempotency_keys(created_at);

-- ---------------------------------------------------------------------
-- 12. Phase 9 parity with migration 0006 (Muse API audit log).
-- method/endpoint/status only; never payloads or the token.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS muse_api_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  method TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  status INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_muse_api_log_created
  ON muse_api_log(created_at DESC, id DESC);
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0006_muse_api', datetime('now')),
  ('0007_order_type_custom', datetime('now'));

-- ---------------------------------------------------------------------
-- 13. Phase 13 parity with migration 0008 (finance accounts/budgets/
-- goals + indexes). New columns are inline in the CREATE TABLEs above.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS finance_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK(length(trim(name)) > 0),
  currency TEXT NOT NULL DEFAULT 'IRT' CHECK(currency IN ('IRT', 'USD', 'USDT')),
  opening_balance_minor INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 50,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO finance_accounts (id, name, currency, opening_balance_minor, sort_order, created_at, updated_at)
VALUES (1, 'نقدی', 'IRT', 0, 1, datetime('now'), datetime('now'));
CREATE TABLE IF NOT EXISTS finance_budgets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL CHECK(length(trim(category)) > 0),
  currency TEXT NOT NULL DEFAULT 'IRT' CHECK(currency IN ('IRT', 'USD', 'USDT')),
  monthly_limit_minor INTEGER NOT NULL CHECK(monthly_limit_minor > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(category, currency)
);
CREATE TABLE IF NOT EXISTS finance_goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK(length(trim(name)) > 0),
  currency TEXT NOT NULL DEFAULT 'IRT' CHECK(currency IN ('IRT', 'USD', 'USDT')),
  target_minor INTEGER NOT NULL CHECK(target_minor > 0),
  saved_minor INTEGER NOT NULL DEFAULT 0,
  deadline TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_template ON daily_tasks(template_id, local_date);
CREATE INDEX IF NOT EXISTS idx_tasks_overdue ON daily_tasks(is_done, local_date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_finance_account ON finance_logs(account_id, local_date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_finance_template ON finance_logs(template_id, local_date);
CREATE INDEX IF NOT EXISTS idx_trades_account ON trades(account_id, entry_at, deleted_at);
CREATE INDEX IF NOT EXISTS idx_trade_exits_date ON trade_exits(exit_local_date, exit_at);
CREATE INDEX IF NOT EXISTS idx_wellness_name ON wellness_logs(kind, name, local_date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_activity_title ON activity_logs(title, local_date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_exercises_name ON workout_exercises(exercise_name, session_id);
CREATE INDEX IF NOT EXISTS idx_meal_name ON meal_logs(meal_name, local_date, deleted_at);
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0008_phase13', datetime('now'));

-- Phase 14 parity with migration 0009 (market-scoped symbols)

INSERT OR IGNORE INTO trading_variables (kind, value, label, meta_json, sort_order) VALUES
  ('symbol','XPTUSD','Platinum (XPT)','{"market_type":"commodity"}',25),
  ('symbol','XPDUSD','Palladium (XPD)','{"market_type":"commodity"}',26),
  ('symbol','BZ','Brent','{"market_type":"commodity"}',27),
  ('symbol','ZC','Corn','{"market_type":"commodity"}',28),
  ('symbol','ZW','Wheat','{"market_type":"commodity"}',29),
  ('symbol','ZS','Soybean','{"market_type":"commodity"}',30),
  ('symbol','KC','Coffee','{"market_type":"commodity"}',31),
  ('symbol','SB','Sugar','{"market_type":"commodity"}',32),
  ('symbol','CC','Cocoa','{"market_type":"commodity"}',33),
  ('symbol','GBPUSD','GBP/USD','{"market_type":"forex"}',41),
  ('symbol','USDJPY','USD/JPY','{"market_type":"forex"}',42),
  ('symbol','USDCHF','USD/CHF','{"market_type":"forex"}',43),
  ('symbol','AUDUSD','AUD/USD','{"market_type":"forex"}',44),
  ('symbol','USDCAD','USD/CAD','{"market_type":"forex"}',45),
  ('symbol','NZDUSD','NZD/USD','{"market_type":"forex"}',46),
  ('symbol','EURGBP','EUR/GBP','{"market_type":"forex"}',47),
  ('symbol','EURJPY','EUR/JPY','{"market_type":"forex"}',48),
  ('symbol','GBPJPY','GBP/JPY','{"market_type":"forex"}',49),
  ('symbol','AAPL','Apple','{"market_type":"stock"}',60),
  ('symbol','MSFT','Microsoft','{"market_type":"stock"}',61),
  ('symbol','NVDA','NVIDIA','{"market_type":"stock"}',62),
  ('symbol','AMZN','Amazon','{"market_type":"stock"}',63),
  ('symbol','GOOGL','Alphabet','{"market_type":"stock"}',64),
  ('symbol','META','Meta','{"market_type":"stock"}',65),
  ('symbol','TSLA','Tesla','{"market_type":"stock"}',66),
  ('symbol','AMD','AMD','{"market_type":"stock"}',67),
  ('symbol','NFLX','Netflix','{"market_type":"stock"}',68),
  ('symbol','SPX500','S&P 500','{"market_type":"index"}',51),
  ('symbol','US30','Dow Jones 30','{"market_type":"index"}',52),
  ('symbol','GER40','DAX 40','{"market_type":"index"}',53),
  ('symbol','UK100','FTSE 100','{"market_type":"index"}',54),
  ('symbol','JP225','Nikkei 225','{"market_type":"index"}',55);

UPDATE trading_variables SET meta_json='{"market_type":"commodity"}'
 WHERE kind='symbol' AND value IN ('XAUUSD','XAGUSD','XPTUSD','XPDUSD','HG','CL','BZ','NG','ZC','ZW','ZS','KC','SB','CC')
   AND meta_json NOT LIKE '%market_type%';
UPDATE trading_variables SET meta_json='{"market_type":"forex"}'
 WHERE kind='symbol' AND value IN ('EURUSD','GBPUSD','USDJPY','USDCHF','AUDUSD','USDCAD','NZDUSD','EURGBP','EURJPY','GBPJPY','AUDJPY','EURCHF')
   AND meta_json NOT LIKE '%market_type%';
UPDATE trading_variables SET meta_json='{"market_type":"stock"}'
 WHERE kind='symbol' AND value IN ('AAPL','MSFT','NVDA','AMZN','GOOGL','META','TSLA','AMD','NFLX','AVGO')
   AND meta_json NOT LIKE '%market_type%';
UPDATE trading_variables SET meta_json='{"market_type":"index"}'
 WHERE kind='symbol' AND value IN ('NAS100','SPX500','US30','GER40','UK100','JP225')
   AND meta_json NOT LIKE '%market_type%';
UPDATE trading_variables SET meta_json='{"market_type":"crypto"}'
 WHERE kind='symbol' AND value LIKE '%USDT' AND meta_json NOT LIKE '%market_type%';

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0009_symbol_markets', datetime('now'));

-- Phase 15 parity with migration 0010 + V1.1.9 parity with migration 0013:
-- emotional journal (separate from trading). Legacy mood_score 1-5 and
-- emotion_tags_json stay; structured emotions/triggers/behaviors/needs/
-- thoughts/context/entry_kind sit beside them (missing intensity = NULL
-- inside emotions_json, never zero).
CREATE TABLE IF NOT EXISTS emotion_journal_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  local_date TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  mood_score INTEGER CHECK(mood_score IS NULL OR mood_score BETWEEN 1 AND 5),
  emotion_tags_json TEXT NOT NULL DEFAULT '[]',
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  emotions_json TEXT NOT NULL DEFAULT '[]',
  triggers_json TEXT NOT NULL DEFAULT '[]',
  behaviors_json TEXT NOT NULL DEFAULT '[]',
  needs_json TEXT NOT NULL DEFAULT '[]',
  thoughts_json TEXT NOT NULL DEFAULT '{}',
  context TEXT NOT NULL DEFAULT '',
  entry_kind TEXT NOT NULL DEFAULT 'quick'
    CHECK(entry_kind IN ('quick', 'detailed', 'reflection'))
);
CREATE INDEX IF NOT EXISTS idx_emotion_journal_date
  ON emotion_journal_entries(local_date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_emotion_journal_kind
  ON emotion_journal_entries(entry_kind, local_date, deleted_at);

-- V1.1.8 parity with migration 0012 (columns are inline in sleep_logs above).
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0012_v1_1_8_sleep_journal', datetime('now'));
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0013_v1_1_9_emotion_journal', datetime('now'));

-- V1.2.2 weekly gym plan (parity with migration 0017).
CREATE TABLE IF NOT EXISTS gym_weekly_plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  week_start TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS gym_plan_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id INTEGER NOT NULL REFERENCES gym_weekly_plans(id) ON DELETE CASCADE,
  day_key TEXT NOT NULL CHECK(day_key IN ('push','legs','pull')),
  slot_key TEXT NOT NULL,
  order_index INTEGER NOT NULL DEFAULT 0,
  exercise_name TEXT NOT NULL CHECK(length(trim(exercise_name)) > 0),
  sets INTEGER NOT NULL DEFAULT 3 CHECK(sets > 0),
  reps_min INTEGER NOT NULL DEFAULT 8 CHECK(reps_min > 0),
  reps_max INTEGER NOT NULL DEFAULT 12 CHECK(reps_max >= reps_min),
  optional INTEGER NOT NULL DEFAULT 0,
  included INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','done','skipped')),
  note TEXT NOT NULL DEFAULT '',
  workout_session_id INTEGER,
  workout_exercise_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(plan_id, slot_key)
);
CREATE INDEX IF NOT EXISTS idx_gym_plan_items_plan ON gym_plan_items(plan_id, day_key, order_index);
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0017_v1_2_2_gym_weekly_plan', datetime('now'));

-- V1.2.5 Pickle MCP audit log (parity with migration 0018).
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
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0018_v1_2_5_pickle_mcp', datetime('now'));
