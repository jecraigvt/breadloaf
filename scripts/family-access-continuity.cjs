#!/usr/bin/env node
"use strict";

// Read-only release gate. Private snapshots contain opaque comparisons, never
// sign-in links, session tokens/verifiers, plaintext addresses, or credentials.
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, createHmac } = require("node:crypto");

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const normalizeEmail = value => typeof value === "string" ? value.trim().toLowerCase() : null;
const validEmail = value => typeof value === "string" && value.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value);
const eligible = member => member.accessApproved === true && member.canClaim === true && member.isMinor === false && member.deceased === false && validEmail(normalizeEmail(member.email));

function configurationSnapshot(env, cookiePolicy) {
  const explicitSecret = typeof env.AUTH_SECRET === "string" && Boolean(env.AUTH_SECRET.trim());
  let origin = null;
  try {
    // An omitted APP_URL can look canonical to link generation while proxied
    // cookie issuance loses its trusted production-domain fallback.
    const url = new URL(env.APP_URL);
    if (url.origin === "https://breadloafhill.com" && !url.username && !url.password &&
        url.pathname === "/" && !url.search && !url.hash) origin = url.origin;
  } catch { /* An invalid origin is a failed readiness check, not a secret log. */ }
  const credentials = [env.GMAIL_SEND_CLIENT_ID, env.GMAIL_SEND_CLIENT_SECRET, env.GMAIL_SEND_REFRESH_TOKEN].map(value => value?.trim());
  const dailyBudget = Number(env.GMAIL_SEND_DAILY_BUDGET || 100);
  const testTransport = Boolean(env.FAMILY_EMAIL_TEST_SMTP_PORT);
  const mailConfigured = !testTransport && credentials.every(value => value && value.length <= 8192 && !/\s/.test(value)) && Number.isInteger(dailyBudget) && dailyBudget >= 1 && dailyBudget <= 100;
  const emailEnabled = env.FAMILY_EMAIL_SIGN_IN_ENABLED === "true";
  return {
    explicitSecret,
    keyFingerprint: explicitSecret ? createHmac("sha256", env.AUTH_SECRET).update("breadloaf-family-access-continuity:v1").digest("hex") : null,
    origin, cookiePolicy,
    recovery: { emailEnabled, mailConfigured, testTransport,
      pinAvailable: Boolean(env.FAMILY_PINS) && (!emailEnabled || env.FAMILY_PIN_FALLBACK === "true"),
      deliveryVerified: false },
  };
}

async function readCookiePolicy(rootDirectory) {
  const files = ["src/lib/auth.ts", "src/lib/auth-cookies.ts", "src/lib/sign-in-policy.ts", "src/lib/identity-token.ts"];
  const texts = await Promise.all(files.map(file => fs.readFile(path.join(rootDirectory, file), "utf8")));
  // Read actual source contracts rather than silently assuming copied constants.
  const literal = (text, name) => {
    const found = text.match(new RegExp(`\\bconst\\s+${name}\\s*=\\s*["']([^"']+)["']`));
    if (!found) throw new Error("Unsupported authentication contract");
    return found[1];
  };
  const lifetime = texts[2].match(/\bconst\s+REMEMBERED_DEVICE_MS\s*=\s*([\d\s*]+);/);
  if (!lifetime || !/^\s*\d+(?:\s*\*\s*\d+)*\s*$/.test(lifetime[1])) throw new Error("Unsupported device lifetime contract");
  const actorText = await fs.readFile(path.join(rootDirectory, "src/lib/actor.ts"), "utf8");
  return {
    authCookieName: literal(texts[0], "AUTH_COOKIE_NAME"),
    identityCookieName: literal(actorText, "IDENTITY_COOKIE_NAME"),
    skippedCookieName: literal(actorText, "IDENTITY_SKIP_COOKIE_NAME"),
    rememberedTokenPrefix: literal(texts[2], "REMEMBERED_TOKEN_PREFIX"),
    rememberedDeviceMs: lifetime[1].split("*").reduce((result, factor) => result * Number(factor.trim()), 1),
    // Auth implementation changes require explicit compatibility review. Hashes
    // disclose no source contents and remain stable across unrelated app edits.
    sourceHashes: Object.fromEntries(files.map((file, index) => [file, hash(texts[index].replace(/\r\n/g, "\n"))])),
  };
}

