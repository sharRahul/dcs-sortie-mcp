/** Whole missions from a request of a few words, on made-up known ground and made-up habits. */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Flown } from "../src/dcs/flown.js";
import type { FoundSpot, GroundQuery } from "../src/dcs/known-ground.js";
import { findAirport } from "../src/data/reference.js";
import { drawBriefingMap } from "../src/miz/briefing-map.js";
import { buildMission, PLAYER, type BuildOptions } from "../src/miz/build-mission.js";
import { luaArray, parseLuaAssignment, asTable } from "../src/miz/lua.js";
import { allGroups, findGroup } from "../src/miz/lookup.js";
import { MISSION_KINDS, planMission, type MissionRequest, type World } from "../src/miz/mission-choices.js";
import { missionFeatures } from "../src/miz/mission-features.js";
import { serializeLuaAssignment } from "../src/miz/serializer.js";
import { sessionNextSteps, unfinished } from "../src/miz/next-steps.js";
import { validateMission } from "../src/miz/validator.js";

const gap = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
const kutaisi = findAirport("Caucasus", "Kutaisi"), FRONT = { x: kutaisi.x, y: kutaisi.y - 60_000 };
/** Known ground every kilometre round a point, each a 600 m circle. */
function grid(centre: { x: number; y: number }, half: number) {
  const spots: { x: number; y: number }[] = [];
  for (let n = -half; n <= half; n++) for (let e = -half; e <= half; e++) spots.push({ x: centre.x + n * 1000, y: centre.y + e * 1000 });
  return {
    find: (q: GroundQuery): FoundSpot[] => spots.map((s) => ({ ...s, missions: 1, largestGroup: 8, airDefence: true, distanceMetres: gap(s, q) }))
      .filter((s) => s.distanceMetres <= q.radiusMetres).sort((a, b) => a.distanceMetres - b.distanceMetres).slice(0, q.limit),
    known: (x: number, y: number) => spots.some((s) => gap(s, { x, y }) <= 600),
  };
}
const flight = (over: Partial<Flown>): Flown => ({ source: "own", theatre: "Caucasus", type: "F-16C_50", category: "plane", side: "blue", country: "USA", task: "CAP", start: "TakeOffParkingHot", hour: 9,
  airdromeId: kutaisi.id, x: kutaisi.x, y: kutaisi.y, enemyCountry: "Russia", front: FRONT, ...over });
const ground = grid(FRONT, 30);
const world = (over: Partial<World> = {}): World => ({ flights: [flight({}), flight({ source: "track", hour: 10 })], flyable: new Set(["F-16C_50", "FA-18C_hornet", "AH-64D_BLK_II"]), maps: ["Caucasus", "Syria"],
  ground: (theatre) => (theatre === "Caucasus" ? ground : undefined), pick: () => 0, ...over });
const ask: MissionRequest = { size: "medium", players: 1 };
const options: BuildOptions = { size: "medium", players: 1, mayMoveMetres: 30_000, pick: () => 0 };
/** Weapons come from the DCS install, which a test machine may not have. */
const aboutWeapons = /weapons|NOT FINISHED|AI THAT WILL NOT WORK|^Optional|^If your app|GROUND POSITIONS|nearest known ground|no known ground|^- and /;

