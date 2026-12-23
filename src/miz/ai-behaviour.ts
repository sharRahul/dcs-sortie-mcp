/**
 * How AI groups behave: rules of engagement, reaction to threat, alarm state, radar use, and changing them during
 * the mission (a SAM that stays dark until someone comes close).
 *
 * Values and per-task presets are the ones ED's Mission Editor offers and sets by itself, read from the installed
 * MissionEditor/modules/me_action_db.lua (`optionValues`, `autoActions`) and checked against ~1500 editor-saved
 * missions (scripts/dev/sweep-ai-behaviour.ts). A change during the mission is a task stored in `group.tasks` and
 * fired by the AI TASK PUSH action, as those missions do it. Nothing here has been flown.
 */
import { z } from "zod";
import { appendTaskTable, storeTask } from "./actions.js";
import { asTable, luaArray, type LuaTable, type LuaValue } from "./lua.js";
import { allGroups, findGroup, type FoundGroup } from "./lookup.js";
import { addReactiveSpawn, reactiveTriggerSchema } from "./reactive.js";

const ROE = { weapons_free: 0, priority_designated: 1, only_designated: 2, return_fire: 3, hold_fire: 4 } as const;
const REACTION = { none: 0, passive_defence: 1, evade_fire: 2, bypass_and_escape: 3, allow_abort: 4 } as const;
const RADAR = { never: 0, attack_only: 1, search_if_required: 2, continuous_search: 3 } as const;
const ALARM = { auto: 0, green: 1, red: 2 } as const;
const names = <T extends Record<string, number>>(values: T) => Object.keys(values) as [keyof T & string, ...(keyof T & string)[]];

const settings = {
  roe: z.enum(names(ROE)).optional(),
  reactionToThreat: z.enum(names(REACTION)).optional(),
  radar: z.enum(names(RADAR)).optional(),
  alarmState: z.enum(names(ALARM)).optional(),
  engagementRangePercent: z.number().int().min(0).max(100).optional(),
};
const HELP: Record<keyof typeof settings, string> = {
  roe: "When it may shoot. weapons_free = anything hostile; only_designated = only the targets of its tasks (DCS default for aircraft); hold_fire = never. Vehicles and ships: weapons_free (default), return_fire or hold_fire",
  reactionToThreat: "Aircraft: what it does when shot at. evade_fire = dodge, then carry on; allow_abort (DCS default) = may give up the mission; none = flies on regardless",
  radar: "Aircraft: when it uses its radar",
  alarmState: "Vehicles and ships: red = ready to fire, radars on; green = at rest, radars off; auto = DCS decides (default)",
  engagementRangePercent: "Vehicles: share of its maximum range at which air defence opens fire",
};
const explained = Object.fromEntries(Object.entries(settings).map(([key, schema]) => [key, schema.describe(HELP[key as keyof typeof HELP])])) as unknown as typeof settings;
const some = (b: object) => Object.values(b).some((value) => value !== undefined);
const behaviourSchema = z.object(settings).strict().refine(some, "Give at least one setting");
export type Behaviour = z.infer<typeof behaviourSchema>;

const isAir = (category: string) => category === "plane" || category === "helicopter";
const option = (id: number, value: LuaValue): LuaTable => ({ id: "WrappedAction", params: { action: { id: "Option", params: { name: id, value } } } });
const optionId = (task: LuaTable): number | undefined => {
  const action = asTable(asTable(task.params)?.action);
  return task.id === "WrappedAction" && action?.id === "Option" ? Number(asTable(action.params)?.name) : undefined;
};

function options(found: FoundGroup, b: Behaviour): LuaTable[] {
  const air = isAir(found.category), out: LuaTable[] = [];
  const only = (ok: boolean, field: string, who: string) => { if (!ok) throw new Error(`${field} is for ${who}; '${found.group.name}' is a ${found.category} group`); };
  if (b.roe) {
    only(air || !b.roe.endsWith("_designated"), `roe=${b.roe}`, "aircraft");
    out.push(option(0, ROE[b.roe]));
  }
  if (b.reactionToThreat) { only(air, "reactionToThreat", "aircraft"); out.push(option(1, REACTION[b.reactionToThreat])); }
  if (b.radar) { only(air, "radar", "aircraft"); out.push(option(3, RADAR[b.radar])); }
  if (b.alarmState) { only(!air, "alarmState", "vehicles and ships"); out.push(option(9, ALARM[b.alarmState])); }
  if (b.engagementRangePercent !== undefined) { only(found.category === "vehicle", "engagementRangePercent", "vehicles"); out.push(option(24, b.engagementRangePercent)); }
  return out;
}

const startTasks = (group: LuaTable) => asTable(asTable(asTable(luaArray(asTable(group.route)?.points)[0]?.task)?.params)?.tasks);

/** Put options on the first waypoint, replacing an earlier value of the same option. */
function setAtStart(group: LuaTable, list: LuaTable[]): void {
  for (const task of list) {
    const existing = luaArray(startTasks(group)).find((other) => optionId(other) === optionId(task));
    if (existing) existing.params = task.params;
    else appendTaskTable(group, 1, task);
  }
}

/** What the editor adds by itself when an aircraft group gets this main task. */
const EDITOR_PRESETS: Record<string, [id: number, value: LuaValue][]> = (() => {
  // 1 reaction, 3 radar, 13 ECM, 15 no jettison, 17 no air-to-ground, 18 missile range, 19 no waypoint reports.
  const fighter: [number, LuaValue][] = [[17, true], [18, 4], [19, true]];
  const attack: [number, LuaValue][] = [[1, 1], [3, 1], [15, true]];
  return {
    CAP: fighter, Escort: fighter, Intercept: fighter, "Fighter Sweep": fighter,
    CAS: [[1, 2], [3, 1], [15, true], [19, true]],
    SEAD: [[1, 2], [13, 2], [19, true]],
    "Ground Attack": attack, "Pinpoint Strike": attack, "Runway Attack": attack, "Antiship Strike": attack,
  };
})();

