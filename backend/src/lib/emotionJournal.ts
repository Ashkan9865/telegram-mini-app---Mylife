import { parseJsonSafe } from "./errors.ts";

/**
 * Emotion journal (V1.1.9) pure model + derivations.
 *
 * The catalog keeps a fixed ORDER (five groups, in the sequence Ashkan
 * specified) but groups carry only neutral internal keys (g1..g5) and are
 * never named or shown. UI and insights display emotion names, frequency,
 * intensity and trends only — no group labels of any kind.
 *
 * Rules that never bend:
 * - mood_score 1-5 (legacy) stays; structured emotions sit beside it.
 * - An emotion without a recorded intensity has intensity=null. Missing
 *   is never zero, and intensity averages count only recorded values.
 * - Legacy emotion_tags map onto catalog emotions with intensity=null;
 *   unknown legacy tags survive as custom emotions, name preserved.
 * - Sensitive free text (body, thoughts, context) never enters insights.
 */

export type EmotionGroupKey = "g1" | "g2" | "g3" | "g4" | "g5" | "custom";
export type EntryKind = "quick" | "detailed" | "reflection";

export interface EmotionItem {
  name: string;
  group: EmotionGroupKey;
  /** Position in the fixed catalog order; null for custom emotions. */
  order: number | null;
  /** 1-10 when recorded, null when not recorded (never zero). */
  intensity: number | null;
}

export interface Thoughts {
  thought: string;
  before: string;
  fact_or_assumption: "" | "fact" | "assumption";
  unmet_expectation: string;
  alternative: string;
  reflection: {
    biggest_effect: string;
    helped: string;
    next_time: string;
    carry_tomorrow: string;
  };
}

export const emptyThoughts = (): Thoughts => ({
  thought: "",
  before: "",
  fact_or_assumption: "",
  unmet_expectation: "",
  alternative: "",
  reflection: { biggest_effect: "", helped: "", next_time: "", carry_tomorrow: "" },
});

export function thoughtsHasContent(t: Thoughts): boolean {
  return Boolean(
    t.thought.trim() || t.before.trim() || t.fact_or_assumption ||
      t.unmet_expectation.trim() || t.alternative.trim() ||
      t.reflection.biggest_effect.trim() || t.reflection.helped.trim() ||
      t.reflection.next_time.trim() || t.reflection.carry_tomorrow.trim()
  );
}

/**
 * Fixed catalog order. Group keys are internal ordering only (g1..g5);
 * they are never displayed and carry no meaning beyond sequence.
 */
const CATALOG_GROUPS: string[][] = [
  ["شادی", "رضایت", "آرامش", "امید", "هیجان", "قدردانی"],
  ["غم", "اضطراب", "خشم", "ترس", "کلافگی", "ناامیدی"],
  ["خستگی", "بی‌حوصلگی", "بی‌انگیزگی", "فرسودگی", "بی‌حسی"],
  ["تنهایی", "حس تعلق", "حس ارتباط", "حس طرد", "اضطراب اجتماعی"],
  ["سردرگمی", "وضوح ذهنی", "کنجکاوی", "تمرکز", "نشخوار فکری"],
];

export interface CatalogEmotion {
  name: string;
  group: EmotionGroupKey;
  order: number;
}

export const EMOTION_CATALOG: CatalogEmotion[] = CATALOG_GROUPS.flatMap(
  (names, gi) =>
    names.map((name, i) => ({
      name,
      group: `g${gi + 1}` as EmotionGroupKey,
      order: CATALOG_GROUPS.slice(0, gi).reduce((s, g) => s + g.length, 0) + i,
    }))
);

const normName = (s: string) =>
  s.trim().replace(/ي/g, "ی").replace(/ك/g, "ک").replace(/[‌\s]+/g, " ");

const catalogByNorm = new Map(EMOTION_CATALOG.map((c) => [normName(c.name), c]));

/** Legacy phase-15 tags -> catalog names (intensity stays unrecorded). */
const LEGACY_TAG_MAP: Record<string, string> = {
  "آرام": "آرامش",
  "خوشحال": "شادی",
  "امیدوار": "امید",
  "خسته": "خستگی",
  "کلافه": "کلافگی",
  "مضطرب": "اضطراب",
  "غمگین": "غم",
  "عصبانی": "خشم",
  "بی‌حوصله": "بی‌حوصلگی",
  "بی حوصله": "بی‌حوصلگی",
  "تنها": "تنهایی",
  "شکرگزار": "قدردانی",
};