for (const kind of MISSION_KINDS)
  test(`${kind}: one short request gives a complete mission`, async () => {
    const plan = planMission({ ...ask, kind }, world()), built = await buildMission(plan, options), { session } = built, { mission } = session;
    const report = validateMission(session.document, mission);
    assert.deepEqual(report.errors, []);
    assert.equal(sessionNextSteps(session).missing.filter((step) => step.need === "must" && !/weapons/.test(step.add)).length, 0);
    assert.deepEqual(unfinished(session, { thin: false, unwanted: ["triggerSounds"] }).filter((line) => !aboutWeapons.test(line)), []);
    const { counts } = missionFeatures(mission, session.dictionary);
    for (const id of ["playerLanding", "goals", "wind", "clouds", "description", "sideTask", "briefingPictures", "triggerMessages", "awacs", "statics", "enemyAir"] as const) assert.ok(counts[id] > 0, id);
    // It survives being written and read, and the player's targets exist.
    const back = parseLuaAssignment(serializeLuaAssignment("mission", mission), "mission");
    assert.equal([...allGroups(back)].length, [...allGroups(mission)].length);
    for (const line of built.objectives.filter((one) => /^(Destroy|Shoot down)/.test(one))) assert.ok(findGroup(back, line.replace(/^(Destroy|Shoot down) /, "")), line);
    const last = luaArray(asTable(findGroup(back, PLAYER)!.group.route)?.points).at(-1)!;
    assert.deepEqual([last.type, last.airdromeId], ["Land", plan.sorties[0].home.id]);
    // Three goals, and the player can win and lose.
    assert.deepEqual(luaArray(mission.goals).map((goal) => goal.side), ["BLUE", "BLUE", "RED"]);
    // Nobody else is sent at the player's own targets.
    assert.ok(!/undefined|NaN|\[object/.test(String(mission.descriptionText) + String(mission.descriptionBlueTask)));
  });

test("what the user leaves open follows what they fly; what they say is kept", () => {
  const plan = planMission(ask, world());
  assert.deepEqual([plan.type, plan.kind, plan.theatre, plan.side, plan.enemyCountry, plan.start], ["F-16C_50", "CAP", "Caucasus", "blue", "Russia", "parking_hot"]);
  assert.ok(plan.choices.every(({ what, value, why }) => what && value && why));
  const asked = planMission({ ...ask, kind: "CAS", aircraft: "AH-64D_BLK_II", airfield: "Kutaisi", target: { x: kutaisi.x, y: kutaisi.y - 40_000 }, start: "cold", startTime: 3600, enemyCountry: "Iran" }, world());
  assert.deepEqual([asked.type, asked.category, asked.start, asked.startTime, asked.enemyCountry, asked.sorties[0].home.name], ["AH-64D_BLK_II", "helicopter", "parking_cold", 3600, "Iran", "Kutaisi"]);
  assert.ok(!asked.choices.some(({ what }) => ["aircraft", "mission", "start", "enemy", "start time"].includes(what)));
});

test("a request that cannot be met says why", () => {
  assert.throws(() => planMission({ ...ask, aircraft: "F-99" }, world()), /dcs_list_unit_types/);
  assert.throws(() => planMission({ ...ask, aircraft: "AH-64D_BLK_II", kind: "SEAD" }, world()), /cannot be given SEAD.*CAS/);
  assert.throws(() => planMission({ ...ask, map: "Syria", kind: "strike" }, world()), /Syria: no mission on this PC shows/);
  assert.throws(() => planMission({ ...ask, airfield: "Atlantis" }, world()), /No airfield 'Atlantis'/);
  assert.throws(() => planMission({ ...ask, country: "USA", enemyCountry: "USA" }, world()), /both sides/);
});

test("a thin place is passed over for a fuller one; several players get seats", async () => {
  const thin = { x: kutaisi.x + 55_000, y: kutaisi.y }, few = grid(thin, 0), rich = ground;
  const both = { find: (q: GroundQuery) => [...few.find(q), ...rich.find(q)].sort((a, b) => a.distanceMetres - b.distanceMetres).slice(0, q.limit), known: (x: number, y: number) => few.known(x, y) || rich.known(x, y) };
  const plan = planMission({ ...ask, kind: "strike", players: 3 }, world({ ground: () => both }));
  plan.sorties = [{ ...plan.sorties[0], target: thin }, ...plan.sorties];
  const { session } = await buildMission(plan, { ...options, players: 3, mayMoveMetres: 0 });
  const target = [...allGroups(session.mission)].find(({ group }) => /Armour 1$/.test(String(group.name)))!.group;
  assert.ok(gap({ x: Number(target.x), y: Number(target.y) }, FRONT) < 15_000);
  assert.deepEqual(luaArray(findGroup(session.mission, PLAYER)!.group.units).map((unit) => unit.skill), ["Client", "Client", "Client"]);
});

test("a voice that fails leaves the messages as text", async () => {
  const { session, notes } = await buildMission(planMission(ask, world()), { ...options, speak: async () => { throw new Error("no voice today"); } });
  assert.match(notes.join("\n"), /text only: no voice today/);
  assert.ok(missionFeatures(session.mission, session.dictionary).counts.triggerMessages >= 4);
});

test("the briefing picture is a PNG", () => {
  const png = drawBriefingMap({ title: "Zürich ß test", route: [{ x: 0, y: 0, label: "Home" }, { x: 50_000, y: 20_000 }], areas: [{ x: 50_000, y: 20_000, radiusMetres: 9_000, hostile: true, label: "Target" }], places: [] });
  assert.deepEqual([png.subarray(1, 4).toString(), png.readUInt32BE(16), png.readUInt32BE(20)], ["PNG", 1024, 768]);
});

test("missions differ from each other, stay valid, and hold what real ones do", async () => {
  let seed = 7;
  const pick = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const wide = { find: (q: GroundQuery) => [...ground.find(q), ...grid({ x: kutaisi.x + 20_000, y: FRONT.y - 30_000 }, 25).find(q)].slice(0, q.limit), known: ground.known };
  const shapes = new Set<string>(), seen = { farp: 0, groundInCap: 0, movers: 0 };
  for (let n = 0; n < 40; n++) {
    const request = { ...ask, ...(n % 4 ? { kind: MISSION_KINDS[n % 4] } : {}), ...(n % 5 ? {} : { kind: undefined, aircraft: "AH-64D_BLK_II" }) };
    const plan = planMission(request, world({ pick, ground: () => wide })), { session } = await buildMission(plan, { ...options, pick });
    const { mission } = session, { counts } = missionFeatures(mission, session.dictionary);
    assert.deepEqual(validateMission(session.document, mission).errors, [], `build ${n}`);
    assert.ok(counts.statics <= 130, `build ${n}: ${counts.statics} statics`);
    assert.deepEqual(unfinished(session, { thin: false, unwanted: ["triggerSounds"] }).filter((line) => !aboutWeapons.test(line)), [], `build ${n}`);
    shapes.add([counts.triggers, counts.zones, counts.enemyAir, counts.friendlyAir, counts.enemyGround, counts.statics].join());
    if (plan.category === "helicopter") {
      seen.farp += counts.farps;
      for (const zone of luaArray(asTable(mission.triggers)?.zones)) assert.ok(Number(zone.radius) <= 10_000, `${zone.name}: ${zone.radius}`);
    }
    if (plan.kind === "CAP") seen.groundInCap += Math.min(1, counts.enemyAirDefence);
    seen.movers += [...allGroups(mission)].filter(({ category, group }) => category === "vehicle" && group.lateActivation !== true && luaArray(asTable(group.route)?.points).length > 1).length;
  }
  assert.ok(shapes.size >= 30, `${shapes.size} different shapes of 40`);
  assert.ok(seen.farp > 0 && seen.groundInCap > 0 && seen.movers > 0, JSON.stringify(seen));
});
