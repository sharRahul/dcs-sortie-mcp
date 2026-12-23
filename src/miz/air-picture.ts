/**
 * The other aircraft of a mission in one go: AWACS, fighters, SEAD and strike flights on the player's side, and enemy
 * fighters that patrol or come up when the player gets close.
 *
 * Amounts follow data/mission-patterns.json. Heights, speeds, track lengths and distances are medians of about 2,700
 * editor-saved missions. Where each station lies relative to the line from the player to the target, and what wakes the
 * later fighters, is this project's convention. Aircraft types are the ones those missions use most, kept only when the
 * country really flies them (Wikipedia list) or the editor offers them to some countries and not to others.
 */
import { countries, countryOffers, findCountry, findUnitType, realWorldInventory, type FlyingType } from "../data/reference.js";
import type { AreaSize } from "./defended-area.js";
import { addTriggerZone } from "./authoring.js";
import { createFlight, ROLE_TASK, type Role } from "./flight.js";
import { asTable, luaArray, type LuaTable } from "./lua.js";
import { defaultLoadout } from "./loadouts.js";
import { allGroups, findGroup, type Side } from "./lookup.js";
import type { FeatureId, MissionFeatures } from "./mission-features.js";
import type { Amounts } from "./next-steps.js";
import { addReactiveSpawn } from "./reactive.js";

type XY = { x: number; y: number };
export interface AirPictureArgs {
  name: string;
  /** Where the fighting is. */
  x: number;
  y: number;
  size: AreaSize;
  friendlyCountry: string;
  /** Undefined = no enemy aircraft. */
  enemyCountry?: string;
  /** Undefined = when 40% or more of similar missions have one. */
  awacs?: boolean;
  tanker?: boolean;
  /** Use these types instead of the usual ones, e.g. for an earlier decade. */
  friendlyTypes?: string[];
  enemyTypes?: string[];
  /** Part of the enemy fighters come up later instead of flying from the start. */
  events: boolean;
  /** Enemy groups the friendly flights must leave to the player. */
  leave?: string[];
}
export interface PlacedFlight { name: string; role: Role; type: string; count: number; side: Side; loadout?: string; frequencyMHz?: number; state: string }

const LEVEL: Record<AreaSize, keyof Amounts> = { small: "low", medium: "typical", large: "high" };

/** Most used first, eastern and western. */
const EAST: Partial<Record<Role, string[]>> = {
  CAP: ["MiG-29A", "MiG-29S", "Su-27", "MiG-21Bis", "MiG-23MLD", "MiG-25PD", "Su-30", "MiG-31", "Su-33", "J-11A", "JF-17", "MiG-19P", "F-5E-3"],
  SEAD: ["Su-24M", "Su-17M4", "Su-34", "MiG-27K", "Su-25T"],
  CAS: ["Su-25", "Su-25T", "Su-24M", "Su-34", "MiG-27K", "Su-17M4", "L-39ZA", "MiG-21Bis"],
  AWACS: ["A-50", "KJ-2000"], tanker: ["IL-78M"],
};
const WEST: Partial<Record<Role, string[]>> = {
  CAP: ["F-15C", "F-16C_50", "F-16C bl.52d", "FA-18C_hornet", "F/A-18C", "M-2000C", "F-16A MLU", "F-16A", "F-4E-45MC", "F-4E", "F-14B", "F-5E-3"],
  SEAD: ["F-16C_50", "F-16C bl.52d", "FA-18C_hornet", "F/A-18C", "Tornado GR4", "Tornado IDS", "F-4E-45MC"],
  CAS: ["A-10C_2", "A-10C", "A-10A", "F-16C_50", "FA-18C_hornet", "AV8BNA", "F-15E", "F-16C bl.52d", "F-16A MLU", "F-4E-45MC", "F-4E"],
  AWACS: ["E-3A", "E-2C"], tanker: ["KC-135", "KC135MPRS", "KC130", "S-3B Tanker", "IL-78M"],
};
const HELICOPTERS: string[] = ["AH-64D_BLK_II", "AH-64D", "AH-1W", "UH-60A", "Mi-24V", "Mi-28N", "Ka-50", "Mi-24P"];

/** Medians of editor-saved missions: height, speed and length of the track. */
const TRACK = {
  AWACS: { altitudeMetres: 7600, speedMps: 170, length: 52_000 },
  tanker: { altitudeMetres: 4600, speedMps: 173, length: 46_000 },
  CAP: { altitudeMetres: 7000, speedMps: 206, length: 32_000 },
  enemyCAP: { altitudeMetres: 6100, speedMps: 180, length: 28_000 },
};

