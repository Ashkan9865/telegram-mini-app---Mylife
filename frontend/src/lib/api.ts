import { getInitData } from "./telegram";

const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");

export class ApiError extends Error {
  public readonly status: number;
  public readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const REQUEST_TIMEOUT_MS = 12_000;

async function requestOnce<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!API_BASE) {
    throw new ApiError("آدرس VITE_API_BASE_URL تنظیم نشده است", 0, "CONFIG");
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
      throw new ApiError("پاسخ سرور طول کشید؛ معلوم نیست ثبت شده یا نه، اول لیست را چک کن", 0, "TIMEOUT");
    }
    throw new ApiError("اتصال شبکه برقرار نشد؛ اینترنت را چک کن و دوباره تلاش کن", 0, "NETWORK");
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

/* ------------------------------------------------------------------ *
 * Offline queue (Phase C / BE-15): a write (POST/PATCH/DELETE) that
 * fails for network reasons is persisted in localStorage with its
 * Idempotency-Key and replayed in order on `online` and on app load.
 * GETs, auth errors and other 4xx are never queued. A queued write
 * resolves with { ok: true, queued: true } so forms can clear their
 * draft; check with wasQueued(res). The App badge shows the count.
 * ------------------------------------------------------------------ */

const QUEUE_KEY = "mylife-offline-queue-v1";
const QUEUE_MAX = 100;
const QUEUEABLE = new Set(["POST", "PATCH", "DELETE"]);

export interface QueuedWrite {
  id: string;
  method: string;
  path: string;
  body: string | null;
  idempotencyKey: string;
  queuedAt: number;
  attempts: number;
}

export interface QueuedResult {
  ok: true;
  queued: true;
}

export function wasQueued(res: unknown): res is QueuedResult {
  return typeof res === "object" && res !== null && (res as { queued?: unknown }).queued === true;
}

function readQueue(): QueuedWrite[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const parsed = raw ? (JSON.parse(raw) as QueuedWrite[]) : [];
    return Array.isArray(parsed) ? parsed.filter((q) => q && q.path && QUEUEABLE.has(q.method)) : [];
  } catch {
    return [];
  }
}

const queueListeners = new Set<(count: number) => void>();

function writeQueue(queue: QueuedWrite[]): void {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue.slice(-QUEUE_MAX)));
  } catch {}
  queueListeners.forEach((cb) => cb(queue.length));
}

export function getQueueCount(): number {
  return readQueue().length;
}

export function subscribeQueue(cb: (count: number) => void): () => void {
  queueListeners.add(cb);
  cb(getQueueCount());
  return () => queueListeners.delete(cb);
}

function enqueue(item: QueuedWrite): void {
  const queue = readQueue();
  // Same write already waiting (double-tap while offline): keep one copy.
  if (queue.some((q) => q.method === item.method && q.path === item.path && q.body === item.body)) return;
  queue.push(item);
  writeQueue(queue);
}

let flushing = false;

/** Replay queued writes oldest-first. Stops at the first network/5xx
 *  failure (keeps order, e.g. delete then its undo-restore); a 4xx
 *  poison entry is dropped so it cannot block the queue forever. */
export async function flushOfflineQueue(): Promise<number> {
  if (flushing || !API_BASE) return getQueueCount();
  flushing = true;
  try {
    let queue = readQueue();
    while (queue.length > 0) {
      const item = queue[0]!;
      try {
        await requestOnce(item.path, {
          method: item.method,
          body: item.body ?? undefined,
          headers: { "Idempotency-Key": item.idempotencyKey },
        });
        queue = queue.slice(1);
        writeQueue(queue);
        invalidateApiCache();
      } catch (err) {
        const status = err instanceof ApiError ? err.status : 0;
        if (status >= 400 && status < 500 && status !== 429) {
          queue = queue.slice(1); // server rejected it for good; drop
          writeQueue(queue);
          continue;
        }
        item.attempts += 1;
        writeQueue(queue);
        break;
      }
    }
    return queue.length;
  } finally {
    flushing = false;
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => void flushOfflineQueue());
  // Flush leftovers from a previous session shortly after load.
  window.setTimeout(() => void flushOfflineQueue(), 1500);
}

/**
 * Resilience: 12s timeout; automatic retry (max 2, short backoff) ONLY
 * where safe — GETs and writes carrying an Idempotency-Key (server
 * replays the first response, never duplicates). Every write gets a
 * key here, so POST/PATCH/DELETE are all retryable and queueable.
 */
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  let idempotencyKey = headers.get("Idempotency-Key");
  if (QUEUEABLE.has(method) && !idempotencyKey) {
    idempotencyKey = crypto.randomUUID();
    headers.set("Idempotency-Key", idempotencyKey);
  }
  const retryable = method === "GET" || headers.has("Idempotency-Key");
  let lastErr: unknown;
  for (let attempt = 0; attempt < (retryable ? 3 : 1); attempt++) {
    try {
      return await requestOnce<T>(path, { ...init, headers });
    } catch (err) {
      lastErr = err;
      const status = err instanceof ApiError ? err.status : 0;
      const transient = status === 0 || status === 429 || status >= 500;
      if (!retryable || !transient || attempt === 2) break;
      await new Promise((r) => window.setTimeout(r, 600 * (attempt + 1)));
    }
  }
  // Network failure on a write: queue it instead of losing the entry.
  // Never queue GETs, 4xx/auth errors, or a missing-API-base config error.
  const status = lastErr instanceof ApiError ? lastErr.status : -1;
  const code = lastErr instanceof ApiError ? lastErr.code : undefined;
  if (QUEUEABLE.has(method) && status === 0 && code !== "CONFIG" && idempotencyKey) {
    enqueue({
      id: crypto.randomUUID(),
      method,
      path,
      body: typeof init.body === "string" ? init.body : null,
      idempotencyKey,
      queuedAt: Date.now(),
      attempts: 0,
    });
    return { ok: true, queued: true } as T;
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

const getCache = new Map<string, { at: number; data: unknown }>();
export function invalidateApiCache(prefix = "") {
  for (const k of [...getCache.keys()]) if (k.startsWith(prefix)) getCache.delete(k);
}
export const api = {
  get: <T>(path: string) => request<T>(path, { method: "GET" }),
  getCached: async <T>(path: string, ttlMs = 60000): Promise<T> => {
    const hit = getCache.get(path);
    if (hit && Date.now() - hit.at < ttlMs) return hit.data as T;
    const data = await request<T>(path, { method: "GET" });
    getCache.set(path, { at: Date.now(), data });
    return data;
  },
  post: async <T>(path: string, body?: unknown) => {
    const r = await postIdempotent<T>(path, body);
    invalidateApiCache();
    return r;
  },
  patch: <T>(path: string, body: unknown) =>
    request<T>(path, { method: "PATCH", body: JSON.stringify(body) }).then((r) => {
      invalidateApiCache();
      return r;
    }),
  put: <T>(path: string, body: unknown) =>
    request<T>(path, { method: "PUT", body: JSON.stringify(body) }).then((r) => {
      invalidateApiCache();
      return r;
    }),
  del: <T>(path: string) =>
    request<T>(path, { method: "DELETE" }).then((r) => {
      invalidateApiCache();
      return r;
    }),
  downloadCsv: async (path: string, fallbackName: string): Promise<void> => {
    if (!API_BASE) throw new ApiError("آدرس VITE_API_BASE_URL تنظیم نشده است", 0, "CONFIG");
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
