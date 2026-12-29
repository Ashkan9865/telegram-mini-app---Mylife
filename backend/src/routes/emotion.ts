import { z } from "zod";
import type { Env } from "../types.ts";
import { AppError } from "../lib/errors.ts";
import {
  canonicalEmotion,
  dedupeEmotions,
  emptyThoughts,
  emotionsFromLegacyTags,
  mapEmotionRow,
  parseThoughtsJson,
  thoughtsHasContent,
  type EmotionItem,
  type Thoughts,
} from "../lib/emotionJournal.ts";
import { cursorClause, parsePageParams } from "../lib/pagination.ts";
import { isValidIsoDateString, nowIso, toLocalDate } from "../lib/time.ts";
import { isoDateTimeSchema, parseBody, parsePositiveIntId } from "../lib/validation.ts";

/**
 * Emotion journal (phase 15, structured in V1.1.9) — deliberately separate
 * from the trading journal. Quick log: mood 1-5 and/or structured emotions
 * (name + neutral order key + optional intensity 1-10) and/or text.
 * Detailed entries add triggers/behaviors/needs/thoughts/context, all
 * optional; reflection entries carry the daily-reflection answers.
 * At least one piece of content must be present so an empty tap never
 * creates a meaningless row. Legacy emotion_tags keep working: they map
 * to structured emotions with intensity=null (not recorded, never zero).
 */

const nameList = (max: number) =>
  z.array(z.string().trim().min(1).max(60)).max(max);

const emotionItemSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    // Neutral internal ordering key only; catalog names are canonicalized
    // server-side regardless of what the client sends.
    group: z.enum(["g1", "g2", "g3", "g4", "g5", "custom"]).optional(),
    order: z.number().int().min(0).max(999).nullable().optional(),
    intensity: z.number().int().min(1).max(10).nullable().optional(),
  })
  .strict();

const thoughtsSchema = z
  .object({
    thought: z.string().max(1000).default(""),
    before: z.string().max(1000).default(""),
    fact_or_assumption: z.enum(["", "fact", "assumption"]).default(""),
    unmet_expectation: z.string().max(1000).default(""),
    alternative: z.string().max(1000).default(""),
    reflection: z
      .object({
        biggest_effect: z.string().max(1000).default(""),
        helped: z.string().max(1000).default(""),
        next_time: z.string().max(1000).default(""),
        carry_tomorrow: z.string().max(1000).default(""),
      })
      .strict()
      .default({ biggest_effect: "", helped: "", next_time: "", carry_tomorrow: "" }),
  })
  .strict();

const entryKindSchema = z.enum(["quick", "detailed", "reflection"]);

interface EmotionContent {
  mood_score: number | null;
  emotions: EmotionItem[];
  triggers: string[];
  behaviors: string[];
  needs: string[];
  thoughts: Thoughts;
  body: string;
}

function hasContent(c: EmotionContent): boolean {
  return (
    c.mood_score !== null ||
    c.emotions.length > 0 ||
    c.triggers.length > 0 ||
    c.behaviors.length > 0 ||
    c.needs.length > 0 ||
    thoughtsHasContent(c.thoughts) ||
    c.body.trim() !== ""
  );
}

const createEmotionSchema = z
  .object({
    mood_score: z.number().int().min(1).max(5).nullable().default(null),
    emotion_tags: nameList(12).default([]),
    emotions: z.array(emotionItemSchema).max(12).default([]),
    triggers: nameList(12).default([]),
    behaviors: nameList(12).default([]),
    needs: nameList(12).default([]),
    thoughts: thoughtsSchema.optional(),
    context: z.string().max(300).default(""),
    entry_kind: entryKindSchema.default("quick"),
    body: z.string().max(4000).default(""),
    timestamp: isoDateTimeSchema.optional(),
  })
  .strict()
  .refine(
    (b) =>
      hasContent({
        mood_score: b.mood_score,
        emotions: b.emotions.length
          ? b.emotions.map((e) => canonicalEmotion({ name: e.name, intensity: e.intensity ?? null }))
          : emotionsFromLegacyTags(b.emotion_tags),
        triggers: b.triggers,
        behaviors: b.behaviors,
        needs: b.needs,
        thoughts: b.thoughts ?? emptyThoughts(),
        body: b.body,
      }),
    { message: "حداقل یکی از حال کلی، احساس، محرک، رفتار، نیاز یا متن را وارد کن" }
  );

