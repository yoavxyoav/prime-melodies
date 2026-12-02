// Prime Melodies plugin slot: runs one VIBE FM firmware (.wasm) inside an AudioWorklet.
// The firmware interface it speaks (the vibe_wasm_* exports, the env.vibe_host_* imports, the io and transport layouts)
// is the one published in the VIBE FM SDK, Apache-2.0, Copyright 2026 Sven Trogus (zvenson):
// https://github.com/Vibe-FM-SDK/vibe-fm-sdk (sdk/src/vibe_sdk.c, tools/wasmtest.mjs). This host is written for Prime Melodies.

const BLOCK = 128, MAX_BLOCK = 256, SCREEN = 480 * 320;

// Firmwares are built with shared memory (for hosts that run their audio on another thread). One thread runs everything
// here, so the memory is switched to ordinary memory before compiling: the same code, bit for bit the same sound, and the
// page needs no cross-origin isolation headers.
function unshare(bytes) {
  const b = new Uint8Array(bytes); let p = 8;
  const leb = () => { let n = 0, s = 0, c; do { c = b[p++]; n += (c & 127) * 2 ** s; s += 7; } while (c & 128); return n; };
  if (b[0] !== 0 || b[1] !== 0x61 || b[2] !== 0x73 || b[3] !== 0x6d) throw new Error("not a WebAssembly file");
  while (p < b.length) {
    const id = b[p++], n = leb(), end = p + n;
    if (id === 5 && leb() >= 1) b[p] &= ~2; // the memory section: its first memory's flags
    if (id === 2) { // an imported memory: the same flag on its limits
      for (let i = leb(); i > 0; i--) {
        p += leb(); p += leb(); const kind = b[p++];
        if (kind === 0) leb();
        else if (kind === 1) { p++; const f = b[p++]; leb(); if (f & 1) leb(); }
        else if (kind === 2) { const f = b[p]; b[p++] = f & ~2; leb(); if (f & 1) leb(); }
        else if (kind === 3) p += 2;
        else break;
      }
    }
    p = end;
  }
  return b;
}

