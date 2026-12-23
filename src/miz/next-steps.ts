/**
 * What a mission still lacks and which tools add it, in build order. The order follows what depends on
 * what, and agrees with how editor-saved missions were built (data/mission-patterns.json, "order").
 */
import { readFileSync } from "node:fs";
import { packagePath } from "../paths.js";
import { checkGround } from "../dcs/known-ground.js";
import { aiProblems } from "./ai-behaviour.js";
import { listAssets } from "./assets.js";
import { missionFeatures, missionKind, type FeatureId, type MissionFeatures } from "./mission-features.js";
import { allGroups } from "./lookup.js";
import type { MissionSession } from "./sessions.js";

interface Step {
  /** Plain words, read by people too. */
  add: string;
  /** Any one of these present = done. */
  features: FeatureId[];
  tools: string[];
  /** Without it the mission is not playable, however many missions leave it out. */
  must?: true;
  /** What is counted, when the amount matters and not only whether it is there. */
  unit?: string;
}
export interface Stage { id: string; title: string; toolsets: string[]; steps: Step[] }

export const STAGES: Stage[] = [
  { id: "plan", title: "Plan and look things up", toolsets: ["discovery", "reference-data", "production", "campaign"], steps: [] },
  { id: "setting", title: "Mission setting", toolsets: ["mission-session", "mission-settings"], steps: [
    { add: "wind", features: ["wind"], tools: ["dcs_miz_set_weather"] },
    { add: "clouds", features: ["clouds"], tools: ["dcs_list_cloud_presets", "dcs_miz_set_cloud_preset"] },
    { add: "enforced difficulty options (labels, map view)", features: ["forcedOptions"], tools: ["dcs_miz_set_mission_options"] },
  ] },
  { id: "flight", title: "Ships, FARPs and the player's flight", toolsets: ["terrain-placement", "force-placement"], steps: [
    { add: "ships", features: ["ships"], tools: ["dcs_miz_add_naval_group", "dcs_carrier_compatibility"] },
    { add: "a FARP", features: ["farps"], tools: ["dcs_miz_add_farp"] },
    { add: "a flight for the player", features: ["playerSlots"], must: true, tools: ["dcs_list_unit_types", "dcs_list_flight_roles", "dcs_miz_create_flight"] },
  ] },
  { id: "forces", title: "Targets, threats and ground forces", toolsets: ["terrain-placement", "force-placement"], steps: [
    { add: "something to fight or find", features: ["enemyAir", "enemyGround", "enemyAirDefence", "ships"], must: true, tools: ["dcs_miz_add_defended_area", "dcs_miz_add_target_area", "dcs_miz_add_ground_group", "dcs_miz_create_flight"] },
    { add: "enemy air defence", features: ["enemyAirDefence"], unit: "groups", tools: ["dcs_miz_add_defended_area", "dcs_find_ground_spots", "dcs_list_site_templates", "dcs_miz_add_ground_group", "dcs_miz_configure_iads"] },
    { add: "enemy ground forces", features: ["enemyGround"], unit: "groups", tools: ["dcs_miz_add_defended_area", "dcs_find_ground_spots", "dcs_miz_add_ground_group", "dcs_miz_create_ground_plan"] },
    { add: "friendly ground forces", features: ["friendlyGround"], unit: "groups", tools: ["dcs_miz_add_defended_area", "dcs_find_ground_spots", "dcs_miz_create_ground_plan", "dcs_miz_add_ground_group"] },
  ] },
  { id: "scenery", title: "Scenery", toolsets: ["site-scenery"], steps: [
    { add: "parked aircraft, equipment and buildings", features: ["statics"], unit: "objects", tools: ["dcs_miz_populate_airfield", "dcs_miz_add_target_area", "dcs_miz_add_static"] },
  ] },
  { id: "equip", title: "Loadout and route", toolsets: ["flight-equipment", "logistics", "routes-tasks"], steps: [
    { add: "weapons or stores on the player's aircraft", features: ["playerPayload"], must: true, tools: ["dcs_list_loadouts", "dcs_miz_apply_loadout", "dcs_miz_fuel_report"] },
    { add: "a route for the player", features: ["playerWaypoints"], unit: "waypoints", must: true, tools: ["dcs_miz_set_route", "dcs_miz_add_waypoint"] },
    { add: "a landing at the end of the player's route", features: ["playerLanding"], tools: ["dcs_miz_add_airfield_landing", "dcs_miz_add_carrier_recovery"] },
  ] },
  { id: "support", title: "Other flights", toolsets: ["force-placement", "routes-tasks"], steps: [
    { add: "enemy aircraft", features: ["enemyAir"], unit: "groups", tools: ["dcs_miz_add_air_picture", "dcs_miz_create_flight", "dcs_miz_add_reactive_spawn"] },
    { add: "friendly flights (escort, strike, CAP)", features: ["friendlyAir"], unit: "groups", tools: ["dcs_miz_add_air_picture", "dcs_miz_create_flight", "dcs_miz_clone_group"] },
    { add: "an AWACS", features: ["awacs"], tools: ["dcs_miz_add_air_picture", "dcs_miz_create_flight", "dcs_miz_add_waypoint_task"] },
    { add: "a tanker", features: ["tanker"], tools: ["dcs_miz_add_air_picture", "dcs_miz_create_flight", "dcs_miz_add_waypoint_task"] },
  ] },
  { id: "logic", title: "Events and how it ends", toolsets: ["mission-scripting", "routes-tasks"], steps: [
    { add: "trigger zones", features: ["zones"], unit: "zones", tools: ["dcs_miz_add_trigger_zone", "dcs_miz_add_quad_zone"] },
    { add: "events that react to the player", features: ["triggers"], unit: "triggers", tools: ["dcs_miz_trigger_capabilities", "dcs_miz_add_trigger", "dcs_miz_direct_mission"] },
    { add: "forces that appear or wake up later", features: ["activations", "lateActivated"], tools: ["dcs_miz_add_defended_area", "dcs_miz_add_reactive_spawn", "dcs_miz_set_ai_behaviour", "dcs_miz_add_unit_activation"] },
    { add: "something that differs each time", features: ["randomness", "spawnChance"], tools: ["dcs_miz_add_random_event", "dcs_miz_add_trigger"] },
    { add: "a way to win or lose", features: ["goals", "endMission"], must: true, tools: ["dcs_miz_add_goal", "dcs_miz_add_trigger"] },
  ] },
  { id: "comms", title: "Radio and voices", toolsets: ["voice-comms"], steps: [
    { add: "radio presets for the player", features: ["playerRadioPresets"], tools: ["dcs_airfield_radio", "dcs_list_radios", "dcs_miz_set_radio_presets"] },
    { add: "messages during the flight", features: ["triggerMessages"], tools: ["dcs_miz_add_trigger"] },
    { add: "spoken radio calls or sounds", features: ["triggerSounds"], tools: ["dcs_miz_configure_flight", "dcs_audio_convert", "dcs_miz_add_trigger"] },
  ] },
  { id: "briefing", title: "Briefing", toolsets: ["presentation"], steps: [
    { add: "a briefing text", features: ["description", "sideTask"], must: true, tools: ["dcs_miz_set_briefing"] },
    { add: "the task for the player's side", features: ["sideTask"], tools: ["dcs_miz_configure_mission"] },
    { add: "a briefing picture", features: ["briefingPictures"], tools: ["dcs_miz_embed_asset"] },
    { add: "map drawings", features: ["drawings"], tools: ["dcs_miz_add_drawing", "dcs_miz_add_threat_ring"] },
    { add: "kneeboard pages", features: ["kneeboards"], tools: ["dcs_miz_embed_asset"] },
  ] },
  { id: "check", title: "Check and save", toolsets: ["validation", "inspect-edit", "mission-session"], steps: [] },
  { id: "fly", title: "Fly it, when the user wants to", toolsets: ["live-control", "live-aircraft", "acceptance"], steps: [] },
];

