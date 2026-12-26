import assert from "node:assert/strict";
import test from "node:test";
import { verifyTelegramInitData } from "../src/lib/auth.ts";
import { buildCsv, sanitizeCsvCell } from "../src/lib/csv.ts";
import { toLocalDate } from "../src/lib/time.ts";
import { classifyOutcome, computePlannedTradeMetrics, computeTradeExit } from "../src/lib/tradeMath.ts";

async function signInitData(paramsObj: Record<string, string>, botToken: string): Promise<string> {
  const enc = new TextEncoder();
  const entries = Object.entries(paramsObj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join("\n");

  const key1 = await crypto.subtle.importKey("raw", enc.encode("WebAppData"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const secretKey = await crypto.subtle.sign("HMAC", key1, enc.encode(botToken));
  const key2 = await crypto.subtle.importKey("raw", new Uint8Array(secretKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key2, enc.encode(dataCheckString));
  const hash = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  const sp = new URLSearchParams(paramsObj);
  sp.set("hash", hash);
  return sp.toString();
}

test("verifyTelegramInitData accepts valid authorized initData", async () => {
  const token = "123456:TEST_BOT_TOKEN";
  const now = 1797655000;
  const initData = await signInitData(
    {
      auth_date: String(now - 30),
      query_id: "AAHdF6IQAAAAAN0XohDhrOrc",
      user: JSON.stringify({ id: 987654321, first_name: "Ashkan" }),
    },
    token
  );

  const auth = await verifyTelegramInitData(initData, token, "987654321", now);
  assert.equal(auth.user.id, 987654321);
});

test("verifyTelegramInitData rejects tampered signature, expired auth_date, and wrong user", async () => {
  const token = "123456:TEST_BOT_TOKEN";
  const now = 1797655000;
  const valid = await signInitData(
    { auth_date: String(now - 30), user: JSON.stringify({ id: 987654321 }) },
    token
  );

  // Tampered user id
  await assert.rejects(() =>
    verifyTelegramInitData(valid.replace("987654321", "111111111"), token, "987654321", now)
  );
  // Unauthorized user
  await assert.rejects(() => verifyTelegramInitData(valid, token, "555555555", now));
  // Expired auth_date (> 24h)
  const expired = await signInitData(
    { auth_date: String(now - 90000), user: JSON.stringify({ id: 987654321 }) },
    token
  );
  await assert.rejects(() => verifyTelegramInitData(expired, token, "987654321", now));
});

test("toLocalDate correctly maps late-night Tehran time across UTC midnight", () => {
  // 2026-12-18T22:00:00Z = 2026-12-19 01:30 IRST
  assert.equal(toLocalDate("2026-12-18T22:00:00.000Z", "Asia/Tehran"), "2026-12-19");
  // 2026-12-18T20:29:00Z = 2026-12-18 23:59 IRST
  assert.equal(toLocalDate("2026-12-18T20:29:00.000Z", "Asia/Tehran"), "2026-12-18");
});

test("CSV serializer adds BOM, preserves negative numbers, and escapes formulas", () => {
  assert.equal(sanitizeCsvCell(-125.45), "-125.45");
  assert.equal(sanitizeCsvCell("=SUM(A1:A2)"), "'=SUM(A1:A2)");
  assert.equal(sanitizeCsvCell('سلام, "ترید"'), '"سلام, ""ترید"""');

  const csv = buildCsv([{ note: "=cmd", pnl: -29.5 }], [
    { header: "note", value: (r) => r.note },
    { header: "pnl", value: (r) => r.pnl },
  ]);
  assert.equal(csv.startsWith("\uFEFF"), true);
  assert.ok(csv.includes("'=cmd,-29.5"));
});

test("tradeMath computes planned risk, R:R, partial exits, and fees accurately", () => {
  const planned = computePlannedTradeMetrics({
    side: "LONG",
    entryPrice: 100,
    marginUsdt: 100,
    leverage: 10,
    stopLossPrice: 95,
    takeProfitPrice: 115,
    entryFeeRatePct: 0.05,
    accountBalanceUsdt: 1000,
  });

  assert.equal(planned.orderValueUsdt, 1000);
  assert.equal(planned.qty, 10);
  assert.equal(planned.plannedRr, 3);
  assert.equal(planned.plannedSlPct, 5);
  assert.equal(planned.positionToAccPct, 10);

  const exit = computeTradeExit({
    side: "LONG",
    entryPrice: 100,
    exitPrice: 110,
    totalQty: 10,
    totalMarginUsdt: 100,
    pctOfMarginClosed: 50,
    entryFeeRatePct: 0.05,
    exitFeeRatePct: 0.05,
    stopLossPrice: 95,
  });

  assert.equal(exit.closedQty, 5);
  assert.equal(exit.grossPnlUsdt, 50);
  assert.equal(exit.feesUsdt, 0.525);
  assert.equal(exit.netPnlUsdt, 49.475);
  assert.equal(exit.actualRr, 2);
  assert.equal(classifyOutcome(50, exit.netPnlUsdt), "open"); // partial: not decided yet (Phase 1)
});

import { idempotent } from "../src/lib/idempotency.ts";

test("classifyOutcome: partial exit is not win/loss", () => {
  assert.equal(classifyOutcome(10, 50), "open");
  assert.equal(classifyOutcome(99.99, 50), "win");
  assert.equal(classifyOutcome(100, -5), "loss");
  assert.equal(classifyOutcome(100, 0), "breakeven");
});

// Minimal in-memory D1 fake for the idempotency table only.
function fakeEnv() {
  const rows = new Map<string, string | null>();
  const DB = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async run() {
              if (sql.startsWith("INSERT INTO idempotency_keys")) {
                const k = `${args[0]}|${args[1]}`;
                if (rows.has(k)) throw new Error("UNIQUE constraint failed");
                rows.set(k, null);
              } else if (sql.startsWith("UPDATE idempotency_keys")) {
                rows.set(`${args[1]}|${args[2]}`, String(args[0]));
              } else if (sql.startsWith("DELETE FROM idempotency_keys")) {
                rows.delete(`${args[0]}|${args[1]}`);
              }
              return { meta: { last_row_id: 1 } };
            },
            async first() {
              const v = rows.get(`${args[0]}|${args[1]}`);
              return v === undefined ? null : { response_json: v };
            },
          };
        },
      };
    },
  };
  return { DB } as never;
}

