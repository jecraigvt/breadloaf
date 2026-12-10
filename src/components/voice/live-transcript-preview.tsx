"use client";

import { useEffect, useRef } from "react";
import type { LiveTranscriptStatus } from "./live-transcription";

export function LiveTranscriptPreview({ text, status }: {
  text: string;
  status: LiveTranscriptStatus;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const transcript = scrollRef.current;
    if (transcript) transcript.scrollTop = transcript.scrollHeight;
  }, [text]);

  return (
    <div className="mt-3 w-full rounded border border-stone-200 bg-white/70 px-3 py-2 text-left">
      <div className="font-mono text-[10px] uppercase tracking-wider text-stone-600">Live transcript</div>
      {text && (
        <div ref={scrollRef} className="mt-1 max-h-24 overflow-y-auto break-words text-sm leading-6 text-stone-800">
          {text}
        </div>
      )}
      {status === "unavailable" && (
        <p className="mt-1 text-xs text-stone-600" role="status">
          Live preview unavailable. Your recording will still be transcribed when you stop.
        </p>
      )}
      {!text && status !== "unavailable" && (
        <p className="mt-1 text-xs text-stone-600" role="status">
          {status === "connecting" ? "Connecting live transcript…" : "Listening…"}
        </p>
      )}
    </div>
  );
}
