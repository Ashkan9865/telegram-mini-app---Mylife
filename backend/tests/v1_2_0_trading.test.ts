import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  disciplineScore,
  equitySeries,
  executionMatrix,
  groupAnalytics,
  patternAnalysis,
  performanceMetrics,
  periodPnl,
  previewImport,
  riskAnalytics,
  emptyRiskLimits,
  weekKey,
  type JournalTrade,
} from "../src/lib/tradingJournal.ts";
import {
  createTradingStrategy,
  exportTradingJournalCsv,
  getTradingJournalOverview,
  importTradingCsv,
  previewTradingImport,
  updateTradeJournal,
  updateTradingStrategy,
} from "../src/routes/tradingJournal.ts";

/** V1.2.0 trading journal: deterministic PnL/R/PF/expectancy/DD/discipline. */

const trade = (over: Partial<JournalTrade>): JournalTrade => ({
  id: 1, date: "2026-12-01", closeDate: "2026-12-01", symbol: "BTCUSDT",
  strategy: "breakout", setup: "pullback", session: "لندن", timeframe: "1h",
  side: "LONG", status: "closed", outcome: "win", grossPnl: 0, fees: 0,
  funding: 0, netPnl: 0, riskAmount: 100, riskPct: 1, actualRr: null,
  margin: 500, isBacktest: false, discipline: null, quality: null,
  stress: null, confidence: null, mood: "", sleepHours: null, sleepMood: null,
  ...over,
});

// Nets: +200, -100, +50, -100, 0 (BE) with risk 100 each => R: 2,-1,.5,-1,0
const SAMPLE = [
  trade({ id: 1, netPnl: 200, grossPnl: 210, fees: 10, closeDate: "2026-12-01" }),
  trade({ id: 2, netPnl: -100, grossPnl: -95, fees: 5, closeDate: "2026-12-02", outcome: "loss" }),
  trade({ id: 3, netPnl: 50, grossPnl: 55, fees: 5, closeDate: "2026-12-03" }),
  trade({ id: 4, netPnl: -100, grossPnl: -95, fees: 5, closeDate: "2026-12-04", outcome: "loss" }),
  trade({ id: 5, netPnl: 0, grossPnl: 5, fees: 5, closeDate: "2026-12-05", outcome: "breakeven" }),
  trade({ id: 6, netPnl: 999, status: "open", outcome: "open", closeDate: null }),
];

test("performance metrics: winrate/PF/expectancy/R/DD/streaks are exact", () => {
  const m = performanceMetrics(SAMPLE, 1000);
  assert.equal(m.closed, 5);
  assert.equal(m.open, 1); // open trade never averaged in
  assert.equal(m.wins, 2);
  assert.equal(m.losses, 2);
  assert.equal(m.breakevens, 1);
  assert.equal(m.winRatePct, 50); // BE excluded from denominator
  assert.equal(m.netPnl, 50);
  assert.equal(m.grossPnl, 80);
  assert.equal(m.fees, 30);
  assert.equal(m.avgWin, 125);
  assert.equal(m.avgLoss, -100);
  assert.equal(m.payoffRatio, 1.25);
  assert.equal(m.profitFactor, 1.25); // 250 / 200
  assert.equal(m.expectancyUsdt, 10); // 50 / 5
  assert.equal(m.expectancyR, 0.1); // (2-1+0.5-1+0)/5
  assert.equal(m.totalR, 0.5);
  // Cum: 200,100,150,50,50 -> peak 200, max DD 150 = 12.5% of 1200 peak equity
  assert.equal(m.maxDrawdownUsdt, 150);
  assert.equal(m.maxDrawdownPct, 12.5);
  assert.equal(m.maxWinStreak, 1);
  assert.equal(m.maxLossStreak, 1);
  assert.equal(m.currentLossStreak, 0); // BE resets
});

test("PF is null (not Infinity) with no losses; R falls back to actual_rr", () => {
  const m = performanceMetrics([
    trade({ id: 1, netPnl: 100, riskAmount: null, actualRr: 2 }),
    trade({ id: 2, netPnl: 50, riskAmount: null, actualRr: null }),
  ]);
  assert.equal(m.profitFactor, null);
  assert.equal(m.rSample, 1); // missing R is skipped, never zero
  assert.equal(m.expectancyR, 2);
  assert.equal(m.maxDrawdownPct, null); // no starting balance given
});

