/**
 * A whole defended area in one go: targets, layered air defence, reserves and friendly forces, on ground where
 * editor-made missions have vehicles.
 *
 * Amounts and distances follow data/mission-patterns.json; unit types are the ones editor-made missions use most,
 * filtered by what the country is offered. How the sides are laid out (rings, which site stays dark, what the
 * reserves react to) is this project's convention. Nothing is placed on ground no known mission has used: if there is
 * too little of it, fewer groups are built and the answer says so.
 */
import { countryOffers } from "../data/reference.js";
import type { FoundSpot, GroundQuery } from "../dcs/known-ground.js";
import { setAiBehaviour } from "./ai-behaviour.js";
import { addGroundGroup, addTriggerZone, addWaypoint, type UnitComposition } from "./authoring.js";
import { asTable, luaArray, type LuaTable } from "./lua.js";
import { allGroups, findGroup, type Side } from "./lookup.js";
import type { Amounts } from "./next-steps.js";
import { addReactiveSpawn } from "./reactive.js";
import { SITE_TEMPLATES, type SiteTemplate } from "./templates.js";
import { addTrigger } from "./triggers.js";

export const AREA_SIZES = ["small", "medium", "large"] as const;
export type AreaSize = (typeof AREA_SIZES)[number];
type XY = { x: number; y: number };

export interface DefendedAreaArgs {
  name: string;
  side: Extract<Side, "red" | "blue">;
  country: string;
  x: number;
  y: number;
  size: AreaSize;
  /** Country of the attackers' ground forces; undefined = none are placed. */
  friendlyCountry?: string;
  /** Site template ids to choose from instead of the usual ones. */
  sites?: string[];
  /** Late-appearing forces, chance and a SAM that stays dark. */
  events: boolean;
  /** Target groups that drive along a road; the ones placed last, never the first three. Default none. */
  moving?: number;
  /** Late-appearing groups, when `events` is on. Default: 1 to 3 by size. */
  reserves?: number;
  /** Radius of the zone that wakes the dark SAM. Default: 7 km more than the area. */
  approachMetres?: number;
}
export interface Ground {
  find(query: GroundQuery): FoundSpot[];
  /** Whether a vehicle is known to have stood here. */
  known(x: number, y: number): boolean;
}
export interface PlacedGroup { name: string; role: string; x: number; y: number; units: number; state: string }

/** Low, typical and high amount of real missions. */
const LEVEL: Record<AreaSize, keyof Amounts> = { small: "low", medium: "typical", large: "high" };
const RADIUS: Record<AreaSize, number> = { small: 8_000, medium: 12_000, large: 18_000 };
const SITES: Record<AreaSize, number> = { small: 1, medium: 2, large: 3 };
const RESERVES: Record<AreaSize, number> = { small: 1, medium: 2, large: 3 };

/** Per role: the most used types first, eastern and western. The first few the country is offered are used in turn. */
const FLAK = ["ZSU-23-4 Shilka", "Osa 9A33 ln", "Strela-10M3", "Strela-1 9P31", "ZU-23 Emplacement", "Tor 9A331", "2S6 Tunguska", "Ural-375 ZU-23",
  "M1097 Avenger", "Vulcan", "M6 Linebacker", "Gepard", "Roland ADS", "SA-18 Igla manpad", "Soldier stinger", "HQ-7_LN_SP"];
const MIXES: { role: string; blocks: { types: string[]; count: number }[] }[] = [
  { role: "Armour", blocks: [{ types: ["T-72B", "T-55", "T-80UD", "M-1 Abrams", "Leopard-2", "Challenger2", "Leclerc", "Merkava_Mk4", "M-60", "ZTZ96B"], count: 3 }] },
  { role: "Mechanised", blocks: [{ types: ["BMP-2", "BMP-1", "BTR-80", "BMP-3", "M-2 Bradley", "Marder", "MCV-80", "M-113", "ZBD04A", "LAV-25"], count: 3 }] },
  { role: "Artillery", blocks: [{ types: ["SAU Gvozdika", "SAU Akatsia", "SAU Msta", "M-109", "Grad-URAL", "MLRS", "PLZ05"], count: 3 }] },
  { role: "Supply", blocks: [{ types: ["Ural-375", "Ural-4320T", "KAMAZ Truck", "M 818", "GAZ-66", "Land_Rover_101_FC"], count: 3 }, { types: ["ATZ-10", "ATMZ-5", "M978 HEMTT Tanker"], count: 1 }] },
  { role: "Infantry", blocks: [{ types: ["Infantry AK", "Soldier AK", "Infantry AK Ins", "Soldier M4"], count: 4 }] },
];
const USUAL_SITES = ["SA-6", "SA-2", "SA-11", "SA-3", "Hawk", "NASAMS", "Rapier"], LONG_RANGE = ["SA-10", "Patriot"], EWR = ["EWR-1L13", "EWR-55G6"];

