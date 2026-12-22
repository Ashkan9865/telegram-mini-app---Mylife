/**
 * RFC 4180 CSV serializer with:
 *  - UTF-8 BOM (\uFEFF) for clean Persian display in Excel / Google Sheets
 *  - CSV Formula Injection defense for non-numeric strings starting with =, +, -, @, \t, \r
 *    (Preserves actual numeric values like negative PnL `-120.5`!)
 */

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";

  // Preserve real numbers (e.g. negative PnL) untouched
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  if (typeof value === "boolean") {
    return value ? "1" : "0";
  }

  let str = typeof value === "string" ? value : JSON.stringify(value);
  if (FORMULA_PREFIX.test(str)) {
    str = `'${str}`;
  }

  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export interface CsvColumn<T> {
  header: string;
  value: (row: T) => unknown;
}

export function buildCsv<T>(rows: T[], columns: CsvColumn<T>[], withBom = true): string {
  const headerLine = columns.map((c) => sanitizeCsvCell(c.header)).join(",");
  const dataLines = rows.map((row) =>
    columns.map((c) => sanitizeCsvCell(c.value(row))).join(",")
  );
  const content = [headerLine, ...dataLines].join("\r\n");
  return withBom ? `\uFEFF${content}` : content;
}

export function buildCsvFromObjects(rows: Record<string, unknown>[], withBom = true): string {
  if (rows.length === 0) {
    return withBom ? "\uFEFF" : "";
  }
  const keySet = new Set<string>();
  for (const row of rows) {
    for (const k of Object.keys(row)) keySet.add(k);
  }
  const keys = Array.from(keySet);
  const cols: CsvColumn<Record<string, unknown>>[] = keys.map((k) => ({
    header: k,
    value: (row) => row[k],
  }));
  return buildCsv(rows, cols, withBom);
}
