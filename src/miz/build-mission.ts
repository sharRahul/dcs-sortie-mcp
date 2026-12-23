/**
 * A whole mission from a request of a few words: player flight, target area, other aircraft, route home, weather, win
 * and lose conditions, messages, briefing with a map picture, parked aircraft and radio presets.
 *
 * What the user left open comes from mission-choices.ts. The parts are the same functions the single tools use; the
 * order, the route shapes, the wording and what counts as winning are this project's conventions. A finishing part that
 * fails is reported and left out; without a flight or something to fight there is no mission, and that is an error.
 */
import { installTerrainData } from "../dcs/terrain-files.js";
import { resolveTheatreName, theatreAirports } from "../data/reference.js";
import { airfieldRadio } from "../data/airfield-radio.js";
import { reportProgress, throwIfCancelled } from "../request.js";
import { buildAirPicture, type PlacedFlight } from "./air-picture.js";
import { embedAsset } from "./assets.js";
import { drawBriefingMap } from "./briefing-map.js";
import { addTriggerZone, findGroup, type AircraftStart, type Side, type WaypointArgs } from "./authoring.js";
import { configureMission } from "./configuration.js";
import { buildAreaWhereItFits, type AreaSize, type PlacedGroup } from "./defended-area.js";
import { populateAirfield } from "./dressing.js";
import { appendWaypointTask, createFlight } from "./flight.js";
import { setRoute } from "./groups.js";
import { addAirfieldLanding } from "./landing.js";
import { claimStartAirfields } from "./logistics.js";
import { asTable, luaArray, type LuaTable } from "./lua.js";
import { UNNAMED_PLACE as UNNAMED, type Choice, type MissionKind, type MissionPlan, type Sortie } from "./mission-choices.js";
import { missionFeatures } from "./mission-features.js";
import { usualAmounts } from "./next-steps.js";
import { radioInfo, resetRadioPresets, setRadioPresets } from "./radios.js";
import { addRandomEvent } from "./reactive.js";
import { addGoal, allocateFlags } from "./scoring.js";
import { closeSession, newSession, refresh, type MissionSession } from "./sessions.js";
import { addTrigger, type ActionSpec, type ConditionSpec } from "./triggers.js";
import { setCloudPreset } from "./weather.js";

type XY = { x: number; y: number };
export const WEATHER = { clear: [], scattered: ["Preset1", "Preset2", "Preset3", "Preset4"], broken: ["Preset13", "Preset15", "Preset16"], overcast: ["Preset21", "Preset22", "Preset23"], rain: ["RainyPreset1", "RainyPreset3"] } as const;
export type WeatherKind = keyof typeof WEATHER;
export interface BuildOptions {
  size: AreaSize;
  title?: string;
  weather?: WeatherKind;
  date?: { year: number; month: number; day: number };
  players: number;
  sites?: string[];
  friendlyTypes?: string[];
  enemyTypes?: string[];
  mayMoveMetres: number;
  pick(n: number): number;
  /** Speaks a line and embeds it; undefined = text only. */
  speak?(session: MissionSession, id: string, text: string): Promise<string>;
}
export interface BuiltMission { session: MissionSession; title: string; choices: Choice[]; notes: string[]; objectives: string[]; frequencies: string[]; player: { group: string; type: string; loadout?: string; route: string[] } }

