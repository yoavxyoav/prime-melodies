const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

class Element {
  constructor() {
    this.children = []; this.listeners = {}; this.style = {}; this.clientWidth = 560;
    this.hidden = false; this.textContent = ""; this.value = "";
  }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  addEventListener(type, listener) { this.listeners[type] = listener; }
  setAttribute() {}
  focus() {}
  querySelector(selector) { return this.parts?.[selector]; }
}

test("the arrangement colors a lane and schedules its recorded stems together", async () => {
  let recorderCount = 0, id = 0, stoppedSynth = false;
  class Recorder {
    static isTypeSupported() { return true; }
    constructor(_stream, options) { this.mimeType = options.mimeType; this.state = "inactive"; recorderCount++; }
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      this.ondataavailable({ data: new Blob(["recorded audio"]) });
      this.onstop();
    }
  }
  const storage = new Map();
  const root = new Element(); root.parts = {};
  for (const selector of [".arr-rows", ".arr-ruler", ".arr-record", ".arr-play", ".arr-stop",
    ".arr-status", ".arr-head", ".arr-export-note", ".arr-time", ".arr-scroll", ".arr-clear",
    ".arr-bounce-open", ".arr-bounce", ".arr-bounce-from", ".arr-bounce-to", ".arr-bounce-target",
    ".arr-bounce-stage", ".arr-bounce-stems-field", ".arr-bounce-stems", ".arr-bounce-creator", ".arr-bounce-license", ".arr-bounce-start", ".arr-bounce-cancel"])
    root.parts[selector] = new Element();
  const starts = [], destinations = [];
  const node = () => ({ gain: { setTargetAtTime() {} }, connect(target) { return target; }, disconnect() {} });
  const context = {
    currentTime: 0,
    createGain: node,
    createMediaStreamDestination: () => ({ stream: { getTracks: () => [{ stop() {} }] } }),
    createBufferSource: () => ({ connect(to) { destinations.push(to); }, disconnect() {}, start(time, offset) { starts.push({ time, offset }); }, stop() {} }),
    async decodeAudioData() {
      context.currentTime += 0.01; // decoding each stem takes time
      const samples = new Float32Array(4800); samples[100] = 0.7;
      return { numberOfChannels: 1, length: samples.length, sampleRate: 48000, duration: 0.1,
        getChannelData: () => samples };
    },
    async resume() {},
  };
  const scope = {
    window: { MediaRecorder: Recorder }, MediaRecorder: Recorder, Blob, Float32Array,
    ResizeObserver: class { observe() {} }, indexedDB: { open() { throw Error("unavailable"); } },
    requestAnimationFrame() {}, document: { createElement: () => new Element() },
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    crypto: { randomUUID: () => String(++id) }, setTimeout, URL,
  };
  runInNewContext(readFileSync(join(__dirname, "arrangement.js"), "utf8"), scope);
  let playingSynth = false;
  const arrangement = scope.window.PrimeArrangement.create({ root, context,
    taps: { a: node(), b: node(), master: node() }, channels: ["a", "b"],
    names: { a: "A", b: "B", master: "Master" }, isGuest: false, exportAllowed: true,
    heard: () => true, onPlay: () => { playingSynth = true; },
    onStop: () => { stoppedSynth = true; playingSynth = false; },
    isPlaying: () => playingSynth, inputs: { a: ({}), b: ({}) }, output: node() });
  await new Promise(setImmediate);
  const firstRow = root.parts[".arr-rows"].children[0];
  const color = firstRow.children[0].children[1];
  color.value = "#123456"; color.listeners.input();
  assert.equal(JSON.parse(storage.get("prime-melodies-arrangement-colors")).a, "#123456");

  root.parts[".arr-record"].listeners.click();
  assert.equal(recorderCount, 3);
  context.currentTime = 1;
  root.parts[".arr-record"].listeners.click();
  await new Promise(setImmediate);
  assert.equal(firstRow.children[1].children[0].style.borderColor, "#123456");

  await arrangement.togglePlayback();
  assert.equal(stoppedSynth, true);
  assert.equal(starts.length, 2); // master is a reference, not a doubled stem
  assert.equal(starts[0].time, starts[1].time);
  assert.equal(starts[0].offset, 0);
  assert.equal(destinations.length, 2); // recorded stems now enter their mixer channels
  arrangement.togglePlayback();
});