export function catalogEntry(name: string): CatalogEmotion | null {
  return catalogByNorm.get(normName(name)) ?? null;
}

/**
 * Canonicalize one emotion: catalog names always take their catalog
 * group/order (a client cannot relabel them); anything else is custom.
 * Intensity is kept only when it is a real 1-10 integer.
 */
export function canonicalEmotion(raw: {
  name: string;
  group?: string;
  order?: number | null;
  intensity?: number | null;
}): EmotionItem {
  const name = raw.name.trim();
  const cat = catalogEntry(name) ??
    (LEGACY_TAG_MAP[normName(name)]
      ? catalogEntry(LEGACY_TAG_MAP[normName(name)]!)
      : null);
  const intensity =
    typeof raw.intensity === "number" &&
    Number.isInteger(raw.intensity) &&
    raw.intensity >= 1 &&
    raw.intensity <= 10
      ? raw.intensity
      : null;
  if (cat) return { name: cat.name, group: cat.group, order: cat.order, intensity };
  return { name, group: "custom", order: null, intensity };
}

/** Dedupe by normalized name; a recorded intensity wins over unrecorded. */
export function dedupeEmotions(items: EmotionItem[]): EmotionItem[] {
  const byName = new Map<string, EmotionItem>();
  for (const item of items) {
    const key = normName(item.name);
    const prev = byName.get(key);
    if (!prev) byName.set(key, item);
    else if (prev.intensity === null && item.intensity !== null) byName.set(key, item);
    else if (
      prev.intensity !== null && item.intensity !== null && item.intensity > prev.intensity
    ) byName.set(key, item);
  }
  return [...byName.values()].sort(
    (a, b) => (a.order ?? 999) - (b.order ?? 999) || a.name.localeCompare(b.name, "fa")
  );
}

/** Legacy tags -> structured emotions with intensity=null (not zero). */
export function emotionsFromLegacyTags(tags: string[]): EmotionItem[] {
  return dedupeEmotions(
    tags.filter((t) => t.trim() !== "").map((t) => canonicalEmotion({ name: t, intensity: null }))
  );
}

export function parseEmotionsJson(raw: unknown, legacyTags: string[] = []): EmotionItem[] {
  const parsed = parseJsonSafe<unknown[]>(typeof raw === "string" ? raw : "", []);
  const items: EmotionItem[] = [];
  if (Array.isArray(parsed)) {
    for (const p of parsed) {
      if (p && typeof p === "object" && typeof (p as { name?: unknown }).name === "string") {
        const o = p as { name: string; group?: string; order?: number | null; intensity?: number | null };
        if (o.name.trim()) items.push(canonicalEmotion(o));
      } else if (typeof p === "string" && p.trim()) {
        items.push(canonicalEmotion({ name: p, intensity: null }));
      }
    }
  }
  const deduped = dedupeEmotions(items);
  // Pre-V1.1.9 rows have emotions_json='[]' but may carry legacy tags.
  return deduped.length ? deduped : emotionsFromLegacyTags(legacyTags);
}

