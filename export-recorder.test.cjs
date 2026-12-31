const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

test("the worklet starts at an absolute frame and captures the exact requested range", () => {
  let Recorder;
  const messages = [];
  const scope = {
    sampleRate: 48000, currentFrame: 0, Int16Array,
    AudioWorkletProcessor: class { constructor() { this.port = { postMessage: message => messages.push(message) }; } },
    registerProcessor: (_name, constructor) => { Recorder = constructor; },
  };
  runInNewContext(readFileSync(join(__dirname, "export-recorder.js"), "utf8"), scope);
  const recorder = new Recorder({ processorOptions: { seconds: 4 / 48000, startFrame: 130 } });
  const block = [Float32Array.from({ length: 128 }, (_, i) => i / 128)];
  assert.equal(recorder.process([block]), true);
  assert.equal(messages.length, 0);
  scope.currentFrame = 128;
  assert.equal(recorder.process([block]), false);
  assert.equal(messages.at(-1).type, "done");
  const pcm = new Int16Array(messages[0].data);
  assert.equal(pcm.length, 8);
  assert.equal(pcm[0], Math.round(2 / 128 * 32767));
  assert.equal(pcm[6], Math.round(5 / 128 * 32767));
});
