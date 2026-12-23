/**
 * Drawings management, radios, group operations, weather presets, liveries and
 * geometry helpers. All offline: none of this is Mission-Editor or flight verified.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { clearLayer, ICON_FILES, listDrawings, removeDrawing, STANDARD_LAYERS } from "../miz/drawings.js";
import { meIcons } from "../data/me-icons.js";
import { radioInfo, resetRadioPresets, setIntraFlightFrequency, setRadioPresets } from "../miz/radios.js";
import { listCloudPresets, setCloudPreset } from "../miz/weather.js";
import { lerp, pointFromBearing, pointsInZone, randomPointInCircle } from "../miz/geometry.js";
import { addWaypointAction, listWaypointActions } from "../miz/actions.js";
import { callsignOptions } from "../miz/callsigns.js";
import { airfieldRadio } from "../data/airfield-radio.js";
import { liveriesForType, liveryStatus, scanLiveries } from "../dcs/liveries.js";
import { addUnitsToGroup, cloneGroup, findGroupsNear, setRoute } from "../miz/groups.js";
import { refresh, requireSession } from "../miz/sessions.js";
import { buildResult } from "./format.js";

export const sessionId = z.string().min(1);
export const writes = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;
export const destructive = { readOnlyHint: false, destructiveHint: true, openWorldHint: false } as const;
export const read = { readOnlyHint: true, openWorldHint: false } as const;
export function result(data: Record<string, unknown>) {
  return buildResult(JSON.stringify(data), data);
}

/** Run a session mutation, mark it dirty and snapshot it. */
export function mutate<T extends Record<string, unknown>>(id: string, fn: (s: ReturnType<typeof requireSession>) => T) {
  const s = requireSession(id);
  const data = fn(s);
  s.dirty = true;
  refresh(s);
  return result(data);
}
export function inspect<T extends Record<string, unknown>>(id: string, fn: (s: ReturnType<typeof requireSession>) => T) {
  return result(fn(requireSession(id)));
}

