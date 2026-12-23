/**
 * Trigger conditions and actions whose compiled call is simply the rule's fields in a fixed order.
 *
 * One row gives the rule that is written, the compiled Lua, the tool's schema and the references a removal
 * must respect. The argument orders were measured: for each predicate, every (rule, compiled call) pair in
 * the editor-saved missions on hand was compared field by field, and tests/fixtures/trig-oracle.json holds
 * a recorded pair for each. Do not add a row without one.
 */

/**
 * How an argument is given, stored and compiled.
 *  unit / group / zone: a name, stored as its id. flag: a number or a flag name. side: "red" / "blue" / "neutrals".
 *  sideId: the same, stored as DCS's coalition number. text: shown text, stored behind a dictionary key.
 *  radio: the same for an F10 menu label. resource: an embedded file. numberText: a number the editor stores as text.
 */
export type ArgType =
  | "unit" | "group" | "zone" | "flag" | "side" | "sideId" | "unitType" | "text" | "comment" | "radio" | "resource"
  | "number" | "numberText" | "string" | "boolean";

export interface TriggerArg {
  /** Name in the tool. */
  name: string;
  /** Field in the trigger rule. */
  field: string;
  type: ArgType;
  /** Used when the argument is left out; an argument without one is required. */
  fallback?: string | number | boolean;
}

type Row = readonly [name: string, field: string, type: ArgType, fallback?: string | number | boolean];
const row = <K extends string>(kind: K, predicate: string, ...args: Row[]) => ({
  kind,
  predicate,
  args: args.map(([name, field, type, fallback]): TriggerArg => ({ name, field, type, fallback })),
});

const unit: Row = ["unit", "unit", "unit"];
const group: Row = ["group", "group", "group"];
const zone: Row = ["zone", "zone", "zone"];
const flag: Row = ["flag", "flag", "flag"];
const coalition: Row = ["coalition", "coalitionlist", "side"];
const unitType: Row = ["unitType", "unitType", "unitType", "ALL"];
/** The cockpit actions end in the name of a cockpit plug-in, which every real mission leaves empty. */
const plugin: Row = ["plugin", "COCKPIT_ADDITIONAL_PLUGIN", "string", ""];
const highlight: Row = ["id", "highlight_id", "number"];
const picture: Row[] = [
  ["resourceKey", "file", "resource"],
  ["seconds", "seconds", "number", 10],
  ["clearview", "clearview", "boolean", false],
  ["delaySeconds", "start_delay", "number", 0],
  ["horizontalAlignment", "horzAlignment", "numberText", 0],
  ["verticalAlignment", "vertAlignment", "numberText", 0],
  ["size", "size", "number", 15],
  ["sizeUnits", "size_units", "numberText", 0],
];
const mark: Row[] = [["id", "value", "number"], ["text", "text", "text"], zone];
const markEnd: Row[] = [["readonly", "readonly", "boolean", false], ["comment", "comment", "comment", ""]];

