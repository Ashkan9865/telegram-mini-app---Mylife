import { getInitData } from "./telegram";
import { isQueueableWrite, timeoutForPath, withClientTimestamp } from "./queuePolicy";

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

async function requestOnce<T>(path: string, init: RequestInit = {}, timeoutMs = timeoutForPath(path)): Promise<T> {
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
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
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
  let data: { ok?: boolean; error?: string; code?: string } & T;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ApiError(`پاسخ نامعتبر از سرور (${res.status})`, res.status);
  }

  if (!res.ok || data.ok === false) {
    // Preserve the server error code; AUTH_EXPIRED gets an actionable message.
    const message = data.code === "AUTH_EXPIRED"
      ? "نشست تلگرام منقضی شده است؛ مینی‌اپ را ببند و دوباره باز کن تا ثبت‌ها ادامه پیدا کنند"
      : data.error || `خطای سرور (${res.status})`;
    throw new ApiError(message, res.status, data.code);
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
const QUEUEABLE = new Set(["POST", "PATCH", "PUT", "DELETE"]);

export interface QueuedWrite {
  id: string;
  method: string;
  path: string;
  body: string | null;
  idempotencyKey: string;
  queuedAt: number;
  attempts: number;
  /** needs_review: server rejected it with 4xx — kept (never silently
   *  deleted) until the user retries or explicitly discards it. */
  status?: "pending" | "needs_review";
  error?: string;
  errorCode?: string;
}

export interface QueueState {
  pending: number;
  needsReview: number;
  needsReviewMessage: string;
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
const queueStateListeners = new Set<(state: QueueState) => void>();

export function getQueueState(): QueueState {
  const queue = readQueue();
  const review = queue.filter((q) => q.status === "needs_review");
  return {
    pending: queue.length - review.length,
    needsReview: review.length,
    needsReviewMessage: review[0]?.error ?? "",
  };
}

function writeQueue(queue: QueuedWrite[]): void {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue.slice(-QUEUE_MAX)));
  } catch {}
  queueListeners.forEach((cb) => cb(queue.length));
  const state = getQueueState();
  queueStateListeners.forEach((cb) => cb(state));
}

export function getQueueCount(): number {
  return readQueue().length;
}

export function subscribeQueue(cb: (count: number) => void): () => void {
  queueListeners.add(cb);
  cb(getQueueCount());
  return () => queueListeners.delete(cb);
}

export function subscribeQueueState(cb: (state: QueueState) => void): () => void {
  queueStateListeners.add(cb);
  cb(getQueueState());
  return () => queueStateListeners.delete(cb);
}

/** User explicitly discards needs-review entries (the only way they leave). */
export function discardNeedsReview(): void {
  writeQueue(readQueue().filter((q) => q.status !== "needs_review"));
}

/** User asks to retry needs-review entries: back to pending, then flush. */
export function retryNeedsReview(): void {
  writeQueue(readQueue().map((q) =>
    q.status === "needs_review" ? { ...q, status: "pending" as const, error: undefined, errorCode: undefined } : q));
  void flushOfflineQueue();
}

function enqueue(item: QueuedWrite): void {
  // NO content dedupe (C1): two identical taps (e.g. two pills) are two
  // user intents and both must be recorded. Double-tap protection lives in
  // the buttons (busy/saving lock while a submit is in flight), and each
  // intent carries its own Idempotency-Key.
  const queue = readQueue();
  queue.push(item);
  writeQueue(queue);
}

let flushing = false;

/** Replay queued writes oldest-first. Stops at the first transient
 *  (network/5xx/429/auth) failure to keep order. A 4xx-rejected entry is
 *  kept as needs_review with its server message — never silently deleted —
 *  and later entries still get their chance. */
