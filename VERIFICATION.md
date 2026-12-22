# Verification & Deployment Checklist — Life & Trading Control Center v2

## 1. Backend: Cloudflare D1, R2, Secrets & Deploy
Run inside `backend/`:

```powershell
# 1) Install dependencies & run unit tests
npm.cmd install
npm.cmd test
npm.cmd run typecheck

# 2) Create D1 database and copy returned database_id into backend/wrangler.toml
npx.cmd wrangler d1 create life_tracker_db

# 3) Create R2 bucket (secondary durable backup)
npx.cmd wrangler r2 bucket create life-tracker-backups

# 4) Apply Schema v2 locally and remotely
npx.cmd wrangler d1 execute life_tracker_db --local --file=./schema.sql
npx.cmd wrangler d1 execute life_tracker_db --remote --file=./schema.sql

# 5) Set all required secrets (never commit these!)
npx.cmd wrangler secret put BOT_TOKEN
npx.cmd wrangler secret put ALLOWED_TELEGRAM_USER_ID
npx.cmd wrangler secret put BOT_WEBHOOK_SECRET
npx.cmd wrangler secret put GDRIVE_WEBHOOK_URL
npx.cmd wrangler secret put GDRIVE_BACKUP_SECRET
npx.cmd wrangler secret put GEMINI_API_KEY   # Optional: enables Gemini AI pattern mining

# 6) Deploy Worker
npx.cmd wrangler deploy
```

> Generate strong random secrets for `BOT_WEBHOOK_SECRET` and `GDRIVE_BACKUP_SECRET` using:
> `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

## 2. Google Drive Backup Setup (`google-drive-backup.gs`)
1. Create a folder in Google Drive named `Telegram_LifeTracker_Backups` and copy its `FOLDER_ID` from the browser URL.
2. Open [script.google.com](https://script.google.com), create a new project, and paste `google-drive-backup.gs`.
3. Open **Project Settings -> Script Properties** and add:
   - `BACKUP_SECRET` = exact same value as `GDRIVE_BACKUP_SECRET`
   - `FOLDER_ID` = your Drive folder ID
4. Click **Deploy -> New deployment -> Web app**:
   - **Execute as:** Me
   - **Who has access:** Anyone
5. Copy the `/exec` URL into `GDRIVE_WEBHOOK_URL` secret above.

## 3. Frontend: Build & Deploy to Cloudflare Pages
Run inside `frontend/`:

```powershell
npm.cmd install
# Create .env with your deployed Worker URL:
# VITE_API_BASE_URL=https://life-tracker-api.<SUBDOMAIN>.workers.dev
npm.cmd run build

# Deploy to Cloudflare Pages
npx.cmd wrangler pages deploy dist --project-name=life-tracker-tma
```

Then update `ALLOWED_ORIGIN` in `backend/wrangler.toml` to `https://life-tracker-tma.pages.dev` (exact origin, no trailing slash) and re-run `npx.cmd wrangler deploy` inside `backend/`.

## 4. Telegram Bot Webhook & Menu Button
Replace `<BOT_TOKEN>`, `<WORKER_URL>`, `<BOT_WEBHOOK_SECRET>`, and `<PAGES_URL>`:

```powershell
# Set protected webhook with secret_token
curl.exe -X POST "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" `
  -H "Content-Type: application/json" `
  -d "{\"url\":\"https://<WORKER_URL>/bot\",\"secret_token\":\"<BOT_WEBHOOK_SECRET>\",\"drop_pending_updates\":true}"

# Verify webhook info
curl.exe "https://api.telegram.org/bot<BOT_TOKEN>/getWebhookInfo"

# Attach Mini App Menu Button
curl.exe -X POST "https://api.telegram.org/bot<BOT_TOKEN>/setChatMenuButton" `
  -H "Content-Type: application/json" `
  -d "{\"menu_button\":{\"type\":\"web_app\",\"text\":\"Control Center\",\"web_app\":{\"url\":\"https://<PAGES_URL>\"}}}"
```

## 5. End-to-End QA Scenarios Before Shipping
- [ ] **Security:** Call `GET /api/summary` without `X-Telegram-Init-Data` -> must return `401`.
- [ ] **Security:** Call `POST /bot` without `X-Telegram-Bot-Api-Secret-Token` -> must return `403`.
- [ ] **Security:** Call `GET /api/summary` from an unauthorized browser origin -> CORS header absent.
- [ ] **Timezone:** Log an entry between `00:00` and `03:30` IRST -> `local_date` matches **current Tehran date**, not previous UTC day.
- [ ] **Sleep/Meal Pairing:** Log `pre_sleep` then `post_sleep` -> `duration_minutes` auto-computed and `pair_id` matches.
- [ ] **Gym Recovery:** Start workout, add 2 exercises, close/reopen Mini App -> active session and both exercises are still visible.
- [ ] **Trading Partial Exit:** Log a `BTCUSDT` trade with SL/TP, checklist, and pre-trade psychology -> close `50%` at TP1 with post check-in -> verify `status = partial`, exact fees/net PnL, then close remaining `50%` -> `status = closed`.
- [ ] **Commodities:** Log `XAGUSD` (Silver) or `HG` (Copper) under `commodity` market type.
- [ ] **Dual Export:** Download both `personal` and `external` CSVs -> verify Excel renders Persian correctly (UTF-8 BOM) and `external` contains **zero** emotion/mistake/memo/lesson columns.
- [ ] **Finance:** Add both `IRT` (Toman) and `USD`/`USDT` entries -> totals remain separated per currency.
- [ ] **Backup:** Send `/backup` in Telegram -> verify Telegram notification, `backup_runs` status `ok`, R2 prefix, and Google Drive daily folder containing all CSVs + `ai_daily_digest_*.json`.
- [ ] **Unit tests:** `npm.cmd test` inside `backend/` passes all tests.
