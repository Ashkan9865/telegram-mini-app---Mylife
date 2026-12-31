import type { Env } from "../types.ts";

export function buildCorsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get("Origin") ?? "";
  const allowedRaw = (env.ALLOWED_ORIGIN ?? "").trim();
  const allowedList = allowedRaw
    .split(",")
    .map((s) => s.trim().replace(/\/$/, ""))
    .filter(Boolean);

  const normalizedOrigin = origin.replace(/\/$/, "");
  let allowOrigin = "";

  if (allowedList.includes(normalizedOrigin)) {
    allowOrigin = origin;
  } else if (allowedList.includes("*")) {
    allowOrigin = origin || "*";
  }

  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, X-Telegram-Init-Data, Idempotency-Key, Authorization, X-Pickle-Token, Mcp-Protocol-Version",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };

  if (allowOrigin) {
    headers["Access-Control-Allow-Origin"] = allowOrigin;
  }
  return headers;
}

export function jsonResponse(
  data: unknown,
  corsHeaders: Record<string, string>,
  status = 200
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders,
    },
  });
}

export function csvResponse(
  csvContent: string,
  filename: string,
  corsHeaders: Record<string, string>
): Response {
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  return new Response(csvContent, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${safeName}"`,
      ...corsHeaders,
    },
  });
}
