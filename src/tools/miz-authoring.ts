/** Offline `.miz` authoring tools: create, modify, and save missions (copy-on-write). */
import { conditionSchema, fileActionSchema, kindsOf } from "../miz/trigger-schema.js";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { missionOutputPath } from '../mission-output.js';
import { renderNextSteps, sessionNextSteps, unfinished } from '../miz/next-steps.js';
import { renderSaveSummary, saveSummary } from '../miz/save-summary.js';
import { askChoice } from '../request.js';
import { installInfo } from '../dcs/install-info.js';
import { theatres } from '../data/reference.js';
import {
  newSession,
  refresh,
  requireSession,
  saveSessionAs,
} from "../miz/sessions.js";
import {
  addAircraftGroup,
  addGroundGroup,
  addTrigger,
  addTriggerZone,
  addWaypoint,
  setBriefing,
  setGroupTask,
  setPayload,
  findUnit,
  setWeather,
  type ActionSpec,
  type ConditionSpec,
} from "../miz/authoring.js";
import { validateMission } from "../miz/validator.js";
import { addResource, listResources } from "../miz/resources.js";
import {
  FRAMEWORKS,
  loadScripts,
  resolveFrameworkPath,
  resolveLoadOrder,
  type FrameworkName,
} from "../miz/frameworks.js";
import { groundNote } from "../dcs/known-ground.js";
import { buildResult, notesField, validationReportSchema, weatherSchema } from "./format.js";
import { luaArray, type LuaTable } from "../miz/lua.js";
import { liveUnfit } from "../terrain/providers.js";
import { needsOpenGround } from "../miz/defended-area.js";
import { openGround } from "../dcs/ground-scan.js";
import { positionFields, resolvePosition } from "./position.js";
import { findSiteTemplate, looksOnlyForward, steepestFor } from "../miz/templates.js";
import { fuelKgFromPercent } from "../miz/fuel.js";
import { countryOffers } from "../data/reference.js";
import type { MissionSession } from "../miz/sessions.js";
import { claimStartAirfields } from "../miz/logistics.js";
import type { MissionDocument } from "../types.js";
import { assetBudget, assetName, readAsset } from "./read-asset.js";

const sessionIdField = z.string().min(1).describe("Session id from dcs_miz_open or dcs_miz_new");

const sideField = z.enum(["red", "blue", "neutrals"]).describe("Coalition side");

/**
 * Turn `file` (a path on disk) into an embedded resource + key, in place.
 *
 * Done at the tool layer so the authoring core stays synchronous and free of
 * filesystem access.
 */
async function materializeResources(
  session: MissionSession,
  actions: Record<string, unknown>[]
): Promise<{ fileName: string; key: string; bytes: number; reused: boolean }[]> {
  const embedded: { fileName: string; key: string; bytes: number; reused: boolean }[] = [], within = assetBudget();
  for (const action of actions) {
    if (typeof action.file === "string" && action.resourceKey !== undefined) throw new Error(`${String(action.kind)}: give file or resourceKey, not both`);
    if ("file" in action && typeof action.file !== "string") delete action.file;
    const filePath = action.file;
    if (typeof filePath !== "string") continue;
    const kind = String(action.kind), type = kind === "do_script_file" ? "script" : /picture/.test(kind) ? "picture" : "sound";
    const content = within(await readAsset(filePath, type));
    const result = addResource(
      { mission: session.mission, mapResource: session.mapResource, files: session.files },
      assetName(filePath),
      content
    );
    action.resourceKey = result.key;
    delete action.file;
    embedded.push({ fileName: result.fileName, key: result.key, bytes: result.bytes, reused: result.reused });
  }
  return embedded;
}



const authoringAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

/** Diff two documents into an added/removed summary. */
function diffDocuments(base: MissionDocument, cur: MissionDocument) {
  const baseGroups = new Set(base.groups.map((g) => g.name));
  const curGroups = new Set(cur.groups.map((g) => g.name));
  const baseZones = new Set(base.zones.map((z) => z.name));
  const curZones = new Set(cur.zones.map((z) => z.name));
  return {
    groupsAdded: [...curGroups].filter((n) => !baseGroups.has(n)),
    groupsRemoved: [...baseGroups].filter((n) => !curGroups.has(n)),
    zonesAdded: [...curZones].filter((n) => !baseZones.has(n)),
    zonesRemoved: [...baseZones].filter((n) => !curZones.has(n)),
    weatherChanged: JSON.stringify(base.weather) !== JSON.stringify(cur.weather),
    briefingChanged: JSON.stringify(base.briefing) !== JSON.stringify(cur.briefing),
  };
}

/** Maps the person can fly: the installed ones when DCS is found, else every bundled one. */
function mapChoices(): string[] {
  const installed = installInfo().theatres.flatMap((t) => t.bundledKey ?? t.id ?? []);
  return installed.length ? [...new Set(installed)] : Object.keys(theatres());
}

