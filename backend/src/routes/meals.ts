import type { Env } from "../types.ts";
import { AppError, parseJsonSafe } from "../lib/errors.ts";
import { diffMinutes, nowIso, toLocalDate } from "../lib/time.ts";
import {
  createMealSchema,
  normalizeEatingReasons,
  normalizeMealFields,
  parseBody,
  parsePositiveIntId,
  updateMealSchema,
} from "../lib/validation.ts";
import { cursorClause, pageSlice, parsePageParams } from "../lib/pagination.ts";

export async function listMeals(request: Request, env: Env) {
  const { limit, beforeId } = parsePageParams(request, 30);
  const cursor = cursorClause("meal_logs", "timestamp", beforeId);
  const res = await env.DB.prepare(
    `SELECT * FROM meal_logs
     WHERE deleted_at IS NULL${cursor.sql}
     ORDER BY timestamp DESC, id DESC
     LIMIT ?`
  )
    .bind(...cursor.binds, limit + 1)
    .all<Record<string, unknown>>();

  const { items, ...meta } = pageSlice(res.results, limit);
  return {
    ok: true,
    items: items.map((r) => ({
      ...r,
      symptoms: parseJsonSafe<string[]>(r.symptoms_json as string, []),
      foods: parseJsonSafe<string[]>(r.foods_json as string, []),
      pre_emotions: parseJsonSafe<string[]>(r.pre_emotions_json as string, []),
      distraction_sources: parseJsonSafe<string[]>(r.distraction_sources_json as string, []),
      eating_reasons: normalizeEatingReasons(parseJsonSafe<string[]>(r.eating_reasons_json as string, []), r.eating_reason),
    })),
    ...meta,
  };
}

