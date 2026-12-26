import { errorFields, logEvent } from "./log.ts";

export class AppError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(message: string, status = 400, code = "BAD_REQUEST") {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
  }
}

export function safeErrorPayload(err: unknown): { status: number; body: { ok: false; error: string; code: string } } {
  if (err instanceof AppError) {
    return {
      status: err.status,
      body: { ok: false, error: err.message, code: err.code },
    };
  }
  // Never leak stack traces or internal SQLite details to the client
  logEvent("error", "unhandled_error", errorFields(err));
  return {
    status: 500,
    body: { ok: false, error: "خطای داخلی سرور", code: "INTERNAL_ERROR" },
  };
}

export function parseJsonSafe<T = unknown>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
