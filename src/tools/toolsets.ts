/**
 * Purpose-based tool groups. The mission checklist is the single source: it assigns every
 * tool one primary toolset, and tests/mission-checklist.test.ts keeps that complete.
 */
import { readFileSync } from "node:fs";
import { packagePath } from "../paths.js";

let cached: Map<string, string[]> | undefined;

/** Toolset id to tool names, in checklist order. */
export function toolsets(): Map<string, string[]> {
  if (cached) return cached;
  const guide = readFileSync(packagePath("skills", "dcs-mission-production", "references", "mission-content.md"), "utf8");
  const sets = new Map<string, string[]>();
  for (const part of guide.split(/\r?\n(?=### )/)) {
    const id = /^### ([a-z-]+) toolset\r?\n/.exec(part)?.[1];
    if (id) sets.set(id, [...part.matchAll(/^- `(dcs_[a-z0-9_]+)`\r?$/gm)].map((match) => match[1]));
  }
  return (cached = sets);
}

/** The tools in the named toolsets, plus the catalogue so the client can still find its way. */
export function toolsInSets(ids: string[]): string[] {
  if (!ids.length) return [];
  const sets = toolsets();
  const unknown = ids.filter((id) => !sets.has(id));
  if (unknown.length) throw new Error(`Unknown --toolsets names: ${unknown.join(", ")}. Use: ${[...sets.keys()].join(", ")}`);
  return ["dcs_tool_catalogue", ...ids.flatMap((id) => sets.get(id)!)];
}

/** Tool name to toolset id. */
export function toolsetOf(): Map<string, string> {
  return new Map([...toolsets()].flatMap(([id, tools]) => tools.map((tool) => [tool, id] as const)));
}
