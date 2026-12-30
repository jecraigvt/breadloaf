import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { buildFamilyAccessSnapshot, compareFamilyAccessSnapshots, captureFamilyAccessSnapshot, readCookiePolicy, writePrivateSnapshot, parseContinuityArgs } = require("../../scripts/family-access-continuity.cjs");
const now = new Date("2030-01-01T12:00:00Z");
const env = { AUTH_SECRET: "synthetic-persistent-auth-key", FAMILY_EMAIL_SIGN_IN_ENABLED: "true", APP_URL: "https://breadloafhill.com",
  GMAIL_SEND_CLIENT_ID: "synthetic-client", GMAIL_SEND_CLIENT_SECRET: "synthetic-client-secret", GMAIL_SEND_REFRESH_TOKEN: "synthetic-refresh", GMAIL_SEND_DAILY_BUDGET: "100" };
const policy = { authCookieName: "breadloaf_session", rememberedTokenPrefix: "v3.", sourceHashes: { "auth.ts": "stable-source" } };
const member = { id: "member-synthetic", name: "Synthetic Family Member", displayName: "Synthetic", surname: "Family", maidenName: null,
  branch: "Fixture family", isBranchRoot: false, email: "fixture@example.test", accessApproved: true, canClaim: true, isMinor: false,
  deceased: false, isCurator: true, isBoardMember: false, boardRole: null };
const session = { id: "session-synthetic", memberId: member.id, verifiedAt: now, verifiedEmail: member.email, revokedAt: null,
  expiresAt: new Date("2031-01-01T12:00:00Z"), tokenHash: "fixture-verifier-must-never-appear" };
function snapshot(changes: Record<string, unknown> = {}) {
  return buildFamilyAccessSnapshot({ env, cookiePolicy: policy, members: [member], sessions: [session], now, ...changes });
}

test("private continuity snapshots omit credentials, names, addresses, and session verifiers", () => {
  const captured = snapshot();
  const json = JSON.stringify(captured);
  for (const privateValue of [env.AUTH_SECRET, env.GMAIL_SEND_CLIENT_SECRET, env.GMAIL_SEND_REFRESH_TOKEN, member.name, member.email, session.tokenHash]) {
    assert.equal(json.includes(privateValue), false);
  }
  assert.deepEqual(captured.sessions, [{ id: session.id, memberId: member.id, expiresAt: session.expiresAt.toISOString() }]);
  assert.equal(captured.configuration.recovery.deliveryVerified, false);
});

test("normal restart, additive enrollment, and session renewal preserve access", () => {
  const before = snapshot();
  const extra = { ...member, id: "additional-member", email: "additional@example.test" };
  const after = snapshot({ now: new Date("2030-01-02T12:00:00Z"), members: [member, extra], sessions: [
    { ...session, expiresAt: new Date("2031-01-02T12:00:00Z") },
    { ...session, id: "additional-session", memberId: extra.id, verifiedEmail: extra.email },
  ] });
  const result = compareFamilyAccessSnapshots(before, after);
  assert.equal(result.ok, true);
  assert.deepEqual(result.totals, { beforeApproved: 1, afterApproved: 2, beforeSessions: 1, afterSessions: 2, naturallyExpiredSessions: 0 });
});

test("changing or losing the runtime AUTH_SECRET fails continuity", () => {
  const before = snapshot();
  for (const secret of ["different-synthetic-key", ""]) {
    const result = compareFamilyAccessSnapshots(before, snapshot({ env: { ...env, AUTH_SECRET: secret } }));
    assert.equal(result.ok, false);
    assert.equal(result.counts.keyChanged, 1);
  }
});

test("readiness requires an explicit canonical APP_URL for proxied production cookies", () => {
  const before = snapshot();
  for (const origin of [undefined, "", "http://breadloafhill.com", "https://www.breadloafhill.com", "https://other.example.test", "https://breadloafhill.com/path", "https://breadloafhill.com?ignored=1"]) {
    const after = snapshot({ env: { ...env, APP_URL: origin } });
    const result = compareFamilyAccessSnapshots(before, after);
    assert.equal(after.configuration.origin, null);
    assert.equal(result.counts.configurationNotReady, 1);
    assert.equal(result.ok, false);
  }
  assert.equal(compareFamilyAccessSnapshots(before, snapshot({ env: { ...env, APP_URL: "https://breadloafhill.com/" } })).ok, true);
});

