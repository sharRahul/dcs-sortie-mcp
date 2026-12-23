/**
 * Triggers: the editor's structured form, the compiled Lua the simulation runs, and edits to both.
 */
import { asTable, luaArray, type LuaTable } from "./lua.js";
import { quoteLuaString } from "./serializer.js";
import { nextDictId } from "./resources.js";
import { findGroup, findUnit, nextIndex, type Side } from "./lookup.js";
import { ROW_BY_KIND, TABLE_ACTIONS, TABLE_CONDITIONS, type TableAction, type TableCondition, type TableRow, type TriggerArg } from "./trigger-table.js";

// ---------------------------------------------------------------------------
// Triggers
//
// A DCS mission stores triggers twice. `mission.trigrules` is the structured
// form the Mission Editor reads and edits; `mission.trig` holds the compiled Lua
// the simulation actually runs. The ME regenerates `trig` on every save, so a
// mission that only has `trigrules` looks correct in the editor but does nothing
// when flown. We therefore emit both.
//
// Every predicate signature below was captured from Mission-Editor-saved `.miz`
// files, not inferred: see `tests/fixtures/trig-oracle.json` for the recorded
// spec -> compiled-Lua pairs that the tests assert against.
// ---------------------------------------------------------------------------

export type TriggerType = "start" | "once" | "continuous" | "change";

/** Unit-category filter used by the coalition-in-zone conditions. */
export type UnitTypeFilter = "ALL" | "AIRPLANE" | "HELICOPTER" | "GROUND" | "GROUND_UNIT" | "SHIP";

/** A flag is a number, or a name as some editor-saved missions have it. */
export type Flag = number | string;

export type ConditionSpec =
  | TableCondition
  | { kind: "time_after"; seconds: number }
  | { kind: "time_since_flag"; flag: Flag; seconds: number }
  | { kind: "flag_is_true"; flag: Flag }
  | { kind: "flag_is_false"; flag: Flag }
  | { kind: "flag_equals"; flag: Flag; value: number }
  | { kind: "flag_more"; flag: Flag; value: number }
  | { kind: "unit_in_zone"; unit: string; zone: string }
  | { kind: "unit_out_zone"; unit: string; zone: string }
  | { kind: "unit_dead"; unit: string }
  | { kind: "group_dead"; group: string }
  | { kind: "group_life_less"; group: string; percent: number }
  | { kind: "part_of_group_in_zone"; group: string; zone: string }
  | { kind: "part_of_coalition_in_zone"; coalition: Side; zone: string; unitType?: UnitTypeFilter }
  | { kind: "random_less"; percent: number }
  // --- captured in the 2026-11-17 sweep of Mission-Editor-saved missions -----
  | { kind: "group_alive"; group: string }
  | { kind: "unit_damaged"; unit: string }
  | { kind: "all_of_group_in_zone"; group: string; zone: string }
  | { kind: "part_of_group_out_zone"; group: string; zone: string }
  // The editor's moving zone: `zone` gives the size, `zoneUnit` carries it.
  | { kind: "unit_in_zone_unit"; unit: string; zone: string; zoneUnit: string }
  | { kind: "unit_altitude_higher"; unit: string; altitudeMetres: number }
  | { kind: "unit_altitude_higher_agl"; unit: string; altitudeMetres: number }
  | { kind: "unit_altitude_lower"; unit: string; altitudeMetres: number }
  | { kind: "unit_altitude_lower_agl"; unit: string; altitudeMetres: number }
  // `types` is the editor's own four-number weapon selector, which this server
  // does not interpret: copy it from a mission that already does what you want.
  | { kind: "missile_in_zone"; zone: string; types: number[]; count?: number }
  | { kind: "bomb_in_zone"; zone: string; types: number[]; count?: number }
  // Not a test: a separator that makes the compiled chunk join with ` or `
  // instead of ` and `, exactly as the editor's OR condition group does.
  | { kind: "or" };

export type ActionSpec =
  | TableAction
  | { kind: "message"; text: string; seconds?: number; clearview?: boolean; delaySeconds?: number }
  | {
      kind: "message_to_coalition";
      coalition: Side;
      text: string;
      seconds?: number;
      clearview?: boolean;
      delaySeconds?: number;
    }
  // The per-group message has no delay parameter in DCS.
  | { kind: "message_to_group"; group: string; text: string; seconds?: number; clearview?: boolean; delaySeconds?: number }
  | { kind: "set_flag"; flag: Flag; value?: number }
  | { kind: "clear_flag"; flag: Flag }
  | { kind: "activate_group"; group: string }
  | { kind: "deactivate_group"; group: string }
  | { kind: "group_on"; group: string }
  | { kind: "group_off"; group: string }
  | { kind: "message_to_unit"; unit: string; text: string; seconds?: number; clearview?: boolean; delaySeconds?: number }
  | { kind: "message_to_country"; countryId: number; text: string; seconds?: number; clearview?: boolean; delaySeconds?: number }
  | { kind: "explode"; zone: string; power?: number; altitudeMetres?: number }
  | { kind: "smoke"; zone: string; preset?: number; density?: number; name?: string }
  | { kind: "signal_flare"; zone: string; color?: number; altitudeMetres?: number; bearing?: number }
  | { kind: "set_flag_random"; flag: Flag; min: number; max: number }
  | { kind: "group_resume"; group: string }
  | { kind: "end_mission"; winner: Side; text?: string; delaySeconds?: number }
  // --- radio menu (F10 "Other") ---
  // An item sets `flag` to `value` when the player picks it; pair it with a
  // `flag_is_true`/`flag_equals` condition on another trigger to react.
  | { kind: "add_radio_item"; text: string; flag: Flag; value?: number }
  | { kind: "add_radio_item_for_group"; group: string; text: string; flag: Flag; value?: number }
  | { kind: "remove_radio_item"; text: string }
  | { kind: "remove_radio_item_for_group"; group: string; text: string }
  // --- resources: `resourceKey` comes from addResource() ---
  | { kind: "sound"; resourceKey: string; delaySeconds?: number }
  // The Mission Editor's START WAIT FOR USER action: holds the trigger until a
  // player raises `flag`, which is what a radio menu item does when picked.
  | { kind: "wait_for_user_flag"; flag: Flag; flagBack?: Flag }
  | { kind: "stop_wait_for_user" }
  | { kind: "sound_to_coalition"; coalition: Side; resourceKey: string; delaySeconds?: number }
  | { kind: "sound_to_unit"; unit: string; resourceKey: string; delaySeconds?: number }
  | { kind: "sound_to_group"; group: string; resourceKey: string; delaySeconds?: number }
  | { kind: "stop_sound" }
  | {
      kind: "radio_transmission";
      resourceKey: string;
      zone: string;
      frequencyMHz: number;
      name: string;
      power?: number;
      modulationAM?: boolean;
      loop?: boolean;
      delaySeconds?: number;
      micEffects?: boolean;
      squelchEffects?: boolean;
    }
  // --- scripting ---
  | { kind: "do_script"; text: string }
  | { kind: "do_script_file"; resourceKey: string }
  // --- captured in the 2026-11-17 sweep of Mission-Editor-saved missions -----
  | { kind: "explode_unit"; unit: string; power?: number }
  | { kind: "smoke_marker"; zone: string; color?: number; altitudeMetres?: number }
  | { kind: "smoke_marker_unit"; unit: string; color?: number; name?: string }
  | { kind: "signal_flare_unit"; unit: string; color?: number; bearing?: number }
  | {
      kind: "picture_to_coalition";
      coalition: Side;
      resourceKey: string;
      seconds?: number;
      clearview?: boolean;
      delaySeconds?: number;
      size?: number;
      horizontalAlignment?: number;
      verticalAlignment?: number;
      sizeUnits?: number;
    }
  | { kind: "mark_to_all"; id: number; text: string; zone: string; readonly?: boolean; comment?: string }
  | { kind: "add_radio_item_for_coalition"; coalition: Side; text: string; flag: Flag; value?: number }
  | { kind: "set_atc_silent_mode"; airdromeId: number; silent?: boolean }
  | { kind: "shelling_zone"; zone: string; tnt: number; shells: number }
  | { kind: "resize_zone"; zone: string; metres: number }
  // Runs the group's n-th stored trigger task (the editor's "AI TASK PUSH"
  // list on the group, not a route waypoint task).
  | { kind: "ai_task"; group: string; taskNumber: number }
  // The editor's AI TASK SET: the stored task replaces what the group is doing.
  | { kind: "set_ai_task"; group: string; taskNumber: number };