const distance = (a: XY, b: XY) => Math.hypot(a.x - b.x, a.y - b.y);

/** Playable modules are offered to every country in the editor, which says nothing about who flies them. */
const offeredToAll = (type: string) => countries().every((c) => !Object.values(c.units).some((list) => list.length) || countryOffers(c.name, type) === true);

/** Types of `wanted` this country can be expected to fly in this role, the ones it really has first. */
export function typesFor(country: string, role: Role, wanted: string[]): string[] {
  const known = wanted.filter((type) => {
    const hit = findUnitType(type);
    return hit && (hit.entry as FlyingType).tasks?.includes(ROLE_TASK[role]) && countryOffers(country, type) !== false;
  });
  if (/^(Combined Joint Task Forces|CJTF)/.test(country)) return known.filter((type) => countryOffers(country, type));
  const real = realWorldInventory().countries[findCountry(country)?.name ?? country]?.aircraft ?? [];
  const operated = new Set(real.flatMap((row) => row.dcsForCountry));
  const flown = known.filter((type) => operated.has(type));
  return [...flown, ...known.filter((type) => !operated.has(type) && countryOffers(country, type) === true && !offeredToAll(type))];
}

export const hasFighters = (country: string, side: Side) =>
  typesFor(country, "CAP", [...(side === "red" ? EAST : WEST).CAP!, ...(side === "red" ? WEST : EAST).CAP!]).length > 0;

