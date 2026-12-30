// The arrangement is drawn from the same checked score the player consumes.
import { compileSong, waveformAudio } from "./runtime/player.js";
import { songTracks, randomTrackEdit, addTrackEdit, emptyTrackMap, removeTrackEdit, volumeEdit, laneLevels } from "./runtime/random-tracks.js";
export { trackTypes } from "./runtime/random-tracks.js";

const colors = ["#efa950", "#66c9c4", "#bc9add", "#8dc287", "#e68e92", "#81aee0"];
const element = (tag, cls, text) => {
  const el = document.createElement(tag);
  el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
};

export function createTracksView(pane, { randomize, mixChanged, applyEdit, previewLevel, status, editor, highlight }) {
  const rows = pane.querySelector(".wallanes"), meta = pane.querySelector(".walmeta");
  let score, source, scoredSource, sections = [], lanes = [], timer, pending, busy = false;
  let display = "wave", compiled, worker, generation = 0, summary = "";
  const muted = new Set(), solo = new Set();
  const trackColors = new Map();
  function colorFor(name) {
    if (!trackColors.has(name)) {
      const i = trackColors.size;
      trackColors.set(name, colors[i] ?? `hsl(${Math.round(i * 137.508) % 360} 62% 72%)`);
    }
    return trackColors.get(name);
  }
  function alignHighlight() {
    highlight.style.width = editor.clientWidth + "px";
    highlight.scrollTop = editor.scrollTop;
    highlight.scrollLeft = editor.scrollLeft;
  }
  editor.addEventListener("scroll", alignHighlight, { passive: true });
  new ResizeObserver(alignHighlight).observe(editor);
  function paintCode() {
    // A helper reused by several tracks has no single lane color.
    const ranges = new Map();
    for (const { name, ranges: spans } of sections) {
      colorFor(name);
      for (const { from, to } of spans) {
        const key = from + ":" + to, prior = ranges.get(key);
        ranges.set(key, { from, to, name: !prior || prior.name === name ? name : null });
      }
    }
    const content = document.createDocumentFragment();
    let end = 0;
    for (const { from, to, name } of [...ranges.values()].sort((a,b) => a.from - b.from)) {
      if (name === null || from < end) continue;
      content.append(source.slice(end, from));
      const span = element("span", "", source.slice(from, to));
      span.dataset.track = name;
      span.style.color = colorFor(name);
      content.append(span);
      end = to;
    }
    content.append(source.slice(end), "\u200b");
    highlight.replaceChildren(content);
    editor.parentElement.classList.add("highlighted");
    alignHighlight();
  }

  function mix() {
    const names = lanes.map(lane => lane.name);
    for (const set of [muted, solo])
      for (const name of set) if (!names.includes(name)) set.delete(name);
    const silent = names.filter(n => muted.has(n) || (solo.size && !solo.has(n)));
    for (const lane of lanes) {
      lane.row.classList.toggle("quiet", silent.includes(lane.name));
      lane.mute.setAttribute("aria-pressed", String(muted.has(lane.name)));
      lane.solo.setAttribute("aria-pressed", String(solo.has(lane.name)));
    }
    mixChanged(silent);
  }
  function action(title, label, handler) {
    const b = element("button", "hw", label);
    b.type = "button"; b.title = title; b.setAttribute("aria-label", title);
    b.addEventListener("click", handler);
    return b;
  }
  function draw(lane) {
    const { canvas, events, color } = lane;
    const w = canvas.clientWidth, h = canvas.clientHeight, dpr = window.devicePixelRatio || 1;
    if (!w || !h) return;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    const g = canvas.getContext("2d");
    g.scale(dpr, dpr);
    const beats = score.bars * (score.beatsPerBar || 4);
    const stride = Math.max(1, 2 ** Math.ceil(Math.log2(beats * 10 / w)));
    for (let i = 0; i < beats; i += stride) {
      g.fillStyle = i % (score.beatsPerBar || 4) ? "#262c34" : "#47505a";
      g.fillRect(Math.floor(i * w / beats), 0, 1, h);
    }
    if (display === "wave") {
      g.fillStyle = "#434b54"; g.fillRect(0, h / 2, w, 1);
      const wave = lane.wave;
      if (!wave || !wave.peak) return;
      const bins = wave.min.length, scale = (h * 0.44) / wave.peak;
      g.fillStyle = color;
      for (let x = 0; x < w; x++) {
        const from = Math.floor(x * bins / w), to = Math.min(bins, Math.ceil((x + 1) * bins / w));
        let low = 0, high = 0;
        for (let i = from; i < to; i++) { low = Math.min(low, wave.min[i]); high = Math.max(high, wave.max[i]); }
        if (high !== low) g.fillRect(x, h / 2 - high * scale, 1, Math.max(1, (high - low) * scale));
      }
      return;
    }
    let lo = Infinity, hi = -Infinity;
    for (const e of events) { const note = e.note ?? 48; lo = Math.min(lo, note); hi = Math.max(hi, note); }
    g.fillStyle = color;
    for (const e of events) {
      const y = hi === lo ? 0.5 : (hi - (e.note ?? 48)) / (hi - lo);
      g.fillRect(e.t / score.seconds * w, 6 + y * (h - 18), Math.max(2, e.d / score.seconds * w - 1.5), 6);
    }
  }
  const observer = new ResizeObserver(() => { if (score) lanes.forEach(draw); });
  observer.observe(pane);

  function stopRender() {
    generation++;
    worker?.terminate(); worker = null;
  }
  async function renderWaves() {
    stopRender();
    if (!compiled || display !== "wave" || lanes.every(l => l.wave)) return;
    const id = generation;
    meta.textContent = "Rendering waveforms…";
    function failed(message) {
      if (generation !== id) return;
      stopRender();
      meta.textContent = "Waveforms unavailable · " + message;
    }
    try {
      const audio = await waveformAudio(compiled);
      if (generation !== id) return;
      worker = new Worker(new URL("./runtime/waveform.worker.js", import.meta.url), { type: "module" });
      worker.onerror = e => failed(e.message || "Renderer failed to load");
      worker.onmessage = ({data}) => {
        if (data.id !== generation) return;
        if (data.error) return failed(data.error);
        if (data.done) {
          stopRender();
          meta.textContent = audio.missing.length ? summary + " · Missing samples: " + audio.missing.join(", ") : summary;
          return;
        }
        const lane = lanes[data.track];
        lane.wave = data;
        draw(lane);
      };
      worker.postMessage({ id, score: audio.score, samples: audio.samples,
        tracks: lanes.map((_, i) => i), cacheLimit: 0 });
    } catch (error) { failed(error.message || String(error)); }
  }
  pane.querySelector(".waldisplay").addEventListener("click", e => {
    const button = e.target.closest("button[data-display]");
    if (!button || display === button.dataset.display) return;
    display = button.dataset.display;
    for (const b of pane.querySelectorAll("[data-display]")) b.setAttribute("aria-pressed", String(b === button));
    if (score) { meta.textContent = summary; lanes.forEach(draw); renderWaves(); }
  });
  function show(song) {
    compiled = song;
    scoredSource = source;
    const next = score = song.score;
    summary = meta.textContent = next.tracks.length + (next.tracks.length === 1 ? " track" : " tracks") +
      " · " + next.bars + (next.bars === 1 ? " bar" : " bars");
    const byTrack = next.tracks.map(() => []);
    for (const event of next.events) byTrack[event.track].push(event);
    const ruler = element("div", "walruler");
    const marks = Math.min(8, next.bars);
    for (let i = 0; i < marks; i++) {
      const bar = Math.floor(i * next.bars / marks);
      const mark = element("span", "", String(bar + 1));
      mark.style.left = (100 * bar / next.bars) + "%";
      ruler.append(mark);
    }
    const rulerRow = element("div", "walrow walaxis");
    rulerRow.append(element("span", "", "Bar"), ruler);
    lanes = laneLevels(next).map(({name, level}, index) => {
      const row = element("div", "walrow waltrack"), color = colorFor(name);
      row.style.setProperty("--track-color", color);
      const label = element("strong", "waltrackname", name);
      label.title = name;
      const roll = element("div", "walroll"), canvas = element("canvas", "");
      canvas.setAttribute("role", "img");
      canvas.setAttribute("aria-label", name + " timeline, " + byTrack[index].length + " notes");
      roll.append(canvas);
      const controls = element("div", "walactions");
      const toggle = set => { if (set.has(name)) set.delete(name); else set.add(name); mix(); };
      const mute = action("Mute " + name, "M", () => toggle(muted));
      const soloBtn = action("Solo " + name, "S", () => toggle(solo));
      const random = action("Random " + name, "Random", () => randomize(name));
      controls.append(mute, soloBtn);
      const track = sections.find(t => t.name === name);
      const draft = source;
      const editable = () => !busy && editor.value === draft;
      const remove = action("Remove " + name, "Remove", async () => {
        if (!editable()) return;
        const edit = removeTrackEdit(draft, track);
        const result = draft.slice(0, edit.from) + edit.replacement + draft.slice(edit.to);
        edit.empty = emptyTrackMap(result);
        try {
          // A surviving track may reference this one (for example, for ducking).
          if (!edit.empty) await compileSong(result, next.bpm, new AbortController().signal, false);
          if (editable()) applyEdit(edit, "Removed " + name);
        } catch (error) { if (editable()) status(error.message, true); }
      });
      if (track) controls.append(random, remove);
      const channel = element("div", "walchannel");
      channel.append(label);
      const slider = element("input", ""), percent = element("output", "");
      if (track) {
        const volume = element("label", "walvolume");
        volume.append("Vol ", slider, percent);
        slider.type = "range"; slider.min = 0; slider.max = 200; slider.step = 1;
        slider.setAttribute("aria-label", name + " volume");
        const readout = () => { percent.value = slider.value + "%"; slider.setAttribute("aria-valuetext", percent.value); };
        const reset = () => { slider.value = Math.round(level * 100); readout(); };
        reset();
        slider.addEventListener("input", () => {
          readout();
          if (editable()) previewLevel(name, Number(slider.value) / 100, draft);
        });
        slider.addEventListener("change", () => {
          if (!editable()) { reset(); previewLevel(name, undefined, draft); return; }
          try {
            const edit = volumeEdit(draft, track, Number(slider.value) / 100, level, byTrack[index][0]);
            applyEdit(edit, "Changed " + name + " volume");
          } catch (error) { reset(); previewLevel(name, undefined, draft); status(error.message, true); }
        });
        slider.addEventListener("pointercancel", () => { reset(); previewLevel(name, undefined, draft); });
        channel.append(volume);
      }
      random.disabled = remove.disabled = slider.disabled = busy;
      row.append(channel, roll, controls);
      return { name, row, canvas, mute, solo: soloBtn, random, remove, slider, color, events: byTrack[index] };
    });
    rows.replaceChildren(rulerRow, ...lanes.map(l => l.row));
    lanes.forEach(draw);
    mix(); renderWaves();
  }
  function cancel() { stopRender(); clearTimeout(timer); pending?.abort(); pending = null; }
  function update(text, bpm, checked) {
    if (source === text && !checked) return;
    cancel();
    source = text;
    sections = songTracks(text, { allowIncomplete: true });
    paintCode();
    if (!checked && !sections.length && emptyTrackMap(text)) {
      compiled = score = null; lanes = []; mix();
      meta.textContent = "0 tracks";
      rows.replaceChildren(element("p", "walmeta", "Use + Add track to start a part."));
      return;
    }
    if (checked) { show(checked); return; }
    meta.textContent = "Reading draft…";
    timer = setTimeout(async () => {
      const request = new AbortController(); pending = request;
      try {
        const song = await compileSong(text, bpm, request.signal, false);
        if (!request.signal.aborted) show(song);
      } catch (e) {
        if (request.signal.aborted) return;
        compiled = score = null; lanes = []; meta.textContent = "Draft unavailable";
        rows.replaceChildren(element("p", "walerror", e.message || "Check the song in Code view."));
      }
    }, 180);
  }
  return {
    update,
    isEmpty(text) { return text === source && emptyTrackMap(text); },
    add(text, root, scale, type) { return addTrackEdit(text, lanes.map(l => l.name), root, scale, type); },
    edit(name, text, scale, root) {
      const tracks = songTracks(text).filter(t => name == null || t.name === name);
      const edits = tracks.map(track => randomTrackEdit(text, track, scale, root));
      if (!edits.length) return null;
      let added;
      const pitchedParts = edits.every(e => e.pitched);
      const hasDrumVoice = scoredSource === text && score?.events.some(e =>
        ["kick", "snare", "hat", "clap"].includes(e.src.wave) || (e.src.sample && e.note == null));
      if (name == null && pitchedParts && !hasDrumVoice) {
        added = addTrackEdit(text, lanes.map(l => l.name), root, scale, "drums");
        if (added) edits.push(added);
      }
      edits.sort((a,b) => b.from - a.from);
      const from = edits.at(-1).from, to = edits[0].to;
      let replacement = text.slice(from, to);
      for (const e of edits) replacement = replacement.slice(0, e.from - from) + e.replacement + replacement.slice(e.to - from);
      return { from, to, replacement, added: added?.name };
    },
    setBusy(value) { busy = value; lanes.forEach(l => { l.random.disabled = l.remove.disabled = l.slider.disabled = value; }); },
    position(seconds, duration, playingSource) {
      const showHead = seconds != null && duration > 0 && !!score && source === playingSource;
      pane.classList.toggle("running", showHead);
      if (showHead) pane.style.setProperty("--playhead", Math.min(100, 100 * seconds / duration) + "%");
    },
    applyMix: mix,
  };
}
