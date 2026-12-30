/** AI options, changes during the mission, and the defended area built on them. */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { FoundSpot, GroundQuery } from "../src/dcs/known-ground.js";
import { addWaypointAction } from "../src/miz/actions.js";
import { aiProblems, setAiBehaviour } from "../src/miz/ai-behaviour.js";
import { addGroundGroup, addTriggerZone, newMissionTable } from "../src/miz/authoring.js";
import { outsideTowns, readTowns } from "../src/dcs/towns.js";
import { buildDefendedArea, buildDry, type DefendedAreaArgs } from "../src/miz/defended-area.js";
import { removeGroup } from "../src/miz/editing.js";
import { createFlight } from "../src/miz/flight.js";
import { asTable, luaArray, parseLuaAssignment, type LuaTable } from "../src/miz/lua.js";
import { allGroups, findGroup } from "../src/miz/lookup.js";
import { buildMissionDocument } from "../src/miz/parser.js";
import { serializeLuaAssignment } from "../src/miz/serializer.js";
import { addTrigger } from "../src/miz/triggers.js";
import { validateMission } from "../src/miz/validator.js";

const text = (m: LuaTable) => serializeLuaAssignment("mission", m);
const reload = (m: LuaTable) => parseLuaAssignment(text(m), "mission");
const firstTasks = (m: LuaTable, group: string) =>
  luaArray(asTable(asTable(luaArray(asTable(findGroup(m, group)!.group.route)?.points)[0].task)?.params)?.tasks);
const optionsOf = (tasks: LuaTable[]) => Object.fromEntries(tasks.flatMap((task) => {
  const action = asTable(asTable(task.params)?.action), params = asTable(action?.params);
  return action?.id === "Option" ? [[Number(params!.name), params!.value]] : [];
}));
const flight = { side: "blue" as const, country: "USA", type: "F-16C_50", category: "plane" as const, count: 2, x: -250000, y: 600000, heading: 0, altitudeMetres: 6000, skill: "High" };
const mission = () => {
  const m = newMissionTable("Caucasus", 30000);
  addGroundGroup(m, "vehicle", { side: "red", country: "Russia", name: "SAM", type: "Kub 1S91 str", count: 1, x: -200000, y: 560000 });
  addTriggerZone(m, { name: "Near", x: -200000, y: 560000, radius: 15000 });
  return m;
};

test("a flight gets the options the editor sets for its task", () => {
  const m = mission();
  createFlight(m, { ...flight, name: "Cas", role: "CAS" });
  createFlight(m, { ...flight, name: "Sead", role: "SEAD" });
  createFlight(m, { ...flight, name: "Cap", role: "CAP" });
  const back = reload(m);
  assert.deepEqual(optionsOf(firstTasks(back, "Cas")), { 1: 2, 3: 1, 15: true, 19: true });
  assert.deepEqual(optionsOf(firstTasks(back, "Sead")), { 1: 2, 13: 2, 19: true });
  assert.deepEqual(optionsOf(firstTasks(back, "Cap")), { 17: true, 18: 4, 19: true });
});

test("an AI strike from an airfield comes home; the player's route is left alone", () => {
  const m = mission(), start = { kind: "parking_hot" as const, airfield: "Kutaisi" };
  const strike = createFlight(m, { ...flight, name: "Strike", role: "strike", targetGroup: "SAM", start, landAt: "auto" });
  assert.equal(strike.landing, "Kutaisi");
  const last = luaArray(asTable(findGroup(reload(m), "Strike")!.group.route)?.points).at(-1)!;
  assert.deepEqual([last.type, last.action, typeof last.airdromeId], ["Land", "Landing", "number"]);
  assert.equal(createFlight(m, { ...flight, name: "Me", skill: "Player", role: "CAS", targetGroup: "SAM", start, landAt: "auto" }).landing, undefined);
  assert.throws(() => createFlight(m, { ...flight, name: "Air", role: "CAS", landAt: "home" }), /start at an airfield/);
});

