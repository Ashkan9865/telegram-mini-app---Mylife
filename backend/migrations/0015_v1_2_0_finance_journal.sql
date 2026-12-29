-- V1.2.0 Finance Journal. Run once only, after 0014, after a backup:
--   wrangler d1 execute life_tracker_db --remote --file=./migrations/0015_v1_2_0_finance_journal.sql
-- Additive only: new nullable/defaulted columns on finance_logs,
-- finance_accounts and finance_goals, plus new budget-plan / history /
-- reconciliation / import-batch tables. Existing rows, the legacy
-- monthly finance_budgets table and all amounts keep their exact values.
-- necessity/emotion/planned default to NULL/'' = "not recorded by the
-- user"; they are never backfilled or inferred. ALTER TABLE ADD COLUMN
-- is not idempotent in SQLite; do not re-run (check schema_migrations).

-- Transactions: subcategory, user-set necessity/behavioral fields,
-- explicit currency conversion (original + rate + normalized),
-- transfer grouping and import provenance.
ALTER TABLE finance_logs ADD COLUMN subcategory TEXT NOT NULL DEFAULT '';
ALTER TABLE finance_logs ADD COLUMN necessity TEXT
  CHECK(necessity IS NULL OR necessity IN ('essential', 'adjustable', 'optional', 'impulsive'));
ALTER TABLE finance_logs ADD COLUMN merchant TEXT NOT NULL DEFAULT '';
ALTER TABLE finance_logs ADD COLUMN emotion_before TEXT NOT NULL DEFAULT '';
ALTER TABLE finance_logs ADD COLUMN emotion_after TEXT NOT NULL DEFAULT '';
ALTER TABLE finance_logs ADD COLUMN urge_score INTEGER
  CHECK(urge_score IS NULL OR urge_score BETWEEN 1 AND 10);
ALTER TABLE finance_logs ADD COLUMN is_planned INTEGER
  CHECK(is_planned IS NULL OR is_planned IN (0, 1));
ALTER TABLE finance_logs ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE finance_logs ADD COLUMN original_currency TEXT
  CHECK(original_currency IS NULL OR original_currency IN ('IRT', 'USD', 'USDT'));
ALTER TABLE finance_logs ADD COLUMN original_amount_minor INTEGER
  CHECK(original_amount_minor IS NULL OR original_amount_minor > 0);
ALTER TABLE finance_logs ADD COLUMN fx_rate REAL
  CHECK(fx_rate IS NULL OR fx_rate > 0);
ALTER TABLE finance_logs ADD COLUMN normalized_currency TEXT
  CHECK(normalized_currency IS NULL OR normalized_currency IN ('IRT', 'USD', 'USDT'));
ALTER TABLE finance_logs ADD COLUMN normalized_amount_minor INTEGER
  CHECK(normalized_amount_minor IS NULL OR normalized_amount_minor > 0);
ALTER TABLE finance_logs ADD COLUMN transfer_group_id TEXT;
ALTER TABLE finance_logs ADD COLUMN counterparty_account_id INTEGER;
ALTER TABLE finance_logs ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'
  CHECK(source IN ('manual', 'import', 'recurring', 'transfer', 'reconciliation'));
ALTER TABLE finance_logs ADD COLUMN import_batch_id TEXT;
ALTER TABLE finance_logs ADD COLUMN external_id TEXT;

CREATE INDEX IF NOT EXISTS idx_finance_necessity
  ON finance_logs(necessity, local_date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_finance_subcategory
  ON finance_logs(category, subcategory, local_date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_finance_transfer_group
  ON finance_logs(transfer_group_id);
-- Import dedupe: one live row per external duplicate key.
CREATE UNIQUE INDEX IF NOT EXISTS idx_finance_external_id
  ON finance_logs(external_id) WHERE external_id IS NOT NULL AND deleted_at IS NULL;

-- Accounts: type, institution, reconciliation state.
ALTER TABLE finance_accounts ADD COLUMN account_type TEXT NOT NULL DEFAULT 'cash'
  CHECK(account_type IN ('cash', 'bank', 'card', 'wallet', 'crypto', 'investment', 'loan', 'other'));
ALTER TABLE finance_accounts ADD COLUMN institution TEXT NOT NULL DEFAULT '';
ALTER TABLE finance_accounts ADD COLUMN note TEXT NOT NULL DEFAULT '';
ALTER TABLE finance_accounts ADD COLUMN last_reconciled_at TEXT;
ALTER TABLE finance_accounts ADD COLUMN reconciled_balance_minor INTEGER;

CREATE TABLE IF NOT EXISTS finance_reconciliations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'IRT' CHECK(currency IN ('IRT', 'USD', 'USDT')),
  statement_balance_minor INTEGER NOT NULL,
  computed_balance_minor INTEGER NOT NULL,
  difference_minor INTEGER NOT NULL,
  adjustment_log_id INTEGER,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_finance_recon_account
  ON finance_reconciliations(account_id, created_at DESC);

-- Budgets V1.2: daily/weekly/monthly(Jalali)/custom periods, category +
-- subcategory + necessity scopes, alert threshold, templates, rollover.
-- Legacy finance_budgets (monthly per category) is left untouched and
-- still served by the phase-13 endpoints.
CREATE TABLE IF NOT EXISTS finance_budget_plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  subcategory TEXT NOT NULL DEFAULT '',
  necessity TEXT
    CHECK(necessity IS NULL OR necessity IN ('essential', 'adjustable', 'optional', 'impulsive')),
  currency TEXT NOT NULL DEFAULT 'IRT' CHECK(currency IN ('IRT', 'USD', 'USDT')),
  period_type TEXT NOT NULL DEFAULT 'monthly'
    CHECK(period_type IN ('daily', 'weekly', 'monthly', 'custom')),
  period_start TEXT,
  period_end TEXT,
  limit_minor INTEGER NOT NULL CHECK(limit_minor > 0),
  alert_threshold_pct REAL NOT NULL DEFAULT 80
    CHECK(alert_threshold_pct > 0 AND alert_threshold_pct <= 100),
  rollover INTEGER NOT NULL DEFAULT 0 CHECK(rollover IN (0, 1)),
  is_template INTEGER NOT NULL DEFAULT 0 CHECK(is_template IN (0, 1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_finance_budget_plans_active
  ON finance_budget_plans(is_active, is_template, currency);

CREATE TABLE IF NOT EXISTS finance_budget_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  budget_id INTEGER NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  limit_minor INTEGER NOT NULL,
  spent_minor INTEGER NOT NULL,
  recorded_at TEXT NOT NULL,
  UNIQUE(budget_id, period_start, period_end)
);
CREATE INDEX IF NOT EXISTS idx_finance_budget_history_budget
  ON finance_budget_history(budget_id, period_start DESC);

-- Savings goals: planned monthly contribution + priority + note.
ALTER TABLE finance_goals ADD COLUMN monthly_contribution_minor INTEGER
  CHECK(monthly_contribution_minor IS NULL OR monthly_contribution_minor > 0);
ALTER TABLE finance_goals ADD COLUMN priority INTEGER NOT NULL DEFAULT 50;
ALTER TABLE finance_goals ADD COLUMN note TEXT NOT NULL DEFAULT '';

-- CSV import provenance.
CREATE TABLE IF NOT EXISTS finance_import_batches (
  id TEXT PRIMARY KEY,
  filename TEXT NOT NULL DEFAULT '',
  total_rows INTEGER NOT NULL DEFAULT 0,
  imported_count INTEGER NOT NULL DEFAULT 0,
  duplicate_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0015_v1_2_0_finance_journal', datetime('now'));
