# Muse API (My Life backend, phase 9)

Least-privilege HTTP API that lets Ashkan's Muse agent read a daily summary
and record morning/evening check-ins and journal notes. It is **not** the
full app API: no deletes, no edits, no finance/trade writes, no settings,
no backup/restore. Everything else still requires Telegram `initData` auth.

Base URL: the deployed backend Worker origin, e.g. `https://<your-worker-host>`.
All endpoints are under `/api/muse/`.

## Auth

Send the token on every request, either header works:

```http
X-Muse-Token: <MUSE_API_TOKEN>
```

```http
Authorization: Bearer <MUSE_API_TOKEN>
```

- Token is compared in constant time against the `MUSE_API_TOKEN` Worker
  secret.
- Secret unset or shorter than 32 characters → every `/api/muse/*` request
  fails with `503 {"ok":false,"code":"MUSE_NOT_CONFIGURED"}` (fail closed).
- Missing/wrong token → `401 {"ok":false,"code":"UNAUTHORIZED"}`.
- Unknown path/method under `/api/muse/` → `404` (after auth).
- Every request is audit-logged to the `muse_api_log` table with
  **method, endpoint, status, timestamp only** — never the payload, headers,
  or token. Logging is best-effort until migration `0006_muse_api.sql` runs.

### Setting / rotating / revoking the token

Generate a long random token locally (≥ 32 characters), then from `backend/`:

```bash
npx.cmd wrangler secret put MUSE_API_TOKEN
# paste the token at the prompt; it is never committed to the repo
```

- **Rotate:** run the same command with a new token, update the bridge/agent
  config, old token stops working immediately.
- **Revoke:** `npx.cmd wrangler secret delete MUSE_API_TOKEN` — the API then
  returns `503 MUSE_NOT_CONFIGURED` for everyone.
- Apply the audit table once:
  `npx.cmd wrangler d1 execute life_tracker_db --remote --file=./migrations/0006_muse_api.sql`

Never put the real token in chat, git, docs, or logs. Examples below use the
placeholder `YOUR_MUSE_API_TOKEN`.

## Endpoints

### `GET /api/muse/summary`

Today's summary (same payload as the app's `/api/summary`: tasks, last
sleep/meal, active workout, finance week totals, trades today, last backup)
plus `timezone` and `recent` lists: last 7 sleep logs, last 10 each of
meals, wellness, activity, and trading-journal entries.

```bash
curl -s https://<your-worker-host>/api/muse/summary \
  -H "X-Muse-Token: YOUR_MUSE_API_TOKEN"
```

### `GET /api/muse/checkins?days=N`

Daily digest for the last `N` days (`days` integer 1–30, default 7) at AI
data **level 2**: per-day aggregates and category tags, no raw free-text
notes. Every calendar day in range is present; empty days are explicit.

```bash
curl -s "https://<your-worker-host>/api/muse/checkins?days=7" \
  -H "Authorization: Bearer YOUR_MUSE_API_TOKEN"
```

### `GET /api/muse/weekly?days=N`

Complete raw data for Muse's weekly review (Ashkan, 2026-12-26: full data,
not level 2; Gemini remains level 2). All domains in range: sleep, dreams,
awakenings, meals, wellness/pills/supplements, activity, tasks,
workouts/exercises, finance, trading journal, positions, exits, trade
check-ins, transfers — including free-text notes. Same token auth and
audit log. `days` 1-30, default 7.

### `POST /api/muse/checkins/morning`

Records the morning check-in as a `post_sleep` sleep log.

```json
{
  "energy": 3.5,
  "sleep_at": "2026-12-25T22:00:00.000Z",
  "wake_at": "2026-12-26T03:20:00.000Z",
  "note": "optional free text"
}
```

- `energy` (required): number 0–10, decimals allowed. Stored as the 1–5
  `energy_level` score (`round(energy/2)`, clamped 1–5); the exact 0–10
  value and the reported times are preserved in the log's note.
- `sleep_at` / `wake_at` (optional): ISO-8601 with offset/Z. `wake_at`
  defaults to now and becomes the log timestamp; when both are given,
  `duration_minutes` is derived (≤ 1440). `wake_at` before `sleep_at` → 400.
- Pairs automatically with an unclosed `pre_sleep` from the last 14 hours,
  like the app.
- Returns `201 {"ok":true,"checkin":"morning","energy":…,"energy_level":…,"sleep":{…}}`.

```bash
curl -s -X POST https://<your-worker-host>/api/muse/checkins/morning \
  -H "X-Muse-Token: YOUR_MUSE_API_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 00000000-0000-4000-8000-000000000001" \
  -d '{"energy":3.5,"sleep_at":"2026-12-25T22:00:00.000Z","wake_at":"2026-12-26T03:20:00.000Z"}'
```

### `POST /api/muse/checkins/evening`

Records the evening check-in as a trading-journal `note` entry titled
`چک‌این شبانه YYYY-MM-DD` (user timezone).

```json
{
  "trading_sentence": "No position today; reviewed BTC structure only.",
  "blocks_done": 3,
  "tomorrow_order": ["trading", "study", "gym", "app"],
  "wind_down": "phone aside at 22:00, read 20 min",
  "note": "optional free text"
}
```

- `trading_sentence` (required): 1–500 chars.
- `blocks_done` (optional): integer 0–20, a string, or a list of strings.
- `tomorrow_order` (optional): string or list of strings.
- `wind_down` (optional): string or boolean.
- Returns `201 {"ok":true,"checkin":"evening","journal":{"id":…,"local_date":…}}`.

```bash
curl -s -X POST https://<your-worker-host>/api/muse/checkins/evening \
  -H "X-Muse-Token: YOUR_MUSE_API_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 00000000-0000-4000-8000-000000000002" \
  -d '{"trading_sentence":"No position today.","blocks_done":3,"tomorrow_order":["trading","study","gym","app"],"wind_down":true}'
```

### `POST /api/muse/journal`

Creates one trading-journal entry. `kind` is one of `analysis`, `scenario`,
`no_position`, `note`, `mistake`, `rule`; at least one of `title`/`body`
must be non-empty.

```bash
curl -s -X POST https://<your-worker-host>/api/muse/journal \
  -H "X-Muse-Token: YOUR_MUSE_API_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 00000000-0000-4000-8000-000000000003" \
  -d '{"kind":"note","title":"Muse note","body":"…"}'
```

## Idempotency

All POSTs honor `Idempotency-Key: <uuid>` (same mechanism as the app API):
re-sending the same key for the same endpoint returns the original response
without creating a duplicate row. The bridge should generate one key per
check-in attempt and reuse it on retries. Keys are cleaned up by the weekly
cron after 7 days.

## Bridge usage

The Telegram bridge / Muse agent should:

1. Keep the token in its own secret store (env/secret file), never in chat
   or in the repo; send it only to the Worker origin over HTTPS.
2. Morning: `GET /api/muse/summary` for context, then
   `POST /api/muse/checkins/morning` with the reported sleep/wake/energy.
3. Evening: `POST /api/muse/checkins/evening` with the trading sentence,
   blocks done, tomorrow's block order, and wind-down plan.
4. Weekly review uses `GET /api/muse/weekly?days=7` — COMPLETE raw data
   incl. notes, per Ashkan's explicit 2026-12-26 instruction. The level-2
   rule still applies to Gemini only, not to Muse's weekly review.
5. On `503 MUSE_NOT_CONFIGURED`, stop and tell Ashkan the secret is not set
   (do not retry in a loop). On `401`, the token is wrong/rotated — ask
   Ashkan to re-issue it via the secure flow, never paste it in chat.
