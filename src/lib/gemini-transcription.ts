import { GoogleGenAI } from "@google/genai";
import { MODELS } from "@/lib/ai-models";
import { withRetry } from "@/lib/openai-client";

let client: GoogleGenAI | null = null;

export const BUCKY_TRANSCRIPTION_VOCABULARY = [
  "Breadloaf Hill",
  "Bucky",
  "Ripton",
  "Vermont Route 125",
  "Craig",
  "Tom Craig",
  "Jim Craig",
  "Sandy Craig",
  "Greg Craig",
  "Wedge Room",
  "Upper Annex",
  "Lower Annex",
  "Woods Cabin",
];

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GOOGLE_AI_API_KEY;
  if (!apiKey) throw new Error("GOOGLE_AI_API_KEY is not configured");
  if (!client) client = new GoogleGenAI({ apiKey });
  return client;
}

export function normalizeGeminiAudioMimeType(mimeType: string): string {
  const normalized = mimeType.split(";", 1)[0].trim().toLowerCase();
  switch (normalized) {
    case "audio/mp4":
    case "audio/x-m4a":
      return "audio/m4a";
    case "audio/x-wav":
    case "audio/wave":
      return "audio/wav";
    case "audio/x-aac":
      return "audio/aac";
    case "audio/x-flac":
      return "audio/flac";
    case "audio/x-aiff":
      return "audio/aiff";
    default:
      return normalized;
  }
}

export function extractGeminiTranscript(response: unknown): string {
  if (!response || typeof response !== "object") return "";
  const interaction = response as {
    output_text?: unknown;
    steps?: Array<{ content?: Array<{ text?: unknown }> }>;
  };
  if (typeof interaction.output_text === "string") {
    const outputText = interaction.output_text.trim();
    if (outputText) return outputText;
  }
  return (interaction.steps || [])
    .flatMap((step) => step.content || [])
    .map((content) => (typeof content.text === "string" ? content.text : ""))
    .filter(Boolean)
    .join("\n")
    .trim();
}

export async function transcribeAudioBufferWithGemini(
  buffer: Buffer,
  mimeType: string,
  fileName = "recording"
): Promise<string> {
  const ai = getGeminiClient();
  const normalizedMimeType = normalizeGeminiAudioMimeType(mimeType);
  const audio = new Blob([new Uint8Array(buffer)], { type: normalizedMimeType });
  let uploadedFileName: string | undefined;

  try {
    let uploadedFile = await withRetry(() =>
      ai.files.upload({
        file: audio,
        config: {
          mimeType: normalizedMimeType,
          displayName: fileName,
        },
      })
    );
    uploadedFileName = uploadedFile.name;
    if (!uploadedFile.uri) {
      throw new Error("Gemini did not return a URI for the uploaded recording");
    }

    // Large recordings uploaded via the Files API may briefly remain in
    // PROCESSING before Gemini accepts them for transcription.
    const deadline = Date.now() + 60_000;
    while (uploadedFile.state === "PROCESSING" && uploadedFileName && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const fileNameToPoll = uploadedFileName;
      uploadedFile = await withRetry(() => ai.files.get({ name: fileNameToPoll }));
    }
    if (uploadedFile.state === "FAILED") {
      throw new Error(
        uploadedFile.error?.message || "Gemini could not process the uploaded recording"
      );
    }
    if (uploadedFile.state === "PROCESSING") {
      throw new Error("Gemini took too long to prepare the uploaded recording");
    }

    const interaction = await withRetry(() =>
      ai.interactions.create({
        model: MODELS.transcription,
        input: [
          {
            type: "audio",
            uri: uploadedFile.uri,
            mime_type: normalizedMimeType,
          },
        ],
        generation_config: {
          transcription_config: {
            mode: "verbatim",
            language_codes: ["en-US"],
            custom_vocabulary: BUCKY_TRANSCRIPTION_VOCABULARY,
          },
        },
        store: false,
      })
    );
    const transcript = extractGeminiTranscript(interaction);
    if (!transcript) throw new Error("Gemini returned an empty audio transcript");
    return transcript;
  } finally {
    if (uploadedFileName) {
      try {
        await ai.files.delete({ name: uploadedFileName });
      } catch (error) {
        console.warn(`[Gemini] Could not delete temporary recording ${uploadedFileName}`, error);
      }
    }
  }
}
