import type { Env } from "../types.ts";
import { AppError } from "../lib/errors.ts";
import {
  legacyRecurrenceOf,
  nextOccurrenceDate,
  parseRecurrenceRule,
  readPhase13Settings,
  ruleFromLegacy,
} from "../lib/phase13.ts";
import { isValidIsoDateString, nowIso, toLocalDate } from "../lib/time.ts";
import {
  createTaskSchema,
  parseBody,
  parsePositiveIntId,
  updateTaskSchema,
  type RecurrenceRule,
} from "../lib/validation.ts";
import { normalizeQueryValue } from "../lib/digits.ts";

/**
 * Tasks (phase 13): recurring tasks are a TEMPLATE row (is_template=1,
 * never shown in a day list) plus occurrence rows (template_id set).
 * Ticking an occurrence spawns the next one from the template's rule;
 * overdue ticks catch up to the first occurrence >= today (no backlog
 * flood). Holidays/weekend days come from phase13 settings.
 */

type Row = Record<string, unknown>;

function mapTask(row: Row, today: string) {
  return {
    ...row,
    is_template: Boolean(row.is_template),
    is_overdue: Number(row.is_done) === 0 && String(row.local_date) < today,
    recurrence_rule: parseRecurrenceRule(
      row.recurrence_rule_json as string,
      String(row.recurrence ?? "none")
    ),
  };
}