export async function createMeal(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, createMealSchema);
  const fields = normalizeMealFields(body);
  const now = nowIso();
  const ts = body.timestamp ?? now;
  const localDate = toLocalDate(ts, tz);

  let pairId = body.pair_id;
  let mealName = body.meal_name;
  let mealSlot = body.meal_slot;

  if (!pairId) {
    if (body.type === "post_meal") {
      // Auto-pair with latest unmatched pre_meal of the SAME meal slot within 3 hours
      // (slot 'other' matches any slot; a lunch pre must not pair with a dinner post)
      const lastPre = await env.DB.prepare(
        `SELECT m.pair_id, m.timestamp, m.meal_name, m.meal_slot
         FROM meal_logs m
         WHERE m.type = 'pre_meal'
           AND m.deleted_at IS NULL
           AND (? = 'other' OR m.meal_slot = ? OR m.meal_slot = 'other')
           AND NOT EXISTS (
             SELECT 1 FROM meal_logs p
             WHERE p.pair_id = m.pair_id AND p.type = 'post_meal' AND p.deleted_at IS NULL
           )
         ORDER BY m.timestamp DESC
         LIMIT 1`
      )
        .bind(mealSlot, mealSlot)
        .first<{ pair_id: string; timestamp: string; meal_name: string; meal_slot: string }>();

      if (lastPre) {
        const diff = diffMinutes(lastPre.timestamp, ts);
        if (diff !== null && diff >= 0 && diff <= 180) {
          pairId = lastPre.pair_id;
          if (!mealName) mealName = lastPre.meal_name;
          if (mealSlot === "other" && lastPre.meal_slot) {
            mealSlot = lastPre.meal_slot as typeof mealSlot;
          }
        }
      }
    }
    if (!pairId) {
      pairId = crypto.randomUUID();
    }
  }

  const res = await env.DB.prepare(
    `INSERT INTO meal_logs
      (pair_id, type, timestamp, local_date, meal_slot, meal_name, hunger_level, fullness_level,
       energy_level, quality_score, protein_g, carbs_g, fats_g, attention_level, distraction_level, satisfaction_level, intention, eating_speed, note, created_at, updated_at, symptoms_json,
       foods_json, portion_size, hunger_score, pre_emotions_json, eating_reason, eating_reasons_json, mindfulness_score, eating_pace,
       distraction_score, distraction_sources_json, body_awareness_score, satiety_state, enjoyment_score, post_mood, noticed_satiety)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      pairId,
      body.type,
      ts,
      localDate,
      mealSlot,
      mealName,
      fields.hunger_level,
      fields.fullness_level,
      fields.energy_level,
      fields.quality_score,
      fields.protein_g,
      fields.carbs_g,
      fields.fats_g,
      fields.attention_level,
      fields.distraction_level,
      fields.satisfaction_level,
      fields.intention,
      fields.eating_speed,
      fields.note,
      now,
      now,
      JSON.stringify(body.type === "post_meal" ? body.symptoms : []),
      JSON.stringify(body.foods), body.portion_size,
      body.type === "pre_meal" ? (body.hunger_score ?? null) : null,
      JSON.stringify(body.type === "pre_meal" ? body.pre_emotions : []),
      body.type === "pre_meal" ? (normalizeEatingReasons(body.eating_reasons, body.eating_reason)[0] ?? "") : "",
      JSON.stringify(body.type === "pre_meal" ? normalizeEatingReasons(body.eating_reasons, body.eating_reason) : []),
      body.type === "post_meal" ? (body.mindfulness_score ?? null) : null,
      body.type === "post_meal" ? body.eating_pace : "",
      body.type === "post_meal" ? (body.distraction_score ?? null) : null,
      JSON.stringify(body.type === "post_meal" ? body.distraction_sources : []),
      body.type === "post_meal" ? (body.body_awareness_score ?? null) : null,
      body.type === "post_meal" ? body.satiety_state : "",
      body.type === "post_meal" ? (body.enjoyment_score ?? null) : null,
      body.type === "post_meal" ? body.post_mood : "",
      body.type === "post_meal" ? body.noticed_satiety : ""
    )
    .run();

  return { ok: true, id: res.meta.last_row_id, pair_id: pairId, local_date: localDate };
}

export async function updateMeal(
  request: Request,
  env: Env,
  idRaw: string | undefined,
  tz: string
) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateMealSchema);
  const existing = await env.DB.prepare(
    "SELECT * FROM meal_logs WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("لاگ غذا پیدا نشد", 404, "NOT_FOUND");

  const isPost = existing.type === "post_meal";
  const ts = body.timestamp ?? String(existing.timestamp);
  const localDate = toLocalDate(ts, tz);
  const pick = <T,>(next: T | undefined, current: unknown): unknown =>
    next !== undefined ? next : current;
  // Irrelevant questionnaire fields are forced null/'' (BE-03), including
  // cleaning values stored before the pre/post split.
  const postOnly = (next: unknown, current: unknown) => (isPost ? pick(next, current) : null);

  await env.DB.prepare(
    `UPDATE meal_logs
     SET timestamp = ?, local_date = ?, meal_slot = ?, meal_name = ?, hunger_level = ?,
         fullness_level = ?, energy_level = ?, quality_score = ?, protein_g = ?, carbs_g = ?,
         fats_g = ?, attention_level = ?, distraction_level = ?, satisfaction_level = ?,
         intention = ?, eating_speed = ?, note = ?, symptoms_json = ?, foods_json = ?, portion_size = ?,
         hunger_score = ?, pre_emotions_json = ?, eating_reason = ?, eating_reasons_json = ?, mindfulness_score = ?, eating_pace = ?,
         distraction_score = ?, distraction_sources_json = ?, body_awareness_score = ?, satiety_state = ?,
         enjoyment_score = ?, post_mood = ?, noticed_satiety = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(
      ts,
      localDate,
      body.meal_slot ?? existing.meal_slot,
      body.meal_name ?? existing.meal_name,
      isPost ? null : pick(body.hunger_level, existing.hunger_level),
      postOnly(body.fullness_level, existing.fullness_level),
      pick(body.energy_level, existing.energy_level),
      postOnly(body.quality_score, existing.quality_score),
      postOnly(body.protein_g, existing.protein_g),
      postOnly(body.carbs_g, existing.carbs_g),
      postOnly(body.fats_g, existing.fats_g),
      postOnly(body.attention_level, existing.attention_level),
      postOnly(body.distraction_level, existing.distraction_level),
      postOnly(body.satisfaction_level, existing.satisfaction_level),
      isPost ? "" : (body.intention ?? existing.intention),
      postOnly(body.eating_speed, existing.eating_speed),
      body.note ?? existing.note,
      isPost
        ? body.symptoms !== undefined
          ? JSON.stringify(body.symptoms)
          : existing.symptoms_json
        : "[]",
      body.foods !== undefined ? JSON.stringify(body.foods) : existing.foods_json,
      body.portion_size ?? existing.portion_size,
      isPost ? null : pick(body.hunger_score, existing.hunger_score),
      isPost ? "[]" : body.pre_emotions !== undefined ? JSON.stringify(body.pre_emotions) : existing.pre_emotions_json,
      isPost ? "" : (normalizeEatingReasons(body.eating_reasons ?? body.eating_reason, body.eating_reasons === undefined && body.eating_reason === undefined ? existing.eating_reason : undefined)[0] ?? ""),
      isPost ? "[]" : JSON.stringify(body.eating_reasons === undefined && body.eating_reason === undefined
        ? normalizeEatingReasons(parseJsonSafe<string[]>(existing.eating_reasons_json as string, []), existing.eating_reason)
        : normalizeEatingReasons(body.eating_reasons ?? body.eating_reason)),
      postOnly(body.mindfulness_score, existing.mindfulness_score),
      isPost ? (body.eating_pace ?? existing.eating_pace) : "",
      postOnly(body.distraction_score, existing.distraction_score),
      isPost ? (body.distraction_sources !== undefined ? JSON.stringify(body.distraction_sources) : existing.distraction_sources_json) : "[]",
      postOnly(body.body_awareness_score, existing.body_awareness_score),
      isPost ? (body.satiety_state ?? existing.satiety_state) : "",
      postOnly(body.enjoyment_score, existing.enjoyment_score),
      isPost ? (body.post_mood ?? existing.post_mood) : "",
      isPost ? (body.noticed_satiety ?? existing.noticed_satiety) : "",
      nowIso(),
      id
    )
    .run();

  return { ok: true, id, local_date: localDate };
}