export function registerMizExtendedTools(server: McpServer) {
  const layer = z.enum(STANDARD_LAYERS);
  server.registerTool(
    "dcs_miz_list_drawings",
    {
      description: "List the drawings on the mission's F10 map: name, layer, kind, position and whether each is visible. Pass layer for one standard layer only. Changes nothing.",
      inputSchema: z.object({ sessionId, layer: layer.optional() }).strict(),
      annotations: read,
    },
    async (a) =>
      inspect(a.sessionId, (s) => {
        const drawings = listDrawings(s.mission, a.layer);
        return { count: drawings.length, drawings };
      }),
  );
  server.registerTool(
    "dcs_list_map_icons",
    {
      description:
        "List the icons you can place on the F10 map with dcs_miz_add_drawing. " +
        "Every F10 map icon that can be used by dcs_miz_add_drawing kind=icon: the Mission Editor's own picker list (label -> image file, read from the install by scripts/data/gen-me-icons.py and bundled as data/me-icons.json) plus pydcs's nine StandardIcon names. The file name is what the mission file's drawing `file` field holds, confirmed against Mission-Editor-saved missions. Unknown names are refused rather than written as a guessed file.",
      inputSchema: z.object({ query: z.string().min(1).optional().describe("Case-insensitive filter on the label.") }).strict(),
      annotations: read,
    },
    async (a) => {
      const data = (() => {
        try {
          return meIcons();
        } catch {
          return undefined;
        }
      })();
      const q = a.query?.toLowerCase();
      const icons = Object.entries(ICON_FILES)
        .filter(([name]) => !q || name.toLowerCase().includes(q))
        .sort(([a1], [b1]) => a1.localeCompare(b1))
        .map(([name, file]) => ({ name, file, source: name in (data?.icons ?? {}) ? "mission editor" : "pydcs StandardIcon" }));
      return result({ count: icons.length, editorIcons: data?.count ?? 0, dcsVersion: data?._dcsVersion ?? null, icons });
    },
  );
  server.registerTool(
    "dcs_miz_remove_drawing",
    {
      description: "Remove one drawing from the F10 map, chosen by layer and name (see dcs_miz_list_drawings). Other drawings and their settings are kept. Returns how many remain on that layer.",
      inputSchema: z.object({ sessionId, layer, name: z.string().min(1) }).strict(),
      annotations: destructive,
    },
    async (a) => mutate(a.sessionId, (s) => removeDrawing(s.mission, a.layer, a.name)),
  );
  server.registerTool(
    "dcs_miz_clear_drawing_layer",
    {
      description: "Remove every drawing on one F10 map layer. The layer itself and all other layers stay. Returns how many were removed. To remove a single drawing use dcs_miz_remove_drawing.",
      inputSchema: z.object({ sessionId, layer }).strict(),
      annotations: destructive,
    },
    async (a) => mutate(a.sessionId, (s) => clearLayer(s.mission, a.layer)),
  );

  const noBands = "pydcs has no radio band data, so frequencies are NOT checked against the radio band.";
  server.registerTool(
    "dcs_list_radios",
    {
      description: `List an aircraft type's radios: the default flight frequency, and each preset radio's channel count and default channels. ${noBands}`,
      inputSchema: z.object({ type: z.string().min(1) }).strict(),
      annotations: read,
    },
    async (a) => {
      return result(radioInfo(a.type));
    },
  );
  server.registerTool(
    "dcs_miz_set_radio_presets",
    {
      description: `Set the preset radio channels (in MHz) of one aircraft. Unknown radios/channels are refused; untouched channels keep their airframe defaults. pydcs only does this for Client/Player units. ${noBands}`,
      inputSchema: z
        .object({
          sessionId,
          unit: z.string().min(1),
          radio: z.number().int().positive(),
          channels: z.record(z.string().regex(/^\d+$/), z.number().positive().max(1000)),
        })
        .strict(),
      annotations: writes,
    },
    async (a) => mutate(a.sessionId, (s) => setRadioPresets(s.mission, a.unit, { radio: a.radio, channels: a.channels })),
  );
  server.registerTool(
    "dcs_miz_reset_radio_presets",
    {
      description: "Put the radio channel presets of every aircraft in a group back to the type's defaults. Any custom channels on those aircraft are lost. Returns the group and how many units were reset.",
      inputSchema: z.object({ sessionId, group: z.string().min(1) }).strict(),
      annotations: destructive,
    },
    async (a) => mutate(a.sessionId, (s) => resetRadioPresets(s.mission, a.group)),
  );
  server.registerTool(
    "dcs_miz_set_intra_flight_frequency",
    {
      description: `Set the radio frequency a flight uses to talk among itself. Client/Player units with presets get channel 1 of the given radio set to it. Omit frequencyMHz to use the airframe's pydcs default. ${noBands}`,
      inputSchema: z
        .object({
          sessionId,
          group: z.string().min(1),
          frequencyMHz: z.number().positive().max(1000).optional(),
          radio: z.number().int().positive().default(1),
          modulation: z
            .union([z.literal(0), z.literal(1)])
            .optional()
            .describe("0 = AM, 1 = FM"),
        })
        .strict(),
      annotations: writes,
    },
    async (a) => mutate(a.sessionId, (s) => setIntraFlightFrequency(s.mission, a.group, a.frequencyMHz, a.radio, a.modulation)),
  );
  server.registerTool(
    "dcs_list_cloud_presets",
    {
      description: "List the Mission Editor's cloud presets: stored name, editor label, description, and the lowest and highest cloud base allowed in metres. Apply one with dcs_miz_set_cloud_preset.",
      inputSchema: z.object({}).strict(),
      annotations: read,
    },
    async () => {
      const presets = listCloudPresets();
      return result({ count: presets.length, presets });
    },
  );
  server.registerTool(
    "dcs_miz_set_cloud_preset",
    {
      description:
        "Set the mission's clouds from one of the Mission Editor's presets. " +
        "Apply a cloud preset by stored name (Preset7), editor label (Scattered 2) or pydcs name, with an optional base in metres checked against the preset's range. preset=null returns to manual clouds. Thickness/density are not preset-configurable and are kept.",
      inputSchema: z.object({ sessionId, preset: z.string().min(1).nullable(), baseMetres: z.number().finite().optional() }).strict(),
      annotations: writes,
    },
    async (a) => mutate(a.sessionId, (s) => setCloudPreset(s.mission, a.preset, a.baseMetres)),
  );

  const sideEnum = z.enum(["blue", "red", "neutrals"]);
  server.registerTool(
    "dcs_miz_clone_group",
    {
      description:
        "Copy a group under a new name, moved by dx/dy metres (x north, y east), including its whole route. Optionally to another side/country. Refuses parking/ship/FARP starts (the copy would reuse the slot). Datalinks are dropped; tail numbers/callsigns are copied and reported; triggers are not copied.",
      inputSchema: z
        .object({
          sessionId,
          source: z.string().min(1),
          newName: z.string().min(1).max(128),
          dx: z.number().finite().default(0),
          dy: z.number().finite().default(0),
          side: sideEnum.optional(),
          country: z.string().min(1).optional(),
        })
        .strict(),
      annotations: writes,
    },
    async (a) => mutate(a.sessionId, (s) => cloneGroup(s.mission, a.source, a)),
  );
  server.registerTool(
    "dcs_miz_add_units_to_group",
    {
      description:
        "Add more units to an existing group, placed in line behind the last one. Aircraft must match the lead type, stay within 16 and be an air start (parking would need new slots); they copy the lead payload/skill. Ground/ship units may be any known type.",
      inputSchema: z
        .object({ sessionId, group: z.string().min(1), type: z.string().min(1).optional(), count: z.number().int().min(1).max(64) })
        .strict(),
      annotations: writes,
    },
    async (a) => mutate(a.sessionId, (s) => addUnitsToGroup(s.mission, a.group, a)),
  );
  server.registerTool(
    "dcs_miz_find_groups_near",
    {
      description:
        "Find the groups within a distance of a map point, nearest first, optionally only one side or category (plane, helicopter, vehicle, ship, static). Distance is measured to each group's lead unit.",
      inputSchema: z
        .object({
          sessionId,
          x: z.number().finite(),
          y: z.number().finite(),
          radiusMetres: z.number().positive().max(2000000),
          side: sideEnum.optional(),
          category: z.enum(["plane", "helicopter", "vehicle", "ship", "static"]).optional(),
        })
        .strict(),
      annotations: read,
    },
    async (a) =>
      inspect(a.sessionId, (s) => {
        const groups = findGroupsNear(s.mission, a);
        return { count: groups.length, groups };
      }),
  );
  server.registerTool(
    "dcs_miz_set_route",
    {
      description:
        "Replace a group's whole route after its start point with a new list of waypoints (same fields as dcs_miz_add_waypoint). Point 1 is always kept. Tasks on replaced waypoints are removed and counted.",
      inputSchema: z
        .object({
          sessionId,
          group: z.string().min(1),
          points: z
            .array(
              z
                .object({
                  x: z.number().finite(),
                  y: z.number().finite(),
                  altitudeMetres: z.number().finite().optional(),
                  speedMps: z.number().nonnegative().optional(),
                  type: z.string().optional(),
                  action: z.string().optional(),
                  name: z.string().optional(),
                })
                .strict(),
            )
            .max(500),
        })
        .strict(),
      annotations: destructive,
    },
    async (a) => mutate(a.sessionId, (s) => setRoute(s.mission, a.group, a.points)),
  );

  server.registerTool(
    "dcs_list_liveries",
    {
      description:
        "List the paint schemes installed on this machine for an aircraft type, from the DCS install and Saved Games. description.lua is read as text, never executed. An empty list with scannedRoots=0 means unknown (no DCS found; set DCS_INSTALL_DIR / DCS_SAVED_GAMES), not \"none\".",
      inputSchema: z.object({ type: z.string().min(1), refresh: z.boolean().default(false) }).strict(),
      annotations: read,
    },
    async (a) => {
      const r = liveriesForType(a.type, scanLiveries(a.refresh));
      return result({ ...r, count: r.liveries.length });
    },
  );
  server.registerTool(
    "dcs_check_livery",
    {
      description:
        "Check whether a paint scheme is installed for an aircraft type, and whether a country may use it. Returns installed | not_installed | unknown.",
      inputSchema: z.object({ type: z.string().min(1), livery: z.string().min(1), country: z.string().optional() }).strict(),
      annotations: read,
    },
    async (a) => {
      return result({ type: a.type, livery: a.livery, ...liveryStatus(a.type, a.livery, a.country) });
    },
  );

  const xy = z.object({ x: z.number().finite(), y: z.number().finite() }).strict();
  server.registerTool(
    "dcs_geometry",
    {
      description:
        "Work out map positions: a point at a bearing and distance, a midpoint, a point along a line, or a random point in a circle. " +
        "Flat-grid helpers in DCS metres (x north, y east, bearing degrees clockwise from grid north): point_from_bearing, midpoint, lerp (t 0..1), random_in_circle (uniform by area; seed makes it reproducible). Grid north differs from true north away from the theatre origin; use dcs_geo_convert for lat/lon. No terrain involved.",
      inputSchema: z
        .object({
          operation: z.enum(["point_from_bearing", "midpoint", "lerp", "random_in_circle"]),
          from: xy,
          to: xy.optional(),
          bearingDegrees: z.number().finite().optional(),
          distanceMetres: z.number().nonnegative().max(5000000).optional(),
          t: z.number().finite().optional(),
          radiusMetres: z.number().positive().max(5000000).optional(),
          count: z.number().int().min(1).max(500).default(1),
          seed: z.number().int().optional(),
        })
        .strict(),
      annotations: read,
    },
    async (a) => {
      const need = <T>(v: T | undefined, n: string): T => {
        if (v === undefined) throw new Error(`${n} is required for ${a.operation}`);
        return v;
      };
      switch (a.operation) {
        case "point_from_bearing":
          return result({
            point: pointFromBearing(a.from, need(a.bearingDegrees, "bearingDegrees"), need(a.distanceMetres, "distanceMetres")),
          });
        case "midpoint":
          return result({ point: lerp(a.from, need(a.to, "to"), 0.5) });
        case "lerp":
          return result({ point: lerp(a.from, need(a.to, "to"), need(a.t, "t")) });
        case "random_in_circle":
          return result({ points: randomPointInCircle(a.from, need(a.radiusMetres, "radiusMetres"), a.count, a.seed) });
      }
    },
  );
  server.registerTool(
    "dcs_miz_points_in_zone",
    {
      description: "Check which map points lie inside a trigger zone of the open mission. Works for circular and four-cornered zones. Returns each point with inside true or false. Changes nothing.",
      inputSchema: z.object({ sessionId, zone: z.string().min(1), points: z.array(xy).min(1).max(1000) }).strict(),
      annotations: read,
    },
    async (a) => inspect(a.sessionId, (s) => pointsInZone(s.mission, a.zone, a.points)),
  );

  const category = z.enum(["plane", "helicopter", "vehicle", "ship"]);
  server.registerTool(
    "dcs_list_waypoint_actions",
    {
      description:
        "List the tasks, commands and AI options that can be put on a waypoint, with their parameters. " +
        "Catalogue of DCS waypoint tasks, commands and options from the Hoggit DCS scripting wiki (data/hoggit.json): action key, kind, which group categories it applies to, documented params/required params or option id and allowed values, and the wiki page. Filter by category and kind. Scripting-API documentation, not ME-verified.",
      inputSchema: z.object({ category: category.optional(), kind: z.enum(["task", "command", "option"]).optional() }).strict(),
      annotations: read,
    },
    async (a) => {
      const actions = listWaypointActions(a.category, a.kind);
      return result({ count: actions.length, actions });
    },
  );
  server.registerTool(
    "dcs_miz_add_waypoint_action",
    {
      description:
        "Give any group a task, command or AI option at a waypoint. " +
        "Append any catalogued task, command or option (dcs_list_waypoint_actions) to a waypoint of any group (aircraft, vehicle or ship). Tasks: params as documented; commands are wrapped in WrappedAction; options take `value` (enum name or number, boolean, range...) and use the numeric option id for the group's domain (Air/Ground/Naval). Undocumented params, wrong categories and unknown option values are refused. groupId/unitId may be given as names. Positions are DCS x/y metres, frequencies Hz as on the wiki. Not ME-verified.",
      inputSchema: z
        .object({
          sessionId,
          group: z.string().min(1),
          waypointIndex: z.number().int().min(1).optional().describe("Waypoint that carries the action, from 1; leave out with triggered=true"),
          triggered: z.boolean().default(false).describe("Store it to be set off by a trigger's ai_task action instead of a waypoint; returns its taskNumber"),
          action: z.string().min(1),
          params: z.record(z.string(), z.unknown()).optional(),
          value: z.unknown().optional(),
        })
        .strict(),
      annotations: writes,
    },
    async (a) =>
      mutate(a.sessionId, (s) =>
        addWaypointAction(s.mission, a.group, a.triggered ? undefined : a.waypointIndex, { action: a.action, params: a.params, value: a.value }, a.triggered),
      ),
  );
  server.registerTool(
    "dcs_list_callsigns",
    {
      description:
        "List the callsigns an aircraft type can use, with the number DCS stores for each. Numbers come from the Hoggit wiki: 1-8 generic, AWACS 1-5 and tanker 1-3 by main task, 9+ type-specific only where pydcs and the wiki agree exactly. Use the family number or name in dcs_miz_configure_flight callsign, or SetCallsign.",
      inputSchema: z
        .object({ type: z.string().min(1), task: z.string().optional().describe("Main task, e.g. AWACS or Refueling") })
        .strict(),
      annotations: read,
    },
    async (a) => result(callsignOptions(a.type, a.task)),
  );

  server.registerTool(
    "dcs_airfield_radio",
    {
      description:
        "Look up an airfield's tower frequencies, runways and navigation aids. " +
        "An airfield's ATC radios (HF / VHF low / VHF high / UHF, MHz) and runway designators, from pydcs's export of DCS airfield data. Runway headings are designator x 10, not measured. navaids (ICAO, elevation, TACAN, VOR, NDB, ILS MHz) come from DimOn's Aerodrome Data and Frequencies kneeboards by OCR, only where that row's ATC frequencies match pydcs; empty = not extracted. No magnetic variation.",
      inputSchema: z.object({ theatre: z.string().min(1), airfield: z.union([z.string().min(1), z.number().int()]) }).strict(),
      annotations: read,
    },
    async (a) => {
      return result(airfieldRadio(a.theatre, a.airfield));
    },
  );
}
