import type { McpServer } from "@modelcontextprotocol/server";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { speechAvailable, synthesizeSpeech } from "../audio/speech.js";
import { openGround } from "../dcs/ground-scan.js";
import { liveUnfit, liveWater } from "../terrain/providers.js";
import { findGround, flownMissions, groundTester, learnGround } from "../dcs/known-ground.js";
import { installInfo } from "../dcs/install-info.js";
import { flyableTypes } from "../dcs/mods.js";
import { missionOutputPath } from "../mission-output.js";
import { buildMission, WEATHER, type WeatherKind } from "../miz/build-mission.js";
import { AREA_SIZES } from "../miz/defended-area.js";
import { MISSION_KINDS, planMission, START_KINDS, type World } from "../miz/mission-choices.js";
import { unfinished } from "../miz/next-steps.js";
import { latLonToXY } from "../miz/projection.js";
import { addRandomEvent, randomEventSchema } from "../miz/reactive.js";
import { addResource } from "../miz/resources.js";
import { refresh, requireSession, saveSessionAs, type MissionSession } from "../miz/sessions.js";
import { validateMission } from "../miz/validator.js";
import { buildResult } from "./format.js";
import { positionFields } from "./position.js";

/** Windows' own voices only: a paid voice service is never used unasked. */
async function speakOffline(session: MissionSession, id: string, text: string): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "dcs-line-"));
  try {
    const file = path.join(folder, `${id}.ogg`);
    await synthesizeSpeech({ text, provider: "windows" }, file, { radioEffect: true });
    return addResource(session, `mission_${id}.ogg`, await readFile(file)).key;
  } finally { await rm(folder, { recursive: true, force: true }); }
}

