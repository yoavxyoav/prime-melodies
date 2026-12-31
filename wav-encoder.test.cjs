const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { execFileSync } = require("node:child_process");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

test("arrangement WAVs carry CC BY attribution and ZIP keeps each stem", async () => {
  const scope = { Blob, TextEncoder, ArrayBuffer, DataView, Uint8Array, Int16Array, Math };
  runInNewContext(readFileSync(join(__dirname, "wav-encoder.js"), "utf8"), scope);
  const samples = [Float32Array.from([0.5, -0.5]), Float32Array.from([-0.25, 0.25])];
  const buffer = { length: 2, numberOfChannels: 2, sampleRate: 48000, getChannelData: i => samples[i] };
  const wav = scope.audioBufferExportWav(buffer, "Test Creator");
  const bytes = new Uint8Array(await wav.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  assert.equal(text.slice(0, 4), "RIFF");
  assert.equal(new DataView(bytes.buffer).getUint32(40, true), 8);
  assert.match(text, /CC BY 4\.0/);
  assert.match(text, /Test Creator/);
  const zip = await scope.audioExportZip([
    { name: "track.wav", blob: wav }, { name: "master.wav", blob: wav },
  ]);
  const zipped = new Uint8Array(await zip.arrayBuffer());
  const view = new DataView(zipped.buffer);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint32(zipped.length - 22, true), 0x06054b50);
  assert.equal(view.getUint16(zipped.length - 22 + 10, true), 2);
  const dir = mkdtempSync(join(tmpdir(), "prime-bounce-"));
  try {
    const file = join(dir, "stems.zip");
    writeFileSync(file, zipped);
    assert.match(execFileSync("unzip", ["-t", file], { encoding: "utf8" }), /No errors detected/);
    assert.deepEqual(execFileSync("unzip", ["-p", file, "master.wav"]), Buffer.from(bytes));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
