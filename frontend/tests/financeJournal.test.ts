import assert from "node:assert/strict";
import test from "node:test";
import {
  budgetPayload, canSaveTx, emptyBudgetForm, emptyTxForm, pctLabel,
  rangeForPreset, txPayload, typingSuggestions,
} from "../src/lib/financeJournal.ts";

test("range presets: Jalali month and Saturday week", () => {
  // 2026-12-29 = 1405-10-08; Dey 1405 = 2026-12-22 .. 2027-01-20.
  assert.deepEqual(rangeForPreset("jalali_month", "2026-12-29"),
    { from: "2026-12-22", to: "2027-01-20" });
  assert.deepEqual(rangeForPreset("week", "2026-12-29"),
    { from: "2026-12-26", to: "2027-01-01" });
  assert.deepEqual(rangeForPreset("today", "2026-12-29"),
    { from: "2026-12-29", to: "2026-12-29" });
});

test("pctLabel is honest at zero income", () => {
  assert.equal(pctLabel(null), "— (درآمد صفر)");
  assert.equal(pctLabel(20), "20٪");
  assert.equal(pctLabel(0), "0٪");
});

test("tx payload: unset necessity/emotion stay null, never inferred", () => {
  const form = { ...emptyTxForm("2026-12-29"), amount: "۲۵۰٬۰۰۰", category: "غذا" };
  assert.equal(canSaveTx(form), true);
  const payload = txPayload(form);
  assert.equal(payload.amount, 250000);
  assert.equal(payload.necessity, null);
  assert.equal(payload.emotion_before, "");
  assert.equal(payload.urge_score, null);
  assert.equal(payload.is_planned, null);
  assert.equal("conversion" in payload, false);
});

test("tx payload: user-set necessity, emotion, planned and conversion", () => {
  const form = {
    ...emptyTxForm("2026-12-29"), amount: "500000", category: "غذا",
    subcategory: "رستوران", necessity: "impulsive" as const,
    emotionBefore: "اضطراب", urgeScore: "7", planned: "no" as const,
    useConversion: true, originalAmount: "10", fxRate: "50000",
  };
  assert.equal(canSaveTx(form), true);
  const payload = txPayload(form);
  assert.equal(payload.necessity, "impulsive");
  assert.equal(payload.emotion_before, "اضطراب");
  assert.equal(payload.urge_score, 7);
  assert.equal(payload.is_planned, false);
  assert.deepEqual(payload.conversion, {
    original_currency: "USD", original_amount: 10,
    fx_rate: 50000, normalized_currency: "IRT",
  });
  // Same-currency conversion with a non-1 rate is rejected client-side too.
  assert.equal(canSaveTx({ ...form, originalCurrency: "IRT" }), false);
  assert.equal(canSaveTx({ ...form, amount: "0" }), false);
  assert.equal(canSaveTx({ ...form, category: " " }), false);
});

test("typing suggestions only appear while typing", () => {
  const values = ["غذا", "غذای بیرون", "کافه", "غذا"];
  assert.deepEqual(typingSuggestions(values, ""), []);
  assert.deepEqual(typingSuggestions(values, "غذا"), ["غذای بیرون"]); // exact value hidden, deduped
  assert.deepEqual(typingSuggestions(values, "کاف"), ["کافه"]);
  assert.deepEqual(typingSuggestions(values, "xyz"), []);
});

test("budget payload: custom range, threshold clamp, template flag", () => {
  const form = {
    ...emptyBudgetForm("2026-12-29"), category: "غذا", limit: "1000000",
    periodType: "custom" as const, isTemplate: true, alertThresholdPct: "150",
  };
  const payload = budgetPayload(form);
  assert.equal(payload.limit, 1000000);
  assert.equal(payload.period_start, "2026-12-29");
  assert.equal(payload.is_template, true);
  assert.equal(payload.alert_threshold_pct, 80); // out-of-range falls back
  assert.equal(payload.necessity, null);
});
