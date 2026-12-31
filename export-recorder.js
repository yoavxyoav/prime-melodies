// Capture exactly the requested number of output frames for WAV export.
class ExportRecorder extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.remaining = Math.round(options.processorOptions.seconds * sampleRate);
    this.pcm = new Int16Array(4096);
    this.used = 0;
  }

  flush() {
    if (!this.used) return;
    const chunk = this.pcm.slice(0, this.used);
    this.port.postMessage({ type: "chunk", data: chunk.buffer }, [chunk.buffer]);
    this.used = 0;
  }

  process(inputs) {
    const input = inputs[0];
    const left = input?.[0], right = input?.[1] || left;
    const frames = Math.min(this.remaining, left?.length || 128);
    for (let i = 0; i < frames; i++) {
      for (const channel of [left, right]) {
        const value = Math.max(-1, Math.min(1, channel?.[i] || 0));
        this.pcm[this.used++] = value < 0 ? Math.round(value * 32768) : Math.round(value * 32767);
      }
      if (this.used === this.pcm.length) this.flush();
    }
    this.remaining -= frames;
    if (this.remaining <= 0) {
      this.flush();
      this.port.postMessage({ type: "done" });
      return false;
    }
    return true;
  }
}

registerProcessor("prime-export-recorder", ExportRecorder);