/** Whether air defence stands among buildings, which can keep it from firing; only the running game knows for certain. */
async function openGroundNote(theatre: string, group: LuaTable): Promise<string> {
  const units = luaArray(group.units).map((unit) => ({ x: Number(unit.x), y: Number(unit.y), steepest: steepestFor(String(unit.type)) }));
  const near = await (await liveUnfit(theatre))?.(units).catch(() => undefined);
  const advice = "it may never fire. Find open ground with dcs_terrain_clear_spot (DCS running) or dcs_find_ground_spots, and move it with dcs_miz_move_group.", { open, scanned } = openGround(theatre);
  if (!near && units.some(({ x, y, steepest }) => !open(x, y, steepest))) return `Some of it stands among buildings, in a town or on a slope: ${advice}`;
  if (!near && units.every(({ x, y }) => scanned(x, y))) return "";
  if (!near) return "Air defence needs open, flat ground: among buildings or on a slope it may never fire. Neither was checked: DCS is not running this map, and dcs_scan_ground has not been run here.";
  const count = near.filter(Boolean).length;
  return count ? `${count} of ${units.length} vehicles stand among buildings or on a slope: ${advice}` : "";
}

export function registerMizAuthoringTools(server: McpServer): void {
  server.registerTool(
    "dcs_miz_new",
    {
      title: "New mission",
      description:
        "Create a new, empty mission on a map you choose. " +
        "The result is a best-effort skeleton; " +
        "finalize it in the DCS Mission Editor. Add content with the dcs_miz_add_* tools, then save " +
        "with dcs_miz_save_as.\n\nArgs:\n  - theatre (string): e.g. 'Caucasus', 'PersianGulf', 'Syria'. Leave it out when the user named no map: they are asked to pick one if the app can, else Caucasus is used\n" +
        "  - startTime (number): mission start, seconds after midnight (default 43200 = noon)\n\n" +
        "Returns JSON: { sessionId, theatre, plan }. plan lists the build stages in order, with the tools for each.",
      inputSchema: z
        .object({
          theatre: z.string().min(1).optional().describe("Terrain/theatre name; omit when the user did not choose a map"),
          startTime: z.number().int().min(0).max(86400).default(43200).describe("Start time (seconds after midnight)"),
        })
        .strict(),
      outputSchema: z.object({ sessionId: z.string(), theatre: z.string(), plan: z.array(z.string()) }),
      annotations: authoringAnnotations,
    },
    async ({ theatre: requested, startTime }) => {
      const theatre = requested ?? (await askChoice("Which map should this mission use?", "Map", mapChoices())) ?? "Caucasus";
      const s = newSession(theatre, startTime);
      const plan = ["Build it in this order. After each stage, dcs_miz_next_steps shows what is left.", ...renderNextSteps(sessionNextSteps(s)).split("\n")];
      return buildResult(`Created new mission session ${s.id} on '${theatre}'.\n${plan.join("\n")}`, {
        sessionId: s.id,
        theatre,
        plan,
      });
    }
  );

  server.registerTool(
    "dcs_miz_add_aircraft_group",
    {
      title: "Add aircraft group",
      description:
        "Add a flight of planes or helicopters to the mission. " +
        "Position is x/y (DCS metres, x=north) " +
        "or lat/lon (converted offline). Exact type ids come from dcs_list_unit_types; units get full " +
        "fuel and the type's countermeasures by default (change with dcs_miz_set_payload).\n\n" +
        "Args:\n  - sessionId, side, country (exact DCS name, see dcs_list_countries), name, type (e.g. 'FA-18C_hornet')\n" +
        "  - category ('plane'|'helicopter'), count? (default 2 = lead + one wingman for a Player/Client flight, else 1), x/y or lat/lon, altitudeMetres?, heading? (degrees), " +
        "skill? ('Client' = multiplayer slot, 'Player' = the single-player aircraft), task?\n" +
        "  - start?: where the flight begins. { kind: 'air' } (default, at x/y and altitude); " +
        "{ kind: 'runway', airfield }; { kind: 'parking_cold'|'parking_hot', airfield, parking?: [slot names] } " +
        "(free slots the aircraft fits are chosen if parking is omitted); { kind: 'ship_cold'|'ship_hot', ship: " +
        "<carrier UNIT name> }; { kind: 'farp_cold'|'farp_hot', farp: <FARP name from dcs_miz_add_farp> }. airfield is a name or id from dcs_list_airfields. For ground/ship starts the " +
        "position args are ignored (pass any).\n\n" +
        "Returns JSON: { added: groupName, groupCount }.",
      inputSchema: z
        .object({
          sessionId: sessionIdField,
          side: sideField,
          country: z.string().min(1).describe("Country name, e.g. 'USA', 'Russia'"),
          countryId: z.number().int().optional().describe("Explicit DCS country id (overrides name lookup)"),
          name: z.string().min(1).max(64).describe("Group name (must be unique)"),
          type: z.string().min(1).describe("DCS aircraft type id, e.g. 'FA-18C_hornet'"),
          category: z.enum(["plane", "helicopter"]).default("plane"),
          count: z.number().int().min(1).max(16).optional().describe("Number of units. Default: 2 (lead + one AI wingman) for a Player/Client flight, 1 otherwise"),
          ...positionFields,
          altitudeMetres: z.number().min(0).max(20000).default(6096).describe("Spawn altitude"),
          heading: z.number().min(0).max(359).default(0),
          skill: z.enum(["Average", "Good", "High", "Excellent", "Random", "Client", "Player"]).default("High"),
          task: z.string().optional().describe("Group task, e.g. 'CAP', 'CAS', 'SEAD'"),
          start: z
            .discriminatedUnion("kind", [
              z.object({ kind: z.literal("air") }).strict(),
              z.object({ kind: z.literal("runway"), airfield: z.union([z.string().min(1), z.number().int()]) }).strict(),
              z
                .object({
                  kind: z.enum(["parking_cold", "parking_hot"]),
                  airfield: z.union([z.string().min(1), z.number().int()]),
                  parking: z.array(z.string().min(1)).min(1).max(16).optional(),
                })
                .strict(),
              z.object({ kind: z.enum(["ship_cold", "ship_hot"]), ship: z.string().min(1) }).strict(),
              z.object({ kind: z.enum(["farp_cold", "farp_hot"]), farp: z.string().min(1) }).strict(),
            ])
            .optional()
            .describe("Where the group starts (default: in the air at x/y)"),
        })
        .strict(),
      outputSchema: z.object({ added: z.string(), groupCount: z.number(), notes: notesField }),
      annotations: authoringAnnotations,
    },
    async (a) => {
      const s = requireSession(a.sessionId);
      // Ground and ship starts take their position from the airfield/ship.
      const pos =
        a.start && a.start.kind !== "air" ? { x: a.x ?? 0, y: a.y ?? 0 } : resolvePosition(s, a);
      const count = a.count ?? (a.skill === "Player" || a.skill === "Client" ? 2 : 1);
      addAircraftGroup(s.mission, a.category, {
        side: a.side,
        country: a.country,
        countryId: a.countryId,
        name: a.name,
        type: a.type,
        count,
        x: pos.x,
        y: pos.y,
        altitudeMetres: a.altitudeMetres,
        heading: a.heading,
        skill: a.skill,
        task: a.task,
        start: a.start,
      });
      const airfieldNotes = claimStartAirfields(s);
      s.dirty = true;
      refresh(s);
      return buildResult(`Added ${a.category} group '${a.name}' (${count} unit(s)).` + airfieldNotes.map((n) => `
${n}`).join(""), {
        added: a.name,
        groupCount: s.document.summary.groupCount,
        ...(airfieldNotes.length ? { notes: airfieldNotes } : {}),
      });
    }
  );

  server.registerTool(
    "dcs_miz_add_ground_group",
    {
      title: "Add ground/ship group",
      description:
        "Add ground vehicles, an air-defence site or ships to the mission. " +
        "Position is x/y (DCS metres, x=north) or " +
        "lat/lon (converted offline). Take the position from dcs_find_ground_spots (works with DCS closed), " +
        "or check it with dcs_check_terrain when DCS is running: a vehicle on water does not error, it just sits inert.\n\n" +
        "Args:\n  - sessionId, side, country, name, type (exact id from dcs_list_unit_types, e.g. 'M-1 Abrams')\n" +
        "  - category ('vehicle'|'ship'), count, x/y or lat/lon, heading? (degrees), skill?\n" +
        "  - site?: a SAM/EWR template id from dcs_list_site_templates (e.g. 'SA-2', 'SA-10', 'Hawk'); sets " +
        "the composition and spacing. Overrides type/count/composition.\n" +
        "  - composition?: [{ type, count }] mixed unit types in ONE group, in order. Use this for " +
        "SAM sites: a site is not N copies of one vehicle — an SA-6 needs its '1S91 str' radar AND " +
        "'Kub 2P25 ln' launchers in the same group or it registers with Skynet and never shoots. " +
        "Overrides type/count when given.\n" +
        "  - spacingMetres?: distance between units along the heading (default 20 for vehicles); a site with its own layout keeps that\n\n" +
        "Units trail the lead along the heading, so the group faces the way it is pointed.\n\n" +
        "Returns JSON: { added, groupCount, unitCount }.",
      inputSchema: z
        .object({
          sessionId: sessionIdField,
          side: sideField,
          country: z.string().min(1),
          countryId: z.number().int().optional(),
          name: z.string().min(1).max(64),
          type: z
            .string()
            .min(1)
            .optional()
            .describe("DCS vehicle/ship type id, e.g. 'M-1 Abrams' (not needed with site/composition)"),
          site: z.string().min(1).optional().describe("Site template id, e.g. 'SA-2' (dcs_list_site_templates)"),
          category: z.enum(["vehicle", "ship"]).default("vehicle"),
          count: z.number().int().min(1).max(50).default(1),
          ...positionFields,
          heading: z.number().min(0).max(359).default(0),
          skill: z.enum(["Average", "Good", "High", "Excellent", "Random"]).default("Average"),
          composition: z
            .array(z.object({ type: z.string().min(1), count: z.number().int().min(1).max(50) }).strict())
            .min(1)
            .max(50)
            .optional()
            .describe("Mixed unit types in one group, in layout order. Overrides type/count."),
          spacingMetres: z
            .number()
            .min(1)
            .max(2000)
            .optional()
            .describe("Metres between units along the heading"),
        })
        .strict(),
      outputSchema: z.object({ added: z.string(), groupCount: z.number(), unitCount: z.number(), notes: notesField }),
      annotations: authoringAnnotations,
    },
    async (a) => {
      const s = requireSession(a.sessionId);
      const pos = resolvePosition(s, a);
      const template = a.site ? findSiteTemplate(a.site) : undefined;
      const composition = template?.composition ?? a.composition;
      const type = a.type ?? composition?.[0]?.type;
      if (!type) throw new Error("Pass type, composition or site.");
      if (template && a.category !== "vehicle") throw new Error("Site templates are ground vehicles.");
      const group = addGroundGroup(s.mission, a.category, {
        side: a.side,
        country: a.country,
        countryId: a.countryId,
        name: a.name,
        type,
        count: a.count,
        x: pos.x,
        y: pos.y,
        heading: a.heading,
        skill: a.skill,
        composition,
        spacingMetres: a.spacingMetres ?? template?.spacingMetres,
        // Imported templates and the Mission Editor's own library carry the
        // source layout exactly, per-unit headings included: an SA-2's six
        // launchers each point outward along their own bearing.
        offsets: template?.offsets && !a.composition ? template.offsets : undefined,
        headingOffsetsDegrees:
          template?.headingOffsetsDegrees && !a.composition ? template.headingOffsetsDegrees : undefined,
      });
      s.dirty = true;
      refresh(s);
      const unitCount = Object.keys((group["units"] ?? {}) as Record<string, unknown>).length;
      const note = template
        ? ` Site template ${template.id} (provenance: ${template.provenance}` +
          `${template.provenance === "catalogue" ? " — types exist in DCS; this layout is not yet flown or ME-verified" : ""}` +
          `${template.provenance === "imported" ? ` — copied from ${template.source?.file}; not flown by this project` : ""}).` +
          (() => {
            const off = [...new Set(template.composition.map((c) => c.type))].filter(
              (t) => countryOffers(a.country, t) === false
            );
            return off.length ? ` The Mission Editor does not offer ${off.join(", ")} to ${a.country}.` : "";
          })() +
          (template.skynetRole === "sam" && !a.name.startsWith("SAM")
            ? " Skynet's usual addSAMSitesByPrefix('SAM') will not pick up this group name."
            : "")
        : "";
      const front = looksOnlyForward(composition ?? [{ type, count: 1 }]) ? `Patriot's radar only looks forward: it now covers heading ${Math.round(a.heading ?? 0)}. Point heading at the threat.` : "";
      const open = a.category === "vehicle" && needsOpenGround((composition ?? [{ type }]).map((block) => block.type)) ? await openGroundNote(s.document.theatre, group) : "";
      const notes = [note.trim(), front, open, a.category === "vehicle" ? groundNote(s.mission, a.name) : ""].filter(Boolean);
      return buildResult([`Added ${a.category} group '${a.name}' (${unitCount} unit(s)).`, ...notes].join(" "), {
        added: a.name,
        groupCount: s.document.summary.groupCount,
        unitCount,
        ...(notes.length ? { notes } : {}),
      });
    }
  );

  server.registerTool(
    "dcs_miz_add_trigger_zone",
    {
      title: "Add trigger zone",
      description:
        "Add a circular trigger zone, which triggers can then test for units entering or leaving. Give the centre as x/y or lat/lon and the radius in metres. For a four-cornered zone use dcs_miz_add_quad_zone.\n\n" +
        "Args: sessionId, name, x/y or lat/lon, radius (metres)\n\n" +
        "Returns JSON: { added, zoneCount }.",
      inputSchema: z
        .object({
          sessionId: sessionIdField,
          name: z.string().min(1).max(64),
          ...positionFields,
          radius: z.number().min(1).max(1_000_000).describe("Zone radius in metres"),
        })
        .strict(),
      outputSchema: z.object({ added: z.string(), zoneCount: z.number() }),
      annotations: authoringAnnotations,
    },
    async (a) => {
      const s = requireSession(a.sessionId);
      const pos = resolvePosition(s, a);
      addTriggerZone(s.mission, { name: a.name, x: pos.x, y: pos.y, radius: a.radius });
      s.dirty = true;
      refresh(s);
      return buildResult(`Added trigger zone '${a.name}'.`, {
        added: a.name,
        zoneCount: s.document.summary.zoneCount,
      });
    }
  );

  server.registerTool(
    "dcs_miz_add_waypoint",
    {
      title: "Add waypoint",
      description:
        "Add a waypoint to the end of a group's route. " +
        "Positions are DCS x/y metres.\n\n" +
        "Args:\n  - sessionId, group (group name)\n  - x, y, altitudeMetres?, speedMps?\n" +
        "  - type? (e.g. 'Turning Point', 'TakeOff', 'Land'), action?, name?\n\n" +
        "Returns JSON: { group, waypointIndex, waypointCount }.",
      inputSchema: z
        .object({
          sessionId: sessionIdField,
          group: z.string().min(1).describe("Name of the group to add the waypoint to"),
          ...positionFields,
          altitudeMetres: z.number().min(0).max(20000).optional(),
          speedMps: z.number().min(0).max(1000).optional().describe("Speed in metres/second"),
          type: z.string().optional(),
          action: z.string().optional(),
          name: z.string().max(64).optional(),
        })
        .strict(),
      outputSchema: z.object({
        group: z.string(),
        waypointIndex: z.number(),
        waypointCount: z.number(),
      }),
      annotations: authoringAnnotations,
    },
    async (a) => {
      const s = requireSession(a.sessionId);
      const pos = resolvePosition(s, a);
      const index = addWaypoint(s.mission, a.group, {
        x: pos.x,
        y: pos.y,
        altitudeMetres: a.altitudeMetres,
        speedMps: a.speedMps,
        type: a.type,
        action: a.action,
        name: a.name,
      });
      s.dirty = true;
      refresh(s);
      const grp = s.document.groups.find((g) => g.name === a.group);
      return buildResult(`Added waypoint #${index} to '${a.group}'.`, {
        group: a.group,
        waypointIndex: index,
        waypointCount: grp?.waypointCount ?? index,
      });
    }
  );

  server.registerTool(
    "dcs_miz_set_payload",
    {
      title: "Set unit payload",
      description:
        "Set what a unit carries: weapons and pods per pylon, fuel, chaff, flares and gun ammunition, checked against the aircraft's limits. Unknown aircraft weapon data is unvalidated. CLSIDs are DCS store ids (checked against the bundled per-aircraft pylon snapshot where available).\n\n" +
        "Args:\n  - sessionId, unit (unit name)\n  - fuel? (kg) or fuelPercent? (% of the type's pydcs maximum), flare?, chaff?, gun?\n  - pylons?: [{ pylon: number, CLSID: string }]\n\n" +
        "Returns JSON: { unit }.",
      inputSchema: z
        .object({
          sessionId: sessionIdField,
          unit: z.string().min(1).describe("Unit name (e.g. 'Colt 1-1')"),
          fuel: z.number().min(0).optional().describe("Internal fuel in kg"),
          fuelPercent: z.number().min(0).max(100).optional().describe("Internal fuel as % of the type's maximum (the editor's INTERNAL FUEL slider); not with fuel"),
          flare: z.number().int().min(0).optional(),
          chaff: z.number().int().min(0).optional(),
          gun: z.number().int().min(0).max(100).optional().describe("Gun ammo percent"),
          pylons: z
            .array(z.object({ pylon: z.number().int().min(1), CLSID: z.string().min(1) }).strict())
            .optional()
            .describe("Pylon stores by station number"),
        })
        .strict(),
      outputSchema: z.object({ unit: z.string() }),
      annotations: authoringAnnotations,
    },
    async ({ sessionId, unit, fuelPercent, ...args }) => {
      const s = requireSession(sessionId);
      if (fuelPercent !== undefined) {
        if (args.fuel !== undefined) throw new Error("Give fuel (kg) or fuelPercent, not both");
        const u = findUnit(s.mission, unit);
        if (!u) throw new Error(`No unit named '${unit}' in this mission`);
        args.fuel = fuelKgFromPercent(String(u.type), fuelPercent);
      }
      setPayload(s.mission, unit, args);
      s.dirty = true;
      refresh(s);
      return buildResult(`Updated payload for '${unit}'.`, { unit });
    }
  );

  server.registerTool(
    "dcs_miz_set_group_task",
    {
      title: "Set group task",
      description:
        "Set a group's main task, the one the Mission Editor shows.\n" +
        "\n" +
        "Args:\n" +
        "  - sessionId, group\n" +
        "  - task (e.g. 'CAP', 'CAS', 'SEAD', 'Escort', 'AWACS', 'Refueling', 'Ground Nothing', 'Nothing')",
      inputSchema: z
        .object({
          sessionId: sessionIdField,
          group: z.string().min(1),
          task: z.string().min(1).describe("Task name"),
        })
        .strict(),
      outputSchema: z.object({ group: z.string(), task: z.string() }),
      annotations: authoringAnnotations,
    },
    async ({ sessionId, group, task }) => {
      const s = requireSession(sessionId);
      setGroupTask(s.mission, group, task);
      s.dirty = true;
      refresh(s);
      return buildResult(`Set task of '${group}' to '${task}'.`, { group, task });
    }
  );

  server.registerTool(
    "dcs_miz_add_trigger",
    {
      title: "Add trigger",
      description:
        "Add a trigger: when its conditions are met, its actions run. " +
        "Writes BOTH the Mission Editor's structured " +
        "form and the compiled runtime form, so the trigger fires when the .miz is flown directly — " +
        "no Mission Editor round-trip needed.\n\n" +
        "Groups, units and zones are given by NAME and resolved to DCS ids; a name that does not " +
        "exist in the mission is an error rather than a silently dead trigger. Flags are integers.\n\n" +
        "Trigger types: 'once' (fires once), 'continuous' (every time the condition holds), " +
        "'change' (each false->true transition), 'start' (mission start).\n\n" +
        "Conditions (all must hold; put {kind:'or'} between two to start an OR group, so A, B, or, C means (A and B) or C): " +
        `${kindsOf(conditionSchema)}.\n\n` +
        `Actions: ${kindsOf(fileActionSchema)}.\n\n` +
        "file is a path on this PC and is embedded for you. Speeds are m/s, angles as the editor shows them. cockpit_* use the aircraft's own argument, device and command numbers: copy them from its files or a working mission.\n\n" +
        "Args:\n  - sessionId\n  - type ('once'|'continuous'|'change'|'start')\n  - comment?\n" +
        "  - conditions: [ ... ] (empty means 'always')\n  - actions: [ ... ]\n\n" +
        "Returns JSON: { triggerIndex, triggerCount, compiled }.",
      inputSchema: z
        .object({
          sessionId: sessionIdField,
          type: z.enum(["once", "continuous", "change", "start"]).default("once"),
          comment: z.string().max(200).optional(),
          conditions: z.array(conditionSchema).max(100).describe("All must hold; {kind:'or'} between two starts an OR group; an empty list means always"),
          actions: z.array(fileActionSchema).min(1).max(100).describe("Run in order"),
        })
        .strict(),
      outputSchema: z.object({
        triggerIndex: z.number(),
        triggerCount: z.number(),
        compiled: z.boolean(),
        embedded: z.array(z.object({ fileName: z.string(), key: z.string(), bytes: z.number(), reused: z.boolean() })),
      }),
      annotations: authoringAnnotations,
    },
    async ({ sessionId, type, comment, conditions, actions }) => {
      const s = requireSession(sessionId);
      // Embed any referenced sound/script files first, so the actions can be
      // built against real resource keys.
      const spec = actions as unknown as Record<string, unknown>[];
      const embedded = await materializeResources(s, spec);
      const index = addTrigger(
        s.mission,
        {
          type,
          comment,
          conditions: conditions as ConditionSpec[],
          actions: spec as unknown as ActionSpec[],
        },
        s.dictionary
      );
      s.dirty = true;
      refresh(s);
      const compiled = s.document.triggers.find((t) => t.index === index)?.compiled ?? false;
      const extra = embedded.length ? ` Embedded ${embedded.map((e) => e.fileName).join(", ")}.` : "";
      return buildResult(
        compiled
          ? `Added ${type} trigger #${index} and compiled it into mission.trig; it will fire when flown directly.${extra}`
          : `Added ${type} trigger #${index}, but it could not be compiled — open the saved .miz in the ` +
            `DCS Mission Editor once to finalize it.${extra}`,
        {
          triggerIndex: index,
          triggerCount: s.document.summary.triggerCount,
          compiled,
          embedded,
        }
      );
    }
  );

  server.registerTool(
    "dcs_miz_load_scripts",
    {
      title: "Load mission scripts / frameworks",
      description:
        "Add Lua scripts to the mission (MIST, MOOSE, Skynet-IADS, Splash Damage or your own) and run them in the right order at mission start.\n\n" +
        "All loads go into ONE 'Load Scripts' MISSION START trigger, in dependency order (MIST -> MOOSE -> Skynet -> Splash Damage -> your scripts). This matters: DCS gives no defined order between separate start triggers, and Skynet fails to initialise unless MIST loaded first. Requesting skynet pulls in mist automatically.\n\n" +
        "Framework files are auto-discovered under 'Saved Games/DCS/Missions/LUA Scripts' and 'Saved Games/DCS/Scripts', then from bundled fallback copies. Explicit paths override discovery. The bundled Splash Damage variant includes ground-ordnance tracking. Re-loading a framework already in the mission reuses it instead of embedding a second copy.\n\n" +
        "Splash Damage is a community script (stevey9062), not authored or verified by this server.\n\n" +
        "Args:\n  - sessionId\n  - frameworks?: ['mist'|'moose'|'skynet'|'splash']\n  - frameworkPaths?: { mist?, moose?, skynet?, splash? } explicit .lua paths\n  - scripts?: [string] paths to your own .lua files, loaded after the frameworks\n\n" +
        "Returns JSON: { triggerIndex, loaded: [{ framework?, fileName, resourceKey, bytes, reused }] }.",
      inputSchema: z
        .object({
          sessionId: sessionIdField,
          frameworks: z
            .array(z.enum(["mist", "moose", "skynet", "splash"]))
            .default([])
            .describe("Frameworks to embed; dependencies are added automatically"),
          frameworkPaths: z
            .object({
              mist: z.string().optional(),
              moose: z.string().optional(),
              skynet: z.string().optional(),
              splash: z.string().optional(),
            })
            .strict()
            .optional()
            .describe("Explicit .lua paths, overriding auto-discovery"),
          scripts: z
            .array(z.string().min(1))
            .default([])
            .describe("Your own .lua files, loaded after the frameworks in the order given"),
        })
        .strict(),
      outputSchema: z.object({
        triggerIndex: z.number(),
        loaded: z.array(
          z.object({
            framework: z.string().optional(),
            fileName: z.string(),
            sourcePath: z.string(),
            resourceKey: z.string(),
            bytes: z.number(),
            reused: z.boolean(),
          })
        ),
      }),
      annotations: authoringAnnotations,
    },
    async ({ sessionId, frameworks, frameworkPaths, scripts }) => {
      const s = requireSession(sessionId);
      if (frameworks.length === 0 && scripts.length === 0) {
        throw new Error("Nothing to load: pass at least one framework or script path.");
      }

      const ordered = resolveLoadOrder(frameworks as FrameworkName[]);
      const requests: { framework?: FrameworkName; filePath: string }[] = [];
      for (const name of ordered) {
        requests.push({
          framework: name,
          filePath: await resolveFrameworkPath(name, frameworkPaths?.[name]),
        });
      }
      for (const filePath of scripts) requests.push({ filePath });

      const { loaded, triggerIndex } = await loadScripts(
        { mission: s.mission, mapResource: s.mapResource, files: s.files },
        s.dictionary,
        requests
      );
      s.dirty = true;
      refresh(s);

      const size = (bytes: number) =>
        bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`;
      const summary = loaded
        .map((l) => `${l.framework ? FRAMEWORKS[l.framework].label : "script"} ${l.fileName}` +
          `${l.reused ? " (already loaded)" : ` (${size(l.bytes)})`}`)
        .join(", ");
      return buildResult(
        `Load order on start trigger #${triggerIndex}: ${summary}.`,
        { triggerIndex, loaded }
      );
    }
  );

  server.registerTool(
    "dcs_miz_list_resources",
    {
      title: "List embedded resources",
      description:
        "List the files embedded in an open mission (scripts, sounds, pictures) and the resource key " +
        "each is reachable by.\n\nArgs:\n  - sessionId\n\n" +
        "Returns JSON: { resources: [{ key, fileName }], pendingFiles: [string] }.",
      inputSchema: z.object({ sessionId: sessionIdField }).strict(),
      outputSchema: z.object({
        resources: z.array(z.object({ key: z.string(), fileName: z.string() })),
        pendingFiles: z.array(z.string()),
      }),
      annotations: { ...authoringAnnotations, readOnlyHint: true, idempotentHint: true },
    },
    async ({ sessionId }) => {
      const s = requireSession(sessionId);
      const resources = listResources(s.mapResource);
      const pendingFiles = [...s.files.keys()].sort();
      const lines = resources.length
        ? resources.map((r) => `- ${r.fileName}  (${r.key})`).join("\n")
        : "(none)";
      return buildResult(`# Embedded resources\n\n${lines}`, { resources, pendingFiles });
    }
  );

  server.registerTool(
    "dcs_miz_set_weather",
    {
      title: "Set weather",
      description:
        "Change the mission's weather. " +
        "Only provided fields change.\n\n" +
        "Args:\n  - sessionId\n  - temperatureCelsius?, qnhMmHg?, cloudBaseMetres?, windGroundSpeed?, windGroundDir?",
      inputSchema: z
        .object({
          sessionId: sessionIdField,
          temperatureCelsius: z.number().min(-60).max(60).optional(),
          qnhMmHg: z.number().min(650).max(850).optional(),
          cloudBaseMetres: z.number().min(0).max(15000).optional(),
          windGroundSpeed: z.number().min(0).max(97).optional(),
          windGroundDir: z.number().min(0).max(359).optional(),
        })
        .strict(),
      outputSchema: weatherSchema,
      annotations: authoringAnnotations,
    },
    async ({ sessionId, ...args }) => {
      const s = requireSession(sessionId);
      setWeather(s.mission, args);
      s.dirty = true;
      refresh(s);
      return buildResult(`Updated weather.`, s.document.weather as unknown as Record<string, unknown>);
    }
  );

  server.registerTool(
    "dcs_miz_set_briefing",
    {
      title: "Set briefing",
      description:
        "Set the title and description text pilots read in the mission briefing. Anything you leave out stays as it is. For separate red and blue briefings use dcs_miz_configure_mission.\n\n" +
        "Args: sessionId, title?, description?\n\n" +
        "Returns JSON: { title, description }.",
      inputSchema: z
        .object({
          sessionId: sessionIdField,
          title: z.string().max(500).optional(),
          description: z.string().max(10000).optional(),
        })
        .strict(),
      outputSchema: z.object({
        title: z.string().optional(),
        description: z.string().optional(),
      }),
      annotations: authoringAnnotations,
    },
    async ({ sessionId, title, description }) => {
      const s = requireSession(sessionId);
      setBriefing(s.mission, title, description);
      s.dirty = true;
      refresh(s);
      return buildResult(`Updated briefing.`, { title, description });
    }
  );

  server.registerTool(
    "dcs_miz_diff",
    {
      title: "Diff mission changes",
      description:
        "Show what has changed since the mission was opened or created: groups and zones added or removed, and whether weather or briefing changed.\n\n" +
        "Args:\n  - sessionId\n\n" +
        "Returns JSON: { groupsAdded, groupsRemoved, zonesAdded, zonesRemoved, weatherChanged, briefingChanged }.",
      inputSchema: z.object({ sessionId: sessionIdField }).strict(),
      outputSchema: z.object({
        groupsAdded: z.array(z.string()),
        groupsRemoved: z.array(z.string()),
        zonesAdded: z.array(z.string()),
        zonesRemoved: z.array(z.string()),
        weatherChanged: z.boolean(),
        briefingChanged: z.boolean(),
      }),
      annotations: { ...authoringAnnotations, readOnlyHint: true, idempotentHint: true },
    },
    async ({ sessionId }) => {
      const s = requireSession(sessionId);
      const diff = diffDocuments(s.baseline, s.document);
      return buildResult(JSON.stringify(diff, null, 2), diff);
    }
  );

  server.registerTool(
    "dcs_miz_save_as",
    {
      title: "Save mission as",
      description:
        "Save the open mission as a new .miz file; the original is never overwritten. Runs validation first and " +
        "refuses to save on validation errors unless force=true, and refuses to replace an existing file unless " +
        "overwrite=true.\n" +
        "\n" +
        "All saves go to DCS_MISSION_OUTPUT_DIR (default: the current user's Saved Games/DCS/Missions/My Mission); " +
        "only the filename from outPath is used. The folder is created as needed. Use the returned outPath for " +
        "subsequent operations.\n" +
        "\n" +
        "Args:\n" +
        "  - sessionId\n" +
        "  - outPath (string): .miz filename or path; directory is ignored\n" +
        "  - force? (bool): save despite errors\n" +
        "  - overwrite? (bool): replace outPath if it already exists\n" +
        "\n" +
        "The answer describes the mission in plain words (what the user flies, what they need, forces, warnings); pass it on to them.\n\n" +
        "Returns JSON: { saved, outPath, digest (sha256), validation, summary }.",
      inputSchema: z
        .object({
          sessionId: sessionIdField,
          outPath: z.string().min(1).describe("Mission filename or path ending in .miz; directory is always the configured mission output folder"),
          force: z.boolean().default(false).describe("Save even if validation reports errors"),
          overwrite: z
            .boolean()
            .default(false)
            .describe("Replace outPath if a file is already there (destructive)"),
        })
        .strict(),
      outputSchema: z.object({
        saved: z.boolean(),
        outPath: z.string().optional(),
        digest: z.string().optional(),
        validation: validationReportSchema,
        summary: z.looseObject({}).optional(),
      }),
      // Writes to the filesystem, and can replace an existing file when overwrite=true.
      annotations: { ...authoringAnnotations, destructiveHint: true },
    },
    async ({ sessionId, outPath, force, overwrite }) => {
      const s = requireSession(sessionId);
      const report = validateMission(s.document, s.mission);
      if (!report.ok && !force) {
        return buildResult(
          `Not saved: ${report.errors.length} validation error(s). Fix them or pass force=true.`,
          { saved: false, validation: report }
        );
      }
      // Before the save: another call may edit the session while it is written.
      const summary = saveSummary(s.document, s.mission, report, unfinished(s));
      const saved = await saveSessionAs(s, await missionOutputPath(outPath), overwrite);
      return buildResult(renderSaveSummary(saved.outPath, summary), {
        saved: true,
        outPath: saved.outPath,
        digest: saved.digest,
        validation: report,
        summary: { ...summary },
      });
    }
  );
}
