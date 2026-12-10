import type { ActorContext } from "@/lib/actor";
import { prisma } from "@/lib/prisma";

export const BUCKY_CHAT_COOKIE = "breadloaf_bucky_chat";
export const MAX_STORED_CHAT_MESSAGES = 40;
export const BUCKY_CHAT_COOKIE_MAX_AGE = 90 * 24 * 60 * 60;

export interface PersistedChatMessage {
  role: "user" | "model";
  content: string;
}

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{24,80}$/;

export function isValidChatCookieToken(value?: string | null): value is string {
  return typeof value === "string" && TOKEN_PATTERN.test(value);
}

export function createChatCookieToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (let index = 0; index < bytes.length; index++) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function resolveChatSessionKey(input: {
  actor: ActorContext | null;
  existingCookieToken?: string | null;
  createIfMissing?: boolean;
  mintToken?: () => string;
}): { sessionId: string | null; setCookieToken: string | null } {
  if (input.actor?.verified === true) {
    return { sessionId: `member:${input.actor.memberId}`, setCookieToken: null };
  }

  if (isValidChatCookieToken(input.existingCookieToken)) {
    return { sessionId: `device:${input.existingCookieToken}`, setCookieToken: null };
  }

  if (input.createIfMissing) {
    const token = (input.mintToken ?? createChatCookieToken)();
    return { sessionId: `device:${token}`, setCookieToken: token };
  }

  return { sessionId: null, setCookieToken: null };
}

export async function loadChatHistory(sessionId: string): Promise<PersistedChatMessage[]> {
  const rows = await prisma.chatMessage.findMany({
    where: { sessionId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: MAX_STORED_CHAT_MESSAGES,
    select: { role: true, content: true },
  });

  return rows
    .reverse()
    .filter((row): row is { role: "user" | "model"; content: string } =>
      row.role === "user" || row.role === "model"
    );
}

export async function appendChatExchange(
  sessionId: string,
  userContent: string,
  modelContent: string
): Promise<void> {
  const userTime = new Date();
  const modelTime = new Date(userTime.getTime() + 1);

  await prisma.$transaction(async (tx) => {
    await tx.chatMessage.createMany({
      data: [
        { sessionId, role: "user", content: userContent.slice(0, 16000), createdAt: userTime },
        { sessionId, role: "model", content: modelContent.slice(0, 16000), createdAt: modelTime },
      ],
    });

    const stale = await tx.chatMessage.findMany({
      where: { sessionId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: MAX_STORED_CHAT_MESSAGES,
      select: { id: true },
    });
    if (stale.length > 0) {
      await tx.chatMessage.deleteMany({
        where: { id: { in: stale.map((row) => row.id) } },
      });
    }
  });
}

export async function clearChatHistory(sessionId: string): Promise<void> {
  await prisma.chatMessage.deleteMany({ where: { sessionId } });
}
