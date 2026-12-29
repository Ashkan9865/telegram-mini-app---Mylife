import assert from "node:assert/strict";
import test from "node:test";
import {
  addDaysIso,
  formatDateDayMonth,
  formatDateFull,
  formatDateShort,
  isoToJalali,
  jalaliMonthDays,
  jalaliToIso,
} from "../src/lib/format.ts";

test("known Shamsi dates", () => {
  assert.deepEqual(isoToJalali("2026-12-29"), { jy: 1405, jm: 10, jd: 8 });
  assert.equal(jalaliToIso(1405, 10, 8), "2026-12-29");
  assert.equal(jalaliToIso(1405, 1, 1), "2026-03-21");
  assert.equal(jalaliToIso(1404, 12, 29), "2026-03-20");
});

test("round-trip matches Intl Persian calendar for 2020-2035", () => {
  const fmt = new Intl.DateTimeFormat("fa-IR-u-ca-persian-nu-latn", {
    timeZone: "UTC", year: "numeric", month: "numeric", day: "numeric",
  });
  let iso = "2020-01-01";
  for (let i = 0; i < 365 * 16; i++) {
    const j = isoToJalali(iso)!;
    const parts = fmt.formatToParts(new Date(`${iso}T12:00:00Z`));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    assert.equal(j.jy, get("year"), iso);
    assert.equal(j.jm, get("month"), iso);
    assert.equal(j.jd, get("day"), iso);
    assert.equal(jalaliToIso(j.jy, j.jm, j.jd), iso);
    iso = addDaysIso(iso, 1);
  }
});

test("Esfand length follows leap years", () => {
  // 1403 is a leap year (Esfand 30), 1404/1405 are not.
  assert.equal(jalaliMonthDays(1403, 12), 30);
  assert.equal(jalaliMonthDays(1404, 12), 29);
  assert.equal(jalaliMonthDays(1405, 6), 31);
  assert.equal(jalaliMonthDays(1405, 7), 30);
});

test("display dates are Shamsi only, no Gregorian twin", () => {
  assert.equal(formatDateShort("2026-12-29"), "۸ دی ۱۴۰۵");
  assert.equal(formatDateDayMonth("2026-12-29"), "۸ دی");
  const full = formatDateFull("2026-12-29");
  assert.ok(full.endsWith("۸ دی ۱۴۰۵"), full);
  assert.ok(!/Dec|2026/.test(full), full);
});
