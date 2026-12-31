// Capture exactly the requested number of output frames for WAV export.
class ExportRecorder extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.remaining = Math.round(options.processorOptions.seconds * sampleRate);
    // An absolute AudioContext frame lets an arrangement render its earlier
    // clips first, so delay/reverb state is correct at the chosen in point.
    this.startFrame = Math.max(0, Math.round(options.processorOptions.startFrame || 0));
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
    const blockLength = left?.length || 128;
    const first = Math.max(0, Math.min(blockLength, this.startFrame - (typeof currentFrame === "number" ? currentFrame : 0)));
    if (first === blockLength) return true;
    const frames = Math.min(this.remaining, blockLength - first);
    for (let i = first; i < first + frames; i++) {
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
