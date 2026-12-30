import assert from "node:assert/strict";
import test from "node:test";
import { familyRosterSeedData } from "./family-roster-seed-data";

test("re-running a stale roster preserves caretaker and eligibility decisions on existing people", () => {
  const existing = { name: "Fixture Craig", displayName: "Fixture", email: "fixture@example.test", accessApproved: true,
    isCurator: true, isBoardMember: true, isMinor: true, canClaim: false, deceased: true };
  const staleRoster = { key: "fixture", name: "Fixture Craig", displayName: "Updated display", isCurator: false, isMinor: false, canClaim: true, deceased: false };
  const update = familyRosterSeedData(staleRoster, true);
  const saved = { ...existing, ...update };
  assert.equal(saved.displayName, "Updated display");
  for (const field of ["isCurator", "isMinor", "canClaim", "deceased", "email", "accessApproved", "isBoardMember"] as const) {
    assert.equal(Object.hasOwn(update, field), false, `${field} must not be written by roster maintenance`);
    assert.equal(saved[field], existing[field]);
  }
});

test("new profiles retain the roster's explicit access/eligibility defaults", () => {
  const adult = familyRosterSeedData({ key: "adult", name: "Fixture Craig", displayName: "Fixture", isCurator: true }, false);
  assert.equal(adult.isCurator, true);
  assert.equal(adult.isMinor, false);
  assert.equal(adult.canClaim, true);
  assert.equal(adult.deceased, false);
  const minor = familyRosterSeedData({ key: "minor", name: "Child Craig", displayName: "Child", isMinor: true, canClaim: false }, false);
  assert.equal(minor.isMinor, true);
  assert.equal(minor.canClaim, false);
  assert.equal(minor.isCurator, false);
});