const TRIGGER_PREDICATE: Record<TriggerType, string> = {
  start: "triggerStart",
  once: "triggerOnce",
  continuous: "triggerContinious", // DCS spells it this way in the file format
  change: "triggerFront", // fires on each false -> true transition
};

/** DCS `coalition.side` enum names, as used by `a_end_mission`. */
const COALITION_SIDE: Record<Side, string> = {
  red: "coalition.side.RED",
  blue: "coalition.side.BLUE",
  neutrals: "coalition.side.NEUTRAL",
};

// --- id resolution ---------------------------------------------------------
//
// The Mission Editor stores numeric ids in triggers, never names. Resolving at
// authoring time means a typo fails loudly here instead of producing a trigger
// that DCS silently never fires.

function resolveGroupId(mission: LuaTable, name: string): number {
  const found = findGroup(mission, name);
  if (!found) throw new Error(`No group named '${name}' in this mission`);
  const id = found.group["groupId"];
  if (typeof id !== "number") throw new Error(`Group '${name}' has no numeric groupId`);
  return id;
}

function resolveUnitId(mission: LuaTable, name: string): number {
  const unit = findUnit(mission, name);
  if (!unit) throw new Error(`No unit named '${name}' in this mission`);
  const id = unit["unitId"];
  if (typeof id !== "number") throw new Error(`Unit '${name}' has no numeric unitId`);
  return id;
}

function resolveZoneId(mission: LuaTable, name: string): number {
  for (const zone of luaArray(asTable(mission["triggers"])?.["zones"])) {
    if (zone["name"] !== name) continue;
    const id = zone["zoneId"];
    if (typeof id !== "number") throw new Error(`Trigger zone '${name}' has no numeric zoneId`);
    return id;
  }
  throw new Error(`No trigger zone named '${name}' in this mission`);
}

// --- structured rule builders ---------------------------------------------

function conditionRule(mission: LuaTable, c: ConditionSpec, dictionary?: LuaTable): LuaTable {
  switch (c.kind) {
    case "time_after":
      return { predicate: "c_time_after", seconds: c.seconds };
    case "time_since_flag":
      return { predicate: "c_time_since_flag", flag: c.flag, seconds: c.seconds };
    case "flag_is_true":
      return { predicate: "c_flag_is_true", flag: c.flag };
    case "flag_is_false":
      return { predicate: "c_flag_is_false", flag: c.flag };
    case "flag_equals":
      return { predicate: "c_flag_equals", flag: c.flag, value: c.value };
    case "flag_more":
      return { predicate: "c_flag_more", flag: c.flag, value: c.value };
    case "unit_in_zone":
      return {
        predicate: "c_unit_in_zone",
        unit: resolveUnitId(mission, c.unit),
        zone: resolveZoneId(mission, c.zone),
      };
    case "unit_out_zone":
      return {
        predicate: "c_unit_out_zone",
        unit: resolveUnitId(mission, c.unit),
        zone: resolveZoneId(mission, c.zone),
      };
    case "unit_dead":
      return { predicate: "c_unit_dead", unit: resolveUnitId(mission, c.unit) };
    case "group_dead":
      return { predicate: "c_group_dead", group: resolveGroupId(mission, c.group) };
    case "group_life_less":
      return {
        predicate: "c_group_life_less",
        group: resolveGroupId(mission, c.group),
        percent: c.percent,
      };
    case "part_of_group_in_zone":
      return {
        predicate: "c_part_of_group_in_zone",
        group: resolveGroupId(mission, c.group),
        zone: resolveZoneId(mission, c.zone),
      };
    case "part_of_coalition_in_zone":
      return {
        predicate: "c_part_of_coalition_in_zone",
        coalitionlist: c.coalition,
        zone: resolveZoneId(mission, c.zone),
        // The editor writes GROUND; GROUND_UNIT is the scripting name for the same thing.
        unitType: c.unitType === "GROUND_UNIT" ? "GROUND" : c.unitType ?? "ALL",
      };
    case "random_less":
      return { predicate: "c_random_less", percent: c.percent };
    case "group_alive":
      return { predicate: "c_group_alive", group: resolveGroupId(mission, c.group) };
    case "unit_damaged":
      return { predicate: "c_unit_damaged", unit: resolveUnitId(mission, c.unit) };
    case "all_of_group_in_zone":
      return {
        predicate: "c_all_of_group_in_zone",
        group: resolveGroupId(mission, c.group),
        zone: resolveZoneId(mission, c.zone),
      };
    case "part_of_group_out_zone":
      return {
        predicate: "c_part_of_group_out_zone",
        group: resolveGroupId(mission, c.group),
        zone: resolveZoneId(mission, c.zone),
      };
    case "unit_in_zone_unit":
      return {
        predicate: "c_unit_in_zone_unit",
        unit: resolveUnitId(mission, c.unit),
        zone: resolveZoneId(mission, c.zone),
        zoneunit: resolveUnitId(mission, c.zoneUnit),
      };
    case "unit_altitude_higher":
      return {
        predicate: "c_unit_altitude_higher",
        unit: resolveUnitId(mission, c.unit),
        altitude: c.altitudeMetres,
      };
    case "unit_altitude_higher_agl":
      return {
        predicate: "c_unit_altitude_higher_AGL",
        unit: resolveUnitId(mission, c.unit),
        altitude: c.altitudeMetres,
      };
    case "unit_altitude_lower":
      return {
        predicate: "c_unit_altitude_lower",
        unit: resolveUnitId(mission, c.unit),
        altitude: c.altitudeMetres,
      };
    case "unit_altitude_lower_agl":
      return {
        predicate: "c_unit_altitude_lower_AGL",
        unit: resolveUnitId(mission, c.unit),
        altitude: c.altitudeMetres,
      };
    case "missile_in_zone":
      return {
        predicate: "c_missile_in_zone",
        typemissile: weaponSelector(c.types, "missile_in_zone"),
        nummissiles: c.count ?? 1,
        zone: resolveZoneId(mission, c.zone),
      };
    case "bomb_in_zone":
      return {
        predicate: "c_bomb_in_zone",
        typebomb: weaponSelector(c.types, "bomb_in_zone"),
        numbombs: c.count ?? 1,
        zone: resolveZoneId(mission, c.zone),
      };
    case "or":
      return { predicate: "or" };
    default:
      return tableRule(mission, c, dictionary);
  }
}

/**
 * The editor's weapon selector for `c_missile_in_zone` / `c_bomb_in_zone`: four
 * numbers it joins with dots in the compiled call (`"4.4.11.125"`). What the
 * numbers MEAN is not documented anywhere this project can read, so they are
 * passed through unchanged and never generated: copy them from a mission whose
 * condition already selects the weapons you want.
 */
function weaponSelector(types: number[], kind: string): LuaTable {
  if (types.length !== 4 || types.some((t) => !Number.isInteger(t) || t < 0)) {
    throw new Error(
      `${kind} needs exactly four non-negative integers (the editor's own weapon selector, ` +
        `e.g. [4, 4, 11, 125] copied from an existing mission); got ${JSON.stringify(types)}.`
    );
  }
  const out: LuaTable = {};
  types.forEach((t, i) => { out[i + 1] = t; });
  return out;
}

/**
 * Message text lives in `l10n/DEFAULT/dictionary` behind a `DictKey_...`, exactly
 * as the Mission Editor writes it. `maxDictId` is one shared counter across every
 * DictKey prefix in the mission, so allocation just increments it.
 */
