import type { Env } from "../types.ts";
import { AppError, parseJsonSafe } from "../lib/errors.ts";
import { diffMinutes, nowIso, toLocalDate } from "../lib/time.ts";
import {
  createMealSchema,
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
       energy_level, quality_score, protein_g, carbs_g, fats_g, attention_level, distraction_level, satisfaction_level, intention, eating_speed, note, created_at, updated_at, symptoms_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
      JSON.stringify(body.type === "post_meal" ? body.symptoms : [])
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
         intention = ?, eating_speed = ?, note = ?, symptoms_json = ?, updated_at = ?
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