const updateEmotionSchema = z
  .object({
    mood_score: z.number().int().min(1).max(5).nullable().optional(),
    emotion_tags: nameList(12).optional(),
    emotions: z.array(emotionItemSchema).max(12).optional(),
    triggers: nameList(12).optional(),
    behaviors: nameList(12).optional(),
    needs: nameList(12).optional(),
    thoughts: thoughtsSchema.optional(),
    context: z.string().max(300).optional(),
    entry_kind: entryKindSchema.optional(),
    body: z.string().max(4000).optional(),
    timestamp: isoDateTimeSchema.optional(),
  })
  .strict();

const dedupeNames = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))];

/**
 * Resolve emotions + legacy tags together so both representations stay in
 * sync: structured emotions win; tags alone derive emotions with
 * intensity=null; neither means the caller keeps what was stored.
 */
function resolveEmotions(
  emotions: { name: string; intensity?: number | null }[] | undefined,
  tags: string[] | undefined
): { emotions: EmotionItem[]; tags: string[] } | null {
  if (emotions !== undefined) {
    const resolved = dedupeEmotions(
      emotions.map((e) => canonicalEmotion({ name: e.name, intensity: e.intensity ?? null }))
    );
    return { emotions: resolved, tags: tags !== undefined ? dedupeNames(tags) : resolved.map((e) => e.name) };
  }
  if (tags !== undefined) {
    const clean = dedupeNames(tags);
    return { emotions: emotionsFromLegacyTags(clean), tags: clean };
  }
  return null;
}

export async function listEmotionJournal(request: Request, env: Env) {
  const { limit, beforeId } = parsePageParams(request, 30);
  const params = new URL(request.url).searchParams;
  const from = params.get("from");
  const to = params.get("to");
  const emotionFilter = params.get("emotion")?.trim() ?? "";
  const triggerFilter = params.get("trigger")?.trim() ?? "";
  const kindFilter = params.get("entry_kind")?.trim() ?? "";
  const minIntensityRaw = params.get("min_intensity");
  const maxIntensityRaw = params.get("max_intensity");

  if (from !== null && !isValidIsoDateString(from)) {
    throw new AppError("تاریخ شروع فیلتر معتبر نیست", 400, "VALIDATION_ERROR");
  }
  if (to !== null && !isValidIsoDateString(to)) {
    throw new AppError("تاریخ پایان فیلتر معتبر نیست", 400, "VALIDATION_ERROR");
  }
  if (from && to && from > to) {
    throw new AppError("تاریخ شروع نمی‌تواند بعد از پایان باشد", 400, "VALIDATION_ERROR");
  }
  if (kindFilter && !["quick", "detailed", "reflection"].includes(kindFilter)) {
    throw new AppError("نوع ثبت معتبر نیست", 400, "VALIDATION_ERROR");
  }
  const parseIntensity = (raw: string | null, label: string) => {
    if (raw === null || raw === "") return null;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 10) {
      throw new AppError(`${label} شدت باید عددی بین ۱ تا ۱۰ باشد`, 400, "VALIDATION_ERROR");
    }
    return n;
  };
  const minIntensity = parseIntensity(minIntensityRaw, "حداقل");
  const maxIntensity = parseIntensity(maxIntensityRaw, "حداکثر");
  if (minIntensity !== null && maxIntensity !== null && minIntensity > maxIntensity) {
    throw new AppError("حداقل شدت نمی‌تواند از حداکثر بیشتر باشد", 400, "VALIDATION_ERROR");
  }

  const cursor = cursorClause("emotion_journal_entries", "timestamp", beforeId);
  const clauses = ["deleted_at IS NULL"];
  const binds: unknown[] = [];
  if (from) { clauses.push("local_date >= ?"); binds.push(from); }
  if (to) { clauses.push("local_date <= ?"); binds.push(to); }
  if (kindFilter) { clauses.push("entry_kind = ?"); binds.push(kindFilter); }

  const hasJsonFilter = Boolean(emotionFilter || triggerFilter) ||
    minIntensity !== null || maxIntensity !== null;
  // JSON filters run in memory over a bounded window; the cursor clause
  // still applies first so paging stays stable.
  const fetchLimit = hasJsonFilter ? 2000 : limit + 1;
  const res = await env.DB.prepare(
    `SELECT * FROM emotion_journal_entries
     WHERE ${clauses.join(" AND ")}${cursor.sql}
     ORDER BY timestamp DESC, id DESC LIMIT ?`
  )
    .bind(...binds, ...cursor.binds, fetchLimit)
    .all<Record<string, unknown>>();

  let items = res.results.map(mapEmotionRow);
  if (emotionFilter) {
    const wanted = canonicalEmotion({ name: emotionFilter }).name;
    items = items.filter((e) => e.emotions.some((x) => x.name === wanted || x.name === emotionFilter));
  }
  if (triggerFilter) {
    items = items.filter((e) => e.triggers.includes(triggerFilter));
  }
  if (minIntensity !== null || maxIntensity !== null) {
    items = items.filter((e) =>
      e.emotions.some(
        (x) =>
          x.intensity !== null &&
          (minIntensity === null || x.intensity >= minIntensity) &&
          (maxIntensity === null || x.intensity <= maxIntensity)
      )
    );
  }
  const hasMore = items.length > limit;
  const page = hasMore ? items.slice(0, limit) : items;
  return {
    ok: true,
    items: page,
    next_before_id: hasMore && page.length ? page[page.length - 1]!.id : null,
    has_more: hasMore,
  };
}

