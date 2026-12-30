import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { findGround, groundTester, learnGround, type GroundQuery } from "../dcs/known-ground.js";
import { aiBehaviourSchema, setAiBehaviour } from "../miz/ai-behaviour.js";
import { buildAirPicture } from "../miz/air-picture.js";
import { openGround } from "../dcs/ground-scan.js";
import { liveUnfit, liveWater } from "../terrain/providers.js";
import { AREA_SIZES, buildAreaWhereItFits, buildDry } from "../miz/defended-area.js";
import { allGroups } from "../miz/lookup.js";
import { luaArray } from "../miz/lua.js";
import { missionFeatures } from "../miz/mission-features.js";
import { usualAmounts } from "../miz/next-steps.js";
import { refresh, requireSession } from "../miz/sessions.js";
import { buildResult } from "./format.js";
import { positionFields, resolvePosition } from "./position.js";

const sessionId = z.string().min(1).describe("Session id from dcs_miz_new or dcs_miz_open");
const writes = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

/** Tools that fill the battlefield and decide how the AI on it behaves. */
export function registerBattlefieldTools(server: McpServer): void {
  server.registerTool(
    "dcs_miz_add_defended_area",
    {
      title: "Build a defended area",
      description:
        "Build a whole defended area in one call: targets, air defence, reserves and friendly ground forces, in realistic numbers and on good ground. " +
        "You choose only the size.\n\n" +
        "Use it for the ground war of any strike, CAS or SEAD mission instead of placing groups one by one. Create the player's flight first (that decides the amounts and the friendly side; a player's strike flight needs no target yet). Building a whole new mission? dcs_miz_build_mission does all of this. " +
        "small / medium / large = the lower quarter, the middle and the upper quarter of real missions of the same kind. Every unit is put where a mission made in the Mission Editor has a vehicle, and with DCS running a mission on this map also checked to be on land; if there is too little such ground, the area moves up to mayMoveKm, and if that is not enough fewer groups are built; `notes` says so. The first call may read the missions on this PC (up to 40 seconds).\n\n" +
        "events=true (default): one SAM site keeps its radar off and holds fire until an attacking aircraft comes near, a third of the guns and launchers are there only half of the time, and reserves arrive after a target is destroyed.\n\n" +
        "Returns JSON: { centre, radiusMetres, zone?, counts, groups: [{ name, role, x, y, units, state }], notes }. Atomic. Offline only, not flown in DCS.",
      inputSchema: z
        .object({
          sessionId,
          name: z.string().min(1).max(40).describe("Start of every group name, e.g. the place"),
          side: z.enum(["red", "blue"]).describe("Side that holds the area"),
          country: z.string().min(1).describe("Country of the defenders, on that side"),
          ...positionFields,
          size: z.enum(AREA_SIZES).default("medium").describe("How much of everything, and how wide: 8, 12 or 18 km around the point"),
          mayMoveKm: z.number().min(0).max(150).default(30).describe("How far the area may move when the point has too little known ground; 0 = never"),
          friendlies: z.boolean().default(true).describe("Also place ground forces of the attacking side in front of the area"),
          friendlyCountry: z.string().min(1).optional().describe("Their country; default: the country of the first flight or unit on the other side"),
          sites: z.array(z.string().min(1)).min(1).max(10).optional().describe("SAM site ids to choose from (dcs_list_site_templates), e.g. for an earlier decade"),
          events: z.boolean().default(true).describe("Forces that wake up, arrive later or are there only sometimes; set false if Skynet will run the SAMs"),
        })
        .strict(),
      outputSchema: z.looseObject({ counts: z.record(z.string(), z.number()), groups: z.array(z.looseObject({ name: z.string() })), notes: z.array(z.string()) }),
      annotations: writes,
    },
    async (a) => {
      const session = requireSession(a.sessionId), at = resolvePosition(session, a), theatre = session.document.theatre;
      const { left } = await learnGround();
      const known = groundTester(theatre);
      if (!known) throw new Error(`No mission read so far has ground units on ${theatre}${left ? "; call again to read the remaining files" : ""}. Place groups with dcs_miz_add_ground_group and check them with dcs_check_terrain while DCS runs.`);
      const others = [...allGroups(session.mission)].filter(({ side }) => side === (a.side === "red" ? "blue" : "red"));
      const flown = others.find(({ group }) => luaArray(group.units).some((unit) => unit.skill === "Player" || unit.skill === "Client"));
      const friendlyCountry = a.friendlyCountry ?? (flown ?? others[0])?.country.name;
      const { name, side, country, size, sites, events } = a;
      const usual = usualAmounts(missionFeatures(session.mission)), before = session.mission;
      const ground = { find: (query: GroundQuery) => findGround(theatre, query), known: (x: number, y: number, within?: number) => known({ x, y }, within), water: await liveWater(theatre), unfit: await liveUnfit(theatre), ...openGround(theatre) };
      const { made: area, note } = await buildDry(before, ground, (mission, dry) => buildAreaWhereItFits(
        mission,
        { name, side, country, size, sites, events, ...at, friendlyCountry: a.friendlies && friendlyCountry ? String(friendlyCountry) : undefined },
        usual,
        dry,
        a.mayMoveKm * 1000,
      ));
      if (note) area.notes.push(note);
      if (a.friendlies && !friendlyCountry) area.notes.unshift("No friendly forces: the other side has nothing yet. Create the player's flight first, or give friendlyCountry.");
      if (left) area.notes.unshift(`${left} mission files are not read yet; reading them (dcs_find_ground_spots) gives more ground to choose from.`);
      session.dirty = true;
      refresh(session);
      const text = [...area.groups.map((g) => `- ${g.name}: ${g.units} unit(s) at x=${g.x}, y=${g.y}, ${g.state}`), ...area.notes].join("\n");
      return buildResult(text, area);
    },
  );

  server.registerTool(
    "dcs_miz_add_air_picture",
    {
      title: "Add the other aircraft",
      description:
        "Add the other aircraft around the player in one call: AWACS, friendly fighters and attack flights, and enemy fighters, in realistic numbers. " +
        "You choose only the size.\n\n" +
        "Call it after the player's flight and the enemy ground forces exist: SEAD and CAS flights get those as targets. It fills up to what real missions of the same kind have, so flights already in the mission count. " +
        "Heights, speeds and tracks are the usual ones of real missions; flights are armed, and attack flights land at the player's airfield. " +
        "Leave the position out: it uses the middle of the enemy ground forces. events=true (default): about two in five enemy fighter groups come up only when the player gets close, every second of those only half of the time.\n\n" +
        "Returns JSON: { zone?, counts, flights: [{ name, role, type, count, side, loadout?, frequencyMHz?, state }], notes }. Put the AWACS and tanker frequencies in the briefing. Atomic. Offline only, not flown in DCS.",
      inputSchema: z
        .object({
          sessionId,
          name: z.string().min(1).max(40).default("Air").describe("Start of every group name"),
          ...positionFields,
          x: positionFields.x.describe("DCS x (north) of the fighting, not of the player. Leave the position out to use the middle of the enemy's ground forces"),
          size: z.enum(AREA_SIZES).default("medium").describe("How many flights: the lower quarter, the middle or the upper quarter of real missions"),
          enemies: z.boolean().optional().describe("Enemy aircraft; default: when most missions of this kind have them"),
          enemyCountry: z.string().min(1).optional().describe("Default: the country of the first enemy group"),
          friendlyCountry: z.string().min(1).optional().describe("Default: the player's country"),
          friendlyTypes: z.array(z.string().min(1)).min(1).max(8).optional().describe("Aircraft type ids to use instead, e.g. for an earlier decade"),
          enemyTypes: z.array(z.string().min(1)).min(1).max(8).optional().describe("The same for the enemy"),
          awacs: z.boolean().optional().describe("Default: when 40% of missions of this kind have one"),
          tanker: z.boolean().optional().describe("Default: when 40% of missions of this kind have one"),
          events: z.boolean().default(true).describe("Some enemy fighters come up later instead of flying from the start"),
        })
        .strict(),
      outputSchema: z.looseObject({ counts: z.record(z.string(), z.number()), flights: z.array(z.looseObject({ name: z.string() })), notes: z.array(z.string()) }),
      annotations: writes,
    },
    async (a) => {
      const session = requireSession(a.sessionId), found = missionFeatures(session.mission), amounts = usualAmounts(found);
      const groups = [...allGroups(session.mission)], mine = found.player?.side;
      const player = groups.find(({ group }) => luaArray(group.units).some((unit) => unit.skill === "Player" || unit.skill === "Client"));
      const foes = groups.filter(({ side }) => mine && side === (mine === "red" ? "blue" : "red"));
      const enemyCountry = a.enemyCountry ?? foes[0]?.country.name;
      const given = a.x !== undefined || a.lat !== undefined, targets = foes.filter(({ category }) => category === "vehicle" || category === "ship");
      if (!given && !targets.length) throw new Error("Give the area of the fighting as x/y or lat/lon: there are no enemy ground forces or ships yet to take it from.");
      // The enemy group nearest to all the others: the middle of the fighting, whatever stands far off.
      const middle = (values: number[]) => [...values].sort((p, q) => p - q)[Math.floor(values.length / 2)];
      const at = given ? resolvePosition(session, a) : { x: middle(targets.map(({ group }) => Number(group.x))), y: middle(targets.map(({ group }) => Number(group.y))) };
      const enemies = a.enemies ?? (a.enemyCountry !== undefined || amounts.enemyAir.share >= 0.4);
      const air = buildAirPicture(
        session.mission,
        { name: a.name, ...at, size: a.size, friendlyCountry: a.friendlyCountry ?? String(player?.country.name), enemyCountry: enemies && enemyCountry ? String(enemyCountry) : undefined,
          friendlyTypes: a.friendlyTypes, enemyTypes: a.enemyTypes, awacs: a.awacs, tanker: a.tanker, events: a.events },
        found,
        amounts,
      );
      if (enemies && !enemyCountry) air.notes.unshift("No enemy aircraft: the other side has nothing yet. Give enemyCountry.");
      session.dirty = true;
      refresh(session);
      const text = [...air.flights.map((f) => `- ${f.name}: ${f.count}x ${f.type} (${f.side})${f.frequencyMHz ? `, ${f.frequencyMHz} MHz` : ""}, ${f.state}`), ...air.notes].join("\n");
      return buildResult(text, air);
    },
  );

  server.registerTool(
    "dcs_miz_set_ai_behaviour",
    {
      title: "Set how an AI group behaves",
      description:
        "Decide when an AI group may shoot, how it reacts to threats, and whether its radar is on, from the start and after an event. " +
        "Works for aircraft, vehicles, SAM sites and ships.\n\n" +
        "atStart sets it from the beginning. later changes it once something happens (a side, group or unit enters a zone; a group or unit is destroyed or damaged; a flag; a time). " +
        "SAM ambush: atStart {roe: hold_fire, alarmState: green}, later {when: {on: coalition_in_zone, zone, coalition: blue, unitType: AIRPLANE}, change: {roe: weapons_free, alarmState: red}}. " +
        "Escort that may fire only when attacked: atStart {roe: return_fire}.\n\n" +
        "Values are those the Mission Editor offers. A change is stored in the group and set off by the editor's AI TASK PUSH action, as real missions do it. " +
        "Do not use it on SAMs run by Skynet (dcs_miz_configure_iads), which switches them itself. Offline only, not flown in DCS.\n\nReturns JSON: { group, triggers, taskNumbers }.",
      inputSchema: z.object({ sessionId, ...aiBehaviourSchema.shape }).strict(),
      annotations: writes,
    },
    async ({ sessionId: id, ...spec }) => {
      const session = requireSession(id), data = setAiBehaviour(session.mission, spec, session.dictionary);
      session.dirty = true;
      refresh(session);
      return buildResult(`Behaviour set for ${data.group}.`, data);
    },
  );
}
