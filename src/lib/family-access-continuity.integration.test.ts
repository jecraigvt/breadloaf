import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";

const databaseUrl = process.env.FAMILY_AUTH_TEST_DATABASE_URL;

interface RememberedDevice {
  memberId: string;
  cookie: string;
  linkId: string;
}

// Each invocation loads the real application in a fresh production-mode process.
// Only the browser's remembered cookie crosses that boundary; auth is never mocked.
const applicationProcess = String.raw`
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { prisma } = require("./src/lib/prisma.ts");
const access = require("./src/lib/family-access.ts");
const { getAuthCookieName } = require("./src/lib/auth.ts");
const { REMEMBERED_TOKEN_PREFIX } = require("./src/lib/sign-in-policy.ts");
const authRoute = require("./src/app/api/auth/route.ts");
const redeemRoute = require("./src/app/api/auth/link/redeem/route.ts");
const { middleware } = require("./src/middleware.ts");

async function main(input) {
  assert.equal(process.env.NODE_ENV, "production");
  assert.equal(process.env.FAMILY_EMAIL_SIGN_IN_ENABLED, "true");
  assert.equal(process.env.FAMILY_PINS, "", "No development bypass or shared PIN may admit this device");
  // These identify already-deployed browser credentials, rather than a new test format.
  assert.equal(getAuthCookieName(), "breadloaf_session", "Cookie changes need an explicit existing-device migration");
  assert.equal(REMEMBERED_TOKEN_PREFIX, "v3.", "Token format changes need an explicit existing-device migration");
  if (input.action === "sign-in") {
    const devices = [];
    for (const person of input.people) {
      const link = await access.issueFamilySignInLink(person.email, "/documents");
      assert.ok(link, "The approved adult must receive a link");
      const response = await redeemRoute.POST(new NextRequest("https://breadloafhill.com/api/auth/link/redeem", {
        method: "POST", headers: { "content-type": "application/json", "user-agent": "Disposable continuity browser", "x-forwarded-for": input.clientKey },
        body: JSON.stringify({ token: link.token }),
      }));
      assert.equal(response.status, 200, "The one-use confirmation signs in the fixture");
      const cookie = response.cookies.get(getAuthCookieName());
      assert.ok(cookie && cookie.value.startsWith(REMEMBERED_TOKEN_PREFIX));
      assert.equal(cookie.httpOnly, true);
      assert.equal(cookie.secure, true);
      assert.equal(cookie.path, "/");
      assert.equal(cookie.domain, ".breadloafhill.com");
      assert.ok(cookie.maxAge >= 365 * 24 * 60 * 60, "Device cookie must survive ordinary visits and upgrades");
      await assert.rejects(access.redeemFamilySignInLink(link.token, null), access.SignInLinkError,
        "The original link is used up; continuity cannot depend on redeeming it again");
      devices.push({ memberId: person.id, cookie: cookie.value, linkId: link.id });
    }
    return devices;
  }

  for (const device of input.devices) {
    const headers = { cookie: getAuthCookieName() + "=" + device.cookie };
    const response = await authRoute.GET(new NextRequest("https://breadloafhill.com/api/auth", { headers }));
    const body = await response.json();
    const allowed = input.allowedIds.includes(device.memberId);
    assert.equal(body.authenticated, allowed, "Restarted auth handler must honor the original cookie and current authority");
    assert.equal(response.status, allowed ? 200 : 401);
    assert.equal(body.emailConfigured, false, "Remembered navigation must work even when email sending is unavailable");
    if (allowed) {
      assert.equal(body.actor.memberId, device.memberId);
      assert.equal(body.actor.verified, true);
      assert.equal(body.actor.isBoardMember, true, "Approved board attribution must persist across app restarts");
    }
    for (const path of ["/documents", "/calendar", "/stays"]) {
      const navigation = await middleware(new NextRequest("https://breadloafhill.com" + path, { headers }));
      if (allowed) {
        assert.equal(navigation.headers.get("x-middleware-next"), "1", "Remembered device should enter " + path + " directly");
        assert.equal(navigation.headers.get("location"), null, "Ordinary releases must not redirect the remembered device to sign-in");
        assert.equal(navigation.cookies.get(getAuthCookieName()).value, device.cookie, "Navigation must preserve the same remembered cookie");
      } else {
        assert.equal(navigation.status, 307);
        const destination = new URL(navigation.headers.get("location"));
        assert.equal(destination.pathname, "/login");
        assert.equal(destination.searchParams.get("from"), path);
      }
    }
  }
  const anonymous = await middleware(new NextRequest("https://breadloafhill.com/documents"));
  assert.equal(anonymous.status, 307, "Production cannot pass this check through anonymous development access");
  return { checked: input.devices.length };
}

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => { input += chunk; });
process.stdin.on("end", () => {
  main(JSON.parse(input)).then(result => console.log("CONTINUITY_RESULT:" + JSON.stringify(result)))
    .catch(error => { console.error(error.stack || error.message); process.exitCode = 1; })
    .finally(() => prisma.$disconnect());
});
`;