export function allocateDictKey(
  mission: LuaTable,
  dictionary: LuaTable,
  text: string,
  prefix = "DictKey_ActionText_"
): string {
  const key = `${prefix}${nextDictId(mission)}`;
  dictionary[key] = text;
  return key;
}

/**
 * Resolve message text to what goes in the action's `text` field: a dictionary
 * key when a dictionary is available, otherwise the literal string. Both forms
 * compile to a valid call because `getValueDictByKey` just returns a string.
 */
function messageText(mission: LuaTable, dictionary: LuaTable | undefined, text: string): string {
  return dictionary ? allocateDictKey(mission, dictionary, text) : text;
}

/** Radio menu labels use their own DictKey prefix and their own spec fields. */
function radioText(mission: LuaTable, dictionary: LuaTable | undefined, text: string): LuaTable {
  const key = dictionary
    ? allocateDictKey(mission, dictionary, text, "DictKey_ActionRadioText_")
    : text;
  return { radiotext: key, KeyDict_radiotext: key };
}

/** The five text-message actions share this shape; only the audience differs. */
function textFields(
  mission: LuaTable,
  dictionary: LuaTable | undefined,
  a: { text: string; seconds?: number; clearview?: boolean; delaySeconds?: number }
): LuaTable {
  const key = messageText(mission, dictionary, a.text);
  return {
    text: key,
    KeyDict_text: key,
    seconds: a.seconds ?? 10,
    clearview: a.clearview ?? false,
    start_delay: a.delaySeconds ?? 0,
  };
}

function actionRule(mission: LuaTable, a: ActionSpec, dictionary?: LuaTable): LuaTable {
  switch (a.kind) {
    case "message": {
      const key = messageText(mission, dictionary, a.text);
      return {
        predicate: "a_out_text_delay",
        text: key,
        KeyDict_text: key,
        seconds: a.seconds ?? 10,
        clearview: a.clearview ?? false,
        start_delay: a.delaySeconds ?? 0,
      };
    }
    case "message_to_coalition": {
      const key = messageText(mission, dictionary, a.text);
      return {
        predicate: "a_out_text_delay_s",
        coalitionlist: a.coalition,
        text: key,
        KeyDict_text: key,
        seconds: a.seconds ?? 10,
        clearview: a.clearview ?? false,
        start_delay: a.delaySeconds ?? 0,
      };
    }
    case "message_to_group": {
      const key = messageText(mission, dictionary, a.text);
      return {
        predicate: "a_out_text_delay_g",
        group: resolveGroupId(mission, a.group),
        text: key,
        KeyDict_text: key,
        seconds: a.seconds ?? 10,
        clearview: a.clearview ?? false,
        // Omitted entirely when no delay is asked for, so the call compiles to
        // the editor's four-argument form.
        ...(a.delaySeconds === undefined ? {} : { start_delay: a.delaySeconds }),
      };
    }
    case "set_flag":
      // The ME has two actions here: a plain "set flag on", and "set flag value".
      return a.value === undefined
        ? { predicate: "a_set_flag", flag: a.flag }
        : { predicate: "a_set_flag_value", flag: a.flag, value: a.value };
    case "clear_flag":
      return { predicate: "a_clear_flag", flag: a.flag };
    case "activate_group":
      return { predicate: "a_activate_group", group: resolveGroupId(mission, a.group) };
    case "deactivate_group":
      return { predicate: "a_deactivate_group", group: resolveGroupId(mission, a.group) };
    case "group_on":
      return { predicate: "a_group_on", group: resolveGroupId(mission, a.group) };
    case "group_off":
      return { predicate: "a_group_off", group: resolveGroupId(mission, a.group) };
    case "explode":
      return {
        predicate: "a_explosion",
        zone: resolveZoneId(mission, a.zone),
        altitude: a.altitudeMetres ?? 1,
        volume: a.power ?? 100,
      };
    case "smoke":
      return {
        predicate: "a_effect_smoke",
        zone: resolveZoneId(mission, a.zone),
        preset: a.preset ?? 1,
        density: a.density ?? 1,
        name: a.name ?? "",
      };
    case "signal_flare":
      return {
        predicate: "a_signal_flare",
        zone: resolveZoneId(mission, a.zone),
        altitude: a.altitudeMetres ?? 1,
        // DCS stores flare colour and bearing as strings, not numbers.
        color: String(a.color ?? 1),
        bearing: a.bearing ?? 0,
      };
    case "message_to_unit":
      return {
        predicate: "a_out_text_delay_u",
        unit: resolveUnitId(mission, a.unit),
        ...textFields(mission, dictionary, a),
      };
    case "message_to_country":
      return {
        predicate: "a_out_text_delay_c",
        countrylist: a.countryId,
        ...textFields(mission, dictionary, a),
      };
    case "set_flag_random":
      return { predicate: "a_set_flag_random", flag: a.flag, min_value: a.min, max_value: a.max };
    case "group_resume":
      return { predicate: "a_group_resume", group: resolveGroupId(mission, a.group) };
    case "end_mission": {
      const key = a.text ? messageText(mission, dictionary, a.text) : "";
      return {
        predicate: "a_end_mission",
        winner: COALITION_SIDE[a.winner],
        text: key,
        KeyDict_text: key,
        start_delay: a.delaySeconds ?? 0,
      };
    }

    // --- radio menu ---
    case "add_radio_item":
      return {
        predicate: "a_add_radio_item",
        ...radioText(mission, dictionary, a.text),
        flag: a.flag,
        value: a.value ?? 1,
      };
    case "add_radio_item_for_group":
      return {
        predicate: "a_add_radio_item_for_group",
        group: resolveGroupId(mission, a.group),
        ...radioText(mission, dictionary, a.text),
        flag: a.flag,
        value: a.value ?? 1,
      };
    case "remove_radio_item":
      return { predicate: "a_remove_radio_item", ...radioText(mission, dictionary, a.text) };
    case "remove_radio_item_for_group":
      return {
        predicate: "a_remove_radio_item_for_group",
        group: resolveGroupId(mission, a.group),
        ...radioText(mission, dictionary, a.text),
      };

    // --- sound and radio ---
    case "sound":
      return { predicate: "a_out_sound", file: a.resourceKey, start_delay: a.delaySeconds ?? 0 };
    case "sound_to_coalition":
      return {
        predicate: "a_out_sound_s",
        coalitionlist: a.coalition,
        file: a.resourceKey,
        start_delay: a.delaySeconds ?? 0,
      };
    case "sound_to_unit":
      return { predicate: "a_out_sound_u", unit: resolveUnitId(mission, a.unit), file: a.resourceKey, start_delay: a.delaySeconds ?? 0 };
    case "sound_to_group":
      return {
        predicate: "a_out_sound_g",
        group: resolveGroupId(mission, a.group),
        file: a.resourceKey,
        start_delay: a.delaySeconds ?? 0,
      };
    case "stop_sound":
      return { predicate: "a_out_sound_stop" };
    case "stop_wait_for_user":
      return { predicate: "c_stop_wait_for_user" };
    case "wait_for_user_flag":
      // 999 is the Mission Editor's default "flag back" slot.
      return { predicate: "c_start_wait_for_user", flag: a.flag, flag_back: a.flagBack ?? 999 };
    case "radio_transmission":
      return {
        predicate: "a_radio_transmission",
        file: a.resourceKey,
        zone: resolveZoneId(mission, a.zone),
        modulation: a.modulationAM ?? true,
        loop: a.loop ?? false,
        // DCS stores MHz in the rule and emits Hz in the compiled call.
        frequency: a.frequencyMHz,
        power: a.power ?? 100,
        name: a.name,
        start_delay: a.delaySeconds ?? 0,
        mic_effects: a.micEffects ?? true,
        squelch_effects: a.squelchEffects ?? true,
      };

    // --- scripting ---
    case "do_script":
      return { predicate: "a_do_script", text: a.text };
    case "do_script_file":
      return { predicate: "a_do_script_file", file: a.resourceKey };
    case "explode_unit":
      return { predicate: "a_explosion_unit", unit: resolveUnitId(mission, a.unit), volume: a.power ?? 100 };
    case "smoke_marker":
      return {
        predicate: "a_explosion_marker",
        zone: resolveZoneId(mission, a.zone),
        altitude: a.altitudeMetres ?? 1,
        color: String(a.color ?? 0),
      };
    case "smoke_marker_unit":
      return {
        predicate: "a_explosion_marker_unit",
        unit: resolveUnitId(mission, a.unit),
        color: String(a.color ?? 0),
        ...(a.name === undefined ? {} : { name: a.name }),
      };
    case "signal_flare_unit":
      return {
        predicate: "a_signal_flare_unit",
        unit: resolveUnitId(mission, a.unit),
        color: String(a.color ?? 0),
        bearing: a.bearing ?? 0,
      };
    case "picture_to_coalition":
      return {
        predicate: "a_out_picture_s",
        coalitionlist: a.coalition,
        file: a.resourceKey,
        seconds: a.seconds ?? 10,
        clearview: a.clearview ?? false,
        start_delay: a.delaySeconds ?? 0,
        horzAlignment: String(a.horizontalAlignment ?? 0),
        vertAlignment: String(a.verticalAlignment ?? 0),
        size: a.size ?? 15,
        size_units: String(a.sizeUnits ?? 0),
      };
    case "mark_to_all": {
      // The label and the comment are two separate dictionary entries, with the
      // editor's own prefixes; both come off the shared maxDictId counter.
      const text = messageText(mission, dictionary, a.text);
      const comment = dictionary
        ? allocateDictKey(mission, dictionary, a.comment ?? "", "DictKey_ActionComment_")
        : a.comment ?? "";
      return {
        predicate: "a_mark_to_all",
        value: a.id,
        text,
        KeyDict_text: text,
        zone: resolveZoneId(mission, a.zone),
        readonly: a.readonly ?? false,
        comment,
        KeyDict_comment: comment,
      };
    }
    case "add_radio_item_for_coalition":
      return {
        predicate: "a_add_radio_item_for_coalition",
        coalitionlist: a.coalition,
        ...radioText(mission, dictionary, a.text),
        flag: String(a.flag),
        value: a.value ?? 1,
      };
    case "set_atc_silent_mode":
      return {
        predicate: "a_set_ATC_silent_mode",
        object: a.airdromeId,
        data: { type: "airdromeId" },
        silent: a.silent ?? true,
      };
    case "shelling_zone":
      return {
        predicate: "a_shelling_zone",
        zone: resolveZoneId(mission, a.zone),
        TNT: a.tnt,
        shells_count: a.shells,
      };
    case "resize_zone":
      return { predicate: "a_zone_increment_resize", zone: resolveZoneId(mission, a.zone), meters: a.metres };
    case "set_ai_task":
    case "ai_task": {
      // Every AI TASK PUSH in ~1500 editor-saved missions points at a task stored in the group. Without one it does nothing.
      if (!asTable(asTable(findGroup(mission, a.group)?.group.tasks)?.[a.taskNumber]))
        throw new Error(`'${a.group}' has no stored task ${a.taskNumber} to push. Store one with dcs_miz_add_waypoint_action triggered=true, or use dcs_miz_set_ai_behaviour.`);
      const task: LuaTable = {};
      task[1] = resolveGroupId(mission, a.group);
      task[2] = a.taskNumber;
      return a.kind === "ai_task" ? { predicate: "a_ai_task", ai_task: task } : { predicate: "a_set_ai_task", set_ai_task: task };
    }
    default:
      return tableRule(mission, a, dictionary);
  }
}