function buildFamilyAccessSnapshot({ env, cookiePolicy, members, sessions, now = new Date() }) {
  const capturedAt = new Date(now).toISOString();
  const approved = members.filter(eligible);
  const byId = new Map(approved.map(member => [member.id, member]));
  return {
    version: 1, capturedAt,
    configuration: configurationSnapshot(env, cookiePolicy),
    // Remembered access trims the member address, but issuing a fresh link uses
    // a case-insensitive database lookup that does not trim the stored value.
    // Preserve valid cookie/session evidence while separately rejecting broken
    // recovery addresses. This optional aggregate keeps older v1 baselines valid.
    recoveryReadiness: { untrimmedApprovedAddresses: approved.filter(member => member.email !== member.email.trim()).length },
    members: approved.map(member => ({
      id: member.id,
      identityHash: hash({ name: member.name, displayName: member.displayName, surname: member.surname, maidenName: member.maidenName,
        branch: member.branch, isBranchRoot: member.isBranchRoot }),
      addressHash: hash(normalizeEmail(member.email)),
      roles: { isCurator: member.isCurator, isBoardMember: member.isBoardMember, boardRole: member.boardRole },
    })).sort((a, b) => a.id.localeCompare(b.id)),
    sessions: sessions.filter(session => {
      const member = byId.get(session.memberId);
      return member && session.verifiedAt && !session.revokedAt && new Date(session.expiresAt) > new Date(now) &&
        session.verifiedEmail === normalizeEmail(member.email);
    }).map(session => ({ id: session.id, memberId: session.memberId, expiresAt: new Date(session.expiresAt).toISOString() }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

async function captureFamilyAccessSnapshot({ env = process.env, db, projectRoot, rootDirectory = projectRoot || path.resolve(__dirname, ".."), now = new Date() }) {
  const cookiePolicy = await readCookiePolicy(rootDirectory);
  const rows = await db.$transaction(async tx => {
    const members = await tx.familyMember.findMany({ where: { accessApproved: true }, select: {
      id: true, name: true, displayName: true, surname: true, maidenName: true, branch: true, isBranchRoot: true,
      email: true, accessApproved: true, canClaim: true, isMinor: true, deceased: true,
      isCurator: true, isBoardMember: true, boardRole: true,
    } });
    const sessions = await tx.familySession.findMany({ where: { memberId: { in: members.map(member => member.id) },
      verifiedAt: { not: null }, revokedAt: null, expiresAt: { gt: now } }, select: {
      id: true, memberId: true, expiresAt: true, verifiedAt: true, revokedAt: true, verifiedEmail: true,
    } });
    return { members, sessions };
  }, { isolationLevel: "RepeatableRead" });
  return buildFamilyAccessSnapshot({ env, cookiePolicy, ...rows, now });
}

function validateSnapshot(snapshot) {
  if (snapshot?.version !== 1 || !Number.isFinite(Date.parse(snapshot.capturedAt)) || !snapshot.configuration ||
      !snapshot.configuration.recovery || !snapshot.configuration.cookiePolicy || !Array.isArray(snapshot.members) || !Array.isArray(snapshot.sessions)) {
    throw new Error("Invalid continuity snapshot");
  }
  if (new Set(snapshot.members.map(member => member.id)).size !== snapshot.members.length ||
      new Set(snapshot.sessions.map(session => session.id)).size !== snapshot.sessions.length ||
      snapshot.members.some(member => !member.id || !member.identityHash || !member.addressHash || !member.roles) ||
      snapshot.sessions.some(session => !session.id || !session.memberId || !Number.isFinite(Date.parse(session.expiresAt)))) {
    throw new Error("Invalid continuity snapshot");
  }
  if (snapshot.recoveryReadiness !== undefined && (!Number.isInteger(snapshot.recoveryReadiness?.untrimmedApprovedAddresses) ||
      snapshot.recoveryReadiness.untrimmedApprovedAddresses < 0)) throw new Error("Invalid continuity snapshot");
}

function compareFamilyAccessSnapshots(before, after) {
  validateSnapshot(before); validateSnapshot(after);
  if (Date.parse(after.capturedAt) < Date.parse(before.capturedAt)) throw new Error("Snapshots are out of order");
  const counts = { keyChanged: 0, configurationNotReady: 0, untrimmedApprovedAddress: 0, originChanged: 0, cookiePolicyChanged: 0, recoveryModeChanged: 0,
    approvedMemberLost: 0, duplicateApprovedAddress: 0, identityChanged: 0, addressChanged: 0, roleChanged: 0,
    sessionLost: 0, sessionOwnerChanged: 0, sessionLifetimeShortened: 0 };
  const previousConfig = before.configuration, nextConfig = after.configuration;
  counts.untrimmedApprovedAddress = after.recoveryReadiness?.untrimmedApprovedAddresses ?? 0;
  if (!previousConfig.keyFingerprint || previousConfig.keyFingerprint !== nextConfig.keyFingerprint) counts.keyChanged++;
  if (!nextConfig.explicitSecret || !nextConfig.origin || !nextConfig.recovery.emailEnabled || !nextConfig.recovery.mailConfigured ||
      nextConfig.recovery.testTransport || counts.untrimmedApprovedAddress > 0 || !after.members.some(member => member.roles.isCurator)) counts.configurationNotReady++;
  if (previousConfig.origin !== nextConfig.origin) counts.originChanged++;
  if (JSON.stringify(previousConfig.cookiePolicy) !== JSON.stringify(nextConfig.cookiePolicy)) counts.cookiePolicyChanged++;
  if (previousConfig.recovery.emailEnabled !== nextConfig.recovery.emailEnabled || previousConfig.recovery.pinAvailable !== nextConfig.recovery.pinAvailable) counts.recoveryModeChanged++;
  // The database's partial unique index is authoritative. Also fail readiness
  // if a captured/restored directory ever contains duplicate approved addresses.
  counts.duplicateApprovedAddress = after.members.length - new Set(after.members.map(member => member.addressHash)).size;
  const nextMembers = new Map(after.members.map(member => [member.id, member]));
  for (const previous of before.members) {
    const next = nextMembers.get(previous.id);
    if (!next) { counts.approvedMemberLost++; continue; }
    if (previous.identityHash !== next.identityHash) counts.identityChanged++;
    if (previous.addressHash !== next.addressHash) counts.addressChanged++;
    if (JSON.stringify(previous.roles) !== JSON.stringify(next.roles)) counts.roleChanged++;
  }
  const nextSessions = new Map(after.sessions.map(session => [session.id, session]));
  let naturallyExpiredSessions = 0;
  for (const previous of before.sessions) {
    if (Date.parse(previous.expiresAt) <= Date.parse(after.capturedAt)) { naturallyExpiredSessions++; continue; }
    const next = nextSessions.get(previous.id);
    if (!next) { counts.sessionLost++; continue; }
    if (previous.memberId !== next.memberId) counts.sessionOwnerChanged++;
    if (Date.parse(next.expiresAt) < Date.parse(previous.expiresAt)) counts.sessionLifetimeShortened++;
  }
  return { ok: Object.values(counts).every(count => count === 0), counts,
    totals: { beforeApproved: before.members.length, afterApproved: after.members.length,
      beforeSessions: before.sessions.length, afterSessions: after.sessions.length, naturallyExpiredSessions } };
}

async function writePrivateSnapshot(filename, snapshot, rootDirectory = path.resolve(__dirname, "..")) {
  if (!path.isAbsolute(filename)) throw new Error("A private absolute output path is required");
  const resolved = path.resolve(filename);
  const insideRepository = target => {
    const relative = path.relative(rootDirectory, target);
    return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
  };
  if (insideRepository(resolved)) {
    throw new Error("Continuity baselines must stay outside the repository");
  }
  await fs.mkdir(path.dirname(resolved), { recursive: true, mode: 0o700 });
  // A junction/symlink outside the checkout must not redirect a private baseline
  // back into tracked source. Exclusive creation also refuses existing symlinks.
  const [realRoot, realParent] = await Promise.all([fs.realpath(rootDirectory), fs.realpath(path.dirname(resolved))]);
  rootDirectory = realRoot;
  if (insideRepository(path.join(realParent, path.basename(resolved)))) throw new Error("Continuity baselines must stay outside the repository");
  await fs.writeFile(resolved, `${JSON.stringify(snapshot, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  await fs.chmod(resolved, 0o600).catch(() => undefined); // Best effort on Windows.
}

class ContinuityArgumentError extends Error {}

function parseContinuityArgs(args) {
  if (!Array.isArray(args) || args.some(value => typeof value !== "string") || !["snapshot", "verify"].includes(args[0])) {
    throw new ContinuityArgumentError("Choose snapshot or verify as the continuity command.");
  }
  const result = { mode: args[0], output: undefined, baseline: undefined, json: false };
  const seen = new Set();
  for (let index = 1; index < args.length; index++) {
    const argument = args[index], equals = argument.indexOf("=");
    const flag = equals < 0 ? argument : argument.slice(0, equals);
    if (!["--output", "--baseline", "--json"].includes(flag)) throw new ContinuityArgumentError("Unknown continuity option or extra positional argument.");
    if (seen.has(flag)) throw new ContinuityArgumentError("Continuity options must not be repeated.");
    seen.add(flag);
    if ((flag === "--baseline" && result.mode !== "verify") || (flag !== "--baseline" && result.mode !== "snapshot")) {
      throw new ContinuityArgumentError("That option is not valid for this continuity command.");
    }
    if (flag === "--json") {
      if (equals >= 0) throw new ContinuityArgumentError("Use --json without a value.");
      result.json = true;
      continue;
    }
    const value = equals >= 0 ? argument.slice(equals + 1) : args[++index];
    if (!value || !value.trim() || value.startsWith("-") || value.includes("\0")) throw new ContinuityArgumentError("A nonempty path is required after the continuity option.");
    if (flag === "--output") result.output = value;
    else result.baseline = value;
  }
  if (result.mode === "verify" && !result.baseline) throw new ContinuityArgumentError("Verification requires --baseline with its private snapshot path.");
  if (result.output && result.json) throw new ContinuityArgumentError("Choose either --output or --json for a snapshot.");
  return result;
}

async function main(args = process.argv.slice(2)) {
  // Reject malformed invocations before loading credentials or querying data.
  const options = parseContinuityArgs(args);
  const rootDirectory = path.resolve(__dirname, "..");
  const { PrismaClient } = require(path.join(rootDirectory, "node_modules/@prisma/client"));
  const db = new PrismaClient();
  try {
    const current = await captureFamilyAccessSnapshot({ db, rootDirectory });
    if (options.mode === "snapshot") {
      if (options.json) console.log(JSON.stringify(current));
      else {
        if (options.output) await writePrivateSnapshot(options.output, current, rootDirectory);
        console.log(JSON.stringify({ status: "snapshot", approvedMembers: current.members.length, verifiedSessions: current.sessions.length,
          privateBaselineSaved: Boolean(options.output), mailDeliveryVerified: false }));
      }
    } else {
      const before = JSON.parse(await fs.readFile(options.baseline, "utf8"));
      const result = compareFamilyAccessSnapshots(before, current);
      console.log(JSON.stringify({ status: result.ok ? "pass" : "fail", ...result.counts, ...result.totals, mailDeliveryVerified: false }));
      if (!result.ok) process.exitCode = 1;
    }
  } finally { await db.$disconnect(); }
}

module.exports = { configurationSnapshot, readCookiePolicy, buildFamilyAccessSnapshot, captureFamilyAccessSnapshot,
  compareFamilyAccessSnapshots, writePrivateSnapshot, parseContinuityArgs, main };
if (require.main === module) main().catch(error => {
  console.error(error instanceof ContinuityArgumentError ? error.message : "Family access continuity check could not complete; inspect private configuration and baseline locally.");
  process.exitCode = 1;
});
