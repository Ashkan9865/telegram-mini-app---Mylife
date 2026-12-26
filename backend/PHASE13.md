# Phase 13 backend contract

Deploy (one window, after backup): migration `0007` (if not run) →
`0008_phase13.sql` → `wrangler deploy`. Both migrations run exactly once.
Live phase10 must not get this backend before 0008 (new columns are read
by existing endpoints). `google-drive-backup.gs` needs no change (backup
discovers tables dynamically; new tables are included automatically).

## Shared
- Persian/Arabic digits: any numeric field accepts `"۱۲٫۵"`/`"١٢٫٥"`,
  date/time fields accept `"۲۰۲۶-۱۲-۲۶"`/`"۰۹:۳۰"`. Free text is untouched.
- `GET|PUT /api/settings/phase13` — holidays[], weekend_days[] (0=Sun..6=Sat,
  default [5]=Friday), daily_loss_cap_usdt, daily_loss_cap_enforce,
  fx{usd_irt,usdt_irt}, reminders{enabled,task_due,medication,overdue_time,
  sleep_time,weekly_report{enabled,weekday,time}}, dashboard{layout,widgets},
  sleep_target_minutes. PUT merges.
- Recurrence rule object (tasks + finance): `{type: none|daily|weekdays|
  weekly|monthly|custom, interval, weekdays[], month_day, end_date,
  skip_holidays, skip_weekends}`.

## Endpoints
- Dashboard/charts/search: `GET /api/dashboard`, `GET /api/charts?days=30`,
  `GET /api/search?q=&limit=20` (grouped by type).
- Tasks: `GET /api/tasks?date=&include_overdue=1` (+overdue_count, is_overdue),
  `GET /api/tasks/overdue`, `GET /api/tasks/templates`,
  `POST /api/tasks/:id/skip`. Recurring create = template + first occurrence;
  response `{id: occurrence, template_id}`. Tick spawns next (holiday-aware).
- Sleep: create/update accept `sleep_kind: night|nap, latency_minutes,
  time_in_bed_minutes`; `GET /api/sleep/stats?days=` (efficiency, regularity
  bed/wake/midpoint stddev, social jetlag, debt, naps, series).
- Meals: `symptoms[]` (post_meal), `POST /api/meals/:id/repeat`,
  `GET /api/meals/stats?days=` (symptoms, symptoms_by_meal, frequent_meals).
- Gym: exercise create/update accept `set_details[{reps,weight,weight_unit,
  rpe,rest_sec,completed}]` + `muscle_group` (sets/reps/weight derived);
  `GET /api/workout/last?exercise_name=` (last, PR, best e1RM, suggested next),
  `GET /api/workout/stats?days=` (per-exercise PR/e1RM, muscle_volume,
  weekly_volume, avg_rest_sec). Active workout exercises carry
  set_details/volume_kg/e1rm_kg.
- Activity: `is_habit`, timer `POST /api/activity/timer/start`,
  `GET /api/activity/timer/active`, `POST /api/activity/timer/:id/stop`,
  `GET /api/activity/stats?days=` (weekly_by_category Sat-start week,
  daily_minutes, habits streaks).
- Medication (pill/supplement lists): list meta accepts `times[], weekdays[],
  reminder_enabled, inventory_count, low_stock_threshold, unit`.
  Wellness create/update accept `status: taken|skipped|missed, scheduled_time,
  inventory_units` (default 1; inventory auto-decrements/restores, response
  carries inventory_count/low_stock). `GET /api/wellness/adherence?days=`.
- Finance: logs accept `account_id, goal_id, recurrence_rule, is_template`;
  `GET|POST /api/finance/accounts`, `PATCH /api/finance/accounts/:id`,
  `POST /api/finance/transfer`, `GET|PUT /api/finance/budgets`,
  `DELETE /api/finance/budgets/:id`, `GET|POST /api/finance/goals`,
  `PATCH|DELETE /api/finance/goals/:id`,
  `POST /api/finance/goals/:id/contribute`, `GET /api/finance/recurring`,
  `POST /api/finance/recurring/materialize` (idempotent; also nightly cron),
  `GET /api/finance/summary` (balances, FX net_worth_irt, budgets, goals).
  Transfers are listed but excluded from income/expense totals.
- Trading: `account_id` on trade/transfer create, `?account_id=` (or `all`)
  on stats/trades/transfers; `GET|POST /api/trading/accounts`,
  `PATCH /api/trading/accounts/:id` (daily_loss_cap_usdt per account),
  `GET /api/trading/weekly-review?date=`. Exit accepts `funding_fee_usdt`,
  `close_remaining: true` (pct optional; near-remainder snaps exact).
  Trade create accepts `screenshot_url` alias; list items carry
  screenshot_url + trade_score(+breakdown). Stats: event-ordered
  equity_curve (transfer/exit events, drawdown_pct per point),
  max_drawdown_pct/usdt, expectancy, avg_win/loss, payoff, streaks,
  breakdowns (symbol/strategy/side/timeframe/exchange/mistake/emotion),
  pnl_today by exit date, daily_loss_cap status. Backdated trades get
  balance_before as of entry time. Cap breach: warning, or 409
  DAILY_LOSS_CAP when enforce is on.
- Bot: `/weekly`, `/reminders`; 15-min cron sends task-due, overdue digest,
  medication, low-stock, sleep and weekly-report reminders (deduped per day
  in app_settings; settings.reminders controls all).

## Notes / limits
- Charts workout volume uses derived sets×reps×weight (approximation when
  set_details vary per set); exact per-set volume is in workout stats.
- Habit streaks are computed over the requested `days` window.
- No food-photo support (by design); screenshot fields are URLs only.