const SIDE_NUMBER: Record<Side, number> = { neutrals: 0, red: 1, blue: 2 };

/** The rule for a condition or action listed in trigger-table.ts. */
function tableRule(mission: LuaTable, spec: TableCondition | TableAction, dictionary?: LuaTable): LuaTable {
  const row = ROW_BY_KIND.get(spec.kind);
  if (!row) throw new Error(`Unknown trigger condition or action '${spec.kind}'`);
  const rule: LuaTable = { predicate: row.predicate };
  for (const arg of row.args) {
    const given = spec[arg.name] ?? arg.fallback;
    if (given === undefined) throw new Error(`${spec.kind} needs '${arg.name}'`);
    Object.assign(rule, storedArg(mission, arg, given as string | number | boolean, dictionary));
  }
  return rule;
}

function storedArg(mission: LuaTable, arg: TriggerArg, given: string | number | boolean, dictionary?: LuaTable): LuaTable {
  switch (arg.type) {
    case "unit": return { [arg.field]: resolveUnitId(mission, String(given)) };
    case "group": return { [arg.field]: resolveGroupId(mission, String(given)) };
    case "zone": return { [arg.field]: resolveZoneId(mission, String(given)) };
    case "sideId": return { [arg.field]: SIDE_NUMBER[given as Side] };
    case "numberText": return { [arg.field]: String(given) };
    case "radio": return radioText(mission, dictionary, String(given));
    case "text":
    case "comment": {
      const prefix = arg.type === "text" ? "DictKey_ActionText_" : "DictKey_ActionComment_";
      const key = dictionary ? allocateDictKey(mission, dictionary, String(given), prefix) : String(given);
      return { [arg.field]: key, [`KeyDict_${arg.field}`]: key };
    }
    default: return { [arg.field]: given };
  }
}

function compiledArg(rule: LuaTable, arg: TriggerArg): string {
  const { field, fallback } = arg;
  switch (arg.type) {
    case "flag": return argFlag(rule, field);
    case "text":
    case "comment": return argText(rule, field);
    case "radio": return argRadioText(rule);
    case "resource": return argResource(rule, field);
    case "boolean": return argBool(rule, field, fallback === true);
    case "numberText": return fallback !== undefined && !has(rule, field) ? quoteLuaString(String(fallback)) : argValue(rule, field);
    case "side":
    case "unitType":
    case "string": return typeof fallback === "string" ? argStringOr(rule, field, fallback) : argString(rule, field);
    // The editor quotes a number it stored as text, so the stored type decides.
    case "number": return fallback !== undefined && !has(rule, field) ? String(fallback) : argValue(rule, field);
    default: return argNumber(rule, field);
  }
}

/** The unit-type filter is the one argument the editor leaves out of the call when the rule lacks the field. */
const tableCompilers = (rows: readonly TableRow[]) =>
  Object.fromEntries(rows.map((row) => [row.predicate, (rule: LuaTable) => `${row.predicate}(${row.args.filter((arg) => arg.type !== "unitType" || has(rule, arg.field)).map((arg) => compiledArg(rule, arg)).join(", ")})`]));

/** The pair {groupId, taskNumber} that both AI task actions carry. */
function argTaskPair(rule: LuaTable, field: string): string {
  const pair = asTable(rule[field]);
  if (typeof pair?.[1] !== "number" || typeof pair[2] !== "number") throw new UncompilablePredicate(`'${field}' is not a {groupId, taskNumber} pair`);
  return `${pair[1]}, ${pair[2]}`;
}

// --- compiled `mission.trig` emission --------------------------------------

/** Raised when a trigrule uses a predicate this compiler has no verified mapping for. */
class UncompilablePredicate extends Error {}

/**
 * Join compiled condition calls the way the editor does: ` and ` between
 * tests, and a bare ` or ` wherever the rule list carries an `or` separator.
 * The editor's OR condition group therefore comes out as
 * `A and B or C and D` - Lua's own precedence, which is what DCS runs.
 */
function joinConditions(parts: string[]): string {
  let out = "";
  let afterOr = false;
  for (const part of parts) {
    if (part === OR_MARKER) { out += " or"; afterOr = true; continue; }
    out += out === "" ? part : `${afterOr ? " " : " and "}${part}`;
    afterOr = false;
  }
  // A list that starts or ends on a separator would compile to invalid Lua.
  if (out.startsWith(" or") || out.endsWith(" or")) {
    throw new UncompilablePredicate("an 'or' separator needs a condition on both sides");
  }
  return out;
}