export async function deleteMeal(env: Env, idRaw: string | undefined) {
  const id = parsePositiveIntId(idRaw);
  const res = await env.DB.prepare(
    "UPDATE meal_logs SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(nowIso(), nowIso(), id)
    .run();
  if (!res.meta.changes) throw new AppError("لاگ غذا پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id };
}

const avgOf = (xs: (number | null | undefined)[]) => {
  const v = xs.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null;
};
function pearson(pairs: [number, number][]) {
  if (pairs.length < 5) return { n: pairs.length, r: null as number | null, enough: false };
  const mx = pairs.reduce((a, p) => a + p[0], 0) / pairs.length;
  const my = pairs.reduce((a, p) => a + p[1], 0) / pairs.length;
  let num = 0, dx = 0, dy = 0;
  for (const [x, y] of pairs) { num += (x - mx) * (y - my); dx += (x - mx) ** 2; dy += (y - my) ** 2; }
  const r = dx && dy ? num / Math.sqrt(dx * dy) : null;
  return { n: pairs.length, r: r === null ? null : Math.round(r * 100) / 100, enough: r !== null };
}
const paceScore = (p: unknown) => ({ very_fast: 2.5, medium: 6, slow: 9, very_slow: 7 } as Record<string, number>)[String(p)] ?? null;

/** Food pattern analysis: trends + mood/sleep correlations.
 *  Missing values are excluded, never treated as zero. Correlation is
 *  reported as association only, never causation. */
export async function getMealInsights(request: Request, env: Env, tz: string) {
  const days = Math.min(90, Math.max(7, Number(new URL(request.url).searchParams.get("days")) || 30));
  const from = toLocalDate(new Date(Date.now() - (days - 1) * 86400000).toISOString(), tz);
  const [meals, sleeps, emotions] = await Promise.all([
    env.DB.prepare("SELECT * FROM meal_logs WHERE deleted_at IS NULL AND local_date >= ? ORDER BY timestamp ASC").bind(from).all<Record<string, unknown>>(),
    env.DB.prepare("SELECT local_date, duration_minutes, quality_score, quality_overall_score, stress_level, stress_score FROM sleep_logs WHERE deleted_at IS NULL AND type = 'post_sleep' AND local_date >= ?").bind(from).all<Record<string, unknown>>(),
    env.DB.prepare("SELECT local_date, mood_score FROM emotion_journal_entries WHERE deleted_at IS NULL AND local_date >= ?").bind(from).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] })),
  ]);
  const rows = meals.results;
  const post = rows.filter((r) => r.type === "post_meal");
  const pre = rows.filter((r) => r.type === "pre_meal");
  const indices = {
    mindfulness: avgOf(post.map((r) => r.mindfulness_score as number)),
    pace: avgOf(post.map((r) => paceScore(r.eating_pace))),
    body_awareness: avgOf(post.map((r) => r.body_awareness_score as number)),
    enjoyment: avgOf(post.map((r) => r.enjoyment_score as number)),
  };
  const present = Object.values(indices).filter((v): v is number => v !== null);
  const byDay = new Map<string, Record<string, unknown>[]>();
  for (const r of post) byDay.set(String(r.local_date), [...(byDay.get(String(r.local_date)) ?? []), r]);
  const trend = [...byDay.entries()].sort().map(([date, rs]) => ({
    date,
    mindfulness: avgOf(rs.map((r) => r.mindfulness_score as number)),
    distraction: avgOf(rs.map((r) => r.distraction_score as number)),
    body_awareness: avgOf(rs.map((r) => r.body_awareness_score as number)),
    enjoyment: avgOf(rs.map((r) => r.enjoyment_score as number)),
  }));
  // Temporal direction (V1.1.8 fix): a post_sleep row is dated by the
  // wake-up morning D, so it precedes meals of day D itself — not D+1.
  // (The old code looked up D-1, pairing meals with the night before last.)
  const sleepByDate = new Map(sleeps.results.map((r) => [String(r.local_date), r]));
  const qualityOf = (r: Record<string, unknown> | undefined) =>
    typeof r?.quality_overall_score === "number"
      ? r.quality_overall_score
      : typeof r?.quality_score === "number"
        ? r.quality_score * 2
        : null;
  const pair = (xs: [unknown, unknown][]) => xs.filter((p): p is [number, number] => typeof p[0] === "number" && typeof p[1] === "number");
  const correlations = {
    sleep_duration_hunger: pearson(pair(pre.map((r) => [sleepByDate.get(String(r.local_date))?.duration_minutes, r.hunger_score]))),
    sleep_quality_mindfulness: pearson(pair(post.map((r) => [qualityOf(sleepByDate.get(String(r.local_date))), r.mindfulness_score]))),
    sleep_duration_distraction: pearson(pair(post.map((r) => [sleepByDate.get(String(r.local_date))?.duration_minutes, r.distraction_score]))),
    stress_pace: pearson(pair(post.map((r) => [sleepByDate.get(String(r.local_date))?.stress_level, paceScore(r.eating_pace)]))),
    emotion_mood_enjoyment: pearson(pair(post.map((r) => [emotions.results.find((e) => e.local_date === r.local_date)?.mood_score, r.enjoyment_score]))),
  };
  const reasonCounts = new Map<string, number>();
  for (const r of pre) {
    for (const reason of normalizeEatingReasons(parseJsonSafe<string[]>(r.eating_reasons_json as string, []), r.eating_reason)) {
      reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
    }
  }
  const eating_reasons = [...reasonCounts.entries()]
    .map(([reason, count]) => ({ reason, count, pct_of_pre_meals: pre.length ? Math.round((count / pre.length) * 1000) / 10 : null }))
    .sort((a, b) => b.count - a.count);
  const bySlot = ["breakfast", "lunch", "dinner", "snack"].map((slot) => {
    const rs = post.filter((r) => r.meal_slot === slot);
    return { slot, count: rs.length, mindfulness: avgOf(rs.map((r) => r.mindfulness_score as number)), distraction: avgOf(rs.map((r) => r.distraction_score as number)) };
  }).filter((x) => x.count > 0);
  return {
    ok: true, days, from, meals: rows.length, pre_meals: pre.length, post_meals: post.length,
    indices, overall: present.length ? Math.round((present.reduce((a, b) => a + b, 0) / present.length) * 10) / 10 : null,
    overall_formula: "میانگین چهار شاخص ذهن‌آگاهی، سرعت، آگاهی بدن و لذت؛ فقط شاخص‌های ثبت‌شده",
    hunger: avgOf(pre.map((r) => r.hunger_score as number)),
    distraction: avgOf(post.map((r) => r.distraction_score as number)),
    trend, by_slot: bySlot, correlations, eating_reasons,
    note: "همبستگی یعنی همراهی در داده‌ها، نه علت و معلول. داده ثبت‌نشده صفر حساب نشده است.",
    enough_data: post.length >= 5,
  };
}
