// Shared numeric-input handling (phase13): Persian/Arabic digits, Persian
// decimal separator (٫), thousands separators and ٪ are normalized before
// parsing. Invalid input is an explicit error — never a silent default.
const FA = "۰۱۲۳۴۵۶۷۸۹";
const AR = "٠١٢٣٤٥٦٧٨٩";

export function normalizeDigits(input: string): string {
  return input
    .replace(/[۰-۹]/g, (c) => String(FA.indexOf(c)))
    .replace(/[٠-٩]/g, (c) => String(AR.indexOf(c)))
    .replace(/[٫·]/g, ".")
    .replace(/[٬,_\s]/g, "")
    .replace(/٪/g, "%")
    .replace(/−/g, "-");
}

/** Normalize while typing: keep the user's text, only map digit glyphs. */
export function normalizeNumericText(input: string): string {
  return input
    .replace(/[۰-۹]/g, (c) => String(FA.indexOf(c)))
    .replace(/[٠-٩]/g, (c) => String(AR.indexOf(c)))
    .replace(/٫/g, ".")
    .replace(/−/g, "-");
}

export interface ParseOpts {
  label?: string;
  required?: boolean;
  min?: number;
  max?: number;
  integer?: boolean;
  allowZero?: boolean;
}
export type ParseResult =
  | { ok: true; value: number | null }
  | { ok: false; value: null; error: string };

export function parseNumberInput(raw: string | number | null | undefined, opts: ParseOpts = {}): ParseResult {
  const label = opts.label ?? "عدد";
  if (raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "")) {
    return opts.required
      ? { ok: false, value: null, error: `${label} را وارد کن` }
      : { ok: true, value: null };
  }
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return { ok: false, value: null, error: `${label} معتبر نیست` };
    return checkRange(raw, opts, label);
  }
  let text = normalizeDigits(raw.trim());
  let percent = false;
  if (text.endsWith("%")) { percent = true; text = text.slice(0, -1); }
  // Reject anything that is not a plain decimal (no 12abc, 1.2.3, NaN, 1e).
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(text)) {
    return { ok: false, value: null, error: `${label} معتبر نیست؛ فقط عدد وارد کن (ارقام فارسی هم قبول است)` };
  }
  let value = Number(text);
  if (percent) value = value; // ٪ is a unit marker here; fields already store percent units
  if (!Number.isFinite(value)) return { ok: false, value: null, error: `${label} معتبر نیست` };
  return checkRange(value, opts, label);
}

function checkRange(value: number, opts: ParseOpts, label: string): ParseResult {
  if (opts.integer && !Number.isInteger(value))
    return { ok: false, value: null, error: `${label} باید عدد صحیح باشد` };
  if (opts.allowZero === false && value === 0)
    return { ok: false, value: null, error: `${label} نمی‌تواند صفر باشد` };
  if (opts.min !== undefined && value < opts.min)
    return { ok: false, value: null, error: `${label} باید دست‌کم ${opts.min} باشد` };
  if (opts.max !== undefined && value > opts.max)
    return { ok: false, value: null, error: `${label} باید حداکثر ${opts.max} باشد` };
  return { ok: true, value };
}

/** Required positive number or throw-free error string for toasts. */
export function requiredNumber(raw: string, label: string, opts: Omit<ParseOpts, "label" | "required"> = {}): ParseResult {
  return parseNumberInput(raw, { ...opts, label, required: true });
}
export function optionalNumber(raw: string, label: string, opts: Omit<ParseOpts, "label" | "required"> = {}): ParseResult {
  return parseNumberInput(raw, { ...opts, label, required: false });
}
/** For live calculations: invalid/empty -> null (shown as «—», never faked). */
export function numberOrNull(raw: string | number | null | undefined): number | null {
  const r = parseNumberInput(raw);
  return r.ok ? r.value : null;
}
export function isValidNumberText(raw: string): boolean {
  return raw.trim() === "" || parseNumberInput(raw).ok;
}