test("approval removal, eligibility changes, email changes, and role changes fail the release gate", () => {
  const before = snapshot();
  for (const change of [{ accessApproved: false }, { canClaim: false }, { isMinor: true }, { deceased: true }]) {
    const result = compareFamilyAccessSnapshots(before, snapshot({ members: [{ ...member, ...change }] }));
    assert.equal(result.ok, false);
    assert.equal(result.counts.approvedMemberLost, 1);
  }
  const emailChange = compareFamilyAccessSnapshots(before, snapshot({ members: [{ ...member, email: "changed@example.test" }] }));
  assert.equal(emailChange.counts.addressChanged, 1);
  const roleChange = compareFamilyAccessSnapshots(before, snapshot({ members: [{ ...member, isBoardMember: true }] }));
  assert.equal(roleChange.counts.roleChanged, 1);
});

test("revoking, deleting, reassigning, or shortening an active device session fails continuity", () => {
  const before = snapshot();
  for (const sessions of [[], [{ ...session, revokedAt: now }], [{ ...session, expiresAt: new Date("2030-12-01T12:00:00Z") }]]) {
    const result = compareFamilyAccessSnapshots(before, snapshot({ sessions }));
    assert.equal(result.ok, false);
    assert.equal(result.counts.sessionLost + result.counts.sessionLifetimeShortened, 1);
  }
  const another = { ...member, id: "other-member" };
  const ownerChange = compareFamilyAccessSnapshots(before, snapshot({ members: [member, another], sessions: [{ ...session, memberId: another.id }] }));
  assert.equal(ownerChange.counts.sessionOwnerChanged, 1);
});

test("session email comparisons match runtime exact stored verifiers rather than repairing them", () => {
  const before = snapshot();
  for (const verifiedEmail of ["Fixture@example.test", "fixture@example.test ", " fixture@example.test"]) {
    const after = snapshot({ sessions: [{ ...session, verifiedEmail }] });
    const result = compareFamilyAccessSnapshots(before, after);
    assert.equal(after.sessions.length, 0);
    assert.equal(result.counts.sessionLost, 1);
    assert.equal(result.ok, false);
  }
  // The runtime normalizes the directory address, not session.verifiedEmail.
  assert.equal(compareFamilyAccessSnapshots(before, snapshot({ members: [{ ...member, email: "Fixture@Example.test" }] })).ok, true);
});

test("working remembered cookies do not mask whitespace-broken fresh-link recovery", () => {
  const before = snapshot();
  for (const email of [" fixture@example.test", "fixture@example.test ", " Fixture@Example.test "]) {
    const after = snapshot({ members: [{ ...member, email }] });
    const result = compareFamilyAccessSnapshots(before, after);
    assert.equal(after.members.length, 1, "The approved profile still exists");
    assert.equal(after.sessions.length, 1, "Runtime remembered access accepts its normalized member address");
    assert.equal(result.counts.approvedMemberLost, 0);
    assert.equal(result.counts.sessionLost, 0);
    assert.equal(result.counts.untrimmedApprovedAddress, 1, "Fresh-link DB lookup cannot match the padded stored email");
    assert.equal(result.counts.configurationNotReady, 1);
    assert.equal(result.ok, false);
  }
});

test("older v1 baselines remain compatible with the recovery readiness aggregate", () => {
  const oldBaseline = snapshot();
  delete oldBaseline.recoveryReadiness;
  assert.equal(compareFamilyAccessSnapshots(oldBaseline, snapshot()).ok, true);
});

test("duplicate approved address hashes fail readiness even when enrollment is additive", () => {
  const duplicate = { ...member, id: "duplicate-address-member", email: " Fixture@Example.test " };
  const result = compareFamilyAccessSnapshots(snapshot(), snapshot({ members: [member, duplicate] }));
  assert.equal(result.counts.duplicateApprovedAddress, 1);
  assert.equal(result.counts.approvedMemberLost, 0);
  assert.equal(result.ok, false);
});

test("natural device expiry is distinguished from an upgrade revocation", () => {
  const before = snapshot({ sessions: [{ ...session, expiresAt: new Date("2030-01-01T12:01:00Z") }] });
  const after = snapshot({ now: new Date("2030-01-01T12:02:00Z"), sessions: [] });
  const result = compareFamilyAccessSnapshots(before, after);
  assert.equal(result.ok, true);
  assert.equal(result.totals.naturallyExpiredSessions, 1);
});

