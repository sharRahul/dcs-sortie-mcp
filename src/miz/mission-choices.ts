/**
 * Everything a mission needs that the user did not say: aircraft, kind, map, sides, home airfield, target, start and
 * time. Taken from what the user flies and from where real missions on this PC put the enemy (src/dcs/flown.ts), and
 * each choice is reported with its reason so that it can be corrected in one sentence.
 */
import { habits, type Flown } from "../dcs/flown.js";
import { countries, countryOffers, findCountry, findUnitType, resolveTheatreName, theatreAirports, type Airport, type FlyingType } from "../data/reference.js";
import { hasFighters } from "./air-picture.js";
import { chooseParking, type AircraftStart } from "./authoring.js";
import { hasGroundForces, type AreaSize, type Ground } from "./defended-area.js";
import { ROLE_TASK } from "./flight.js";

export const MISSION_KINDS = ["CAP", "CAS", "strike", "SEAD"] as const;
export type MissionKind = (typeof MISSION_KINDS)[number];
export const START_KINDS = ["hot", "cold", "runway", "air"] as const;
type XY = { x: number; y: number };

export interface MissionRequest {
  kind?: MissionKind;
  aircraft?: string;
  map?: string;
  side?: "blue" | "red";
  country?: string;
  enemyCountry?: string;
  airfield?: string | number;
  target?: XY;
  targetAirfield?: string | number;
  start?: (typeof START_KINDS)[number];
  startTime?: number;
  size: AreaSize;
  /** Seats for people; more than one makes a multiplayer flight. */
  players: number;
}
/** What the choice is made from; replaced in tests. */
export interface World {
  flights: Flown[];
  /** Empty = DCS was not found, so nothing is known about it. */
  flyable: Set<string>;
  /** Installed maps. */
  maps: string[];
  ground(theatre: string): Ground | undefined;
  /** A number from 0 to n-1. */
  pick(n: number): number;
}
export interface Choice { what: string; value: string; why: string }
export interface Sortie { home: Airport; target: XY; place: string; /** The airfield the place is named after. */ airfield?: Airport }
/** Name of a target area with no airfield near it. */
export const UNNAMED_PLACE = "Objective";
export interface MissionPlan {
  kind: MissionKind; type: string; category: "plane" | "helicopter"; theatre: string; side: "blue" | "red"; country: string; enemyCountry: string;
  start: AircraftStart["kind"]; startTime: number; aircraftCount: number; ground?: Ground;
  /** In the order to try them. */
  sorties: Sortie[];
  choices: Choice[];
}

/** Second World War maps: the usual amounts and types are modern, so they are used only when asked for. */
const OLD_MAPS = new Set(["Normandy", "TheChannel", "MarianaIslandsWWII"]);
const KIND_OF_TASK: Record<string, MissionKind> = { CAP: "CAP", Intercept: "CAP", "Fighter Sweep": "CAP", Escort: "CAP", CAS: "CAS", AFAC: "CAS", "Ground Attack": "strike", "Pinpoint Strike": "strike", "Runway Attack": "strike", SEAD: "SEAD" };
const START_OF_POINT: Record<string, (typeof START_KINDS)[number]> = { TakeOffParkingHot: "hot", TakeOffParking: "cold", TakeOff: "runway" };
const START_KIND = { hot: "parking_hot", cold: "parking_cold", runway: "runway", air: "air" } as const;
/** Metres from home to the target: nearest, best, furthest. Real missions of these kinds, middle half. */
const REACH = { plane: [30_000, 60_000, 130_000], helicopter: [22_000, 35_000, 65_000] } as const;
/** Known places for vehicles within 15 km that a usual target area needs. */
const ENOUGH_SPOTS = 60;
const gap = (a: XY, b: XY) => Math.hypot(a.x - b.x, a.y - b.y);
const flying = (type: string) => { const hit = findUnitType(type); return hit && (hit.category === "plane" || hit.category === "helicopter") ? { category: hit.category, tasks: (hit.entry as FlyingType).tasks ?? [] } : undefined; };
/** A strike on a group is flown with the CAS task. */
const taskOf = (kind: MissionKind) => (kind === "strike" ? "CAS" : ROLE_TASK[kind]);
const can = (type: string, kind: MissionKind) => { const tasks = flying(type)?.tasks ?? []; return tasks.includes(taskOf(kind)) && tasks.includes(ROLE_TASK[kind]); };

