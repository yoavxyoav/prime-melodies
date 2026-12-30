// Read source ranges without running the draft. Each edit is confined to one
// property of the track map, including shorthand and intensity-group members.
import { parser } from "walzer-parser";
import { setTrackGain } from "walzer-src/ui/source-edit.ts";
export { laneLevels } from "walzer-src/score/lanes.ts";

function children(node) {
  const result = [];
  for (let child = node?.firstChild; child; child = child.nextSibling)
    if (!["LineComment", "BlockComment"].includes(child.name)) result.push(child);
  return result;
}
const textOf = (source, node) => source.slice(node.from, node.to);
const argsOf = call => children(call?.getChild("ArgList")).filter(n => !["(", ")", ","].includes(n.name));

function readTrackMap(source, allowIncomplete = false) {
  const tree = parser.parse(source);
  let broken = false;
  tree.iterate({ enter(node) { if (node.type.isError) broken = true; } });
  if (broken && !allowIncomplete) return {};

  const statements = children(tree.topNode), bindings = new Map(), definitions = new Map();
  for (const statement of statements) {
    const decl = statement.name === "ExportDeclaration" ? statement.getChild("VariableDeclaration") : statement;
    if (decl?.name !== "VariableDeclaration" || !decl.getChild("const")) continue;
    const terms = children(decl);
    terms.forEach((term, i) => {
      if (term.name === "VariableDefinition" && terms[i + 1]?.name === "Equals" && terms[i + 2]) {
        bindings.set(textOf(source, term), terms[i + 2]);
        definitions.set(terms[i + 2].from, term.from);
      }
    });
  }
  function resolve(node) {
    const seen = new Set();
    while (node && ["VariableName", "PropertyDefinition", "ParenthesizedExpression"].includes(node.name)) {
      if (seen.has(node.from)) return null;
      seen.add(node.from);
      node = node.name === "ParenthesizedExpression" ? children(node)[1] : bindings.get(textOf(source, node));
    }
    return node;
  }
  const last = statements.find(s => s.name === "ExportDeclaration" && s.getChild("default")) ?? statements.at(-1);
  const call = resolve(children(last).find(n => !["export", "default", ";"].includes(n.name)));
  if (call?.name !== "CallExpression" || textOf(source, call.firstChild) !== "song") return {};
  return { map: resolve(argsOf(call)[1]), resolve, definitions };
}

export function songTracks(source, { allowIncomplete = false } = {}) {
  const { map, resolve, definitions } = readTrackMap(source, allowIncomplete);
  const tracks = [];
  function collect(map, group) {
    if (map?.name !== "ObjectExpression") return;
    for (const property of map.getChildren("Property")) {
      const [key, colon, value] = children(property);
      if (!key || !["PropertyDefinition", "String", "Number"].includes(key.name)) continue;
      if (colon && colon.name !== ":") continue;
      const rawKey = textOf(source, key);
      const name = key.name === "String" ? rawKey.slice(1, -1) : rawKey;
      const expr = resolve(value || key);
      if (/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(name)) {
        if (!group) collect(expr, property);
        continue;
      }
      const ranges = [{ from: key.from, to: (value || key).to }];
      if (expr && definitions.has(expr.from))
        ranges.push({ from: definitions.get(expr.from), to: expr.to });
      tracks.push({ name, ranges, from: (value || key).from, to: (value || key).to,
        shorthand: !value, expression: expr, property, group });
    }
  }
  collect(map);
  return tracks;
}

export function emptyTrackMap(source) {
  const { map } = readTrackMap(source);
  return map?.name === "ObjectExpression" && children(map).length === 2;
}

export function removeTrackEdit(source, track) {
  let property = track.property;
  // Walzer disallows empty intensity groups. Unreferencing the group also
  // preserves a separately declared group object that other code may use.
  if (track.group && children(property.parent).every(n => n.name !== "Property" || n.from === property.from))
    property = track.group;
  let from = property.from, to = property.to, next = property.nextSibling;
  while (next && ["LineComment", "BlockComment"].includes(next.name)) next = next.nextSibling;
  let replacement = "";
  if (next?.name === ",") {
    replacement = source.slice(to, next.from);
    to = next.to;
  }
  const line = source.lastIndexOf("\n", from - 1) + 1;
  const end = source.indexOf("\n", to);
  if (!replacement.trim() && end >= 0 && !source.slice(line, from).trim() && !source.slice(to, end).trim()) {
    from = line; to = end + 1; replacement = "";
  }
  return { from, to, replacement };
}