async function freshApplication(secret: string, input: unknown) {
  const env: NodeJS.ProcessEnv = { NODE_ENV: "production" };
  // Pass operating-system/runtime configuration only, never provider credentials.
  for (const key of ["PATH", "Path", "PATHEXT", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP", "USERPROFILE", "HOME", "LOCALAPPDATA", "APPDATA"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  Object.assign(env, { NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", DATABASE_URL: databaseUrl,
    AUTH_SECRET: secret, FAMILY_EMAIL_SIGN_IN_ENABLED: "true", FAMILY_PINS: "", APP_URL: "https://breadloafhill.com" });
  return new Promise<unknown>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", "-e", applicationProcess], {
      cwd: process.cwd(), env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], timeout: 30_000,
    });
    let output = "";
    let errors = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { errors += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`Continuity app process failed (${code}): ${errors.slice(-6000)}`));
      const result = output.split(/\r?\n/).find((line) => line.startsWith("CONTINUITY_RESULT:"));
      if (!result) return reject(new Error("Continuity app process did not finish its checks"));
      try { resolve(JSON.parse(result.slice("CONTINUITY_RESULT:".length))); } catch (error) { reject(error); }
    });
    child.stdin.end(JSON.stringify(input));
  });
}

test("remembered family access survives app restarts without another email; deliberate revocation and secret rotation still deny", {
  skip: !databaseUrl,
  timeout: 150_000,
}, async () => {
  const location = new URL(databaseUrl!);
  assert.ok(["postgresql:", "postgres:"].includes(location.protocol) &&
    ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname) && /test/i.test(location.pathname),
  "Continuity tests require an isolated loopback PostgreSQL database with test in its name");
  const db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  const prefix = `access-continuity-${randomUUID()}`;
  const limiterKey = createHash("sha256").update("redeem-ip:" + prefix).digest("hex");
  const ids = [`${prefix}-kept`, `${prefix}-revoked`];
  const secret = `local-continuity-fixture-${randomBytes(32).toString("hex")}`;
  try {
    const people = await Promise.all(ids.map((id) => db.familyMember.create({ data: {
      id, name: `Synthetic ${id}`, displayName: "Synthetic", branch: "Tom",
      email: `${id}@example.test`, accessApproved: true, canClaim: true, isMinor: false, isBoardMember: true,
    }, select: { id: true, email: true } })));
    const devices = await freshApplication(secret, { action: "sign-in", people, clientKey: prefix }) as RememberedDevice[];
    assert.equal(devices.length, 2);

    // The issuing app has exited. A new process reuses only the browser cookies.
    await freshApplication(secret, { action: "navigate", devices, allowedIds: ids });
    for (const person of people) {
      const saved = await db.familyMember.findUniqueOrThrow({ where: { id: person.id } });
      assert.equal(saved.email, person.email);
      assert.equal(saved.accessApproved, true, "A release must retain the approved directory enrollment");
      assert.equal(saved.isBoardMember, true);
      assert.equal(await db.familySignInLink.count({ where: { memberId: person.id } }), 1, "Restarting must not issue another sign-in email/link");
      assert.equal(await db.familySession.count({ where: { memberId: person.id } }), 1, "Restarting must reuse the remembered device");
      const device = devices.find((candidate) => candidate.memberId === person.id)!;
      const session = await db.familySession.findFirstOrThrow({ where: { memberId: person.id } });
      const deployedVerifier = createHmac("sha256", secret).update(device.cookie.slice("v3.".length)).digest("base64url");
      assert.equal(session.tokenHash, deployedVerifier, "A release must preserve the verifier format of existing devices");
      const link = await db.familySignInLink.findUniqueOrThrow({ where: { id: device.linkId } });
      assert.ok(link.usedAt, "Already-used links are independent of a continuing device session");
    }

    await db.familySession.updateMany({ where: { memberId: ids[1] }, data: { revokedAt: new Date() } });
    await freshApplication(secret, { action: "navigate", devices, allowedIds: [ids[0]] });
    await freshApplication(`${secret}-deliberately-rotated`, { action: "navigate", devices, allowedIds: [] });
    assert.equal(await db.familySession.count({ where: { memberId: ids[0], revokedAt: null } }), 1);
    assert.equal(await db.familySignInLink.count({ where: { memberId: { in: ids } } }), 2);
  } finally {
    await db.familySignInLink.deleteMany({ where: { memberId: { in: ids } } });
    await db.familySession.deleteMany({ where: { memberId: { in: ids } } });
    await db.authRateLimit.deleteMany({ where: { key: limiterKey } });
    await db.familyMember.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  }
});