export interface Amounts { low: number; typical: number; high: number }
interface Pattern { missions: number; features: Record<FeatureId, Amounts & { share: number }> }
let patterns: { all: Pattern; kinds: Record<string, Pattern>; placement: Record<string, Amounts> } | undefined;
const loadPatterns = () => (patterns ??= JSON.parse(readFileSync(packagePath("data", "mission-patterns.json"), "utf8")) as NonNullable<typeof patterns>);
const patternFor = (found: MissionFeatures) => {
  const kind = found.player ? missionKind(found.player) : undefined, same = kind ? loadPatterns().kinds[kind] : undefined;
  return { kind: same ? kind! : "all missions", pattern: same ?? loadPatterns().all };
};
/** How many of each thing similar missions have: a quarter have `low` or fewer, half `typical`, a quarter `high` or more. */
export const usualAmounts = (found: MissionFeatures): Record<FeatureId, Amounts & { share: number }> => patternFor(found).pattern.features;
const USUAL = 0.7, COMMON = 0.4;

export type Need = "must" | "usual" | "common";
export interface MissingStep { stage: string; add: string; need: Need; share: number; usualAmount?: string; tools: string[] }
/** Present, but fewer than three out of four similar missions have. */
export interface FewStep { stage: string; what: string; have: number; usualAmount: string; tools: string[] }