export const TABLE_CONDITIONS = [
  row("unit_alive", "c_unit_alive", unit),
  row("unit_speed_lower", "c_unit_speed_lower", unit, ["speedMps", "speedU", "number"]),
  row("unit_speed_higher", "c_unit_speed_higher", unit, ["speedMps", "speedU", "number"]),
  row("unit_life_less", "c_unit_life_less", unit, ["percent", "percent", "number"]),
  row("unit_heading", "c_unit_heading", unit, ["min", "min_unit_heading", "number"], ["max", "max_unit_heading", "number"]),
  row("unit_pitch", "c_unit_pitch", unit, ["min", "min_unit_pitch", "numberText"], ["max", "max_unit_pitch", "numberText"]),
  row("unit_bank", "c_unit_bank", unit, ["min", "min_unit_bank", "numberText"], ["max", "max_unit_bank", "numberText"]),
  row("unit_vertical_speed", "c_unit_vertical_speed", unit, ["min", "min_unit_vertical_speed", "numberText"], ["max", "max_unit_vertical_speed", "numberText"]),
  row("unit_hit", "c_unit_hit", unit, ["hits", "numhits", "number", 1]),
  row("unit_out_zone_unit", "c_unit_out_zone_unit", unit, zone, ["zoneUnit", "zoneunit", "unit"]),
  row("unit_argument_in_range", "c_unit_argument_in_range", unit, ["argument", "argument", "number"], ["min", "_min", "number"], ["max", "_max", "number"]),
  row("all_of_group_out_zone", "c_all_of_group_out_zone", group, zone),
  row("all_of_coalition_in_zone", "c_all_of_coalition_in_zone", coalition, zone, unitType),
  row("all_of_coalition_out_zone", "c_all_of_coalition_out_zone", coalition, zone, unitType),
  row("part_of_coalition_out_zone", "c_part_of_coalition_out_zone", coalition, zone, unitType),
  row("coalition_has_airdrome", "c_coalition_has_airdrome", ["coalition", "coalitionlist", "sideId"], ["airdromeId", "airdromelist", "number"]),
  row("dead_zone", "c_dead_zone", zone),
  row("cargo_unhooked_in_zone", "c_cargo_unhooked_in_zone", ["cargo", "cargo", "unit"], zone),
  row("flag_less", "c_flag_less", flag, ["value", "value", "number"]),
  row("flag_less_flag", "c_flag_less_flag", flag, ["flag2", "flag2", "flag"]),
  row("time_before", "c_time_before", ["seconds", "seconds", "number"]),
  row("absolute_time_after", "c_absolute_time_after", ["seconds", "seconds", "number"]),
  row("mission_score_higher", "c_mission_score_higher", coalition, ["score", "score", "number"]),
  row("mission_score_lower", "c_mission_score_lower", coalition, ["score", "score", "number"]),
  row("player_score_more", "c_player_score_more", ["score", "scores", "number"]),
  row("lua_predicate", "c_predicate", ["text", "text", "text"]),
  row("cockpit_argument_in_range", "c_argument_in_range", ["argument", "argument", "number"], ["min", "_min", "number"], ["max", "_max", "number"], plugin),
  row("cockpit_param_equal_to", "c_cockpit_param_equal_to", ["param", "cockpit_param", "string"], ["value", "value_text", "string"]),
  row("cockpit_param_in_range", "c_cockpit_param_in_range", ["param", "cockpit_param", "string"], ["min", "_min2", "number"], ["max", "_max2", "number"]),
  row("cockpit_text_equal_to", "c_indication_txt_equal_to", ["indicator", "indicator_id", "number"], ["element", "element_name", "string"], ["value", "element_value", "string"]),
] as const;

