/** Finding groups and units in a raw mission table, whatever coalition, country or category holds them. */
import { asTable, luaArray, type LuaTable } from "./lua.js";

export type Side = "red" | "blue" | "neutrals";

/** The next free key of a 1-based Lua list. */
export function nextIndex(table: LuaTable | undefined): number {
  return luaArray(table).length + 1;
}

export const ALL_CATEGORIES = ["plane", "helicopter", "vehicle", "ship", "static"];

export interface FoundGroup {
  group: LuaTable;
  category: string;
  side: Side;
  country: LuaTable;
}

/** Refuse a group/unit name already used anywhere in the mission (groups and statics alike). */
export function assertNamesFree(mission: LuaTable, groupName: string | undefined, unitNames: string[] = []): void {
  const groups = new Set<unknown>();
  const units = new Set<unknown>();
  for (const { group } of allGroups(mission)) {
    groups.add(group["name"]);
    for (const unit of luaArray(group["units"])) units.add(unit["name"]);
  }
  if (groupName !== undefined && groups.has(groupName)) throw new Error(`Group '${groupName}' already exists`);
  const seen = new Set<string>();
  for (const name of unitNames) {
    if (seen.has(name)) throw new Error(`Unit name '${name}' is used twice in the same request`);
    seen.add(name);
    if (units.has(name)) throw new Error(`A unit named '${name}' already exists`);
  }
}

/** Every group in the mission, with where it was found. */
export function* allGroups(mission: LuaTable): Generator<FoundGroup> {
  const coalitions = asTable(mission["coalition"]);
  for (const side of ["red", "blue", "neutrals"] as const) {
    for (const country of luaArray(asTable(coalitions?.[side])?.["country"])) {
      for (const category of ALL_CATEGORIES) {
        for (const group of luaArray(asTable(country[category])?.["group"])) yield { group, category, side, country };
      }
    }
  }
}

/** Locate a group by name across every coalition/country/category. */
export function findGroup(mission: LuaTable, name: string): FoundGroup | undefined {
  for (const found of allGroups(mission)) if (found.group["name"] === name) return found;
  return undefined;
}

/** Locate a unit by name across every group. */
export function findUnit(mission: LuaTable, name: string): LuaTable | undefined {
  for (const { group } of allGroups(mission)) for (const unit of luaArray(group["units"])) if (unit["name"] === name) return unit;
  return undefined;
}

/** Visit every group in the mission. */
export function eachGroup(
  mission: LuaTable,
  visit: (group: LuaTable, category: string, side: Side, country: LuaTable) => void
): void {
  for (const { group, category, side, country } of allGroups(mission)) visit(group, category, side, country);
}

/** The group a named unit belongs to. */
export function findGroupOfUnit(mission: LuaTable, unitName: string): FoundGroup | undefined {
  for (const found of allGroups(mission)) if (luaArray(found.group["units"]).some((u) => u["name"] === unitName)) return found;
  return undefined;
}
