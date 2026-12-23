/**
 * Any setting the Mission Editor itself writes, by its name in the mission file.
 *
 * The tools name the common settings; the editor has many more (start time, hidden on the MFD, racks, route
 * templates, halo). data/editor-fields.json lists every field that at least three editor-saved missions carry,
 * with its type. A field outside it, or of another type, is refused: DCS ignores such a field silently.
 */
import { readFileSync } from "node:fs";
import { packagePath } from "../paths.js";
import { asTable, luaArray, type LuaTable, type LuaValue } from "./lua.js";
import { findGroup, findGroupOfUnit, findUnit } from "./lookup.js";

interface Field { types: string[]; missions: number; keys?: string[] }
export interface EditorAction { kind: "task" | "command"; categories: string[]; params: Record<string, { types: string[]; always: boolean }> }
export interface EditorFields {
  _missions: number;
  fields: Record<string, Record<string, Field>>;
  actions: Record<string, EditorAction>;
  /** By domain and number, e.g. "Air 5". A type of "undefined" means the editor may leave the value out. */
  options: Record<string, { types: string[]; params: Record<string, string[]>; codes?: number[] }>;
  points: Record<string, Record<string, string[]>>;
}
let cached: EditorFields | undefined;
export const editorFields = (): EditorFields => (cached ??= JSON.parse(readFileSync(packagePath("data", "editor-fields.json"), "utf8")) as EditorFields);

/** Fields with a rule of their own, and where to set them instead. */
const ELSEWHERE: Record<string, string> = { heading: "the heading argument (degrees)", type: "the type argument", action: "the action argument", skill: "the skill argument" };
/** Fields that name a unit or group by id; a name is accepted and looked up. */
const UNIT_IDS = new Set(["linkUnit", "helipadId", "missionUnitId", "unitId"]), GROUP_IDS = new Set(["groupId"]);
const UNSAFE = new Set(["__proto__", "constructor", "prototype"]);

export const aircraftOr = (category: string) => (category === "plane" || category === "helicopter" ? "aircraft" : category);

/** A JSON value as mission data: lists become 1-based tables, and names of units and groups become ids. */
export function toMissionValue(mission: LuaTable, value: unknown, at: string, key = ""): LuaValue {
  if (value === null || value === undefined) throw new Error(`${at}: null is not a DCS value`);
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error(`${at}: must be finite`);
  if (typeof value === "string" && UNIT_IDS.has(key)) {
    const id = findUnit(mission, value)?.unitId;
    if (typeof id !== "number") throw new Error(`${at}: no unit named '${value}'`);
    return id;
  }
  if (typeof value === "string" && GROUP_IDS.has(key)) {
    const id = findGroup(mission, value)?.group.groupId;
    if (typeof id !== "number") throw new Error(`${at}: no group named '${value}'`);
    return id;
  }
  if (Array.isArray(value)) return Object.fromEntries(value.map((one, i) => [i + 1, toMissionValue(mission, one, `${at}[${i + 1}]`)])) as LuaTable;
  if (typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([name, one]) => {
      if (UNSAFE.has(name)) throw new Error(`${at}: '${name}' is not a field name`);
      return [name, toMissionValue(mission, one, `${at}.${name}`, name)];
    })) as LuaTable;
  }
  return value as LuaValue;
}

/** Set `fields` on one mission table, after checking every one. Tables with known keys are merged, others replaced. */
export function applyEditorFields(mission: LuaTable, scope: string, table: LuaTable, fields: Record<string, unknown>): string[] {
  const known = editorFields().fields[scope];
  if (!known) throw new Error(`Nothing is known about '${scope}'`);
  const ready = Object.entries(fields).map(([key, given]) => {
    const field = Object.hasOwn(known, key) ? known[key] : undefined;
    if (!field) throw new Error(`The Mission Editor writes no '${key}' on a ${scope}. It writes: ${Object.keys(known).filter((name) => !ELSEWHERE[name]).join(", ")}`);
    if (ELSEWHERE[key]) throw new Error(`Set ${key} with ${ELSEWHERE[key]}`);
    const value = toMissionValue(mission, given, `${scope} ${key}`, key);
    const type = typeof value === "object" ? "table" : typeof value;
    if (!field.types.includes(type)) throw new Error(`${key} on a ${scope} is ${field.types.join(" or ")}, not ${type}`);
    const strange = field.keys && Object.keys(asTable(value) ?? {}).filter((name) => !/^\d+$/.test(name) && !field.keys!.includes(name));
    if (strange?.length) throw new Error(`${key} on a ${scope} holds ${field.keys!.join(", ")}; not ${strange.join(", ")}`);
    return [key, value, field] as const;
  });
  for (const [key, value, field] of ready) {
    const old = asTable(table[key]);
    table[key] = field.keys && old && typeof value === "object" ? { ...old, ...value } : value;
  }
  return ready.map(([key]) => key);
}

export type FieldTarget = { group: string; waypoint?: number } | { unit: string } | { zone: string } | { weather: true };

/** The table a target names, and the scope its fields are checked against. */
export function fieldTarget(mission: LuaTable, target: FieldTarget): { scope: string; table: LuaTable; label: string } {
  if ("weather" in target) return { scope: "weather", table: (mission.weather ??= {}) as LuaTable, label: "the weather" };
  if ("zone" in target) {
    const table = luaArray(asTable(mission.triggers)?.zones).find((zone) => zone.name === target.zone);
    if (!table) throw new Error(`No trigger zone named '${target.zone}' in this mission`);
    return { scope: "zone", table, label: `zone '${target.zone}'` };
  }
  if ("unit" in target) {
    const found = findGroupOfUnit(mission, target.unit), table = findUnit(mission, target.unit);
    if (!found || !table) throw new Error(`No unit named '${target.unit}' in this mission`);
    return { scope: `${aircraftOr(found.category)} unit`, table, label: `unit '${target.unit}'` };
  }
  const found = findGroup(mission, target.group);
  if (!found) throw new Error(`No group named '${target.group}' in this mission`);
  if (target.waypoint === undefined) return { scope: `${aircraftOr(found.category)} group`, table: found.group, label: `group '${target.group}'` };
  const table = luaArray(asTable(found.group.route)?.points)[target.waypoint - 1];
  if (!table) throw new Error(`Group '${target.group}' has no waypoint ${target.waypoint}`);
  return { scope: `${aircraftOr(found.category)} waypoint`, table, label: `waypoint ${target.waypoint} of '${target.group}'` };
}

/** Refuse a waypoint type and action the editor never pairs for this kind of group. */
export function checkPoint(category: string, type: string, action: string): void {
  const kind = aircraftOr(category), points = editorFields().points[kind] ?? {};
  if (!points[type]?.includes(action)) {
    throw new Error(`A ${kind} waypoint is never type '${type}' with action '${action}'. Pairs: ${Object.entries(points).map(([name, actions]) => `${name} (${actions.join(", ")})`).join("; ")}`);
  }
}