export const TABLE_ACTIONS = [
  row("increase_flag", "a_inc_flag", flag, ["value", "value", "number", 1]),
  row("decrease_flag", "a_dec_flag", flag, ["value", "value", "number", 1]),
  row("group_stop", "a_group_stop", group),
  row("group_formation", "a_fall_in_template", group, ["template", "template", "string"]),
  row("unit_off", "a_unit_off", unit),
  row("unit_emission_on", "a_unit_emission_on", unit),
  row("unit_emission_off", "a_unit_emission_off", unit),
  row("unit_set_life", "a_unit_set_life_percentage", unit, ["percent", "life_percents", "number"]),
  row("remove_scenery", "a_remove_scene_objects", zone, ["mask", "objects_mask", "number", 0]),
  row("destroy_scenery", "a_scenery_destruction_zone", zone, ["percent", "destruction_level", "number", 100]),
  row("illumination_bomb", "a_illumination_bomb", zone, ["altitudeMetres", "altitude", "number"]),
  row("stop_smoke", "a_effect_smoke_stop", ["name", "name", "string"]),
  row("sound_to_country", "a_out_sound_c", ["countryId", "countrylist", "number"], ["resourceKey", "file", "resource"], ["delaySeconds", "start_delay", "number", 0]),
  row("stop_radio_transmission", "a_stop_radio_transmission", ["name", "name", "string"]),
  row("remove_radio_item_for_coalition", "a_remove_radio_item_for_coalition", coalition, ["text", "radiotext", "radio"]),
  row("picture", "a_out_picture", ...picture),
  row("picture_to_group", "a_out_picture_g", group, ...picture),
  row("stop_picture", "a_out_picture_stop"),
  row("mark_to_coalition", "a_mark_to_coalition", ...mark, coalition, ...markEnd),
  row("mark_to_group", "a_mark_to_group", ...mark, group, ...markEnd),
  row("remove_mark", "a_remove_mark", ["id", "value", "number"]),
  row("show_drawings", "a_user_draw_show", coalition, ["role", "rolelist", "string"]),
  row("set_drawing_visible", "a_set_visible_draw", ["drawing", "drawObject", "string"], ["visible", "value", "boolean", true]),
  row("load_mission", "a_load_mission", ["mission", "file", "string"]),
  row("set_failure", "a_set_failure", ["failure", "failure", "string"], ["percent", "probability", "number", 100], ["withinMinutes", "random_pause", "number", 0]),
  row("show_route_gates", "a_show_route_gates_for_unit", unit, ["value", "flag", "flag"]),
  row("set_route_gate", "a_route_gates_set_current_point", unit, ["number", "number", "number"]),
  row("press_command", "a_set_command", ["command", "command", "number"]),
  row("set_command_value", "a_set_command_with_value", ["command", "command", "number"], ["value", "value", "number"]),
  row("listen_for_command", "a_start_listen_command", ["command", "command", "number"], flag, ["hits", "hit_count", "number", 1],
    ["min", "min_value", "number", -1000000], ["max", "max_value", "number", 1000000], ["device", "cockpit_device", "number", 0]),
  row("cockpit_click", "a_cockpit_perform_clickable_action", ["device", "cockpit_device", "number"], ["command", "command", "number"], ["value", "value", "number"], plugin),
  row("cockpit_highlight", "a_cockpit_highlight", highlight, ["element", "element_name", "string"], ["size", "size_of_box", "number", 0], plugin),
  row("cockpit_highlight_position", "a_cockpit_highlight_position", highlight,
    ["x", "in_cockpit_position_x", "number"], ["y", "in_cockpit_position_y", "number"], ["z", "in_cockpit_position_z", "number"],
    ["sizeX", "size_of_box_x", "number"], ["sizeY", "size_of_box_y", "number"], ["sizeZ", "size_of_box_z", "number"]),
  row("cockpit_highlight_indication", "a_cockpit_highlight_indication", highlight, ["indicator", "indicator_id", "number"], ["element", "element_name", "string"], ["size", "size_of_box", "number", 0], plugin),
  row("cockpit_remove_highlight", "a_cockpit_remove_highlight", highlight),
  row("cockpit_lock_seat", "a_cockpit_lock_player_seat", ["number", "number", "number"]),
  row("cockpit_push_actor", "a_cockpit_push_actor", ["number", "number", "number"]),
  row("lock_controls_synchronization", "a_prevent_controls_synchronization", ["value", "value", "boolean", true]),
] as const;

type Listed<T extends readonly { kind: string }[]> = { kind: T[number]["kind"]; [argument: string]: unknown };
export type TableCondition = Listed<typeof TABLE_CONDITIONS>;
export type TableAction = Listed<typeof TABLE_ACTIONS>;

export interface TableRow { kind: string; predicate: string; args: TriggerArg[] }
export const TABLE_ROWS: readonly TableRow[] = [...TABLE_CONDITIONS, ...TABLE_ACTIONS];
export const ROW_BY_KIND = new Map(TABLE_ROWS.map((r) => [r.kind, r]));
export const ROW_BY_PREDICATE = new Map(TABLE_ROWS.map((r) => [r.predicate, r]));