const distance = (a: XY, b: XY) => Math.hypot(a.x - b.x, a.y - b.y);
const offered = (country: string, types: string[]) => types.filter((type) => countryOffers(country, type) !== false);

export const hasGroundForces = (country: string) => MIXES.some(({ role, blocks }) => role === "Armour" && blocks.some((block) => offered(country, block.types).length > 0));

/** Where each unit of a column or a template ends up, to check it before placing. */
function footprint(at: XY, heading: number, units: number, spacing: number, offsets?: SiteTemplate["offsets"]): XY[] {
  const h = (heading * Math.PI) / 180;
  return Array.from({ length: units }, (_, i) => {
    const { forward, right } = offsets?.[i] ?? { forward: -i * spacing, right: 0 };
    return { x: at.x + forward * Math.cos(h) - right * Math.sin(h), y: at.y + forward * Math.sin(h) + right * Math.cos(h) };
  });
}

type AreaAmounts = Record<"enemyAirDefence" | "enemyGround" | "friendlyGround", Amounts>;

/** The nearest places with enough known ground for an area of this size, at most three, not overlapping. */
export function placesWithRoom(ground: Ground, centre: XY, size: AreaSize, amounts: AreaAmounts, within = Infinity): FoundSpot[] {
  const radius = RADIUS[size], room = Math.min(amounts.enemyGround[LEVEL[size]] + amounts.enemyAirDefence[LEVEL[size]], 25);
  const all = ground.find({ ...centre, radiusMetres: within === Infinity ? Infinity : within + radius, kind: "any", minUnits: 1, limit: 4_000, apartMetres: 200 });
  const apart: FoundSpot[] = [];
  for (const spot of all) {
    if (apart.length === 3) break;
    if (spot.distanceMetres > within || spot.distanceMetres <= radius / 2 || apart.some((other) => distance(other, spot) <= radius)) continue;
    if (all.filter((other) => distance(other, spot) <= radius).length >= room) apart.push(spot);
  }
  return apart;
}

/**
 * The same, but where the point asked for has too little known ground, the area moves to the best place within
 * `mayMoveMetres`. The answer says how far it moved.
 */
export function buildAreaWhereItFits(target: LuaTable, args: DefendedAreaArgs, amounts: AreaAmounts, ground: Ground, mayMoveMetres: number): ReturnType<typeof buildDefendedArea> {
  const attempt = (at: XY) => {
    const mission = structuredClone(target);
    try { return { mission, area: buildDefendedArea(mission, { ...args, ...at }, amounts, ground) }; } catch (error) { return { error: error as Error }; }
  };
  const strength = (tried: ReturnType<typeof attempt>) => (tried.area ? tried.area.counts.enemyGround + tried.area.counts.enemyAirDefence : 0);
  const wanted = amounts.enemyGround[LEVEL[args.size]] + amounts.enemyAirDefence[LEVEL[args.size]];
  let best = attempt(args), moved = 0;
  if (strength(best) < wanted * 0.6 && mayMoveMetres > 0)
    for (const place of placesWithRoom(ground, args, args.size, amounts, mayMoveMetres)) {
      const tried = attempt(place);
      if (strength(tried) > strength(best) * 1.3) { best = tried; moved = place.distanceMetres; }
      if (strength(best) >= wanted * 0.8) break;
    }
  if (!best.area) throw best.error;
  if (moved) best.area.notes.unshift(`The area was moved ${Math.round(moved / 1000)} km to x=${best.area.centre.x}, y=${best.area.centre.y}: there was too little known ground at the point you gave.`);
  Object.assign(target, best.mission);
  return best.area;
}

