# My Life MCP server for Pickle (V1.2.5)

Pickle can read, create, update and delete My Life data through a Model
Context Protocol (MCP) server built into the same Cloudflare Worker:

```
POST https://life-tracker-api.tim258270.workers.dev/mcp
```

Stateless Streamable-HTTP style JSON-RPC 2.0 (`initialize`, `ping`,
`tools/list`, `tools/call`; notifications get `202`; `GET` is `405`, no SSE
stream). This is a **separate** surface from the Muse API (`/api/muse/*`,
`MUSE_API_TOKEN`) — different secret, much broader access, as requested.

## 1. Set the secret (Ashkan does this himself, once)

Generate a long random token on your own machine and store it as a Worker
secret. **Never paste the token in any chat** (not here, not in Pickle's
chat text):

```powershell
cd backend
# generate e.g. in PowerShell:
#   [Convert]::ToBase64String((1..48 | ForEach-Object { Get-Random -Maximum 256 }))
npx.cmd wrangler secret put PICKLE_MCP_TOKEN
# paste the generated token at wrangler's prompt (it is not echoed to chat)
```

Rules enforced by the server:

- Token must be at least 32 characters; unset/short → `/mcp` answers
  `503 PICKLE_MCP_NOT_CONFIGURED` (fail-closed, never open).
- Wrong/missing token → `401`.
- Accepted headers: `Authorization: Bearer <token>` or
  `X-Pickle-Token: <token>`. Compared in constant time. Never logged.

## 2. Connect Pickle

1. In the Pickle chat, send the MCP address:
   `https://life-tracker-api.tim258270.workers.dev/mcp`
2. Approve the connection when Pickle asks.
3. Enter the token **only in Pickle's approval/secret UI** if it asks for
   one (as a Bearer token / Authorization header) — never as chat text.
   If Pickle offers no secret field, stop and do not paste the token into
   the conversation; the server will simply stay `401` for everyone else.
4. Ask Pickle to call `list_modules`, then `today_summary`, to verify.

## 3. Tools

| Tool | What it does |
| --- | --- |
| `list_modules` | Modules and tables Pickle may access. Start here. |
| `describe_schema` | Columns, types, primary key, required-on-create fields (one table or all). |
| `query_records` | Filtered query on one table. `filters`: value = equality, array = IN, `null` = IS NULL, or `{op, value}` with `eq/ne/gt/gte/lt/lte/like/is_null/not_null`. Soft-deleted rows hidden unless `include_deleted:true`. `limit` max 200, `offset`, `order_by`, `order_dir`. |
| `get_record` | One record by primary key `id`. |
| `create_record` | Insert one record (`values` object). `created_at`/`updated_at`/`timestamp`/`local_date` are server-filled when omitted. Objects/arrays allowed for `*_json` columns. |
| `update_record` | Change given columns of one record by `id`; `updated_at` refreshed. |
| `delete_record` | **Permanently** delete one record by `id`. Requires `confirm:true` (see below). Returns the deleted snapshot. |
| `today_summary` | Today's summary (same as the app's `/api/summary`). |
| `weekly_full_data` | Full raw rows for the last `days` (1–30, default 7) across all allowed tables, cap 500 rows/table. |

Accessible tables (34): sleep (`sleep_logs`, `sleep_dreams`,
`sleep_awakenings`), meals (`meal_logs`), emotion
(`emotion_journal_entries`), tasks (`daily_tasks`), workouts
(`workout_sessions`, `workout_exercises`), gym (`gym_weekly_plans`,
`gym_plan_items`), activity (`activity_logs`), wellness/pills
(`wellness_logs`), finance (`finance_logs`, `finance_accounts`,
`finance_budgets`, `finance_goals`, `finance_budget_plans`,
`finance_budget_history`, `finance_reconciliations`), trading (`trades`,
`trade_exits`, `trade_checkins`, `trading_journal_entries`,
`trading_accounts`, `trading_transfers`, `trading_variables`,
`trading_strategies`, `trading_strategy_versions`, `trading_setups`,
`trading_setup_versions`, `trade_screenshots`, `trading_risk_limits`),
settings (`app_settings`, `app_lists`).

Excluded by construction (not reachable at all): `backup_runs`,
`muse_api_log`, `pickle_mcp_log`, `idempotency_keys`, `schema_migrations`,
`ai_reports`, `finance_import_batches`. No secrets live in D1, and unknown
tables/columns are rejected — names come only from the server-side
allowlist (`backend/src/lib/pickleRegistry.ts`), values are always bound
parameters.

Notes for Pickle:

- Money columns ending `_minor`/`_cents` are minor units (IRT = whole
  Toman; USD/USDT = cents). `local_date` is `YYYY-MM-DD` in Ashkan's
  timezone; timestamps are UTC ISO-8601.
- Generic writes bypass the app's domain validation (only DB CHECK
  constraints apply). Prefer `describe_schema` + small, verified writes;
  e.g. editing `trades` directly does not recompute PnL aggregates the way
  the app's trade endpoints do.

## 4. Delete safety: `confirm:true`

Ashkan asked for delete to be allowed. The one guardrail: `delete_record`
only works with `confirm:true`, and Pickle must first get Ashkan's explicit
confirmation of that exact deletion in chat. Without it the server refuses
and deletes nothing. Deletes are single-record only (no bulk), permanent
(not soft-delete), and child rows can cascade (e.g. deleting a workout
session deletes its exercises). The deleted row is returned in the result
so it can be re-created by hand if it was a mistake. Create/update need no
confirmation.

## 5. Audit log

Every `tools/call` is logged to `pickle_mcp_log` (migration `0018`): tool,
table, record id, `ok`/`error`, timestamp. Payloads and the token are never
logged. The log table itself is not accessible through MCP.

## 6. Revoke / rotate

```powershell
cd backend
npx.cmd wrangler secret put PICKLE_MCP_TOKEN   # rotate: set a new token
npx.cmd wrangler secret delete PICKLE_MCP_TOKEN # revoke: /mcp -> 503
```

After rotating, update the token in Pickle's secret UI the same way as in
step 2. The Muse API token is unaffected either way.