export async function flushOfflineQueue(): Promise<number> {
  if (flushing || !API_BASE) return getQueueCount();
  flushing = true;
  try {
    // Re-read the queue before EVERY step and mutate only the entry we
    // just sent, by id (C1): a write enqueued while a flush is in flight
    // must never be overwritten by a stale in-memory copy.
    for (let guard = 0; guard < QUEUE_MAX + 50; guard++) {
      const item = readQueue().find((q) => q.status !== "needs_review");
      if (!item) break;
      try {
        await requestOnce(item.path, {
          method: item.method,
          body: item.body ?? undefined,
          headers: { "Idempotency-Key": item.idempotencyKey },
        });
        writeQueue(readQueue().filter((q) => q.id !== item.id));
        invalidateForPath(item.path);
      } catch (err) {
        const status = err instanceof ApiError ? err.status : 0;
        const code = err instanceof ApiError ? err.code : undefined;
        const rejected = status >= 400 && status < 500 && status !== 401 && status !== 403 && status !== 429;
        writeQueue(readQueue().map((q) =>
          q.id === item.id
            ? {
                ...q,
                attempts: q.attempts + 1,
                ...(rejected
                  ? {
                      status: "needs_review" as const,
                      error: err instanceof Error ? err.message : "سرور این ثبت را نپذیرفت",
                      errorCode: code,
                    }
                  : {}),
              }
            : q
        ));
        if (!rejected) break; // transient: keep order, retry later
      }
    }
    return getQueueCount();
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
 * Resilience: 8s timeout, at most ONE retry (2 attempts total, ~0.5s
 * backoff) and only on network/429/5xx — never on TIMEOUT (outcome
 * unknown; a write goes to the offline queue with its Idempotency-Key
 * instead of being blindly re-sent). Worst case ≈ 16s, not 36s.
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
  for (let attempt = 0; attempt < (retryable ? 2 : 1); attempt++) {
    try {
      return await requestOnce<T>(path, { ...init, headers });
    } catch (err) {
      lastErr = err;
      const status = err instanceof ApiError ? err.status : 0;
      const code = err instanceof ApiError ? err.code : undefined;
      const transient = code === "NETWORK" || status === 429 || status >= 500;
      if (!retryable || !transient || attempt === 1) break;
      await new Promise((r) => window.setTimeout(r, 500));
    }
  }
  // Network failure on a write: queue it instead of losing the entry.
  // Never queue GETs, 4xx/auth errors, or a missing-API-base config error.
  const status = lastErr instanceof ApiError ? lastErr.status : -1;
  const code = lastErr instanceof ApiError ? lastErr.code : undefined;
  if (isQueueableWrite(method, path) && status === 0 && code !== "CONFIG" && idempotencyKey) {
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

// Every POST is one user intent with its OWN Idempotency-Key (C1): no
// content fingerprint dedupe, so two identical pill taps record twice.
// Accidental double-taps are stopped by the submit buttons' busy lock.
// The tap-time client timestamp is stamped here, before any queueing.
function postIdempotent<T>(path: string, body?: unknown): Promise<T> {
  const stamped = withClientTimestamp(path, body, new Date().toISOString());
  return request<T>(path, {
    method: "POST",
    body: stamped ? JSON.stringify(stamped) : undefined,
    headers: { "Idempotency-Key": crypto.randomUUID() },
  });
}

const getCache = new Map<string, { at: number; data: unknown }>();
const inflightGets = new Map<string, Promise<unknown>>();
export function invalidateApiCache(prefix = "") {
  for (const k of [...getCache.keys()]) if (k.startsWith(prefix)) getCache.delete(k);
}
/** Targeted invalidation after a write: only the touched resource family
 *  (e.g. /api/trading/*) plus the today summary — not the whole cache. */
export function invalidateForPath(path: string) {
  const seg = path.split("?")[0]!.split("/").filter(Boolean); // ["api","trading",...]
  const prefix = seg.length >= 2 ? `/${seg[0]}/${seg[1]}` : path;
  invalidateApiCache(prefix);
  invalidateApiCache("/api/summary");
  invalidateApiCache("/api/analytics");
  invalidateApiCache("/api/dashboard");
  invalidateApiCache("/api/reports");
  invalidateApiCache("/api/search");
}
export const api = {
  get: <T>(path: string) => request<T>(path, { method: "GET" }),
  getCached: async <T>(path: string, ttlMs = 60000): Promise<T> => {
    const hit = getCache.get(path);
    if (hit && Date.now() - hit.at < ttlMs) return hit.data as T;
    const inflight = inflightGets.get(path);
    if (inflight) return inflight as Promise<T>;
    const promise = request<T>(path, { method: "GET" }).then(
      (data) => {
        getCache.set(path, { at: Date.now(), data });
        inflightGets.delete(path);
        return data;
      },
      (err) => {
        inflightGets.delete(path);
        throw err;
      }
    );
    inflightGets.set(path, promise);
    return promise;
  },
  post: async <T>(path: string, body?: unknown) => {
    const r = await postIdempotent<T>(path, body);
    invalidateForPath(path);
    return r;
  },
  patch: <T>(path: string, body: unknown) =>
    request<T>(path, { method: "PATCH", body: JSON.stringify(body) }).then((r) => {
      invalidateForPath(path);
      return r;
    }),
  put: <T>(path: string, body: unknown) =>
    request<T>(path, { method: "PUT", body: JSON.stringify(body) }).then((r) => {
      invalidateForPath(path);
      return r;
    }),
  del: <T>(path: string) =>
    request<T>(path, { method: "DELETE" }).then((r) => {
      invalidateForPath(path);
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
