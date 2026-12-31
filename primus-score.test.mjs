import test from "node:test";
import assert from "node:assert/strict";
import {prepareScore} from "./primus-score.mjs";

const part = {name:"answer", voice:"triangle", gain:0.3, pattern:"a3 ~ | c4+e4 ~"};
const value = (track, mode = "add") => JSON.stringify({mode, bars:2, tracks:[track]});

test("adding a Strudel part preserves the editable source", async () => {
  const before = "// existing draft\n";
  const draft = await prepareScore("strDraft", value(part), before);
  assert.ok(draft.after.startsWith(before));
  assert.match(draft.after, /note\("<\[a3 ~\] \[\[c4,e4\] ~\]>"\)/);
  assert.equal(draft.before, before);
});

test("Walzer inserts parts into the parsed map and preserves shorthand and comments", async () => {
  const before = 'const bass = note("d2");\nexport default song({bars:8}, { /* keep */ bass });';
  const draft = await prepareScore("walDraft", value(part), before);
  assert.ok(draft.after.endsWith("bass });"));
  assert.match(draft.after, /\/\* keep \*\/\s+answer: note/);
  assert.match(draft.after, /bars:8/);
  await assert.rejects(prepareScore("walDraft", value({...part, name:"bass"}), before), /already uses/);
  const empty = await prepareScore("walDraft", value(part), "export default song({bars:4}, {});");
  assert.match(empty.after, /answer: note/);
});

test("score input accepts only supported musical events", async () => {
  for (const change of [{name:"invalid name"}, {voice:"unknown"}, {gain:3}, {pattern:"x()"}, {pattern:"~ ~"}, {pattern:"c3||||d3"}]) {
    await assert.rejects(prepareScore("strDraft", value({...part, ...change}), ""));
  }
});
