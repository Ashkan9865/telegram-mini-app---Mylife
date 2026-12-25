import type { Env } from "../types";
import { AppError } from "../lib/errors";
import { diffMinutes, nowIso, toLocalDate } from "../lib/time";
import { createMealSchema, parseBody, parsePositiveIntId, updateMealSchema } from "../lib/validation";

export async function listMeals(request: Request, env: Env) {
  const url = new URL(request.url);
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 30, 1), 200);
  const res = await env.DB.prepare(
    `SELECT * FROM meal_logs
     WHERE deleted_at IS NULL
     ORDER BY timestamp DESC, id DESC
     LIMIT ?`
  )
    .bind(limit)
    .all();

  return { ok: true, items: res.results };
}

export async function createMeal(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, createMealSchema);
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
       energy_level, quality_score, protein_g, carbs_g, fats_g, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      pairId,
      body.type,
      ts,
      localDate,
      mealSlot,
      mealName,
      body.hunger_level ?? null,
      body.fullness_level ?? null,
      body.energy_level ?? null,
      body.quality_score ?? null,
      body.protein_g ?? null,
      body.carbs_g ?? null,
      body.fats_g ?? null,
      body.note,
      now,
      now
    )
    .run();

  return { ok: true, id: res.meta.last_row_id, pair_id: pairId, local_date: localDate };
}

export async function updateMeal(request: Request, env: Env, idRaw: string | undefined) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateMealSchema);
  const existing = await env.DB.prepare(
    "SELECT * FROM meal_logs WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("لاگ غذا پیدا نشد", 404, "NOT_FOUND");

  await env.DB.prepare(
    `UPDATE meal_logs
     SET meal_slot = ?, meal_name = ?, hunger_level = ?, fullness_level = ?,
         energy_level = ?, quality_score = ?, protein_g = ?, carbs_g = ?, fats_g = ?, note = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(
      body.meal_slot ?? existing.meal_slot,
      body.meal_name ?? existing.meal_name,
      body.hunger_level !== undefined ? body.hunger_level : existing.hunger_level,
      body.fullness_level !== undefined ? body.fullness_level : existing.fullness_level,
      body.energy_level !== undefined ? body.energy_level : existing.energy_level,
      body.quality_score !== undefined ? body.quality_score : existing.quality_score,
      body.protein_g !== undefined ? body.protein_g : existing.protein_g,
      body.carbs_g !== undefined ? body.carbs_g : existing.carbs_g,
      body.fats_g !== undefined ? body.fats_g : existing.fats_g,
      body.note ?? existing.note,
      nowIso(),
      id
    )
    .run();

  return { ok: true, id };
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
