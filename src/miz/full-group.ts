/**
 * One complete group in one step: every unit at its own position, the whole route with its tasks, and any setting
 * the Mission Editor writes. The other group tools lay units out by convention; this one places what it is told.
 */
import { asTable, luaArray, type LuaTable } from "./lua.js";
import { appendTaskTable, buildWaypointAction, wrapTask, storeTask, type ActionRequest } from "./actions.js";
import { applyEditorAircraftDefaults, assertNamesFree, countryId, ensureCountry, headingRadians, maxIds, routePoint, ROUTE_DEFAULTS, setPayload, type PayloadArgs } from "./authoring.js";
import { aircraftOr, applyEditorFields, checkPoint } from "./editor-fields.js";
import { eachGroup, nextIndex, type FoundGroup, type Side } from "./lookup.js";
import { findUnitType } from "../data/reference.js";

export interface FullUnit {
  name?: string; type: string; x: number; y: number; heading?: number; altitudeMetres?: number; skill?: string;
  payload?: PayloadArgs; fields?: Record<string, unknown>;
}
export interface FullWaypoint {
  x: number; y: number; altitudeMetres?: number; speedMps?: number; type?: string; action?: string; name?: string;
  tasks?: ActionRequest[]; fields?: Record<string, unknown>;
}
export interface FullGroup {
  side: Side; country: string; countryId?: number; category: "plane" | "helicopter" | "vehicle" | "ship"; name: string;
  units: FullUnit[]; route?: FullWaypoint[]; storedTasks?: ActionRequest[]; fields?: Record<string, unknown>;
}

/** Add the group. A refusal takes it out again. */
export function addFullGroup(mission: LuaTable, spec: FullGroup): { group: string; units: string[]; warnings: string[] } {
  const names = spec.units.map((unit, i) => unit.name ?? `${spec.name}-${i + 1}`);
  if (new Set(names).size !== names.length) throw new Error(`Two units of '${spec.name}' have the same name`);
  assertNamesFree(mission, spec.name, names);
  const kind = aircraftOr(spec.category), air = kind === "aircraft", warnings: string[] = [];
  let players = 0;
  eachGroup(mission, (group) => { players += luaArray(group.units).filter((unit) => unit.skill === "Player").length; });
  if (players + spec.units.filter((unit) => unit.skill === "Player").length > 1) throw new Error("A mission has one Player unit; use Client for more slots");
  if (!air && spec.units.some((unit) => unit.skill === "Player" || unit.skill === "Client")) throw new Error("Only aircraft have Player or Client slots");

  const country = ensureCountry(mission, spec.side, spec.country, countryId(spec.country, spec.countryId));
  const table = ((country[spec.category] ??= { group: {} }) as LuaTable), groups = (table.group ??= {}) as LuaTable;
  const ids = maxIds(mission), defaults = ROUTE_DEFAULTS[spec.category];
  const route: FullWaypoint[] = spec.route?.length ? spec.route : [{ x: spec.units[0].x, y: spec.units[0].y, altitudeMetres: spec.units[0].altitudeMetres }];

  const units: LuaTable = {}, points: LuaTable = {};
  spec.units.forEach((given, i) => {
    const unit: LuaTable = {
      name: names[i], unitId: ids.unitId + 1 + i, type: given.type, x: given.x, y: given.y,
      heading: headingRadians(given.heading), skill: given.skill ?? (air ? "High" : "Average"),
    };
    const known = findUnitType(given.type);
    if (!known) warnings.push(`Type '${given.type}' is unknown here; check it with dcs_list_unit_types`);
    if (air) {
      Object.assign(unit, { alt: given.altitudeMetres ?? route[0].altitudeMetres ?? defaults.alt, alt_type: "BARO", speed: route[0].speedMps ?? defaults.speed });
      const fuel = (known?.entry as { fuelMax?: number | null } | undefined)?.fuelMax;
      unit.payload = { pylons: {}, ...(fuel ? { fuel: String(fuel) } : {}), flare: 0, chaff: 0, gun: 100 };
    }
    units[i + 1] = unit;
  });
  route.forEach((given, i) => {
    const type = given.type ?? defaults.type, action = given.action ?? defaults.action;
    checkPoint(spec.category, type, action);
    points[i + 1] = routePoint({ x: given.x, y: given.y, alt: given.altitudeMetres ?? defaults.alt, speed: given.speedMps ?? defaults.speed, type, action, name: given.name, etaLocked: i === 0 });
  });
  const group: LuaTable = {
    name: spec.name, groupId: ids.groupId + 1, task: air ? "Nothing" : "Ground Nothing", start_time: 0,
    units, route: { points }, x: route[0].x, y: route[0].y,
  };
  if (spec.fields) applyEditorFields(mission, `${kind} group`, group, spec.fields);
  // In the mission before units, waypoints and tasks are filled in, so that they can name this group's own units.
  const index = nextIndex(groups);
  groups[index] = group;
  try {
    fill();
  } catch (error) {
    delete groups[index];
    throw error;
  }
  return { group: spec.name, units: names, warnings: [...new Set(warnings)] };

  function fill() {
  spec.units.forEach((given, i) => {
    if (given.fields) applyEditorFields(mission, `${kind} unit`, units[i + 1] as LuaTable, given.fields);
    if (given.payload) {
      if (!air) throw new Error("Only aircraft have a payload");
      warnings.push(...setPayload(mission, names[i], given.payload, true));
    }
  });
  if (air) applyEditorAircraftDefaults(group, String(country.name ?? spec.country));

  const found: FoundGroup = { group, category: spec.category, side: spec.side, country };
  const build = (request: ActionRequest) => {
    const built = buildWaypointAction(mission, found, request);
    warnings.push(...built.warnings.filter((warning) => !/Not linked to an entry/.test(warning)));
    return wrapTask(built.task, request);
  };
  route.forEach((given, i) => {
    if (given.fields) applyEditorFields(mission, `${kind} waypoint`, points[i + 1] as LuaTable, given.fields);
    for (const request of given.tasks ?? []) appendTaskTable(group, i + 1, build(request));
  });
  for (const request of spec.storedTasks ?? []) storeTask(group, build(request));
  if (!asTable(group.tasks)) group.tasks = {};
  }
}
