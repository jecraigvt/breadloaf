import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { prisma } from "./prisma";
import { PATCH as updateBulletin } from "../app/api/bulletin/[id]/route";

test("PATCH /api/bulletin/[id] rejects unknown or empty payloads and accepts content/pinned", async () => {
  const oldUpdate = prisma.bulletinMessage.update;
  let updatedWith: unknown = null;

  try {
    (prisma.bulletinMessage as unknown as { update: unknown }).update = async (args: unknown) => {
      updatedWith = args;
      return { id: "msg-1", author: "Tom", content: "Updated note", pinned: true };
    };

    const spoofed = await updateBulletin(
      new NextRequest("https://breadloafhill.com/api/bulletin/msg-1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ author: "Spoofed", id: "evil", content: "Hi" }),
      }),
      { params: Promise.resolve({ id: "msg-1" }) }
    );
    assert.equal(spoofed.status, 400);
    assert.equal(updatedWith, null);

    const empty = await updateBulletin(
      new NextRequest("https://breadloafhill.com/api/bulletin/msg-1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: "msg-1" }) }
    );
    assert.equal(empty.status, 400);
    assert.equal(updatedWith, null);

    const valid = await updateBulletin(
      new NextRequest("https://breadloafhill.com/api/bulletin/msg-1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "  Updated note  ", pinned: true }),
      }),
      { params: Promise.resolve({ id: "msg-1" }) }
    );
    assert.equal(valid.status, 200);
    assert.deepEqual(updatedWith, {
      where: { id: "msg-1" },
      data: { content: "Updated note", pinned: true },
    });
  } finally {
    prisma.bulletinMessage.update = oldUpdate;
  }
});
