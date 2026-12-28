import { z } from "zod";
import type { Env } from "../types.ts";
import { AppError, parseJsonSafe } from "../lib/errors.ts";
import { cursorClause, pageSlice, parsePageParams } from "../lib/pagination.ts";
import { nowIso, toLocalDate } from "../lib/time.ts";
import { isoDateTimeSchema, parseBody, parsePositiveIntId } from "../lib/validation.ts";

/**
 * Emotional journal (phase 15) — deliberately separate from the trading
 * journal: feelings about the day are not position data. Quick log:
 * mood score and/or tags and/or free text; at least one must be present
 * so an empty tap never creates a meaningless row.
 */
const createEmotionSchema = z
  .object({
    mood_score: z.number().int().min(1).max(5).nullable().default(null),
    emotion_tags: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
    body: z.string().max(4000).default(""),
    timestamp: isoDateTimeSchema.optional(),
  })
  .strict()
  .refine((b) => b.mood_score !== null || b.emotion_tags.length > 0 || b.body.trim() !== "", {
    message: "حداقل یکی از حس، برچسب یا متن را وارد کن",
  });

const updateEmotionSchema = z
  .object({
    mood_score: z.number().int().min(1).max(5).nullable().optional(),
    emotion_tags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
    body: z.string().max(4000).optional(),
    timestamp: isoDateTimeSchema.optional(),
  })
  .strict();

function mapRow(row: Record<string, unknown>) {
  return {
    ...row,
    emotion_tags: parseJsonSafe<string[]>(row.emotion_tags_json as string, []),
  };
}

export async function listEmotionJournal(request: Request, env: Env) {
  const { limit, beforeId } = parsePageParams(request, 30);
  const cursor = cursorClause("emotion_journal_entries", "timestamp", beforeId);
  const res = await env.DB.prepare(
    `SELECT * FROM emotion_journal_entries
     WHERE deleted_at IS NULL${cursor.sql}
     ORDER BY timestamp DESC, id DESC LIMIT ?`
  )
    .bind(...cursor.binds, limit + 1)
    .all<Record<string, unknown>>();
  const { items, ...meta } = pageSlice(res.results, limit);
  return { ok: true, items: items.map(mapRow), ...meta };
}

export async function createEmotionJournal(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, createEmotionSchema);
  const now = nowIso();
  const ts = body.timestamp ?? now;
  const localDate = toLocalDate(ts, tz);
  const res = await env.DB.prepare(
    `INSERT INTO emotion_journal_entries
       (local_date, timestamp, mood_score, emotion_tags_json, body, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(localDate, ts, body.mood_score, JSON.stringify(body.emotion_tags), body.body, now, now)
    .run();
  return { ok: true, id: res.meta.last_row_id, local_date: localDate };
}

export async function updateEmotionJournal(
  request: Request,
  env: Env,
  idRaw: string,
  tz: string
) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateEmotionSchema);
  const existing = await env.DB.prepare(
    "SELECT * FROM emotion_journal_entries WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("ثبت ژورنال احساسی پیدا نشد", 404, "NOT_FOUND");
  const ts = body.timestamp ?? String(existing.timestamp);
  const mood = body.mood_score !== undefined ? body.mood_score : (existing.mood_score as number | null);
  const tagsJson =
    body.emotion_tags !== undefined ? JSON.stringify(body.emotion_tags) : String(existing.emotion_tags_json);
  const text = body.body ?? String(existing.body);
  if (mood === null && parseJsonSafe<string[]>(tagsJson, []).length === 0 && text.trim() === "") {
    throw new AppError("حداقل یکی از حس، برچسب یا متن باید بماند", 400, "VALIDATION_ERROR");
  }
  await env.DB.prepare(
    `UPDATE emotion_journal_entries
     SET local_date = ?, timestamp = ?, mood_score = ?, emotion_tags_json = ?, body = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(toLocalDate(ts, tz), ts, mood, tagsJson, text, nowIso(), id)
    .run();
  return { ok: true, id };
}

export async function deleteEmotionJournal(env: Env, idRaw: string) {
  const id = parsePositiveIntId(idRaw);
  const now = nowIso();
  const res = await env.DB.prepare(
    "UPDATE emotion_journal_entries SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(now, now, id)
    .run();
  if (!res.meta.changes) throw new AppError("ثبت ژورنال احساسی پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id };
}
