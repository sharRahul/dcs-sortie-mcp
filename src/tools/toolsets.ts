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

/**
 * The default list: enough to build, change, check, save and fly a normal mission. Every other tool
 * can still be found, turned on and called, so this is a shorter list, not a limit.
 */
export const CORE = "core";
/** `--toolsets all`: list everything from the start. */
export const ALL = "all";
const CORE_TOOLS = [
  "dcs_tool_catalogue",
  "dcs_run_tool",
  "dcs_status",
  "dcs_get_log_errors",
  "dcs_install_hook",
  "dcs_update_server",
  "dcs_check_update",
  "dcs_load_mission",
  "dcs_scenario_validate",
  "dcs_scenario_generate",
  "dcs_miz_build_mission",
  "dcs_miz_new",
  "dcs_miz_open",
  "dcs_miz_explain",
  "dcs_miz_get_summary",
  "dcs_miz_list_groups",
  "dcs_miz_get_group",
  "dcs_miz_get_route",
  "dcs_miz_next_steps",
  "dcs_miz_validate",
  "dcs_miz_save_as",
  "dcs_list_unit_types",
  "dcs_list_countries",
  "dcs_list_airfields",
  "dcs_list_flight_roles",
  "dcs_list_loadouts",
  "dcs_list_site_templates",
  "dcs_miz_create_flight",
  "dcs_miz_configure_flight",
  "dcs_miz_add_aircraft_group",
  "dcs_miz_apply_loadout",
  "dcs_miz_add_waypoint",
  "dcs_miz_set_route",
  "dcs_miz_add_airfield_landing",
  "dcs_find_ground_spots",
  "dcs_miz_add_defended_area", "dcs_miz_add_air_picture", "dcs_list_cloud_presets", "dcs_miz_set_cloud_preset",
  "dcs_miz_set_ai_behaviour",
  "dcs_miz_add_ground_group",
  "dcs_miz_add_naval_group",
  "dcs_miz_populate_airfield",
  "dcs_miz_move_group",
  "dcs_miz_remove_group",
  "dcs_miz_add_trigger_zone",
  "dcs_miz_add_trigger",
  "dcs_miz_add_goal",
  "dcs_miz_configure_mission",
  "dcs_miz_set_weather",
  "dcs_miz_set_briefing",
];

/** The tools in the named toolsets, plus the catalogue so the client can still find its way. */
export function toolsInSets(ids: string[]): string[] {
  if (!ids.length) return [];
  const sets = toolsets();
  const unknown = ids.filter((id) => id !== CORE && !sets.has(id));
  if (unknown.length) throw new Error(`Unknown --toolsets names: ${unknown.join(", ")}. Use: ${[CORE, ALL, ...sets.keys()].join(", ")}`);
  return ["dcs_tool_catalogue", ...ids.flatMap((id) => (id === CORE ? CORE_TOOLS : sets.get(id)!))];
}

/** Tool name to toolset id. */
export function toolsetOf(): Map<string, string> {
  return new Map([...toolsets()].flatMap(([id, tools]) => tools.map((tool) => [tool, id] as const)));
}
