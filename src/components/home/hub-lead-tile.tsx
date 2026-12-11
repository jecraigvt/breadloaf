"use client";

import { LiveTranscriptPreview } from "@/components/voice/live-transcript-preview";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { ArrowRight, AudioLines, Loader2, Mic, Square, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  formatRecordingClock,
  RECORDING_WARN_SECONDS,
  useVoiceRecorder,
} from "@/components/voice/use-voice-recorder";
import {
  canRecordOnHub,
  isolateTileMicTap,
  microphonePermissionState,
} from "@/lib/hub-mic";
import { stageVoiceHandoff, type VoiceMode } from "@/lib/voice-handoff";

interface HubLeadTileProps {
  lbl: string;
  sub: string;
  href: string;
}

function voiceMemoName(extension: string): string {
  const stamp = new Date().toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return `Voice memo ${stamp}.${extension}`.replace(/[,:]/g, "");
}

export function HubLeadTile({ lbl, sub, href }: HubLeadTileProps) {
  const router = useRouter();
  const [checkingPermission, setCheckingPermission] = useState(false);
  const [recordingMode, setRecordingMode] = useState<VoiceMode>("chat");
  const recordingModeRef = useRef<VoiceMode>("chat");
  const liveTranscriptRef = useRef("");

  const recorder = useVoiceRecorder({
    fileName: (extension) =>
      recordingModeRef.current === "chat"
        ? `Voice question.${extension}`
        : voiceMemoName(extension),
    onComplete: (file) => {
      const token = stageVoiceHandoff(
        file,
        undefined,
        recordingModeRef.current,
        liveTranscriptRef.current.trim() || undefined
      );
      router.push(`/assistant?voice=${encodeURIComponent(token)}`);
    },
  });

  useEffect(() => {
    liveTranscriptRef.current = recorder.liveTranscript;
  }, [recorder.liveTranscript]);

  const handleVoiceTap = async (
    event: React.MouseEvent<HTMLButtonElement>,
    mode: VoiceMode
  ) => {
    // Keep recording taps isolated from any parent navigation and bubbling.
    isolateTileMicTap(event);
    if (checkingPermission || recorder.starting || recorder.recording) return;

    recordingModeRef.current = mode;
    setRecordingMode(mode);
    setCheckingPermission(true);
    const permission = await microphonePermissionState();
    if (!canRecordOnHub(permission)) {
      setCheckingPermission(false);
      router.push(`/assistant?record=${mode}`);
      return;
    }

    const started = await recorder.startRecording();
    setCheckingPermission(false);
    if (!started && !recorder.error) router.push(`/assistant?record=${mode}`);
  };

  const isBusy = checkingPermission || recorder.starting;
  const isChatMode = recordingMode === "chat";
  const showOverlay = checkingPermission || recorder.starting || recorder.recording || Boolean(recorder.error);
  const overlay = showOverlay && typeof document !== "undefined"
    ? createPortal(
        <div
          className="fixed inset-0 z-[100] flex items-end justify-center bg-stone-950/55 p-4 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label={isChatMode ? "Talk to Bucky" : "Dictate a record"}
        >
          <div className="w-full max-w-sm border border-stone-300 bg-[#f5efe4] p-5 shadow-2xl">
            {recorder.error ? (
              <>
                <div className="flex items-start gap-3">
                  {isChatMode ? (
                    <Mic size={20} className="mt-0.5 shrink-0 text-red-700" />
                  ) : (
                    <AudioLines size={20} className="mt-0.5 shrink-0 text-red-700" />
                  )}
                  <p className="text-sm leading-6 text-stone-700">{recorder.error}</p>
                </div>
                <div className="mt-5 grid grid-cols-2 gap-2">
                  <button type="button" className="btn-quiet !mt-0" onClick={recorder.clearError}>Close</button>
                  <button type="button" className="btn-ember" onClick={() => router.push(`/assistant?record=${recordingMode}`)}>Open Bucky</button>
                </div>
              </>
            ) : recorder.recording ? (
              <>
                <div className="flex items-center gap-3">
                  <span
                    className={`h-3 w-3 shrink-0 animate-pulse rounded-full ${
                      isChatMode ? "bg-green-700" : "bg-red-600"
                    }`}
                  />
                  <div>
                    <div
                      className={`font-mono text-xs uppercase tracking-[0.18em] ${
                        isChatMode ? "text-green-800" : "text-red-700"
                      }`}
                    >
                      {isChatMode ? "Listening" : "Recording dictation"} {formatRecordingClock(recorder.seconds)}
                    </div>
                    <p className="mt-2 text-sm text-stone-600">
                      {isChatMode
                        ? "Ask Bucky anything. Stop when you’re done and Bucky will answer right away."
                        : "Speak naturally. Stop when you’re done to save this recording to the family record."}
                    </p>
                  </div>
                </div>
                <LiveTranscriptPreview text={recorder.liveTranscript} status={recorder.liveStatus} />
                {recorder.seconds >= RECORDING_WARN_SECONDS && (
                  <p className="mt-3 text-sm text-amber-800">
                    {isChatMode
                      ? "Wrap up soon so Bucky can catch your whole question."
                      : "Wrap up soon so Bucky can listen to the whole recording."}
                  </p>
                )}
                <div className="mt-5 grid grid-cols-2 gap-2">
                  <button type="button" className="btn-quiet !mt-0 flex items-center justify-center gap-2" onClick={() => recorder.stopRecording(true)}>
                    <X size={14} /> Cancel
                  </button>
                  <button
                    type="button"
                    className={
                      isChatMode
                        ? "mt-0 flex items-center justify-center gap-2 rounded-[3px] bg-[#2c4c35] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#1e3826]"
                        : "btn-ember flex items-center justify-center gap-2"
                    }
                    onClick={() => recorder.stopRecording(false)}
                  >
                    <Square size={13} fill="currentColor" /> {isChatMode ? "Ask Bucky" : "Save dictation"}
                  </button>
                </div>
              </>
            ) : (
              <div className="py-5 text-center">
                <Loader2 size={26} className="mx-auto animate-spin text-green-800" />
                <p className="mt-3 font-serif text-xl text-stone-800">Opening the microphone&hellip;</p>
              </div>
            )}
          </div>
        </div>,
        document.body
      )
    : null;

  return (
    <>
      <div className="tile-text tile-lead fg-bucky-lead relative">
        <Link href={href} className="fg-bucky-link">
          <div className="lbl">Sec. {lbl}</div>
          <div>
            <div className="big">Bucky</div>
            <div
              style={{
                marginTop: 6,
                fontFamily: "var(--mono)",
                fontSize: 10,
                letterSpacing: "0.14em",
                textTransform: "uppercase",
                color: "var(--muted)",
              }}
            >
              {sub}
            </div>
          </div>
          <ArrowRight className="fg-bucky-arrow" size={22} aria-hidden="true" />
        </Link>
        <div className="fg-bucky-voice-actions">
          <button
            type="button"
            onClick={(event) => void handleVoiceTap(event, "chat")}
            className={`fg-hub-voice-btn fg-hub-voice-chat ${isBusy ? "opacity-50" : ""}`}
            aria-label="Talk to Bucky by voice"
            aria-disabled={isBusy}
            disabled={isBusy}
          >
            {isBusy && isChatMode
              ? <Loader2 size={15} className="animate-spin" aria-hidden="true" />
              : <Mic size={15} aria-hidden="true" />}
            <span>Talk to Bucky</span>
          </button>
          <button
            type="button"
            onClick={(event) => void handleVoiceTap(event, "dictate")}
            className={`fg-hub-voice-btn fg-hub-voice-dictate ${isBusy ? "opacity-50" : ""}`}
            aria-label="Dictate a record for the archive"
            aria-disabled={isBusy}
            disabled={isBusy}
          >
            {isBusy && !isChatMode
              ? <Loader2 size={15} className="animate-spin" aria-hidden="true" />
              : <AudioLines size={15} aria-hidden="true" />}
            <span>Dictate record</span>
          </button>
        </div>
      </div>
      {overlay}
    </>
  );
}
