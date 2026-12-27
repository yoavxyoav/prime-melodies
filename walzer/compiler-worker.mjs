// Adapted from Walzer's web/compiler.worker.ts. Supply the host BPM before
// compiling so beat-based notes, envelopes and synced effects use one clock.
import { evaluate } from "walzer-src/core/run.ts";
import { compileProgram } from "walzer-src/score/compile.ts";
import { registerSampleMaps, registerSamplePacks } from "walzer-src/score/packs.ts";

self.onmessage = ({ data: { port } }) => {
  port.onmessage = ({ data: { source, bpm, packs, maps } }) => {
    try {
      registerSamplePacks(packs);
      registerSampleMaps(maps);
      const program = evaluate(source);
      const { score, sources, deferred, warnings, needs, needsMaps, needsOptIn } =
        compileProgram({ ...program, bpm });
      port.postMessage({ score, sources, deferred, warnings, needs, needsMaps, needsOptIn });
    } catch (error) {
      port.postMessage({ error: error.message || String(error) });
    }
  };
};
