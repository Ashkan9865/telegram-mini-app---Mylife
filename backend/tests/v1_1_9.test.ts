import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker from "../src/index.ts";

/** V1.1.9 tests: emotion journal structure, insights, temporal direction, privacy. */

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

import { EMOTION_CATALOG } from "../src/lib/emotionJournal.ts";

test("emotion catalog: fixed order, neutral group keys only", () => {
  assert.deepEqual(
    EMOTION_CATALOG.map((c) => c.name),
    [
      "شادی", "رضایت", "آرامش", "امید", "هیجان", "قدردانی",
      "غم", "اضطراب", "خشم", "ترس", "کلافگی", "ناامیدی",
      "خستگی", "بی‌حوصلگی", "بی‌انگیزگی", "فرسودگی", "بی‌حسی",
      "تنهایی", "حس تعلق", "حس ارتباط", "حس طرد", "اضطراب اجتماعی",
      "سردرگمی", "وضوح ذهنی", "کنجکاوی", "تمرکز", "نشخوار فکری",
    ]
  );
  assert.deepEqual(
    [...new Set(EMOTION_CATALOG.map((c) => c.group))],
    ["g1", "g2", "g3", "g4", "g5"]
  );
  assert.deepEqual(EMOTION_CATALOG.map((c) => c.order), EMOTION_CATALOG.map((_, i) => i));
});

test("emotion journal: structured multi-emotion, custom, detailed, reflection", async () => {
  const env = makeEnv();
  const empty = await api(env, "POST", "/api/emotion-journal", {});
  assert.equal(empty.status, 400);
  const badIntensity = await api(env, "POST", "/api/emotion-journal", {
    emotions: [{ name: "شادی", intensity: 0 }],
  });
  assert.equal(badIntensity.status, 400);
  const badIntensity11 = await api(env, "POST", "/api/emotion-journal", {
    emotions: [{ name: "شادی", intensity: 11 }],
  });
  assert.equal(badIntensity11.status, 400);

  // Two entries the same day; independent intensities; a custom emotion;
  // a wrong client group is canonicalized back to the catalog order key.
  const morning = await api(env, "POST", "/api/emotion-journal", {
    mood_score: 3,
    timestamp: "2026-12-20T05:30:00.000Z",
    emotions: [
      { name: "اضطراب", group: "g1", intensity: 7 },
      { name: "امید", intensity: 4 },
      { name: "دلتنگی برای خانه", intensity: 6 },
      { name: "آرامش" },
    ],
  });
  assert.equal(morning.status, 201, JSON.stringify(morning.json));
  const detailed = await api(env, "POST", "/api/emotion-journal", {
    entry_kind: "detailed",
    timestamp: "2026-12-20T15:30:00.000Z",
    emotions: [{ name: "خستگی", intensity: 8 }],
    triggers: ["کم‌خوابی", "جلسه طولانی"],
    behaviors: ["پیاده‌روی"],
    needs: ["استراحت"],
    context: "بعد از دانشگاه",
    thoughts: {
      thought: "نمی‌رسم همه کارها را تمام کنم",
      before: "جلسه طولانی شد",
      fact_or_assumption: "assumption",
      unmet_expectation: "انتظار داشتم زودتر تمام شود",
      alternative: "بخشی از کارها به فردا می‌ماند",
    },
    body: "متن آزاد",
  });
  assert.equal(detailed.status, 201, JSON.stringify(detailed.json));
  const reflection = await api(env, "POST", "/api/emotion-journal", {
    entry_kind: "reflection",
    timestamp: "2026-12-20T18:00:00.000Z",
    thoughts: {
      reflection: {
        biggest_effect: "جلسه طولانی",
        helped: "پیاده‌روی",
        next_time: "استراحت کوتاه وسط روز",
        carry_tomorrow: "شروع با مهم‌ترین کار",
      },
    },
  });
  assert.equal(reflection.status, 201, JSON.stringify(reflection.json));

  const list = await api(env, "GET", "/api/emotion-journal?limit=10");
  assert.equal(list.json.items.length, 3);
  const m = list.json.items.find((x: any) => x.id === morning.json.id);
  assert.equal(m.local_date, "2026-12-20");
  const anxiety = m.emotions.find((e: any) => e.name === "اضطراب");
  assert.equal(anxiety.group, "g2"); // canonicalized, client g1 ignored
  assert.equal(anxiety.intensity, 7);
  const calm = m.emotions.find((e: any) => e.name === "آرامش");
  assert.equal(calm.intensity, null); // unrecorded, never zero
  const custom = m.emotions.find((e: any) => e.name === "دلتنگی برای خانه");
  assert.equal(custom.group, "custom");
  assert.equal(custom.order, null);
  assert.deepEqual(m.emotion_tags.sort(), m.emotions.map((e: any) => e.name).sort());
  const d = list.json.items.find((x: any) => x.id === detailed.json.id);
  assert.deepEqual(d.triggers, ["کم‌خوابی", "جلسه طولانی"]);
  assert.equal(d.thoughts.fact_or_assumption, "assumption");
  const r = list.json.items.find((x: any) => x.id === reflection.json.id);
  assert.equal(r.entry_kind, "reflection");
  assert.equal(r.thoughts.reflection.helped, "پیاده‌روی");
  // Raw json columns are not exposed.
  assert.equal("emotions_json" in m, false);
});

