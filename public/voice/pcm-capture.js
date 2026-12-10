const FRAMES_PER_CHUNK = 1600;

class PcmCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new ArrayBuffer(FRAMES_PER_CHUNK * 2);
    this.samples = new DataView(this.chunk);
    this.frames = 0;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;

    for (const sample of channel) {
      const clamped = Math.max(-1, Math.min(1, sample));
      this.samples.setInt16(this.frames * 2, clamped * (clamped < 0 ? 32768 : 32767), true);
      this.frames++;
      if (this.frames === FRAMES_PER_CHUNK) {
        this.port.postMessage(this.chunk, [this.chunk]);
        this.chunk = new ArrayBuffer(FRAMES_PER_CHUNK * 2);
        this.samples = new DataView(this.chunk);
        this.frames = 0;
      }
    }
    return true;
  }
}

registerProcessor("breadloaf-pcm-capture", PcmCapture);
