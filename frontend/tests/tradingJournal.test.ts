import assert from "node:assert/strict";
import test from "node:test";
import {
  barHeightPct,
  chartPoints,
  disciplineScore,
  fmtSigned,
  overviewQuery,
  sampleWarningLabel,
} from "../src/lib/tradingJournal.ts";

test("discipline mirrors backend: weighted, unrated excluded, PnL-free", () => {
  const d = disciplineScore({
    setup_validity: 2, risk_management: 2, entry_execution: 1,
    exit_execution: 0, emotional_control: null,
  });
  assert.equal(d.score, 62.5);
  assert.equal(d.quality, "neutral");
  assert.equal(disciplineScore({}).score, null);
  assert.equal(
    disciplineScore({ setup_validity: 0, risk_management: 2 }, {}, { risk_management: 3 }).score,
    75
  );
  assert.equal(disciplineScore({ setup_validity: 2, risk_management: 2 }).quality, "good");
  assert.equal(disciplineScore({ setup_validity: 0, risk_management: 1 }).quality, "poor");
});

test("chartPoints scales, handles flat and empty series", () => {
  assert.equal(chartPoints([], 320, 90).points, "");
  const flat = chartPoints([5, 5, 5], 320, 90);
  assert.equal(flat.min, 0);
  assert.equal(flat.max, 5);
  assert.ok(flat.points.split(" ").every((p) => p.split(",")[1] === flat.points.split(" ")[0]!.split(",")[1]));
  const s = chartPoints([0, 100, 50], 320, 90);
  const ys = s.points.split(" ").map((p) => Number(p.split(",")[1]));
  assert.ok(ys[1]! < ys[0]!); // peak is higher on screen (smaller y)
  assert.ok(ys[2]! > ys[1]! && ys[2]! < ys[0]!);
});

test("bars, labels, query building", () => {
  assert.equal(barHeightPct(50, [100, -50]), 50);
  assert.equal(barHeightPct(10, [0, 0]), 0);
  assert.equal(fmtSigned(1.5), "+1.50");
  assert.equal(fmtSigned(-2), "-2.00");
  assert.equal(fmtSigned(null), "—");
  assert.match(sampleWarningLabel("insufficient", 2), /ناکافی/);
  const q = overviewQuery({
    mode: "backtest", from: "2026-12-01", to: "", strategy: "Breakout",
    setup: "", session: "لندن", symbol: "", timeframe: "", side: "LONG",
  });
  assert.ok(q.startsWith("/api/trading-journal/overview?"));
  assert.ok(q.includes("mode=backtest"));
  assert.ok(q.includes("from=2026-12-01"));
  assert.ok(!q.includes("to="));
});