export async function listTasks(request: Request, env: Env, tz: string) {
  const url = new URL(request.url);
  const dateParam = normalizeQueryValue(url.searchParams.get("date"));
  const today = toLocalDate(new Date(), tz);
  const date = dateParam && isValidIsoDateString(dateParam) ? dateParam : today;
  const includeOverdue = url.searchParams.get("include_overdue") === "1";

  const [res, overdueRow] = await Promise.all([
    env.DB.prepare(
      `SELECT * FROM daily_tasks
       WHERE deleted_at IS NULL AND is_template = 0
         AND (local_date = ? OR (? = 1 AND local_date < ? AND is_done = 0))
       ORDER BY
         is_done ASC,
         CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END ASC,
         local_date ASC,
         COALESCE(due_time, '99:99') ASC,
         id DESC`
    )
      .bind(date, includeOverdue ? 1 : 0, date)
      .all<Row>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM daily_tasks
       WHERE deleted_at IS NULL AND is_template = 0 AND is_done = 0 AND local_date < ?`
    )
      .bind(today)
      .first<{ cnt: number }>(),
  ]);

  return {
    ok: true,
    date,
    items: res.results.map((r) => mapTask(r, today)),
    overdue_count: Number(overdueRow?.cnt ?? 0),
  };
}

export async function listOverdueTasks(env: Env, tz: string) {
  const today = toLocalDate(new Date(), tz);
  const res = await env.DB.prepare(
    `SELECT * FROM daily_tasks
     WHERE deleted_at IS NULL AND is_template = 0 AND is_done = 0 AND local_date < ?
     ORDER BY local_date ASC,
       CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END ASC,
       id DESC
     LIMIT 200`
  )
    .bind(today)
    .all<Row>();
  return { ok: true, date: today, items: res.results.map((r) => mapTask(r, today)) };
}

export async function listTaskTemplates(env: Env, tz: string) {
  const today = toLocalDate(new Date(), tz);
  const res = await env.DB.prepare(
    `SELECT t.*,
       (SELECT MIN(o.local_date) FROM daily_tasks o
         WHERE o.template_id = t.id AND o.deleted_at IS NULL AND o.is_done = 0) AS next_occurrence_date,
       (SELECT COUNT(*) FROM daily_tasks o
         WHERE o.template_id = t.id AND o.deleted_at IS NULL AND o.is_done = 1) AS completed_count
     FROM daily_tasks t
     WHERE t.deleted_at IS NULL AND t.is_template = 1
     ORDER BY t.id DESC`
  ).all<Row>();
  return { ok: true, items: res.results.map((r) => mapTask(r, today)) };
}

interface TaskFields {
  title: string;
  category: string;
  priority: string;
  due_time: string | null;
  estimated_minutes: number | null;
  note: string;
}

function occurrenceInsert(
  env: Env,
  fields: TaskFields,
  localDate: string,
  rule: RecurrenceRule,
  templateIdExpr: string,
  templateIdBind: unknown,
  now: string
) {
  return env.DB.prepare(
    `INSERT INTO daily_tasks
      (local_date, title, category, priority, due_time, recurrence, estimated_minutes, note,
       is_template, template_id, recurrence_rule_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ${templateIdExpr}, ?, ?, ?)`
  ).bind(
    localDate,
    fields.title,
    fields.category,
    fields.priority,
    fields.due_time,
    legacyRecurrenceOf(rule),
    fields.estimated_minutes,
    fields.note,
    ...(templateIdExpr === "NULL" ? [] : [templateIdBind]),
    JSON.stringify(rule),
    now,
    now
  );
}

export async function createTask(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, createTaskSchema);
  const now = nowIso();
  const localDate = body.local_date ?? toLocalDate(now, tz);
  const rule: RecurrenceRule = body.recurrence_rule ?? ruleFromLegacy(body.recurrence);
  const fields: TaskFields = {
    title: body.title,
    category: body.category,
    priority: body.priority,
    due_time: body.due_time ?? null,
    estimated_minutes: body.estimated_minutes ?? null,
    note: body.note,
  };

  if (rule.type === "none" && !body.is_template) {
    const res = await occurrenceInsert(env, fields, localDate, rule, "NULL", null, now).run();
    return { ok: true, id: res.meta.last_row_id, local_date: localDate, template_id: null };
  }

  // Recurring: template + first occurrence in one batch. The occurrence
  // references the template via a subquery on its unique-ish identity
  // (title+created_at+is_template); created_at is this request's `now`.
  const templateInsert = env.DB.prepare(
    `INSERT INTO daily_tasks
      (local_date, title, category, priority, due_time, recurrence, estimated_minutes, note,
       is_template, template_id, recurrence_rule_json, is_done, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, 1, ?, ?)`
  ).bind(
    localDate,
    fields.title,
    fields.category,
    fields.priority,
    fields.due_time,
    legacyRecurrenceOf(rule),
    fields.estimated_minutes,
    fields.note,
    JSON.stringify(rule),
    now,
    now
  );
  const stmts = [templateInsert];
  if (!body.is_template) {
    stmts.push(
      occurrenceInsert(
        env,
        fields,
        localDate,
        rule,
        "(SELECT MAX(id) FROM daily_tasks WHERE is_template = 1 AND created_at = ?)",
        now,
        now
      )
    );
  }
  const results = await env.DB.batch(stmts);
  const templateId = Number(results[0]!.meta.last_row_id);
  const occurrenceId = body.is_template ? null : Number(results[1]!.meta.last_row_id);
  return {
    ok: true,
    id: occurrenceId ?? templateId,
    template_id: templateId,
    local_date: localDate,
  };
}

export async function updateTask(request: Request, env: Env, idRaw: string | undefined, tz: string) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateTaskSchema);
  const existing = await env.DB.prepare(
    "SELECT * FROM daily_tasks WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(id)
    .first<Row>();

  if (!existing) throw new AppError("تسک پیدا نشد", 404, "NOT_FOUND");

  const now = nowIso();
  const isTemplate = Number(existing.is_template) === 1;
  const nextDone = isTemplate
    ? 1 // templates are not tasks; keep them out of done/overdue counts
    : body.is_done !== undefined
      ? body.is_done
        ? 1
        : 0
      : Number(existing.is_done);
  const doneAt =
    body.is_done === undefined ? (existing.done_at as string | null) : body.is_done ? now : null;
  const nextLocalDate = body.local_date ?? String(existing.local_date);
  const rule: RecurrenceRule =
    body.recurrence_rule ??
    (body.recurrence !== undefined
      ? ruleFromLegacy(body.recurrence)
      : parseRecurrenceRule(existing.recurrence_rule_json as string, String(existing.recurrence)));

  const fields: TaskFields = {
    title: body.title ?? String(existing.title),
    category: body.category ?? String(existing.category),
    priority: body.priority ?? String(existing.priority),
    due_time: body.due_time !== undefined ? body.due_time : (existing.due_time as string | null),
    estimated_minutes:
      body.estimated_minutes !== undefined
        ? body.estimated_minutes
        : (existing.estimated_minutes as number | null),
    note: body.note ?? String(existing.note),
  };

  const updateStmt = env.DB.prepare(
    `UPDATE daily_tasks
     SET local_date = ?, title = ?, category = ?, priority = ?, is_done = ?, done_at = ?,
         due_time = ?, recurrence = ?, estimated_minutes = ?, note = ?,
         recurrence_rule_json = ?, updated_at = ?
     WHERE id = ?`
  ).bind(
    nextLocalDate,
    fields.title,
    fields.category,
    fields.priority,
    nextDone,
    doneAt,
    fields.due_time,
    legacyRecurrenceOf(rule),
    fields.estimated_minutes,
    fields.note,
    JSON.stringify(rule),
    now,
    id
  );

  // Editing a template also refreshes its pending occurrences' fields
  // (dates stay), so the series follows the template.
  if (isTemplate) {
    await env.DB.batch([
      updateStmt,
      env.DB.prepare(
        `UPDATE daily_tasks
         SET title = ?, category = ?, priority = ?, due_time = ?, estimated_minutes = ?,
             recurrence = ?, recurrence_rule_json = ?, updated_at = ?
         WHERE template_id = ? AND deleted_at IS NULL AND is_done = 0`
      ).bind(
        fields.title,
        fields.category,
        fields.priority,
        fields.due_time,
        fields.estimated_minutes,
        legacyRecurrenceOf(rule),
        JSON.stringify(rule),
        now,
        id
      ),
    ]);
    return { ok: true, id, local_date: nextLocalDate, template_id: id };
  }

  // Ticking a recurring occurrence spawns the next one from its template
  // (legacy rows without a template get one created on the fly).
  if (body.is_done === true && Number(existing.is_done) === 0 && rule.type !== "none") {
    const settings = await readPhase13Settings(env);
    const today = toLocalDate(now, tz);
    let templateId = existing.template_id ? Number(existing.template_id) : null;
    let anchor = nextLocalDate;
    let templateFields = fields;
    let templateRule = rule;
    if (templateId) {
      const template = await env.DB.prepare(
        "SELECT * FROM daily_tasks WHERE id = ? AND deleted_at IS NULL"
      )
        .bind(templateId)
        .first<Row>();
      if (template) {
        anchor = String(template.local_date);
        templateRule = parseRecurrenceRule(
          template.recurrence_rule_json as string,
          String(template.recurrence)
        );
        templateFields = {
          title: String(template.title),
          category: String(template.category),
          priority: String(template.priority),
          due_time: template.due_time as string | null,
          estimated_minutes: template.estimated_minutes as number | null,
          note: String(template.note),
        };
      }
    }
    const nextDate = nextOccurrenceDate(anchor, nextLocalDate, templateRule, settings, today);
    if (nextDate) {
      const dup = templateId
        ? await env.DB.prepare(
            "SELECT id FROM daily_tasks WHERE template_id = ? AND local_date = ? AND deleted_at IS NULL LIMIT 1"
          )
            .bind(templateId, nextDate)
            .first()
        : await env.DB.prepare(
            "SELECT id FROM daily_tasks WHERE local_date = ? AND title = ? AND is_template = 0 AND deleted_at IS NULL LIMIT 1"
          )
            .bind(nextDate, templateFields.title)
            .first();
      if (!dup) {
        const stmts = [updateStmt];
        if (!templateId) {
          // Legacy series: create its template now, link this occurrence.
          stmts.push(
            env.DB.prepare(
              `INSERT INTO daily_tasks
                (local_date, title, category, priority, due_time, recurrence, estimated_minutes, note,
                 is_template, template_id, recurrence_rule_json, is_done, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, 1, ?, ?)`
            ).bind(
              anchor,
              templateFields.title,
              templateFields.category,
              templateFields.priority,
              templateFields.due_time,
              legacyRecurrenceOf(templateRule),
              templateFields.estimated_minutes,
              templateFields.note,
              JSON.stringify(templateRule),
              now,
              now
            )
          );
          stmts.push(
            env.DB.prepare(
              `UPDATE daily_tasks SET template_id =
                 (SELECT MAX(id) FROM daily_tasks WHERE is_template = 1 AND created_at = ?)
               WHERE id = ?`
            ).bind(now, id)
          );
          stmts.push(
            occurrenceInsert(
              env,
              templateFields,
              nextDate,
              templateRule,
              "(SELECT MAX(id) FROM daily_tasks WHERE is_template = 1 AND created_at = ?)",
              now,
              now
            )
          );
        } else {
          stmts.push(
            occurrenceInsert(env, templateFields, nextDate, templateRule, "?", templateId, now)
          );
        }
        await env.DB.batch(stmts);
        return {
          ok: true,
          id,
          local_date: nextLocalDate,
          template_id: templateId,
          next_occurrence_date: nextDate,
        };
      }
    }
  }

  await updateStmt.run();
  return { ok: true, id, local_date: nextLocalDate };
}

/** Skip this occurrence: soft-delete it and spawn the next in the series. */
export async function skipTask(env: Env, idRaw: string | undefined, tz: string) {
  const id = parsePositiveIntId(idRaw);
  const existing = await env.DB.prepare(
    "SELECT * FROM daily_tasks WHERE id = ? AND deleted_at IS NULL AND is_template = 0"
  )
    .bind(id)
    .first<Row>();
  if (!existing) throw new AppError("تسک پیدا نشد", 404, "NOT_FOUND");
  const rule = parseRecurrenceRule(
    existing.recurrence_rule_json as string,
    String(existing.recurrence)
  );
  const now = nowIso();
  const stmts = [
    env.DB.prepare("UPDATE daily_tasks SET deleted_at = ?, updated_at = ? WHERE id = ?").bind(
      now,
      now,
      id
    ),
  ];
  let nextDate: string | null = null;
  if (rule.type !== "none" && existing.template_id) {
    const settings = await readPhase13Settings(env);
    const template = await env.DB.prepare("SELECT local_date FROM daily_tasks WHERE id = ?")
      .bind(existing.template_id)
      .first<{ local_date: string }>();
    nextDate = nextOccurrenceDate(
      template?.local_date ?? String(existing.local_date),
      String(existing.local_date),
      rule,
      settings,
      toLocalDate(now, tz)
    );
    if (nextDate) {
      const dup = await env.DB.prepare(
        "SELECT id FROM daily_tasks WHERE template_id = ? AND local_date = ? AND deleted_at IS NULL LIMIT 1"
      )
        .bind(existing.template_id, nextDate)
        .first();
      if (!dup) {
        stmts.push(
          occurrenceInsert(
            env,
            {
              title: String(existing.title),
              category: String(existing.category),
              priority: String(existing.priority),
              due_time: existing.due_time as string | null,
              estimated_minutes: existing.estimated_minutes as number | null,
              note: String(existing.note),
            },
            nextDate,
            rule,
            "?",
            Number(existing.template_id),
            now
          )
        );
      } else {
        nextDate = null;
      }
    }
  }
  await env.DB.batch(stmts);
  return { ok: true, id, next_occurrence_date: nextDate };
}

export async function deleteTask(env: Env, idRaw: string | undefined) {
  const id = parsePositiveIntId(idRaw);
  const existing = await env.DB.prepare(
    "SELECT is_template FROM daily_tasks WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(id)
    .first<{ is_template: number }>();
  if (!existing) throw new AppError("تسک پیدا نشد", 404, "NOT_FOUND");
  const now = nowIso();
  if (Number(existing.is_template) === 1) {
    // Deleting a template ends the series: pending occurrences go too,
    // completed history stays.
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE daily_tasks SET deleted_at = ?, updated_at = ? WHERE id = ?"
      ).bind(now, now, id),
      env.DB.prepare(
        `UPDATE daily_tasks SET deleted_at = ?, updated_at = ?
         WHERE template_id = ? AND deleted_at IS NULL AND is_done = 0`
      ).bind(now, now, id),
    ]);
  } else {
    await env.DB.prepare(
      "UPDATE daily_tasks SET deleted_at = ?, updated_at = ? WHERE id = ?"
    )
      .bind(now, now, id)
      .run();
  }
  return { ok: true, id };
}