test("equity / cumR / period series", () => {
  const s = equitySeries(SAMPLE, 1000);
  assert.deepEqual(s.map((p) => p.equity), [1200, 1100, 1150, 1050, 1050]);
  assert.deepEqual(s.map((p) => p.cumR), [2, 1, 1.5, 0.5, 0.5]);
  assert.deepEqual(s.map((p) => p.drawdownUsdt), [0, 100, 50, 150, 150]);
  assert.equal(weekKey("2026-12-06"), "2026-11-30"); // Sunday -> prior Monday
  const monthly = periodPnl(SAMPLE, "monthly");
  assert.deepEqual(monthly.map((p) => [p.period, p.trades, p.netPnl]), [["2026-12", 5, 50]]);
});

test("discipline: weighted, unrated excluded, independent of PnL", () => {
  const scores = { setup_validity: 2, risk_management: 2, entry_execution: 1, exit_execution: 0, emotional_control: null };
  const d = disciplineScore(scores);
  assert.equal(d.rated, 4);
  assert.equal(d.score, 62.5); // (1+1+0.5+0)/4
  assert.equal(d.quality, "neutral");
  // Same execution, opposite outcomes -> identical score.
  const good = disciplineScore({ setup_validity: 2, risk_management: 2, entry_execution: 2, exit_execution: 2, emotional_control: 2 });
  assert.equal(good.score, 100);
  assert.equal(good.quality, "good");
  // Configurable weights: risk counts triple.
  const weighted = disciplineScore(
    { setup_validity: 0, risk_management: 2 },
    {},
    { risk_management: 3 }
  );
  assert.equal(weighted.score, 75); // (0*1 + 1*3)/4
  assert.equal(disciplineScore({}).score, null); // unrated is not zero
  assert.equal(disciplineScore({ setup_validity: null }).quality, null);
});

test("execution x outcome matrix separates lucky wins from good losses", () => {
  const mx = executionMatrix([
    trade({ id: 1, netPnl: 300, quality: "poor", discipline: 20 }),
    trade({ id: 2, netPnl: -100, quality: "good", discipline: 90 }),
    trade({ id: 3, netPnl: 200, quality: "good", discipline: 85 }),
    trade({ id: 4, netPnl: -50, quality: null }),
    trade({ id: 5, netPnl: 10, quality: "neutral", discipline: 60 }),
  ]);
  assert.equal(mx.poor.win.n, 1);
  assert.equal(mx.good.loss.n, 1);
  assert.equal(mx.good.win.avgR, 2);
  assert.equal(mx.unrated, 1);
  assert.equal(mx.neutral, 1);
});

test("group analytics: sample-size first, warnings, never winrate-ranked", () => {
  const rows = [
    ...Array.from({ length: 6 }, (_, i) => trade({ id: i + 1, strategy: "big", netPnl: i % 2 ? -50 : 60 })),
    trade({ id: 99, strategy: "tiny", netPnl: 500 }),
  ];
  const g = groupAnalytics(rows, (t) => t.strategy);
  assert.equal(g[0]!.value, "big"); // n=6 beats n=1 despite 100% winrate
  assert.equal(g[0]!.sampleWarning, "small");
  assert.equal(g[1]!.sampleWarning, "insufficient");
  assert.equal(g[1]!.winRatePct, 100);
});

test("patterns: n, range, insufficient flag, no causal claim", () => {
  const rows = Array.from({ length: 6 }, (_, i) =>
    trade({ id: i + 1, netPnl: i < 3 ? 100 : -50, sleepHours: 5.5, stress: 5, date: `2026-12-0${i + 1}`, closeDate: `2026-12-0${i + 1}` })
  );
  const p = patternAnalysis(rows);
  assert.match(p.note, /علت و معلول/);
  const sleep = p.sleep.find((b) => b.bucket.includes("<۶"))!;
  assert.equal(sleep.n, 6);
  assert.equal(sleep.insufficientData, false);
  assert.equal(sleep.minNetPnl, -50);
  assert.equal(sleep.maxNetPnl, 100);
  const stress = p.stress[0]!;
  assert.equal(stress.n, 6);
  // Same-day bucket: 1 trade/day each, n=6; a 2-trade bucket would flag.
  assert.equal(p.tradesPerDay[0]!.insufficientData, false);
  const small = patternAnalysis(rows.slice(0, 3));
  assert.equal(small.sleep[0]!.insufficientData, true);
});

