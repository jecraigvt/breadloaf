import { Modality } from "@google/genai";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentActor } from "@/lib/actor";
import { MODELS } from "@/lib/ai-models";
import { authClientKey, consumeAuthAttempt } from "@/lib/auth-rate-limit";
import { BUCKY_TRANSCRIPTION_VOCABULARY, getGeminiClient } from "@/lib/gemini-transcription";

export async function POST(request: NextRequest) {
  try {
    const actor = await getCurrentActor(request);
    const key = actor?.memberId || authClientKey(request);
    if (!await consumeAuthAttempt(`voice-live:${key}`, 30, 60 * 60 * 1000) ||
        !await consumeAuthAttempt("voice-live:site", 200, 24 * 60 * 60 * 1000)) {
      return new Response(null, { status: 429 });
    }

    const model = MODELS.liveTranscription;
    const inputAudioTranscription = {
      languageCodes: ["en-US"],
      customVocabulary: BUCKY_TRANSCRIPTION_VOCABULARY,
    };
    const token = await getGeminiClient().authTokens.create({
      config: {
        httpOptions: { apiVersion: "v1beta", timeout: 8000 },
        uses: 1,
        expireTime: new Date(Date.now() + 11 * 60 * 1000).toISOString(),
        liveConnectConstraints: {
          model,
          config: { responseModalities: [Modality.TEXT], inputAudioTranscription },
        },
      },
    });
    if (!token.name) return new Response(null, { status: 502 });

    return NextResponse.json({ token: token.name, model, inputAudioTranscription }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return new Response(null, { status: 503 });
  }
}
