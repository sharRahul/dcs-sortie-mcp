/** Landing at an airfield as the last waypoint of a flight. */
import { findAirport } from "../data/reference.js";
import { addWaypoint, findGroup } from "./authoring.js";
import { asTable, luaArray, type LuaTable } from "./lua.js";

export function addAirfieldLanding(mission: LuaTable, group: string, airfield: string | number) {
  const found = findGroup(mission, group);
  if (!found || !["plane", "helicopter"].includes(found.category)) throw new Error("Landing requires an aircraft group");
  const at = findAirport(String(mission.theatre), airfield);
  const points = () => luaArray(asTable(found.group.route)?.points);
  const last = points().at(-1);
  // Asking twice for the same landing must not add it twice.
  if (last?.type === "Land" && last.airdromeId === at.id) return { group, waypointIndex: points().length, airfield: at.name };
  const waypointIndex = addWaypoint(mission, group, { x: at.x, y: at.y, altitudeMetres: 0, speedMps: 0, type: "Land", action: "Landing" });
  points()[waypointIndex - 1].airdromeId = at.id;
  return { group, waypointIndex, airfield: at.name };
}
