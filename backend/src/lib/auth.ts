import type { AuthContext, Env, TelegramUser } from "../types.ts";
import { AppError } from "./errors.ts";

const MAX_AUTH_AGE_SECONDS = 24 * 60 * 60; // 24 hours
const FUTURE_SKEW_SECONDS = 5 * 60; // 5 minutes clock skew tolerance

const encoder = new TextEncoder();

function bytesToHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function hmacSha256(keyBytes: Uint8Array, message: string): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return crypto.subtle.sign("HMAC", key, encoder.encode(message));
}

/**
 * Isolate-level cache of the derived Telegram secret key
 * (HMAC("WebAppData", bot_token)) as a non-extractable CryptoKey, so each
 * request pays one HMAC instead of two imports + two HMACs. The bot token
 * already lives in env memory; the cache adds no new exposure and is
 * bounded (cleared if it ever grows past a few tokens, e.g. rotation).
 */
const secretKeyCache = new Map<string, Promise<CryptoKey>>();

function telegramSecretKey(botToken: string): Promise<CryptoKey> {
  let cached = secretKeyCache.get(botToken);
  if (!cached) {
    if (secretKeyCache.size >= 4) secretKeyCache.clear();
    cached = (async () => {
      const secretKeyBuf = await hmacSha256(encoder.encode("WebAppData"), botToken);
      return crypto.subtle.importKey(
        "raw",
        new Uint8Array(secretKeyBuf),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
      );
    })();
    secretKeyCache.set(botToken, cached);
  }
  return cached;
}

/**
 * Verifies Telegram Mini App `initData` per official Telegram WebApp spec:
 *   secret_key = HMAC_SHA256("WebAppData", bot_token)
 *   expected   = hex(HMAC_SHA256(secret_key, data_check_string))
 */
export async function verifyTelegramInitData(
  initData: string,
  botToken: string,
  allowedUserId: string,
  nowUnixSec = Math.floor(Date.now() / 1000),
  maxAgeSec = MAX_AUTH_AGE_SECONDS
): Promise<AuthContext> {
  if (!initData || !botToken || !allowedUserId) {
    throw new AppError("احراز هویت تلگرام انجام نشد", 401, "UNAUTHORIZED");
  }

  const params = new URLSearchParams(initData);
  const receivedHash = params.get("hash");
  if (!receivedHash || !/^[a-f0-9]{64}$/i.test(receivedHash)) {
    throw new AppError("امضای initData نامعتبر است", 401, "INVALID_SIGNATURE");
  }

  const pairs: string[] = [];
  for (const [key, value] of params.entries()) {
    if (key === "hash") continue;
    pairs.push(`${key}=${value}`);
  }
  pairs.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const dataCheckString = pairs.join("\n");

  const secretKey = await telegramSecretKey(botToken);
  const expectedBuf = await crypto.subtle.sign("HMAC", secretKey, encoder.encode(dataCheckString));
  const expectedHex = bytesToHex(expectedBuf);

  if (!timingSafeEqualStr(expectedHex, receivedHash.toLowerCase())) {
    throw new AppError("امضای initData نامعتبر است", 401, "INVALID_SIGNATURE");
  }

  const authDateRaw = params.get("auth_date");
  const authDate = Number(authDateRaw);
  if (!Number.isInteger(authDate) || authDate <= 0) {
    throw new AppError("تاریخ احراز هویت نامعتبر است", 401, "INVALID_AUTH_DATE");
  }
  if (nowUnixSec - authDate > maxAgeSec) {
    throw new AppError("نشست منقضی شده است؛ مینی‌اپ را دوباره باز کنید", 401, "AUTH_EXPIRED");
  }
  if (authDate - nowUnixSec > FUTURE_SKEW_SECONDS) {
    throw new AppError("تاریخ احراز هویت نامعتبر است", 401, "INVALID_AUTH_DATE");
  }

  const userRaw = params.get("user");
  if (!userRaw) {
    throw new AppError("اطلاعات کاربر در initData موجود نیست", 401, "MISSING_USER");
  }

  let user: TelegramUser;
  try {
    user = JSON.parse(userRaw) as TelegramUser;
  } catch {
    throw new AppError("فرمت کاربر نامعتبر است", 401, "INVALID_USER");
  }

  const allowedIds = allowedUserId
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (!user?.id || !allowedIds.includes(String(user.id))) {
    throw new AppError("دسترسی غیرمجاز", 403, "FORBIDDEN");
  }

  return { user, authDate };
}

export async function requireApiAuth(request: Request, env: Env): Promise<AuthContext> {
  const initData = request.headers.get("X-Telegram-Init-Data") ?? "";
  return verifyTelegramInitData(initData, env.BOT_TOKEN, env.ALLOWED_TELEGRAM_USER_ID);
}

export function verifyWebhookSecret(request: Request, env: Env): boolean {
  const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "";
  if (!env.BOT_WEBHOOK_SECRET || !secret) return false;
  return timingSafeEqualStr(secret, env.BOT_WEBHOOK_SECRET);
}

export function isAllowedTelegramUser(userId: number | string | undefined, env: Env): boolean {
  if (userId === undefined || userId === null) return false;
  const allowedIds = (env.ALLOWED_TELEGRAM_USER_ID ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return allowedIds.includes(String(userId));
}