/** The editor's own settings for the group's main task; planes only, as in the editor. */
export function applyEditorPreset(found: FoundGroup): void {
  if (found.category !== "plane") return;
  const have = new Set(luaArray(startTasks(found.group)).map(optionId));
  for (const [id, value] of EDITOR_PRESETS[String(found.group.task)] ?? []) if (!have.has(id)) appendTaskTable(found.group, 1, option(id, value));
}

/** The events of reactive.ts in one flat object: a union of eight shapes would cost every chat several thousand characters. */
const whenSchema = z
  .object({
    on: z.enum(["coalition_in_zone", "group_in_zone", "unit_in_zone", "group_dead", "unit_dead", "group_damaged", "flag", "time"]).describe("The event; it needs only the fields it names"),
    zone: z.string().min(1).optional().describe("For the _in_zone events"),
    coalition: z.enum(["red", "blue", "neutrals"]).optional(),
    unitType: z.enum(["ALL", "AIRPLANE", "HELICOPTER", "GROUND", "GROUND_UNIT", "SHIP"]).optional().describe("With coalition_in_zone"),
    group: z.string().min(1).optional(),
    unit: z.string().min(1).optional(),
    percent: z.number().int().min(1).max(100).optional().describe("group_damaged: life left, in percent"),
    flag: z.number().int().min(1).optional(),
    seconds: z.number().int().nonnegative().optional().describe("time: seconds into the mission"),
  })
  .strict();

export const aiBehaviourSchema = z
  .object({
    group: z.string().min(1).max(200).describe("Group to change"),
    atStart: z.object(explained).strict().refine(some, "Give at least one setting").optional().describe("Settings from the start of the mission"),
    later: z
      .object({
        when: whenSchema.describe("What sets it off"),
        change: behaviourSchema.describe("Settings from then on, the same as in atStart"),
        delaySeconds: z.number().int().positive().max(86400).optional().describe("Wait this long after the event"),
        chancePercent: z.number().int().min(1).max(100).optional().describe("Chance that it happens"),
        message: z.string().min(1).max(2000).optional().describe("Text shown to everyone when it happens"),
      })
      .strict()
      .optional()
      .describe("A change during the mission"),
  })
  .strict()
  .refine((a) => a.atStart || a.later, "Give atStart, later or both");

/** Set behaviour from the start and, optionally, a change set off by an event. */
export function setAiBehaviour(mission: LuaTable, input: z.input<typeof aiBehaviourSchema>, dictionary?: LuaTable) {
  const spec = aiBehaviourSchema.parse(input);
  const found = findGroup(mission, spec.group);
  if (!found) throw new Error(`No group named '${spec.group}' in this mission`);
  // Build everything that can be refused before the first change.
  const atStart = spec.atStart ? options(found, spec.atStart) : [], change = spec.later ? options(found, spec.later.change) : [];
  const had = structuredClone(found.group);
  try {
    setAtStart(found.group, atStart);
    if (!spec.later) return { group: spec.group, triggers: [] as number[], taskNumbers: [] as number[] };
    const { when, delaySeconds, chancePercent, message } = spec.later;
    const taskNumbers = change.map((task) => storeTask(found.group, task));
    const { triggers } = addReactiveSpawn(mission, {
      label: `${spec.group}: change behaviour`.slice(0, 120), trigger: reactiveTriggerSchema.parse(when), delaySeconds, chancePercent,
      aiTasks: taskNumbers.map((taskNumber) => ({ group: spec.group, taskNumber })),
      ...(message ? { message: { text: message } } : {}),
    }, dictionary);
    return { group: spec.group, triggers, taskNumbers };
  } catch (error) {
    for (const key of Object.keys(found.group)) delete found.group[key];
    Object.assign(found.group, had);
    throw error;
  }
}

const UNARMED_TASKS = new Set(["AWACS", "Refueling", "Transport", "Reconnaissance", "Nothing", "AFAC", ""]);

/** AI groups that will not do what the mission seems to want, in plain words. */
export function aiProblems(mission: LuaTable): string[] {
  const out: string[] = [];
  const triggers = luaArray(mission.trigrules).flatMap((rule) => luaArray(rule.actions));
  const scripted = triggers.some((action) => String(action.predicate).startsWith("a_do_script"));
  const woken = new Set(triggers.filter((action) => action.predicate === "a_activate_group").map((action) => action.group));
  for (const { category, group } of allGroups(mission)) {
    if (category === "static") continue;
    const units = luaArray(group.units), name = String(group.name);
    // Scripts can activate groups too, and we do not read scripts.
    if (group.lateActivation === true && !scripted && !woken.has(group.groupId))
      out.push(`${name} waits for activation, but nothing activates it, so it never appears: dcs_miz_add_reactive_spawn.`);
    if (!isAir(category) || units.some((unit) => unit.skill === "Player" || unit.skill === "Client")) continue;
    const points = luaArray(asTable(group.route)?.points), task = String(group.task ?? "");
    if (!UNARMED_TASKS.has(task) && !units.some((unit) => Object.keys(asTable(asTable(unit.payload)?.pylons) ?? {}).length))
      out.push(`${name} (${task}) carries no weapons: dcs_list_loadouts, then dcs_miz_apply_loadout.`);
    if (points.length < 2 && !luaArray(startTasks(group)).some((t) => optionId(t) === undefined && t.id !== "WrappedAction"))
      out.push(`${name} has nowhere to go and nothing to do: dcs_miz_set_route and dcs_miz_add_waypoint_task.`);
  }
  return out;
}
