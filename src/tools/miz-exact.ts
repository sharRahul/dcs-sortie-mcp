/** Tools that write exactly what they are given: a complete group, or any setting the Mission Editor writes. */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { groundNote } from "../dcs/known-ground.js";
import { applyEditorFields, fieldTarget, type FieldTarget } from "../miz/editor-fields.js";
import { addFullGroup } from "../miz/full-group.js";
import { claimStartAirfields } from "../miz/logistics.js";
import { mutate, sessionId, writes } from "./miz-extended.js";
import { requireSession } from "../miz/sessions.js";
import { actionRequestFields, withTransmissions } from "./task-fields.js";

const name = z.string().min(1).max(200), metres = z.number().finite();
const request = z.object(actionRequestFields).strict();
const fields = z.record(z.string(), z.unknown());
const EXTRA = "Any other setting the Mission Editor writes here, by its name in the mission file; an unknown name is refused with the list";

const unit = z.object({
  name: name.optional().describe("Default: the group name and a number"),
  type: name.describe("Exact id from dcs_list_unit_types"),
  x: metres.describe("Metres north"), y: metres.describe("Metres east"),
  heading: z.number().finite().optional().describe("Degrees"),
  altitudeMetres: metres.optional(),
  skill: z.enum(["Average", "Good", "High", "Excellent", "Random", "Client", "Player"]).optional(),
  payload: z.object({
    fuel: z.number().nonnegative().optional().describe("kg"), flare: z.number().int().nonnegative().optional(), chaff: z.number().int().nonnegative().optional(), gun: z.number().min(0).max(100).optional(),
    pylons: z.array(z.object({ pylon: z.number().int().min(1), CLSID: z.string().min(1), settings: z.record(z.string(), z.unknown()).optional().describe("The store's own options, e.g. laser code or fuze") }).strict()).optional(),
    ammoType: z.number().int().optional().describe("Gun ammunition mix, as the editor numbers it"),
  }).strict().optional(),
  fields: fields.optional().describe(EXTRA),
}).strict();
const waypoint = z.object({
  x: metres.describe("Metres north"), y: metres.describe("Metres east"),
  altitudeMetres: metres.optional(), speedMps: z.number().nonnegative().optional(),
  type: z.string().optional().describe("e.g. Turning Point, Land, TakeOffParking"), action: z.string().optional().describe("e.g. Off Road, On Road, Fly Over Point, From Parking Area"),
  name: z.string().max(200).optional(),
  tasks: z.array(request).max(100).optional().describe("Tasks, commands and options here, in order"),
  fields: fields.optional().describe(EXTRA),
}).strict();

export function registerMizExactTools(server: McpServer) {
  server.registerTool(
    "dcs_miz_add_group",
    {
      title: "Add complete group",
      description:
        "Add a whole group in one call, with every unit exactly where you say, its route, tasks and settings. " +
        "Use it when positions are already known: a site or convoy copied from another mission, or an exact layout. " +
        "To let the server choose the layout, loadout or route, use dcs_miz_create_flight, dcs_miz_add_ground_group or dcs_miz_add_defended_area.\n\n" +
        "The first waypoint is the start point; without a route the group stays at its first unit. For an airfield start give type TakeOffParking, action From Parking Area and fields {airdromeId}, " +
        "and each unit fields {parking, parking_id}. Statics: dcs_miz_add_static.\n\nReturns JSON: { group, units, warnings }.",
      inputSchema: z.object({
        sessionId,
        side: z.enum(["red", "blue", "neutrals"]),
        country: z.string().min(1).describe("Country name, e.g. 'USA'"),
        countryId: z.number().int().optional().describe("DCS country id, instead of the name lookup"),
        category: z.enum(["plane", "helicopter", "vehicle", "ship"]),
        name: name.describe("Group name, not used yet"),
        units: z.array(unit).min(1).max(200).describe("Every unit, lead first"),
        route: z.array(waypoint).max(500).optional().describe("Waypoints from the start point on"),
        storedTasks: z.array(request).max(1000).optional().describe("Tasks that wait for a trigger's ai_task action, numbered from 1"),
        fields: fields.optional().describe(`${EXTRA}. Task, frequency, lateActivation, start_time and hidden belong here`),
      }).strict(),
      annotations: writes,
    },
    async ({ sessionId, ...spec }) => {
      const route = spec.route ?? [], stored = spec.storedTasks ?? [];
      return withTransmissions(requireSession(sessionId), [...route.flatMap((point) => point.tasks ?? []), ...stored], (ready) => mutate(sessionId, (s) => {
        const next = (tasks: unknown[] | undefined) => ready.splice(0, tasks?.length ?? 0);
        const done = addFullGroup(s.mission, { ...spec, route: route.map((point) => ({ ...point, tasks: next(point.tasks) })), storedTasks: next(stored) });
        const ground = spec.category === "vehicle" ? groundNote(s.mission, spec.name) : "";
        return { ...done, warnings: [...done.warnings, ...claimStartAirfields(s), ...(ground ? [ground] : [])] };
      }));
    },
  );

  server.registerTool(
    "dcs_miz_set_fields",
    {
      title: "Set editor settings",
      description:
        "Change any setting the Mission Editor has for a group, unit, waypoint, trigger zone or the weather. " +
        "For settings without a tool of their own, such as a group's start_time, a unit's datalinks, a zone's color or the fog. Fields go by their name in the mission file, and values are stored as given: angles in radians, times in seconds. " +
        "Every name and type is checked against what the editor writes in real missions; an unknown one is refused with the list of known names. A list is an array. Where a unit's id is expected its name works too.\n\nReturns JSON: { target, changed }.",
      inputSchema: z.object({
        sessionId,
        target: z.union([
          z.object({ group: name, waypoint: z.number().int().min(1).optional().describe("Waypoint number, from 1") }).strict(),
          z.object({ unit: name }).strict(), z.object({ zone: name }).strict(), z.object({ weather: z.literal(true) }).strict(),
        ]).describe("What to change: {group}, {group, waypoint}, {unit}, {zone} or {weather: true}"),
        fields: fields.describe("Field names and their new values"),
      }).strict(),
      annotations: writes,
    },
    async (a) =>
      mutate(a.sessionId, (s) => {
        const { scope, table, label } = fieldTarget(s.mission, a.target as FieldTarget);
        return { target: label, changed: applyEditorFields(s.mission, scope, table, a.fields) };
      }),
  );
}