export function volumeEdit(source, track, gain, current, firstEvent) {
  let change;
  try {
    [change] = setTrackGain(source, track.name, gain, current);
  } catch (error) {
    // At zero postgain the usual current/postgain ratio is undefined. Use the
    // checked event's unscaled gain to bring an automated part back up.
    const base = firstEvent?.p?.gain ?? 0.8;
    if (firstEvent?.p?.postgain !== 0 || !(base > 0)) throw error;
    const value = source.slice(track.from, track.to);
    const level = Number((gain / base).toFixed(3));
    const suffix = /\.postgain\(\s*0(?:\.0*)?\s*\)$/;
    if (suffix.test(value))
      return { from: track.from, to: track.to, replacement: value.replace(suffix, ".postgain(" + level + ")") };
    if (!error.message.includes("starts at 0")) throw error;
    return { from: track.to, to: track.to, replacement: (track.shorthand ? ": " + value : "") + ".postgain(" + level + ")" };
  }
  if (change.from >= track.from && change.to <= track.to)
    return { from: change.from, to: change.to, replacement: change.insert };
  // Keep declarations shared by shorthand and explicit aliases intact.
  const expr = track.expression;
  if (!expr || change.from < expr.from || change.to > expr.to)
    throw new Error("Edit this part’s computed level in Code view.");
  const value = source.slice(expr.from, change.from) + change.insert + source.slice(change.to, expr.to);
  return { from: track.from, to: track.to, replacement: (track.shorthand ? source.slice(track.from, track.to) + ": " : "") + value };
}

export const trackTypes = {
  lead: "Lead", bass: "Bass", chords: "Chords", drums: "Drum kit",
  kick: "Kick", snare: "Snare", hats: "Hi-hats",
};

export function addTrackEdit(source, names, root, scale, type) {
  const { map } = readTrackMap(source);
  if (map?.name !== "ObjectExpression") return null;
  const used = new Set([...names, ...songTracks(source).map(t => t.name)]);
  if (type === "random") {
    const types = Object.keys(trackTypes);
    const missing = types.filter(role => !used.has(role));
    type = pick(missing.length ? missing : types);
  }
  if (!Object.hasOwn(trackTypes, type)) return null;
  let name = type;
  for (let i = 2; used.has(name); i++) name = type + i;
  const part = name + ": " + newPart(type, scale, root);
  const terms = children(map), last = terms.at(-2);
  const from = last.to;
  const tail = source.slice(from, map.to - 1);
  const prop = map.getChild("Property");
  const indentAt = pos => source.slice(source.lastIndexOf("\n", pos - 1) + 1, pos).match(/^\s*/)[0];
  const indent = prop ? indentAt(prop.from) : indentAt(map.from) + "  ";
  // Retain trailing comments on their original lines and the closing brace's indent.
  const multiline = source.slice(map.from, map.to).includes("\n");
  const insert = multiline ? tail.trimEnd() + "\n" + indent + part + ",\n" + indentAt(map.to - 1)
    : tail + (tail.endsWith(" ") ? "" : " ") + part + " ";
  const comma = last.name === "," || last.name === "{" ? "" : ",";
  return { from, to: map.to - 1, replacement: comma + insert, name };
}

const pick = list => list[Math.floor(Math.random() * list.length)];
const pitches = ["c", "c#", "d", "eb", "e", "f", "f#", "g", "ab", "a", "bb", "b"];
const drums = { kick: "kickSynth", snare: "snareSynth", hats: "hatSynth" };

function beat(role, sound) {
  const anchor = { kick: 0, snare: 2, hats: 1 }[role];
  return Array.from({ length: 8 }, (_, i) => {
    if (i === anchor) return sound;
    const chance = role === "hats" ? (i % 2 ? 0.94 : 0.53)
      : role === "snare" ? (i === 6 ? 0.92 : 0.10)
      : (i === 4 ? 0.79 : 0.22);
    return Math.random() < chance ? sound : "~";
  }).join(" ");
}

function scalePitch(scale, root, degree, octave) {
  const n = root + scale[degree % scale.length] + 12 * Math.floor(degree / scale.length);
  return pitches[n % 12] + (octave + Math.floor(n / 12));
}