test("risk alerts fire on limits, stay silent when unset", () => {
  const rows = [
    trade({ id: 1, netPnl: -80, date: "2026-12-10", closeDate: "2026-12-10", riskPct: 3 }),
    trade({ id: 2, netPnl: -40, date: "2026-12-10", closeDate: "2026-12-10" }),
    trade({ id: 3, status: "open", outcome: "open", date: "2026-12-10", closeDate: null }),
  ];
  const quiet = riskAnalytics(rows, emptyRiskLimits(), "2026-12-10");
  assert.deepEqual(quiet.alerts, []);
  assert.equal(quiet.pnlToday, -120);
  const loud = riskAnalytics(rows, {
    ...emptyRiskLimits(),
    maxDailyLossUsdt: 100, maxRiskPerTradePct: 2, maxTradesPerDay: 2,
    maxConsecutiveLosses: 2,
  }, "2026-12-10");
  assert.deepEqual(
    loud.alerts.map((a) => a.code).sort(),
    ["DAILY_LOSS", "LOSS_STREAK", "RISK_PER_TRADE", "TRADES_PER_DAY"]
  );
});

test("CSV/TSV import preview: aliases, validation, duplicates", () => {
  const csv = [
    "symbol,side,entry_at,entry_price,margin_usdt,exit_at,exit_price,stop_loss,session,is_backtest",
    "BTCUSDT,LONG,2026-12-01,90000,100,2026-12-02,92000,88000,لندن,0",
    "BTCUSDT,LONG,2026-12-01,90000,100,2026-12-02,92000,88000,لندن,0", // duplicate
    "ETHUSDT,SHORT,2026-12-03,3000,50,,,3200,نیویورک,1",
    "SOLUSDT,MAYBE,2026-12-03,100,50,,,,,0", // bad side
    "XAUUSD,LONG,2026-12-03,2600,50,,,2700,,0", // SL above entry on LONG
  ].join("\n");
  const p = previewImport(csv);
  assert.equal(p.delimiter, ",");
  assert.equal(p.valid.length, 2);
  assert.deepEqual(p.duplicateLines, [3]);
  assert.deepEqual(p.errors.map((e) => e.line), [5, 6]);
  assert.equal(p.valid[1]!.isBacktest, true);
  assert.equal(p.valid[0]!.session, "لندن");

  const tsv = "symbol\tside\tentry_at\tentry_price\tqty\nBTCUSDT\tLONG\t2026-12-01\t100\t2";
  const p2 = previewImport(tsv);
  assert.equal(p2.delimiter, "\t");
  assert.equal(p2.valid[0]!.marginUsdt, 200); // qty*price/leverage

  const again = previewImport(csv, new Set([p.valid[0]!.importKey]));
  assert.ok(again.duplicateLines.includes(2)); // already-imported key
});

// ------------------------------------------------------------ DB integration

type Bind = string | number | null;
class FakeStatement {
  private db: DatabaseSync;
  private sql: string;
  private binds: Bind[];
  constructor(db: DatabaseSync, sql: string, binds: Bind[] = []) {
    this.db = db;
    this.sql = sql;
    this.binds = binds;
  }
  bind(...args: unknown[]) {
    return new FakeStatement(this.db, this.sql, args.map((a) =>
      a === undefined || a === null ? null
      : typeof a === "boolean" ? (a ? 1 : 0)
      : typeof a === "number" || typeof a === "string" ? a : String(a)));
  }
  runSync() {
    const info = this.db.prepare(this.sql).run(...this.binds);
    return { success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) }, results: [] };
  }
  async run() { return this.runSync(); }
  async first<T = Record<string, unknown>>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...this.binds) as T) ?? null;
  }
  async all<T = Record<string, unknown>>() {
    return { success: true, meta: { changes: 0, last_row_id: 0 }, results: this.db.prepare(this.sql).all(...this.binds) as T[] };
  }
}
class FakeD1 {
  readonly sqlite = new DatabaseSync(":memory:");
  prepare(sql: string) { return new FakeStatement(this.sqlite, sql); }
  async batch(statements: FakeStatement[]) {
    this.sqlite.exec("BEGIN");
    try {
      const r = statements.map((s) => s.runSync());
      this.sqlite.exec("COMMIT");
      return r;
    } catch (e) { this.sqlite.exec("ROLLBACK"); throw e; }
  }
}

function makeEnv() {
  const DB = new FakeD1();
  DB.sqlite.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  DB.sqlite.exec(readFileSync(new URL("../migrations/0014_v1_2_0_trading_journal.sql", import.meta.url), "utf8"));
  return { DB, ALLOWED_ORIGIN: "https://example.pages.dev", TIMEZONE: "Asia/Tehran" } as never;
}

