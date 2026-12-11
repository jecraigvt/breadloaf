export const VOICE_CHAT_MAX_BYTES = 15 * 1024 * 1024;

const EXTENSION_MIME_MAP: Record<string, string> = {
  ".m4a": "audio/mp4",
  ".mp4": "audio/mp4",
  ".webm": "audio/webm",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};

export function resolveVoiceChatAudioMime(fileName: string, mimeType: string): string | null {
  const normalized = mimeType.trim().toLowerCase();
  if (normalized.startsWith("audio/")) {
    return mimeType.trim();
  }
  if (!normalized || normalized === "application/octet-stream") {
    const dotIndex = fileName.lastIndexOf(".");
    if (dotIndex !== -1) {
      const ext = fileName.slice(dotIndex).toLowerCase();
      return EXTENSION_MIME_MAP[ext] ?? null;
    }
  }
  return null;
}

export type VoiceChatValidationResult =
  | { ok: true; contentType: string }
  | { ok: false; status: 400 | 413; error: string };

export function validateVoiceChatAudio(file: {
  name: string;
  type: string;
  size: number;
}): VoiceChatValidationResult {
  if (file.size <= 0) {
    return {
      ok: false,
      status: 400,
      error: "Recording was empty. Try speaking again.",
    };
  }
  if (file.size > VOICE_CHAT_MAX_BYTES) {
    return {
      ok: false,
      status: 413,
      error: "Voice message is too long for chat. Use Dictate record for longer recordings.",
    };
  }
  const contentType = resolveVoiceChatAudioMime(file.name, file.type);
  if (!contentType) {
    return {
      ok: false,
      status: 400,
      error: "Only audio recordings can be transcribed here.",
    };
  }
  return { ok: true, contentType };
}
