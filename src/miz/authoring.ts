/**
 * Mission authoring mutations.
 *
 * These operate directly on the raw parsed `mission` Lua table so that every
 * unsupported field is preserved for a lossless round-trip. Only the serializer
 * writes data out. Positions are given in DCS internal x/y metres offline; use the
 * live dcs_convert_coords tool to turn lat/long into x/y when DCS is running.
 */
import { asTable, luaArray, type LuaTable, type LuaValue } from "./lua.js";
import { authoringData } from "../data/authoring.js";
import { callsignOptions } from "./callsigns.js";
import {
  findAirport,
  findCountry,
  findCountryById,
  findUnitType,
  SLOT_AIRPLANES,
  SLOT_HELI,
  type Airport,
  type FlyingType,
} from "../data/reference.js";
import { ALL_CATEGORIES, assertNamesFree, eachGroup, findGroup, findGroupOfUnit, findUnit, nextIndex, type Side } from "./lookup.js";

export * from "./lookup.js";
import { EDITOR_COUNTRY_NAMES, resolveTheatreName } from "../data/reference.js";
import { toMissionValue } from "./editor-fields.js";
export * from "./triggers.js";

export type AirCategory = "plane" | "helicopter";
export type GroundCategory = "vehicle" | "ship";

/**
 * Resolve a country name (or short code) to its DCS id from the bundled list of
 * every DCS country. An unknown name is an error: silently defaulting (the old
 * behaviour fell back to USA) put units under the wrong flag with no warning.
 */
export function countryId(name: string, override?: number): number {
  if (override !== undefined) return override;
  const hit = findCountry(name);
  if (!hit) {
    throw new Error(
      `Unknown country '${name}'. Use the exact DCS name (dcs_list_countries), e.g. 'USA', 'Russia', ` +
        `'Combined Joint Task Forces Blue', or pass countryId.`
    );
  }
  return hit.id;
}

/** The name DCS writes for a country: canonical when we know the id. */
function canonicalCountryName(name: string, id: number): string {
  return EDITOR_COUNTRY_NAMES[id] ?? findCountryById(id)?.name ?? name;
}

/**
 * Ensure coalition[side].country has this country and return its subtable.
 *
 * A country belongs to exactly one side, so asking for it on another side is an
 * error rather than a second copy. The Mission Editor also keeps a per-side list
 * of country ids in `mission.coalitions`; it is kept in step here so the editor's
 * coalition screen agrees with where the units actually are.
 */
export function ensureCountry(mission: LuaTable, side: Side, country: string, id: number): LuaTable {
  const coalitions = (mission["coalition"] ??= {}) as LuaTable;
  for (const other of ["red", "blue", "neutrals"] as Side[]) {
    if (other === side) continue;
    for (const entry of luaArray(asTable(coalitions[other])?.["country"])) {
      if (entry["id"] === id || entry["name"] === country) {
        throw new Error(
          `Country '${entry["name"]}' is already on the ${other} side; a country can only belong to one ` +
            `coalition. Use another country for ${side} (e.g. 'Combined Joint Task Forces ` +
            `${side === "red" ? "Red" : "Blue"}').`
        );
      }
    }
  }
  const sideTable = (coalitions[side] ??= { name: side, country: {} }) as LuaTable;
  const countries = (sideTable["country"] ??= {}) as LuaTable;

  for (const entry of luaArray(countries)) {
    if (entry["id"] === id || entry["name"] === country) return entry;
  }
  const created: LuaTable = { id, name: canonicalCountryName(country, id) };
  countries[nextIndex(countries)] = created;
  assignCountryToSide(mission, side, id);
  return created;
}

/** Keep `mission.coalitions.<side>` (the ME's id lists) consistent, if present. */
function assignCountryToSide(mission: LuaTable, side: Side, id: number): void {
  const lists = asTable(mission["coalitions"]);
  if (!lists) return;
  for (const other of ["red", "blue", "neutrals"] as Side[]) {
    const list = asTable(lists[other]);
    if (!list || other === side) continue;
    const kept = luaArray(list).map((e) => e["value"]).filter((v) => v !== id);
    if (kept.length !== luaArray(list).length) lists[other] = toLuaList(kept as LuaValue[]);
  }
  const mine = (lists[side] ??= {}) as LuaTable;
  const ids = luaArray(mine).map((e) => e["value"]);
  if (!ids.includes(id)) mine[ids.length + 1] = id;
}

function toLuaList(values: LuaValue[]): LuaTable {
  const out: LuaTable = {};
  values.forEach((v, i) => {
    out[i + 1] = v;
  });
  return out;
}

/**
 * Highest `groupId`/`unitId` already used anywhere in the mission.
 *
 * DCS identifies groups and units by these integers, not by name, and they must
 * be unique mission-wide. New content continues the existing numbering so an
 * authored mission stays consistent with one that came out of the Mission Editor.
 */
export function maxIds(mission: LuaTable): { groupId: number; unitId: number } {
  let maxGroup = 0;
  let maxUnit = 0;
  const coalitions = asTable(mission["coalition"]);
  for (const side of ["red", "blue", "neutrals"] as Side[]) {
    const sideTable = asTable(coalitions?.[side]);
    for (const country of luaArray(sideTable?.["country"])) {
      for (const category of ALL_CATEGORIES) {
        const catTable = asTable(country[category]);
        for (const group of luaArray(catTable?.["group"])) {
          const gid = group["groupId"];
          if (typeof gid === "number" && gid > maxGroup) maxGroup = gid;
          for (const unit of luaArray(group["units"])) {
            const uid = unit["unitId"];
            if (typeof uid === "number" && uid > maxUnit) maxUnit = uid;
          }
        }
      }
    }
  }
  return { groupId: maxGroup, unitId: maxUnit };
}

