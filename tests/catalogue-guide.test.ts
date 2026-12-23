import { test } from "node:test";
import assert from "node:assert/strict";
import { readGuide } from "../src/tools/catalogue.js";
import { toolsetOf } from "../src/tools/toolsets.js";

test("guide=archetypes lists every recipe and returns one by topic", async () => {
  const all = await readGuide("archetypes");
  assert.equal(all.sections.length, 14);
  assert.match(all.text, /^# Mission archetypes/);
  const fulda = await readGuide("archetypes", "fulda gap");
  assert.match(fulda.text, /^### 2\. Cold War breakthrough \(Fulda Gap\)/);
  assert.doesNotMatch(fulda.text, /### 3\./);
  const farp = await readGuide("archetypes", "helicopter");
  assert.match(farp.text, /^### 11\./);
  await assert.rejects(readGuide("archetypes", "submarine warfare"), /No archetypes section matches/);
});

test("guide=real-missions names only tools that exist", async () => {
  const { text, sections } = await readGuide("real-missions");
  assert.ok(sections.length >= 8);
  const known = toolsetOf();
  for (const name of new Set(text.match(/dcs_[a-z_]+/g))) assert.ok(known.has(name) || name === "dcs_tool_catalogue", name);
  assert.match((await readGuide("real-missions", "triggers")).text, /^### Triggers/);
});

test("guide=checklist returns the build-order checklist", async () => {
  const c = await readGuide("checklist");
  assert.ok(c.text.length > 500);
});

test("each toolset is retrievable without leaking another toolset", async () => {
  const all = await readGuide("checklist");
  const ids = all.sections.filter(s => s.endsWith(" toolset")).map(s => s.replace(/ toolset$/, ""));
  assert.equal(ids.length, 20);
  for (const id of ids) {
    const section = await readGuide("checklist", id);
    assert.ok(section.text.startsWith(`### ${id} toolset`), id);
    assert.equal((section.text.match(/^### /gm) ?? []).length, 1, id);
    assert.match(section.text, /\*\*When \/ order:\*\*/);
  }
  await assert.rejects(readGuide("checklist", "missing-toolset"), /No checklist section matches/);
});

test("guide=scenario lists the examples and returns one full spec that validates", async () => {
  const all = await readGuide("scenario");
  assert.ok(all.sections.includes("cas-a10c.json"));
  assert.match(all.text, /Scenario examples/);
  const one = await readGuide("scenario", "cas-a10c");
  const spec = JSON.parse(one.text);
  const { generateScenario } = await import("../src/scenario/engine.js");
  const { closeSession } = await import("../src/miz/sessions.js");
  const built = generateScenario(spec);
  closeSession(built.session.id);
  await assert.rejects(readGuide("scenario", "no such mission"), /No scenario example matches/);
});
