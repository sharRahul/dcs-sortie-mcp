/** Ground learned from missions: what counts as evidence, what does not, and what an author is told. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import { checkGround, findGround, groundNote, groundTester, learnGround } from "../src/dcs/known-ground.js";
import { addGroundGroup } from "../src/miz/authoring.js";
import { buildPack } from "../src/terrain/packs.js";
import { sessionNextSteps, unfinished } from "../src/miz/next-steps.js";
import { newSession, refresh, saveSessionAs, type MissionSession } from "../src/miz/sessions.js";

const place = (session: MissionSession, name: string, type: string, x: number, y: number, count = 1) => {
  addGroundGroup(session.mission, "vehicle", { side: "red", country: "Russia", name, type, count, x, y, heading: 0, skill: "Average" });
  refresh(session);
};
const near = { x: 0, y: 0, radiusMetres: 5000, kind: "any" as const, minUnits: 1, limit: 10, apartMetres: 200 };

test("editor-saved missions teach ground; ours and duplicates do not; the author is told", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "dcs-ground-")), folder = path.join(root, "missions"), dir = path.join(root, "learned");
  const previous = process.env.DCS_MCP_GROUND_DIR;
  process.env.DCS_MCP_GROUND_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.DCS_MCP_GROUND_DIR; else process.env.DCS_MCP_GROUND_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(folder);

  const source = newSession("Caucasus", 28800);
  place(source, "Tanks", "T-72B", 1000, 0, 4);
  place(source, "Flak", "ZSU-23-4 Shilka", 3000, 0);
  const ours = path.join(folder, "ours.miz");
  await saveSessionAs(source, ours);
  assert.equal(groundNote(source.mission, "Tanks").startsWith("Position not checked"), true);
  assert.deepEqual(await learnGround([folder], 40_000, dir), { read: 1, left: 0 });
  assert.deepEqual(findGround("Caucasus", near, dir), [], "a mission this server wrote is not evidence");

  // The editor fills in `options` when it saves. Two copies of one mission count once.
  const edited = new AdmZip(ours);
  edited.updateFile("options", Buffer.from('options = { ["difficulty"] = { ["fuel"] = false } }'));
  edited.writeZip(path.join(folder, "edited.miz"));
  edited.writeZip(path.join(folder, "copy.miz"));
  const before = statSync(ours).mtimeMs;
  assert.deepEqual(await learnGround([folder], -1, dir), { read: 0, left: 2 }, "stops when the time is up");
  assert.deepEqual(await learnGround([folder], 40_000, dir), { read: 2, left: 0 });
  assert.equal(statSync(ours).mtimeMs, before);

  const spots = findGround("Caucasus", near, dir);
  assert.deepEqual(spots.map(({ x, missions, largestGroup, airDefence }) => [x, missions, largestGroup, airDefence]), [[1000, 1, 4, false], [3000, 1, 1, true]]);
  assert.deepEqual(findGround("Caucasus", { ...near, kind: "air_defence" }, dir).map((s) => s.x), [3000]);
  assert.deepEqual(findGround("Caucasus", { ...near, minUnits: 4 }, dir).map((s) => s.x), [1000]);
  assert.deepEqual(findGround("Syria", near, dir), []);

  // Close to a vehicle is good, further is weaker, and a pack that shows water there rules it out.
  const packs = path.join(root, "packs"), was = process.env.DCS_MCP_TERRAIN_DIR;
  process.env.DCS_MCP_TERRAIN_DIR = packs;
  try {
    const dry = groundTester("Caucasus", dir)!, off = (metres: number) => ({ x: 1000 + metres, y: 0 });
    assert.deepEqual([dry(off(120)), dry(off(120), 50), dry(off(40), 50), dry(off(160), 500)], [true, false, true, false]);
    await buildPack({ source: "SYNTHETIC", theatre: "Caucasus", resolutionMetres: null, sample: async (points) => points.map((p) => ({ ...p, height: 0, surface: p.x > 1000 ? 3 : 1 })) },
      { theatre: "Caucasus", name: "sea", origin: { x: 500, y: -500 }, spacingMetres: 50, rows: 21, columns: 21 }, packs);
    const wet = groundTester("Caucasus", dir)!;
    assert.deepEqual([wet(off(40)), wet(off(5)), wet(off(-100))], [false, false, true], "a known spot can be water too");
  } finally {
    if (was === undefined) delete process.env.DCS_MCP_TERRAIN_DIR; else process.env.DCS_MCP_TERRAIN_DIR = was;
  }

  const mine = newSession("Caucasus", 28800);
  place(mine, "Good", "T-72B", 1040, 20);
  place(mine, "Guess", "T-72B", 1600, 900);
  assert.deepEqual(checkGround(mine.mission)!.map((g) => [g.group, g.status]), [["Good", "known"], ["Guess", "unknown"]]);
  assert.match(groundNote(mine.mission, "Good"), /looks fine/);
  assert.match(groundNote(mine.mission, "Guess"), /not confirmed.*x=1000, y=0/);
  const said = unfinished(mine).join("\n");
  assert.match(said, /NOT CONFIRMED \(1 of 2 groups\)[^]*- Guess: nearest known ground x=1000/);
  assert.doesNotMatch(said, /- Good:/);
});

test("amounts: too few is reported with the usual range, enough is not", () => {
  const session = newSession("Caucasus", 28800);
  const steps = sessionNextSteps(session);
  assert.match(steps.missing.find((step) => step.add === "enemy air defence")!.usualAmount!, /^\d+-\d+ groups$/);
  session.mission.triggers = { zones: { 1: { name: "A" } } };
  assert.deepEqual(sessionNextSteps(session).few.find((step) => step.what === "trigger zones")?.have, 1);
  session.mission.triggers = { zones: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 1, { name: `Z${i}` }])) };
  assert.ok(!sessionNextSteps(session).few.some((step) => step.what === "trigger zones"));
  assert.match(steps.placement.join(" "), /dcs_find_ground_spots/);
});