/**
 * Per-category defaults for a route point, taken from Mission-Editor-saved
 * missions (ground units cruise at 5.5556 m/s = 20 km/h, and so on).
 */
export const ROUTE_DEFAULTS: Record<string, { type: string; action: string; speed: number; alt: number }> = {
  plane: { type: "Turning Point", action: "Turning Point", speed: 220, alt: 6096 },
  helicopter: { type: "Turning Point", action: "Turning Point", speed: 46.25, alt: 500 },
  vehicle: { type: "Turning Point", action: "Off Road", speed: 5.5555555555556, alt: 0 },
  ship: { type: "Turning Point", action: "Turning Point", speed: 0, alt: 0 },
};

export interface RoutePointSpec {
  x: number;
  y: number;
  alt: number;
  speed: number;
  type: string;
  action: string;
  name?: string;
  /**
   * The editor's "fix time" checkbox. Only the first point — the mission start —
   * is ETA-locked in an ME-saved route; locking later waypoints pins each one to
   * a computed arrival time, which the editor shows as a red ETA the moment any
   * earlier leg changes. Defaults to false; `initialRoute` passes true.
   */
  etaLocked?: boolean;
}

/** Build one route point in the shape the Mission Editor writes. */
export function routePoint(spec: RoutePointSpec): LuaTable {
  return {
    x: spec.x,
    y: spec.y,
    alt: spec.alt,
    alt_type: "BARO",
    type: spec.type,
    action: spec.action,
    speed: spec.speed,
    speed_locked: true,
    ETA: 0,
    ETA_locked: spec.etaLocked ?? false,
    name: spec.name ?? "",
    formation_template: "",
    task: { id: "ComboTask", params: { tasks: {} } },
  };
}

/**
 * Every group needs a first route point, even one that never moves.
 *
 * The Mission Editor's `fixUnitsPos` reads `route.points[1]` unconditionally for
 * any group that has a `route`, so a group with an empty `points` table makes the
 * editor fail to open the whole mission with
 * `me_mission.lua: attempt to index field '?' (a nil value)`. No mission saved by
 * the editor has an empty route.
 */
function initialRoute(category: string, x: number, y: number, altitudeMetres?: number): LuaTable {
  const defaults = ROUTE_DEFAULTS[category] ?? ROUTE_DEFAULTS.vehicle;
  return {
    points: {
      1: routePoint({
        x,
        y,
        alt: altitudeMetres ?? defaults.alt,
        speed: defaults.speed,
        type: defaults.type,
        action: defaults.action,
        etaLocked: true,
      }),
    },
  };
}

/**
 * DCS stores unit headings in RADIANS, measured clockwise from north.
 *
 * The authoring API takes degrees because that is what a mission author thinks
 * in, so every heading is converted on the way out. Writing degrees straight
 * through is not a rounding error — a heading of 90 becomes 90 radians, which
 * wraps to roughly 117 degrees and points the unit somewhere arbitrary.
 */
export function headingRadians(degrees: number | undefined): number {
  const deg = ((degrees ?? 0) % 360 + 360) % 360;
  return (deg * Math.PI) / 180;
}

/**
 * Spacing between units in a group, per category, in metres. Ground spacing is
 * what the Mission Editor's own convoys use.
 */
export const FORMATION_SPACING: Record<string, number> = {
  plane: 60,
  helicopter: 60,
  vehicle: 20,
  // Was 120 m. In DCS 2.9.31 (2026-11-17) a Moskva with two Rezky escorts laid
  // out 120 m apart collided at t=0: both escorts HIT/KILLed each other and died.
  // ME-saved warship groups sampled are 863-1185 m apart (frigates, Arleigh
  // Burke, Forrestal); only speedboats/fast attack craft sit closer. There is no
  // per-hull length data, so one safe warship spacing is used.
  ship: 1000,
};

interface UnitSpec {
  /** One entry per unit, in the order they trail the lead. */
  types: string[];
  x: number;
  y: number;
  altitudeMetres?: number;
  /** Heading in DEGREES; converted to radians on the way into the mission. */
  heading?: number;
  skill?: string;
  /** Group category, which sets the spacing between units. */
  category: string;
  /** First `unitId` to assign; subsequent units increment from here. */
  firstUnitId: number;
  /** Override the per-category spacing (metres between units). */
  spacingMetres?: number;
  /** Explicit (forward, right) offsets from the lead, one per unit. */
  offsets?: { forward: number; right: number }[];
  /**
   * Each unit's own facing in DEGREES relative to the group heading, one per unit.
   *
   * A SAM site is not a formation of identically-aligned vehicles: the Mission
   * Editor's own SA-2 template points each of its six launchers outward along a
   * different bearing. Only a single-route-point group keeps these — with two or
   * more route points the editor recomputes every unit heading from the leg.
   */
  headingOffsetsDegrees?: number[];
}

/**
 * Lay a group's units out as a column trailing the group's heading.
 *
 * The offset MUST be derived from the heading. A fixed diagonal offset (the
 * previous `x + 30, y + 30`) strings every group out to the north-east no matter
 * which way it faces, which in the Mission Editor shows up as a group sitting at
 * a 45-degree angle to its own direction of travel.
 *
 * DCS map axes: `x` is north, `y` is east, so the forward vector for a heading is
 * `(cos h, sin h)` and units are placed behind the lead by subtracting it.
 */