test("a SAM holds fire until aircraft come near", () => {
  const m = mission();
  const made = setAiBehaviour(m, {
    group: "SAM",
    atStart: { roe: "hold_fire", alarmState: "green" },
    later: { when: { on: "coalition_in_zone", zone: "Near", coalition: "blue", unitType: "AIRPLANE" }, change: { roe: "weapons_free", alarmState: "red" } },
  });
  const back = reload(m), group = findGroup(back, "SAM")!.group;
  assert.deepEqual(optionsOf(firstTasks(back, "SAM")), { 0: 4, 9: 1 });
  assert.deepEqual(optionsOf(luaArray(group.tasks)), { 0: 0, 9: 2 });
  const compiled = String(asTable(asTable(back.trig)!.actions)![made.triggers[0]]);
  for (const number of made.taskNumbers) assert.match(compiled, new RegExp(`a_ai_task\\(${group.groupId}, ${number}\\)`));

  // Setting it again replaces the value instead of adding a second one.
  setAiBehaviour(m, { group: "SAM", atStart: { roe: "return_fire" } });
  assert.deepEqual(optionsOf(firstTasks(m, "SAM")), { 0: 3, 9: 1 });
  assert.equal(firstTasks(m, "SAM").length, 2);
});

test("settings a group cannot have are refused and change nothing", () => {
  const m = mission();
  createFlight(m, { ...flight, name: "Cas", role: "CAS" });
  const before = text(m);
  assert.throws(() => setAiBehaviour(m, { group: "SAM", atStart: { reactionToThreat: "evade_fire" } }), /aircraft/);
  assert.throws(() => setAiBehaviour(m, { group: "SAM", atStart: { roe: "only_designated" } }), /aircraft/);
  assert.throws(() => setAiBehaviour(m, { group: "Cas", atStart: { alarmState: "red" } }), /vehicles and ships/);
  assert.throws(() => setAiBehaviour(m, { group: "SAM", atStart: { roe: "hold_fire" },
    later: { when: { on: "unit_in_zone", zone: "Nowhere", unit: "Cas-1" }, change: { roe: "weapons_free" } } }), /Nowhere/);
  assert.equal(text(m), before);
});

test("weapons free for vehicles is the editor's 0, and only stored tasks can be pushed", () => {
  const m = mission();
  addWaypointAction(m, "SAM", 1, { action: "option:roe", value: "WEAPON_FREE" });
  assert.deepEqual(optionsOf(firstTasks(m, "SAM")), { 0: 0 });
  const push = (taskNumber: number) => addTrigger(m, { type: "once", conditions: [{ kind: "time_after", seconds: 5 }], actions: [{ kind: "ai_task", group: "SAM", taskNumber }] });
  assert.throws(() => push(1), /no stored task 1/);
  const stored = addWaypointAction(m, "SAM", undefined, { action: "option:roe", value: "WEAPON_HOLD" }, true);
  assert.equal("taskNumber" in stored && stored.taskNumber, 1);
  assert.ok(push(1) > 0);
  assert.throws(() => addWaypointAction(m, "SAM", undefined, { action: "option:roe", value: 0 }), /waypointIndex/);
});

test("early-warning radars get their task, and idle AI is reported", () => {
  const m = mission();
  addGroundGroup(m, "vehicle", { side: "red", country: "Russia", name: "Radar", type: "55G6 EWR", count: 1, x: -190000, y: 560000 });
  assert.equal(firstTasks(reload(m), "Radar")[0].id, "EWR");
  assert.deepEqual(aiProblems(m), []);
  createFlight(m, { ...flight, name: "Cas", role: "CAS", targetGroup: "SAM" });
  findGroup(m, "SAM")!.group.lateActivation = true;
  const problems = aiProblems(m).join("\n");
  assert.match(problems, /SAM waits for activation/);
  assert.match(problems, /Cas \(CAS\) carries no weapons/);
});

// --- the defended area, on a made-up grid of known ground ---------------------------------------------