/**
 * The trailing `start_delay` of the text, sound and end-mission actions.
 *
 * The editor emits it whether or not the rule carries the field: across 3024
 * editor-saved missions (29023 recompiled triggers) the four-argument form of
 * `a_out_text_delay` appears only in missions whose `trig` predates their
 * trigrules. So it is always written, defaulting to 0.
 */
function optionalDelay(rule: LuaTable): string {
  return `, ${argNumberOr(rule, "start_delay", 0)}`;
}

/**
 * Whether a rule carries a field at all. Some editor actions compile with an
 * extra argument only when the field is present, so its absence is meaningful
 * and must not be defaulted away.
 */
function has(rule: LuaTable, field: string): boolean {
  return rule[field] !== undefined;
}

function argNumber(rule: LuaTable, field: string): string {
  const value = rule[field];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new UncompilablePredicate(`'${field}' is not a number`);
  }
  return String(value);
}

function argString(rule: LuaTable, field: string): string {
  const value = rule[field];
  if (typeof value !== "string") throw new UncompilablePredicate(`'${field}' is not a string`);
  return quoteLuaString(value);
}

function argBool(rule: LuaTable, field: string, fallback: boolean): string {
  const value = rule[field];
  return (typeof value === "boolean" ? value : fallback) ? "true" : "false";
}

/** Optional string arg with a default, for fields the editor leaves out. */
function argStringOr(rule: LuaTable, field: string, fallback: string): string {
  const value = rule[field];
  return quoteLuaString(typeof value === "string" ? value : fallback);
}

/** Optional numeric arg with a default, for fields older missions may omit. */
function argNumberOr(rule: LuaTable, field: string, fallback: number): string {
  const value = rule[field];
  return String(typeof value === "number" && Number.isFinite(value) ? value : fallback);
}

/**
 * Pass a stored value through with its own type: a number compiles bare, a
 * string compiles quoted. The editor stores some arguments either way - a
 * signal flare's `bearing` is `"0"` when it is zero and `90` when it is not -
 * and DCS reads both, so the type is preserved rather than normalised.
 */
function argValue(rule: LuaTable, field: string): string {
  const value = rule[field];
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") return quoteLuaString(value);
  throw new UncompilablePredicate(`'${field}' is not a number or a string`);
}

/** A flag reference is a plain integer id or a named flag string. */
function argFlag(rule: LuaTable, field: string): string {
  const value = rule[field];
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") return quoteLuaString(value);
  throw new UncompilablePredicate(`'${field}' is not a flag id or name`);
}

/** Message text: a dictionary key resolves at runtime, a literal passes straight through. */
function argText(rule: LuaTable, field: string): string {
  const value = rule[field];
  if (typeof value !== "string") throw new UncompilablePredicate(`'${field}' is not a string`);
  return value.startsWith("DictKey_") || value === ""
    ? `getValueDictByKey(${quoteLuaString(value)})`
    : quoteLuaString(value);
}

/**
 * Condition predicate -> runtime call. Signatures captured verbatim from
 * Mission-Editor-saved missions.
 */
const CONDITION_COMPILERS: Record<string, (r: LuaTable) => string> = {
  ...tableCompilers(TABLE_CONDITIONS),
  c_time_after: (r) => `c_time_after(${argNumber(r, "seconds")})`,
  c_time_since_flag: (r) => `c_time_since_flag(${argFlag(r, "flag")}, ${argNumber(r, "seconds")})`,
  c_flag_is_true: (r) => `c_flag_is_true(${argFlag(r, "flag")})`,
  c_flag_is_false: (r) => `c_flag_is_false(${argFlag(r, "flag")})`,
  c_flag_equals: (r) => `c_flag_equals(${argFlag(r, "flag")}, ${argNumber(r, "value")})`,
  c_flag_more: (r) => `c_flag_more(${argFlag(r, "flag")}, ${argNumber(r, "value")})`,
  c_unit_in_zone: (r) => `c_unit_in_zone(${argNumber(r, "unit")}, ${argNumber(r, "zone")})`,
  c_unit_out_zone: (r) => `c_unit_out_zone(${argNumber(r, "unit")}, ${argNumber(r, "zone")})`,
  c_unit_dead: (r) => `c_unit_dead(${argNumber(r, "unit")})`,
  c_group_dead: (r) => `c_group_dead(${argNumber(r, "group")})`,
  c_group_life_less: (r) => `c_group_life_less(${argNumber(r, "group")}, ${argNumber(r, "percent")})`,
  c_part_of_group_in_zone: (r) =>
    `c_part_of_group_in_zone(${argNumber(r, "group")}, ${argNumber(r, "zone")})`,
  c_part_of_coalition_in_zone: (r) =>
    `c_part_of_coalition_in_zone(${argString(r, "coalitionlist")}, ${argNumber(r, "zone")}, ${argString(r, "unitType")})`,
  c_random_less: (r) => `c_random_less(${argNumber(r, "percent")})`,
  c_group_alive: (r) => `c_group_alive(${argNumber(r, "group")})`,
  c_unit_damaged: (r) => `c_unit_damaged(${argNumber(r, "unit")})`,
  c_all_of_group_in_zone: (r) => `c_all_of_group_in_zone(${argNumber(r, "group")}, ${argNumber(r, "zone")})`,
  c_part_of_group_out_zone: (r) =>
    `c_part_of_group_out_zone(${argNumber(r, "group")}, ${argNumber(r, "zone")})`,
  c_unit_in_zone_unit: (r) =>
    `c_unit_in_zone_unit(${argNumber(r, "unit")}, ${argNumber(r, "zone")}, ${argNumber(r, "zoneunit")})`,
  c_unit_altitude_higher: (r) => `c_unit_altitude_higher(${argNumber(r, "unit")}, ${argNumber(r, "altitude")})`,
  c_unit_altitude_higher_AGL: (r) =>
    `c_unit_altitude_higher_AGL(${argNumber(r, "unit")}, ${argNumber(r, "altitude")})`,
  c_unit_altitude_lower_AGL: (r) => `c_unit_altitude_lower_AGL(${argNumber(r, "unit")}, ${argNumber(r, "altitude")})`,
  c_unit_altitude_lower: (r) => `c_unit_altitude_lower(${argNumber(r, "unit")}, ${argNumber(r, "altitude")})`,
  c_missile_in_zone: (r) =>
    `c_missile_in_zone(${argWeaponSelector(r, "typemissile")}, ${argNumber(r, "nummissiles")}, ${argNumber(r, "zone")})`,
  c_bomb_in_zone: (r) =>
    `c_bomb_in_zone(${argWeaponSelector(r, "typebomb")}, ${argNumber(r, "numbombs")}, ${argNumber(r, "zone")})`,
  // `or` emits no call of its own: compileTrig joins around it (see OR_MARKER).
  or: () => OR_MARKER,
};

/** The separator `or` compiles to, recognised by the condition join. */
const OR_MARKER = "or";

/**
 * The editor joins the four-number weapon selector with dots into ONE string
 * argument (`"4.4.11.125"`). Older missions carry a single number there instead;
 * that form has no oracle record, so it is refused and the existing compiled
 * entry is preserved rather than rewritten from a guess.
 */
function argWeaponSelector(rule: LuaTable, field: string): string {
  const table = asTable(rule[field]);
  if (!table) throw new UncompilablePredicate(`'${field}' is not a weapon selector table`);
  const numbers = Object.keys(table)
    .map(Number)
    .sort((a, b) => a - b)
    .map((k) => table[k]);
  if (!numbers.length) throw new UncompilablePredicate(`'${field}' is empty`);
  if (numbers.some((n) => typeof n !== "number" || !Number.isFinite(n))) {
    throw new UncompilablePredicate(`'${field}' holds a non-numeric entry`);
  }
  return quoteLuaString(numbers.join("."));
}

/** A resource reference resolves through the mission's mapResource at runtime. */
function argResource(rule: LuaTable, field: string): string {
  const value = rule[field];
  if (typeof value !== "string") throw new UncompilablePredicate(`'${field}' is not a resource key`);
  return `getValueResourceByKey(${quoteLuaString(value)})`;
}

