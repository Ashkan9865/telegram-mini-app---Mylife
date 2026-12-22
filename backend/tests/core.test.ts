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
  assert.equal(classifyOutcome(50, exit.netPnlUsdt), "win");
});
