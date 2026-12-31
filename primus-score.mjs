// Compile model-authored musical data into the small set of expressions the editors support.
const instruments = {
  strDraft: ["sine", "triangle", "square", "sawtooth", "supersaw", "piano", "gm_vibraphone", "gm_epiano1", "gm_flute"],
  walDraft: ["sine", "triangle", "square", "sawtooth", "pad", "bass", "sub", "lead", "bell", "pluck"],
};
const drums = {
  strDraft: {kick: "bd", snare: "sd", hat: "hh", openhat: "oh", clap: "cp"},
  walDraft: {kick: "kickSynth", snare: "snareSynth", hat: "hatSynth"},
};
const invalid = () => { throw new Error("Primus returned an unsupported score. Ask it to revise the part."); };

function renderTrack(id, track) {
  if (!track || typeof track.name !== "string" || typeof track.voice !== "string" ||
      !/^[a-z][a-z0-9_]{0,23}$/.test(track.name) ||
      ["constructor", "prototype", "__proto__"].includes(track.name) ||
      typeof track.pattern !== "string" || track.pattern.length > 1800 ||
      !Number.isFinite(track.gain) || track.gain <= 0 || track.gain > 1) invalid();
  const percussion = Object.hasOwn(drums[id], track.voice);
  if (!percussion && !instruments[id].includes(track.voice)) invalid();
  const bars = track.pattern.trim().split(/\s*\|\s*/);
  if (bars.length > 16) invalid();
  const note = /^[a-g](?:#|b)?[1-7]$/;
  let audible = false;
  const sequences = bars.map(bar => {
    const steps = bar.trim().split(/\s+/);
    if (steps.length > 32) invalid();
    return steps.map(step => {
      if (step === "~") return step;
      audible = true;
      if (percussion && step === "x") return drums[id][track.voice];
      if (!percussion && note.test(step)) return step;
      const chord = step.split("+");
      if (!percussion && chord.length >= 2 && chord.length <= 5 && chord.every(n => note.test(n))) return "[" + chord.join(",") + "]";
      invalid();
    }).join(" ");
  });
  if (!audible) invalid();
  const pattern = sequences.length === 1 ? sequences[0] : "<" + sequences.map(s => "[" + s + "]").join(" ") + ">";
  const sound = id === "strDraft" ? "s" : "sound";
  const expression = percussion ? sound + "(" + JSON.stringify(pattern) + ")" :
    "note(" + JSON.stringify(pattern) + ")." + sound + "(" + JSON.stringify(track.voice) + ")";
  return {name:track.name, expression:expression + ".gain(" + track.gain + ")", bars:bars.length};
}

export async function prepareScore(id, value, before) {
  if (!Object.hasOwn(instruments, id) || typeof value !== "string" || value.length > 16000) invalid();
  const score = JSON.parse(value);
  if (!score || !["add", "replace"].includes(score.mode) || !Array.isArray(score.tracks) ||
      score.tracks.length < 1 || score.tracks.length > 8 ||
      !Number.isInteger(score.bars) || score.bars < 1 || score.bars > 64) invalid();
  const tracks = score.tracks.map(track => renderTrack(id, track));
  const names = tracks.map(t => t.name);
  if (new Set(names).size !== names.length) invalid();
  const adding = score.mode === "add" && !!before.trim();
  let after;
  if (id === "strDraft") {
    const lines = tracks.map(t => "// " + t.name + "\n$: " + t.expression).join("\n\n");
    after = (adding ? before + "\n\n" : "") + lines + "\n";
  } else {
    const lines = tracks.map(t => "    " + t.name + ": " + t.expression + ",").join("\n");
    if (adding) {
      const {songTracks, emptyTrackMap, addTrackEdit} = await import("./walzer/runtime/random-tracks.js");
      const existing = songTracks(before);
      if (existing.some(t => names.includes(t.name))) throw new Error("A Walzer track already uses that name. Ask Primus for a new track name.");
      let at;
      if (existing.length) at = (existing[0].group || existing[0].property).from;
      else if (emptyTrackMap(before)) at = addTrackEdit(before, [], 0, [0,2,4,5,7,9,11], "kick").from;
      else throw new Error("Primus couldn’t locate the Walzer track list. Your song is unchanged.");
      after = before.slice(0, at) + "\n" + lines + "\n    " + before.slice(at);
    } else {
      const length = Math.max(score.bars, ...tracks.map(t => t.bars));
      after = "export default song(\n  { bars: " + length + " },\n  {\n" + lines + "\n  },\n);\n";
    }
    if (after.length > 100000) throw new Error("The proposed song exceeds the Walzer editor limit.");
  }
  const action = adding ? "Add to current draft" : before.trim() ? "Replace current draft" : "Create draft";
  return {before, after, description:action + " · " + names.join(", ")};
}