test("idempotent: duplicate key replays response, handler runs once", async () => {
  const env = fakeEnv();
  const req = () =>
    new Request("https://x/api/sleep", { method: "POST", headers: { "Idempotency-Key": "k-1" } });
  let calls = 0;
  const handler = async () => ({ ok: true, id: ++calls });
  const first = await idempotent(req(), env, "POST /api/sleep", handler);
  const second = await idempotent(req(), env, "POST /api/sleep", handler);
  assert.equal(calls, 1);
  assert.deepEqual(second, first);
});

test("idempotent: failed handler releases key for retry", async () => {
  const env = fakeEnv();
  const req = () =>
    new Request("https://x/api/sleep", { method: "POST", headers: { "Idempotency-Key": "k-2" } });
  await assert.rejects(idempotent(req(), env, "POST /api/sleep", async () => { throw new Error("boom"); }));
  const retry = await idempotent(req(), env, "POST /api/sleep", async () => ({ ok: true, id: 7 }));
  assert.equal(retry.id, 7);
});

// --- Phase 3: AI data levels, tagging, sleep-night attribution, validation ---
import { aiReportOutputSchema, dateRange, mealTags, parseAiDataLevel, sleepNightDates, tagsFromText } from "../src/lib/aiData.ts";

test("sleep night attribution: pre-sleep evening attaches to wake-up morning", () => {
  const rows = [
    { pair_id: "a", type: "pre_sleep", timestamp: "2026-12-20T19:30:00.000Z", local_date: "2026-12-20" }, // 23:00 Tehran
    { pair_id: "a", type: "post_sleep", timestamp: "2026-12-21T03:30:00.000Z", local_date: "2026-12-21" },
    { pair_id: "b", type: "pre_sleep", timestamp: "2026-12-21T20:00:00.000Z", local_date: "2026-12-21" }, // unpaired evening
    { pair_id: "c", type: "pre_sleep", timestamp: "2026-12-21T22:30:00.000Z", local_date: "2026-12-22" }, // 02:00 Tehran
  ];
  const nights = sleepNightDates(rows);
  assert.equal(nights.get("a"), "2026-12-21");
  assert.equal(nights.get("b"), "2026-12-22");
  assert.equal(nights.get("c"), "2026-12-22");
});

