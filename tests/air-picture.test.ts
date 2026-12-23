/** The other aircraft around the player: amounts, geometry, targets and the ones that come up later. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAirPicture, typesFor, type AirPictureArgs } from "../src/miz/air-picture.js";
import { addGroundGroup, addTriggerZone, newMissionTable } from "../src/miz/authoring.js";
import { createFlight } from "../src/miz/flight.js";
import { asTable, luaArray, parseLuaAssignment, type LuaTable } from "../src/miz/lua.js";
import { findGroup } from "../src/miz/lookup.js";
import { missionFeatures } from "../src/miz/mission-features.js";
import { usualAmounts } from "../src/miz/next-steps.js";
import { addReactiveSpawn } from "../src/miz/reactive.js";
import { serializeLuaAssignment } from "../src/miz/serializer.js";

const text = (m: LuaTable) => serializeLuaAssignment("mission", m);
const front = { x: -200000, y: 560000 };
const area: AirPictureArgs = { name: "Air", ...front, size: "medium", friendlyCountry: "USA", enemyCountry: "Russia", events: true };
const mission = () => {
  const m = newMissionTable("Caucasus", 30000);
  createFlight(m, { side: "blue", country: "USA", name: "Me", type: "F-16C_50", category: "plane", role: "CAS", count: 2, skill: "Player", x: 0, y: 0, heading: 0, start: { kind: "parking_hot", airfield: "Kutaisi" } });
  ["Near", "Middle", "Far"].forEach((name, i) => addGroundGroup(m, "vehicle", { side: "red", country: "Russia", name, type: "T-72B", count: 3, x: front.x + i * 4000, y: front.y }));
  addGroundGroup(m, "vehicle", { side: "red", country: "Russia", name: "Site", type: "Kub 1S91 str", count: 1, composition: [{ type: "Kub 1S91 str", count: 1 }, { type: "Kub 2P25 ln", count: 3 }], x: front.x, y: front.y + 6000 });
  return m;
};
const build = (m: LuaTable, more: Partial<AirPictureArgs> = {}) => { const found = missionFeatures(m); return buildAirPicture(m, { ...area, ...more }, found, usualAmounts(found)); };
const points = (m: LuaTable, name: string) => luaArray(asTable(findGroup(m, name)!.group.route)?.points);
const away = (a: { x?: unknown; y?: unknown }, b: { x?: unknown; y?: unknown }) => Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y));

test("the usual flights are added, each where it belongs", () => {
  const m = mission(), home = points(m, "Me")[0], made = build(m);
  const back = parseLuaAssignment(text(m), "mission"), counts = missionFeatures(back).counts, usual = usualAmounts(missionFeatures(back));
  assert.deepEqual([counts.awacs, counts.friendlyAir, counts.enemyAir], [1, usual.friendlyAir.typical, usual.enemyAir.typical]);
  const roles = made.flights.filter((flight) => flight.side === "blue").map((flight) => flight.role);
  assert.deepEqual(roles, ["AWACS", "CAP", "SEAD", "CAS", "CAS"]);

  // The AWACS stays behind the player; enemy patrols stand behind the front.
  assert.ok(away(points(back, "Air AWACS 1")[1], front) > away(home, front));
  const patrol = points(back, "Air Enemy CAP 1")[1];
  assert.ok(away(patrol, home) > away(front, home));
  assert.equal(luaArray(asTable(asTable(patrol.task)?.params)?.tasks).some((task) => task.id === "Orbit"), true);

  // Attack flights go for the outer targets and land at the player's airfield.
  assert.match(made.flights.find((flight) => flight.name === "Air CAS 1")!.state, /^attacks Far,/);
  assert.match(made.notes.join("\n"), /may destroy Far, Middle/);
  assert.equal(points(back, "Air SEAD 1").at(-1)!.airdromeId, home.airdromeId);
});

test("later fighters wait for the player, who does not start inside the zone", () => {
  const m = mission(), home = points(m, "Me")[0], made = build(m, { size: "large" });
  const late = made.flights.filter((flight) => findGroup(m, flight.name)!.group.lateActivation === true);
  assert.ok(late.length >= 2 && late.every((flight) => flight.side === "red"));
  const actions = luaArray(m.trigrules).flatMap((rule) => luaArray(rule.actions));
  for (const flight of late) assert.ok(actions.some((action) => action.predicate === "a_activate_group" && action.group === findGroup(m, flight.name)!.group.groupId), flight.name);
  const zone = luaArray(asTable(m.triggers)?.zones).find((z) => z.name === made.zone)!;
  assert.ok(away(home, zone) > Number(zone.radius));
  assert.equal(build(mission(), { events: false }).counts.triggers, 0);
});

test("asking twice adds nothing, and mistakes change nothing", () => {
  const m = mission();
  build(m);
  const full = text(m), again = build(m);
  assert.equal(again.flights.length, 0);
  assert.equal(text(m), full);

  const fresh = mission(), before = text(fresh), home = points(fresh, "Me")[0];
  assert.throws(() => build(fresh, { x: Number(home.x), y: Number(home.y) }), /at least 20 km/);
  assert.throws(() => build(fresh, { enemyTypes: ["MiG-99"] }), /MiG-99/);
  assert.throws(() => build(newMissionTable("Caucasus", 0)), /no player flight/);
  assert.equal(text(fresh), before);
});

test("countries get aircraft they fly, not every module the editor offers them", () => {
  const cap = ["FA-18C_hornet", "MiG-21Bis", "Su-27", "F-15C"];
  assert.deepEqual(typesFor("Russia", "CAP", cap), ["Su-27"]);
  assert.ok(typesFor("USA", "CAP", cap).includes("F-15C") && !typesFor("USA", "CAP", cap).includes("MiG-21Bis"));
  assert.deepEqual(typesFor("Insurgents", "CAP", cap), []);
  assert.ok(typesFor("Combined Joint Task Forces Red", "CAP", cap).includes("MiG-21Bis"));
  const m = mission();
  assert.match(build(m, { enemyCountry: "Insurgents" }).notes.join("\n"), /Insurgents has no fighters/);
});

test("a chance is rolled once at mission start, not every second the event is true", () => {
  const m = mission();
  addTriggerZone(m, { name: "Z", ...front, radius: 5000 });
  findGroup(m, "Far")!.group.lateActivation = true;
  const { triggers } = addReactiveSpawn(m, { label: "Wave", trigger: { on: "group_in_zone", zone: "Z", group: "Me" }, activate: ["Far"], chancePercent: 50 });
  const rules = triggers.map((index) => luaArray(m.trigrules)[index - 1]);
  assert.deepEqual(rules.map((rule) => [rule.predicate, luaArray(rule.rules).map((condition) => condition.predicate)]), [
    ["triggerStart", ["c_random_less"]],
    ["triggerOnce", ["c_part_of_group_in_zone", "c_flag_is_true"]],
  ]);

  // The flags it takes for itself are never the ones the same call names.
  const own = mission();
  findGroup(own, "Far")!.group.lateActivation = true;
  const spawn = addReactiveSpawn(own, { label: "Wave", trigger: { on: "flag", flag: 1 }, activate: ["Far"], setFlag: 2, chancePercent: 50, delaySeconds: 30 });
  const set = spawn.triggers.flatMap((index) => luaArray(luaArray(own.trigrules)[index - 1].actions)).filter((action) => action.predicate === "a_set_flag").map((action) => Number(action.flag));
  assert.equal(new Set([1, ...set]).size, 4, `flags ${set}`);
});