const amount = ({ low, high }: Amounts, unit: string) => `${low === high ? low : `${low}-${high}`} ${unit}`;
const km = (metres: number) => `${metres < 10_000 ? Math.round(metres / 100) / 10 : Math.round(metres / 1000)} km`;

/** Where real missions put enemy ground forces: the middle half of them. */
function placementAdvice(p: Record<string, Amounts>): string[] {
  const target = p.playerToNearestTargetMetres, defence = p.airDefenceToNearestTargetMetres, apart = p.betweenEnemyGroupsMetres;
  return [
    "The quickest way to a well-filled area is dcs_miz_add_defended_area: targets, air defence, reserves and friendly forces in one call, all on known ground.",
    "Take every other ground position from dcs_find_ground_spots (kind=air_defence for SAMs and guns, kind=road for convoys). Never guess a coordinate.",
    `Real missions: the nearest target is ${km(target.low)} to ${km(target.high)} from where the player starts; air defence stands ${km(defence.low)} to ${km(defence.typical)} from the nearest target in half of the missions that have both, further out in the rest.`,
    `Enemy groups are small (${p.unitsPerEnemyGroup.low}-${p.unitsPerEnemyGroup.high} units) and ${km(apart.low)} to ${km(apart.high)} apart: use several small groups, not one big one. Most stand still; those that move are on roads for about half of their route points.`,
  ];
}

export function nextSteps(found: MissionFeatures) {
  const { kind, pattern } = patternFor(found);
  const missing: MissingStep[] = [], few: FewStep[] = [];
  const stages = STAGES.filter(({ steps }) => steps.length).map(({ id, title, toolsets, steps }) => {
    const absent = steps.flatMap((step) => {
      if (step.features.some((feature) => found.counts[feature] > 0)) {
        const usual = pattern.features[step.features[0]], have = found.counts[step.features[0]];
        if (step.unit && usual.share >= COMMON && have < usual.low) few.push({ stage: id, what: step.add, have, usualAmount: amount(usual, step.unit), tools: step.tools });
        return [];
      }
      // The most common of the alternatives: a lower bound for "has any of them".
      const usual = step.features.map((feature) => pattern.features[feature]).reduce((a, b) => (b.share > a.share ? b : a));
      const { share } = usual;
      const need: Need | undefined = step.must ? "must" : share >= USUAL ? "usual" : share >= COMMON ? "common" : undefined;
      return need ? [{ stage: id, add: step.add, need, share, ...(step.unit ? { usualAmount: amount(usual, step.unit) } : {}), tools: step.tools }] : [];
    });
    missing.push(...absent);
    return { id, title, toolsets, status: absent.some((step) => step.need !== "common") ? "incomplete" : "done" };
  });
  return {
    comparedWith: { kind, missions: pattern.missions },
    notes: [
      "Shares say how many of the compared missions have it. Add everything 70% or more have, unless the user's request rules it out; the rest is optional.",
      "Amounts are the middle half of similar missions. They are a guide: a small mission can be a good one.",
      "If your app says a tool named here does not exist, call it through dcs_run_tool.",
      "This checks that things are present, not that they are good or that the mission is fun.",
    ],
    playable: !missing.some((step) => step.need === "must"),
    next: missing.find((step) => step.need !== "common") ?? null,
    missing,
    few,
    placement: placementAdvice(loadPatterns().placement),
    stages,
  };
}

export const sessionNextSteps = (session: MissionSession) =>
  nextSteps(missionFeatures(session.mission, session.dictionary, listAssets(session).map((asset) => asset.path)));