test("dateRange keeps empty days visible", () => {
  assert.deepEqual(dateRange("2026-12-20", "2026-12-23"), [
    "2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23",
  ]);
});

test("meal tags: categories without raw meal name", () => {
  const tags = mealTags({
    meal_name: "پیتزا و قهوه", meal_slot: "dinner", fullness_level: 5,
    protein_g: 40, carbs_g: 90, fats_g: 35, note: "استرس امتحان داشتم",
  });
  assert.ok(tags.includes("heavy"));
  assert.ok(tags.includes("high_protein"));
  assert.ok(tags.includes("caffeine"));
  assert.ok(tags.includes("slot:dinner"));
  assert.ok(tags.includes("stress"));
  assert.ok(tags.includes("exam"));
  assert.ok(!tags.some((t) => t.includes("پیتزا")));
});

test("note tags and data level parsing default to level 2", () => {
  assert.deepEqual(tagsFromText("خیلی خسته بودم"), ["fatigue"]);
  assert.equal(parseAiDataLevel(undefined), 2);
  assert.equal(parseAiDataLevel("1"), 1);
  assert.equal(parseAiDataLevel(3), 3);
  assert.equal(parseAiDataLevel("junk"), 2);
});

test("Gemini output schema rejects invalid reports", () => {
  const valid = {
    headline: "h", summary: "s",
    correlations: [{ domains: "sleep", finding: "f", strength: "weak", evidence: "e", sample_size: 5 }],
    risk_alerts: [], next_actions: [{ title: "t", reason: "r", priority: "low" }],
    confidence_note: "c",
  };
  assert.equal(aiReportOutputSchema.safeParse(valid).success, true);
  assert.equal(aiReportOutputSchema.safeParse({ ...valid, correlations: [{ domains: "x" }] }).success, false);
  assert.equal(aiReportOutputSchema.safeParse({ headline: "only" }).success, false);
  assert.equal(
    aiReportOutputSchema.safeParse({
      ...valid,
      correlations: [{ ...valid.correlations[0], sample_size: "five" }],
    }).success,
    false
  );
});

// --- Review waves 0-3 backend fixes ---
import { buildCorsHeaders } from "../src/lib/cors.ts";
import { pageSlice } from "../src/lib/pagination.ts";
import { localDayStartUtcIso } from "../src/lib/time.ts";
import { createTradeSchema, slTpDirectionError } from "../src/lib/validation.ts";

test("CORS allows PUT (settings defaults / ai-data-level / lists reorder)", () => {
  const headers = buildCorsHeaders(
    new Request("https://api.test/api/settings/defaults", {
      method: "OPTIONS",
      headers: { Origin: "https://example.pages.dev" },
    }),
    { ALLOWED_ORIGIN: "https://example.pages.dev" } as never
  );
  assert.ok(headers["Access-Control-Allow-Methods"]!.includes("PUT"));
  assert.equal(headers["Access-Control-Allow-Origin"], "https://example.pages.dev");
});

