import type { Env } from "../types.ts";
import { AppError } from "../lib/errors.ts";
import { addDaysToLocalDate, isValidIsoDateString, nowIso, toLocalDate } from "../lib/time.ts";
import { createTaskSchema, parseBody, parsePositiveIntId, updateTaskSchema } from "../lib/validation.ts";

export async function listTasks(request: Request, env: Env, tz: string) {
  const url = new URL(request.url);
  const dateParam = url.searchParams.get("date");
  const date = dateParam && isValidIsoDateString(dateParam) ? dateParam : toLocalDate(new Date(), tz);

  const res = await env.DB.prepare(
    `SELECT * FROM daily_tasks
     WHERE local_date = ? AND deleted_at IS NULL
     ORDER BY
       is_done ASC,
       CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END ASC,
       COALESCE(due_time, '99:99') ASC,
       id DESC`
  )
    .bind(date)
    .all();

  return { ok: true, date, items: res.results };
}

export async function createTask(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, createTaskSchema);
  const now = nowIso();
  const localDate = body.local_date ?? toLocalDate(now, tz);

  const res = await env.DB.prepare(
    `INSERT INTO daily_tasks
      (local_date, title, category, priority, due_time, recurrence, estimated_minutes, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      localDate,
      body.title,
      body.category,
      body.priority,
      body.due_time ?? null,
      body.recurrence,
      body.estimated_minutes ?? null,
      body.note,
      now,
      now
    )
    .run();

  return { ok: true, id: res.meta.last_row_id, local_date: localDate };
}

export async function updateTask(request: Request, env: Env, idRaw: string | undefined, tz: string) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateTaskSchema);
  const existing = await env.DB.prepare(
    "SELECT * FROM daily_tasks WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(id)
    .first<Record<string, unknown>>();

  if (!existing) throw new AppError("تسک پیدا نشد", 404, "NOT_FOUND");

  const now = nowIso();
  const nextDone = body.is_done !== undefined ? (body.is_done ? 1 : 0) : Number(existing.is_done);
  const doneAt =
    body.is_done === undefined
      ? (existing.done_at as string | null)
      : body.is_done
        ? now
        : null;

  const nextLocalDate = body.local_date ?? String(existing.local_date);
  const updateStmt = env.DB.prepare(
    `UPDATE daily_tasks
     SET local_date = ?, title = ?, category = ?, priority = ?, is_done = ?, done_at = ?,
         due_time = ?, recurrence = ?, estimated_minutes = ?, note = ?, updated_at = ?
     WHERE id = ?`
  ).bind(
      nextLocalDate,
      body.title ?? existing.title,
      body.category ?? existing.category,
      body.priority ?? existing.priority,
      nextDone,
      doneAt,
      body.due_time !== undefined ? body.due_time : existing.due_time,
      body.recurrence ?? existing.recurrence,
      body.estimated_minutes !== undefined ? body.estimated_minutes : existing.estimated_minutes,
      body.note ?? existing.note,
      now,
      id
    );

  // If a recurring task was just marked done, auto-create the next occurrence.
  // Overdue ticks still advance: the next occurrence is the first scheduled
  // date >= today strictly after the task's date (one catch-up occurrence,
  // never a backlog flood, never silently stopping the series).
  if (body.is_done === true && Number(existing.is_done) === 0) {
    const recurrence = String(body.recurrence ?? existing.recurrence);
    const baseDate = nextLocalDate;
    const today = toLocalDate(now, tz);
    let nextDate: string | null = null;
    if (recurrence === "daily" || recurrence === "weekly" || recurrence === "weekdays") {
      const step = recurrence === "weekly" ? 7 : 1;
      let cand = addDaysToLocalDate(baseDate, step);
      for (let guard = 0; guard < 3660; guard++) {
        const isFriday = new Date(`${cand}T12:00:00Z`).getUTCDay() === 5;
        if (cand >= today && !(recurrence === "weekdays" && isFriday)) break;
        cand = addDaysToLocalDate(cand, step);
      }
      nextDate = cand;
    }

    if (nextDate) {
      const title = String(body.title ?? existing.title);
      const dup = await env.DB.prepare(
        "SELECT id FROM daily_tasks WHERE local_date = ? AND title = ? AND deleted_at IS NULL LIMIT 1"
      )
        .bind(nextDate, title)
        .first();
      if (!dup) {
        await env.DB.batch([updateStmt, env.DB.prepare(
          `INSERT INTO daily_tasks
            (local_date, title, category, priority, due_time, recurrence, estimated_minutes, note, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            nextDate,
            title,
            body.category ?? existing.category,
            body.priority ?? existing.priority,
            body.due_time !== undefined ? body.due_time : existing.due_time,
            recurrence,
            body.estimated_minutes !== undefined ? body.estimated_minutes : existing.estimated_minutes,
            body.note ?? existing.note,
            now,
            now
          )]);
        return { ok: true, id, local_date: nextLocalDate, next_occurrence_date: nextDate };
      }
    }
  }

  await updateStmt.run();
  return { ok: true, id, local_date: nextLocalDate };
}

export async function deleteTask(env: Env, idRaw: string | undefined) {
  const id = parsePositiveIntId(idRaw);
  const res = await env.DB.prepare(
    "UPDATE daily_tasks SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(nowIso(), nowIso(), id)
    .run();

  if (!res.meta.changes) throw new AppError("تسک پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id };
}