test("emotion journal: legacy payload and legacy rows map with intensity null", async () => {
  const env = makeEnv();
  const legacy = await api(env, "POST", "/api/emotion-journal", {
    mood_score: 2, emotion_tags: ["خسته", "کلافه", "پرانرژی"], body: "روز سنگینی بود",
    timestamp: "2026-12-19T10:00:00.000Z",
  });
  assert.equal(legacy.status, 201, JSON.stringify(legacy.json));
  // A pre-V1.1.9 row: only legacy columns filled.
  env.DB.sqlite.prepare(
    "INSERT INTO emotion_journal_entries (local_date,timestamp,mood_score,emotion_tags_json,body,created_at,updated_at) VALUES (?,?,?,?,?,?,?)"
  ).run("2026-12-18", "2026-12-18T10:00:00.000Z", 4, JSON.stringify(["آرام", "شکرگزار"]), "", "2026-12-18", "2026-12-18");

  const list = await api(env, "GET", "/api/emotion-journal?limit=10");
  const fromTags = list.json.items.find((x: any) => x.id === legacy.json.id);
  assert.deepEqual(
    fromTags.emotions.map((e: any) => [e.name, e.intensity]),
    [["کلافگی", null], ["خستگی", null], ["پرانرژی", null]]
  );
  const old = list.json.items.find((x: any) => x.local_date === "2026-12-18");
  assert.deepEqual(old.emotions.map((e: any) => e.name), ["آرامش", "قدردانی"]);
  assert.ok(old.emotions.every((e: any) => e.intensity === null));
  assert.equal(old.entry_kind, "quick");
  assert.deepEqual(old.triggers, []);
});

