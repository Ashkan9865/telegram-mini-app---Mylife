import assert from "node:assert/strict";
import test from "node:test";
import {
  adjustableLegItems, nextVariant, planProgress, type GymPlanItem,
} from "../src/lib/gymProgram.ts";

const item = (p: Partial<GymPlanItem>): GymPlanItem => ({
  id: 1, day_key: "legs", day_label: "پا", slot_key: "legs_main",
  exercise_name: "پرس پا", sets: 3, reps_min: 8, reps_max: 12,
  optional: false, included: true, status: "planned", note: "",
  alternatives: ["پرس پا", "اسکات دستگاه"],
  workout_session_id: null, workout_exercise_id: null, ...p,
});

test("gym plan: swap cycles variants", () => {
  assert.equal(nextVariant(item({})), "اسکات دستگاه");
  assert.equal(nextVariant(item({ exercise_name: "اسکات دستگاه" })), "پرس پا");
  assert.equal(nextVariant(item({ alternatives: [] })), "پرس پا");
});

test("gym plan: progress ignores optional-off and skipped", () => {
  const items = [
    item({ id: 1, status: "done" }),
    item({ id: 2, status: "planned" }),
    item({ id: 3, optional: true, included: false }),
    item({ id: 4, status: "skipped" }),
  ];
  assert.deepEqual(planProgress(items), { done: 1, total: 2 });
});

test("gym plan: adjustable leg items exclude optional/done/self", () => {
  const items = [
    item({ id: 1, slot_key: "legs_inner", optional: true, included: false }),
    item({ id: 2, slot_key: "legs_ext" }),
    item({ id: 3, slot_key: "legs_calf", status: "done" }),
    item({ id: 4, day_key: "push", slot_key: "chest_1" }),
  ];
  assert.deepEqual(adjustableLegItems(items, 1).map((i) => i.id), [2]);
});
