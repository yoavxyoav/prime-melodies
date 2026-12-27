// Keep song JavaScript in Walzer's isolated compiler. Only checked scores reach the player.
import { SandboxedCompiler } from "walzer-web/sandbox.ts";
import { checkCompiled } from "walzer-src/score/check.ts";
import { sampleMaps, samplePacks } from "walzer-src/score/packs.ts";
import { loadSamplePacks, loadSampleMaps, missingSampleMaps } from "walzer-src/score/load-packs.ts";
import { Player as WalzerPlayer } from "walzer-src/player.ts";

import { AssetLoader, decodeWithWebAudio, prepareScore } from "walzer-src/backends/assets.ts";
import { AUDIO_URL } from "walzer-src/backends/audio-url.ts";

const waveformAssets = new AssetLoader({ base: new URL("../", import.meta.url).href,
  audio: AUDIO_URL, decode: decodeWithWebAudio, cache: "walzer-samples" });
export async function waveformAudio(song) {
  return prepareScore(song, await waveformAssets.load(song.sources));
}

// The pinned player exposes immediate Play and Seek. Its worklet port also
// carries our timed cue, ordered with the upstream pause and live-edit messages.
export class Player extends WalzerPlayer {
  setMutedTracks(names) { this.engine.setMutedTracks(names); }
  cue(when, position) {
    const engine = this.engine;
    engine.finished = false;
    engine.node.port.postMessage({ type: "cue", when, position, epoch: ++engine.epoch });
  }
}

async function compileOnce(source, bpm, signal) {
  signal.throwIfAborted();
  const worker = new SandboxedCompiler();
  let cancel, timer;
  try {
    const reply = await new Promise((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
      timer = setTimeout(() => reject(new Error("Compilation timed out. Check the song for an infinite loop.")), 4000);
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = ({ message }) => reject(new Error(message || "The compiler could not start."));
      worker.postMessage({ source, bpm, packs: samplePacks(), maps: sampleMaps() });
    });
    if (reply?.error !== undefined) throw new Error(String(reply.error).slice(0, 500));
    return checkCompiled(reply, source.length);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    worker.terminate();
  }
}

export async function compileSong(source, bpm, signal, fetchMaps = true) {
  let song = await compileOnce(source, bpm, signal);
  for (let retry = 0; retry < 2; retry++) {
    const packs = (song.needs || []).filter(name => !samplePacks()[name]);
    const maps = fetchMaps ? missingSampleMaps(song.needsMaps) : [];
    if (!packs.length && !maps.length) break;
    await Promise.all([loadSamplePacks(packs), loadSampleMaps(maps)]);
    song = await compileOnce(source, bpm, signal);
  }
  return song;
}