function buildUnits(groupName: string, spec: UnitSpec): LuaTable {
  const heading = headingRadians(spec.heading);
  const spacing = spec.spacingMetres ?? FORMATION_SPACING[spec.category] ?? FORMATION_SPACING.vehicle;
  const forwardX = Math.cos(heading);
  const forwardY = Math.sin(heading);

  const units: LuaTable = {};
  // A group with no units is the one shape that looks fine in the file and does
  // nothing in the mission, and it used to be produced silently when a caller
  // passed a site template id straight to the authoring function instead of
  // resolving it to a composition first.
  if (!spec.types.length) {
    throw new Error(
      `Group '${groupName}' would have no units. Pass a type, a composition, or resolve a site ` +
        `template to a composition first (findSiteTemplate).`
    );
  }
  if (spec.offsets && spec.offsets.length !== spec.types.length) {
    throw new Error(`Group '${groupName}' has ${spec.types.length} unit(s) but ${spec.offsets.length} offset(s).`);
  }
  if (spec.headingOffsetsDegrees && spec.headingOffsetsDegrees.length !== spec.types.length) {
    throw new Error(
      `Group '${groupName}' has ${spec.types.length} unit(s) but ${spec.headingOffsetsDegrees.length} heading offset(s).`
    );
  }
  for (let i = 1; i <= spec.types.length; i++) {
    const back = (i - 1) * spacing;
    // Right of the heading is the forward vector turned 90 degrees clockwise:
    // (cos(h + 90), sin(h + 90)) = (-sin h, cos h).
    const off = spec.offsets?.[i - 1];
    const dx = off ? off.forward * forwardX - off.right * forwardY : -back * forwardX;
    const dy = off ? off.forward * forwardY + off.right * forwardX : -back * forwardY;
    const turn = spec.headingOffsetsDegrees?.[i - 1];
    const unit: LuaTable = {
      name: `${groupName}-${i}`,
      unitId: spec.firstUnitId + i - 1,
      type: spec.types[i - 1],
      x: spec.x + dx,
      y: spec.y + dy,
      heading: turn === undefined ? heading : headingRadians((spec.heading ?? 0) + turn),
      skill: spec.skill ?? "High",
    };
    if (spec.altitudeMetres !== undefined) {
      unit["alt"] = spec.altitudeMetres;
      unit["alt_type"] = "BARO";
    }
    units[i] = unit;
  }
  return units;
}

/** One block of same-type units inside a mixed group. */
export interface UnitComposition {
  type: string;
  count: number;
}

export interface AddGroupArgs {
  side: Side;
  country: string;
  countryId?: number;
  name: string;
  type: string;
  count: number;
  x: number;
  y: number;
  altitudeMetres?: number;
  heading?: number;
  skill?: string;
  task?: string;
  /**
   * Mixed unit types in ONE group, laid out in the order given.
   *
   * A working SAM site is not N copies of one vehicle: an SA-6 needs its
   * `1S91 str` search/track radar *and* `Kub 2P25 ln` launchers in the same
   * group, or the site registers with Skynet and then never shoots. When this
   * is given it replaces `type`/`count`.
   */
  composition?: UnitComposition[];
  /** Override the per-category unit spacing (metres). SAM sites want more room. */
  spacingMetres?: number;
  /** Aircraft only: where the group starts. Defaults to in the air at x/y. */
  start?: AircraftStart;
  /**
   * Explicit per-unit positions relative to the lead, in metres along the
   * heading (`forward`) and to its right (`right`). One per unit, lead first.
   * Overrides the default column — used for ship formations and for site
   * templates copied from the Mission Editor's own template library.
   */
  offsets?: { forward: number; right: number }[];
  /** Each unit's own facing in DEGREES relative to the group heading, one per unit. */
  headingOffsetsDegrees?: number[];
}

/** Expand `composition` (or the plain type/count pair) into one type per unit. */
function unitTypes(args: AddGroupArgs): string[] {
  if (!args.composition || args.composition.length === 0) {
    return Array.from({ length: args.count }, () => args.type);
  }
  const types: string[] = [];
  for (const block of args.composition) {
    for (let i = 0; i < block.count; i++) types.push(block.type);
  }
  if (types.length === 0) throw new Error(`Group '${args.name}' has a composition with no units.`);
  return types;
}

/**
 * Where an aircraft group starts.
 *
 * The point types and actions are the ones the Mission Editor writes (and pydcs
 * reproduces): `TakeOffParking` / "From Parking Area" for a cold start,
 * `TakeOffParkingHot` / "From Parking Area Hot" for hot, `TakeOff` / "From Runway".
 * A ship start is a parking start whose point carries `linkUnit` and `helipadId`
 * set to the ship unit's id instead of an `airdromeId`.
 */
export type AircraftStart =
  | { kind: "air" }
  | { kind: "runway"; airfield: string | number }
  | { kind: "parking_cold" | "parking_hot"; airfield: string | number; parking?: string[] }
  | { kind: "ship_cold" | "ship_hot"; ship: string }
  | { kind: "farp_cold" | "farp_hot"; farp: string };

const START_POINT: Record<Exclude<AircraftStart["kind"], "air">, { type: string; action: string }> = {
  runway: { type: "TakeOff", action: "From Runway" },
  parking_cold: { type: "TakeOffParking", action: "From Parking Area" },
  parking_hot: { type: "TakeOffParkingHot", action: "From Parking Area Hot" },
  ship_cold: { type: "TakeOffParking", action: "From Parking Area" },
  ship_hot: { type: "TakeOffParkingHot", action: "From Parking Area Hot" },
  farp_cold: { type: "TakeOffParking", action: "From Parking Area" },
  farp_hot: { type: "TakeOffParkingHot", action: "From Parking Area Hot" },
};

