import assert from "node:assert/strict";
import test from "node:test";
import {
  EMOTION_SUGGESTIONS,
  addEmotion,
  canSaveEmotion,
  emptyEmotionForm,
  emptyHistoryFilters,
  emotionPayload,
  formFromEntry,
  historyQuery,
} from "../src/lib/emotionJournal.ts";
import type { EmotionEntry } from "../src/types.ts";

test("emotion suggestions keep the fixed order with no group names", () => {
  assert.deepEqual(EMOTION_SUGGESTIONS, [
    "شادی", "رضایت", "آرامش", "امید", "هیجان", "قدردانی",
    "غم", "اضطراب", "خشم", "ترس", "کلافگی", "ناامیدی",
    "خستگی", "بی‌حوصلگی", "بی‌انگیزگی", "فرسودگی", "بی‌حسی",
    "تنهایی", "حس تعلق", "حس ارتباط", "حس طرد", "اضطراب اجتماعی",
    "سردرگمی", "وضوح ذهنی", "کنجکاوی", "تمرکز", "نشخوار فکری",
  ]);
});

test("addEmotion dedupes, orders by catalog, allows custom with null intensity", () => {
  let list = addEmotion([], "اضطراب");
  list = addEmotion(list, "شادی");
  list = addEmotion(list, "اضطراب");
  list = addEmotion(list, "دلتنگی");
  assert.deepEqual(list.map((e) => e.name), ["شادی", "اضطراب", "دلتنگی"]);
  assert.ok(list.every((e) => e.intensity === null)); // unrecorded, never zero
  assert.equal(list[2]!.order, null);
});

test("quick payload: mood tap alone is valid, empty form is not", () => {
  const empty = emptyEmotionForm();
  assert.equal(canSaveEmotion(empty), false);
  const moodOnly = { ...empty, mood: 3 };
  assert.equal(canSaveEmotion(moodOnly), true);
  const payload = emotionPayload(moodOnly, "quick");
  assert.equal(payload.mood_score, 3);
  assert.deepEqual(payload.emotions, []);
  assert.equal(payload.entry_kind, "quick");
});

test("detailed + reflection payload round-trips through form state", () => {
  const entry: EmotionEntry = {
    id: 7,
    local_date: "2026-12-20",
    timestamp: "2026-12-20T15:30:00.000Z",
    mood_score: null,
    emotion_tags: ["خستگی"],
    emotions: [{ name: "خستگی", group: "g3", order: 12, intensity: 8 }],
    triggers: ["کم‌خوابی"],
    behaviors: ["پیاده‌روی"],
    needs: ["استراحت"],
    thoughts: {
      thought: "نمی‌رسم",
      before: "جلسه طولانی",
      fact_or_assumption: "assumption",
      unmet_expectation: "",
      alternative: "بخشی به فردا می‌ماند",
      reflection: {
        biggest_effect: "جلسه", helped: "پیاده‌روی",
        next_time: "استراحت کوتاه", carry_tomorrow: "کار مهم",
      },
    },
    context: "بعد از دانشگاه",
    entry_kind: "reflection",
    body: "متن",
  };
  const form = formFromEntry(entry);
  assert.equal(canSaveEmotion(form), true);
  const payload = emotionPayload(form, "reflection");
  assert.deepEqual(payload.emotions, [{ name: "خستگی", intensity: 8 }]);
  assert.deepEqual(payload.triggers, ["کم‌خوابی"]);
  assert.equal(payload.thoughts.reflection.helped, "پیاده‌روی");
  assert.equal(payload.context, "بعد از دانشگاه");
});

test("history query carries Jalali-range, emotion, trigger, intensity filters", () => {
  const q = historyQuery(
    {
      ...emptyHistoryFilters(),
      from: "2026-12-01", to: "2026-12-20",
      emotion: "اضطراب", trigger: "امتحان",
      minIntensity: "6", entryKind: "detailed",
    },
    14,
    42
  );
  const params = new URLSearchParams(q.split("?")[1]);
  assert.equal(params.get("from"), "2026-12-01");
  assert.equal(params.get("to"), "2026-12-20");
  assert.equal(params.get("emotion"), "اضطراب");
  assert.equal(params.get("trigger"), "امتحان");
  assert.equal(params.get("min_intensity"), "6");
  assert.equal(params.get("entry_kind"), "detailed");
  assert.equal(params.get("before_id"), "42");
  assert.equal(historyQuery(emptyHistoryFilters(), 14), "/api/emotion-journal?limit=14");
});