test("cookie scope/contracts and recovery mode changes require explicit review", () => {
  const before = snapshot();
  for (const cookiePolicy of [{ ...policy, authCookieName: "new_cookie" }, { ...policy, sourceHashes: { "auth.ts": "changed" } }]) {
    const result = compareFamilyAccessSnapshots(before, snapshot({ cookiePolicy }));
    assert.equal(result.counts.cookiePolicyChanged, 1);
    assert.equal(result.ok, false);
  }
  const originChange = compareFamilyAccessSnapshots(before, snapshot({ env: { ...env, APP_URL: "https://other.example.test" } }));
  assert.equal(originChange.counts.originChanged, 1);
  const disabled = compareFamilyAccessSnapshots(before, snapshot({ env: { ...env, FAMILY_EMAIL_SIGN_IN_ENABLED: "false" } }));
  assert.equal(disabled.counts.recoveryModeChanged, 1);
  assert.equal(disabled.counts.configurationNotReady, 1);
  const noRecovery = compareFamilyAccessSnapshots(before, snapshot({ env: { ...env, GMAIL_SEND_REFRESH_TOKEN: "" } }));
  assert.equal(noRecovery.counts.configurationNotReady, 1);
});

test("capture selects no token verifiers and uses a read-only repeatable snapshot", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const db = { $transaction: async (run: (transaction: unknown) => Promise<unknown>, options: unknown) => {
    assert.deepEqual(options, { isolationLevel: "RepeatableRead" });
    return run({ familyMember: { findMany: async (args: Record<string, unknown>) => { calls.push(args); return [member]; } },
      familySession: { findMany: async (args: Record<string, unknown>) => { calls.push(args); return [session]; } } });
  } };
  const captured = await captureFamilyAccessSnapshot({ env, db, projectRoot: process.cwd(), now });
  assert.equal(captured.members.length, 1);
  assert.equal(JSON.stringify(calls).includes("tokenHash"), false);
  const actualPolicy = await readCookiePolicy(process.cwd());
  assert.equal(actualPolicy.authCookieName, "breadloaf_session");
  assert.equal(actualPolicy.rememberedTokenPrefix, "v3.");
  assert.equal(actualPolicy.rememberedDeviceMs, 365 * 24 * 60 * 60 * 1000);
});

test("private baseline files cannot overwrite an earlier baseline or enter the repository", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "breadloaf-continuity-test-"));
  try {
    const filename = path.join(directory, "baseline.json");
    await writePrivateSnapshot(filename, snapshot(), process.cwd());
    assert.equal(JSON.parse(await readFile(filename, "utf8")).version, 1);
    await assert.rejects(writePrivateSnapshot(filename, snapshot(), process.cwd()), { code: "EEXIST" });
    await assert.rejects(writePrivateSnapshot(path.join(process.cwd(), "private-baseline.json"), snapshot(), process.cwd()), /outside the repository/);
  } finally {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(tmpdir()));
    await rm(directory, { recursive: true, force: true });
  }
});

test("continuity arguments support explicit private outputs and equals-form paths", () => {
  const filename = path.join(tmpdir(), "private baseline=release.json");
  assert.deepEqual(parseContinuityArgs(["snapshot", "--output", filename]), { mode: "snapshot", output: filename, baseline: undefined, json: false });
  assert.deepEqual(parseContinuityArgs(["snapshot", `--output=${filename}`]), { mode: "snapshot", output: filename, baseline: undefined, json: false });
  assert.deepEqual(parseContinuityArgs(["verify", `--baseline=${filename}`]), { mode: "verify", output: undefined, baseline: filename, json: false });
  assert.deepEqual(parseContinuityArgs(["snapshot", "--json"]), { mode: "snapshot", output: undefined, baseline: undefined, json: true });
  assert.deepEqual(parseContinuityArgs(["snapshot"]), { mode: "snapshot", output: undefined, baseline: undefined, json: false });
});

test("malformed continuity commands cannot silently skip saving a baseline", () => {
  const invalid = [[], ["unknown"], ["snapshot", "--out", "/tmp/baseline.json"], ["snapshot", "extra"], ["snapshot", "--output"],
    ["snapshot", "--output="], ["snapshot", "--output", "   "], ["snapshot", "--output", "-x"], ["snapshot", "--output", "--json"], ["snapshot", "--output=a", "--output", "b"],
    ["snapshot", "--json", "--json"], ["snapshot", "--json=true"], ["snapshot", "--output=a", "--json"],
    ["snapshot", "--baseline=a"], ["verify"], ["verify", "--baseline"], ["verify", "--baseline", "-x"], ["verify", "--baseline", "   "], ["verify", "--baseline=a", "extra"],
    ["verify", "--baseline=a", "--baseline=b"], ["verify", "--baseline=a", "--json"], ["verify", "--output=a"],
  ];
  for (const args of invalid) assert.throws(() => parseContinuityArgs(args), { name: "Error" });
});