/**
 * Parking slots at an airfield already taken in this mission — by a flight that
 * starts there (its units carry `parking_id`), or by a static object standing on
 * the slot. Both directions matter: a flight spawned onto a slot with a parked
 * static aircraft on it collides with it at mission start.
 */
export function occupiedParking(mission: LuaTable, airport: Airport): Set<string> {
  const taken = new Set<string>();
  const statics: { x: number; y: number }[] = [];
  eachGroup(mission, (group, category) => {
    if (category === "static") {
      for (const unit of luaArray(group["units"])) statics.push({ x: Number(unit["x"]), y: Number(unit["y"]) });
      return;
    }
    const first = asTable(asTable(asTable(group["route"])?.["points"])?.[1]);
    if (first?.["airdromeId"] !== airport.id) return;
    for (const unit of luaArray(group["units"])) {
      if (unit["parking_id"] !== undefined) taken.add(String(unit["parking_id"]));
    }
  });
  for (const slot of airport.slots) {
    const reach = Math.max(4, slot[5] / 2);
    if (statics.some((p) => Math.hypot(p.x - slot[2], p.y - slot[3]) < reach)) taken.add(slot[1]);
  }
  return taken;
}

/**
 * Choose parking slots the aircraft physically fits, the way pydcs does for the
 * current (v2) slot data: width, length and height must all fit, and the slot
 * must allow the category (helicopter vs aeroplane). Slots are taken in slot-name
 * order, so a flight parks together.
 */
export function chooseParking(
  airport: Airport,
  category: AirCategory,
  type: string,
  count: number,
  taken: Set<string>,
  requested?: string[]
): Airport["slots"] {
  const dims = findUnitType(type)?.entry as FlyingType | undefined;
  const flag = category === "helicopter" ? SLOT_HELI : SLOT_AIRPLANES;
  // A slot sampled from a running DCS (an airbase pack, the only source for a theatre
  // pydcs never exported) carries no flags and no dimensions: `world.getAirbases()` does
  // not report them. Zeroes therefore mean UNKNOWN, and an unknown slot is accepted
  // rather than failed against invented dimensions — the editor and the sim decide.
  const unknownSlot = (s: Airport["slots"][number]) => s[4] === 0 && s[5] === 0 && s[6] === 0;
  const fitsSlot = (s: Airport["slots"][number]) => unknownSlot(s) || ((s[4] & flag) !== 0 &&
    (!dims || ((dims.width === null || dims.width < s[5]) &&
    (dims.length === null || dims.length < s[6]) && (dims.height === null || dims.height < (s[7] || 1000)))));
  if (requested && requested.length) {
    if (new Set(requested).size !== requested.length) throw new Error("Duplicate requested parking slots");
    if (requested.length !== count) {
      throw new Error(`parking lists ${requested.length} slot(s) for a group of ${count} aircraft.`);
    }
    return requested.map((name) => {
      const slot = airport.slots.find((s) => s[1] === name);
      if (!slot) throw new Error(`No parking slot '${name}' at ${airport.name}. Use dcs_list_airfields to see them.`);
      if (taken.has(name)) throw new Error(`Parking slot '${name}' at ${airport.name} is already used.`);
      if (!fitsSlot(slot)) throw new Error(`Parking slot '${name}' at ${airport.name} does not fit ${type} (${category}).`);
      return slot;
    });
  }
  const fits = airport.slots
    .filter((s) => !taken.has(s[1]) && fitsSlot(s))
    .sort((a, b) => a[1].localeCompare(b[1], undefined, { numeric: true }));
  if (fits.length < count) {
    throw new Error(
      `${airport.name} has ${fits.length} free parking slot(s) that fit a ${type}; ${count} needed. ` +
        `Use fewer aircraft, another airfield, or a runway start.`
    );
  }
  return fits.slice(0, count);
}

/**
 * A starting payload: full internal fuel and the type's countermeasures, from
 * the unit catalogue. A unit with no payload table at all gives the editor and
 * the sim nothing to work with; the editor itself always writes one.
 */
export function defaultPayload(type: string): LuaTable | undefined {
  const entry = findUnitType(type)?.entry as FlyingType | undefined;
  if (!entry || entry.fuelMax === null || entry.fuelMax === undefined) return undefined;
  return {
    pylons: {},
    // Same string form setPayload writes; that is what the flown e2e mission used.
    fuel: String(entry.fuelMax),
    flare: entry.flare ?? 0,
    chaff: entry.chaff ?? 0,
    gun: 100,
  };
}