/**
 * `a_set_ATC_silent_mode` names its object kind in `data.type`. Only
 * `airdromeId` appears in any editor-saved mission available here, so any other
 * kind is refused instead of being written from a guess.
 */
function argAtcObjectKey(rule: LuaTable): string {
  const type = asTable(rule["data"])?.["type"];
  if (type !== "airdromeId") {
    throw new UncompilablePredicate(`unsupported a_set_ATC_silent_mode object type '${String(type)}'`);
  }
  return "airdromeId";
}

/** Radio menu labels sit in `radiotext`, not `text`. */
function argRadioText(rule: LuaTable): string {
  return argText(rule, "radiotext");
}

/** Action predicate -> runtime call. Same provenance as the conditions above. */
const ACTION_COMPILERS: Record<string, (a: LuaTable) => string> = {
  ...tableCompilers(TABLE_ACTIONS),
  a_out_text_delay: (a) =>
    `a_out_text_delay(${argText(a, "text")}, ${argNumber(a, "seconds")}, ${argBool(a, "clearview", false)}${optionalDelay(a)})`,
  a_out_text_delay_s: (a) =>
    `a_out_text_delay_s(${argString(a, "coalitionlist")}, ${argText(a, "text")}, ${argNumber(a, "seconds")}, ${argBool(a, "clearview", false)}${optionalDelay(a)})`,
  // Unlike the other per-audience messages this one DOES take a delay: the
  // editor emits a fifth argument here too (the repo previously recorded the
  // opposite, from a narrower corpus).
  a_out_text_delay_g: (a) =>
    `a_out_text_delay_g(${argNumber(a, "group")}, ${argText(a, "text")}, ${argNumber(a, "seconds")}, ` +
    `${argBool(a, "clearview", false)}${optionalDelay(a)})`,
  a_set_flag: (a) => `a_set_flag(${argFlag(a, "flag")})`,
  a_set_flag_value: (a) => `a_set_flag_value(${argFlag(a, "flag")}, ${argNumber(a, "value")})`,
  a_clear_flag: (a) => `a_clear_flag(${argFlag(a, "flag")})`,
  a_activate_group: (a) => `a_activate_group(${argNumber(a, "group")})`,
  a_deactivate_group: (a) => `a_deactivate_group(${argNumber(a, "group")})`,
  a_group_on: (a) => `a_group_on(${argNumber(a, "group")})`,
  a_group_off: (a) => `a_group_off(${argNumber(a, "group")})`,
  a_group_resume: (a) => `a_group_resume(${argNumber(a, "group")})`,
  a_explosion: (a) =>
    `a_explosion(${argNumber(a, "zone")}, ${argNumberOr(a, "altitude", 1)}, ${argNumber(a, "volume")})`,
  a_effect_smoke: (a) =>
    `a_effect_smoke(${argNumber(a, "zone")}, ${argNumber(a, "preset")}, ${argNumber(a, "density")}, ${argString(a, "name")})`,
  a_signal_flare: (a) =>
    `a_signal_flare(${argNumber(a, "zone")}, ${argNumberOr(a, "altitude", 1)}, ${argString(a, "color")}, ${argValue(a, "bearing")})`,
  a_out_text_delay_u: (a) =>
    `a_out_text_delay_u(${argNumber(a, "unit")}, ${argText(a, "text")}, ${argNumber(a, "seconds")}, ${argBool(a, "clearview", false)}${optionalDelay(a)})`,
  a_out_text_delay_c: (a) =>
    `a_out_text_delay_c(${argNumber(a, "countrylist")}, ${argText(a, "text")}, ${argNumber(a, "seconds")}, ${argBool(a, "clearview", false)}${optionalDelay(a)})`,
  a_set_flag_random: (a) =>
    `a_set_flag_random(${argFlag(a, "flag")}, ${argNumber(a, "min_value")}, ${argNumber(a, "max_value")})`,
  a_end_mission: (a) =>
    `a_end_mission(${argString(a, "winner")}, ${argText(a, "text")}${optionalDelay(a)})`,

  // --- radio menu ---
  a_add_radio_item: (a) =>
    `a_add_radio_item(${argRadioText(a)}, ${argFlag(a, "flag")}, ${argNumberOr(a, "value", 1)})`,
  a_add_radio_item_for_group: (a) =>
    `a_add_radio_item_for_group(${argNumber(a, "group")}, ${argRadioText(a)}, ${argFlag(a, "flag")}, ${argNumberOr(a, "value", 1)})`,
  a_remove_radio_item: (a) => `a_remove_radio_item(${argRadioText(a)})`,
  a_remove_radio_item_for_group: (a) =>
    `a_remove_radio_item_for_group(${argNumber(a, "group")}, ${argRadioText(a)})`,

  // --- sound and radio ---
  a_out_sound: (a) => `a_out_sound(${argResource(a, "file")}${optionalDelay(a)})`,
  a_out_sound_s: (a) =>
    `a_out_sound_s(${argString(a, "coalitionlist")}, ${argResource(a, "file")}${optionalDelay(a)})`,
  a_out_sound_u: (a) =>
    `a_out_sound_u(${argNumber(a, "unit")}, ${argResource(a, "file")}${optionalDelay(a)})`,
  a_out_sound_g: (a) =>
    `a_out_sound_g(${argNumber(a, "group")}, ${argResource(a, "file")}${optionalDelay(a)})`,
  a_out_sound_stop: () => `a_out_sound_stop()`,
  // Despite the `c_` name these are ACTIONS: DCS stores them in a trigrule's
  // `actions` array, not its `rules`.
  // `flag_back` is a flag reference like any other: the editor writes it as a
  // string in its own missions, so the stored type is preserved rather than
  // forced to a number (which defaulted a real `"0"` away to 999).
  c_start_wait_for_user: (a) =>
    `c_start_wait_for_user(${argFlag(a, "flag")}, ${has(a, "flag_back") ? argFlag(a, "flag_back") : "999"})`,
  c_stop_wait_for_user: () => `c_stop_wait_for_user()`,
  /**
   * Three lengths, two of them field-driven and one not.
   *
   * Eight arguments is the base. The editor adds `mic_effects` and
   * `squelch_effects` when the rule carries them, then a subtitle argument when
   * it carries `text`. It ALSO writes a twelfth argument in some missions whose
   * specs are identical to eleven-argument ones, so that one is a DCS-version
   * artefact nothing in the rule explains - it is never emitted here, and the
   * eleven-argument form it rewrites to is the editor's own output too.
   */
  a_radio_transmission: (a) => {
    const base =
      `a_radio_transmission(${argResource(a, "file")}, ${argNumber(a, "zone")}, ${argBool(a, "modulation", true)}, ` +
      `${argBool(a, "loop", false)}, ${megahertzToHertz(a)}, ${argNumber(a, "power")}, ${argString(a, "name")}, ` +
      `${argNumberOr(a, "start_delay", 0)}`;
    const effects =
      has(a, "mic_effects") || has(a, "squelch_effects")
        ? `, ${argBool(a, "mic_effects", true)}, ${argBool(a, "squelch_effects", true)}`
        : "";
    const subtitle = has(a, "text") ? `, ${argText(a, "text")}` : "";
    return `${base}${effects}${subtitle})`;
  },

  // --- scripting ---
  a_do_script: (a) => `a_do_script(${argString(a, "text")})`,
  a_do_script_file: (a) => `a_do_script_file(${argResource(a, "file")})`,
  a_explosion_unit: (a) => `a_explosion_unit(${argNumber(a, "unit")}, ${argNumber(a, "volume")})`,
  // The marker's `name` is the only field-driven argument here: the corpus has
  // both three- and four-argument calls for specs with the SAME fields (871 to
  // 547), so the fourth is a DCS-version difference, and it is written only when
  // the rule actually carries a name.
  a_explosion_marker: (a) =>
    `a_explosion_marker(${argNumber(a, "zone")}, ${argNumberOr(a, "altitude", 1)}, ${argStringOr(a, "color", "0")}` +
    `${has(a, "name") ? `, ${argString(a, "name")}` : ""})`,
  a_explosion_marker_unit: (a) =>
    `a_explosion_marker_unit(${argNumber(a, "unit")}, ${argStringOr(a, "color", "0")}` +
    `${has(a, "name") ? `, ${argString(a, "name")}` : ""})`,
  a_signal_flare_unit: (a) =>
    `a_signal_flare_unit(${argNumber(a, "unit")}, ${argStringOr(a, "color", "0")}, ${argValue(a, "bearing")})`,
  a_out_picture_s: (a) =>
    `a_out_picture_s(${argString(a, "coalitionlist")}, ${argResource(a, "file")}, ${argNumber(a, "seconds")}, ` +
    `${argBool(a, "clearview", false)}, ${argNumberOr(a, "start_delay", 0)}, ${argString(a, "horzAlignment")}, ` +
    `${argString(a, "vertAlignment")}, ${argNumber(a, "size")}, ${argString(a, "size_units")})`,
  a_mark_to_all: (a) =>
    `a_mark_to_all(${argNumber(a, "value")}, ${argText(a, "text")}, ${argNumber(a, "zone")}, ` +
    `${argBool(a, "readonly", false)}, ${argText(a, "comment")})`,
  a_add_radio_item_for_coalition: (a) =>
    `a_add_radio_item_for_coalition(${argString(a, "coalitionlist")}, ${argRadioText(a)}, ${argFlag(a, "flag")}, ${argNumber(a, "value")})`,
  // The object is written as an inline table keyed by the `data.type` the rule
  // names, which is `airdromeId` in every editor-saved record available here.
  a_set_ATC_silent_mode: (a) =>
    `a_set_ATC_silent_mode({${argAtcObjectKey(a)}=${argNumber(a, "object")}}, ${argBool(a, "silent", true)})`,
  a_shelling_zone: (a) =>
    `a_shelling_zone(${argNumber(a, "zone")}, ${argNumber(a, "TNT")}, ${argNumber(a, "shells_count")})`,
  a_zone_increment_resize: (a) =>
    `a_zone_increment_resize(${argNumber(a, "zone")}, ${argNumber(a, "meters")})`,
  a_ai_task: (a) => `a_ai_task(${argTaskPair(a, "ai_task")})`,
  a_set_ai_task: (a) => `a_set_ai_task(${argTaskPair(a, "set_ai_task")})`,
};