export function buildAirPicture(target: LuaTable, args: AirPictureArgs, found: MissionFeatures, amounts: Record<FeatureId, Amounts & { share?: number }>) {
  const mission = structuredClone(target), notes: string[] = [], placed: PlacedFlight[] = [], triggers: number[] = [];
  const flown = [...allGroups(mission)].find(({ group }) => luaArray(group.units).some((unit) => unit.skill === "Player" || unit.skill === "Client"));
  if (!flown || !found.player) throw new Error("There is no player flight yet. Create it first with dcs_miz_create_flight: everything here is placed around it.");
  const side = flown.side as Side, enemySide: Side = side === "red" ? "blue" : "red";
  const first = luaArray(asTable(flown.group.route)?.points)[0], home: XY = { x: Number(first?.x ?? flown.group.x), y: Number(first?.y ?? flown.group.y) };
  const front: XY = { x: args.x, y: args.y }, reach = distance(home, front);
  if (reach < 20_000) throw new Error(`The point is ${Math.round(reach / 1000)} km from where the player starts. Give the target area, at least 20 km away.`);
  const u = { x: (front.x - home.x) / reach, y: (front.y - home.y) / reach };
  /** `ahead` metres along the line from `from` towards the enemy, `right` metres to the right of it. */
  const at = (from: XY, ahead: number, right = 0): XY => ({ x: Math.round(from.x + u.x * ahead - u.y * right), y: Math.round(from.y + u.y * ahead + u.x * right) });
  const facing = (Math.atan2(u.y, u.x) * 180) / Math.PI;
  const heading = (enemy: boolean) => (facing + (enemy ? 180 : 0) + 360) % 360;
  /** A racetrack across the line, centred on `centre`. */
  const track = (centre: XY, plan: (typeof TRACK)["CAP"]) => ({ pattern: "Race-Track" as const, point: at(centre, 0, -plan.length / 2), point2: at(centre, 0, plan.length / 2),
    altitudeMetres: plan.altitudeMetres, speedMps: plan.speedMps });

  let unarmed = false;
  interface Plan { role: Role; count: number; start: XY; enemy?: boolean; orbit?: ReturnType<typeof track>; altitudeMetres: number; targetGroup?: string; frequencyMHz?: number; landAt?: string | number; helicopter?: boolean; state: string; late?: boolean }
  const fly = (plan: Plan, types: string[], n: number): PlacedFlight | undefined => {
    if (!types.length) return undefined;
    const country = plan.enemy ? args.enemyCountry! : args.friendlyCountry, type = types[Math.min(n % 2, types.length - 1)];
    const label = `${args.name}${plan.enemy ? " Enemy" : ""} ${plan.role}`;
    const name = `${label} ${placed.filter((flight) => flight.name.startsWith(`${label} `)).length + 1}`;
    const made = createFlight(mission, {
      side: plan.enemy ? enemySide : side, country, name, type, category: plan.helicopter ? "helicopter" : "plane", role: plan.role, count: plan.count, skill: "High",
      ...plan.start, heading: heading(Boolean(plan.enemy)), altitudeMetres: plan.altitudeMetres, orbit: plan.orbit, targetGroup: plan.targetGroup, loadout: "auto", landAt: plan.landAt,
      ...(plan.frequencyMHz ? { config: { frequencyMHz: plan.frequencyMHz, modulation: 0 as const } } : {}),
    });
    if (!made.loadout && !["AWACS", "tanker"].includes(plan.role)) unarmed = true;
    const group = findGroup(mission, name)!.group;
    if (plan.late) group.lateActivation = true;
    if (plan.enemy) group.hidden = true;
    const done = { name, role: plan.role, type, count: plan.count, side: plan.enemy ? enemySide : side, ...(made.loadout ? { loadout: made.loadout } : {}),
      ...(plan.frequencyMHz ? { frequencyMHz: plan.frequencyMHz } : {}), state: plan.state };
    placed.push(done);
    return done;
  };
  /** Types with a stock loadout, when there are any: an unarmed flight is no use. */
  const armed = (types: string[], role: Role) => { const ready = types.filter((type) => defaultLoadout(type, ROLE_TASK[role])); return ready.length ? ready : types; };
  const wing = (own: boolean, role: Role) => {
    const given = own ? args.friendlyTypes : args.enemyTypes, country = own ? args.friendlyCountry : args.enemyCountry!;
    const support = role === "AWACS" || role === "tanker";
    if (given && !support) {
      for (const type of given) {
        if (!findUnitType(type)) throw new Error(`Unknown aircraft type '${type}'. Look it up with dcs_list_unit_types.`);
        if (countryOffers(country, type) === false) throw new Error(`${country} is not offered '${type}'.`);
      }
      return given.filter((type) => { const hit = findUnitType(type)!; return hit.category === "plane" && (hit.entry as FlyingType).tasks?.includes(ROLE_TASK[role]); });
    }
    const [mine, other] = (own ? side : enemySide) === "red" ? [EAST, WEST] : [WEST, EAST];
    const types = typesFor(country, role, [...new Set([...(mine[role] ?? []), ...(other[role] ?? [])])]);
    return support ? types : armed(types, role);
  };

  // --- the player's side -----------------------------------------------------------------------------
  const level = LEVEL[args.size], usual = (id: FeatureId) => (amounts[id].share ?? 1) >= 0.4;
  const support = (role: "AWACS" | "tanker", wanted: boolean, have: number, centre: XY, frequencyMHz: number) => {
    if (!wanted || have) return;
    const plan = TRACK[role], orbit = track(centre, plan);
    if (!fly({ role, count: 1, start: at(orbit.point, -8_000), orbit, altitudeMetres: plan.altitudeMetres, frequencyMHz, state: "on station from the start" }, wing(true, role), 0))
      notes.push(`No ${role}: ${args.friendlyCountry} has no such aircraft in DCS.`);
  };
  support("AWACS", args.awacs ?? usual("awacs"), found.counts.awacs, at(home, -40_000), 251);
  support("tanker", args.tanker ?? usual("tanker"), found.counts.tanker, at(home, 0, 45_000), 253);

  const opposing = [...allGroups(mission)].filter((entry) => entry.side === enemySide && entry.category === "vehicle" && entry.group.lateActivation !== true && !args.leave?.includes(String(entry.group.name)))
    .map(({ group }) => ({ name: String(group.name), x: Number(group.x), y: Number(group.y), types: luaArray(group.units).map((unit) => (findUnitType(String(unit.type))?.entry as { group?: string } | undefined)?.group) }))
    .sort((a, b) => distance(a, front) - distance(b, front));
  const sams = opposing.filter((group) => group.types.includes("AirDefence") && group.types.length > 2), 
    // The outermost first: the group in the middle is usually the player's own target.
    ground = opposing.filter((group) => !group.types.includes("AirDefence")).reverse();
  const base = first?.airdromeId as number | undefined, helicopterMission = found.player.category === "helicopter";
  const wantFriends = Math.max(0, amounts.friendlyAir[level] - found.counts.friendlyAir);
  let friends = 0;
  // CAP first, then whatever has a target: the mix of real strike missions.
  const cycle: Role[] = helicopterMission ? ["CAS", "CAS", "CAP"] : ["CAP", "SEAD", "CAS", "CAS"];
  const used: Partial<Record<Role, number>> = {};
  for (let n = 0, idle = 0; friends < wantFriends && idle < cycle.length; n++) {
    const role = cycle[n % cycle.length], k = used[role] ?? 0, targets = role === "SEAD" ? sams : ground;
    let done: PlacedFlight | undefined;
    // Beside the player's own line, a little behind, each on its own lane.
    const lane = (friends % 2 ? 1 : -1) * (6_000 + 4_000 * friends);
    if (role === "CAP") {
      if (k < 2) {
        const orbit = track(at(front, -20_000 - 25_000 * k), TRACK.CAP);
        done = fly({ role, count: 2, start: at(home, 5_000, lane), orbit, altitudeMetres: TRACK.CAP.altitudeMetres, state: "patrols short of the target area" }, wing(true, role), k);
      }
    } else if (k < targets.length) {
      const helicopter = helicopterMission, types = helicopter ? armed(typesFor(args.friendlyCountry, role, HELICOPTERS), role) : wing(true, role);
      done = fly({ role, count: 2, start: at(home, 5_000, lane), altitudeMetres: helicopter ? 1_000 : role === "SEAD" ? 4_900 : 4_000, targetGroup: targets[k].name, landAt: base, helicopter,
        state: `attacks ${targets[k].name}${base === undefined ? "" : ", then lands at the player's airfield"}` }, types, k);
    }
    used[role] = k + 1;
    if (done) { friends++; idle = 0; } else idle++;
  }
  const attacked = placed.filter((flight) => flight.role === "CAS").map((flight) => flight.state.replace(/^attacks (.*?)(, then.*)?$/, "$1"));
  if (attacked.length) notes.push(`Friendly aircraft may destroy ${attacked.join(", ")} without the player: leave those out of the player's win conditions.`);
  if (friends < wantFriends) notes.push(`Friendly flights: ${friends} of the usual ${wantFriends}. Attack flights need enemy ground groups or SAM sites to go for: add those first (dcs_miz_add_defended_area), then call this again.`);

  // --- the enemy -------------------------------------------------------------------------------------
  let enemies = 0, zone: string | undefined;
  const wantEnemies = args.enemyCountry ? Math.max(0, amounts.enemyAir[level] - found.counts.enemyAir) : 0;
  if (wantEnemies) {
    const fighters = wing(false, "CAP");
    if (!fighters.length) notes.push(`No enemy aircraft: ${args.enemyCountry} has no fighters in the usual list. Give enemyTypes, or another enemyCountry.`);
    // About two in five are not there at first, as in real missions.
    const later = args.events ? Math.round(wantEnemies * 0.4) : 0;
    for (let n = 0; fighters.length && n < wantEnemies; n++) {
      const late = n >= wantEnemies - later, chance = late && (n - (wantEnemies - later)) % 2 === 1;
      if (late && !zone) {
        zone = `${args.name} intercept line`;
        // Never so wide that the player starts inside it.
        addTriggerZone(mission, { name: zone, ...front, radius: Math.min(40_000, Math.round(reach * 0.7)) });
      }
      // Patrols stand behind the target area; the late ones start further back and come to it.
      const orbit = track(late ? front : at(front, 40_000 + 20_000 * n, (n % 2 ? 1 : -1) * 12_000 * n), TRACK.enemyCAP);
      const start = late ? at(front, 90_000, (n % 2 ? 1 : -1) * 15_000) : at(orbit.point, 15_000);
      const state = !late ? "patrols behind the target area" : `takes off for the target area after the player enters '${zone}'${chance ? ", but only half of the time" : ""}`;
      const done = fly({ role: "CAP", count: 2, enemy: true, start, orbit, altitudeMetres: TRACK.enemyCAP.altitudeMetres, state, late }, fighters, n);
      if (!done) break;
      enemies++;
      if (late) triggers.push(...addReactiveSpawn(mission, { label: `${done.name} comes up`, trigger: { on: "group_in_zone", zone: zone!, group: String(flown.group.name) },
        activate: [done.name], ...(chance ? { chancePercent: 50, delaySeconds: 120 } : {}) }).triggers);
    }
  }

  if (!placed.length) notes.unshift("Nothing was added: the mission already has the usual number of flights.");
  if (unarmed) notes.push("Some flights carry no weapons because no stock loadout was found (is DCS installed on this PC?). Give them weapons with dcs_miz_set_payload.");
  const tanker = placed.find((flight) => flight.role === "tanker");
  if (tanker) notes.push(`Check that the player's aircraft can refuel from the ${tanker.type}: boom or basket is not in the data.`);
  notes.push("Aircraft are present-day ones unless you named types. For an earlier decade give friendlyTypes and enemyTypes. AI flights start in the air. None of this was flown in DCS.");
  if (placed.length) Object.assign(target, mission);
  return { ...(zone && placed.length ? { zone } : {}), counts: { friendly: friends, support: placed.filter((flight) => flight.role === "AWACS" || flight.role === "tanker").length, enemy: enemies, triggers: triggers.length }, flights: placed, notes };
}