/** Add a fixed-wing or helicopter group. Returns the created group table. */
export function addAircraftGroup(mission: LuaTable, category: AirCategory, args: AddGroupArgs): LuaTable {
  const start = args.start ?? { kind: "air" };
  if (!Number.isInteger(args.count) || args.count < 1 || args.count > 16) throw new Error("Aircraft count must be 1..16");
  const ids = maxIds(mission);
  const types = unitTypes(args);
  assertNamesFree(mission, args.name, types.map((_, i) => `${args.name}-${i + 1}`));

  let units: LuaTable;
  let route: LuaTable;
  if (start.kind === "air") {
    units = buildUnits(args.name, {
      types,
      x: args.x,
      y: args.y,
      altitudeMetres: args.altitudeMetres ?? 6096,
      heading: args.heading,
      skill: args.skill,
      category,
      firstUnitId: ids.unitId + 1,
      spacingMetres: args.spacingMetres,
    });
    route = initialRoute(category, args.x, args.y, args.altitudeMetres ?? 6096);
  } else {
    const point = START_POINT[start.kind];
    const placements: { x: number; y: number; parking?: number; parkingId?: string }[] = [];
    const extra: LuaTable = {};
    if ("farp" in start) {
      if (category !== "helicopter") throw new Error("FARP starts require helicopters");
      // pydcs `flight_group_from_unit`: link to the pad's unit id and park the
      // flight in a 10 m rectangle beside it; DCS assigns the actual pads.
      const pad = findUnit(mission, start.farp) ?? luaArray(findGroup(mission, start.farp)?.group["units"])[0];
      if (!pad || typeof pad["unitId"] !== "number" || pad["category"] !== "Heliports") {
        throw new Error(`No FARP or helipad named '${start.farp}' in this mission; add one with dcs_miz_add_farp.`);
      }
      const capacity = pad.type === "FARP" ? 4 : 1;
      if (linkedAircraftCount(mission, Number(pad.unitId)) + types.length > capacity) throw new Error(`FARP '${start.farp}' has insufficient pads (${capacity})`);
      const h = Number(pad["heading"] ?? 0);
      for (let i = 0; i < types.length; i++) {
        const fwd = Math.floor(i / 2) * 10;
        const right = (i % 2) * 10;
        placements.push({
          x: Number(pad["x"]) - fwd * Math.cos(h) - right * Math.sin(h),
          y: Number(pad["y"]) - fwd * Math.sin(h) + right * Math.cos(h),
        });
      }
      extra["linkUnit"] = pad["unitId"];
      extra["helipadId"] = pad["unitId"];
    } else if ("ship" in start) {
      const ship = findUnit(mission, start.ship);
      if (!ship || typeof ship["unitId"] !== "number") {
        throw new Error(`No ship unit named '${start.ship}' in this mission; add the ship first.`);
      }
      const shipGroup = findGroupOfUnit(mission, start.ship);
      if (shipGroup?.category !== "ship") throw new Error(`Unit '${start.ship}' is not a ship.`);
      const capacity = authoringData().ships[String(ship.type)]?.parking;
      if (capacity !== undefined && capacity < 1)
        throw new Error(`Ship '${start.ship}' has no aircraft parking in the reference`);
      for (let i = 0; i < types.length; i++) {
        placements.push({ x: Number(ship["x"]), y: Number(ship["y"]) });
      }
      extra["linkUnit"] = ship["unitId"];
      extra["helipadId"] = ship["unitId"];
    } else {
      const airfieldStart = start as Extract<AircraftStart, { airfield: string | number }>;
      const airport = findAirport(String(mission["theatre"] ?? ""), airfieldStart.airfield);
      extra["airdromeId"] = airport.id;
      if (airfieldStart.kind === "runway") {
        for (let i = 0; i < types.length; i++) placements.push({ x: airport.x, y: airport.y });
      } else {
        const slots = chooseParking(
          airport,
          category,
          types[0],
          types.length,
          occupiedParking(mission, airport),
          "parking" in airfieldStart ? airfieldStart.parking : undefined
        );
        for (const slot of slots) placements.push({ x: slot[2], y: slot[3], parking: slot[0], parkingId: slot[1] });
      }
    }

    units = {};
    placements.forEach((p, i) => {
      const unit: LuaTable = {
        name: `${args.name}-${i + 1}`,
        unitId: ids.unitId + 1 + i,
        type: types[i],
        x: p.x,
        y: p.y,
        alt: 0,
        alt_type: "BARO",
        heading: headingRadians(args.heading),
        skill: args.skill ?? "High",
        speed: 0,
      };
      if (p.parking !== undefined) {
        unit["parking"] = p.parking;
        unit["parking_id"] = p.parkingId as string;
      }
      units[i + 1] = unit;
    });
    const first = placements[0];
    const routePt = routePoint({
      x: first.x,
      y: first.y,
      alt: 0,
      speed: 0,
      type: point.type,
      action: point.action,
      etaLocked: true,
    });
    Object.assign(routePt, extra);
    route = { points: { 1: routePt } };
  }

  for (const unit of luaArray(units)) {
    const payload = defaultPayload(String(unit["type"]));
    if (payload) unit["payload"] = payload;
  }

  const country = ensureCountry(mission, args.side, args.country, countryId(args.country, args.countryId));
  const catTable = (country[category] ??= { group: {} }) as LuaTable;
  const groups = (catTable["group"] ??= {}) as LuaTable;
  const firstUnit = asTable(units[1]);
  const group: LuaTable = {
    name: args.name,
    groupId: ids.groupId + 1,
    task: args.task ?? "CAP",
    task_started: false,
    // Seconds after mission start. Every ME-saved plane/helicopter/vehicle/ship
    // group carries it (0 unless delayed); the ME's auto-briefing does
    // `mission.start_time + group.start_time` and errors on Fly without it.
    start_time: 0,
    units,
    route,
    x: Number(firstUnit?.["x"] ?? args.x),
    y: Number(firstUnit?.["y"] ?? args.y),
  };
  applyEditorAircraftDefaults(group, String(country["name"] ?? args.country ?? ""));
  // DCS allows ONE "Player" unit per mission: in a player flight only the lead is the
  // player, the wingmen are AI. ("Client" slots are per unit and stay as asked.)
  if (args.skill === "Player") {
    luaArray(units).forEach((u, i) => { if (i > 0) u["skill"] = "High"; });
  }
  groups[nextIndex(groups)] = group;
  return group;
}

/**
 * Countries whose ME-saved aircraft carry a NUMERIC callsign (100, 101, ...)
 * rather than a {family, flight, element, name} table. Observed, not inferred:
 * 203 units across Russia, Ukraine and USSR in the sampled ME-saved missions,
 * versus 802 table callsigns across 27 other countries.
 */