/** `a_radio_transmission` stores MHz in the rule but takes Hz in the compiled call. */
function megahertzToHertz(rule: LuaTable): string {
  const mhz = rule["frequency"];
  if (typeof mhz !== "number" || !Number.isFinite(mhz)) {
    throw new UncompilablePredicate("'frequency' is not a number");
  }
  return String(Math.round(mhz * 1000));
}

/** `if cond() then actions() end` — the wiring the ME emits for most trigger types. */
function plainFunc(index: number): string {
  return `if mission.trig.conditions[${index}]() then mission.trig.actions[${index}]() end`;
}

/** `triggerFront` fires once per false->true transition, latched through `trig.flag`. */
function edgeFunc(index: number): string {
  return (
    `if mission.trig.conditions[${index}]() then ` +
    `if not mission.trig.flag[${index}] then mission.trig.actions[${index}](); ` +
    `mission.trig.flag[${index}] = true;end; else mission.trig.flag[${index}] = false; end;`
  );
}

function ensureTrigTables(mission: LuaTable): Record<string, LuaTable> {
  const trig = (mission["trig"] ??= {}) as LuaTable;
  const section = (key: string): LuaTable => (trig[key] ??= {}) as LuaTable;
  return {
    conditions: section("conditions"),
    actions: section("actions"),
    func: section("func"),
    funcStartup: section("funcStartup"),
    flag: section("flag"),
    custom: section("custom"),
    customStartup: section("customStartup"),
    events: section("events"),
  };
}

export interface CompileTrigResult {
  /** trigrule indices whose compiled `trig` entries were (re)written. */
  compiled: number[];
  /** trigrule indices left untouched because a predicate has no verified mapping. */
  skipped: number[];
}

/**
 * Compile `mission.trigrules` into the runtime `mission.trig` tables so triggers
 * fire when the `.miz` is flown directly, without a Mission Editor round-trip.
 *
 * Indices using a predicate we have no ground-truth mapping for are reported in
 * `skipped` and their existing compiled entries are left exactly as they are —
 * regenerating them from a guess would break triggers that already work.
 */
export function compileTrig(mission: LuaTable): CompileTrigResult {
  const trig = ensureTrigTables(mission);
  const compiled: number[] = [];
  const skipped: number[] = [];

  luaArray(mission["trigrules"]).forEach((rule, i) => {
    const index = i + 1;
    const type = rule["predicate"];

    // An event-driven trigger (ME "event" field, e.g. eventlist="shot") is wired
    // into mission.trig.events[<event>][i] with its own disarm, not func[i]. We
    // have no oracle for that wiring, so leave its compiled Lua exactly as it is.
    if (hasEventList(rule)) {
      skipped.push(index);
      return;
    }

    let condition: string;
    let action: string;
    try {
      const conditions = luaArray(rule["rules"]).map((c) => {
        const compile = CONDITION_COMPILERS[String(c["predicate"])];
        if (!compile) throw new UncompilablePredicate(String(c["predicate"]));
        return compile(c);
      });
      const actions = luaArray(rule["actions"]).map((a) => {
        const compile = ACTION_COMPILERS[String(a["predicate"])];
        if (!compile) throw new UncompilablePredicate(String(a["predicate"]));
        return compile(a);
      });
      // No conditions means "always", which the ME compiles to `return(true)`.
      condition = conditions.length === 0 ? "return(true)" : `return(${joinConditions(conditions)} )`;
      action = actions.map((call) => `${call};`).join("");
    } catch (err) {
      if (err instanceof UncompilablePredicate) {
        skipped.push(index);
        return;
      }
      throw err;
    }

    // A `triggerOnce` disarms itself by clearing its own func slot.
    if (type === "triggerOnce") action += ` mission.trig.func[${index}]=nil;`;

    trig.conditions[index] = condition;
    trig.actions[index] = action;
    trig.flag[index] = true;

    if (type === "triggerStart") {
      trig.funcStartup[index] = plainFunc(index);
      delete trig.func[index];
    } else {
      trig.func[index] = type === "triggerFront" ? edgeFunc(index) : plainFunc(index);
      delete trig.funcStartup[index];
    }
    compiled.push(index);
  });

  return { compiled, skipped };
}

export interface TriggerArgs {
  type: TriggerType;
  comment?: string;
  conditions: ConditionSpec[];
  actions: ActionSpec[];
}

/**
 * Add a mission trigger, writing both the Mission Editor's structured form
 * (`trigrules`) and the compiled runtime form (`trig`), so the trigger fires
 * without opening the mission in the editor first.
 *
 * Pass the session `dictionary` so message text is stored the way the ME stores
 * it, behind a `DictKey_...`. Group/unit/zone names are resolved to DCS ids here
 * and an unknown name throws rather than producing a silently dead trigger.
 */
export function addTrigger(mission: LuaTable, args: TriggerArgs, dictionary?: LuaTable): number {
  const trigrules = (mission["trigrules"] ??= {}) as LuaTable;
  const rules: LuaTable = {};
  args.conditions.forEach((c, i) => {
    rules[i + 1] = conditionRule(mission, c, dictionary);
  });
  const actions: LuaTable = {};
  args.actions.forEach((a, i) => {
    actions[i + 1] = actionRule(mission, a, dictionary);
  });
  const index = nextIndex(trigrules);
  trigrules[index] = {
    predicate: TRIGGER_PREDICATE[args.type],
    comment: args.comment ?? "",
    colorItem: "0x00ff00ff",
    eventlist: "",
    rules,
    actions,
  };
  // compileTrig leaves a trigger it cannot compile alone, which is right for imported
  // triggers but would make a NEW one silently dead (a leading 'or' once did exactly that).
  if (compileTrig(mission).skipped.includes(index)) {
    delete trigrules[index];
    let reason = "it cannot be compiled";
    try { joinConditions(luaArray(rules).map((c) => c["predicate"] === "or" ? OR_MARKER : "x")); }
    catch (err) { reason = (err as Error).message; }
    throw new Error(`Trigger not added: ${reason}`);
  }
  return index;
}

