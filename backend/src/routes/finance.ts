import type { Currency, Env } from "../types.ts";
import { AppError } from "../lib/errors.ts";
import { addDaysToLocalDate, nowIso, toLocalDate } from "../lib/time.ts";
import { createFinanceSchema, parseBody, parsePositiveIntId, updateFinanceSchema } from "../lib/validation.ts";
import { cursorClause, pageSlice, parsePageParams } from "../lib/pagination.ts";

function toMinorUnits(amountMajor: number, currency: Currency): number {
  if (currency === "IRT") {
    return Math.round(amountMajor); // whole Toman
  }
  return Math.round(amountMajor * 100); // USD/USDT cents
}

function fromMinorUnits(amountMinor: number, currency: Currency): number {
  if (currency === "IRT") return amountMinor;
  return Number((amountMinor / 100).toFixed(2));
}

function mapFinanceRow(row: Record<string, unknown>) {
  const currency = (row.currency as Currency) || "IRT";
  return {
    ...row,
    amount: fromMinorUnits(Number(row.amount_minor ?? 0), currency),
  };
}

export async function listFinance(request: Request, env: Env, tz: string) {
  const url = new URL(request.url);
  const range = url.searchParams.get("range") || "month"; // today | week | month | all
  const currency = url.searchParams.get("currency");
  const { limit, beforeId } = parsePageParams(request, 50);
  const cursor = cursorClause("finance_logs", "timestamp", beforeId);

  const today = toLocalDate(new Date(), tz);
  let fromDate: string | null = null;
  if (range === "today") fromDate = today;
  else if (range === "week") fromDate = addDaysToLocalDate(today, -6);
  else if (range === "month") fromDate = addDaysToLocalDate(today, -29);

  const where: string[] = ["deleted_at IS NULL"];
  const binds: unknown[] = [];

  if (fromDate) {
    where.push("local_date >= ?");
    binds.push(fromDate);
  }
  if (currency && ["IRT", "USD", "USDT"].includes(currency)) {
    where.push("currency = ?");
    binds.push(currency);
  }

  const whereSql = where.join(" AND ");

  const [itemsRes, totalsRes, categoriesRes] = await Promise.all([
    env.DB.prepare(
      `SELECT * FROM finance_logs WHERE ${whereSql}${cursor.sql} ORDER BY timestamp DESC, id DESC LIMIT ?`
    )
      .bind(...binds, ...cursor.binds, limit + 1)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT currency, kind, SUM(amount_minor) AS total_minor
       FROM finance_logs
       WHERE ${whereSql}
       GROUP BY currency, kind`
    )
      .bind(...binds)
      .all<{ currency: Currency; kind: string; total_minor: number }>(),
    // Top 20 categories PER CURRENCY: Toman amounts must not crowd USD/USDT
    // cents out of one shared LIMIT (amounts are not comparable across
    // currencies).
    env.DB.prepare(
      `SELECT currency, kind, category, total_minor FROM (
         SELECT currency, kind, category, SUM(amount_minor) AS total_minor,
                ROW_NUMBER() OVER (
                  PARTITION BY currency
                  ORDER BY SUM(amount_minor) DESC, kind ASC, category ASC
                ) AS rn
         FROM finance_logs
         WHERE ${whereSql}
         GROUP BY currency, kind, category
       ) WHERE rn <= 20
       ORDER BY currency ASC, total_minor DESC`
    )
      .bind(...binds)
      .all<{ currency: Currency; kind: string; category: string; total_minor: number }>(),
  ]);

  const totals = totalsRes.results.map((r) => ({
    currency: r.currency,
    kind: r.kind,
    total_minor: r.total_minor,
    total: fromMinorUnits(r.total_minor, r.currency),
  }));

  const categories = categoriesRes.results.map((r) => ({
    currency: r.currency,
    kind: r.kind,
    category: r.category,
    total: fromMinorUnits(r.total_minor, r.currency),
  }));

  const { items: pageRows, ...meta } = pageSlice(itemsRes.results, limit);
  return {
    ok: true,
    range,
    from_date: fromDate,
    items: pageRows.map(mapFinanceRow),
    ...meta,
    totals,
    categories,
  };
}

export async function createFinance(request: Request, env: Env, tz: string) {
  const body = await parseBody(request, createFinanceSchema);
  const now = nowIso();
  const ts = body.timestamp ?? now;
  const localDate = toLocalDate(ts, tz);
  const amountMinor = toMinorUnits(body.amount, body.currency);
  if (amountMinor <= 0) {
    throw new AppError("مبلغ باید بزرگ‌تر از صفر باشد", 400, "INVALID_AMOUNT");
  }

  const res = await env.DB.prepare(
    `INSERT INTO finance_logs
      (timestamp, local_date, kind, currency, category, amount_minor, payment_method, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      ts,
      localDate,
      body.kind,
      body.currency,
      body.category,
      amountMinor,
      body.payment_method,
      body.note,
      now,
      now
    )
    .run();

  return { ok: true, id: res.meta.last_row_id, amount_minor: amountMinor, local_date: localDate };
}

export async function updateFinance(request: Request, env: Env, idRaw: string | undefined, tz: string) {
  const id = parsePositiveIntId(idRaw);
  const body = await parseBody(request, updateFinanceSchema);
  const existing = await env.DB.prepare(
    "SELECT * FROM finance_logs WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) throw new AppError("تراکنش پیدا نشد", 404, "NOT_FOUND");

  const nextCurrency = (body.currency ?? existing.currency) as Currency;
  const nextAmountMinor =
    body.amount !== undefined
      ? toMinorUnits(body.amount, nextCurrency)
      : Number(existing.amount_minor);

  if (nextAmountMinor <= 0) {
    throw new AppError("مبلغ باید بزرگ‌تر از صفر باشد", 400, "INVALID_AMOUNT");
  }

  const ts = body.timestamp ?? String(existing.timestamp);
  const localDate = toLocalDate(ts, tz);
  await env.DB.prepare(
    `UPDATE finance_logs
     SET timestamp = ?, local_date = ?, kind = ?, currency = ?, category = ?, amount_minor = ?, payment_method = ?, note = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(
      ts,
      localDate,
      body.kind ?? existing.kind,
      nextCurrency,
      body.category ?? existing.category,
      nextAmountMinor,
      body.payment_method ?? existing.payment_method,
      body.note ?? existing.note,
      nowIso(),
      id
    )
    .run();

  return { ok: true, id, local_date: localDate };
}

export async function deleteFinance(env: Env, idRaw: string | undefined) {
  const id = parsePositiveIntId(idRaw);
  const res = await env.DB.prepare(
    "UPDATE finance_logs SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL"
  )
    .bind(nowIso(), nowIso(), id)
    .run();
  if (!res.meta.changes) throw new AppError("تراکنش پیدا نشد", 404, "NOT_FOUND");
  return { ok: true, id };
}