export async function createEmotionJournal(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, createEmotionSchema);
  const now = nowIso();
  const ts = body.timestamp ?? now;
  const localDate = toLocalDate(ts, tz);
  const resolved = resolveEmotions(body.emotions, body.emotion_tags) ?? { emotions: [], tags: [] };
  const thoughts = body.thoughts ?? emptyThoughts();
  const res = await env.DB.prepare(
    `INSERT INTO emotion_journal_entries
       (local_date, timestamp, mood_score, emotion_tags_json, body,
        emotions_json, triggers_json, behaviors_json, needs_json,
        thoughts_json, context, entry_kind, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      localDate, ts, body.mood_score, JSON.stringify(resolved.tags), body.body,
      JSON.stringify(resolved.emotions),
      JSON.stringify(dedupeNames(body.triggers)),
      JSON.stringify(dedupeNames(body.behaviors)),
      JSON.stringify(dedupeNames(body.needs)),
      JSON.stringify(thoughts), body.context.trim(), body.entry_kind, now, now
    )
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
  const current = mapEmotionRow(existing);

  const ts = body.timestamp ?? current.timestamp;
  const resolved = resolveEmotions(body.emotions, body.emotion_tags);
  const next: EmotionContent & { context: string; entry_kind: string } = {
    mood_score: body.mood_score !== undefined ? body.mood_score : current.mood_score,
    emotions: resolved ? resolved.emotions : current.emotions,
    triggers: body.triggers !== undefined ? dedupeNames(body.triggers) : current.triggers,
    behaviors: body.behaviors !== undefined ? dedupeNames(body.behaviors) : current.behaviors,
    needs: body.needs !== undefined ? dedupeNames(body.needs) : current.needs,
    thoughts: body.thoughts ?? parseThoughtsJson(existing.thoughts_json),
    body: body.body ?? current.body,
    context: body.context !== undefined ? body.context.trim() : current.context,
    entry_kind: body.entry_kind ?? current.entry_kind,
  };
  if (!hasContent(next)) {
    throw new AppError("حداقل یکی از حال کلی، احساس، محرک، رفتار، نیاز یا متن باید بماند", 400, "VALIDATION_ERROR");
  }
  const tags = resolved ? resolved.tags : current.emotion_tags;
  await env.DB.prepare(
    `UPDATE emotion_journal_entries
     SET local_date = ?, timestamp = ?, mood_score = ?, emotion_tags_json = ?, body = ?,
         emotions_json = ?, triggers_json = ?, behaviors_json = ?, needs_json = ?,
         thoughts_json = ?, context = ?, entry_kind = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(
      toLocalDate(ts, tz), ts, next.mood_score, JSON.stringify(tags), next.body,
      JSON.stringify(next.emotions), JSON.stringify(next.triggers),
      JSON.stringify(next.behaviors), JSON.stringify(next.needs),
      JSON.stringify(next.thoughts), next.context, next.entry_kind, nowIso(), id
    )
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