test("emotion journal: edit/delete/restore and history filters", async () => {
  const env = makeEnv();
  const a = await api(env, "POST", "/api/emotion-journal", {
    timestamp: "2026-12-15T06:00:00.000Z", mood_score: 3,
    emotions: [{ name: "اضطراب", intensity: 8 }], triggers: ["امتحان"],
    entry_kind: "detailed",
  });
  const b = await api(env, "POST", "/api/emotion-journal", {
    timestamp: "2026-12-16T06:00:00.000Z", mood_score: 4,
    emotions: [{ name: "شادی", intensity: 5 }],
  });
  assert.equal(a.status, 201); assert.equal(b.status, 201);

  const byEmotion = await api(env, "GET", "/api/emotion-journal?emotion=" + encodeURIComponent("اضطراب"));
  assert.deepEqual(byEmotion.json.items.map((x: any) => x.id), [a.json.id]);
  const byTrigger = await api(env, "GET", "/api/emotion-journal?trigger=" + encodeURIComponent("امتحان"));
  assert.deepEqual(byTrigger.json.items.map((x: any) => x.id), [a.json.id]);
  const byRange = await api(env, "GET", "/api/emotion-journal?from=2026-12-16&to=2026-12-16");
  assert.deepEqual(byRange.json.items.map((x: any) => x.id), [b.json.id]);
  const byIntensity = await api(env, "GET", "/api/emotion-journal?min_intensity=6");
  assert.deepEqual(byIntensity.json.items.map((x: any) => x.id), [a.json.id]);
  const byKind = await api(env, "GET", "/api/emotion-journal?entry_kind=detailed");
  assert.deepEqual(byKind.json.items.map((x: any) => x.id), [a.json.id]);
  const badFilter = await api(env, "GET", "/api/emotion-journal?min_intensity=0");
  assert.equal(badFilter.status, 400);
  const badRange = await api(env, "GET", "/api/emotion-journal?from=2026-12-16&to=2026-12-15");
  assert.equal(badRange.status, 400);

  // Clearing everything is rejected; partial edit keeps the rest.
  const cleared = await api(env, "PATCH", `/api/emotion-journal/${a.json.id}`, {
    mood_score: null, emotions: [], triggers: [],
  });
  assert.equal(cleared.status, 400);
  const edited = await api(env, "PATCH", `/api/emotion-journal/${a.json.id}`, {
    emotions: [{ name: "اضطراب", intensity: 3 }, { name: "تمرکز", intensity: 6 }],
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  const after = await api(env, "GET", "/api/emotion-journal?limit=10");
  const row = after.json.items.find((x: any) => x.id === a.json.id);
  assert.equal(row.mood_score, 3);
  assert.deepEqual(row.triggers, ["امتحان"]);
  assert.equal(row.emotions.find((e: any) => e.name === "اضطراب").intensity, 3);

  const del = await api(env, "DELETE", `/api/emotion-journal/${b.json.id}`);
  assert.equal(del.status, 200);
  assert.equal((await api(env, "GET", "/api/emotion-journal")).json.items.length, 1);
  const restored = await api(env, "POST", `/api/restore/emotion/${b.json.id}`);
  assert.equal(restored.status, 200);
  assert.equal((await api(env, "GET", "/api/emotion-journal")).json.items.length, 2);
});

test("emotion insights: metrics, trends, recovery, privacy, neutral wording", async () => {
  const env = makeEnv();
  env.DB.sqlite.prepare(
    "INSERT INTO trades (id,symbol,side,entry_at,entry_local_date,entry_price,margin_usdt,order_value_usdt,qty,created_at,updated_at) VALUES (1,'BTCUSDT','LONG','2026-12-10T10:00:00.000Z','2026-12-10',100,10,10,0.1,'2026-12-10','2026-12-10')"
  ).run();
  for (let i = 0; i < 8; i++) {
    const day = 10 + i;
    const date = `2026-12-${day}`;
    const mood = 1 + Math.round((i * 4) / 7);
    const morning = await api(env, "POST", "/api/emotion-journal", {
      timestamp: `${date}T05:30:00.000Z`, mood_score: mood,
      emotions: [
        { name: "اضطراب", intensity: 9 - i },
        { name: "شادی", intensity: 2 + i },
      ],
      triggers: i % 2 === 0 ? ["کار"] : ["خواب کم"],
      behaviors: ["پیاده‌روی"],
      body: i === 0 ? "متن حساس آزمایشی" : "",
      thoughts: i === 0 ? { thought: "فکر حساس آزمایشی" } : undefined,
    });
    assert.equal(morning.status, 201, JSON.stringify(morning.json));
    const evening = await api(env, "POST", "/api/emotion-journal", {
      timestamp: `${date}T15:30:00.000Z`,
      mood_score: Math.min(5, mood + (i >= 4 ? 1 : 0)),
      emotions: [
        { name: "اضطراب", intensity: Math.max(1, 5 - i) },
        { name: "شادی", intensity: 3 },
      ],
    });
    assert.equal(evening.status, 201, JSON.stringify(evening.json));
    // Cross-journal rows, temporally ordered around the entries.
    env.DB.sqlite.prepare(
      "INSERT INTO sleep_logs (pair_id,type,timestamp,local_date,duration_minutes,quality_overall_score,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)"
    ).run(`s${i}`, "post_sleep", `${date}T03:30:00.000Z`, date, 360 + i * 20, 3 + i, date, date);
    env.DB.sqlite.prepare(
      "INSERT INTO sleep_logs (pair_id,type,timestamp,local_date,stress_score,created_at,updated_at) VALUES (?,?,?,?,?,?,?)"
    ).run(`s${i}`, "pre_sleep", `2026-12-${day - 1}T19:30:00.000Z`, `2026-12-${day - 1}`, 8 - i, date, date);
    env.DB.sqlite.prepare(
      "INSERT INTO meal_logs (pair_id,type,timestamp,local_date,hunger_score,created_at,updated_at) VALUES (?,?,?,?,?,?,?)"
    ).run(`m${i}`, "pre_meal", `${date}T07:30:00.000Z`, date, 9 - i, date, date);
    env.DB.sqlite.prepare(
      "INSERT INTO meal_logs (pair_id,type,timestamp,local_date,distraction_score,created_at,updated_at) VALUES (?,?,?,?,?,?,?)"
    ).run(`m${i}`, "post_meal", `${date}T08:00:00.000Z`, date, 8 - i, date, date);
    env.DB.sqlite.prepare(
      "INSERT INTO trade_checkins (trade_id,phase,timestamp,local_date,rule_adherence,created_at,updated_at) VALUES (1,'pre_trade',?,?,?,?,?)"
    ).run(`${date}T10:00:00.000Z`, date, mood, date, date);
    env.DB.sqlite.prepare(
      "INSERT INTO finance_logs (timestamp,local_date,kind,currency,category,amount_minor,created_at,updated_at) VALUES (?,?, 'expense','IRT','خرج',?,?,?)"
    ).run(`${date}T12:00:00.000Z`, date, 100000 * (i + 1), date, date);
    env.DB.sqlite.prepare(
      "INSERT INTO activity_logs (local_date,timestamp,title,duration_minutes,created_at) VALUES (?,?, 'پیاده‌روی',?,?)"
    ).run(date, `${date}T13:00:00.000Z`, 20 + i * 10, date);
    env.DB.sqlite.prepare(
      "INSERT INTO workout_sessions (local_date,check_in_time,check_out_time,created_at,updated_at) VALUES (?,?,?,?,?)"
    ).run(date, `${date}T14:00:00.000Z`, new Date(Date.parse(`${date}T14:00:00.000Z`) + (30 + i * 5) * 60000).toISOString(), date, date);
  }
  // Legacy entry without intensity inside the range.
  env.DB.sqlite.prepare(
    "INSERT INTO emotion_journal_entries (local_date,timestamp,mood_score,emotion_tags_json,body,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)"
  ).run("2026-12-12", "2026-12-12T09:00:00.000Z", JSON.stringify(["خسته"]), "بدنه حساس دیگر", "2026-12-12", "2026-12-12");

  const ins = await api(env, "GET", "/api/emotion-journal/insights?from=2026-12-10&to=2026-12-17");
  assert.equal(ins.status, 200, JSON.stringify(ins.json).slice(0, 400));
  assert.equal(ins.json.version, "1.1.9");
  assert.equal(ins.json.summary.entries, 17);
  assert.equal(ins.json.summary.days_with_entries, 8);
  assert.equal(ins.json.summary.variability.n_days, 8);
  assert.equal(ins.json.summary.variability.enough, true);
  assert.ok(ins.json.summary.variability.daily_mood_stddev > 0);

  const anxiety = ins.json.emotions.find((e: any) => e.name === "اضطراب");
  assert.equal(anxiety.count, 16);
  assert.equal(anxiety.intensity.n, 16);
  assert.equal(anxiety.intensity.avg, 3.9);
  const fatigue = ins.json.emotions.find((e: any) => e.name === "خستگی");
  assert.equal(fatigue.count, 1);
  assert.equal(fatigue.intensity.avg, null); // unrecorded is not zero
  assert.equal(fatigue.intensity.n, 0);
  assert.equal(ins.json.triggers.find((t: any) => t.name === "کار").count, 4);
  assert.equal(ins.json.behaviors.find((t: any) => t.name === "پیاده‌روی").count, 8);
  assert.equal(ins.json.time_of_day.find((b: any) => b.key === "morning").entries, 8);
  assert.equal(ins.json.time_of_day.find((b: any) => b.key === "evening").entries, 8);
  assert.equal(ins.json.trends.daily.length, 8);
  assert.ok(ins.json.trends.weekly.length >= 2);
  assert.deepEqual(ins.json.trends.monthly.map((m: any) => m.jalali_month), [9]);
  assert.ok(ins.json.emotion_trends.some((t: any) => t.name === "اضطراب"));
  // Recovery episodes exist but are below the n>=5 honesty bar.
  assert.ok(ins.json.recovery.episodes >= 2);
  assert.equal(ins.json.recovery.enough, false);
  assert.equal(ins.json.activity_recovery.enough, false);

  const pattern = (key: string) => ins.json.patterns.find((p: any) => p.key === key);
  assert.equal(pattern("sleep_duration_mood_day").n, 8);
  assert.ok(pattern("sleep_duration_mood_day").r > 0.9);
  assert.ok(pattern("anxiety_before_meal_hunger").r > 0.9);
  assert.ok(pattern("anxiety_before_meal_distraction").r > 0.9);
  assert.ok(pattern("evening_stress_eating_next_day").r > 0.9);
  assert.ok(pattern("mood_before_trade_rule").r > 0.9);
  assert.ok(pattern("mood_before_spending").r > 0.8);
  assert.equal(pattern("activity_mood_change_day").n, 8);
  assert.equal(pattern("workout_mood_next_morning").n, 7); // last day has no next morning in data
  assert.deepEqual(pattern("sleep_duration_mood_day").range, { from: "2026-12-10", to: "2026-12-17" });
  assert.ok(ins.json.insights.length >= 1);
  assert.ok(ins.json.note.includes("نه علت"));

  // Privacy + neutral wording: no sensitive text, no valence labels.
  const payload = JSON.stringify(ins.json);
  assert.equal(payload.includes("متن حساس"), false);
  assert.equal(payload.includes("فکر حساس"), false);
  assert.equal(payload.includes("بدنه حساس"), false);
  assert.equal(payload.includes("مثبت"), false);
  assert.equal(payload.includes("منفی"), false);
});

test("emotion insights: temporal direction and insufficient data are honest", async () => {
  const env = makeEnv();
  // Anxiety recorded only AFTER each meal must never pair with that meal;
  // mood recorded only the day BEFORE each sleep date must not pair either.
  for (let i = 0; i < 6; i++) {
    const day = 10 + i;
    const date = `2026-12-${day}`;
    env.DB.sqlite.prepare(
      "INSERT INTO meal_logs (pair_id,type,timestamp,local_date,hunger_score,created_at,updated_at) VALUES (?,?,?,?,?,?,?)"
    ).run(`x${i}`, "pre_meal", `${date}T07:30:00.000Z`, date, 5 + i, date, date);
    const after = await api(env, "POST", "/api/emotion-journal", {
      timestamp: `${date}T16:00:00.000Z`, mood_score: 3,
      emotions: [{ name: "اضطراب", intensity: 9 - i }],
    });
    assert.equal(after.status, 201);
    env.DB.sqlite.prepare(
      "INSERT INTO sleep_logs (pair_id,type,timestamp,local_date,duration_minutes,created_at,updated_at) VALUES (?,?,?,?,?,?,?)"
    ).run(`y${i}`, "post_sleep", `2026-12-${day + 1}T03:30:00.000Z`, `2026-12-${day + 1}`, 400 + i * 10, date, date);
  }
  const ins = await api(env, "GET", "/api/emotion-journal/insights?from=2026-12-10&to=2026-12-15");
  assert.equal(ins.status, 200, JSON.stringify(ins.json).slice(0, 300));
  const hunger = ins.json.patterns.find((p: any) => p.key === "anxiety_before_meal_hunger");
  // 16:00Z is 15.5h before the next day's 07:30Z meal, outside the 12h
  // pairing window, so no pair may form at all.
  assert.equal(hunger.n, 0);
  assert.equal(hunger.enough, false);
  assert.equal(hunger.r, null);
  const sleepMood = ins.json.patterns.find((p: any) => p.key === "sleep_duration_mood_day");
  // Night ending D pairs with mood of D (recorded that afternoon): 5 pairs
  // in range, but mood is constant so no correlation number is claimed.
  assert.equal(sleepMood.n, 5);
  assert.equal(sleepMood.r, null);
  assert.equal(sleepMood.enough, false);

  const small = makeEnv();
  await api(small, "POST", "/api/emotion-journal", {
    timestamp: "2026-12-20T06:00:00.000Z", mood_score: 3,
    emotions: [{ name: "شادی", intensity: 6 }],
  });
  const smallIns = await api(small, "GET", "/api/emotion-journal/insights?from=2026-12-20&to=2026-12-20");
  assert.equal(smallIns.json.enough_data, false);
  assert.ok(smallIns.json.patterns.every((p: any) => p.enough === false && p.r === null));
  assert.equal(smallIns.json.summary.variability.enough, false);
  const bad = await api(small, "GET", "/api/emotion-journal/insights?from=2026-12-21&to=2026-12-20");
  assert.equal(bad.status, 400);
});

test("migration 0013: applies on a pre-journal table, preserves legacy rows, schema parity", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE emotion_journal_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT, local_date TEXT NOT NULL,
    timestamp TEXT NOT NULL, mood_score INTEGER,
    emotion_tags_json TEXT NOT NULL DEFAULT '[]', body TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT)`);
  db.prepare(
    "INSERT INTO emotion_journal_entries (local_date,timestamp,mood_score,emotion_tags_json,body,created_at,updated_at) VALUES ('2026-12-18','2026-12-18T10:00:00.000Z',4,'[\"آرام\"]','متن','2026-12-18','2026-12-18')"
  ).run();
  const migration = readFileSync(
    new URL("../migrations/0013_v1_1_9_emotion_journal.sql", import.meta.url), "utf8"
  );
  db.exec(migration);
  const row = db.prepare("SELECT * FROM emotion_journal_entries").get() as Record<string, unknown>;
  assert.equal(row.mood_score, 4);
  assert.equal(row.body, "متن");
  assert.equal(row.emotions_json, "[]");
  assert.equal(row.thoughts_json, "{}");
  assert.equal(row.entry_kind, "quick");
  const ledger = db.prepare("SELECT id FROM schema_migrations WHERE id='0013_v1_1_9_emotion_journal'").get();
  assert.ok(ledger);
  const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
  const migCols = [...migration.matchAll(/ADD COLUMN (\w+)/g)].map((m) => m[1]);
  assert.deepEqual(migCols, [
    "emotions_json", "triggers_json", "behaviors_json", "needs_json",
    "thoughts_json", "context", "entry_kind",
  ]);
  for (const col of migCols) assert.ok(schema.includes(col!), `schema.sql missing ${col}`);
});
