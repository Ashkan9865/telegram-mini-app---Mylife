import { test } from "node:test";
import assert from "node:assert/strict";
import { calcPositionRisk, symbolsForMarket } from "../src/lib/positionRisk.ts";

test("risk sizing: SL loss incl. both fees equals risk budget", () => {
  const r = calcPositionRisk({ balance: 6000, entry: 100, stopLoss: 95, riskPct: 1, leverage: 10, feePct: 0.05 });
  assert.ok(r);
  assert.equal(Math.round(r.riskUsd * 100) / 100, 60);
  assert.ok(Math.abs(r.estLossAtSlUsdt - 60) < 1e-9);
  assert.ok(Math.abs(r.marginUsdt - r.orderValueUsdt / 10) < 1e-9);
  // qty = 60 / (5 + 0.05 + 0.0475)
  assert.ok(Math.abs(r.qty - 60 / 5.0975) < 1e-9);
});

test("risk sizing rejects incomplete/invalid input", () => {
  assert.equal(calcPositionRisk({ balance: 6000, entry: 100, stopLoss: null, riskPct: 1, leverage: 10, feePct: 0.05 }), null);
  assert.equal(calcPositionRisk({ balance: 6000, entry: 100, stopLoss: 100, riskPct: 1, leverage: 10, feePct: 0.05 }), null);
  assert.equal(calcPositionRisk({ balance: 0, entry: 100, stopLoss: 95, riskPct: 1, leverage: 10, feePct: 0.05 }), null);
});

test("commodity never shows crypto symbols", () => {
  const user = [
    { value: "BTCUSDT", label: "BTC", meta: { market_type: "crypto" } },
    { value: "ETHUSDT", label: "ETH" }, // unclassified -> catalog crypto
    { value: "XAUUSD", label: "Gold", meta: { market_type: "commodity" } },
    { value: "MYCUSTOM", label: "custom" }, // unknown -> other only
  ];
  const commodity = symbolsForMarket("commodity", user).map((s) => s.value);
  assert.ok(commodity.includes("XAUUSD") && commodity.includes("XAGUSD"));
  assert.ok(!commodity.includes("BTCUSDT") && !commodity.includes("ETHUSDT") && !commodity.includes("MYCUSTOM"));
  const forex = symbolsForMarket("forex", user).map((s) => s.value);
  assert.ok(forex.includes("EURUSD") && !forex.includes("BTCUSDT"));
  const other = symbolsForMarket("other", user).map((s) => s.value);
  assert.deepEqual(other, ["MYCUSTOM"]);
});
