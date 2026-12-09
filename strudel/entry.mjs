// The Strudel live-coding engine, bundled for Prime Melodies' Strudel view.
// Build: npm install && npm run build  (writes strudel.js next to this file)
//
// It plays through the page's own AudioContext and into the page's master bus, so
// Strudel and the sequencer share one clock and one volume.
import * as core from '@strudel/core';
import { evalScope } from '@strudel/core';
import { transpiler } from '@strudel/transpiler';
import {
  setAudioContext,
  getSuperdoughAudioController,
  initAudio,
  registerSound,
  registerSynthSounds,
  onTriggerSample,
  samples,
  webaudioOutput,
} from '@strudel/webaudio';
import { StrudelMirror, themes } from '@strudel/codemirror';
import gmPresets from '@strudel/soundfonts/gm.mjs';
import { undo, redo, isolateHistory } from '@codemirror/commands';

// the editor's colour themes, by name, for the view's Editor menu
export const strudelThemes = Object.keys(themes);

const SAMPLE_MAPS = ['Dirt-Samples', 'tidal-drum-machines', 'piano', 'vcsl', 'mridangam', 'uzu-drumkit'];

// audioContext: the page's context. output: the node Strudel's sound goes into.
// root: the element the editor fills. canvas: where .pianoroll() and friends draw.
// sampleUrl(name): the URL of a sample map JSON.
// gmFiles: the page's General MIDI instruments in program order (gmFiles[0] is program 1), and gmUrl(file) the
// URL of one: a JSON of note name -> base64 MP3. Strudel's gm_* sounds play from these instead of its own soundfonts.
export async function createStrudel({ audioContext, output, root, canvas, sampleUrl, gmFiles, gmUrl, initialCode, onError, onToggle }) {
  setAudioContext(audioContext);
  // Strudel's mix goes to its own output gain, which normally feeds the speakers: send it to the page's bus instead.
  const out = getSuperdoughAudioController().output;
  out.destinationGain.disconnect();
  out.destinationGain.connect(output);
  const prebake = async () => {
    await Promise.all([
      evalScope(
        core,
        import('@strudel/draw'),
        import('@strudel/mini'),
        import('@strudel/tonal'),
        import('@strudel/webaudio'),
        import('@strudel/codemirror'),
      ),
      registerSynthSounds(),
      registerGm(gmFiles, gmUrl, onError),
      initAudio(),
      ...SAMPLE_MAPS.map((m) => samples(sampleUrl(m)).catch((e) => onError?.(e))),
    ]);
  };
  const editor = new StrudelMirror({
    root,
    initialCode,
    prebake,
    transpiler,
    onSchedule: webaudioOutput,
    getTime: () => audioContext.currentTime,
    drawContext: canvas.getContext('2d'),
    drawTime: [-2, 2],
    solo: false,
    bgFill: false,
    onToggle,
    onEvalError: (e) => onError?.(e),
  });
  await editor.prebaked;
  // the code's own undo and redo (the editor's history), for the view's buttons
  editor.undo = () => undo(editor.editor);
  editor.redo = () => redo(editor.editor);
  // Code put in from outside (Random, a patch) is an undo step of its own, never merged with typing just before it.
  editor.setCode = (code) => {
    const view = editor.editor;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: code }, annotations: isolateHistory.of('full') });
  };
  // load the GM instruments a piece of code names before it plays, so their first notes aren't late
  editor.preloadGm = (code) => Promise.all([...new Set(code.match(/\bgm_[a-z0-9_]+/g) || [])].map((s) => gmBanks.load(s)));
  return editor;
}

// Each of Strudel's gm_* names, mapped by its General MIDI program to the page's file for that program.
// Strudel's preset files are named by program: '0040_…' is program 4 (counting from 0).
const gmBanks = { files: {}, cache: {}, url: null, load: (s) => Promise.resolve(null) };
function registerGm(gmFiles, gmUrl, onError) {
  if (!gmFiles?.length) return;
  gmBanks.url = gmUrl;
  gmBanks.load = (s) => {
    const file = gmBanks.files[s];
    if (!file) return Promise.resolve(null);
    return (gmBanks.cache[file] ??= fetch(gmUrl(file))
      .then((r) => {
        if (!r.ok) throw new Error(`${s}: ${r.status} loading ${file}`);
        return r.json();
      })
      .then((j) => Object.fromEntries(Object.entries(j).map(([note, b64]) => [note, [`data:audio/mpeg;base64,${b64}`]])))
      .catch((e) => {
        delete gmBanks.cache[file];
        onError?.(e);
        throw e;
      }));
  };
  for (const [s, presets] of Object.entries(gmPresets)) {
    const program = parseInt(presets[0].slice(0, 3), 10);
    if (!gmFiles[program]) continue;
    gmBanks.files[s] = gmFiles[program];
    registerSound(s, async (t, value, onended) => onTriggerSample(t, value, onended, await gmBanks.load(s)), {
      type: 'soundfont',
      prebake: true,
    });
  }
}
