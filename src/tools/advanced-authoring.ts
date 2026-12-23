import { groundNote } from "../dcs/known-ground.js";
import {
  addCarrierRecovery,
  carrierCompatibility,
  aircraftCoverage,
  coverageAudit,
  historicalReport,
  serviceDateCheck,
} from "../miz/coverage.js";
import { aircraftCoverageProfileSchema } from "../data/coverage-profile.js";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { allOrNothing, requireSession, refresh } from "../miz/sessions.js";
import {
  appendWaypointTask,
  configureFlight,
  createFlight,
  flightConfigSchema,
  orbitSchema,
  ROLES,
  ROLE_TASK,
  taskSchema,
} from "../miz/flight.js";
import { atcSchema } from "../miz/atc.js";
import { addAirfieldLanding } from "../miz/landing.js";
import { writeFlightAtc } from "../audio/atc-voice.js";
import { addThreatRing, appendSurfaceTask, createGroundPlan, groundPlanSchema, ringSchema, surfaceTaskSchema } from "../miz/operations.js";
import { configureIads, iadsSchema } from "../miz/iads.js";
import { claimStartAirfields, editWarehouse, listWarehouses, readWarehouses, warehousePatchSchema } from "../miz/logistics.js";
import { authoringData } from "../data/authoring.js";
import { findUnitType } from "../data/reference.js";
import { buildResult } from "./format.js";
import { positionFields, resolvePosition } from "./position.js";
const sessionId = z.string().min(1);
const side = z.enum(["red", "blue", "neutrals"]);
const baseGroup = {
  sessionId,
  side,
  country: z.string().min(1),
  name: z.string().min(1).max(64),
  ...positionFields,
  heading: z.number().min(0).max(359).default(0),
};
const start = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("air") }).strict(),
  z.object({ kind: z.literal("runway"), airfield: z.union([z.string().min(1), z.number().int().positive()]) }).strict(),
  z
    .object({
      kind: z.enum(["parking_hot", "parking_cold"]),
      airfield: z.union([z.string().min(1), z.number().int().positive()]),
      parking: z.array(z.string().min(1)).min(1).max(4).optional(),
    })
    .strict(),
  z.object({ kind: z.enum(["ship_hot", "ship_cold"]), ship: z.string().min(1) }).strict(),
  z.object({ kind: z.enum(["farp_hot", "farp_cold"]), farp: z.string().min(1) }).strict(),
]);
const mutation = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;
function result(data: Record<string, unknown>) {
  return buildResult(JSON.stringify(data), data);
}
export function registerAdvancedAuthoringTools(server: McpServer) {
  server.registerTool(
    "dcs_miz_configure_iads",
    {
      description:
        "Link SAM sites and early-warning radars into one air-defence network (IADS) that works together, run by the Skynet script. " +
        "Embed MIST and Skynet in order, then configure one IADS from same-coalition SAM group and EWR unit prefixes. Exposes go-live range percentage, HARM detection chance and radio menu. Prefix membership is checked; runtime battery effectiveness is unverified. File lookup failures do not mutate the session. Repeated names refused. Offline only.",
      inputSchema: z.object({ sessionId, config: iadsSchema }).strict(),
      annotations: mutation,
    },
    async (a) => {
      const s = requireSession(a.sessionId);
      const data = await configureIads(s, a.config);
      s.dirty = true;
      refresh(s);
      return result(data);
    },
  );
  server.registerTool(
    "dcs_list_flight_roles",
    {
      description:
        "List the flight roles you can ask for (CAP, SEAD, strike, tanker and so on), the main task each gets, and which need an orbit or a target. Query a type for actual supported tasks and pylon CLSIDs. Not an installed DCS catalogue.",
      inputSchema: z.object({ type: z.string().min(1).optional() }).strict(),
      annotations: { readOnlyHint: true },
    },
    async ({ type }) => {
      return result({
        roles: ROLES.map((role) => ({
          role,
          task: role === "strike" ? "CAS" : ROLE_TASK[role],
          orbitRequired: ["BARCAP", "TARCAP", "AWACS", "tanker"].includes(role),
          targetRequired: ["strike", "escort", "interception"].includes(role),
        })),
        ...(type ? { aircraft: findUnitType(type)?.entry ?? null, payload: authoringData().aircraft[type] ?? null } : {}),
        limitations: [
          "No radio-band or historical service-date database; callsign families come from the Hoggit wiki enums (dcs_list_callsigns)",
          "Role aliases are conventions; no new DCS task identifiers",
          "Offline only; DCS runtime behavior unverified",
        ],
      });
    },
  );
  server.registerTool(
    "dcs_miz_create_flight",
    {
      description:
        "Create a complete flight for a role (CAP, SEAD, strike, escort, transport, tanker and so on), with a route, waypoint tasks and optional ATC. BARCAP/TARCAP are CAP conventions; DEAD uses SEAD, group strike uses CAS. AWACS/tanker require orbit geometry. Escort/interception/strike require an existing targetGroup. Ground starts append a station waypoint when orbit is given. Weapons: a stock loadout for the role is loaded by default. AI options (reaction to threat, radar, jettison, missile range) are the ones the Mission Editor sets for that task; change them with dcs_miz_set_ai_behaviour. An AI flight sent at a target from an airfield flies home and lands. Unknown reference aircraft use the generic tool. Atomic on error; offline only. atc: scripted ATC for this flight in place of DCS ATC (DCS ATC is set silent at the airfields it speaks for): briefing; F10-driven ground/tower startup, taxi and takeoff, each a pilot call plus controller reply (runway, ATC UHF/VHF from pydcs); automatic airborne handoff above departureAGLMetres; AWACS check-in whose reply gives awacs.tasking; and, when the flight has a Landing waypoint (dcs_miz_add_airfield_landing) or arrival.airfield, approach/tower/ground on the way home, prompted by inboundKm/finalKm rings. Every line, and a detailed briefing (objective, flight, time, weather, departure, route legs, AWACS, recovery), is spoken by default: voice.provider auto = ElevenLabs when ELEVENLABS_API_KEY is set, else installed Windows voices, converted with FFmpeg and embedded; voice=false for text only; audio.<step> = your own resource keys. Fictional brevity-style dialogue; offline-compiled, not flown. A flight that already has a script (e.g. from dcs_scenario_generate) is refused unless atc.replace=true, which swaps it in one call.",
      inputSchema: z
        .object({
          ...baseGroup,
          type: z.string().min(1),
          category: z.enum(["plane", "helicopter"]).default("plane"),
          count: z.number().int().min(1).max(4).default(2),
          role: z.enum(ROLES),
          altitudeMetres: z.number().positive().max(20000).default(6096),
          skill: z.enum(["Average", "Good", "High", "Excellent", "Random", "Client", "Player"]).default("High"),
          start: start.optional(),
          orbit: orbitSchema.optional(),
          targetGroup: z.string().min(1).optional(),
          engagementDistanceMetres: z.number().positive().max(500000).optional(),
          config: flightConfigSchema.optional(),
          atc: atcSchema.optional(),
          loadout: z.string().min(1).max(200).default("auto").describe("auto = a stock loadout for the role from the DCS installation; a name from dcs_list_loadouts; none = no weapons"),
          landAt: z
            .union([z.string().min(1), z.number().int().positive()])
            .default("auto")
            .describe("Airfield to land at the end; home = where it took off; auto = home for AI flights sent at a target; none = no landing"),
        })
        .strict(),
      annotations: mutation,
    },
    async (a) => {
      const s = requireSession(a.sessionId),
        pos = a.start && a.start.kind !== "air" ? { x: 0, y: 0 } : resolvePosition(s, a);
      const { atc, loadout, landAt, ...rest } = a;
      const args = { ...rest, loadout: loadout === "none" ? undefined : loadout, landAt: landAt === "none" ? undefined : landAt };
      const create = () => {
        const data = createFlight(s.mission, { ...args, ...pos });
        data.warnings.push(...claimStartAirfields(s));
        return data;
      };
      const [data, atcResult] = atc
        ? await allOrNothing(s, async () => {
            const made = create();
            return [made, await writeFlightAtc(s, made.group, atc)] as const;
          })
        : [create(), undefined];
      s.dirty = true;
      refresh(s);
      return result({ ...data, ...(atcResult ? { atc: atcResult } : {}) });
    },
  );
  server.registerTool(
    "dcs_miz_configure_flight",
    {
      description:
        "Change an existing flight: pilots' skill, tail numbers, livery, callsign, radio frequency, formation or ATC script. Preserves other fields. Callsign family (number or name) is checked against the Hoggit wiki lists for the type and main task (dcs_list_callsigns); liveries against installed folders. Radio bands are not verified. Only one Player unit per mission. Atomic on error. atc: scripted ATC for this flight in place of DCS ATC (DCS ATC is set silent at the airfields it speaks for): briefing; F10-driven ground/tower startup, taxi and takeoff, each a pilot call plus controller reply (runway, ATC UHF/VHF from pydcs); automatic airborne handoff above departureAGLMetres; AWACS check-in whose reply gives awacs.tasking; and, when the flight has a Landing waypoint (dcs_miz_add_airfield_landing) or arrival.airfield, approach/tower/ground on the way home, prompted by inboundKm/finalKm rings. Every line, and a detailed briefing (objective, flight, time, weather, departure, route legs, AWACS, recovery), is spoken by default: voice.provider auto = ElevenLabs when ELEVENLABS_API_KEY is set, else installed Windows voices, converted with FFmpeg and embedded; voice=false for text only; audio.<step> = your own resource keys. Fictional brevity-style dialogue; offline-compiled, not flown. A flight that already has a script (e.g. from dcs_scenario_generate) is refused unless atc.replace=true, which swaps it in one call.",
      inputSchema: z
        .object({ sessionId, group: z.string().min(1), config: flightConfigSchema.default({}), atc: atcSchema.optional() })
        .strict(),
      annotations: mutation,
    },
    async (a) => {
      const s = requireSession(a.sessionId);
      const configure = () => configureFlight(s.mission, a.group, a.config);
      const spec = a.atc;
      const [warnings, atc] = spec
        ? await allOrNothing(s, async () => [configure(), await writeFlightAtc(s, a.group, spec)] as const)
        : [configure(), undefined];
      s.dirty = true;
      refresh(s);
      return result({ group: a.group, warnings, ...(atc ? { atc } : {}) });
    },
  );
  server.registerTool(
    "dcs_miz_add_waypoint_task",
    {
      description:
        "Give an aircraft group a job at a waypoint: orbit, engage, attack a group, escort, AWACS, tanker, an AI option, a frequency or tanker TACAN. Options are fixed-wing formation/air ROE/reaction/radar. Preserves existing ComboTask entries and resolves target ids; refuses unsafe task replacement. Orbit needs an airborne point; heights MSL, speed m/s. Offline only.",
      inputSchema: z.object({ sessionId, group: z.string().min(1), waypointIndex: z.number().int().positive(), task: taskSchema }).strict(),
      annotations: mutation,
    },
    async (a) => {
      const s = requireSession(a.sessionId);
      const taskIndex = appendWaypointTask(s.mission, a.group, a.waypointIndex, a.task);
      s.dirty = true;
      refresh(s);
      return result({ group: a.group, waypointIndex: a.waypointIndex, taskIndex });
    },
  );
  server.registerTool(
    "dcs_carrier_compatibility",
    {
      description:
        "Check whether an aircraft is known to work from a carrier or ship deck, and the deck's nominal parking capacity. Unlisted pairs are unknown; no slot geometry or recovery success inferred.",
      inputSchema: z.object({ aircraft: z.string().min(1), ship: z.string().min(1) }).strict(),
      annotations: { readOnlyHint: true },
    },
    async (a) => {
      return result(carrierCompatibility(a.aircraft, a.ship));
    },
  );
  server.registerTool(
    "dcs_aircraft_coverage",
    {
      description:
        "Show everything known about one aircraft type in one place: fuel, size, tasks, pylons, radios, installed loadouts and service dates. Optional exact-type profile with source URL/scope fills missing numeric fields in this report only; caller evidence is not independently verified. No authoring defaults or source files change.",
      inputSchema: z.object({ type: z.string().min(1), profile: aircraftCoverageProfileSchema.optional() }).strict(),
      annotations: { readOnlyHint: true },
    },
    async (a) => {
      return result(aircraftCoverage(a.type, a.profile));
    },
  );
  server.registerTool(
    "dcs_authoring_coverage_audit",
    {
      description:
        "List where the bundled aircraft data has gaps: fuel, size, tasks, pylons, radio presets, service dates and deck data. Optional exact type IDs includes unknown/mod types. Presence is not completeness or runtime validation; no installed payload scan.",
      inputSchema: z
        .object({
          types: z.array(z.string().min(1)).min(1).max(1000).optional(),
          limit: z.number().int().min(1).max(1000).default(100),
          offset: z.number().int().nonnegative().default(0),
        })
        .strict(),
      annotations: { readOnlyHint: true },
    },
    async (a) => {
      const audit = coverageAudit(a.types),
        end = a.offset + a.limit;
      return result({ ...audit, rows: audit.rows.slice(a.offset, end), nextOffset: end < audit.rows.length ? end : null });
    },
  );
  server.registerTool(
    "dcs_service_date_check",
    {
      description:
        "Check whether an aircraft or unit type was in service in a given year, optionally for one country. Small explicit dataset; unknown types/countries/retirement/configuration dates are not validated.",
      inputSchema: z
        .object({ type: z.string().min(1), year: z.number().int().min(1900).max(2200), country: z.string().min(1).optional() })
        .strict(),
      annotations: { readOnlyHint: true },
    },
    async (a) => {
      return result(serviceDateCheck(a.type, a.year, a.country));
    },
  );
  server.registerTool(
    "dcs_miz_historical_report",
    {
      description:
        "Check the mission's aircraft, vehicles and ships against known in-service dates, to spot equipment that is wrong for the mission's year and country. Types without a sourced date are reported as unknown, never as correct. Changes nothing.",
      inputSchema: z.object({ sessionId }).strict(),
      annotations: { readOnlyHint: true },
    },
    async (a) => {
      return result(historicalReport(requireSession(a.sessionId).mission));
    },
  );
  server.registerTool(
    "dcs_miz_add_carrier_recovery",
    {
      description:
        "Add a landing on a friendly carrier or ship to the end of a flight's route. " +
        "Append a native Land/Landing waypoint linked by linkUnit and helipadId to an existing friendly ship. Preserves earlier route/tasks and rejects a route already containing landing. Unknown pairings need explicit allowUnknown; DCS resolves moving-deck approach. No guarantee of deck clearance, arrestment or AI success.",
      inputSchema: z
        .object({ sessionId, group: z.string().min(1), ship: z.string().min(1), allowUnknown: z.boolean().default(false) })
        .strict(),
      annotations: mutation,
    },
    async (a) => {
      const s = requireSession(a.sessionId);
      const data = addCarrierRecovery(s.mission, a.group, a.ship, a.allowUnknown);
      s.dirty = true;
      refresh(s);
      return result(data);
    },
  );
  server.registerTool(
    "dcs_miz_add_airfield_landing",
    {
      description:
        "Add a landing at an airfield to the end of a flight's route. The airfield is found by name or id on the mission's map, and the waypoint is linked to it so the AI lands there. For a carrier use dcs_miz_add_carrier_recovery. Whether the runway suits the aircraft is not checked. Offline only.",
      inputSchema: z
        .object({ sessionId, group: z.string().min(1), airfield: z.union([z.string().min(1), z.number().int().positive()]) })
        .strict(),
      annotations: mutation,
    },
    async (a) => {
      const s = requireSession(a.sessionId), landing = addAirfieldLanding(s.mission, a.group, a.airfield);
      s.dirty = true;
      refresh(s);
      return result({ ...landing, verification: "offline only" });
    },
  );
  server.registerTool(
    "dcs_miz_create_ground_plan",
    {
      description:
        "Create a ground unit with a plan: a convoy, a looping patrol, an assault route or a defensive position, from the vehicles you list. Convoys default to On Road; assault/defensive groups default to parallel line placement and native Rank (line abreast) movement. Route points can change movement to road/offroad/line_abreast/wedge/diamond/echelon_left/echelon_right, inherited by following points, and override speedMps. Formation describes spawn geometry; road transit uses a column even if the spawn was a line. Combat deployment must be authored before contact; this is not automatic enemy detection or manoeuvre AI. Take start and route points from dcs_find_ground_spots (kind=road for convoys; works with DCS closed), or from dcs_terrain_roads while DCS runs. Road action is routing intent: verify pathfinding. playerCanDrive sets the Combined Arms checkbox, not guaranteed type support. Atomic; offline only.",
      inputSchema: z
        .object({
          ...baseGroup,
          composition: z
            .array(z.object({ type: z.string().min(1), count: z.number().int().min(1).max(100) }).strict())
            .min(1)
            .max(100),
          plan: groundPlanSchema,
        })
        .strict(),
      annotations: mutation,
    },
    async (a) => {
      const s = requireSession(a.sessionId),
        pos = resolvePosition(s, a);
      const data = createGroundPlan(s.mission, { ...a, ...pos, type: a.composition[0].type, count: 1 }, a.plan);
      s.dirty = true;
      refresh(s);
      return result({ ...data, notes: [groundNote(s.mission, a.name)] });
    },
  );
  server.registerTool(
    "dcs_miz_add_surface_task",
    {
      description:
        "Tell a vehicle or ship group to hold, fire at a point, or jump to another waypoint. Preserves existing tasks. Range, ammunition and type-specific AI effectiveness are not known offline; use the live bridge/telemetry to test. Task format follows pydcs, not a claim of verified DCS behavior.",
      inputSchema: z
        .object({ sessionId, group: z.string().min(1), waypointIndex: z.number().int().positive(), task: surfaceTaskSchema })
        .strict(),
      annotations: mutation,
    },
    async (a) => {
      const s = requireSession(a.sessionId);
      const data = appendSurfaceTask(s.mission, a.group, a.waypointIndex, a.task);
      s.dirty = true;
      refresh(s);
      return result(data);
    },
  );
  server.registerTool(
    "dcs_miz_add_threat_ring",
    {
      description:
        "Draw a circle on the F10 map showing a weapon or radar range, using the range in metres you give. Visual planning aid; no authoritative range inference or sensor model. Offline only.",
      inputSchema: z.object({ sessionId, ring: ringSchema }).strict(),
      annotations: mutation,
    },
    async (a) => {
      const s = requireSession(a.sessionId);
      const data = addThreatRing(s.mission, a.ring);
      s.dirty = true;
      refresh(s);
      return result(data);
    },
  );
  server.registerTool(
    "dcs_miz_list_warehouses",
    {
      description:
        "List the fuel, aircraft and weapon stock of every airfield and supply unit in the open mission, with unlimited flags and supply links. Values the server does not understand are shown as stored. Changes nothing; edit with dcs_miz_edit_warehouse.",
      inputSchema: z.object({ sessionId }).strict(),
      annotations: { readOnlyHint: true },
    },
    async (a) => {
      return result({ warehouses: listWarehouses(readWarehouses(requireSession(a.sessionId))) });
    },
  );
  server.registerTool(
    "dcs_miz_edit_warehouse",
    {
      description:
        "Change an airfield's or unit's supplies: fuel, unlimited stock, resupply settings and the quantity of items already in stock. Aircraft and weapons require existing wsType-bearing entries; no identifiers are fabricated. Supplier lists can create/retain/remove links to existing same-coalition endpoints; self-links and duplicates are refused. create=true makes a pydcs-default entry for a known airfield/ship/FARP. Edits retain opaque fields and persist across restart/save. Atomic; offline only.",
      inputSchema: z
        .object({
          sessionId,
          kind: z.enum(["airports", "warehouses"]),
          id: z.number().int().positive(),
          create: z.boolean().default(false),
          patch: warehousePatchSchema,
        })
        .strict(),
      annotations: mutation,
    },
    async (a) => {
      const s = requireSession(a.sessionId);
      s.warehouses = editWarehouse(s, a.kind, a.id, a.patch, a.create);
      s.dirty = true;
      refresh(s);
      return result({
        kind: a.kind,
        id: a.id,
        verification: "offline only",
        warnings: [
          "Stock editing requires existing wsType metadata; New stock requires a donor; supplier links use existing same-coalition endpoints",
        ],
      });
    },
  );
}
