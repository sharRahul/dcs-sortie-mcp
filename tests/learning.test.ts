/** What is read from missions besides ground: what people fly, airfields of maps without data, and the small readers. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import { flownIn, habits, type Flown } from "../src/dcs/flown.js";
import { learnAirfields, namedAirfields } from "../src/dcs/learned-airfields.js";
import { readZipEntry } from "../src/dcs/zip-entry.js";
import { ARCHIVE_LIMITS } from "../src/constants.js";
import { aiProblems } from "../src/miz/ai-behaviour.js";
import { addAircraftGroup, addGroundGroup, addTriggerZone, newMissionTable } from "../src/miz/authoring.js";
import { buildAreaWhereItFits } from "../src/miz/defended-area.js";
import { createFlight } from "../src/miz/flight.js";
import { asTable, luaArray, parseLuaDataFile } from "../src/miz/lua.js";
import { allGroups, findGroup } from "../src/miz/lookup.js";
import { missionFeatures } from "../src/miz/mission-features.js";
import { addRandomEvent } from "../src/miz/reactive.js";
import { assertArchiveWithinLimits } from "../src/security/archive-policy.js";

const jet = { side: "blue" as const, country: "USA", type: "F-16C_50", count: 1, x: 0, y: 0 };

test("a mission says who flew what against whom; the one Player aircraft outranks Client seats", () => {
  const m = newMissionTable("Caucasus", 34_000);
  addAircraftGroup(m, "plane", { ...jet, name: "Seats", type: "A-10C_2", skill: "Client" });
  addAircraftGroup(m, "plane", { ...jet, name: "Me", skill: "Player", task: "CAP" });
  for (const [i, x] of [10_000, 50_000, 60_000].entries()) addGroundGroup(m, "vehicle", { side: "red", country: "Russia", name: `T${i}`, type: "T-72B", count: 1, x, y: 5_000 });
  const flown = flownIn(m, "Caucasus", "track")!;
  assert.deepEqual([flown.type, flown.task, flown.hour, flown.enemyCountry, flown.front], ["F-16C_50", "CAP", 9, "Russia", { x: 50_000, y: 5_000 }]);
  assert.equal(flownIn(newMissionTable("Caucasus", 0), "Caucasus", "own"), undefined);

  const row = (over: Partial<Flown>): Flown => ({ ...flown, ...over });
  // The same flight recorded five times is one habit; missions DCS ships say nothing about the user.
  const list = [...Array.from({ length: 5 }, () => row({ source: "own", type: "FA-18C_hornet" })), row({ source: "own", hour: 7 }), row({}), ...[1, 2, 3, 4, 5].map((x) => row({ source: "dcs", type: "Su-25T", x }))];
  assert.deepEqual(habits(list, (f) => f.type), [{ value: "F-16C_50", count: 4, of: 5 }, { value: "FA-18C_hornet", count: 1, of: 5 }]);
  assert.deepEqual(habits([], (f) => f.type), []);
});

test("airfields of an unknown map: positions and used slots from missions, names only where the beacons agree", () => {
  const m = newMissionTable("Iraq", 0);
  addAircraftGroup(m, "plane", { ...jet, name: "Parked" });
  const { group } = findGroup(m, "Parked")!, [first] = luaArray(asTable(group.route)?.points), [unit] = luaArray(group.units);
  Object.assign(first, { type: "TakeOffParking", airdromeId: 4 });
  Object.assign(unit, { parking: 12, parking_id: "07", x: 1_000, y: 2_000 });
  asTable(asTable(group.route)?.points)![2] = { type: "Land", airdromeId: 5, x: 90_000, y: 0 };
  const fields = learnAirfields(m, learnAirfields(m, []));
  assert.deepEqual(fields.map(({ id, at, slots }) => [id, at, slots.length]), [[4, undefined, 1], [5, { x: 90_000, y: 0 }, 0]]);
  assert.deepEqual(fields[0].slots[0].slice(0, 5), [12, "07", 1_000, 2_000, 4]);

  const beacon = (airfieldIndex: number, x: number, y: number) => ({ beaconId: `airfield${airfieldIndex}_0`, airfieldIndex, position: { x, y } }) as never;
  const radio = (airfieldIndex: number, comment: string) => ({ radioId: `airfield${airfieldIndex}_0`, airfieldIndex, comment, roles: [], mhz: {}, modulation: {} });
  const radios = [radio(4, "Al_Asad"), radio(5, "Balad")];
  // One airfield checked is not enough to trust the numbers for the other.
  assert.deepEqual(namedAirfields(fields, { radios, beacons: [beacon(4, 1_500, 2_500)] }).map((a) => a.name), ["Al Asad", "Airfield 5"]);
  assert.deepEqual(namedAirfields(fields, { radios: [], beacons: [] }).map((a) => a.name), ["Airfield 4", "Airfield 5"]);
});

test("one member of a large ZIP is read alone; damage is an error, absence is not", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "dcs-zip-")), file = path.join(dir, "a.trk");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const zip = new AdmZip();
  zip.addFile("track/action", Buffer.alloc(200_000, 7)); zip.addFile("mission", Buffer.from("mission = {}"));
  zip.writeZip(file);
  assert.equal(readZipEntry(file, "mission")?.toString(), "mission = {}");
  assert.equal(readZipEntry(file, "nothing"), undefined);
  writeFileSync(file, "not a zip at all");
  assert.equal(readZipEntry(file, "mission"), undefined);
});

test("a recorded flight inside a mission may be large, nothing else may", () => {
  const big = ARCHIVE_LIMITS.maxEntryUncompressed + 1, entry = (name: string, uncompressedSize = big) => ({ name, uncompressedSize, compressedSize: Math.ceil(uncompressedSize / 10) });
  assert.doesNotThrow(() => assertArchiveWithinLimits([entry("track/action")] as never));
  assert.throws(() => assertArchiveWithinLimits([entry("mission")] as never), /per-entry limit/);
  assert.throws(() => assertArchiveWithinLimits([entry("track/action", ARCHIVE_LIMITS.maxTotalUncompressed + 1)] as never));
});

test("weapon files may name a value first, but still run nothing", () => {
  const read = (text: string) => parseLuaDataFile(text, "unitPayloads");
  assert.doesNotThrow(() => read('local unitPayloads = { ["name"] = "X" }\nreturn unitPayloads'));
  assert.match(JSON.stringify(read('local a = "one"\nlocal unitPayloads = { ["name"] = a }\nreturn unitPayloads')), /one/);
  for (const bad of ['local a = os.time()\nlocal unitPayloads = { a }', 'local a = b\nlocal unitPayloads = { a }', 'local a = {}\nlocal unitPayloads = { a }', 'local unitPayloads = { missing }']) assert.throws(() => read(bad));
});

test("a player's strike flight can come before its target; an AI one cannot", () => {
  const m = newMissionTable("Caucasus", 0), strike = { ...jet, role: "strike" as const, category: "plane" as const };
  assert.match(createFlight(m, { ...strike, name: "Me", skill: "Player" }).warnings.join(), /No target yet/);
  assert.throws(() => createFlight(m, { ...strike, name: "Ai" }), /requires targetGroup/);
});

test("without a player, blue is the player's side; a first pylon other than 1 still counts as armed", () => {
  const m = newMissionTable("Caucasus", 0);
  addGroundGroup(m, "vehicle", { side: "red", country: "Russia", name: "Enemy", type: "T-72B", count: 1, x: 0, y: 0 });
  assert.equal(missionFeatures(m).counts.enemyGround, 1);
  addAircraftGroup(m, "plane", { ...jet, name: "Cap", task: "CAP" });
  assert.match(aiProblems(m).join(), /no weapons/);
  asTable(luaArray(findGroup(m, "Cap")!.group.units)[0].payload)!.pylons = { 2: { CLSID: "x" } };
  assert.doesNotMatch(aiProblems(m).join(), /no weapons/);
});

test("exactly one of several things happens", () => {
  const m = newMissionTable("Caucasus", 0), draw = { label: "Raid", trigger: { on: "coalition_in_zone" as const, zone: "Z", coalition: "blue" as const } };
  addTriggerZone(m, { name: "Z", x: 0, y: 0, radius: 1_000 });
  for (const name of ["North", "South"]) { addAircraftGroup(m, "plane", { ...jet, name }); findGroup(m, name)!.group.lateActivation = true; }
  const before = JSON.stringify(m);
  assert.throws(() => addRandomEvent(m, { ...draw, trigger: { ...draw.trigger, zone: "Nowhere" }, outcomes: [{ activate: ["North"] }, {}] }));
  assert.throws(() => addRandomEvent(m, { ...draw, outcomes: [{ activate: ["North"] }, { activate: ["North"] }] }), /only one outcome/);
  assert.equal(JSON.stringify(m), before, "nothing is left behind");
  const { flag, triggers } = addRandomEvent(m, { ...draw, outcomes: [{ activate: ["North"] }, { activate: ["South"], message: "Bandits south" }, {}] });
  assert.equal(triggers.length, 3);
  const compiled = asTable(m.trig)!;
  assert.match(String(asTable(compiled.actions)![triggers[0]]), new RegExp(`a_set_flag_random\\("?${flag}"?, 1, 3\\)`));
  assert.match(String(asTable(compiled.conditions)![triggers[2]]), new RegExp(`c_flag_equals\\("?${flag}"?, 2\\)`));
});

test("an area with too little known ground moves to better ground, but only as far as allowed", () => {
  const spots = Array.from({ length: 900 }, (_, i) => ({ x: 40_000 + (i % 30) * 700, y: Math.floor(i / 30) * 700 }));
  const gap = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
  const ground = {
    find: (q: { x: number; y: number; radiusMetres: number; limit: number }) => spots.map((s) => ({ ...s, missions: 1, largestGroup: 8, airDefence: true, distanceMetres: gap(s, q) })).filter((s) => s.distanceMetres <= q.radiusMetres).sort((a, b) => a.distanceMetres - b.distanceMetres).slice(0, q.limit),
    known: (x: number, y: number) => spots.some((s) => gap(s, { x, y }) <= 500),
  };
  const amount = (typical: number) => ({ low: typical, typical, high: typical }), amounts = { enemyAirDefence: amount(4), enemyGround: amount(4), friendlyGround: amount(0) };
  const args = { name: "A", side: "red" as const, country: "Russia", x: 0, y: 10_000, size: "small" as const, events: false };
  assert.throws(() => buildAreaWhereItFits(newMissionTable("Caucasus", 0), args, amounts, ground, 0), /nothing was built/);
  const m = newMissionTable("Caucasus", 0), made = buildAreaWhereItFits(m, args, amounts, ground, 80_000);
  assert.match(made.notes[0], /moved \d+ km/);
  assert.ok([...allGroups(m)].length > 0);
});