export function planMission(request: MissionRequest, world: World): MissionPlan {
  const choices: Choice[] = [], { flights } = world;
  const chose = <T>(what: string, value: T, why: string): T => { choices.push({ what, value: String(value), why }); return value; };
  const often = ({ count, of }: { count: number; of: number }) => `what you fly most (${Math.round((count / of) * 100)}% of your flights and missions)`;

  // --- aircraft and kind ---------------------------------------------------------------------------
  const theatreWanted = request.map === undefined ? undefined : resolveTheatreName(request.map) ?? theatreAirports(request.map).theatre;
  let type = request.aircraft;
  if (type !== undefined && !flying(type)) throw new Error(`'${type}' is not an aircraft DCS knows by that id. Find the id with dcs_list_unit_types.`);
  if (type === undefined) {
    const usable = (id: string) => (!world.flyable.size || world.flyable.has(id)) && Boolean(flying(id)) && (request.kind ? can(id, request.kind) : MISSION_KINDS.some((kind) => can(id, kind)));
    const flown = (list: Flown[]) => habits(list, (flight) => (usable(flight.type) ? flight.type : undefined))[0];
    const mine = (request.side && flown(flights.filter((flight) => flight.side === request.side))) ?? flown(flights);
    if (mine) type = chose("aircraft", mine.value, often(mine));
    else {
      const spare = [...world.flyable].filter(usable).sort()[0] ?? (usable("Su-25T") ? "Su-25T" : undefined);
      if (!spare) throw new Error(`No aircraft you can fly here suits ${request.kind ?? "this mission"}. Name one (aircraft).`);
      type = chose("aircraft", spare, world.flyable.size ? "installed here; none of your own missions says what you like" : "free with DCS; no installed modules were found");
    }
  }
  const { category } = flying(type)! as { category: "plane" | "helicopter" };
  if (request.kind && !can(type, request.kind)) throw new Error(`${type} cannot be given ${request.kind} in DCS. It can do: ${MISSION_KINDS.filter((kind) => can(type, kind)).join(", ") || "none of the kinds built here"}.`);
  const kind = request.kind ?? (() => {
    const usual = habits(flights, (flight) => { const of = KIND_OF_TASK[flight.task]; return flight.type === type && of && can(type, of) ? of : undefined; })[0];
    if (usual) return chose("mission", usual.value as MissionKind, `what you do most in the ${type}`);
    const first = MISSION_KINDS.find((one) => can(type, one));
    if (!first) throw new Error(`${type} has none of the tasks built here (${MISSION_KINDS.join(", ")}). Name another aircraft.`);
    return chose("mission", first, `suits the ${type}`);
  })();

  // --- sides ---------------------------------------------------------------------------------------
  const side = request.side ?? chose("side", (habits(flights, (flight) => (flight.type === type ? flight.side : undefined))[0]?.value ?? "blue") as "blue" | "red", "the side you fly this aircraft on");
  const offers = (name: string) => findCountry(name) && countryOffers(name, type) !== false;
  if (request.country && !offers(request.country)) throw new Error(findCountry(request.country) ? `${request.country} is not offered the ${type}. Leave country out, or name another.` : `Unknown country '${request.country}'.`);
  const country = request.country ?? (() => {
    const listed = [...(side === "blue" ? ["USA"] : ["Russia"]), ...habits(flights, (flight) => (flight.side === side && flight.type === type ? flight.country : undefined)).map(({ value }) => value), ...countries().map(({ name }) => name)];
    const found = listed.find((name) => offers(name) && name !== request.enemyCountry);
    if (!found) throw new Error(`No country is offered the ${type}.`);
    return chose("country", found, `has the ${type}`);
  })();

  // --- map, home and target ------------------------------------------------------------------------
  const [near, ideal, far] = REACH[category], tried: string[] = [];
  const maps = theatreWanted ? [theatreWanted] : [...new Set([...habits(flights, (flight) => flight.theatre).map(({ value }) => value), "Caucasus", ...world.maps])]
    .filter((map) => !OLD_MAPS.has(map) && (!world.maps.length || world.maps.includes(map)));
  const start = request.start ?? (() => {
    const usual = habits(flights, (flight) => (flight.type === type ? START_OF_POINT[flight.start] : undefined))[0];
    return usual ? chose("start", usual.value as "hot", `how you usually start the ${type} on the ground`) : chose("start", "hot" as const, "ready to taxi");
  })();
  const aircraftCount = Math.max(2, request.players);
  for (const theatre of maps) {
    const ground = world.ground(theatre);
    if (!ground && (kind !== "CAP" || !theatreWanted)) { tried.push(`${theatre}: no mission on this PC shows where ground units can stand`); continue; }
    let airports: Airport[];
    try { ({ airports } = theatreAirports(theatre)); } catch { tried.push(`${theatre}: no airfields known`); continue; }
    const fits = (home: Airport) => {
      if (start === "runway" || start === "air") return true;
      try { return chooseParking(home, category, type, aircraftCount, new Set()).length === aircraftCount; } catch { return false; }
    };
    const pick = (wanted: string | number) => {
      const key = String(wanted).toLowerCase(), hit = airports.find(({ id }) => id === Number(wanted)) ?? airports.find(({ name }) => name.toLowerCase() === key) ?? airports.find(({ name }) => name.toLowerCase().includes(key));
      if (!hit) throw new Error(`No airfield '${wanted}' on ${theatre}. Known: ${airports.map(({ name }) => name).join(", ")}.`);
      return hit;
    };
    const here = flights.filter((flight) => flight.theatre === theatre && flight.front);
    const target = request.target ?? (request.targetAirfield === undefined ? undefined : pick(request.targetAirfield));
    const homes = request.airfield === undefined ? airports.filter(fits) : [pick(request.airfield)];
    if (request.airfield !== undefined && !fits(homes[0])) throw new Error(`${homes[0].name} has no ${aircraftCount} parking places for the ${type}. Use start=runway or another airfield.`);
    const pairs: { home: Airport; target: XY; rank: number }[] = [];
    const add = (home: Airport, at: XY, real: boolean) => {
      const reach = gap(home, at);
      if (reach >= near && (reach <= far || (request.target && request.airfield !== undefined))) pairs.push({ home, target: { x: at.x, y: at.y }, rank: Math.abs(reach - ideal) + (real ? 0 : 60_000) + (home.slots.length < 40 ? 30_000 : 0) });
    };
    if (target) for (const home of homes) add(home, target, true);
    else {
      for (const home of homes) for (const flight of here) if (request.airfield !== undefined || flight.side === side) add(home, flight.front!, flight.airdromeId === home.id);
    }
    // How much known ground there is: a place with little gives an empty target area.
    const counted = new Map<string, number>();
    const room = (at: XY) => {
      if (!ground || kind === "CAP" || target) return ENOUGH_SPOTS;
      const key = `${at.x},${at.y}`;
      if (!counted.has(key)) counted.set(key, ground.find({ ...at, radiusMetres: 12_000, kind: "any", minUnits: 1, limit: ENOUGH_SPOTS, apartMetres: 200 }).length);
      return counted.get(key)!;
    };
    // Different places, so that a failed try is not repeated next door and two missions are not the same.
    const distinct: typeof pairs = [];
    const take = (list: typeof pairs, enough: number) => {
      for (const pair of list)
        if (distinct.length < 8 && !distinct.some((other) => (target ? other.home === pair.home : gap(other.target, pair.target) < 12_000)) && room(pair.target) >= enough) distinct.push(pair);
    };
    const best300 = () => pairs.sort((a, b) => a.rank - b.rank).slice(0, 300);
    take(best300(), ENOUGH_SPOTS);
    if (distinct.length < 4 && !target && ground) {
      // Few missions show a front in reach here: any well-known ground will do.
      for (const home of [...homes].sort((a, b) => b.slots.length - a.slots.length).slice(0, 10))
        for (const spot of ground.find({ x: home.x, y: home.y, radiusMetres: far, kind: "any", minUnits: 1, limit: 400, apartMetres: 5_000 })) add(home, spot, false);
      take(best300(), ENOUGH_SPOTS);
      // Then the best of what there is.
      if (!distinct.length) take(best300().sort((a, b) => room(b.target) - room(a.target)), 1);
    }
    if (!distinct.length && kind === "CAP" && !target) {
      // An air fight needs no known ground: without any missions to go by, over another airfield.
      for (const home of homes) for (const field of airports) if (field !== home) add(home, field, false);
      take(best300(), 0);
    }
    if (!distinct.length) { tried.push(`${theatre}: nothing ${near / 1000}-${far / 1000} km from ${request.airfield === undefined ? "an airfield" : homes[0].name}`); continue; }
    const first = target ? 0 : world.pick(Math.min(5, distinct.length));
    const ordered = [...distinct.slice(first), ...distinct.slice(0, first)];

    const enemyCountry = request.enemyCountry ?? (() => {
      const fights = (name: string) => name !== country && findCountry(name) && (kind === "CAP" || hasGroundForces(name)) && hasFighters(name, side === "red" ? "blue" : "red");
      const seen = habits(flights.map((flight) => ({ ...flight, source: "own" as const })), (flight) => (flight.theatre === theatre && flight.side === side ? flight.enemyCountry : undefined)).map(({ value }) => value);
      const found = [...seen, side === "red" ? "USA" : "Russia", side === "red" ? "UK" : "Iran"].find(fights);
      if (!found) throw new Error("No enemy country with forces was found. Name one (enemyCountry).");
      return chose("enemy", found, seen.includes(found) ? `the usual opponent on ${theatre} in missions on this PC` : "has modern air and ground forces");
    })();
    if (!findCountry(enemyCountry)) throw new Error(`Unknown country '${enemyCountry}'.`);
    if (findCountry(enemyCountry)!.name === findCountry(country)!.name) throw new Error(`${country} cannot be on both sides. Choose another enemyCountry or country.`);
    if (!theatreWanted) chose("map", theatre, flights.some((flight) => flight.theatre === theatre && flight.source !== "dcs") ? "the map you fly most that has room for this" : "has room for this");
    const hour = habits(flights, (flight) => (flight.type === type && flight.hour >= 6 && flight.hour <= 17 ? String(flight.hour) : undefined))[0];
    const startTime = request.startTime ?? chose("start time", hour ? Number(hour.value) : 8, hour ? "the hour you usually fly" : "daylight") * 3600;
    return {
      kind, type, category, theatre, side, country, enemyCountry, start: START_KIND[start], startTime, aircraftCount, ground, choices,
      sorties: ordered.map(({ home, target: at }) => {
        const nearest = [...airports].sort((a, b) => gap(a, at) - gap(b, at))[0];
        return gap(nearest, at) <= 40_000 && nearest !== home ? { home, target: at, place: nearest.name.replace(/( International| Intl| Int\.)?( Airport| Airbase| Air Base| Airfield| Intl)?$/, "").slice(0, 24).trim(), airfield: nearest } : { home, target: at, place: UNNAMED_PLACE };
      }),
    };
  }
  throw new Error(`No place found for this mission. ${tried.join("; ")}. Name another map, airfield or target.`);
}
