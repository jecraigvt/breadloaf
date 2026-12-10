import assert from "node:assert/strict";
import test from "node:test";
import { dinnerCutoffDate, normalizeDinnerDate } from "./dinner-dates";

test("dinnerCutoffDate uses Vermont calendar day even after UTC midnight", () => {
  // 2026-07-04T01:30:00.000Z is 9:30 PM EDT on July 3 in Vermont.
  const cutoff = dinnerCutoffDate(new Date("2026-07-04T01:30:00.000Z"));
  assert.equal(cutoff.toISOString(), "2026-07-03T00:00:00.000Z");

  const tonightDinner = normalizeDinnerDate("2026-07-03");
  assert.equal(tonightDinner.toISOString(), "2026-07-03T18:00:00.000Z");
  assert.equal(tonightDinner >= cutoff, true);
});

test("normalizeDinnerDate normalizes YYYY-MM-DD and rejects invalid input", () => {
  assert.equal(
    normalizeDinnerDate("2026-07-04").toISOString(),
    "2026-07-04T18:00:00.000Z"
  );
  assert.throws(() => normalizeDinnerDate("not-a-date"));
  assert.throws(() => normalizeDinnerDate(""));
  assert.throws(() => normalizeDinnerDate(null));
});