function chordPattern(scale, root, octave = 3) {
  return Array.from({ length: pick([2, 3, 4]) }, () => {
    const degree = Math.floor(Math.random() * scale.length);
    return "[" + [0, 2, 4].map(offset => scalePitch(scale, root, degree + offset, octave)).join(",") + "]";
  }).join(" ");
}

function newPart(type, scale, root) {
  const hit = role => 'sound("' + beat(role, drums[role]) + '")';
  if (type === "drums")
    return "stack(" + [hit("kick"), hit("snare") + ".gain(0.7)", hit("hats") + ".gain(0.4)"].join(", ") + ").gain(0.55)";
  if (Object.hasOwn(drums, type)) return hit(type) + (type === "hats" ? ".gain(0.27)" : ".gain(0.55)");
  if (type === "chords") return 'note("' + chordPattern(scale, root) + '").sound("pad").gain(0.22)';
  const sound = type === "bass" ? pick(["bass", "sub"]) : pick(["lead", "bell", "pluck"]);
  return 'note("' + pattern("note", "", type, scale, root) + '").sound("' + sound + '").gain(0.4)';
}

function pattern(kind, original, track, scale, root) {
  const bass = /bass|sub/i.test(track);
  const octave = Number(original.match(/[a-g][#b]?(-?\d+)/i)?.[1] ?? (bass ? 2 : 4));
  const sounds = original.match(/[a-z_][\w-]*(?::\d+)?/gi) || ["hat"];
  if (kind === "sound") {
    const role = Object.keys(drums).find(key => sounds.every(name => name === drums[key]));
    if (role) return beat(role, drums[role]);
  }
  if (kind === "note" && /\[[^\]]*,/.test(original)) return chordPattern(scale, root, octave);
  const chords = original.match(/\b[A-G][#b]?[\w#:+.-]*(?:\/[A-G][#b]?)?/gi) || ["C", "Am"];
  const length = pick(bass ? [4, 6, 8] : [6, 8, 12]);
  return Array.from({ length }, (_, i) => {
    if (i && Math.random() < 0.27) return "~";
    if (kind === "sound") return pick(sounds);
    if (kind === "chord") return pick(chords);
    const degree = i === 0 && bass ? 0 : Math.floor(Math.random() * scale.length);
    if (kind === "degree") return String(degree);
    return scalePitch(scale, root, degree, octave);
  }).join(" ");
}

export function randomTrackEdit(source, track, scale, root) {
  const expr = track.expression;
  const edits = [];
  let hasPitch = false, hasHits = false;
  function scan(node) {
    if (node.name === "CallExpression") {
      const callee = textOf(source, node.firstChild);
      if (["note", "degree", "chord"].includes(callee)) hasPitch = true;
      if (["sound", "s"].includes(callee)) hasHits = true;
      const [arg] = argsOf(node);
      if (["note", "degree", "sound", "s", "chord"].includes(callee) && arg?.name === "String") {
        const original = textOf(source, arg).slice(1, -1);
        let next = pattern(callee === "s" ? "sound" : callee, original, track.name, scale, root);
        if (next === original) next += " ~";
        edits.push({ from: arg.from, to: arg.to, value: JSON.stringify(next) });
      }
    }
    for (const child of children(node)) scan(child);
  }
  if (expr) scan(expr);
  let replacement;
  if (edits.length) {
    replacement = textOf(source, expr);
    for (const edit of edits.reverse())
      replacement = replacement.slice(0, edit.from - expr.from) + edit.value + replacement.slice(edit.to - expr.from);
  } else {
    // Opaque helpers and generated parts still get a local variation: keep the
    // original expression and its sound; replace our suffix on subsequent rolls.
    const current = source.slice(track.from, track.to);
    const base = current.replace(/\/\* roll \*\/\.fast\(\d+\)\.early\([\d.]+\)$/, "");
    const operand = base === current ? "(" + base + ")" : base;
    const variations = [1, 2, 3].flatMap(rate => [0.125, 0.25, 0.375, 0.5].map(shift =>
      "/* roll */.fast(" + rate + ").early(" + shift + ")"));
    replacement = operand + pick(variations.filter(v => operand + v !== current));
  }
  if (track.shorthand) replacement = source.slice(track.from, track.to) + ": " + replacement;
  return { from: track.from, to: track.to, replacement, pitched: hasPitch && !hasHits };
}
