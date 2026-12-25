import { getInitData } from "./telegram";

const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");

export class ApiError extends Error {
  public readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const REQUEST_TIMEOUT_MS = 12_000;

async function requestOnce<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!API_BASE) {
    throw new ApiError("آدرس VITE_API_BASE_URL تنظیم نشده است", 0);
  }

  const headers = new Headers(init.headers);
  const initData = getInitData();
  if (initData) {
    headers.set("X-Telegram-Init-Data", initData);
  }
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...init, headers, signal: controller.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw new ApiError("پاسخ سرور طول کشید؛ معلوم نیست ثبت شده یا نه، اول لیست را چک کن", 0);
    }
    throw new ApiError("اتصال شبکه برقرار نشد؛ اینترنت را چک کن و دوباره تلاش کن", 0);
  } finally {
    window.clearTimeout(timer);
  }
  const text = await res.text();
  let data: { ok?: boolean; error?: string } & T;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ApiError(`پاسخ نامعتبر از سرور (${res.status})`, res.status);
  }

  if (!res.ok || data.ok === false) {
    throw new ApiError(data.error || `خطای سرور (${res.status})`, res.status);
  }
  return data;
}

/**
 * Phase 2 resilience: 12s timeout on every request; automatic retry (max 2,
 * short backoff) ONLY where safe — GETs and writes carrying an
 * Idempotency-Key (server replays the first response, never duplicates).
 * Other writes are never auto-retried. Offline queue is a future phase.
 */
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  const retryable = method === "GET" || headers.has("Idempotency-Key");
  let lastErr: unknown;
  for (let attempt = 0; attempt < (retryable ? 3 : 1); attempt++) {
    try {
      return await requestOnce<T>(path, init);
    } catch (err) {
      lastErr = err;
      const status = err instanceof ApiError ? err.status : 0;
      const transient = status === 0 || status === 429 || status >= 500;
      if (!retryable || !transient || attempt === 2) throw err;
      await new Promise((r) => window.setTimeout(r, 600 * (attempt + 1)));
    }
  }
  throw lastErr;
}

// In-flight POST dedupe: a double-tap (or retry of the same submit) reuses
// the same Idempotency-Key, so the server replays the first response instead
// of inserting twice. Key is kept briefly after failure for manual retry.
const inflightPosts = new Map<string, { key: string; promise: Promise<unknown> }>();

function postIdempotent<T>(path: string, body?: unknown): Promise<T> {
  const bodyJson = body ? JSON.stringify(body) : undefined;
  const fingerprint = `${path}\n${bodyJson ?? ""}`;
  const existing = inflightPosts.get(fingerprint);
  if (existing) return existing.promise as Promise<T>;
  const key = crypto.randomUUID();
  const promise = request<T>(path, {
    method: "POST",
    body: bodyJson,
    headers: { "Idempotency-Key": key },
  }).finally(() => {
    setTimeout(() => inflightPosts.delete(fingerprint), 3000);
  });
  inflightPosts.set(fingerprint, { key, promise });
  return promise;
}

export const api = {
  get: <T>(path: string) => request<T>(path, { method: "GET" }),
  post: postIdempotent,
  patch: <T>(path: string, body: unknown) =>
    request<T>(path, { method: "PATCH", body: JSON.stringify(body) }),
  put: <T>(path: string, body: unknown) =>
    request<T>(path, { method: "PUT", body: JSON.stringify(body) }),
  del: <T>(path: string) => request<T>(path, { method: "DELETE" }),
  downloadCsv: async (path: string, fallbackName: string): Promise<void> => {
    if (!API_BASE) throw new ApiError("آدرس VITE_API_BASE_URL تنظیم نشده است", 0);
    const headers = new Headers();
    const initData = getInitData();
    if (initData) headers.set("X-Telegram-Init-Data", initData);
    const res = await fetch(`${API_BASE}${path}`, { headers });
    if (!res.ok) throw new ApiError(`خطا در دانلود فایل (${res.status})`, res.status);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fallbackName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};