export const PLAYER = "Player";
const AIM: Record<MissionKind, string> = { CAP: "Fighter patrol", CAS: "Close air support", strike: "Strike", SEAD: "Air defence hunt" };
/** Attack aircraft that cruise at half the speed of a fighter. */
const SLOW = /^(A-10|Su-25|TF-51|P-51|AV8B|L-39|C-101|MB-339)/;
const gap = (a: XY, b: XY) => Math.hypot(a.x - b.x, a.y - b.y);
const bearing = (from: XY, to: XY) => Math.round((Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI + 360) % 360;
const COMPASS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
const towards = (degrees: number) => COMPASS[Math.round(degrees / 45) % 8];
const nm = (metres: number) => Math.round(metres / 1852);

/** Too little known ground here for the usual amounts. */
class ThinArea extends Error { constructor(readonly strength: number) { super("too little known ground"); } }

export async function buildMission(plan: MissionPlan, options: BuildOptions): Promise<BuiltMission> {
  const failed: string[] = [], thin: { sortie: Sortie; strength: number }[] = [];
  const attempt = async (sortie: Sortie, enough: number) => {
    const session = newSession(plan.theatre, plan.startTime);
    try {
      return await buildSortie(session, plan, sortie, options, enough);
    } catch (error) {
      closeSession(session.id);
      throwIfCancelled();
      if (error instanceof ThinArea) { thin.push({ sortie, strength: error.strength }); return undefined; }
      failed.push(`${sortie.home.name} to ${sortie.place}: ${(error as Error).message.split(". ")[0]}`);
      return undefined;
    }
  };
  // A well-filled place first; when there is none, the best of the others.
  for (const sortie of plan.sorties) { const built = await attempt(sortie, 0.6); if (built) return built; }
  for (const { sortie } of thin.sort((a, b) => b.strength - a.strength)) { const built = await attempt(sortie, 0); if (built) return built; }
  throw new Error(`The mission could not be built on ${plan.theatre}. ${failed.join("; ")}. Name another map, airfield, target or enemyCountry.`);
}

async function buildSortie(session: MissionSession, plan: MissionPlan, sortie: Sortie, options: BuildOptions, enough: number): Promise<BuiltMission> {
  const { mission } = session, { kind, side, country, enemyCountry, category } = plan, { home, place } = sortie;
  const enemySide: Side = side === "blue" ? "red" : "blue", helicopter = category === "helicopter", notes: string[] = [], choices = [...plan.choices];
  /** A part the mission can do without. */
  const optional = async <T>(what: string, work: () => T | Promise<T>): Promise<T | undefined> => {
    try { return await work(); } catch (error) { throwIfCancelled(); notes.push(`Left out ${what}: ${(error as Error).message}`); return undefined; }
  };
  const step = async (n: number, what: string) => { throwIfCancelled(); await reportProgress(n, 6, what); };

  // --- the player ----------------------------------------------------------------------------------
  await step(0, "Placing your flight");
  const airborne = plan.start === "air";
  const made = createFlight(mission, {
    side, country, name: PLAYER, type: plan.type, category, role: kind, count: options.players > 1 ? options.players : plan.aircraftCount, skill: options.players > 1 ? "Client" : "Player",
    x: home.x, y: home.y, heading: bearing(home, sortie.target), altitudeMetres: airborne ? (helicopter ? 1_000 : 5_000) : undefined, loadout: "auto",
    start: (airborne ? { kind: "air" } : { kind: plan.start, airfield: home.id }) as AircraftStart,
  });
  if (!made.loadout) notes.push(`No stock weapons for ${plan.type} were found (is DCS installed on this PC?): the flight is unarmed. Add weapons with dcs_miz_set_payload.`);
  const lead = String(luaArray(findGroup(mission, PLAYER)!.group.units)[0].name);

  // --- the ground war ------------------------------------------------------------------------------
  await step(1, "Building the target area");
  const amounts = usualAmounts(missionFeatures(mission));
  const wantsGround = kind !== "CAP";
  const build = () => {
    if (!plan.ground) throw new Error(`no mission on this PC shows where ground units can stand on ${plan.theatre}`);
    return buildAreaWhereItFits(mission, { name: place, side: enemySide as "red" | "blue", country: enemyCountry, ...sortie.target, size: options.size, sites: options.sites, events: true, friendlyCountry: country }, amounts, plan.ground, options.mayMoveMetres);
  };
  const area = wantsGround ? build() : amounts.enemyGround.share >= 0.4 ? await optional("the ground forces", build) : undefined;
  if (area && wantsGround) {
    const { enemyGround, enemyAirDefence } = area.counts, level = options.size === "small" ? "low" : options.size === "large" ? "high" : "typical";
    const strength = (enemyGround + enemyAirDefence) / (amounts.enemyGround[level] + amounts.enemyAirDefence[level]);
    if (strength < enough) throw new ThinArea(strength);
  }
  if (area) notes.push(...area.notes.filter((note) => !note.startsWith("If you link")));
  const target = area?.centre ?? sortie.target, reach = gap(home, target);
  if (reach < 20_000) throw new Error(`the target ended up ${Math.round(reach / 1000)} km from home`);
  const targets = kind === "CAP" ? [] : primaryTargets(kind, area!.groups, target);
  if (kind !== "CAP" && !targets.length) throw new Error(kind === "SEAD" ? "no SAM site fits on the known ground" : "no target group fits on the known ground");

  // --- the other aircraft --------------------------------------------------------------------------
  await step(2, "Adding the other aircraft");
  const fly = () => buildAirPicture(mission, { name: "Air", ...target, size: options.size, friendlyCountry: country, friendlyTypes: options.friendlyTypes, enemyTypes: options.enemyTypes, events: true,
    enemyCountry: kind === "CAP" || amounts.enemyAir.share >= 0.4 ? enemyCountry : undefined, leave: targets }, missionFeatures(mission), amounts);
  const air = kind === "CAP" ? fly() : await optional("the other aircraft", fly);
  if (air) notes.push(...air.notes.filter((note) => !/^Friendly (aircraft may destroy|flights: )/.test(note)));
  const flights = air?.flights ?? [], enemies = flights.filter((flight) => flight.side === enemySide);
  if (kind === "CAP") targets.push(...enemies.filter((flight) => flight.state.startsWith("patrols")).slice(0, 2).map((flight) => flight.name));
  if (!targets.length) throw new Error(`${enemyCountry} has no fighters to meet`);

  // --- the route -----------------------------------------------------------------------------------
  await step(3, "Planning the route");
  const legs = route(kind, helicopter, SLOW.test(plan.type), home, target, targets.map((name) => { const { group } = findGroup(mission, name)!; return { x: Number(group.x), y: Number(group.y) }; })[0]);
  setRoute(mission, PLAYER, legs);
  const points = () => luaArray(asTable(findGroup(mission, PLAYER)!.group.route)?.points);
  if (helicopter) for (const point of points().slice(1)) point.alt_type = "RADIO";
  const attack = legs.findIndex(({ name }) => name === "Target") + 2;
  if (attack > 1) for (const name of targets) appendWaypointTask(mission, PLAYER, attack, { kind: "attack_group", group: name });
  addAirfieldLanding(mission, PLAYER, home.id);

  // --- weather, mission data -----------------------------------------------------------------------
  const sky = options.weather ?? "scattered";
  if (!options.weather) choices.push({ what: "weather", value: "scattered clouds, light wind", why: "nothing was said about it" });
  const windFrom = options.pick(36) * 10, windSpeed = 2 + options.pick(4) + (sky === "rain" || sky === "overcast" ? 3 : 0);
  // DCS stores where the wind blows to.
  const wind = (speed: number, turn: number) => ({ speed, dir: (windFrom + 180 + turn) % 360 });
  const near = place === UNNAMED ? `${towards(bearing(home, target))} of ${home.name}` : `near ${place}`;
  const title = options.title ?? `${AIM[kind]} ${near}`;
  configureMission(mission, { title, ...(options.date ? { date: options.date } : {}), weather: { wind: { atGround: wind(windSpeed, 0), at2000: wind(windSpeed + 4, 10), at8000: wind(windSpeed + 10, 20) } }, bullseyes: { blue: target, red: target } });
  const presets = WEATHER[sky];
  if (presets.length) await optional("the clouds", () => setCloudPreset(mission, presets[options.pick(presets.length)]));

  // --- radio ---------------------------------------------------------------------------------------
  const tower = await optional("the airfield frequency", () => {
    // Maps the catalogue lacks: DCS's own files, where the airfield got its name from.
    const atcMHz = resolveTheatreName(plan.theatre) ? airfieldRadio(plan.theatre, home.id).atcMHz
      : installTerrainData(plan.theatre).atc.find(({ comment }) => comment?.replace(/_/g, " ") === home.name)?.mhz ?? null;
    const known = atcMHz as Partial<Record<"uhf" | "vhfHigh" | "vhfLow", number>> | null;
    return known ? ([known.uhf, known.vhfHigh, known.vhfLow] as (number | undefined)[]).filter((mhz): mhz is number => Boolean(mhz)) : [];
  }) ?? [];
  const stations = [...(tower.length ? [{ who: `${home.name} tower`, mhz: tower }] : []), ...flights.flatMap((flight) => (flight.frequencyMHz ? [{ who: flight.role === "tanker" ? "Tanker" : flight.role, mhz: [flight.frequencyMHz] }] : []))];
  const channels = await optional("the radio presets", () => presetRadios(mission, plan.type, stations)) ?? new Map<string, string>();
  const frequencies = stations.map(({ who, mhz }) => channels.get(who) ?? `${who}: ${mhz.join(" / ")} MHz`);

  // --- what happens, and how it ends ---------------------------------------------------------------
  await step(4, "Adding events, win conditions and the briefing");
  const objectives = objectiveLines(kind, targets, home.name);
  if (enemies.length && !helicopter) await optional("the surprise", () => raids(mission, enemies[0], enemySide, enemyCountry, home, target, side));
  await events(session, { targets, lead, side, enemySide, home, target, kind, near, single: options.players <= 1 }, options, notes);

  // --- briefing ------------------------------------------------------------------------------------
  const legLines = points().slice(1).map((point, i) => {
    const before = points()[i], from = { x: Number(before.x), y: Number(before.y) }, to = { x: Number(point.x), y: Number(point.y) }, heading = bearing(from, to);
    return `${i + 2}. ${point.type === "Land" ? `Land at ${home.name}` : String(point.name)}: ${String(heading).padStart(3, "0")} degrees, ${nm(gap(from, to))} nm${point.type === "Land" ? "" : `, ${Math.round((Number(point.alt) * 3.28084) / 100) * 100} ft${helicopter ? " above ground" : ""}`}`;
  });
  const { situation, task } = briefingText({ plan, options, sortie, target, near, area: area?.groups ?? [], flights, objectives, legLines, frequencies, title, windFrom, windSpeed, sky, loadout: made.loadout });
  configureMission(mission, { briefing: situation, coalitionBriefing: { [side]: task } });
  await optional("the briefing picture", () => embedAsset(session, "briefing_image", "briefing-map.png", drawBriefingMap({
    title, places: [],
    route: [{ x: home.x, y: home.y, label: home.name }, ...legs.map((leg) => ({ x: leg.x, y: leg.y, label: leg.name === "Target" ? undefined : leg.name })), { x: home.x, y: home.y }],
    areas: [{ ...target, radiusMetres: area?.radiusMetres ?? 15_000, hostile: true, label: kind === "CAP" ? "ENEMY FIGHTERS" : place }],
  }), side));

  // --- the home airfield, last: the flight has its parking places by now -----------------------------
  await step(5, "Filling the home airfield");
  await optional("parked aircraft at home", () => {
    const parked = [plan.type, ...flights.filter((flight) => flight.side === side && !["AWACS", "tanker"].includes(flight.role)).map((flight) => flight.type)];
    // A small home field has no room to spare: then the next ones on our side get some too.
    const ours = theatreAirports(plan.theatre).airports.filter((field) => field.slots.length && gap(field, home) < Math.min(80_000, gap(field, target))).sort((a, b) => gap(a, home) - gap(b, home)).slice(0, 4);
    let placed = 0;
    for (const field of ours) {
      if (placed >= 8) break;
      placed += populateAirfield(mission, { side, country, airfield: field.id, types: [...new Set(parked)], namePrefix: field.id === home.id ? "Ramp" : `Ramp ${field.name}` }).placed.length;
    }
  });
  const fighter = enemies[0]?.type;
  if (sortie.airfield !== undefined && fighter && gap(sortie.airfield, target) < 40_000)
    await optional(`parked aircraft at ${sortie.airfield.name}`, () => { populateAirfield(mission, { side: enemySide, country: enemyCountry, airfield: sortie.airfield!.id, types: [fighter], namePrefix: "Enemy ramp" }); });
  notes.push(...claimStartAirfields(session));
  session.dirty = true;
  refresh(session);
  return { session, title, choices: [...choices, { what: "home airfield", value: home.name, why: "right distance from the target and room to park" }, { what: "target area", value: `${near}, ${nm(reach)} nm ${towards(bearing(home, target))} of home`, why: "real missions have forces there" }],
    notes, objectives, frequencies, player: { group: PLAYER, type: plan.type, ...(made.loadout ? { loadout: made.loadout } : {}), route: legLines } };
}

/** The player's own targets: what stands nearest the middle, never something that may not be there. */
function primaryTargets(kind: MissionKind, groups: PlacedGroup[], centre: XY): string[] {
  const near = (list: PlacedGroup[]) => [...list].sort((a, b) => gap(a, centre) - gap(b, centre)).map(({ name }) => name);
  const there = groups.filter(({ state, role }) => !role.startsWith("Friendly") && !/^(appears|present only)/.test(state));
  if (kind === "SEAD") {
    const sams = there.filter(({ role }) => role.startsWith("SAM"));
    return [...near(sams.filter(({ state }) => state === "active")), ...near(sams.filter(({ state }) => state !== "active"))].slice(0, 2);
  }
  const forces = there.filter(({ role }) => ["Armour", "Mechanised", "Artillery", "Supply"].includes(role));
  return near(forces.length ? forces : there.filter(({ role }) => role === "Infantry")).slice(0, 2);
}

function route(kind: MissionKind, helicopter: boolean, slow: boolean, home: XY, target: XY, first?: XY): WaypointArgs[] {
  const reach = gap(home, target), ahead = { x: (target.x - home.x) / reach, y: (target.y - home.y) / reach };
  /** Metres along the line from home to the target, and metres to the right of it. */
  const at = (along: number, right = 0) => ({ x: Math.round(home.x + ahead.x * along - ahead.y * right), y: Math.round(home.y + ahead.y * along + ahead.x * right) });
  const low = helicopter, speedMps = low ? 55 : slow ? 130 : 220, cruise = low ? 100 : slow ? 4_500 : 6_100;
  const point = (name: string, where: XY, altitudeMetres = cruise): WaypointArgs => ({ name, ...where, altitudeMetres, speedMps });
  if (kind === "CAP") return [
    point("Departure", at(Math.min(18_000, reach * 0.3)), 4_500), point("Station west", at(reach - 18_000, -14_000), 7_000), point("Station east", at(reach - 18_000, 14_000), 7_000), point("Station west again", at(reach - 18_000, -14_000), 7_000),
    point("Return", at(Math.min(15_000, reach * 0.25), 6_000), 2_500),
  ].map((leg) => ({ ...leg, name: stationName(leg, home, target) }));
  const goal = first ?? target;
  return [
    point("Departure", at(Math.min(15_000, reach * 0.2)), low ? 100 : 3_000), point("Ingress", at(reach * 0.5, reach * 0.12)), point("Initial point", at(reach - Math.min(low ? 7_000 : 20_000, reach * 0.35), reach * 0.05)),
    point("Target", { x: Math.round(goal.x), y: Math.round(goal.y) }), point("Egress", at(reach - Math.min(low ? 8_000 : 18_000, reach * 0.35), -reach * 0.2)), point("Return", at(Math.min(15_000, reach * 0.25), -4_000), low ? 100 : 2_500),
  ];
}
/** The two ends of the patrol, called by where they really lie. */
function stationName(leg: WaypointArgs, home: XY, target: XY): string | undefined {
  if (!leg.name?.startsWith("Station")) return leg.name;
  const right = (bearing(home, target) + 90) % 360;
  return leg.name.includes("east") ? `Station ${towards(right)}` : `Station ${towards((right + 180) % 360)}`;
}

/** Channels from 2 up, on a radio whose own default channels cover the frequency; channel 1 stays the flight's. */
function presetRadios(mission: LuaTable, type: string, stations: { who: string; mhz: number[] }[]): Map<string, string> {
  const set = new Map<string, string>(), info = radioInfo(type);
  if (!info.configurable) return set;
  resetRadioPresets(mission, PLAYER);
  const next = new Map<number, number>();
  for (const { who, mhz } of stations) for (const frequency of mhz) {
    const radio = info.radios.find(({ defaults, channels, radio: n }) => {
      const values = Object.values(defaults as Record<string, number>);
      return channels >= (next.get(n) ?? 2) && frequency >= Math.min(...values) && frequency <= Math.max(...values);
    });
    if (!radio) continue;
    const channel = next.get(radio.radio) ?? 2;
    for (const unit of luaArray(findGroup(mission, PLAYER)!.group.units)) setRadioPresets(mission, String(unit.name), { radio: radio.radio, channels: { [channel]: frequency } });
    next.set(radio.radio, channel + 1);
    set.set(who, `${who}: ${frequency} MHz, radio ${radio.radio} channel ${channel}`);
    break;
  }
  return set;
}

/** Fighters from the left, from the right, or none: drawn when the mission starts. */
function raids(mission: LuaTable, like: PlacedFlight, enemySide: Side, country: string, home: XY, target: XY, side: Side): void {
  const reach = gap(home, target), u = { x: (target.x - home.x) / reach, y: (target.y - home.y) / reach }, copy = structuredClone(mission);
  const names = ([["left", -1], ["right", 1]] as const).map(([word, hand]) => {
    const at = (along: number, right: number) => ({ x: Math.round(target.x + u.x * along - u.y * right), y: Math.round(target.y + u.y * along + u.x * right) });
    const start = at(20_000, hand * 80_000), name = `Raid from the ${word}`;
    createFlight(copy, { side: enemySide, country, name, type: like.type, category: "plane", role: "CAP", count: 2, skill: "High", ...start, heading: bearing(start, target), altitudeMetres: 5_500, loadout: like.loadout,
      orbit: { pattern: "Race-Track", point: at(0, hand * 12_000), point2: at(0, -hand * 12_000), altitudeMetres: 5_500, speedMps: 200 } });
    const { group } = findGroup(copy, name)!;
    group.lateActivation = true;
    group.hidden = true;
    return name;
  });
  addTriggerZone(copy, { name: "Surprise line", ...target, radius: Math.min(30_000, Math.round(reach * 0.6)) });
  addRandomEvent(copy, { label: "Raid", trigger: { on: "group_in_zone", zone: "Surprise line", group: PLAYER }, coalition: side as "blue" | "red", outcomes: [{ activate: [names[0]] }, { activate: [names[1]] }, {}] });
  Object.assign(mission, copy);
}

interface Story { targets: string[]; lead: string; side: "blue" | "red"; enemySide: Side; home: XY & { name: string }; target: XY; kind: MissionKind; near: string; single: boolean }
async function events(session: MissionSession, story: Story, options: BuildOptions, notes: string[]): Promise<void> {
  const { mission } = session, { targets, side, enemySide, home, kind } = story, air = kind === "CAP";
  const [done, landed] = allocateFlags(mission, 2);
  addTriggerZone(mission, { name: "Home", x: home.x, y: home.y, radius: 5_000 });
  addTriggerZone(mission, { name: "Target area", ...story.target, radius: Math.min(25_000, Math.round(gap(home, story.target) * 0.6)) });
  let speak = options.speak;
  const say = async (id: string, text: string): Promise<ActionSpec[]> => {
    const lines: ActionSpec[] = [{ kind: "message_to_coalition", coalition: side, text, seconds: 20 }];
    if (speak) try { lines.push({ kind: "sound_to_coalition", coalition: side, resourceKey: await speak(session, id, text) }); } catch (error) {
      throwIfCancelled();
      speak = undefined;
      notes.push(`Messages are text only: ${(error as Error).message}`);
    }
    return lines;
  };
  const on = (comment: string, conditions: ConditionSpec[], actions: ActionSpec[]) => addTrigger(mission, { type: "once", comment, conditions, actions }, session.dictionary);
  const dead = targets.map((group): ConditionSpec => ({ kind: "group_dead", group }));
  const goal = air ? "patrol the station and destroy the enemy fighters" : kind === "SEAD" ? "destroy the marked air defence" : "destroy the marked targets";
  on("Opening message", [{ kind: "time_after", seconds: 10 }], await say("opening", `Good day. Your task: ${goal} ${story.near}, then come home to ${home.name}. Good luck.`));
  on("Player reaches the target area", [{ kind: "part_of_group_in_zone", group: PLAYER, zone: "Target area" }], await say("area", air ? "You are close to the enemy patrols. Keep your eyes open." : "You are entering the target area. Expect air defence."));
  if (!air) for (const [i, name] of targets.entries()) {
    const { group } = findGroup(mission, name)!, zone = `Target ${i + 1}`, types = [...new Set(luaArray(group.units).map((unit) => String(unit.type)))].slice(0, 2).join(" and ");
    addTriggerZone(mission, { name: zone, x: Number(group.x), y: Number(group.y), radius: 7_000 });
    on(`Close to target ${i + 1}`, [{ kind: "part_of_group_in_zone", group: PLAYER, zone }, { kind: "group_alive", group: name }], await say(`near-${i + 1}`, `Target ${i + 1} is within 4 miles. Look for ${types}.`));
  }
  if (targets.length > 1) for (const [i, group] of targets.entries())
    on(`${group} destroyed`, [{ kind: "group_dead", group }, { kind: "flag_is_false", flag: done }], await say(`target-${i + 1}`, `${air ? "Enemy flight" : "Target"} ${i + 1} destroyed.`));
  on("All targets destroyed", dead, [{ kind: "set_flag", flag: done }, ...(await say("done", `All ${air ? "enemy patrols" : "targets"} destroyed. Well done. Return to ${home.name}.`))]);
  // A seat nobody took has no aircraft, so its height says nothing: with several players the zone has to do.
  on("Home after the job", [{ kind: "flag_is_true", flag: done }, { kind: "part_of_group_in_zone", group: PLAYER, zone: "Home" }, ...(story.single ? [{ kind: "unit_altitude_lower_agl", unit: story.lead, altitudeMetres: 10 } as ConditionSpec] : [])],
    [{ kind: "set_flag", flag: landed }, ...(await say("home", "Welcome back. Mission complete."))]);
  const lost: ConditionSpec = story.single ? { kind: "unit_dead", unit: story.lead } : { kind: "group_dead", group: PLAYER };
  on("Player lost", [lost, { kind: "flag_is_false", flag: landed }], await say("lost", "We lost you. Mission failed."));
  // Over 50 points is a win in DCS: the targets alone are enough, coming home makes it complete.
  addGoal(mission, { side, comment: "Targets destroyed", score: 70, conditions: dead as never });
  addGoal(mission, { side, comment: "Back home", score: 30, conditions: [{ kind: "flag_is_true", flag: landed }] });
  addGoal(mission, { side: enemySide as "red" | "blue", comment: "Player lost", score: 100, conditions: [lost] as never });
}

const objectiveLines = (kind: MissionKind, targets: string[], home: string) => [
  ...targets.map((name) => `${kind === "CAP" ? "Shoot down" : "Destroy"} ${name}`), `Return and land at ${home}`,
];

interface BriefingFacts { plan: MissionPlan; options: BuildOptions; sortie: Sortie; target: XY; near: string; area: PlacedGroup[]; flights: PlacedFlight[]; objectives: string[]; legLines: string[]; frequencies: string[]; title: string; windFrom: number; windSpeed: number; sky: WeatherKind; loadout?: string }
/** Only what the mission holds. Forces that wake up, may be missing or come later are not given away. */
function briefingText(f: BriefingFacts): { situation: string; task: string } {
  const { plan, sortie, options } = f, seen = f.area.filter(({ role, state }) => state === "active" && !role.startsWith("Friendly"));
  const sams = [...new Set(seen.filter(({ role }) => role.startsWith("SAM")).map(({ role }) => role.slice(4)))], guns = seen.filter(({ role }) => role === "Flak").length;
  const enemyAir = f.flights.filter((flight) => flight.side !== plan.side && flight.state.startsWith("patrols"));
  const friends = f.flights.filter((flight) => flight.side === plan.side), front = f.area.some(({ role }) => role.startsWith("Friendly"));
  const clock = `${String(Math.floor(plan.startTime / 3600)).padStart(2, "0")}:${String(Math.floor((plan.startTime % 3600) / 60)).padStart(2, "0")}`;
  const where = `${nm(gap(sortie.home, f.target))} nm ${towards(bearing(sortie.home, f.target))} of ${sortie.home.name}`;
  const situation = [
    plan.kind === "CAP" ? `${plan.enemyCountry} fighters are active ${where}.` : `${plan.enemyCountry} forces hold the area ${f.near}, ${where}.`,
    ...(front ? ["Friendly ground forces stand on our side of that area: identify before you shoot."] : []),
    `Known air defence: ${[...sams, ...(guns ? ["guns and short-range missiles"] : [])].join(", ") || "none reported"}. Not everything has been found.`,
    `Enemy aircraft: ${enemyAir.length ? enemyAir.map((flight) => `${flight.count} ${flight.type}`).join(", ") + " on patrol; more may come" : "none reported"}.`,
    ...(friends.length ? [`Also flying: ${friends.map((flight) => `${flight.count} ${flight.type} (${flight.role})`).join(", ")}.`] : []),
    `Start ${clock}. Weather: ${f.sky === "clear" ? "clear" : f.sky === "rain" ? "overcast with rain" : `${f.sky} clouds`}, wind from ${String(f.windFrom || 360).padStart(3, "0")} at ${Math.round(f.windSpeed * 1.94384)} knots.`,
  ].join("\n");
  const task = [
    `You fly ${options.players > 1 ? options.players : plan.aircraftCount} ${plan.type} from ${sortie.home.name}${f.loadout ? `, loaded with ${f.loadout}` : ""}.`,
    "", "OBJECTIVES", ...f.objectives.map((line) => `- ${line}`),
    "", "ROUTE", ...f.legLines,
    ...(f.frequencies.length ? ["", "RADIO", ...f.frequencies.map((line) => `- ${line}`)] : []),
    "", "You win when the targets are destroyed; landing back home completes the mission. You lose when your aircraft is lost.",
  ].join("\n");
  return { situation, task };
}