const NUMERIC_CALLSIGN_COUNTRIES = new Set(["Russia", "Ukraine", "USSR"]);

/**
 * Fields the Mission Editor writes on every plane/helicopter group and unit
 * (124/124 player units sampled) that the flight builders did not. Verified in
 * DCS 2.9.31 on 2026-11-16: with them (plus the mission-level picture/neutral
 * task fields) a player slot gets a working briefing and Fly; without them the
 * briefing fails and no player aircraft exists. Existing values are never
 * overwritten, so configure_flight callsigns/liveries/tail numbers still win.
 */
export function applyEditorAircraftDefaults(group: LuaTable, countryName: string): void {
  const defaults: LuaTable = { modulation: 0, tasks: {}, radioSet: false, uncontrolled: false, hidden: false, uncontrollable: false };
  for (const [key, value] of Object.entries(defaults)) if (group[key] === undefined) group[key] = value;
  const numeric = NUMERIC_CALLSIGN_COUNTRIES.has(countryName);
  const units = luaArray(group["units"]);
  // Family 1 of the role's list: Enfield (aircraft), Overlord (AWACS), Texaco (tanker).
  const family = numeric ? "" : String(callsignOptions(String(units[0]?.["type"] ?? ""), String(group["task"] ?? "")).families[1] ?? "Enfield").replace(/\s+/g, "");
  units.forEach((unit, i) => {
    if (unit["callsign"] === undefined) {
      unit["callsign"] = numeric ? 100 + i : { 1: 1, 2: 1, 3: i + 1, name: `${family}1${i + 1}` };
    }
    if (unit["onboard_num"] === undefined) unit["onboard_num"] = String(Number(unit["unitId"] ?? i + 1) % 1000).padStart(3, "0");
    if (unit["livery_id"] === undefined) unit["livery_id"] = "";
    if (unit["psi"] === undefined) unit["psi"] = -Number(unit["heading"] ?? 0);
  });
}

/** Add a ground-vehicle or ship group. Returns the created group table. */
export function addGroundGroup(mission: LuaTable, category: GroundCategory, args: AddGroupArgs): LuaTable {
  // Check names before ensureCountry so a refusal leaves the mission untouched.
  assertNamesFree(mission, args.name, unitTypes(args).map((_, i) => `${args.name}-${i + 1}`));
  const country = ensureCountry(mission, args.side, args.country, countryId(args.country, args.countryId));
  const catTable = (country[category] ??= { group: {} }) as LuaTable;
  const groups = (catTable["group"] ??= {}) as LuaTable;
  const ids = maxIds(mission);

  const group: LuaTable = {
    name: args.name,
    groupId: ids.groupId + 1,
    task: args.task ?? "Ground Nothing",
    start_time: 0, // see addAircraftGroup
    units: buildUnits(args.name, {
      types: unitTypes(args),
      x: args.x,
      y: args.y,
      heading: args.heading,
      skill: args.skill ?? "Average",
      category,
      firstUnitId: ids.unitId + 1,
      spacingMetres: args.spacingMetres,
      offsets: args.offsets,
      headingOffsetsDegrees: args.headingOffsetsDegrees,
    }),
    route: initialRoute(category, args.x, args.y),
    x: args.x,
    y: args.y,
  };
  // An early-warning radar reports what it sees only with this task; the editor adds it by itself.
  if (category === "vehicle" && luaArray(group.units).some((unit) => unit.type === "55G6 EWR" || unit.type === "1L13 EWR")) {
    luaArray(asTable(group.route)?.points)[0].task = { id: "ComboTask", params: { tasks: { 1: { id: "EWR", enabled: true, auto: true, number: 1, params: {} } } } };
  }
  groups[nextIndex(groups)] = group;
  return group;
}

export interface AddZoneArgs {
  name: string;
  x: number;
  y: number;
  radius: number;
}

/**
 * Highest `zoneId` already used. Trigger zones are referenced from compiled
 * triggers by this id, not by their array position, so it must stay unique.
 */
export function maxZoneId(mission: LuaTable): number {
  let max = 0;
  for (const zone of luaArray(asTable(mission["triggers"])?.["zones"])) {
    const id = zone["zoneId"];
    if (typeof id === "number" && id > max) max = id;
  }
  return max;
}

/** Add a circular trigger zone. */
export function addTriggerZone(mission: LuaTable, args: AddZoneArgs): LuaTable {
  const triggers = (mission["triggers"] ??= { zones: {} }) as LuaTable;
  const zones = (triggers["zones"] ??= {}) as LuaTable;
  // Triggers resolve zones by name; a duplicate would make that lookup ambiguous.
  if (luaArray(zones).some((z) => z["name"] === args.name)) throw new Error(`A trigger zone named '${args.name}' already exists`);
  const zone: LuaTable = {
    name: args.name,
    zoneId: maxZoneId(mission) + 1,
    x: args.x,
    y: args.y,
    radius: args.radius,
    hidden: false,
    heading: 0,
    type: 0,
    properties: {},
    color: { 1: 1, 2: 1, 3: 1, 4: 0.15 },
  };
  zones[nextIndex(zones)] = zone;
  return zone;
}

export interface WeatherArgs {
  temperatureCelsius?: number;
  qnhMmHg?: number;
  cloudBaseMetres?: number;
  windGroundSpeed?: number;
  windGroundDir?: number;
}

