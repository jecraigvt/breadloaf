import { NextRequest, NextResponse } from "next/server";
import { getCurrentActor } from "@/lib/actor";
import { transcribeMediaBuffer } from "@/lib/ai";
import { authClientKey, consumeAuthAttempt } from "@/lib/auth-rate-limit";
import {
  validateVoiceChatAudio,
  VOICE_CHAT_MAX_BYTES,
} from "@/lib/voice-transcribe";

export async function POST(request: NextRequest) {
  try {
    const actor = await getCurrentActor(request);
    const key = actor?.memberId || authClientKey(request);
    if (
      !(await consumeAuthAttempt(`voice-transcribe:${key}`, 40, 60 * 60 * 1000)) ||
      !(await consumeAuthAttempt("voice-transcribe:site", 300, 24 * 60 * 60 * 1000))
    ) {
      return NextResponse.json(
        { error: "Voice transcription limit reached for now. Try typing your message instead." },
        { status: 429 }
      );
    }

    if (Number(request.headers.get("content-length")) > VOICE_CHAT_MAX_BYTES + 256 * 1024) {
      return NextResponse.json(
        { error: "Voice message is too long for chat. Use Dictate record for longer recordings." },
        { status: 413 }
      );
    }

    const formData = await request.formData();
    const audio = formData.get("audio");
    if (!(audio instanceof File)) {
      return NextResponse.json(
        { error: "Only audio recordings can be transcribed here." },
        { status: 400 }
      );
    }

    const validation = validateVoiceChatAudio(audio);
    if (!validation.ok) {
      return NextResponse.json({ error: validation.error }, { status: validation.status });
    }

    const buffer = Buffer.from(await audio.arrayBuffer());
    const transcript = await transcribeMediaBuffer(
      buffer,
      validation.contentType,
      audio.name || "voice-chat.webm"
    );

    return NextResponse.json(
      { transcript },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    if (message.includes("empty audio transcript")) {
      return NextResponse.json(
        { error: "Couldn’t hear any speech in that recording. Try again." },
        { status: 422 }
      );
    }
    const status = (error as { status?: number })?.status;
    if (status === 429 || status === 503) {
      return NextResponse.json(
        { error: "Voice transcription is busy right now. Try again in a moment." },
        { status: 503 }
      );
    }
    console.error("Voice chat transcription failed:", error);
    return NextResponse.json(
      { error: "Could not transcribe that recording. Try again." },
      { status: 500 }
    );
  }
}
