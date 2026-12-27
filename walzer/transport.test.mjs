// Run with node --test walzer/transport.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

test("the audio thread cues the correct sample, cancels a paused cue, and rewinds on restart", async () => {
  const sampleRate = 48000;
  let Processor;
  const messages = [];
  const globals = {
    sampleRate, currentFrame: 0, WebAssembly,
    AudioWorkletProcessor: class { port = { postMessage: message => messages.push(message) }; },
    registerProcessor: (_, constructor) => { Processor = constructor; },
  };
  const worklet = new URL("./engine/worklet.js", import.meta.url);
  runInNewContext(await readFile(worklet, "utf8"), globals);
  const processor = new Processor();
  const send = data => processor.port.onmessage({ data });
  const render = () => {
    const block = [new Float32Array(128), new Float32Array(128)];
    processor.process([], [block]);
    globals.currentFrame += block[0].length;
    return block[0];
  };
  const module = await WebAssembly.compile(await readFile(new URL("./engine/music-engine.wasm", import.meta.url)));
  const score = { version: 2, bpm: 120, bars: 1, seconds: 2, tracks: [{ name: "probe" }], buses: [{}],
    events: [{ t: 0, d: 1, track: 0, src: { wave: "sine" }, note: 69 }] };
  await send({ type: "load", module, program: new TextEncoder().encode(JSON.stringify(score)).buffer,
    samples: {}, seconds: 2, bar: 2, lanes: [{ name: "probe", level: 1 }] });
  assert.equal(messages.at(-1).type, "ready");
  const cue = (frame, position, epoch) => send({ type: "cue", when: frame / sampleRate, position, epoch });
  await cue(192, 0, 1);
  assert.ok(render().every(value => value === 0));
  const first = render();
  assert.ok(first.slice(0, 64).every(value => value === 0));
  assert.ok(first.slice(64).some(value => value !== 0));
  assert.equal(processor.frame(processor.active), 64);

  await cue(1024, 1, 2);
  await send({ type: "pause" });
  while (globals.currentFrame < 1408) render();
  assert.equal(processor.running, false);
  assert.ok(render().every(value => value === 0));

  // A cue delivered one quantum late still lands on the sequencer's timeline.
  await cue(globals.currentFrame - 128, 4.25, 3);
  render();
  assert.equal(processor.frame(processor.active), 4.25 * sampleRate + 256);
  assert.equal(messages.filter(m => m.type === "sought").at(-1).loop, 2);

  await cue(globals.currentFrame, 0, 4);
  render();
  assert.equal(processor.frame(processor.active), 128);
  assert.equal(messages.filter(m => m.type === "sought").at(-1).loop, 0);
  await send({ type: "dispose" });
});