class VibeHost extends AudioWorkletProcessor {
  constructor() {
    super();
    this.e = null; this.err = ""; this.files = new Map(); this.view = false; this.blocks = 0;
    this.queue = []; // events waiting for their time (seconds on the audio clock)
    this.tp = { playing: 0, bpm: 120, beat: 0 }; // where the piece is, for the firmware's vibe_transport()
    this.port.onmessage = ev => this.take(ev.data);
  }
  post(m, transfer) { this.port.postMessage(m, transfer || []); }
  take(m) {
    if (m.type === "load") return this.load(m);
    if (m.type === "view") { this.view = !!m.on; return; }
    if (m.type === "unload") { this.e = null; this.queue = []; return; }
    if (!this.e) return;
    if (m.at && m.at > currentTime) { this.queue.push(m); this.queue.sort((a, b) => a.at - b.at); return; }
    this.apply(m);
  }
  apply(m) {
    const e = this.e;
    try {
      if (m.type === "ev") e.vibe_wasm_event(m.ev[0], m.ev[1], m.ev[2], m.ev[0] === 3 ? 0 : m.ev[3] || 0, m.ev[4] || 0);
      else if (m.type === "pos") { this.tp.playing = m.playing ? 1 : 0; if (m.bpm > 0) this.tp.bpm = m.bpm; if (m.beat !== undefined) this.tp.beat = m.beat; }
    } catch (x) { this.fail(x); }
  }
  load(m) {
    this.e = null; this.queue = []; this.err = "";
    this.files = new Map(Object.entries(m.files || {}).map(([k, v]) => [k, new Uint8Array(v)]));
    let inst;
    const mem = () => inst.exports.memory.buffer;
    const text = (p, n) => { let s = ""; const a = new Uint8Array(mem(), p, n); for (let i = 0; i < n; i++) s += String.fromCharCode(a[i]); return s; };
    const env = {
      vibe_host_log: (p, n) => this.post({ type: "log", text: text(p, n) }),
      vibe_host_request: w => this.post({ type: "request", what: w }),
      // Storage (SDK 3/4): the firmware's own files, kept by the page per firmware. 0 read, 1 write, 2 size, 3 delete,
      // 4 list, 5 read from an offset. Everything newer (media, device info, scales) answers -1, "this host has none".
      vibe_host_store: (op, np, nl, dp, len) => {
        const name = text(np, nl), f = this.files.get(name);
        if (op === 0) { if (!f) return -1; const n = Math.min(len, f.length); new Uint8Array(mem(), dp, n).set(f.subarray(0, n)); return n; }
        if (op === 1) { const c = new Uint8Array(mem(), dp, len).slice(); this.files.set(name, c); this.post({ type: "store", name, data: c.buffer }); return 0; }
        if (op === 2) return f ? f.length : -1;
        if (op === 3) { if (!f) return -1; this.files.delete(name); this.post({ type: "store", name, data: null }); return 0; }
        if (op === 4) {
          let out = "";
          for (const k of [...this.files.keys()].sort()) { if (out.length + k.length + 1 > len) break; out += k + "\n"; }
          const a = new Uint8Array(mem(), dp, out.length); for (let i = 0; i < out.length; i++) a[i] = out.charCodeAt(i) & 255;
          return out.length;
        }
        if (op === 5) {
          if (!f) return -1;
          const off = new DataView(mem()).getUint32(dp, true), n = Math.max(0, Math.min(len, f.length - off));
          if (n) new Uint8Array(mem(), dp, n).set(f.subarray(off, off + n));
          return n;
        }
        return -1;
      },
    };
    try {
      inst = new WebAssembly.Instance(new WebAssembly.Module(unshare(m.bytes)), { env });
      const e = inst.exports;
      for (const k of ["memory", "vibe_wasm_init", "vibe_wasm_event", "vibe_wasm_audio", "vibe_wasm_io", "vibe_wasm_draw"])
        if (!e[k]) throw new Error(`this is not a VIBE FM firmware (it has no ${k})`);
      this.e = e;
      e.vibe_wasm_init(sampleRate);
      this.tpPtr = e.vibe_wasm_transport ? e.vibe_wasm_transport() : 0;
      this.post({ type: "ready", sdk: e.vibe_sdk_version ? e.vibe_sdk_version() : 0, params: e.vibe_wasm_param_count ? e.vibe_wasm_param_count() : 0 });
      this.send(true);
    } catch (x) { this.fail(x); }
  }
  fail(x) {
    this.e = null; this.queue = [];
    this.err = x && x.message ? x.message : String(x);
    this.post({ type: "error", text: this.err });
  }
  // The firmware's display, its button and pad lights and its soft-key captions, for the page to draw.
  send(force) {
    const e = this.e; if (!e || (!this.view && !force)) return; // nobody looking: no drawing (hosts may skip it)
    const fb = e.vibe_wasm_draw();
    const px = new Uint16Array(SCREEN); px.set(new Uint16Array(e.memory.buffer, fb, SCREEN));
    const msg = { type: "frame", px: px.buffer };
    if (e.vibe_wasm_leds) {
      const p = e.vibe_wasm_leds(), u = new Uint32Array(e.memory.buffer, p, 82), f = new Float32Array(e.memory.buffer, p, 82);
      msg.pads = Array.from({ length: 16 }, (_, i) => [u[i], f[16 + i]]);
      msg.btns = Array.from({ length: 25 }, (_, i) => [u[32 + i], f[57 + i]]);
    }
    if (e.vibe_wasm_labels) {
      const a = new Uint8Array(e.memory.buffer, e.vibe_wasm_labels(), 25 * 8);
      msg.labels = Array.from({ length: 25 }, (_, i) => { let s = ""; for (let k = 0; k < 7 && a[i * 8 + k]; k++) s += String.fromCharCode(a[i * 8 + k]); return s; });
    }
    this.post(msg, [px.buffer]);
  }
  process(_, outputs) {
    const out = outputs[0], L = out[0], R = out[1] || out[0];
    const e = this.e;
    if (!e) { L.fill(0); if (R !== L) R.fill(0); return true; }
    while (this.queue.length && this.queue[0].at <= currentTime + BLOCK / sampleRate) this.apply(this.queue.shift());
    if (!this.e) return true;
    const n = Math.min(L.length, MAX_BLOCK);
    try {
      if (this.tpPtr) { // the piece's position at this block's first frame (quarter notes), as a DAW gives it
        const dv = new DataView(e.memory.buffer), t = this.tp;
        dv.setInt32(this.tpPtr, 1, true); dv.setInt32(this.tpPtr + 4, t.playing, true); dv.setFloat32(this.tpPtr + 8, t.bpm, true);
        dv.setInt32(this.tpPtr + 12, 4, true); dv.setInt32(this.tpPtr + 16, 4, true);
        dv.setFloat64(this.tpPtr + 24, t.beat, true); dv.setFloat64(this.tpPtr + 32, Math.floor(t.beat / 4) * 4, true);
        dv.setInt32(this.tpPtr + 40, 0, true);
        if (t.playing) t.beat += n / sampleRate * t.bpm / 60;
      }
      e.vibe_wasm_audio(n, 0);
      const io = new Float32Array(e.memory.buffer, e.vibe_wasm_io(), MAX_BLOCK * 3);
      L.set(io.subarray(MAX_BLOCK, MAX_BLOCK + n));
      if (R !== L) R.set(io.subarray(MAX_BLOCK * 2, MAX_BLOCK * 2 + n));
      if (++this.blocks % 12 === 0) this.send(false); // about 30 pictures a second at 48 kHz
    } catch (x) { this.fail(x); L.fill(0); if (R !== L) R.fill(0); }
    return true;
  }
}
registerProcessor("vibe-host", VibeHost);
