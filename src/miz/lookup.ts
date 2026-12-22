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
  if (groupName !== undefined && findGroup(mission, groupName)) throw new Error(`Group '${groupName}' already exists`);
  const seen = new Set<string>();
  for (const name of unitNames) {
    if (seen.has(name)) throw new Error(`Unit name '${name}' is used twice in the same request`);
    seen.add(name);
    if (findUnit(mission, name)) throw new Error(`A unit named '${name}' already exists`);
  }
}

/** Locate a group by name across every coalition/country/category. */
export function findGroup(mission: LuaTable, name: string): FoundGroup | undefined {
  const coalitions = asTable(mission["coalition"]);
  for (const side of ["red", "blue", "neutrals"] as Side[]) {
    const sideTable = asTable(coalitions?.[side]);
    for (const country of luaArray(sideTable?.["country"])) {
      for (const category of ALL_CATEGORIES) {
        const catTable = asTable(country[category]);
        for (const group of luaArray(catTable?.["group"])) {
          if (group["name"] === name) return { group, category, side, country };
        }
      }
    }
  }
  return undefined;
}

/** Locate a unit by name across every group. */
export function findUnit(mission: LuaTable, name: string): LuaTable | undefined {
  const coalitions = asTable(mission["coalition"]);
  for (const side of ["red", "blue", "neutrals"] as Side[]) {
    const sideTable = asTable(coalitions?.[side]);
    for (const country of luaArray(sideTable?.["country"])) {
      for (const category of ALL_CATEGORIES) {
        const catTable = asTable(country[category]);
        for (const group of luaArray(catTable?.["group"])) {
          for (const unit of luaArray(group["units"])) {
            if (unit["name"] === name) return unit;
          }
        }
      }
    }
  }
  return undefined;
}

/** Visit every group in the mission. */
export function eachGroup(
  mission: LuaTable,
  visit: (group: LuaTable, category: string, side: Side, country: LuaTable) => void
): void {
  const coalitions = asTable(mission["coalition"]);
  for (const side of ["red", "blue", "neutrals"] as Side[]) {
    const sideTable = asTable(coalitions?.[side]);
    for (const country of luaArray(sideTable?.["country"])) {
      for (const category of ALL_CATEGORIES) {
        const catTable = asTable(country[category]);
        for (const group of luaArray(catTable?.["group"])) visit(group, category, side, country);
      }
    }
  }
}

/** The group a named unit belongs to. */
export function findGroupOfUnit(mission: LuaTable, unitName: string): FoundGroup | undefined {
  let hit: FoundGroup | undefined;
  eachGroup(mission, (group, category, side, country) => {
    if (hit) return;
    if (luaArray(group["units"]).some((u) => u["name"] === unitName)) hit = { group, category, side, country };
  });
  return hit;
}