test("pageSlice: exactly-full final page has_more=false, extra row proves more", () => {
  const rows = [{ id: 3 }, { id: 2 }];
  assert.deepEqual(pageSlice(rows, 2), { items: rows, next_before_id: null, has_more: false });
  const more = pageSlice([{ id: 3 }, { id: 2 }, { id: 1 }], 2);
  assert.deepEqual(more.items.map((r) => r.id), [3, 2]);
  assert.equal(more.has_more, true);
  assert.equal(more.next_before_id, 2);
  assert.deepEqual(pageSlice([], 2), { items: [], next_before_id: null, has_more: false });
});

test("localDayStartUtcIso: Tehran day starts 20:30 UTC the day before", () => {
  assert.equal(localDayStartUtcIso("2026-12-26", "Asia/Tehran"), "2026-12-25T20:30:00.000Z");
  assert.equal(localDayStartUtcIso("2026-12-26", "Asia/Dubai"), "2026-12-25T20:00:00.000Z");
  assert.equal(localDayStartUtcIso("2026-12-26", "UTC"), "2026-12-26T00:00:00.000Z");
});

test("SL/TP direction validation LONG/SHORT and free-typing order_type", () => {
  assert.equal(slTpDirectionError("LONG", 100, 90, 120), null);
  assert.ok(slTpDirectionError("LONG", 100, 110, null));
  assert.ok(slTpDirectionError("LONG", 100, null, 90));
  assert.ok(slTpDirectionError("LONG", 100, 100, null)); // equal is invalid
  assert.equal(slTpDirectionError("SHORT", 100, 110, 80), null);
  assert.ok(slTpDirectionError("SHORT", 100, 90, null));
  assert.ok(slTpDirectionError("SHORT", 100, null, 120));

  const base = { symbol: "BTCUSDT", side: "LONG", entry_price: 100, margin_usdt: 50 };
  const custom = createTradeSchema.parse({ ...base, order_type: "  Stop-Limit سفارشی  " });
  assert.equal(custom.order_type, "Stop-Limit سفارشی");
  assert.equal(createTradeSchema.parse(base).order_type, "Market");
  assert.equal(
    createTradeSchema.safeParse({ ...base, order_type: "x".repeat(41) }).success,
    false
  );
  assert.equal(
    createTradeSchema.safeParse({ ...base, stop_loss_price: 110 }).success,
    false
  );
});

test("idempotent: response-persist failure keeps claim (no duplicate on retry)", async () => {
  const rows = new Map<string, string | null>();
  const DB = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async run() {
              if (sql.startsWith("INSERT INTO idempotency_keys")) {
                rows.set(`${args[0]}|${args[1]}`, null);
              } else if (sql.startsWith("UPDATE idempotency_keys")) {
                throw new Error("D1 unavailable");
              } else if (sql.startsWith("DELETE FROM idempotency_keys")) {
                rows.delete(`${args[0]}|${args[1]}`);
              }
              return { meta: { last_row_id: 1 } };
            },
            async first() {
              const v = rows.get(`${args[0]}|${args[1]}`);
              return v === undefined ? null : { response_json: v };
            },
          };
        },
      };
    },
  };
  const env = { DB } as never;
  const req = new Request("https://x/api/sleep", {
    method: "POST",
    headers: { "Idempotency-Key": "k-persist-fail" },
  });
  let calls = 0;
  const result = await idempotent(req, env, "POST /api/sleep", async () => ({ ok: true, id: ++calls }));
  assert.equal(result.id, 1);
  assert.equal(calls, 1);
  // Claim retained with NULL response: a retry cannot re-run the handler.
  assert.equal(rows.get("POST /api/sleep|k-persist-fail"), null);
});

import { safeErrorPayload } from "../src/lib/errors.ts";
test("missing column surfaces migration-required, not bare internal error", () => {
  const p = safeErrorPayload(new Error("D1_ERROR: no such column: is_template"));
  assert.equal(p.status, 500);
  assert.equal(p.body.code, "SCHEMA_MIGRATION_REQUIRED");
  assert.ok(!p.body.error.includes("is_template"));
});
