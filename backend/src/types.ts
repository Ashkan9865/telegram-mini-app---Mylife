export interface Env {
  DB: D1Database;
  BACKUP_BUCKET?: R2Bucket;
  ALLOWED_ORIGIN: string;
  TIMEZONE?: string;
  BOT_TOKEN: string;
  ALLOWED_TELEGRAM_USER_ID: string;
  BOT_WEBHOOK_SECRET: string;
  GDRIVE_WEBHOOK_URL: string;
  GDRIVE_BACKUP_SECRET: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  /** Bearer token for the least-privilege /api/muse/* API (phase 9).
   *  Secret only (`wrangler secret put MUSE_API_TOKEN`), >= 32 chars;
   *  unset/short disables the Muse API with 503 MUSE_NOT_CONFIGURED. */
  MUSE_API_TOKEN?: string;
  /** Bearer token for the Pickle MCP server at POST /mcp (V1.2.5).
   *  Separate secret from MUSE_API_TOKEN (`wrangler secret put
   *  PICKLE_MCP_TOKEN`), >= 32 chars; unset/short disables /mcp with
   *  503 PICKLE_MCP_NOT_CONFIGURED. See PICKLE-MCP.md. */
  PICKLE_MCP_TOKEN?: string;
}

export interface TelegramUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

export interface AuthContext {
  user: TelegramUser;
  authDate: number;
}

export type MarketType = "crypto" | "commodity" | "forex" | "stock" | "index" | "other";
export type TradeSide = "LONG" | "SHORT";
export type TradeExportMode = "personal" | "external";
export type Currency = "IRT" | "USD" | "USDT";
export type FinanceKind = "expense" | "income" | "saving";
