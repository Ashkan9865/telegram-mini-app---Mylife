/**
 * Structured (JSON-per-line) logging for Workers observability.
 * Never log secrets, initData, or user free-text here — only event names,
 * routes, status codes and counts.
 */
export type LogLevel = "info" | "warn" | "error";

export function logEvent(
  level: LogLevel,
  event: string,
  fields: Record<string, unknown> = {}
): void {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    event,
    ...fields,
  });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export function errorFields(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    return { error_name: err.name, error_message: err.message.slice(0, 500) };
  }
  return { error_message: String(err).slice(0, 500) };
}
