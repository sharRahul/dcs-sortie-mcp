/**
 * What a mission contains, as counts. scripts/dev/sweep-mission-build.ts runs this over existing
 * missions and next-steps.ts over the mission being made, so both are measured the same way.
 */
import { findUnitType } from "../data/reference.js";
import { asTable, luaArray, type LuaTable, type LuaValue } from "./lua.js";
import { allGroups } from "./lookup.js";

export interface MissionFeatures {
  /** The first group with a Player or Client unit; undefined = nobody can fly this. */
  player?: { side: string; category: string; type: string; task: string; start: string };
  /** Number of things of each kind; a kind that is absent is 0. */
  counts: Record<FeatureId, number>;
}

export const FEATURES = [
  "playerSlots", "playerPayload", "playerWaypoints", "playerLanding", "playerRadioPresets", "waypointTasks",
  "awacs", "tanker", "friendlyAir", "friendlyGround", "enemyAir", "enemyGround", "enemyAirDefence", "ships",
  "statics", "farps", "lateActivated", "spawnChance",
  "zones", "triggers", "triggerMessages", "triggerSounds", "radioMenu", "flags", "activations", "randomness", "scripts", "endMission", "goals",
  "description", "sideTask", "briefingPictures", "kneeboards", "sounds", "drawings",
  "wind", "clouds", "forcedOptions",
] as const;
export type FeatureId = (typeof FEATURES)[number];

/** Missions are compared with missions of the same kind, told apart by what the player flies and is tasked with. */
export function missionKind({ category, task }: { category: string; task: string }): "helicopter" | "air-to-air" | "strike" | "other" {
  if (category === "helicopter") return "helicopter";
  if (["CAP", "Intercept", "Fighter Sweep", "Escort"].includes(task)) return "air-to-air";
  return ["CAS", "Ground Attack", "Pinpoint Strike", "Runway Attack", "Antiship Strike", "AFAC", "SEAD"].includes(task) ? "strike" : "other";
}

const text = (value: LuaValue | undefined, dictionary: LuaTable): string =>
  String((typeof value === "string" && dictionary[value] !== undefined ? dictionary[value] : value) ?? "").trim();
const isPlayer = (unit: LuaTable) => unit.skill === "Player" || unit.skill === "Client";

export function missionFeatures(mission: LuaTable, dictionary: LuaTable = {}, entries: string[] = []): MissionFeatures {
  const counts = Object.fromEntries(FEATURES.map((id) => [id, 0])) as Record<FeatureId, number>;
  const add = (id: FeatureId, n: number | boolean | undefined | null) => { counts[id] += Number(n ?? 0) || 0; };
  const groups = [...allGroups(mission)];
  const mine = groups.find(({ group }) => luaArray(group.units).some(isPlayer));
  const routeOf = (group: LuaTable) => luaArray(asTable(group.route)?.points);
  const player = mine && {
    side: mine.side, category: mine.category, task: String(mine.group.task ?? ""),
    type: String(luaArray(mine.group.units).find(isPlayer)?.type ?? ""), start: String(routeOf(mine.group)[0]?.type ?? ""),
  };

  // Until there is a player, blue counts as the player's side: that is who flies most missions.
  for (const { side, category, group } of groups) {
    const units = luaArray(group.units), friendly = side === (player?.side ?? "blue"), points = routeOf(group);
    const flown = units.some(isPlayer), flying = category === "plane" || category === "helicopter";
    if (category === "static") {
      add("statics", units.length);
      add("farps", units.filter((unit) => unit.category === "Heliports").length);
      continue;
    }
    add("lateActivated", group.lateActivation === true);
    add("spawnChance", typeof group.probability === "number" && group.probability < 1);
    if (flying) add("waypointTasks", points.reduce((n, point) => n + luaArray(asTable(asTable(point.task)?.params)?.tasks).length, 0));
    if (flown) {
      add("playerSlots", units.filter(isPlayer).length);
      add("playerPayload", units.some((unit) => Object.keys(asTable(asTable(unit.payload)?.pylons) ?? {}).length));
      add("playerWaypoints", Math.max(0, points.length - 1));
      add("playerLanding", points.some((point) => point.type === "Land"));
      add("playerRadioPresets", units.some((unit) => asTable(unit.Radio)));
    } else if (flying) {
      if (friendly && group.task === "AWACS") add("awacs", 1);
      else if (friendly && group.task === "Refueling") add("tanker", 1);
      else add(friendly ? "friendlyAir" : "enemyAir", 1);
    } else if (category === "ship") add("ships", 1);
    else if (category === "vehicle") {
      // A column with its own flak is both; a missile site's trucks do not make it ground forces.
      const kinds = units.map((unit) => (findUnitType(String(unit.type))?.entry as { group?: string } | undefined)?.group);
      const defends = kinds.includes("AirDefence");
      if (friendly) add("friendlyGround", 1);
      else {
        add("enemyAirDefence", defends);
        add("enemyGround", !defends || kinds.some((kind) => kind !== "AirDefence" && kind !== "Unarmed" && kind !== undefined));
      }
    }
  }

  const triggers = luaArray(mission.trigrules);
  add("zones", luaArray(asTable(mission.triggers)?.zones).length);
  add("triggers", triggers.length);
  for (const trigger of triggers) {
    for (const { predicate } of luaArray(trigger.rules)) add("randomness", predicate === "c_random_less");
    for (const { predicate } of luaArray(trigger.actions)) {
      const name = String(predicate);
      add("triggerMessages", name.startsWith("a_out_text"));
      add("triggerSounds", name.startsWith("a_out_sound") || name === "a_radio_transmission");
      add("radioMenu", name.startsWith("a_add_radio_item"));
      add("flags", /^a_(set|clear|inc|dec)\w*_flag|^a_set_flag/.test(name));
      add("activations", /^a_(activate|deactivate|set_ai|ai_task|aircraft)/.test(name));
      add("scripts", name.startsWith("a_do_script"));
      add("endMission", name === "a_end_mission");
    }
  }
  add("goals", Object.keys(asTable(mission.goals) ?? {}).length);
  add("description", text(mission.descriptionText, dictionary) !== "");
  add("sideTask", text(player?.side === "red" ? mission.descriptionRedTask : mission.descriptionBlueTask, dictionary) !== "");
  for (const field of ["pictureFileNameB", "pictureFileNameR", "pictureFileNameN"]) add("briefingPictures", Object.keys(asTable(mission[field]) ?? {}).length);
  add("kneeboards", entries.filter((entry) => /^KNEEBOARD\/.+\.(png|jpe?g)$/i.test(entry)).length);
  add("sounds", entries.filter((entry) => /\.(ogg|wav)$/i.test(entry)).length);
  for (const layer of luaArray(asTable(mission.drawings)?.layers)) add("drawings", luaArray(layer.objects).length);
  const weather = asTable(mission.weather), clouds = asTable(weather?.clouds);
  add("wind", Object.values(asTable(weather?.wind) ?? {}).some((level) => Number(asTable(level)?.speed) > 0));
  add("clouds", Boolean(clouds?.preset) || Number(clouds?.density) > 0);
  add("forcedOptions", Object.keys(asTable(mission.forcedOptions) ?? {}).length);
  return { player, counts };
}