const CENTRE = { x: -200000, y: 560000 };
const spots: { x: number; y: number }[] = [];
for (let north = -40; north <= 40; north++) for (let east = -40; east <= 40; east++) spots.push({ x: CENTRE.x + north * 1000, y: CENTRE.y + east * 1000 });
const gap = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
/** Known ground is a 600 m circle round each grid point, so a whole SAM site fits. */
const grid = {
  find: (q: GroundQuery): FoundSpot[] => spots.map((s) => ({ ...s, missions: 1, largestGroup: 8, airDefence: true, distanceMetres: gap(s, q) }))
    .filter((s) => s.distanceMetres <= q.radiusMetres).sort((a, b) => a.distanceMetres - b.distanceMetres).slice(0, q.limit),
  known: (x: number, y: number) => spots.some((s) => gap(s, { x, y }) <= 600),
};
const amount = (typical: number) => ({ low: Math.ceil(typical / 2), typical, high: typical * 2 });
const amounts = { enemyAirDefence: amount(8), enemyGround: amount(6), friendlyGround: amount(5) };
const area: DefendedAreaArgs = { name: "Zestafoni", side: "red", country: "Russia", ...CENTRE, size: "medium", friendlyCountry: "USA", events: true };

test("a defended area has the usual amounts, all on known ground, and reacts", () => {
  const m = newMissionTable("Caucasus", 30000);
  createFlight(m, { ...flight, name: "Me", role: "CAS", skill: "Player" });
  const made = buildDefendedArea(m, area, amounts, grid), back = reload(m);
  assert.deepEqual([made.counts.enemyGround, made.counts.enemyAirDefence, made.counts.friendlyGround], [6, 8, 5]);
  for (const { category, group } of allGroups(back)) if (category === "vehicle") for (const unit of luaArray(group.units)) assert.ok(grid.known(Number(unit.x), Number(unit.y)), String(unit.name));

  const roles = made.groups.map((group) => group.role);
  assert.equal(roles.filter((role) => role.startsWith("SAM")).length, 2);
  assert.equal(roles.filter((role) => role === "EWR").length, 1);
  const dark = made.groups.find((group) => group.state.startsWith("silent"))!;
  assert.deepEqual(optionsOf(firstTasks(back, dark.name)), { 0: 4, 9: 1 });
  // Whatever waits is woken by a trigger, or it would never appear.
  assert.ok(made.groups.some((group) => group.state.startsWith("present only half")) && made.groups.some((group) => group.state.startsWith("appears")));
  assert.deepEqual(aiProblems(m).filter((line) => /waits for activation/.test(line)), []);
  assert.equal(luaArray(back.trigrules).length, made.counts.triggers);
  // Friendly forces stand outside the area, on the side the player comes from.
  const friends = made.groups.filter((group) => group.role.startsWith("Friendly"));
  for (const friend of friends) {
    assert.ok(gap(friend, CENTRE) > 17_000);
    assert.ok((friend.x - CENTRE.x) * (flight.x - CENTRE.x) + (friend.y - CENTRE.y) * (flight.y - CENTRE.y) > 0);
  }
});

test("groups stand around the known spot, and only sites too wide for that stand further off", () => {
  const m = newMissionTable("Caucasus", 30000), near = (at: { x: number; y: number }) => Math.min(...spots.map((s) => gap(s, at)));
  // Each spot is one vehicle on a small island: everything more than 150 m away is sea.
  const islands = { find: grid.find, known: (x: number, y: number, within = 150) => near({ x, y }) <= Math.min(within, 150) };
  buildDefendedArea(m, { ...area, sites: ["SA-15"] }, amounts, islands);
  for (const { category, group } of allGroups(m)) if (category === "vehicle") {
    const units = luaArray(group.units).map((unit) => ({ x: Number(unit.x), y: Number(unit.y) }));
    for (const unit of units) assert.ok(near(unit) <= 50, `${String(group.name)}: ${near(unit)} m from known ground`);
    assert.deepEqual([group.x, group.y], [units[0].x, units[0].y], "the group is where its first unit is");
  }
});

test("SAM sites face where the attackers come from, a Patriot always", () => {
  const m = newMissionTable("Caucasus", 30000), home = { x: Number(flight.x), y: Number(flight.y) };
  createFlight(m, { ...flight, side: "red", country: "Russia", name: "Me", role: "CAS", skill: "Player" });
  const made = buildDefendedArea(m, { ...area, side: "blue", country: "USA", friendlyCountry: undefined, sites: ["Patriot", "Hawk"] }, amounts, grid);
  const patriot = made.groups.find((group) => group.role === "SAM Patriot")!;
  const radar = luaArray(findGroup(m, patriot.name)!.group.units).find((unit) => unit.type === "Patriot str")!;
  const bearing = Math.atan2(home.y - Number(radar.y), home.x - Number(radar.x)), off = Number(radar.heading) - bearing;
  assert.ok(Math.cos(off) > Math.cos((32 * Math.PI) / 180), `${(off * 180) / Math.PI} degrees off`);
});

