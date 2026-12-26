/**
 * Persian / Arabic-Indic digit normalization (phase 13), shared by every
 * request body (parseBody), query params and path ids.
 *
 * A Persian keyboard produces ۰۱۲۳۴۵۶۷۸۹ (U+06F0–06F9), Arabic keyboards
 * ٠١٢٣٤٥٦٧٨٩ (U+0660–0669), the decimal separator ٫ (U+066B), the
 * thousands separator ٬ (U+066C) and sometimes ، as a decimal comma.
 * Numeric fields must accept "۱۲٫۵" exactly like 12.5, and date/time
 * fields "۲۰۲۶-۱۲-۲۶" / "۰۹:۳۰" like their Latin forms — while free text
 * (titles, notes) keeps the user's original digits untouched.
 */

const DIGIT_MAP: Record<string, string> = {};
for (let i = 0; i <= 9; i++) {
  DIGIT_MAP[String.fromCharCode(0x06f0 + i)] = String(i); // Persian
  DIGIT_MAP[String.fromCharCode(0x0660 + i)] = String(i); // Arabic-Indic
}

const NON_LATIN_DIGIT_RE = /[۰-۹٠-٩]/;

/** Replace Persian/Arabic-Indic digits with Latin digits; other chars kept. */
export function normalizeDigits(value: string): string {
  return value.replace(/[۰-۹٠-٩]/g, (ch) => DIGIT_MAP[ch] ?? ch);
}

export function hasNonLatinDigits(value: string): boolean {
  return NON_LATIN_DIGIT_RE.test(value);
}

/**
 * Parse a localized numeric string ("۱۲٫۵", "۱٬۲۳۴", "−۵", "۵۰٪",
 * "12,5" with Arabic comma) into a number, or null when it is not a
 * plain number. Thousands separators (٬ and , between 3-digit groups)
 * are dropped; a single ، or ٫ is the decimal separator.
 */
export function parseLocalizedNumber(raw: string): number | null {
  let s = normalizeDigits(raw.trim());
  if (!s) return null;
  s = s.replace(/−/g, "-").replace(/[٪%]$/, "").trim();
  // Trailing minus (RTL typing) e.g. "5-".
  if (/^\d[\d.,٬٫،]*-$/.test(s)) s = `-${s.slice(0, -1)}`;
  s = s.replace(/٬/g, ""); // thousands separator
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) {
    s = s.replace(/,/g, ""); // Latin thousands groups
  }
  s = s.replace(/[٫،]/g, ".");
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const DATE_TIME_LIKE_RE =
  /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const TIME_LIKE_RE = /^\d{1,2}:\d{2}(:\d{2})?$/;

/**
 * Deep-normalize date / time / timestamp strings written with
 * Persian/Arabic digits ("۲۰۲۶-۱۲-۲۶", "۰۹:۳۰") to Latin digits.
 * Numeric strings are converted by parseBody only where the schema
 * expects a number; free text is returned byte-for-byte.
 */
export function normalizeDateTimeStrings(value: unknown): unknown {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!hasNonLatinDigits(trimmed)) return value;
    const latin = normalizeDigits(trimmed);
    if (DATE_TIME_LIKE_RE.test(latin) || TIME_LIKE_RE.test(latin)) return latin;
    return value;
  }
  if (Array.isArray(value)) return value.map(normalizeDateTimeStrings);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = normalizeDateTimeStrings(v);
    }
    return out;
  }
  return value;
}

/** Query-param helper: Latin digits for date/number params, else as-is. */
export function normalizeQueryValue(value: string | null): string | null {
  if (value === null) return null;
  const latin = normalizeDigits(value);
  return DATE_TIME_LIKE_RE.test(latin) || TIME_LIKE_RE.test(latin) || /^-?\d+$/.test(latin)
    ? latin
    : value;
}