/** Ground groups standing where no known mission has a vehicle, with the nearest ground that is known. */
function unconfirmedGround(session: MissionSession): string[] {
  const checked = checkGround(session.mission);
  // Nothing learned for this map yet: say so once, if there is anything to check.
  if (!checked) return [...allGroups(session.mission)].some(({ category }) => category === "vehicle")
    ? ["GROUND POSITIONS NOT CHECKED. Call dcs_find_ground_spots near your ground units, then validate again."] : [];
  const off = checked.filter((group) => group.status === "unknown");
  if (!off.length) return [];
  return [
    `GROUND POSITIONS NOT CONFIRMED (${off.length} of ${checked.length} groups): no known mission has vehicles there, so they may be in water, forest or on a slope. Move them with dcs_miz_move_group, or confirm with dcs_check_terrain while DCS runs:`,
    ...off.slice(0, 15).map(({ group, nearest }) => `- ${group}: ${nearest ? `nearest known ground x=${nearest.x}, y=${nearest.y} (${nearest.distanceMetres} m away)` : "no known ground within 20 km"}`),
    ...(off.length > 15 ? [`- and ${off.length - 15} more`] : []),
  ];
}

/**
 * The same, for the answers an assistant always reads: a new mission, validation and the save. In trials it
 * rarely asked for the next steps itself, but always made these calls. thin=false leaves out what is there but scarce.
 */
export function unfinished(session: MissionSession, { thin = true, unwanted = [] as FeatureId[] } = {}): string[] {
  // A mission opened from a file is someone's finished work: do not nag about it.
  if (session.sourcePath) return [];
  const { missing, few: fewer } = sessionNextSteps(session), few = thin ? fewer : [];
  const gaps = missing.filter((step) => step.need !== "common" && !unwanted.some((id) => STAGES.some(({ steps }) => steps.some((one) => one.add === step.add && one.features.includes(id))))), ground = unconfirmedGround(session), ai = aiProblems(session.mission);
  if (!gaps.length && !few.length && !ground.length && !ai.length) return [];
  return [
    ...(gaps.length ? [`NOT FINISHED: ${gaps.length} thing(s) to add now, in this order, before you save and report. Whoever asks for a mission expects these; listing them as "left out" is not enough. Skip one only if the request rules it out or the tool fails:`] : []),
    ...gaps.map((step) => `- ${step.add} (${step.need === "must" ? "needed to be playable" : `${Math.round(step.share * 100)}% of similar missions have it`}${step.usualAmount ? `, usually ${step.usualAmount}` : ""}): ${step.tools.join(", ")}`),
    ...(ai.length ? [`AI THAT WILL NOT WORK (${ai.length}):`, ...ai.slice(0, 15).map((line) => `- ${line}`)] : []),
    ...ground,
    ...(few.length ? ["THIN compared with similar missions. Add more now, unless the user asked for something small:"] : []),
    ...few.map((step) => `- ${step.what}: you have ${step.have}, usually ${step.usualAmount}: ${step.tools.join(", ")}`),
    `Optional: ${missing.filter((step) => step.need === "common").map((step) => step.add).join("; ") || "nothing else"}.`,
    "If your app says one of these tools does not exist, call it through dcs_run_tool.",
  ];
}

export function renderNextSteps(result: ReturnType<typeof nextSteps>): string {
  const { comparedWith, missing, few, placement, stages, next, notes } = result;
  const line = (step: MissingStep) => `  - ${step.add} (${step.need === "must" ? "needed to be playable" : `in ${Math.round(step.share * 100)}%`}${step.usualAmount ? `, usually ${step.usualAmount}` : ""}): ${step.tools.join(", ")}`;
  const body = stages.flatMap(({ id, title, status }) => {
    const steps = missing.filter((step) => step.stage === id);
    return [`${status === "done" ? "[x]" : "[ ]"} ${title}`, ...steps.map(line),
      ...few.filter((step) => step.stage === id).map((step) => `  - more: ${step.what} (have ${step.have}, usually ${step.usualAmount}): ${step.tools.join(", ")}`),
      ...(id === "forces" ? placement.map((advice) => `  * ${advice}`) : [])];
  });
  return [
    `Compared with ${comparedWith.missions} real missions${comparedWith.kind === "all missions" ? "" : ` where the player flies ${comparedWith.kind}`}.`,
    ...body,
    next ? `Next: add ${next.add}.` : "Nothing usual is missing. Next: dcs_miz_validate, then dcs_miz_save_as.",
    ...notes,
  ].join("\n");
}