/** Update supported weather fields, creating tables as needed. */
export function setWeather(mission: LuaTable, args: WeatherArgs): void {
  const weather = (mission["weather"] ??= {}) as LuaTable;
  if (args.temperatureCelsius !== undefined) {
    const season = (weather["season"] ??= {}) as LuaTable;
    season["temperature"] = args.temperatureCelsius;
  }
  if (args.qnhMmHg !== undefined) weather["qnh"] = args.qnhMmHg;
  if (args.cloudBaseMetres !== undefined) {
    const clouds = (weather["clouds"] ??= {}) as LuaTable;
    clouds["base"] = args.cloudBaseMetres;
  }
  if (args.windGroundSpeed !== undefined || args.windGroundDir !== undefined) {
    const wind = (weather["wind"] ??= {}) as LuaTable;
    const atGround = (wind["atGround"] ??= {}) as LuaTable;
    if (args.windGroundSpeed !== undefined) atGround["speed"] = args.windGroundSpeed;
    if (args.windGroundDir !== undefined) atGround["dir"] = args.windGroundDir;
  }
}

/** Set briefing title/description as literal text (no dictionary indirection). */
export function setBriefing(mission: LuaTable, title?: string, description?: string): void {
  if (title !== undefined) mission["sortie"] = title;
  if (description !== undefined) mission["descriptionText"] = description;
}

export interface WaypointArgs {
  x: number;
  y: number;
  altitudeMetres?: number;
  speedMps?: number;
  type?: string;
  action?: string;
  name?: string;
}

/** Append a route waypoint to a group. Throws if the group is not found. */
export function addWaypoint(mission: LuaTable, groupName: string, wp: WaypointArgs): number {
  const found = findGroup(mission, groupName);
  if (!found) throw new Error(`No group named '${groupName}' in this mission`);
  const defaults = ROUTE_DEFAULTS[found.category] ?? ROUTE_DEFAULTS.vehicle;
  const route = (found.group["route"] ??= { points: {} }) as LuaTable;
  const points = (route["points"] ??= {}) as LuaTable;
  const index = nextIndex(points);
  const point = routePoint({
    x: wp.x,
    y: wp.y,
    alt: wp.altitudeMetres ?? defaults.alt,
    speed: wp.speedMps ?? defaults.speed,
    type: wp.type ?? defaults.type,
    action: wp.action ?? defaults.action,
    name: wp.name,
    // Only the mission-start point is ETA-locked; appended waypoints never are.
    etaLocked: index === 1,
  });
  points[index] = point;
  return index;
}

export interface PayloadArgs {
  fuel?: number;
  flare?: number;
  chaff?: number;
  gun?: number;
  /** Gun ammunition mix, as the editor numbers it for this aircraft. */
  ammoType?: number;
  /** `settings` holds a store's own options (fuze, laser code), as the editor saves them. */
  pylons?: { pylon: number; CLSID: string; settings?: Record<string, unknown> }[];
}

/** Set a unit's payload/loadout. Throws if the unit is not found. */
export function setPayload(mission: LuaTable, unitName: string, args: PayloadArgs, exact = false): string[] {
  const unit = findUnit(mission, unitName);
  if (!unit) throw new Error(`No unit named '${unitName}' in this mission`);
  const notes: string[] = [];
  if (exact) {
    // Copied from a mission DCS flies: the bundled list of stores and tank sizes is older than DCS, so it only warns.
    const { pylons, ...rest } = args;
    validatePayload(unit, rest, { enforceCatalogueFuel: false });
    const known = authoringData().aircraft[String(unit.type)]?.pylons;
    const strange = (pylons ?? []).filter((p) => known && Object.keys(known).length && !known[String(p.pylon)]?.includes(p.CLSID));
    if (strange.length) notes.push(`${String(unit.type)}: ${strange.length} store(s) are not in the bundled list for their pylon; check them in the Mission Editor`);
  } else validatePayload(unit, args);
  const payload = (unit["payload"] ??= { pylons: {}, fuel: "0", flare: 0, chaff: 0, gun: 100 }) as LuaTable;
  if (args.fuel !== undefined) payload["fuel"] = String(args.fuel); // DCS stores fuel as a string
  if (args.flare !== undefined) payload["flare"] = args.flare;
  if (args.chaff !== undefined) payload["chaff"] = args.chaff;
  if (args.gun !== undefined) payload["gun"] = args.gun;
  if (args.pylons) {
    const pylons: LuaTable = {};
    for (const p of args.pylons) pylons[p.pylon] = { CLSID: p.CLSID, ...(p.settings ? { settings: toMissionValue(mission, p.settings, `pylon ${p.pylon} settings`) } : {}) };
    payload["pylons"] = pylons;
  }
  if (args.ammoType !== undefined) payload["ammo_type"] = args.ammoType;
  return notes;
}

/** Set a group's primary task string (e.g. 'CAP', 'CAS', 'SEAD'). */
export function setGroupTask(mission: LuaTable, groupName: string, task: string): void {
  const found = findGroup(mission, groupName);
  if (!found) throw new Error(`No group named '${groupName}' in this mission`);
  found.group["task"] = task;
}