/** The title as a file name that is still free. */
async function freePath(title: string): Promise<string> {
  const base = title.replace(/[^\p{L}\p{N} _-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Mission";
  for (let n = 1; ; n++) {
    const file = await missionOutputPath(`${base}${n > 1 ? ` ${n}` : ""}.miz`);
    if (!existsSync(file)) return file;
  }
}

export function registerBuildMissionTools(server: McpServer): void {
  server.registerTool(
    "dcs_miz_build_mission",
    {
      title: "Build a whole mission",
      description:
        "Build a complete, ready-to-fly mission in one call from as little as nothing: it picks everything you leave out and saves the file. " +
        "Use it whenever the user asks for a mission; pass only what they said and do not ask about the rest.\n\n" +
        "It places the player's flight with weapons, targets, air defence, friendly and enemy forces, AWACS and other flights, the route out and home with a landing, weather, events, win and lose conditions, messages, " +
        "a briefing with a map picture, radio presets and parked aircraft. Aircraft, map, kind of mission and start come from what the user flies on this PC; places come from real missions. " +
        "Two calls give two different missions. The first call may take up to 40 seconds while it reads the missions on this PC.\n\n" +
        "Afterwards tell the user where the file is and list `choices` in one or two sentences so they can correct any. Change details with the other dcs_miz_* tools on the returned sessionId and save again, or call this again with more arguments. " +
        "For carriers, FARP starts, troop transport or a story with several phases, use the single tools or dcs_scenario_generate.\n\n" +
        "Returns JSON: { sessionId, saved, outPath, title, choices: [{ what, value, why }], player, objectives, frequencies, unfinished, notes, validation }. Offline only, not flown in DCS.",
      inputSchema: z
        .object({
          kind: z.enum(MISSION_KINDS).optional().describe("CAP = fight aircraft, CAS = attack troops, strike = destroy ground targets, SEAD = destroy air defence. Default: what the user flies most"),
          aircraft: z.string().min(1).optional().describe("Player aircraft type id (dcs_list_unit_types). Default: what the user flies most"),
          map: z.string().min(1).optional().describe("Default: the map the user flies most. Needed with a position in lat/lon or x/y"),
          airfield: z.union([z.string().min(1), z.number().int()]).optional().describe("Home airfield, name or id"),
          targetAirfield: z.union([z.string().min(1), z.number().int()]).optional().describe("Put the target area near this airfield"),
          x: positionFields.x.describe("Target area, DCS x (metres north), with y; instead of lat/lon or targetAirfield"),
          y: positionFields.y,
          lat: positionFields.lat,
          lon: positionFields.lon,
          size: z.enum(AREA_SIZES).default("medium").describe("How many forces and flights: small, usual or large compared with real missions"),
          players: z.number().int().min(1).max(4).default(1).describe("People who fly; 2 or more makes Client seats for multiplayer"),
          start: z.enum(START_KINDS).optional().describe("hot = engines running on the ramp, cold = engines off, runway, air. Default: the user's usual ground start"),
          startTime: z.number().int().min(0).max(86399).optional().describe("Seconds after midnight, local. Default: the hour the user usually flies"),
          date: z.object({ year: z.number().int().min(1900).max(2100), month: z.number().int().min(1).max(12), day: z.number().int().min(1).max(31) }).strict().optional().describe("Mission date"),
          weather: z.enum(Object.keys(WEATHER) as [WeatherKind, ...WeatherKind[]]).optional().describe("Default: scattered clouds, light wind"),
          side: z.enum(["blue", "red"]).optional().describe("The player's side"),
          country: z.string().min(1).optional().describe("The player's country"),
          enemyCountry: z.string().min(1).optional().describe("Default: the usual opponent on this map"),
          friendlyTypes: z.array(z.string().min(1)).min(1).max(8).optional().describe("Types for the other friendly aircraft, e.g. for an earlier decade"),
          enemyTypes: z.array(z.string().min(1)).min(1).max(8).optional().describe("Enemy fighter types"),
          sites: z.array(z.string().min(1)).min(1).max(10).optional().describe("SAM site ids to choose from (dcs_list_site_templates)"),
          title: z.string().min(1).max(80).optional().describe("Mission title and file name"),
          voice: z.boolean().default(true).describe("Speak the messages with a Windows voice when that is possible; false = text only"),
          save: z.boolean().default(true).describe("Save a new .miz in the mission output folder; false = only keep the session, to change it first"),
        })
        .strict(),
      outputSchema: z.looseObject({ sessionId: z.string(), saved: z.boolean(), outPath: z.string().optional(), choices: z.array(z.object({ what: z.string(), value: z.string(), why: z.string() })), notes: z.array(z.string()) }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (a) => {
      const placed = [a.x, a.y, a.lat, a.lon].some((value) => value !== undefined);
      if (placed && !a.map) throw new Error("Give the map too: a position means nothing without it.");
      if (placed && a.targetAirfield !== undefined) throw new Error("Give the target as a position or as targetAirfield, not both.");
      if (placed && !(a.x !== undefined && a.y !== undefined && a.lat === undefined && a.lon === undefined) && !(a.lat !== undefined && a.lon !== undefined && a.x === undefined && a.y === undefined))
        throw new Error("Give the target as x and y, or as lat and lon.");
      const target = !placed ? undefined : a.x !== undefined ? { x: a.x, y: a.y! } : latLonToXY(a.map!, a.lat!, a.lon!);
      const { left } = await learnGround();
      const pick = (n: number) => Math.floor(Math.random() * n);
      const world: World = {
        flights: flownMissions(), flyable: flyableTypes(), pick,
        maps: [...new Set(installInfo().theatres.flatMap((map) => map.bundledKey ?? map.id ?? []))],
        ground: (theatre) => {
          const known = groundTester(theatre);
          return known && { find: (query) => findGround(theatre, query), known: (x, y, within) => known({ x, y }, within) };
        },
      };
      const plan = planMission({ kind: a.kind, aircraft: a.aircraft, map: a.map, side: a.side, country: a.country, enemyCountry: a.enemyCountry, airfield: a.airfield, target, targetAirfield: a.targetAirfield,
        start: a.start, startTime: a.startTime, size: a.size, players: a.players }, world);
      if (plan.ground) Object.assign(plan.ground, { water: await liveWater(plan.theatre), unfit: await liveUnfit(plan.theatre), ...openGround(plan.theatre) });
      const voice = a.voice ? await speechAvailable("windows") : undefined;
      const built = await buildMission(plan, { size: a.size, title: a.title, weather: a.weather, date: a.date, players: a.players, sites: a.sites, friendlyTypes: a.friendlyTypes, enemyTypes: a.enemyTypes,
        mayMoveMetres: plan.category === "helicopter" ? 15_000 : 30_000, pick, speak: voice?.ok ? speakOffline : undefined });
      const { session, notes } = built;
      if (voice && !voice.ok) notes.push(`Messages are text only: ${voice.reason}.`);
      if (left) notes.push(`${left} mission files are not read yet; more of them give more places to choose from.`);
      const validation = validateMission(session.document, session.mission), gaps = unfinished(session, { thin: false, unwanted: a.voice ? [] : ["triggerSounds"] });
      const outPath = a.save && validation.ok ? (await saveSessionAs(session, await freePath(built.title))).outPath : undefined;
      const { title, choices, player, objectives, frequencies } = built;
      const text = [
        outPath ? `Saved ${outPath}` : validation.ok ? `Built, not saved. Session ${session.id}.` : `Not saved: ${validation.errors.length} validation error(s).`,
        `${title}: ${player.type} on ${plan.theatre}.`, "Chosen for you:", ...choices.map(({ what, value, why }) => `- ${what}: ${value} (${why})`),
        "Objectives:", ...objectives.map((line) => `- ${line}`), ...(gaps.length ? gaps : []), ...notes,
      ].join("\n");
      return buildResult(text, { sessionId: session.id, saved: Boolean(outPath), ...(outPath ? { outPath } : {}), title, map: plan.theatre, kind: plan.kind, choices, player, objectives, frequencies, unfinished: gaps, notes,
        validation: { ok: validation.ok, errors: validation.errors, warnings: validation.warnings.length } });
    },
  );

  server.registerTool(
    "dcs_miz_add_random_event",
    {
      title: "Add a random event",
      description:
        "Make exactly one of several things happen, so the mission is different each time. The draw is made at mission start; what was drawn happens when the trigger comes true.\n\n" +
        "Example: outcomes [{activate: [\"Raid North\"]}, {activate: [\"Raid South\"]}, {}] with trigger {on: group_in_zone, zone, group}: fighters from the north, from the south, or none. " +
        "Groups must be late-activated and may appear in one outcome only. For a single thing with a chance, use dcs_miz_add_reactive_spawn with chancePercent.\n\n" +
        "Returns JSON: { label, flag, outcomes, triggers }. Offline only, not flown in DCS.",
      inputSchema: z.object({ sessionId: z.string().min(1).describe("Session id from dcs_miz_new or dcs_miz_open"), ...randomEventSchema.shape }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ sessionId, ...spec }) => {
      const session = requireSession(sessionId), data = addRandomEvent(session.mission, spec, session.dictionary);
      session.dirty = true;
      refresh(session);
      return buildResult(`One of ${data.outcomes} outcomes will happen (${data.label}).`, data);
    },
  );
}