export function buildDefendedArea(target: LuaTable, args: DefendedAreaArgs, amounts: AreaAmounts, ground: Ground) {
  const mission = structuredClone(target), attackers: Side = args.side === "red" ? "blue" : "red";
  const level = LEVEL[args.size], radius = RADIUS[args.size], centre = { x: args.x, y: args.y };
  const placed: PlacedGroup[] = [], used: XY[] = [], notes: string[] = [];
  const triggers: number[] = [];
  // Ground already taken by this mission's own units.
  for (const { group } of allGroups(mission)) for (const unit of luaArray(group.units)) used.push({ x: Number(unit.x), y: Number(unit.y) });
  const isFree = (at: XY, apart: number) => used.every((other) => distance(other, at) >= apart);
  const search = (kind: GroundQuery["kind"], from: XY, within: number, limit = 300, minUnits = 1) =>
    ground.find({ ...from, radiusMetres: within, kind, minUnits, limit, apartMetres: 200 });

  interface Unit { role: string; country: string; side: Side; composition: UnitComposition[]; spacing?: number; offsets?: SiteTemplate["offsets"]; headings?: number[]; skill?: string }
  /** Put a group on the first of these spots where every unit stands on known ground. */
  const place = (what: Unit, spots: XY[], apart: number, state = "active"): PlacedGroup | undefined => {
    const units = what.composition.reduce((n, block) => n + block.count, 0), spacing = what.spacing ?? 20;
    // Facing the attackers' side of the map is not known here, so any direction that fits will do.
    for (const at of spots) {
      if (!isFree(at, apart)) continue;
      const first = Math.round(((at.x + at.y) / 10) % 360 + 360) % 360;
      for (let turn = 0; turn < 360; turn += 30) {
        const heading = (first + turn) % 360, points = footprint(at, heading, units, spacing, what.offsets);
        if (!points.every((point) => ground.known(point.x, point.y))) continue;
        const name = `${args.name} ${what.role} ${placed.filter((group) => group.role === what.role).length + 1}`;
        const group = addGroundGroup(mission, "vehicle", { side: what.side, country: what.country, name, type: what.composition[0].type, count: 1, composition: what.composition,
          x: at.x, y: at.y, heading, spacingMetres: spacing, offsets: what.offsets, headingOffsetsDegrees: what.headings, skill: what.skill });
        used.push(...points);
        if (state !== "active") { group.lateActivation = true; group.hidden = true; }
        const done = { name, role: what.role, x: at.x, y: at.y, units, state };
        placed.push(done);
        return done;
      }
    }
    return undefined;
  };

  const mixes = (country: string) => MIXES.flatMap(({ role, blocks }) => {
    const choices = blocks.map((block) => ({ count: block.count, types: offered(country, block.types).slice(0, 2) })).filter((block) => block.types.length);
    return choices.length ? [{ role, make: (n: number): UnitComposition[] => choices.map(({ types, count }) => ({ type: types[n % types.length], count })) }] : [];
  });

  const roomier = (): string => {
    const apart = placesWithRoom(ground, centre, args.size, amounts);
    return apart.length ? `Nearest places with room for a ${args.size} area: ${apart.map((s) => `x=${s.x}, y=${s.y} (${Math.round(s.distanceMetres / 1000)} km away)`).join("; ")}.` : "";
  };

  // --- targets -------------------------------------------------------------------------------------
  const enemyMixes = mixes(args.country), here = { country: args.country, side: args.side as Side };
  if (!enemyMixes.length) throw new Error(`${args.country} is offered none of the usual ground vehicles in the bundled catalogue. Use another country (dcs_list_countries), or place groups with dcs_miz_add_ground_group.`);
  const reserveCount = args.events ? args.reserves ?? RESERVES[args.size] : 0, targetCount = Math.max(1, amounts.enemyGround[level] - reserveCount);
  const area = search("any", centre, radius);
  const targets: PlacedGroup[] = [];
  // Traffic: columns that start on a known road point and drive to another one a few kilometres on.
  const roadPoints = args.moving ? search("road", centre, radius + 5_000, 1_000) : [], columns = enemyMixes.filter(({ role }) => role !== "Infantry");
  const further = (from: XY) => roadPoints.filter((spot) => distance(spot, from) > 2_000 && distance(spot, from) < 15_000).at(-1);
  const starts = roadPoints.filter(further);
  for (let n = 0; n < targetCount; n++) {
    const { role, make } = enemyMixes[n % enemyMixes.length];
    if (n >= Math.max(3, targetCount - (args.moving ?? 0)) && starts.length && columns.length) {
      const column = columns[n % columns.length], done = place({ ...here, role: column.role, composition: column.make(n) }, starts, 400, "active");
      const goal = done && further(done);
      if (goal) {
        asTable(asTable(asTable(findGroup(mission, done.name)!.group.route)?.points)![1])!.action = "On Road";
        addWaypoint(mission, done.name, { x: goal.x, y: goal.y, speedMps: 8, action: "On Road" });
        done.state = "drives along a road";
        targets.push(done);
        continue;
      }
      if (done) { targets.push(done); continue; }
    }
    const group = place({ ...here, role, composition: make(Math.floor(n / enemyMixes.length)) }, area, 800) ?? place({ ...here, role, composition: make(0) }, area, 400);
    if (!group) break;
    targets.push(group);
  }
  if (!targets.length) {
    const better = roomier();
    throw new Error(`No ground within ${radius / 1000} km of here is known to hold vehicles, so nothing was built. ${better || "No mission on this PC covers this map yet; place groups with dcs_miz_add_ground_group and check them with dcs_check_terrain while DCS runs."}`);
  }

  // --- air defence ---------------------------------------------------------------------------------
  const defences: PlacedGroup[] = [], wantDefence = amounts.enemyAirDefence[level];
  const fits = (template: SiteTemplate) => template.composition.every((block) => countryOffers(args.country, block.type) !== false);
  const site = (id: string) => SITE_TEMPLATES.find((template) => template.id.toLowerCase() === id.toLowerCase());
  for (const id of args.sites ?? []) if (!site(id)) throw new Error(`Unknown site template '${id}'. Usable here: ${SITE_TEMPLATES.map((template) => template.id).join(", ")}.`);
  const ids = args.sites ?? [...(args.size === "large" ? LONG_RANGE : []), ...USUAL_SITES];
  const choices = ids.map((id) => site(id)!).filter(fits);
  if (args.sites && !choices.length) throw new Error(`${args.country} is not offered any of: ${args.sites.join(", ")}`);
  const placeSite = (template: SiteTemplate, role: string, spots: XY[]) => place({ ...here, role, composition: template.composition, spacing: template.spacingMetres,
    offsets: template.offsets, headings: template.headingOffsetsDegrees, skill: "Random" }, spots, 600);
  const wide = search("air_defence", centre, radius + 8_000);
  const sams: PlacedGroup[] = [];
  // Each type once before any twice; a type for which no known ground fits is passed over.
  for (let n = 0; n < choices.length * 2 && sams.length < Math.min(SITES[args.size], wantDefence); n++) {
    const template = choices[n % choices.length], done = placeSite(template, `SAM ${template.id}`, wide);
    if (done) sams.push(done);
  }
  defences.push(...sams);
  if (wantDefence > 3) {
    // Early warning stands back: furthest known spot first.
    const template = EWR.map((id) => site(id)!).find(fits);
    const done = template && placeSite(template, "EWR", [...search("air_defence", centre, 30_000)].reverse());
    if (done) defences.push(done);
  }
  const flak = offered(args.country, FLAK).slice(0, 5);
  for (let n = 0, missed = 0; flak.length && defences.length < wantDefence && missed < targets.length; n++) {
    const guarded = targets[n % targets.length];
    const spots = [...search("air_defence", guarded, 3_000, 40), ...search("any", guarded, 3_000, 40)];
    // The commonest way real missions vary: every third launcher is only there half of the time.
    const maybe = args.events && n % 3 === 2;
    const done = place({ ...here, role: "Flak", composition: [{ type: flak[n % flak.length], count: 1 }], skill: "Random" }, spots, 150, maybe ? "present only half of the time" : "active");
    if (!done) { missed++; continue; }
    missed = 0;
    defences.push(done);
    if (maybe) triggers.push(addTrigger(mission, { type: "start", comment: `${done.name}: 50% chance`, conditions: [{ kind: "random_less", percent: 50 }], actions: [{ kind: "activate_group", group: done.name }] }));
  }

  // --- events --------------------------------------------------------------------------------------
  let reserves = 0, zone: string | undefined;
  if (args.events) {
    const dark = sams.at(-1);
    if (dark) {
      zone = `${args.name} approach`;
      addTriggerZone(mission, { name: zone, x: args.x, y: args.y, radius: args.approachMetres ?? radius + 7_000 });
      const flown = [...allGroups(mission)].find(({ group }) => luaArray(group.units).some((unit) => unit.skill === "Player" || unit.skill === "Client"));
      const unitType = flown?.category === "helicopter" ? "HELICOPTER" : "AIRPLANE";
      triggers.push(...setAiBehaviour(mission, { group: dark.name, atStart: { roe: "hold_fire", alarmState: "green" },
        later: { when: { on: "coalition_in_zone", zone, coalition: attackers, unitType }, change: { roe: "weapons_free", alarmState: "red" } } }).triggers);
      findGroup(mission, dark.name)!.group.hidden = true;
      dark.state = `silent until a ${attackers} ${unitType.toLowerCase()} enters '${zone}'`;
    }
    // Not beside the airfield the attackers start from.
    const base = [...allGroups(target)].find(({ side, group }) => side === attackers && luaArray(group.units).some((unit) => unit.skill === "Player" || unit.skill === "Client"))?.group;
    const roads = search("road", centre, radius + 10_000).filter((spot) => distance(spot, centre) > 3_000 && (!base || distance(spot, { x: Number(base.x), y: Number(base.y) }) > 12_000));
    const armour = enemyMixes.find((mix) => mix.role === "Armour") ?? enemyMixes[0];
    for (let n = 0; n < reserveCount; n++) {
      const cause = targets[n % targets.length], reserve = { ...here, role: "Reserve", composition: armour.make(n) };
      const state = `appears one minute after ${cause.name} is destroyed`;
      const onRoad = place(reserve, roads, 300, state), done = onRoad ?? place(reserve, area, 400, state);
      if (!done) break;
      reserves++;
      const goal = onRoad && search("road", cause, 5_000, 1)[0];
      if (goal && distance(goal, done) > 500) {
        const points = asTable(asTable(findGroup(mission, done.name)!.group.route)?.points)!;
        asTable(points[1])!.action = "On Road";
        addWaypoint(mission, done.name, { x: goal.x, y: goal.y, speedMps: 11, action: "On Road" });
        done.state += ", then drives there";
      }
      triggers.push(...addReactiveSpawn(mission, { label: `${done.name} arrives`, trigger: { on: "group_dead", group: cause.name }, activate: [done.name], delaySeconds: 60 }).triggers);
    }
  }

  // --- friendly forces -----------------------------------------------------------------------------
  const friends: PlacedGroup[] = [], wantFriends = args.friendlyCountry ? amounts.friendlyGround[level] : 0;
  if (args.friendlyCountry) {
    const friendlyMixes = mixes(args.friendlyCountry), start = [...allGroups(target)].find(({ side, category }) => side === attackers && category !== "static")?.group;
    const home = start && { x: Number(start.x), y: Number(start.y) };
    // On the attackers' side of the area, the nearest first: a front, not a ring.
    const isTheirSide = (at: XY) => !home || (at.x - args.x) * (home.x - args.x) + (at.y - args.y) * (home.y - args.y) > 0;
    const front = search("any", centre, 70_000, 2_000).filter((spot) => spot.distanceMetres > radius + 5_000 && isTheirSide(spot));
    for (let n = 0; friendlyMixes.length && n < wantFriends; n++) {
      const { role, make } = friendlyMixes[n % friendlyMixes.length];
      const done = place({ role: `Friendly ${role}`, country: args.friendlyCountry, side: attackers, composition: make(Math.floor(n / friendlyMixes.length)) }, front, 800);
      if (!done) break;
      friends.push(done);
    }
  }

  const short = (what: string, have: number, want: number) => { if (have < want) notes.push(`${what}: ${have} of ${want}. There is not enough known ground${what === "Air defence" ? ", or the country has too few suitable types" : ""}; no position was guessed.`); };
  short("Enemy ground groups", targets.length + reserves, targetCount + reserveCount);
  short("Air defence", defences.length, wantDefence);
  if (targets.length + defences.length < (targetCount + wantDefence) / 2) { const better = roomier(); if (better) notes.push(better); }
  if (!sams.length) notes.push("No SAM site fits here on known ground, only guns and single launchers. dcs_miz_add_ground_group with a site template places one.");
  short("Friendly ground groups", friends.length, wantFriends);
  if (args.events && sams.length) notes.push("If you link these SAMs with dcs_miz_configure_iads, Skynet decides when radars go on: build the area with events=false then.");
  notes.push("Every unit stands within 150 m of where a mission made in the editor has a vehicle. Trees, buildings and slope are not known, and none of this was flown in DCS.");
  Object.assign(target, mission);
  return {
    centre, radiusMetres: radius, ...(zone ? { zone } : {}),
    counts: { enemyGround: targets.length + reserves, enemyAirDefence: defences.length, friendlyGround: friends.length, triggers: triggers.length },
    groups: placed, notes,
  };
}