const req = (url: string, body?: unknown) =>
  new Request(url, body === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

test("migration is additive: legacy trade keeps values, defaults live", () => {
  const env = makeEnv() as { DB: FakeD1 };
  env.DB.sqlite.exec(
    `INSERT INTO trades (account_id, symbol, side, entry_at, entry_local_date, entry_price,
       margin_usdt, order_value_usdt, qty, strategy, created_at, updated_at)
     VALUES (1, 'BTCUSDT', 'LONG', '2026-12-01T10:00:00.000Z', '2026-12-01', 90000,
       100, 100, 0.001, 'breakout_candle', '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z')`
  );
  const row = env.DB.sqlite.prepare("SELECT strategy, session, is_backtest, execution_json FROM trades").get() as Record<string, unknown>;
  assert.equal(row.strategy, "breakout_candle");
  assert.equal(row.session, "");
  assert.equal(row.is_backtest, 0);
  assert.equal(row.execution_json, "{}");
});

test("strategy versioning preserves history; trade snapshots its version", async () => {
  const env = makeEnv();
  const created = await createTradingStrategy(
    req("http://x/api/trading-journal/strategies", { name: "Breakout", entry_rules: "v1 rules" }), env);
  assert.equal(created.version, 1);
  const updated = await updateTradingStrategy(
    req("http://x/", { entry_rules: "v2 rules" }), env, String(created.id));
  assert.equal(updated.version, 2);
  assert.equal(updated.version_created, true);
  // Name-only edit does not bump the version.
  const renamed = await updateTradingStrategy(
    req("http://x/", { description: "desc" }), env, String(created.id));
  assert.equal(renamed.version, 2);
  assert.equal(renamed.version_created, false);

  const csv = "symbol,side,entry_at,entry_price,margin_usdt,exit_price\nBTCUSDT,LONG,2026-12-01,100,50,110";
  const imported = await importTradingCsv(req("http://x/import", { csv }), env, "Asia/Tehran");
  assert.equal(imported.imported, 1);
  const overview = await getTradingJournalOverview(req("http://x/overview?mode=live"), env, "Asia/Tehran");
  const tradeId = overview.trades[0]!.id;
  assert.equal(overview.metrics.netPnl, 5); // qty .5 * +10, no fees in file
  const linked = await updateTradeJournal(
    req("http://x/journal", {
      session: "لندن", strategy_id: created.id,
      execution: { scores: { setup_validity: 2, risk_management: 2, entry_execution: 2, exit_execution: 2, emotional_control: 2 } },
    }), env, String(tradeId));
  assert.equal(linked.discipline, 100);
  // Editing the strategy again must not move the trade off version 2.
  await updateTradingStrategy(req("http://x/", { entry_rules: "v3" }), env, String(created.id));
  const after = await getTradingJournalOverview(req("http://x/overview?mode=live"), env, "Asia/Tehran");
  assert.equal(after.trades[0]!.strategy_version_id, updated.version_id);
  assert.equal(after.trades[0]!.session, "لندن");
});

test("import skips duplicates on re-run; backtest stays out of live stats", async () => {
  const env = makeEnv();
  const csv = [
    "symbol,side,entry_at,entry_price,margin_usdt,exit_price,fees_usdt,is_backtest",
    "BTCUSDT,LONG,2026-12-01,100,50,110,1,0",
    "ETHUSDT,LONG,2026-12-01,100,50,130,0,1",
  ].join("\n");
  const preview = await previewTradingImport(req("http://x/preview", { csv }), env);
  assert.equal(preview.valid_count, 2);
  const first = await importTradingCsv(req("http://x/import", { csv }), env, "Asia/Tehran");
  assert.equal(first.imported, 2);
  const second = await importTradingCsv(req("http://x/import", { csv }), env, "Asia/Tehran");
  assert.equal(second.imported, 0);
  assert.equal(second.skipped_duplicates, 2);

  const live = await getTradingJournalOverview(req("http://x/overview?mode=live"), env, "Asia/Tehran");
  assert.equal(live.metrics.closed, 1);
  assert.equal(live.metrics.netPnl, 4); // gross 5 - fees 1
  assert.equal(live.comparison.backtest.netPnl, 15);
  const exported = await exportTradingJournalCsv(req("http://x/export?mode=all"), env);
  assert.match(exported.filename, /\.csv$/);
  assert.ok(exported.csv.includes("is_backtest"));
  assert.ok(exported.csv.charCodeAt(0) === 0xfeff); // Excel-friendly BOM
});
