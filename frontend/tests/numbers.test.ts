import assert from "node:assert/strict";
import test from "node:test";
import { normalizeDigits, parseNumberInput } from "../src/lib/numbers.ts";

test("Persian/Arabic digits and separators normalize", () => {
  assert.equal(normalizeDigits("۱۲۳٫۵"), "123.5");
  assert.equal(parseNumberInput("۱۵۰٬۰۰۰").value, 150000);
  assert.equal(parseNumberInput("٤٢").value, 42);
  assert.equal(parseNumberInput("۲٫۵٪").value, 2.5);
});

test("invalid input is an error, never a silent default", () => {
  assert.equal(parseNumberInput("12abc").ok, false);
  assert.equal(parseNumberInput("1.2.3").ok, false);
  assert.equal(parseNumberInput("", { required: true }).ok, false);
  assert.equal(parseNumberInput("").value, null);
  assert.equal(parseNumberInput("۰", { allowZero: false }).ok, false);
  assert.equal(parseNumberInput("۳٫۵", { integer: true }).ok, false);
});
