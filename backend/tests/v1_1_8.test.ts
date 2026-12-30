import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker from "../src/index.ts";

/** V1.1.8 tests: sleep journal fields, derivations, analytics, direction. */

type Bind = string | number | null;
function normalizeBinds(args: unknown[]): Bind[] {
  return args.map((a) => {
    if (a === undefined || a === null) return null;
    if (typeof a === "boolean") return a ? 1 : 0;
    if (typeof a === "number" || typeof a === "string") return a;
    return String(a);
  });
}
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
    return new FakeStatement(this.db, this.sql, normalizeBinds(args));
  }
  runSync() {
    const info = this.db.prepare(this.sql).run(...this.binds);
    return {
      success: true,
      meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) },
      results: [],
    };
  }
  async run() {
    return this.runSync();
  }
  async first<T = Record<string, unknown>>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...this.binds) as T) ?? null;
  }
  async all<T = Record<string, unknown>>() {
    return {
      success: true,
      meta: { changes: 0, last_row_id: 0 },
      results: this.db.prepare(this.sql).all(...this.binds) as T[],
    };
  }
}
class FakeD1 {
  readonly sqlite = new DatabaseSync(":memory:");
  prepare(sql: string) {
    return new FakeStatement(this.sqlite, sql);
  }
  async batch(statements: FakeStatement[]) {
    this.sqlite.exec("BEGIN");
    try {
      const results = statements.map((s) => s.runSync());
      this.sqlite.exec("COMMIT");
      return results;
    } catch (err) {
      this.sqlite.exec("ROLLBACK");
      throw err;
    }
  }
}
const SCHEMA = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
function makeEnv() {
  const DB = new FakeD1();
  DB.sqlite.exec(SCHEMA);
  return {
    DB,
    ALLOWED_ORIGIN: "https://example.pages.dev",
    TIMEZONE: "Asia/Tehran",
    BOT_TOKEN: "123456:TEST_BOT_TOKEN",
    ALLOWED_TELEGRAM_USER_ID: "987654321",
    BOT_WEBHOOK_SECRET: "test-secret",
    GDRIVE_WEBHOOK_URL: "",
    GDRIVE_BACKUP_SECRET: "x",
  } as never as { DB: FakeD1 } & Record<string, unknown>;
}
async function signInitData(): Promise<string> {
  const enc = new TextEncoder();
  const params: Record<string, string> = {
    auth_date: String(Math.floor(Date.now() / 1000) - 30),
    user: JSON.stringify({ id: 987654321, first_name: "Ashkan" }),
  };
  const dataCheckString = Object.entries(params)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const key1 = await crypto.subtle.importKey(
    "raw",
    enc.encode("WebAppData"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const secret = await crypto.subtle.sign("HMAC", key1, enc.encode("123456:TEST_BOT_TOKEN"));
  const key2 = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key2, enc.encode(dataCheckString));
  const hash = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const sp = new URLSearchParams(params);
  sp.set("hash", hash);
  return sp.toString();
}
async function api(
  env: ReturnType<typeof makeEnv>,
  method: string,
  path: string,
  body?: unknown
) {
  const req = new Request(`https://api.test${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Telegram-Init-Data": await signInitData(),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await worker.fetch(req, env as never, { waitUntil() {} } as never);
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}


test("sleep journal: cross-midnight timestamps derive TST/TIB/latency, factors + morning stored", async () => {
  const env = makeEnv();
  const pre = await api(env, "POST", "/api/sleep", {
    type: "pre_sleep", pair_id: "night-1",
    timestamp: "2026-12-20T19:30:00.000Z", // 23:00 Tehran
    energy_level: 2, stress_level: 4,
    bedtime_at: "2026-12-20T19:30:00.000Z",
    caffeine_mg: 120, caffeine_last_at: "2026-12-20T12:30:00.000Z",
    alcohol_units: 0, exercise_minutes: 45, exercise_last_at: "2026-12-20T14:30:00.000Z",
    nap_minutes_daytime: 0, stress_score: 7, evening_mood_score: 5,
    screen_minutes_before_bed: 40, last_meal_at: "2026-12-20T16:30:00.000Z",
    medication_status: "taken", medications: ["منیزیم"],
    environment_noise: "quiet", environment_light: "dark", environment_temperature: "comfortable",
    factors_note: "اتاق خنک بود",
    // post-only field on pre must be nulled, not stored
    quality_overall_score: 9,
  });
  assert.equal(pre.status, 201, JSON.stringify(pre.json));

  const post = await api(env, "POST", "/api/sleep", {
    type: "post_sleep", pair_id: "night-1",
    timestamp: "2026-12-21T03:45:00.000Z", // 07:15 Tehran
    quality_score: 4, energy_level: 3,
    sleep_onset_at: "2026-12-20T20:00:00.000Z", // 23:30, latency 30
    wake_at: "2026-12-21T03:30:00.000Z", // 07:00
    out_of_bed_at: "2026-12-21T03:45:00.000Z",
    awakenings: [{ time: "03:10", duration_minutes: 15, note: "" }],
    quality_overall_score: 8, quality_satisfaction_score: 7,
    restfulness_score: 8, morning_energy_score: 7,
    morning_sleepiness_score: 3, physical_fatigue_score: 4,
    mental_fatigue_score: 5, concentration_score: 7,
    morning_mood_score: 8, motivation_score: 6,
  });
  assert.equal(post.status, 201, JSON.stringify(post.json));
  // Sleep period 23:30->07:00 = 450, minus WASO 15 => TST 435.
  assert.equal(post.json.duration_minutes, 435);
  assert.equal(post.json.session.tst_minutes, 435);
  assert.equal(post.json.session.tst_source, "timestamps");
  assert.equal(post.json.session.latency_minutes, 30);
  assert.equal(post.json.session.tib_minutes, 495); // 23:00->07:15
  assert.equal(post.json.session.efficiency_pct, 87.9);
  assert.equal(post.json.session.awakenings_count, 1);
  assert.equal(post.json.session.awakenings_total_minutes, 15);
  assert.equal(post.json.session.bedtime_clock, "23:00");
  assert.equal(post.json.session.wake_clock, "07:00");

  const list = await api(env, "GET", "/api/sleep?limit=10");
  const preRow = list.json.items.find((x: any) => x.id === pre.json.id);
  const postRow = list.json.items.find((x: any) => x.id === post.json.id);
  assert.equal(preRow.caffeine_before, true); // legacy bool synced
  assert.equal(preRow.screen_before, true);
  assert.equal(preRow.quality_overall_score, null); // post-only nulled on pre
  assert.deepEqual(preRow.medications, ["منیزیم"]);
  assert.equal(postRow.quality_overall_score, 8);
  assert.equal(postRow.quality_score, 4); // legacy 1-5 preserved
  assert.equal(postRow.awakenings_count, 1);
  assert.equal(postRow.awakenings_total_minutes, 15);
  assert.equal(postRow.efficiency_pct, 87.9);
  assert.equal(postRow.sleep_timezone, "Asia/Tehran");
});

test("sleep journal: missing is never zero; explicit zero is recorded", async () => {
  const env = makeEnv();
  const bare = await api(env, "POST", "/api/sleep", {
    type: "post_sleep", pair_id: "bare", timestamp: "2026-12-21T04:00:00.000Z",
    quality_overall_score: 6,
  });
  assert.equal(bare.status, 201, JSON.stringify(bare.json));
  assert.equal(bare.json.duration_minutes, null);
  assert.equal(bare.json.session.tst_minutes, null);
  assert.equal(bare.json.session.efficiency_pct, null);
  assert.equal(bare.json.session.awakenings_count, null);
  assert.equal(bare.json.session.awakenings_total_minutes, null);

  const a = await api(env, "GET", "/api/sleep/analytics?from=2026-12-21&to=2026-12-21");
  assert.equal(a.status, 200, JSON.stringify(a.json));
  assert.equal(a.json.summary.tst_minutes.avg, null);
  assert.equal(a.json.summary.tst_minutes.n, 0);
  assert.equal(a.json.summary.quality_overall.avg, 6);
  assert.equal(a.json.debt.total_debt_minutes, null);
  assert.equal(a.json.enough_data, false);
  assert.ok(a.json.patterns.every((p: any) => p.enough === false));

  // Explicit wake_count 0 + onset/wake => TST derives with WASO 0.
  const zero = await api(env, "POST", "/api/sleep", {
    type: "post_sleep", pair_id: "zero", timestamp: "2026-12-22T03:30:00.000Z",
    bedtime_at: "2026-12-21T19:30:00.000Z",
    sleep_onset_at: "2026-12-21T20:00:00.000Z",
    wake_at: "2026-12-22T03:30:00.000Z",
    wake_count: 0, caffeine_mg: 0,
  });
  assert.equal(zero.status, 201, JSON.stringify(zero.json));
  assert.equal(zero.json.session.tst_minutes, 450);
  assert.equal(zero.json.session.waso_minutes, 0);
  assert.equal(zero.json.session.factors.caffeine_mg, 0);
});

test("sleep journal: validation rejects bad order and out-of-range 1-10", async () => {
  const env = makeEnv();
  const badOrder = await api(env, "POST", "/api/sleep", {
    type: "post_sleep", timestamp: "2026-12-21T04:00:00.000Z",
    bedtime_at: "2026-12-20T20:00:00.000Z",
    sleep_onset_at: "2026-12-20T19:00:00.000Z",
  });
  assert.equal(badOrder.status, 400);
  const badScore = await api(env, "POST", "/api/sleep", {
    type: "post_sleep", quality_overall_score: 11,
  });
  assert.equal(badScore.status, 400);
  const zeroScore = await api(env, "POST", "/api/sleep", {
    type: "post_sleep", morning_energy_score: 0,
  });
  assert.equal(zeroScore.status, 400);
  const badEnv = await api(env, "POST", "/api/sleep", {
    type: "pre_sleep", environment_noise: "loud",
  });
  assert.equal(badEnv.status, 400);
});

test("sleep journal: PATCH edits and clears journal fields, re-derives metrics", async () => {
  const env = makeEnv();
  const post = await api(env, "POST", "/api/sleep", {
    type: "post_sleep", pair_id: "edit-1", timestamp: "2026-12-21T03:30:00.000Z",
    bedtime_at: "2026-12-20T19:30:00.000Z",
    sleep_onset_at: "2026-12-20T20:00:00.000Z",
    wake_at: "2026-12-21T03:30:00.000Z", wake_count: 0,
    quality_overall_score: 5, stress_score: 8,
  });
  assert.equal(post.status, 201, JSON.stringify(post.json));
  const edited = await api(env, "PATCH", `/api/sleep/${post.json.id}`, {
    quality_overall_score: 9,
    stress_score: null,
    wake_at: "2026-12-21T04:30:00.000Z",
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  assert.equal(edited.json.duration_minutes, 510); // 23:30 -> 08:00 Tehran
  const list = await api(env, "GET", "/api/sleep?limit=5");
  const row = list.json.items.find((x: any) => x.id === post.json.id);
  assert.equal(row.quality_overall_score, 9);
  assert.equal(row.stress_score, null);
  assert.equal(row.duration_minutes, 510);
});

test("sleep analytics: averages, distribution, trends, baseline, patterns with n and range", async () => {
  const env = makeEnv();
  // 10 consecutive nights ending 2026-12-28 (wake dates 19..28).
  for (let i = 0; i < 10; i++) {
    const wakeDay = 19 + i;
    const bedDay = wakeDay - 1;
    const tst = 360 + i * 15; // 360..495
    const onsetMin = 20 * 60; // 23:30 Tehran = 20:00Z
    const wakeMs = Date.UTC(2026, 11, bedDay, 20, 0) + tst * 60000;
    void onsetMin;
    const pre = await api(env, "POST", "/api/sleep", {
      type: "pre_sleep", pair_id: `n${i}`,
      timestamp: `2026-12-${String(bedDay).padStart(2, "0")}T19:30:00.000Z`,
      bedtime_at: `2026-12-${String(bedDay).padStart(2, "0")}T19:30:00.000Z`,
      stress_score: 10 - i, caffeine_mg: 200 - i * 20,
      caffeine_last_at: `2026-12-${String(bedDay).padStart(2, "0")}T${String(8 + i).padStart(2, "0")}:30:00.000Z`,
      environment_noise: i % 2 ? "quiet" : "noisy",
    });
    assert.equal(pre.status, 201, JSON.stringify(pre.json));
    const post = await api(env, "POST", "/api/sleep", {
      type: "post_sleep", pair_id: `n${i}`,
      timestamp: new Date(wakeMs).toISOString(),
      sleep_onset_at: `2026-12-${String(bedDay).padStart(2, "0")}T20:00:00.000Z`,
      wake_at: new Date(wakeMs).toISOString(),
      wake_count: 0,
      quality_overall_score: 3 + Math.min(7, i),
      morning_energy_score: 3 + Math.min(7, i),
    });
    assert.equal(post.status, 201, JSON.stringify(post.json));
    // Same-day emotion + meal (after the night) for cross patterns.
    env.DB.sqlite.prepare(
      "INSERT INTO emotion_journal_entries (local_date,timestamp,mood_score,emotion_tags_json,body,created_at,updated_at) VALUES (?,?,?,'[]','',?,?)"
    ).run(`2026-12-${wakeDay}`, `2026-12-${wakeDay}T10:00:00.000Z`, 1 + (i % 5), "2026-12-01", "2026-12-01");
  }
  const a = await api(env, "GET", "/api/sleep/analytics?from=2026-12-19&to=2026-12-28&baseline_days=7");
  assert.equal(a.status, 200, JSON.stringify(a.json).slice(0, 500));
  assert.equal(a.json.nights_complete, 10);
  assert.equal(a.json.enough_data, true);
  assert.equal(a.json.summary.tst_minutes.n, 10);
  assert.equal(a.json.summary.tst_minutes.avg, 428); // mean 360..495 step15 = 427.5
  assert.equal(a.json.debt.target_minutes, 480);
  assert.equal(a.json.debt.nights_below_target, 8);
  assert.equal(a.json.distribution.tst.n, 10);
  assert.equal(a.json.trends.daily.length, 10);
  assert.ok(a.json.trends.weekly.length >= 2);
  // 19-21 Dec is Azar (9), 22-28 Dec is Dey (10): Jalali month buckets.
  assert.deepEqual(a.json.trends.monthly.map((m: any) => m.jalali_month), [9, 10]);
  assert.equal(a.json.sessions.length, 10);
  assert.equal(a.json.sessions[0].date, "2026-12-28"); // newest first
  const stressQ = a.json.patterns.find((p: any) => p.key === "stress_quality");
  assert.equal(stressQ.n, 10);
  assert.equal(stressQ.enough, true);
  assert.ok(stressQ.r < -0.9, `stress/quality r=${stressQ.r}`);
  assert.deepEqual(stressQ.range, { from: "2026-12-19", to: "2026-12-28" });
  const cross = a.json.patterns.find((p: any) => p.key === "tst_emotion_day");
  assert.equal(cross.n, 10);
  assert.ok(a.json.categorical.environment_noise.groups.length === 2);
  assert.ok(a.json.note.includes("نه علت"));
  // Baseline: recent 7 (22..28) vs 7 before (15..21) -> baseline has 3 nights.
  assert.equal(a.json.baseline.baseline_days, 7);
  assert.equal(a.json.baseline.tst_minutes.enough, true);
  assert.ok(a.json.baseline.tst_minutes.delta > 0);
  // Date filter narrows sessions.
  const narrow = await api(env, "GET", "/api/sleep/analytics?from=2026-12-25&to=2026-12-28");
  assert.equal(narrow.json.nights_complete, 4);
  const bad = await api(env, "GET", "/api/sleep/analytics?from=2026-12-28&to=2026-12-19");
  assert.equal(bad.status, 400);
  // Legacy stats shape still works on the same math.
  const stats = await api(env, "GET", "/api/sleep/stats?days=30");
  assert.equal(stats.status, 200);
  assert.ok("avg_duration_minutes" in stats.json);
  assert.ok("regularity" in stats.json);
});

test("sleep journal: legacy-only payload still works end to end", async () => {
  const env = makeEnv();
  const pre = await api(env, "POST", "/api/sleep", {
    type: "pre_sleep", energy_level: 2, stress_level: 3,
    caffeine_before: true, screen_before: false, mood_tags: ["calm"],
  });
  assert.equal(pre.status, 201, JSON.stringify(pre.json));
  const post = await api(env, "POST", "/api/sleep", {
    type: "post_sleep", quality_score: 4, energy_level: 3, stress_level: 2,
  });
  assert.equal(post.status, 201, JSON.stringify(post.json));
  assert.equal(post.json.pair_id, pre.json.pair_id);
  const a = await api(env, "GET", "/api/sleep/analytics?days=7");
  assert.equal(a.json.summary.legacy_quality_1_5.avg, 4);
  assert.equal(a.json.summary.quality_overall.avg, null);
  assert.equal(a.json.summary.quality_overall.n, 0);
});

test("migration 0012: applies on a pre-journal table, preserves legacy rows, schema parity", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE sleep_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, pair_id TEXT NOT NULL, type TEXT NOT NULL,
    timestamp TEXT NOT NULL, local_date TEXT NOT NULL, energy_level INTEGER,
    stress_level INTEGER, quality_score INTEGER, duration_minutes INTEGER,
    wake_count INTEGER, caffeine_before INTEGER NOT NULL DEFAULT 0,
    screen_before INTEGER NOT NULL DEFAULT 0, mood_tags_json TEXT NOT NULL DEFAULT '[]',
    dream_text TEXT NOT NULL DEFAULT '', dream_mood TEXT NOT NULL DEFAULT '',
    awakenings_note TEXT NOT NULL DEFAULT '', sleep_kind TEXT NOT NULL DEFAULT 'night',
    started_at TEXT, ended_at TEXT, latency_minutes INTEGER, time_in_bed_minutes INTEGER,
    note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    deleted_at TEXT)`);
  db.prepare(
    "INSERT INTO sleep_logs (pair_id,type,timestamp,local_date,quality_score,duration_minutes,created_at,updated_at) VALUES ('p1','post_sleep','2026-12-20T04:00:00.000Z','2026-12-20',4,420,'2026-12-20','2026-12-20')"
  ).run();
  const migration = readFileSync(
    new URL("../migrations/0012_v1_1_8_sleep_journal.sql", import.meta.url), "utf8"
  );
  db.exec(migration);
  const row = db.prepare("SELECT * FROM sleep_logs WHERE pair_id='p1'").get() as Record<string, unknown>;
  assert.equal(row.quality_score, 4);
  assert.equal(row.duration_minutes, 420);
  assert.equal(row.quality_overall_score, null);
  assert.equal(row.bedtime_at, null);
  assert.equal(row.medications_json, "[]");
  const ledger = db.prepare("SELECT id FROM schema_migrations WHERE id='0012_v1_1_8_sleep_journal'").get();
  assert.ok(ledger);
  // Parity: every migration column exists in schema.sql's sleep_logs.
  const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
  const migCols = [...migration.matchAll(/ADD COLUMN (\w+)/g)].map((m) => m[1]);
  assert.ok(migCols.length >= 30);
  for (const col of migCols) assert.ok(schema.includes(col!), `schema.sql missing ${col}`);
});