export function parseStringListJson(raw: unknown): string[] {
  const parsed = parseJsonSafe<unknown[]>(typeof raw === "string" ? raw : "", []);
  if (!Array.isArray(parsed)) return [];
  const out: string[] = [];
  for (const p of parsed) {
    const v =
      typeof p === "string"
        ? p.trim()
        : p && typeof p === "object" && typeof (p as { name?: unknown }).name === "string"
          ? (p as { name: string }).name.trim()
          : "";
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

export function parseThoughtsJson(raw: unknown): Thoughts {
  const base = emptyThoughts();
  const parsed = parseJsonSafe<Record<string, unknown>>(
    typeof raw === "string" ? raw : "",
    {}
  );
  if (!parsed || typeof parsed !== "object") return base;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const refl =
    parsed.reflection && typeof parsed.reflection === "object"
      ? (parsed.reflection as Record<string, unknown>)
      : {};
  return {
    thought: str(parsed.thought),
    before: str(parsed.before),
    fact_or_assumption:
      parsed.fact_or_assumption === "fact" || parsed.fact_or_assumption === "assumption"
        ? parsed.fact_or_assumption
        : "",
    unmet_expectation: str(parsed.unmet_expectation),
    alternative: str(parsed.alternative),
    reflection: {
      biggest_effect: str(refl.biggest_effect),
      helped: str(refl.helped),
      next_time: str(refl.next_time),
      carry_tomorrow: str(refl.carry_tomorrow),
    },
  };
}

export interface EmotionEntryView {
  id: number;
  local_date: string;
  timestamp: string;
  mood_score: number | null;
  emotion_tags: string[];
  emotions: EmotionItem[];
  triggers: string[];
  behaviors: string[];
  needs: string[];
  thoughts: Thoughts;
  context: string;
  entry_kind: EntryKind;
  body: string;
  created_at: string;
  updated_at: string;
}

/** Map a DB row to the API shape; raw *_json columns are not exposed. */
export function mapEmotionRow(row: Record<string, unknown>): EmotionEntryView {
  const tags = parseJsonSafe<string[]>(
    typeof row.emotion_tags_json === "string" ? row.emotion_tags_json : "[]",
    []
  ).filter((t) => typeof t === "string");
  const emotions = parseEmotionsJson(row.emotions_json, tags);
  const kind = row.entry_kind;
  return {
    id: Number(row.id),
    local_date: String(row.local_date ?? ""),
    timestamp: String(row.timestamp ?? ""),
    mood_score: typeof row.mood_score === "number" ? row.mood_score : null,
    emotion_tags: tags.length ? tags : emotions.map((e) => e.name),
    emotions,
    triggers: parseStringListJson(row.triggers_json),
    behaviors: parseStringListJson(row.behaviors_json),
    needs: parseStringListJson(row.needs_json),
    thoughts: parseThoughtsJson(row.thoughts_json),
    context: typeof row.context === "string" ? row.context : "",
    entry_kind: kind === "detailed" || kind === "reflection" ? kind : "quick",
    body: typeof row.body === "string" ? row.body : "",
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}

// --- Aggregate helpers (neutral metrics only) ---------------------------

export const round1 = (v: number) => Math.round(v * 10) / 10;
export const round2 = (v: number) => Math.round(v * 100) / 100;

export function mean(xs: number[]): number | null {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

export function stddev(xs: number[]): number | null {
  if (xs.length < 2) return null;
  const m = mean(xs)!;
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export interface MetricAvg {
  avg: number | null;
  n: number;
}

export function metricAvg(values: (number | null | undefined)[], digits = 1): MetricAvg {
  const xs = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (!xs.length) return { avg: null, n: 0 };
  const f = 10 ** digits;
  return { avg: Math.round(mean(xs)! * f) / f, n: xs.length };
}

/**
 * Pearson association with the house rules: below 5 pairs there is no
 * number, only "not enough data"; missing values are dropped pair by
 * pair, never zero-filled. Association is never causation.
 */
export function pearsonPairs(pairs: [number, number][], dates: string[]) {
  const n = pairs.length;
  const range = dates.length
    ? { from: dates.reduce((a, b) => (a < b ? a : b)), to: dates.reduce((a, b) => (a > b ? a : b)) }
    : null;
  if (n < 5) return { n, r: null as number | null, enough: false, range };
  const mx = mean(pairs.map((p) => p[0]))!;
  const my = mean(pairs.map((p) => p[1]))!;
  let num = 0, dx = 0, dy = 0;
  for (const [x, y] of pairs) {
    num += (x - mx) * (y - my);
    dx += (x - mx) ** 2;
    dy += (y - my) ** 2;
  }
  const r = dx && dy ? num / Math.sqrt(dx * dy) : null;
  return { n, r: r === null ? null : round2(r), enough: r !== null, range };
}

/** Local hour (0-23) of a UTC ISO timestamp in tz; null when unparsable. */
export function localHourOf(iso: string, tz: string): number | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      hour: "numeric",
    }).formatToParts(d);
    const h = Number(parts.find((p) => p.type === "hour")?.value);
    return Number.isFinite(h) ? h % 24 : null;
  } catch {
    return null;
  }
}