/** A minimal, best-effort new-mission table. Finalize in the DCS Mission Editor. */
export function newMissionTable(map: string, startTime: number): LuaTable {
  // DCS refuses a mission whose map has any other name than its own: "Sinai" must be written as "SinaiMap".
  const theatre = resolveTheatreName(map) ?? map;
  const emptySide = (name: string): LuaTable => ({ name, country: {}, nav_points: {}, bullseye: { x: 0, y: 0 } });
  return {
    version: 19,
    theatre,
    start_time: startTime,
    date: { Year: 2016, Month: 6, Day: 1 },
    weather: {
      season: { temperature: 20 },
      qnh: 760,
      clouds: { base: 1200, density: 0, thickness: 200, iprecptns: 0 },
      wind: { atGround: { speed: 0, dir: 0 }, at2000: { speed: 0, dir: 0 }, at8000: { speed: 0, dir: 0 } },
      groundTurbulence: 0,
      enable_fog: false,
      type_weather: 0,
    },
    coalition: { blue: emptySide("blue"), red: emptySide("red"), neutrals: emptySide("neutrals") },
    coalitions: { blue: {}, red: {}, neutrals: {} },
    triggers: { zones: {} },
    trig: { actions: {}, conditions: {}, custom: {}, events: {}, flag: {}, func: {}, funcStartup: {} },
    trigrules: {},
    result: { blue: { conditions: {}, actions: {}, func: {} }, red: { conditions: {}, actions: {}, func: {} } },
    groundControl: { roles: {}, passwords: {} },
    forcedOptions: {},
    failures: {},
    goals: {},
    map: { zoom: 1000000, centerX: 0, centerY: 0 },
    descriptionText: "",
    descriptionBlueTask: "",
    descriptionRedTask: "",
    // Present in every ME-saved mission (37/37 sampled). Without these and the
    // player unit's identity fields (see applyEditorAircraftDefaults), DCS
    // 2.9.31 returns nil from DCS.getPlayerBriefing() and the briefing screen
    // fails with "attempt to index global 'dataBrf'" — no player slot results.
    descriptionNeutralsTask: "",
    pictureFileNameB: {},
    pictureFileNameR: {},
    pictureFileNameN: {},
    sortie: "",
    maxDictId: 0,
    requiredModules: {},
    currentKey: 0,
  } as unknown as LuaTable;
}

/** Validate known physical limits without executing Lua or assuming mod capabilities. */
/**
 * Payload values above the BUNDLED limit, which is not the same as above the aircraft's.
 * The counts are pydcs's, and the installed DCS has moved on: ME-saved missions carry an
 * F/A-18C with 90 flares where pydcs says 60, and the editor rounds internal fuel, which
 * can land a hair over `fuel_max` (a CH-47F at 3055 against 3054.592). So fuel gets a
 * rounding tolerance and the rest is reported, not refused — a refusal here would make
 * this server reject missions DCS flies.
 */
export function payloadOverCatalogue(unit: LuaTable, args: PayloadArgs): { key: string; value: number; limit: number }[] {
  const data = findUnitType(String(unit.type))?.entry as FlyingType | undefined;
  const out: { key: string; value: number; limit: number }[] = [];
  for (const [key, limit, tolerance] of [["fuel", data?.fuelMax, 1], ["chaff", data?.chaff, 0], ["flare", data?.flare, 0]] as const) {
    const value = args[key as "fuel" | "chaff" | "flare"];
    if (value === undefined || limit == null || !Number.isFinite(value)) continue;
    if (value > limit + Math.max(tolerance, limit * 0.001)) out.push({ key, value, limit });
  }
  return out;
}

/**
 * @param options.enforceCatalogueFuel refuse internal fuel above the catalogued maximum
 *   (plus a rounding tolerance). True when WRITING a payload — tank capacity is physical
 *   and well pinned, so a value far above it is a mistake worth refusing. False when
 *   CHECKING an existing mission, where the same value is reported as catalogue staleness
 *   instead: nothing this server does should reject a mission DCS flies.
 */
export function validatePayload(unit: LuaTable, args: PayloadArgs, options: { enforceCatalogueFuel?: boolean } = {}): void {
  const ref = findUnitType(String(unit.type));
  if (ref && !["plane", "helicopter"].includes(ref.category)) throw new Error("Payload requires an aircraft");
  // Structural faults. Countermeasure counts above the pydcs catalogue are NOT faults
  // (the editor saves an F/A-18C with 90 flares where pydcs says 60) — payloadOverCatalogue
  // reports those. `gun` is a percentage, so 0..100 is the format itself.
  for (const key of ["fuel", "chaff", "flare", "gun"] as const) {
    const value = args[key];
    if (value === undefined) continue;
    if (!Number.isFinite(value) || value < 0) throw new Error(`${key} must be a non-negative number`);
    if (key === "gun" && value > 100) throw new Error("gun is a percentage of the magazine: 0..100");
  }
  if (options.enforceCatalogueFuel !== false) {
    const over = payloadOverCatalogue(unit, args).find(o => o.key === "fuel");
    if (over) throw new Error(`fuel ${over.value} is above the aircraft's catalogued maximum of ${over.limit} kg for ${String(unit.type)}`);
  }
  const seen = new Set<number>();
  const pylons = authoringData().aircraft[String(unit.type)]?.pylons;
  for (const p of args.pylons ?? []) {
    if (!Number.isInteger(p.pylon) || p.pylon < 1 || seen.has(p.pylon) || !p.CLSID.trim()) throw new Error("Invalid or duplicate payload pylon");
    seen.add(p.pylon);
    // An empty catalogue is unknown, not evidence that a new/mod aircraft is unarmed.
    if (pylons && Object.keys(pylons).length && !pylons[String(p.pylon)]?.includes(p.CLSID))
      throw new Error(`Weapon '${p.CLSID}' is not catalogued on ${unit.type} pylon ${p.pylon}`);
  }
}

function linkedAircraftCount(mission: LuaTable, unitId: number): number {
  let total = 0;
  eachGroup(mission, (group, category) => {
    if (!["plane", "helicopter"].includes(category)) return;
    const first = asTable(asTable(asTable(group.route)?.points)?.[1]);
    if (first?.linkUnit === unitId && String(first.type).startsWith("TakeOff")) total += luaArray(group.units).length;
  });
  return total;
}

