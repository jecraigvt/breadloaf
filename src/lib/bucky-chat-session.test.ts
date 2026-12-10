import assert from "node:assert/strict";
import test from "node:test";
import type { ActorContext } from "./actor";
import { isValidChatCookieToken, resolveChatSessionKey } from "./bucky-chat-session";

const baseActor: ActorContext = {
  memberId: "mem-123",
  displayName: "Jeremy",
  fullName: "Jeremy Craig",
  branch: "Tom",
  boardRole: null,
  isBoardMember: false,
  isCurator: true,
};

test("verified actors map to member-scoped sessions without setting a device cookie", () => {
  const resolved = resolveChatSessionKey({
    actor: { ...baseActor, verified: true },
    existingCookieToken: "aaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    createIfMissing: true,
  });

  assert.deepEqual(resolved, {
    sessionId: "member:mem-123",
    setCookieToken: null,
  });
});

test("unverified face-tap actors remain device-scoped and never share verified member history", () => {
  const resolved = resolveChatSessionKey({
    actor: { ...baseActor, verified: false },
    existingCookieToken: "validDeviceToken_123456789012",
    createIfMissing: true,
  });

  assert.deepEqual(resolved, {
    sessionId: "device:validDeviceToken_123456789012",
    setCookieToken: null,
  });
});

test("invalid or missing cookies are ignored on read and minted on write", () => {
  assert.equal(isValidChatCookieToken("short"), false);
  assert.equal(isValidChatCookieToken("../escape/attempt/1234567890"), false);

  const readMissing = resolveChatSessionKey({
    actor: null,
    existingCookieToken: "../invalid",
    createIfMissing: false,
  });
  assert.deepEqual(readMissing, { sessionId: null, setCookieToken: null });

  const writeMinted = resolveChatSessionKey({
    actor: null,
    existingCookieToken: "../invalid",
    createIfMissing: true,
    mintToken: () => "mintedToken_1234567890123456",
  });
  assert.deepEqual(writeMinted, {
    sessionId: "device:mintedToken_1234567890123456",
    setCookieToken: "mintedToken_1234567890123456",
  });
});