test("with the game running, wet places are left out and the area is built again; without it the answer says so", async () => {
  const sea = (at: { x: number; y: number }) => at.x > CENTRE.x + 500, start = newMissionTable("Caucasus", 30000);
  const run = async (water?: (points: { x: number; y: number }[]) => Promise<boolean[]>) => {
    const m = structuredClone(start), { made, note } = await buildDry(m, { ...grid, water, unfit: async (points) => points.map(() => false) }, (copy, ground) => buildDefendedArea(copy, area, amounts, ground));
    const units = [...allGroups(m)].filter(({ category }) => category === "vehicle").flatMap(({ group }) => luaArray(group.units)).map((unit) => ({ x: Number(unit.x), y: Number(unit.y) }));
    return { made, note, units };
  };
  const offline = await run();
  assert.match(offline.note!, /not checked by DCS/);
  assert.ok(offline.units.some(sea));

  // One lake 100 m wide at the first place taken: only that place is given up.
  const lake = offline.units[0], inLake = (at: { x: number; y: number }) => gap(at, lake) < 50;
  const dry = await run(async (points) => points.map(inLake));
  assert.equal(dry.note, undefined);
  assert.ok(!dry.units.some(inLake));
  assert.deepEqual(dry.made.counts, offline.made.counts);

  // Nothing is dry: it stops, and names the groups.
  assert.match((await run(async (points) => points.map(() => true))).note!, /In water, no better place found: Zestafoni/);
  assert.match((await run(async () => { throw new Error("connection lost"); })).note!, /not checked by DCS/);
});

test("with the game running, air defence keeps away from buildings and other groups do not mind them", async () => {
  const start = newMissionTable("Caucasus", 30000), dryLand = async (points: object[]) => points.map(() => false);
  const run = async (unfit?: (points: { x: number; y: number }[]) => Promise<boolean[]>, open?: (x: number, y: number) => boolean) => {
    const m = structuredClone(start), { made, note } = await buildDry(m, { ...grid, water: dryLand, unfit, open }, (copy, ground) => buildDefendedArea(copy, area, amounts, ground));
    const at = (role: RegExp) => made.groups.filter((group) => role.test(group.role)).flatMap((group) => luaArray(findGroup(m, group.name)!.group.units)).map((unit) => ({ x: Number(unit.x), y: Number(unit.y) }));
    return { made, note, sams: at(/^(SAM|EWR|Flak)/), armour: at(/^Armour/) };
  };
  const offline = await run();
  assert.match(offline.note!, /Buildings and slope around air defence were not checked/);
  assert.doesNotMatch(offline.note!, /Water/);

  // DCS closed: a town from the map's own list is left out. DCS running: its answer counts, not the list.
  const town = outsideTowns("Caucasus", [offline.sams[0]])!, listed = await run(undefined, town);
  assert.ok(listed.sams.length && listed.sams.every(({ x, y }) => town(x, y)));
  assert.deepEqual((await run(async (points) => points.map(() => false), town)).sams, offline.sams);
  assert.deepEqual(readTowns('["A"] = { latitude = 43.5, longitude = -39.25, display_name = _("A")},'), [{ lat: 43.5, lon: -39.25 }]);

  // A village at the first SAM vehicle and one at the first tank: only the SAM moves away.
  const inVillage = (at: { x: number; y: number }) => [offline.sams[0], offline.armour[0]].some((house) => gap(at, house) < 60);
  const open = await run(async (points) => points.map(inVillage));
  assert.equal(open.note, undefined);
  assert.ok(open.sams.length && !open.sams.some(inVillage));
  assert.deepEqual(open.armour[0], offline.armour[0]);

  assert.match((await run(async (points) => points.map(() => true))).note ?? "no SAM", /may not fire, no better place found|no SAM/);
  assert.match((await run(async () => { throw new Error("connection lost"); })).note!, /not checked by DCS/);
});

