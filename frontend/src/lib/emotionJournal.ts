import type { EmotionEntry, EmotionItem, EmotionThoughts } from "../types";

/**
 * Emotion journal form model (V1.1.9), pure and tested.
 *
 * The suggestion list keeps one fixed order; suggestions appear only
 * while typing (standing rule — no chip wall) and no group names exist
 * anywhere in the UI. Intensity null = not recorded, never zero.
 * Custom emotions/triggers/behaviors/needs are always allowed.
 */

export const EMOTION_SUGGESTIONS: string[] = [
  "شادی", "رضایت", "آرامش", "امید", "هیجان", "قدردانی",
  "غم", "اضطراب", "خشم", "ترس", "کلافگی", "ناامیدی",
  "خستگی", "بی‌حوصلگی", "بی‌انگیزگی", "فرسودگی", "بی‌حسی",
  "تنهایی", "حس تعلق", "حس ارتباط", "حس طرد", "اضطراب اجتماعی",
  "سردرگمی", "وضوح ذهنی", "کنجکاوی", "تمرکز", "نشخوار فکری",
];

export const TRIGGER_SUGGESTIONS: string[] = [
  "کم‌خوابی", "کار زیاد", "امتحان", "جلسه طولانی", "بحث", "خبر",
  "درد یا بیماری", "گرسنگی", "ترافیک", "انتظار", "تنهایی", "شبکه‌های اجتماعی",
  "ترید", "خرج پیش‌بینی‌نشده", "دیدار با دوست", "خانواده", "ورزش", "موسیقی",
];

export const BEHAVIOR_SUGGESTIONS: string[] = [
  "پیاده‌روی", "استراحت", "خواب کوتاه", "نوشتن", "صحبت با دوست", "ورزش",
  "خوردن", "اسکرول کردن", "کار کردن", "مطالعه", "موسیقی گوش دادن", "تنفس عمیق",
  "خرید", "سکوت و خلوت", "دوش", "چای یا قهوه",
];

export const NEED_SUGGESTIONS: string[] = [
  "استراحت", "خواب", "غذا", "ارتباط", "خلوت", "حرکت و ورزش", "تمرکز",
  "اطمینان", "کمک خواستن", "برنامه روشن", "هوای تازه", "زمان بدون گوشی",
];

export const emptyThoughts = (): EmotionThoughts => ({
  thought: "",
  before: "",
  fact_or_assumption: "",
  unmet_expectation: "",
  alternative: "",
  reflection: { biggest_effect: "", helped: "", next_time: "", carry_tomorrow: "" },
});

export interface EmotionFormState {
  mood: number | null;
  emotions: EmotionItem[];
  triggers: string[];
  behaviors: string[];
  needs: string[];
  thoughts: EmotionThoughts;
  context: string;
  body: string;
}

export const emptyEmotionForm = (): EmotionFormState => ({
  mood: null,
  emotions: [],
  triggers: [],
  behaviors: [],
  needs: [],
  thoughts: emptyThoughts(),
  context: "",
  body: "",
});

export function formFromEntry(entry: EmotionEntry): EmotionFormState {
  const t = entry.thoughts ?? emptyThoughts();
  return {
    mood: entry.mood_score,
    emotions: (entry.emotions ?? []).map((e) => ({ ...e })),
    triggers: [...(entry.triggers ?? [])],
    behaviors: [...(entry.behaviors ?? [])],
    needs: [...(entry.needs ?? [])],
    thoughts: {
      ...emptyThoughts(),
      ...t,
      reflection: { ...emptyThoughts().reflection, ...(t.reflection ?? {}) },
    },
    context: entry.context ?? "",
    body: entry.body ?? "",
  };
}

export function thoughtsHasContent(t: EmotionThoughts): boolean {
  return Boolean(
    t.thought.trim() || t.before.trim() || t.fact_or_assumption ||
      t.unmet_expectation.trim() || t.alternative.trim() ||
      t.reflection.biggest_effect.trim() || t.reflection.helped.trim() ||
      t.reflection.next_time.trim() || t.reflection.carry_tomorrow.trim()
  );
}

export function hasDetailedContent(f: EmotionFormState): boolean {
  return Boolean(
    f.triggers.length || f.behaviors.length || f.needs.length ||
      thoughtsHasContent(f.thoughts) || f.context.trim() || f.body.trim()
  );
}

export function canSaveEmotion(f: EmotionFormState): boolean {
  return f.mood !== null || f.emotions.length > 0 || hasDetailedContent(f);
}

/** Add an emotion once; catalog order is preserved in the selected list. */
export function addEmotion(list: EmotionItem[], name: string): EmotionItem[] {
  const clean = name.trim();
  if (!clean || list.some((e) => e.name === clean)) return list;
  const order = EMOTION_SUGGESTIONS.indexOf(clean);
  const next = [
    ...list,
    {
      name: clean,
      group: "custom" as const,
      order: order >= 0 ? order : null,
      intensity: null,
    },
  ];
  return next.sort(
    (a, b) => (a.order ?? 999) - (b.order ?? 999) || a.name.localeCompare(b.name, "fa")
  );
}

export function emotionPayload(
  f: EmotionFormState,
  entryKind: "quick" | "detailed" | "reflection"
) {
  return {
    mood_score: f.mood,
    emotions: f.emotions.map((e) => ({ name: e.name, intensity: e.intensity })),
    triggers: f.triggers,
    behaviors: f.behaviors,
    needs: f.needs,
    thoughts: f.thoughts,
    context: f.context.trim(),
    entry_kind: entryKind,
    body: f.body.trim(),
  };
}

export interface EmotionHistoryFilters {
  from: string;
  to: string;
  emotion: string;
  trigger: string;
  minIntensity: string;
  maxIntensity: string;
  entryKind: string;
}

export const emptyHistoryFilters = (): EmotionHistoryFilters => ({
  from: "", to: "", emotion: "", trigger: "",
  minIntensity: "", maxIntensity: "", entryKind: "",
});

export function historyQuery(
  filters: EmotionHistoryFilters,
  limit: number,
  beforeId?: number | null
): string {
  const params = new URLSearchParams({ limit: String(limit) });
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.emotion.trim()) params.set("emotion", filters.emotion.trim());
  if (filters.trigger.trim()) params.set("trigger", filters.trigger.trim());
  if (filters.minIntensity) params.set("min_intensity", filters.minIntensity);
  if (filters.maxIntensity) params.set("max_intensity", filters.maxIntensity);
  if (filters.entryKind) params.set("entry_kind", filters.entryKind);
  if (beforeId) params.set("before_id", String(beforeId));
  return `/api/emotion-journal?${params.toString()}`;
}
