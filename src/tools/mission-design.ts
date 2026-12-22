import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { writeFlightAtc } from "../audio/atc-voice.js";
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { missionReport } from "../miz/report.js";
import {
  configurationSchema,
  configureMission,
  assignCountry,
  sideSchema,
  referencePointSchema,
  addReferencePoint,
} from "../miz/configuration.js";
import { addDrawing, drawingSchema } from "../miz/drawings.js";
import { embedAsset, listAssets, removeAsset } from "../miz/assets.js";
import { addGoal, goalSchema } from "../miz/scoring.js";
import { copySession, commitSession, directMission, directorSchema, checkActionResources } from "../miz/director.js";
import { addTrigger, replaceTrigger, triggerCapabilities, findGroupOfUnit, type ActionSpec, type ConditionSpec } from "../miz/authoring.js";
import { conditionSchema, triggerSchema } from "../miz/trigger-schema.js";
import { CHARACTER_LIMIT } from "../constants.js";
import { generateCampaign, campaignSchema, generateScenario, scenarioSchema } from "../scenario/engine.js";
import { refresh, requireSession, closeSession } from "../miz/sessions.js";
import { buildResult } from "./format.js";
import { ARCHIVE_LIMITS } from "../constants.js";
const sessionId = z.string().min(1);
const writes = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;
const read = { readOnlyHint: true, openWorldHint: false } as const;
function result(data: Record<string, unknown>) {
  return buildResult(JSON.stringify(data), data);
}
export function registerMissionDesignTools(server: McpServer) {
  server.registerTool(
    "dcs_miz_trigger_capabilities",
    {
      description:
        "List the trigger types, conditions and actions this server can write. Unknown imported compiled predicates are preserved; this is not a claim of every DCS Mission Editor predicate.",
      inputSchema: z.object({}).strict(),
      annotations: read,
    },
    async () => result(triggerCapabilities()),
  );
  server.registerTool(
    "dcs_miz_add_unit_activation",
    {
      description:
        "Make a late unit appear, or a present one disappear, when conditions are met. " +
        "Conditionally activate/deactivate a named unit by resolving a single-unit group and compiling the existing group action. Refuses multi-unit groups because DCS activation is group-scoped; create a single-unit group for independent activation. Activation requires lateActivation=true.",
      inputSchema: z
        .object({ sessionId, unit: z.string().min(1), activate: z.boolean(), conditions: z.array(conditionSchema).min(1).max(50) })
        .strict(),
      annotations: writes,
    },
    async (a) => {
      const s = requireSession(a.sessionId),
        copy = copySession(s),
        found = findGroupOfUnit(copy.mission, a.unit);
      if (!found || found.category === "static" || Object.keys(found.group.units as object).length !== 1)
        throw new Error("Independent unit activation requires a single-unit non-static group");
      if (a.activate && found.group.lateActivation !== true) throw new Error("Activation requires lateActivation=true");
      const triggerIndex = addTrigger(
        copy.mission,
        {
          type: "once",
          comment: `${a.activate ? "Activate" : "Deactivate"} ${a.unit}`,
          conditions: a.conditions as ConditionSpec[],
          actions: [{ kind: a.activate ? "activate_group" : "deactivate_group", group: String(found.group.name) }],
        },
        copy.dictionary,
      );
      commitSession(s, copy);
      s.dirty = true;
      refresh(s);
      return result({ unit: a.unit, group: found.group.name, triggerIndex });
    },
  );
  server.registerTool(
    "dcs_miz_mission_report",
    {
      description:
        "Get a full report on the open mission: forces, loadouts, routes, triggers, goals, frequencies, zones, scripts, media and validation warnings. Recomputes from current tables; embedded generation reports are snapshots. Does not infer DCS execution.",
      inputSchema: z.object({ sessionId }).strict(),
      annotations: read,
    },
    async (a) => {
      return result({ report: missionReport(requireSession(a.sessionId)) });
    },
  );
  server.registerTool(
    "dcs_miz_configure_mission",
    {
      description:
        "Set several mission basics in one step: date and time, weather, coalition briefings, bullseyes, country sides and, for an empty mission, the map. Existing options/restrictions tool remains available. Season follows date; temperature is explicit. Unknown cloud presets cannot be checked without installed DCS. Offline only.",
      inputSchema: z.object({ sessionId, configuration: configurationSchema }).strict(),
      annotations: writes,
    },
    async (a) => {
      const s = requireSession(a.sessionId);
      const data = configureMission(s.mission, a.configuration);
      s.dirty = true;
      refresh(s);
      return result(data);
    },
  );
  server.registerTool(
    "dcs_miz_assign_country",
    {
      description:
        "Move a country and all its groups to another side. Preserves triggers/tasks; review their coalition semantics and warehouse ownership afterwards.",
      inputSchema: z.object({ sessionId, country: z.string().min(1), side: sideSchema }).strict(),
      annotations: writes,
    },
    async (a) => {
      const s = requireSession(a.sessionId);
      const data = assignCountry(s.mission, a.country, a.side);
      s.dirty = true;
      refresh(s);
      return result(data);
    },
  );
  server.registerTool(
    "dcs_miz_add_reference_point",
    {
      description:
        "Add a navigation target point that an aircraft's own systems can use. " +
        "Add an aircraft-specific NavTargetPoints reference (DCS metres). F-14/JF-17 conventions depend on text_comment; other modules may ignore it. General navigation uses the existing waypoint tools; coalition nav_points schema is not guessed.",
      inputSchema: z.object({ sessionId, point: referencePointSchema }).strict(),
      annotations: writes,
    },
    async (a) => {
      const s = requireSession(a.sessionId);
      const data = addReferencePoint(s.mission, a.point.group, a.point.name, a.point.position);
      s.dirty = true;
      refresh(s);
      return result(data);
    },
  );
  server.registerTool(
    "dcs_miz_add_drawing",
    {
      description:
        "Draw on the F10 map: lines, polygons, circles, rectangles, arrows, corridors, text or icons. Vertices are absolute DCS x/y metres; serialized vertices are relative to origin. Only standard layers Red/Blue/Neutral/Common/Author. Runtime visibility depends on F10 options and DCS roles. Preserves existing objects. Offline format evidence: pydcs.",
      inputSchema: z.object({ sessionId, drawing: drawingSchema }).strict(),
      annotations: writes,
    },
    async (a) => {
      const s = requireSession(a.sessionId);
      const data = addDrawing(s.mission, a.drawing);
      s.dirty = true;
      refresh(s);
      return result(data);
    },
  );
  server.registerTool(
    "dcs_miz_embed_asset",
    {
      description:
        "Add a file to the mission: audio, briefing image, kneeboard page, Lua script or other media. Existing files are not replaced with different bytes. PNG/JPEG and WAV/OGG extensions are checked, not codecs. Scripts are embedded, never executed by the server; use existing trigger/framework tools to run them in DCS. Kneeboards apply to every aircraft of that type.",
      inputSchema: z
        .object({
          sessionId,
          kind: z.enum(["audio", "briefing_image", "kneeboard", "script", "media"]),
          path: z.string().min(1),
          fileName: z.string().min(1).optional(),
          side: sideSchema.default("blue"),
          aircraft: z.string().min(1).optional(),
        })
        .strict(),
      annotations: { ...writes, openWorldHint: true },
    },
    async (a) => {
      const s = requireSession(a.sessionId),
        before = JSON.stringify([
          s.mission,
          s.mapResource,
          [...s.files].map(([n, b]) => [n, b.toString("base64")]),
          [...(s.removedEntries ?? [])],
        ]);
      const info = await stat(a.path);
      if (!info.isFile() || info.size > ARCHIVE_LIMITS.maxEntryUncompressed)
        throw new Error("Asset path is not a file or exceeds size limit");
      const bytes = await readFile(a.path),
        copy = copySession(s);
      const data = embedAsset(copy, a.kind, a.fileName ?? basename(a.path), bytes, a.side, a.aircraft);
      if (
        JSON.stringify([
          s.mission,
          s.mapResource,
          [...s.files].map(([n, b]) => [n, b.toString("base64")]),
          [...(s.removedEntries ?? [])],
        ]) !== before
      )
        throw new Error("Mission changed while reading asset; retry");
      commitSession(s, copy);
      s.dirty = true;
      refresh(s);
      return result(data);
    },
  );
  server.registerTool(
    "dcs_miz_list_assets",
    {
      description:
        "List the media files in the open mission (audio, images, kneeboard pages, scripts) with their path, resource key and size. Files added or removed since the last save are included. Changes nothing.",
      inputSchema: z.object({ sessionId }).strict(),
      annotations: read,
    },
    async (a) => {
      return result({ assets: listAssets(requireSession(a.sessionId)) });
    },
  );
  server.registerTool(
    "dcs_miz_remove_asset",
    {
      description:
        "Remove one media file from the mission, along with its resource keys. Refuses known mission-table references unless force=true; opaque script references are not fully resolved; forcing leaves references requiring repair.",
      inputSchema: z.object({ sessionId, archivePath: z.string().min(1), force: z.boolean().default(false) }).strict(),
      annotations: { ...writes, destructiveHint: true },
    },
    async (a) => {
      const s = requireSession(a.sessionId),
        copy = copySession(s);
      const data = removeAsset(copy, a.archivePath, a.force);
      commitSession(s, copy);
      s.dirty = true;
      refresh(s);
      return result(data);
    },
  );
  server.registerTool(
    "dcs_miz_add_goal",
    {
      description:
        "Add a mission goal that awards a score to a side when its conditions are met. Conditions use only the existing oracle-backed compiler; existing goals/results are preserved. Distinct from an end_mission trigger. Format follows pydcs; runtime is mock-tested only.",
      inputSchema: z.object({ sessionId, goal: goalSchema }).strict(),
      annotations: writes,
    },
    async (a) => {
      const s = requireSession(a.sessionId);
      const data = addGoal(s.mission, a.goal);
      s.dirty = true;
      refresh(s);
      return result(data);
    },
  );
  server.registerTool(
    "dcs_miz_replace_trigger",
    {
      description:
        "Replace everything in an existing trigger (type, conditions and actions) while keeping its number. Compiles both trigrules and trig; does not shift other triggers. Opaque custom runtime data at that index is refused. Resource actions require existing embedded keys.",
      inputSchema: z.object({ sessionId, index: z.number().int().positive(), trigger: triggerSchema }).strict(),
      annotations: { ...writes, destructiveHint: true },
    },
    async (a) => {
      const s = requireSession(a.sessionId);
      checkActionResources(s, a.trigger.actions as ActionSpec[]);
      replaceTrigger(s.mission, s.dictionary, a.index, {
        ...a.trigger,
        actions: a.trigger.actions as ActionSpec[],
        conditions: a.trigger.conditions as ConditionSpec[],
      });
      s.dirty = true;
      refresh(s);
      return result({ index: a.index });
    },
  );
  server.registerTool(
    "dcs_miz_add_counter",
    {
      description:
        "Count events with a user flag: each time the conditions are met, the flag goes up. once increments once, change increments on false-to-true edges. No unsupported increment predicate is invented.",
      inputSchema: z
        .object({
          sessionId,
          flag: z.number().int().positive().max(2147483647),
          increment: z.number().int().min(-1000000).max(1000000),
          type: z.enum(["once", "change"]).default("change"),
          conditions: z.array(conditionSchema).min(1).max(50),
        })
        .strict(),
      annotations: writes,
    },
    async (a) => {
      const s = requireSession(a.sessionId),
        copy = copySession(s);
      const index = addTrigger(
        copy.mission,
        {
          type: a.type,
          comment: `Counter ${a.flag}`,
          conditions: a.conditions as ConditionSpec[],
          actions: [
            {
              kind: "do_script",
              text: `trigger.action.setUserFlag(${a.flag}, (tonumber(trigger.misc.getUserFlag(${a.flag})) or 0) + (${a.increment}))`,
            },
          ],
        },
        copy.dictionary,
      );
      commitSession(s, copy);
      s.dirty = true;
      refresh(s);
      return result({ triggerIndex: index, flag: a.flag });
    },
  );
  server.registerTool(
    "dcs_miz_direct_mission",
    {
      description:
        "Script the story of a mission: phases with conditions, branches, radio lines, subtitles and reinforcements. " +
        "Compile an event-driven cinematic director: actual conditions, branching dependencies and delays, radio dialogue/subtitles, optional existing audio keys, reinforcement actions, scripts, shot lists, timeline and short-form highlight suggestions. Templates are explicitly fictional; supplied procedure citations are unverified. Missing audio yields placeholders and subtitles, never fake radio playback. No TTS or AI subscription.",
      inputSchema: z.object({ sessionId, director: directorSchema }).strict(),
      annotations: writes,
    },
    async (a) => {
      const s = requireSession(a.sessionId);
      const report = directMission(s, a.director);
      s.dirty = true;
      refresh(s);
      return result({ report });
    },
  );
  server.registerTool(
    "dcs_scenario_validate",
    {
      description:
        "Check a scenario specification without creating anything: it is fully built into a throwaway mission, covering schema, countries, types, roles, targets, triggers, goals and final validation. Returns the normalized spec/report; retains no session. No external AI API. Spec shape: copy a working example from dcs_tool_catalogue guide=scenario topic=<name> (e.g. cas-a10c) and edit it.",
      inputSchema: z.object({ specification: scenarioSchema }).strict(),
      annotations: read,
      outputSchema: z.looseObject({
        valid: z.literal(true),
        report: z.looseObject({}),
        specification: z.looseObject({}).describe("Normalized specification with defaults filled in"),
      }),
    },
    async (a) => {
      const built = generateScenario(a.specification);
      closeSession(built.session.id);
      const data = { valid: true, report: built.report, specification: built.specification };
      // The caller already has the specification: when both do not fit, the text keeps the report whole.
      return buildResult(
        JSON.stringify(JSON.stringify(data).length > CHARACTER_LIMIT ? { valid: true, report: built.report } : data),
        data,
      );
    },
  );
  server.registerTool(
    "dcs_scenario_generate",
    {
      description:
        "Build a complete, editable mission from one structured specification; the same input and seed always give the same result. Start from an example: dcs_tool_catalogue guide=scenario topic=<name>. Supports air-to-air, counter-air, SEAD/DEAD, CAS/strike, zone/flag CSAR, convoy escort, naval strike and ship-linked starts. Explicit forces/supports, difficulty AI skills, actual duration limit, victory/failure goals and event-driven director. Embeds specification/report. No subscription; offline only.",
      inputSchema: z.object({ specification: scenarioSchema }).strict(),
      annotations: writes,
      outputSchema: z.looseObject({ sessionId: z.string().describe("Use with every dcs_miz_* tool"), report: z.looseObject({}) }),
    },
    async (a) => {
      const built = generateScenario(a.specification, { deferAtc: true });
      let atc;
      if (built.atcRequest) {
        atc = await writeFlightAtc(built.session, built.atcRequest.group, built.atcRequest.atc);
        built.session.dirty = true;
        refresh(built.session);
      }
      return result({
        sessionId: built.session.id,
        report: built.report,
        ...(atc ? { atc: { briefing: atc.briefing, notes: atc.notes, triggers: atc.triggers } } : {}),
      });
    },
  );
  server.registerTool(
    "dcs_campaign_generate",
    {
      description:
        "Build a set of linked missions, with rules for which one follows a win or a loss. Save each session with save_as. Does not claim to write a DCS .cmp or automatic cross-mission persistence. All stages roll back if any fails.",
      inputSchema: z.object({ campaign: campaignSchema }).strict(),
      annotations: writes,
      outputSchema: z.looseObject({
        name: z.string(),
        stages: z.array(z.looseObject({ name: z.string(), sessionId: z.string() })),
        transitions: z.array(z.looseObject({})),
      }),
    },
    async (a) => {
      const built = generateCampaign(a.campaign);
      return result({
        name: built.name,
        stages: built.stages.map((s) => ({ name: s.report.name, sessionId: s.session.id, report: s.report })),
        transitions: built.transitions,
        limitation: built.limitation,
      });
    },
  );
}
