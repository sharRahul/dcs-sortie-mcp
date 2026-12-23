/** The build flow: real gaps are named in order, with tools that exist, and disappear once filled. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { STAGES, nextSteps, renderNextSteps, sessionNextSteps, unfinished } from "../src/miz/next-steps.js";
import { missionFeatures } from "../src/miz/mission-features.js";
import { newSession } from "../src/miz/sessions.js";
import { generateScenario } from "../src/scenario/engine.js";
import { toolsetOf, toolsets } from "../src/tools/toolsets.js";

test("the flow covers every toolset and names only real tools", () => {
  assert.deepEqual([...new Set(STAGES.flatMap((stage) => stage.toolsets))].sort(), [...toolsets().keys()].sort());
  const known = toolsetOf();
  for (const { steps } of STAGES) for (const { tools } of steps) {
    assert.ok(tools.length);
    for (const tool of tools) assert.ok(known.has(tool), tool);
  }
});

test("an empty mission lacks what makes it playable, in build order", () => {
  const result = sessionNextSteps(newSession("Caucasus", 28800));
  assert.equal(result.playable, false);
  assert.deepEqual(result.missing.filter((step) => step.need === "must").map((step) => step.add), [
    "a flight for the player", "something to fight or find", "weapons or stores on the player's aircraft",
    "a route for the player", "a way to win or lose", "a briefing text",
  ]);
  assert.match(renderNextSteps(result), /\[ \] Mission setting[^]*\[ \] Ships, FARPs[^]*Next: add wind/);
});

test("a generated mission is playable, is compared with its own kind, and names what it still lacks", () => {
  const specification = JSON.parse(readFileSync(new URL("../examples/scenarios/interception.json", import.meta.url), "utf8"));
  const { session } = generateScenario(specification);
  const before = sessionNextSteps(session);
  assert.equal(before.playable, true, JSON.stringify(before.missing));
  assert.equal(before.comparedWith.kind, "air-to-air");
  assert.ok(before.missing.some((step) => step.add === "a briefing picture"));
  session.files.set("map.png", Buffer.from("x"));
  session.mission.pictureFileNameB = { 1: "ResKey_ImageBriefing_1" };
  assert.ok(!sessionNextSteps(session).missing.some((step) => step.add === "a briefing picture"));
});

test("features are counted from the player's side", () => {
  const unit = (type: string, skill = "High") => ({ 1: { type, skill } });
  const country = (kinds: object) => ({ country: { 1: { name: "X", ...kinds } } });
  const mission = { coalition: {
    red: country({ plane: { group: { 1: { groupId: 1, task: "CAS", units: unit("Su-25T", "Player"), route: { points: { 1: { type: "TakeOff" }, 2: { type: "Land" } } } } } } }),
    blue: country({ vehicle: { group: { 1: { groupId: 2, units: unit("Hawk tr") }, 2: { groupId: 3, units: { 1: { type: "M-1 Abrams" }, 2: { type: "Vulcan" } } } } } }),
  } };
  const { player, counts } = missionFeatures(mission as never);
  assert.equal(player?.side, "red");
  assert.deepEqual([counts.enemyAirDefence, counts.enemyGround, counts.friendlyGround, counts.playerLanding, counts.playerPayload], [2, 1, 0, 1, 0]);
  assert.equal(nextSteps({ player, counts }).comparedWith.kind, "strike");
});

test("a mission built here says what is unfinished, naming tools; an opened one is left alone", () => {
  const session = newSession("Caucasus", 28800);
  assert.match(unfinished(session).join("\n"), /NOT FINISHED[^]*a flight for the player[^]*dcs_miz_create_flight[^]*dcs_run_tool/);
  assert.deepEqual(unfinished({ ...session, sourcePath: "someone.miz" }), []);
});
