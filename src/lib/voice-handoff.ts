const HANDOFF_KEY = "__breadloafVoiceHandoff";

export type VoiceMode = "chat" | "dictate";

export interface VoiceHandoffPayload {
  file: File;
  mode: VoiceMode;
  fallbackTranscript?: string;
}

interface VoiceHandoff extends VoiceHandoffPayload {
  token: string;
}

export interface VoiceHandoffHost {
  __breadloafVoiceHandoff?: VoiceHandoff;
}

export function stageVoiceHandoff(
  file: File,
  host: VoiceHandoffHost = window as VoiceHandoffHost,
  mode: VoiceMode = "dictate",
  fallbackTranscript?: string
): string {
  const token = typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  host[HANDOFF_KEY] = { token, file, mode, fallbackTranscript };
  return token;
}

export function consumeVoiceHandoffPayload(
  token: string,
  host: VoiceHandoffHost = window as VoiceHandoffHost
): VoiceHandoffPayload | null {
  const handoff = host[HANDOFF_KEY];
  if (!handoff || handoff.token !== token) return null;
  delete host[HANDOFF_KEY];
  return {
    file: handoff.file,
    mode: handoff.mode,
    ...(handoff.fallbackTranscript !== undefined
      ? { fallbackTranscript: handoff.fallbackTranscript }
      : {}),
  };
}

export function consumeVoiceHandoff(
  token: string,
  host: VoiceHandoffHost = window as VoiceHandoffHost
): File | null {
  return consumeVoiceHandoffPayload(token, host)?.file ?? null;
}

export function parseAssistantRecordParam(value: string | null): VoiceMode | null {
  if (value === "chat") return "chat";
  if (value === "dictate" || value === "1") return "dictate";
  return null;
}

export function combineVoiceTranscriptWithDraft(draft: string, transcript: string): string {
  return [draft.trim(), transcript.trim()].filter(Boolean).join("\n");
}