test("without any open ground a few air defence groups go on the best there is, with a warning", async () => {
  const start = newMissionTable("Caucasus", 30000), dryLand = async (points: object[]) => points.map(() => false), poor = (x: number) => Math.abs(x - area.x - 3000);
  const run = async (extra: object) => {
    const m = structuredClone(start), { made, note } = await buildDry(m, { ...grid, water: dryLand, poor, ...extra }, (copy, ground) => buildDefendedArea(copy, area, amounts, ground));
    return { made, note, defence: made.groups.filter(({ role }) => /^(SAM|EWR|Flak)/.test(role)) };
  };
  for (const [how, extra] of [["scanned, DCS closed", { open: () => false, scanned: () => true, find: (query: GroundQuery) => grid.find(query).filter((spot) => gap(spot, area) < 5000) }], ["DCS running", { unfit: async (points: object[]) => points.map(() => true), known: (x: number, y: number) => gap({ x, y }, area) < 2000, find: (query: GroundQuery) => grid.find(query).filter((spot) => gap(spot, area) < 2000) }]] as const) {
    const { made, note, defence } = await run(extra);
    assert.equal(made.counts.enemyAirDefence, 3, how);
    assert.deepEqual(defence.map(({ role }) => role.split(" ")[0]), ["SAM", "Flak", "Flak"], how);
    if (how.startsWith("scanned")) assert.ok(defence.every(({ x }) => poor(x) < 1000), `${how}: the best ground first`);
    const warning = made.notes.find((text) => text.startsWith("WARNING"))!;
    assert.ok(defence.every(({ name }) => warning.includes(name)) && /may never fire/.test(warning), how);
    assert.equal(note, undefined, `${how}: said once`);
  }
  const good = await run({ open: () => true, scanned: () => true });
  assert.ok(good.made.counts.enemyAirDefence > 3 && !good.made.notes.some((text) => text.startsWith("WARNING")));
});

test("without events or friends it is a plain, static area", () => {
  const m = newMissionTable("Caucasus", 30000);
  const made = buildDefendedArea(m, { ...area, events: false, friendlyCountry: undefined, size: "small", sites: ["sa-11"] }, amounts, grid);
  assert.equal(made.counts.triggers, 0);
  assert.equal(made.counts.friendlyGround, 0);
  assert.ok(made.groups.every((group) => group.state === "active"));
  assert.ok(made.groups.some((group) => group.role === "SAM SA-11"));
});

test("too little ground means fewer groups, and none means nothing is changed", () => {
  const m = newMissionTable("Caucasus", 30000), before = text(m);
  const nothing = { find: (q: GroundQuery) => (q.radiusMetres > 1e6 ? grid.find(q) : []), known: () => false };
  assert.throws(() => buildDefendedArea(m, area, amounts, nothing), /nothing was built/);
  assert.throws(() => buildDefendedArea(m, { ...area, sites: ["SA-99"] }, amounts, grid), /SA-99/);
  assert.equal(text(m), before);
  const few = { ...grid, find: (q: GroundQuery) => grid.find(q).filter((s) => gap(s, CENTRE) < 1100) };
  const made = buildDefendedArea(m, area, amounts, few);
  assert.ok(made.counts.enemyGround < 6);
  assert.match(made.notes.join("\n"), /no position was guessed/);
});

test("a group that a trigger gives an AI task cannot be removed unnoticed", () => {
  const m = mission();
  setAiBehaviour(m, { group: "SAM", later: { when: { on: "time", seconds: 60 }, change: { roe: "hold_fire" } } });
  const { triggers } = buildMissionDocument(m, undefined, "");
  assert.throws(() => removeGroup(m, triggers, "SAM"), /referenced by trigger/);
  assert.equal(removeGroup(m, triggers, "SAM", true).danglingTriggers.length, 1);
});

test("what editor-saved missions contain is a warning, not an error", () => {
  const m = mission();
  createFlight(m, { ...flight, name: "Cas", role: "CAS" });
  const group = findGroup(m, "Cas")!.group;
  group.frequency = 0;
  asTable(luaArray(group.units)[0].payload)!.gun = 250;
  const { errors, warnings } = validateMission(buildMissionDocument(m, undefined, ""), m);
  assert.deepEqual(errors, []);
  for (const code of ["RADIO_FREQUENCY_INVALID", "PAYLOAD_LIMIT"]) assert.ok(warnings.some((warning) => warning.code === code), code);
});
