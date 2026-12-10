export type LiveTranscriptStatus = "connecting" | "listening" | "unavailable";

interface LiveTranscript {
  status: LiveTranscriptStatus;
  text: string;
}

interface LiveMessage {
  setupComplete?: object;
  serverContent?: {
    inputTranscription?: { text?: string };
    interimInputTranscription?: { text?: string };
  };
}

export const LIVE_ENDPOINT = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";
const SAMPLE_RATE = 16000;
const MAX_QUEUED_CHUNKS = 50;

export function startLiveTranscription(
  stream: MediaStream,
  onUpdate: (transcript: LiveTranscript) => void,
): () => void {
  const request = new AbortController();
  const queuedAudio: ArrayBuffer[] = [];
  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let capture: AudioWorkletNode | undefined;
  let socket: WebSocket | undefined;
  let ready = false;
  let finalized = "";
  let preview = "";

  function close() {
    if (request.signal.aborted) return;
    request.abort();
    clearTimeout(setupTimeout);
    queuedAudio.length = 0;
    capture?.port.close();
    capture?.disconnect();
    source?.disconnect();
    if (context && context.state !== "closed") void context.close().catch(() => {});
    socket?.close();
  }

  function unavailable() {
    if (request.signal.aborted) return;
    close();
    onUpdate({ status: "unavailable", text: preview });
  }

  const setupTimeout = setTimeout(unavailable, 12000);

  function sendAudio(chunk: ArrayBuffer) {
    if (socket?.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 256 * 1024) {
      unavailable();
      return;
    }
    const bytes = new Uint8Array(chunk);
    socket.send(JSON.stringify({
      realtimeInput: {
        audio: {
          data: btoa(String.fromCharCode(...bytes)),
          mimeType: `audio/pcm;rate=${SAMPLE_RATE}`,
        },
      },
    }));
  }

  async function connect() {
    try {
      context = new AudioContext({ sampleRate: SAMPLE_RATE });
      if (context.sampleRate !== SAMPLE_RATE) throw new Error("Unsupported sample rate");
      const audioContext = context;
      const [response] = await Promise.all([
        fetch("/api/voice/live-token", { method: "POST", signal: request.signal }),
        audioContext.audioWorklet.addModule("/voice/pcm-capture.js").then(() => {
          if (request.signal.aborted) return;
          capture = new AudioWorkletNode(audioContext, "breadloaf-pcm-capture", {
            channelCount: 1,
            channelCountMode: "explicit",
            numberOfOutputs: 0,
          });
          capture.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
            if (request.signal.aborted) return;
            if (ready) {
              sendAudio(data);
            } else {
              if (queuedAudio.length >= MAX_QUEUED_CHUNKS) queuedAudio.shift();
              queuedAudio.push(data);
            }
          };
          capture.onprocessorerror = unavailable;
          source = audioContext.createMediaStreamSource(stream);
          source.connect(capture);
          return audioContext.resume();
        }),
      ]);
      if (!response.ok) throw new Error("Live transcription token unavailable");
      const { token, model, inputAudioTranscription } = await response.json();
      if (request.signal.aborted) return;

      const connection = new WebSocket(`${LIVE_ENDPOINT}?access_token=${encodeURIComponent(token)}`);
      socket = connection;
      connection.binaryType = "arraybuffer";
      connection.onopen = () => connection.send(JSON.stringify({
        setup: {
          model: `models/${model}`,
          generationConfig: { responseModalities: ["TEXT"] },
          inputAudioTranscription,
        },
      }));
      connection.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
        if (request.signal.aborted) return;
        let message: LiveMessage;
        try {
          message = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
        } catch {
          unavailable();
          return;
        }
        if (message.setupComplete) {
          clearTimeout(setupTimeout);
          ready = true;
          onUpdate({ status: "listening", text: "" });
          queuedAudio.forEach(sendAudio);
          queuedAudio.length = 0;
        }
        const content = message.serverContent;
        if (!content?.inputTranscription && !content?.interimInputTranscription) return;
        const finalText = content.inputTranscription?.text?.trim();
        if (finalText) finalized = [finalized, finalText].filter(Boolean).join(" ");
        const interim = content.inputTranscription ? undefined : content.interimInputTranscription?.text?.trim();
        preview = [finalized, interim].filter(Boolean).join(" ");
        onUpdate({ status: "listening", text: preview });
      };
      connection.onerror = unavailable;
      connection.onclose = unavailable;
    } catch {
      unavailable();
    }
  }

  void connect();
  return close;
}