/** True when a trigrule is bound to a world event (ME "event" field). */
function hasEventList(rule: LuaTable): boolean {
  const events = rule["eventlist"];
  return typeof events === "string" ? events.trim() !== "" : events !== undefined && events !== null;
}

/** Predicates of a trigrule this server cannot compile, if any. */
function uncompilablePredicates(rule: LuaTable): string[] {
  const missing: string[] = [];
  if (hasEventList(rule)) missing.push(`eventlist "${String(rule["eventlist"])}"`);
  for (const c of luaArray(rule["rules"])) {
    if (!CONDITION_COMPILERS[String(c["predicate"])]) missing.push(String(c["predicate"]));
  }
  for (const a of luaArray(rule["actions"])) {
    if (!ACTION_COMPILERS[String(a["predicate"])]) missing.push(String(a["predicate"]));
  }
  return missing;
}

/** Shift every `trig.<section>[k]` with k > index down by one, dropping k == index. */
function shiftTrigSection(section: LuaTable | undefined, index: number): LuaTable | undefined {
  if (!section) return undefined;
  const out: LuaTable = {};
  for (const [key, value] of Object.entries(section)) {
    const k = Number(key);
    if (!Number.isInteger(k)) {
      out[key] = value;
    } else if (k < index) {
      out[k] = value;
    } else if (k > index) {
      out[k - 1] = value;
    }
  }
  return out;
}

/**
 * Remove trigger #index from both `trigrules` and the compiled `trig` tables.
 *
 * Every later trigger moves down one slot, and its compiled Lua names its own
 * slot (`mission.trig.func[i]=nil`, `trig.flag[i]`), so each one must be
 * recompiled. A later trigger that uses a predicate with no verified compiler
 * cannot be safely renumbered — rewriting its compiled Lua from a guess is
 * exactly what compileTrig refuses to do — so removal is refused instead, and
 * the editor is the right tool for that mission. Removing the LAST trigger, or
 * any trigger after which everything is compilable, is always safe.
 */
export function removeTrigger(mission: LuaTable, index: number): { removed: string; recompiled: number[] } {
  const trigrules = asTable(mission["trigrules"]);
  const rules = luaArray(trigrules);
  if (!trigrules || index < 1 || index > rules.length) {
    throw new Error(`No trigger #${index}; this mission has ${rules.length}.`);
  }
  for (let j = index + 1; j <= rules.length; j++) {
    const missing = uncompilablePredicates(rules[j - 1]);
    if (missing.length) {
      throw new Error(
        `Cannot remove trigger #${index}: trigger #${j} ('${String(rules[j - 1]["comment"] ?? "")}') uses ` +
          `${[...new Set(missing)].join(", ")}, which this server has no verified compiler for. Removing ` +
          `#${index} would renumber #${j} and break its compiled Lua. Remove it in the Mission Editor instead.`
      );
    }
  }
  const trig = asTable(mission["trig"]);
  for (const key of ["custom", "customStartup", "events"]) {
    const section = asTable(trig?.[key]);
    const occupied = Object.keys(section ?? {})
      .map(Number)
      .filter((k) => Number.isInteger(k) && k > index);
    if (occupied.length) {
      throw new Error(
        `Cannot remove trigger #${index}: mission.trig.${key} has entries for later triggers ` +
          `(${occupied.join(", ")}) whose format is not verified. Remove it in the Mission Editor instead.`
      );
    }
  }

  const removed = String(rules[index - 1]["comment"] ?? "");
  const next: LuaTable = {};
  rules.filter((_, i) => i !== index - 1).forEach((r, i) => {
    next[i + 1] = r;
  });
  mission["trigrules"] = next;
  if (trig) {
    for (const key of ["conditions", "actions", "func", "funcStartup", "flag", "custom", "customStartup", "events"]) {
      const shifted = shiftTrigSection(asTable(trig[key]), index);
      if (shifted) trig[key] = shifted;
    }
  }
  const { compiled } = compileTrig(mission);
  return { removed, recompiled: compiled.filter((i) => i >= index) };
}

/** Change a trigger's type and/or comment, recompiling its runtime wiring. */
export function updateTrigger(
  mission: LuaTable,
  index: number,
  changes: { type?: TriggerType; comment?: string }
): void {
  const rule = asTable(asTable(mission["trigrules"])?.[index]);
  if (!rule) throw new Error(`No trigger #${index} in this mission`);
  if (changes.type) {
    const missing = uncompilablePredicates(rule);
    if (missing.length) {
      throw new Error(
        `Trigger #${index} uses ${[...new Set(missing)].join(", ")}, which this server cannot compile; ` +
          `changing its type would leave the compiled Lua wired for the old type.`
      );
    }
    rule["predicate"] = TRIGGER_PREDICATE[changes.type];
  }
  if (changes.comment !== undefined) rule["comment"] = changes.comment;
  compileTrig(mission);
}

/** Find a trigger by its Mission Editor comment. Returns the 1-based index. */
export function findTriggerByComment(mission: LuaTable, comment: string): number | undefined {
  const rules = luaArray(mission["trigrules"]);
  for (let i = 0; i < rules.length; i++) {
    if (rules[i]["comment"] === comment) return i + 1;
  }
  return undefined;
}

/**
 * Append actions to an existing trigger, preserving order.
 *
 * Actions inside one trigger compile into a single Lua chunk that runs top to
 * bottom, which is the only ordering DCS actually guarantees: `trig.func` and
 * `trig.funcStartup` are walked with `pairs`, so SEPARATE triggers have no
 * defined order between them. Anything order-dependent — loading MIST before
 * Skynet, for instance — must therefore live in one trigger.
 */
export function appendTriggerActions(
  mission: LuaTable,
  index: number,
  actions: ActionSpec[],
  dictionary?: LuaTable
): number {
  const rule = asTable(asTable(mission["trigrules"])?.[index]);
  if (!rule) throw new Error(`No trigger #${index} in this mission`);
  const existing = (rule["actions"] ??= {}) as LuaTable;
  let next = nextIndex(existing);
  for (const action of actions) {
    existing[next++] = actionRule(mission, action, dictionary);
  }
  compileTrig(mission);
  return next - 1;
}

/** Full replacement at a stable index; unrelated structured/compiled triggers remain untouched. */
export function replaceTrigger(mission: LuaTable, dictionary: LuaTable, index: number, spec: TriggerArgs): void {
  const copy = structuredClone(mission), dict = structuredClone(dictionary);
  const table = asTable(copy.trigrules);
  if (!table || !asTable(table[index])) throw new Error(`No trigger #${index}`);
  for (const section of ['custom', 'customStartup', 'events']) if (asTable(asTable(copy.trig)?.[section])?.[index] !== undefined)
    throw new Error(`Cannot safely replace trigger with opaque ${section} runtime data`);
  const temporary = addTrigger(copy, spec, dict);
  table[index] = table[temporary]; delete table[temporary];
  for (const section of Object.values(asTable(copy.trig) ?? {})) { const values = asTable(section); if (values) delete values[temporary]; }
  compileTrig(copy);
  Object.assign(mission, copy); Object.assign(dictionary, dict);
}

/** Discoverable scope of the captured compiler, not a claim to implement every DCS predicate. */
export function triggerCapabilities() {
  return { types: Object.keys(TRIGGER_PREDICATE), conditions: Object.keys(CONDITION_COMPILERS), actions: Object.keys(ACTION_COMPILERS),
    policy: "Only mappings backed by the project's Mission Editor oracle are emitted; unknown imported compiled triggers are preserved" };
}