test("food insights direction: sleep of morning D pairs with meals of day D", async () => {
  const env = makeEnv();
  // Isolated days 3 apart: only same-day pairing can produce pairs.
  for (let i = 0; i < 6; i++) {
    const d = new Date(Date.now() - (1 + i * 3) * 86400000); // start yesterday: fixed clock times must not be future
    const date = d.toISOString().slice(0, 10);
    const sleep = await api(env, "POST", "/api/sleep", {
      type: "post_sleep", pair_id: `fd${i}`,
      timestamp: `${date}T04:00:00.000Z`,
      duration_minutes: 360 + i * 30, quality_overall_score: 4 + i,
    });
    assert.equal(sleep.status, 201, JSON.stringify(sleep.json));
    const meal = await api(env, "POST", "/api/meals", {
      type: "pre_meal", meal_slot: "breakfast",
      timestamp: `${date}T06:00:00.000Z`, hunger_score: 9 - i,
    });
    assert.equal(meal.status, 201, JSON.stringify(meal.json));
  }
  const ins = await api(env, "GET", "/api/meals/insights?days=30");
  assert.equal(ins.status, 200, JSON.stringify(ins.json));
  assert.equal(ins.json.correlations.sleep_duration_hunger.n, 6);
  assert.equal(ins.json.correlations.sleep_duration_hunger.enough, true);
  assert.ok(ins.json.correlations.sleep_duration_hunger.r < -0.9);
});
