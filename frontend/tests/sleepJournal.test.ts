import assert from "node:assert/strict";
import test from "node:test";
import {
  emptySleepFactors,
  emptySleepMorning,
  hasFactorDetail,
  sleepFactorPayload,
  sleepFactorsFromLog,
  sleepMorningFromLog,
  sleepMorningPayload,
} from "../src/lib/sleepJournal.ts";
import { setAppTimezone } from "../src/lib/format.ts";

test("sleep factors: empty is missing (null), explicit zero stays zero", () => {
  const empty = sleepFactorPayload(emptySleepFactors());
  assert.equal(empty.ok, true);
  if (empty.ok) {
    assert.equal(empty.payload.caffeine_mg, null);
    assert.equal(empty.payload.bedtime_at, null);
    assert.equal(empty.payload.medication_status, "");
    assert.deepEqual(empty.payload.medications, []);
  }
  const zero = sleepFactorPayload({
    ...emptySleepFactors(),
    caffeineMg: "۰", // Persian zero digit
    napMinutes: "0",
  });
  assert.equal(zero.ok, true);
  if (zero.ok) {
    assert.equal(zero.payload.caffeine_mg, 0);
    assert.equal(zero.payload.nap_minutes_daytime, 0);
    // V1.2.3: alcohol is gone from the payload entirely.
    assert.equal("alcohol_units" in zero.payload, false);
    assert.equal("alcohol_last_at" in zero.payload, false);
  }
  assert.equal(hasFactorDetail(emptySleepFactors()), false);
  // A legacy draft still carrying removed alcohol keys is not "detail".
  assert.equal(
    hasFactorDetail({ ...emptySleepFactors(), alcoholUnits: "2", alcoholLast: "x" } as never),
    false
  );
  assert.equal(hasFactorDetail({ ...emptySleepFactors(), stressScore: 7 }), true);
});

test("sleep factors: invalid numbers are rejected with a label", () => {
  const bad = sleepFactorPayload({ ...emptySleepFactors(), exerciseMinutes: "-5" });
  assert.equal(bad.ok, false);
  const fractional = sleepFactorPayload({ ...emptySleepFactors(), napMinutes: "12.5" });
  assert.equal(fractional.ok, false);
});

test("sleep timestamps: Jalali-picker wall clock converts in app timezone, cross-midnight", () => {
  setAppTimezone("Asia/Tehran");
  const payload = sleepMorningPayload({
    ...emptySleepMorning(),
    onset: "2026-12-20T23:30",
    wake: "2026-12-21T07:00",
    qualityOverall: 8,
  });
  assert.equal(payload.sleep_onset_at, "2026-12-20T20:00:00.000Z");
  assert.equal(payload.wake_at, "2026-12-21T03:30:00.000Z");
  assert.equal(payload.quality_overall_score, 8);
  assert.equal(payload.morning_energy_score, null);
});

test("sleep log round-trip into form state", () => {
  setAppTimezone("Asia/Tehran");
  const log = {
    id: 1, pair_id: "p", type: "post_sleep" as const,
    timestamp: "2026-12-21T03:30:00.000Z", local_date: "2026-12-21",
    energy_level: 3, stress_level: 2, quality_score: 4, duration_minutes: 435,
    wake_count: 1, caffeine_before: true, screen_before: false, mood_tags: [],
    bedtime_at: "2026-12-20T19:30:00.000Z",
    sleep_onset_at: "2026-12-20T20:00:00.000Z",
    wake_at: "2026-12-21T03:30:00.000Z",
    caffeine_mg: 120, stress_score: 7, medications: ["منیزیم"],
    medication_status: "taken", environment_noise: "quiet",
    quality_overall_score: 8, morning_energy_score: 7, note: "",
  };
  const factors = sleepFactorsFromLog(log);
  assert.equal(factors.bedtime, "2026-12-20T23:00");
  assert.equal(factors.caffeineMg, "120");
  assert.deepEqual(factors.medications, ["منیزیم"]);
  const morning = sleepMorningFromLog(log);
  assert.equal(morning.onset, "2026-12-20T23:30");
  assert.equal(morning.wake, "2026-12-21T07:00");
  assert.equal(morning.qualityOverall, 8);
});
