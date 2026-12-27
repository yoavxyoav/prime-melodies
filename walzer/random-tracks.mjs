// Read source ranges without running the draft. Each edit is confined to one
// property of the track map, including shorthand and intensity-group members.
import { parser } from "walzer-parser";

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
  function collect(map, grouped = false) {
    if (map?.name !== "ObjectExpression") return;
    for (const property of map.getChildren("Property")) {
      const [key, colon, value] = children(property);
      if (!key || !["PropertyDefinition", "String", "Number"].includes(key.name)) continue;
      if (colon && colon.name !== ":") continue;
      const rawKey = textOf(source, key);
      const name = key.name === "String" ? rawKey.slice(1, -1) : rawKey;
      const expr = resolve(value || key);
      if (/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(name)) {
        if (!grouped) collect(expr, true);
        continue;
      }
      const ranges = [{ from: key.from, to: (value || key).to }];
      if (expr && definitions.has(expr.from))
        ranges.push({ from: definitions.get(expr.from), to: expr.to });
      tracks.push({ name, ranges, from: (value || key).from, to: (value || key).to,
        shorthand: !value, expression: expr });
    }
  }
  collect(map);
  return tracks;
}

export function addTrackEdit(source, names, root) {
  const { map } = readTrackMap(source);
  if (map?.name !== "ObjectExpression") return null;
  const used = new Set([...names, ...songTracks(source).map(t => t.name)]);
  let i = 1;
  while (used.has("track" + i)) i++;
  const name = "track" + i;
  const part = name + ': note("' + pitches[root] + '4").sound("triangle").gain(0.4)';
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

function pattern(kind, original, track, scale, root) {
  const bass = /bass|sub/i.test(track);
  const octave = Number(original.match(/[a-g][#b]?(-?\d+)/i)?.[1] ?? (bass ? 2 : 4));
  const sounds = original.match(/[a-z_][\w-]*(?::\d+)?/gi) || ["hat"];
  const chords = original.match(/\b[A-G][#b]?[\w#/+.-]*/gi) || ["C", "Am"];
  const length = pick(bass ? [4, 6, 8] : [6, 8, 12]);
  return Array.from({ length }, (_, i) => {
    if (i && Math.random() < 0.27) return "~";
    if (kind === "sound") return pick(sounds);
    if (kind === "chord") return pick(chords);
    const degree = i === 0 && bass ? 0 : Math.floor(Math.random() * scale.length);
    if (kind === "degree") return String(degree);
    const pitch = root + scale[degree];
    return pitches[pitch % 12] + (octave + Math.floor(pitch / 12));
  }).join(" ");
}

export function randomTrackEdit(source, track, scale, root) {
  const expr = track.expression;
  const edits = [];
  function scan(node) {
    if (node.name === "CallExpression") {
      const callee = textOf(source, node.firstChild);
      const [arg] = argsOf(node);
      if (["note", "degree", "sound", "chord"].includes(callee) && arg?.name === "String") {
        const original = textOf(source, arg).slice(1, -1);
        let next = pattern(callee, original, track.name, scale, root);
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
  return { from: track.from, to: track.to, replacement };
}
