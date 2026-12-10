import { NextRequest, NextResponse } from "next/server";
import { getCurrentActor, getDoorFamily } from "@/lib/actor";
import {
  BUCKY_CHAT_COOKIE,
  clearChatHistory,
  loadChatHistory,
  resolveChatSessionKey,
} from "@/lib/bucky-chat-session";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const doorFamily = await getDoorFamily(request);
  if (!doorFamily) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const actor = await getCurrentActor(request);
  const session = resolveChatSessionKey({
    actor,
    existingCookieToken: request.cookies.get(BUCKY_CHAT_COOKIE)?.value,
    createIfMissing: false,
  });

  if (!session.sessionId) {
    return NextResponse.json({ messages: [] });
  }

  const messages = await loadChatHistory(session.sessionId);
  return NextResponse.json({ messages });
}

export async function DELETE(request: NextRequest) {
  const doorFamily = await getDoorFamily(request);
  if (!doorFamily) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const actor = await getCurrentActor(request);
  const session = resolveChatSessionKey({
    actor,
    existingCookieToken: request.cookies.get(BUCKY_CHAT_COOKIE)?.value,
    createIfMissing: false,
  });

  if (session.sessionId) {
    await clearChatHistory(session.sessionId);
  }

  const response = NextResponse.json({ cleared: true });
  if (actor?.verified !== true && request.cookies.get(BUCKY_CHAT_COOKIE)?.value) {
    response.cookies.set(BUCKY_CHAT_COOKIE, "", {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 0,
    });
  }
  return response;
}
