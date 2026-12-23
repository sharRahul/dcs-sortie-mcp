/**
 * Real missions as tool calls: how every part of a mission saved by the Mission Editor is written with this server's own
 * tools, a rebuild of a whole mission that way, and a field-by-field comparison of the result.
 *
 * This is how the server is measured against real missions (scripts/dev/replicate-missions.ts) and how any agent can
 * learn from one: dcs_miz_explain gives the calls, dcs_miz_rebuild runs them.
 */
import { readMizArchive } from "./archive.js";
import { ICON_FILES } from "./drawings.js";
import { editorFields } from "./editor-fields.js";
import { allGroups } from "./lookup.js";
import { luaArray, parseLuaAssignment } from "./lua.js";
import { ROW_BY_PREDICATE } from "./trigger-table.js";

export interface Loaded { file: string; mission: any; words: any; resources: any; groups: any[]; bySomeoneElse: boolean }

export async function loadMission(file: string): Promise<Loaded> {
  const { entries } = await readMizArchive(file);
  const table = (entry: string, name: string): any => (entries.has(entry) ? parseLuaAssignment(entries.get(entry)!, name) : {});
  const mission = table("mission", "mission");
  // The editor fills in `options` on its first save; a file without them was written by a program, often this one.
  return { file, mission, words: table("l10n/DEFAULT/dictionary", "dictionary"), resources: table("l10n/DEFAULT/mapResource", "mapResource"), groups: [...allGroups(mission)],
    bySomeoneElse: !entries.has("options") || Object.keys(table("options", "options")).length > 0 };
}

const list = (value: any): any[] => (value && typeof value === "object" ? Object.keys(value).filter((key) => /^\d+$/.test(key)).sort((a, b) => Number(a) - Number(b)).map((key) => value[key]) : []);
/** Mission data as a client would send it: tables numbered 1..n become lists. */
function plain(value: any): any {
  if (!value || typeof value !== "object") return value;
  const keys = Object.keys(value);
  return keys.length && keys.every((key, i) => key === String(i + 1)) ? keys.map((key) => plain(value[key])) : Object.fromEntries(keys.map((key) => [key, plain(value[key])]));
}
const degrees = (radians: any) => (((Number(radians ?? 0) * 180) / Math.PI) % 360 + 360) % 360;

/** Names for ids, and what a trigger rule says in the terms of the trigger tool. */
function namesOf({ mission, words, resources, groups }: Loaded) {
  const group = new Map(groups.filter((g) => g.category !== "static").map((g) => [g.group.groupId, g.group.name]));
  const unit = new Map(groups.flatMap((g) => luaArray(g.group.units).map((u: any) => [u.unitId, u.name])));
  const zone = new Map(luaArray(mission.triggers?.zones).map((z: any) => [z.zoneId, z.name]));
  const text = (key: any) => (typeof key === "string" && /^DictKey/.test(key) && words[key] !== undefined ? words[key] : key);
  const side = (value: any) => String(value).toLowerCase();
  const file = (key: any) => (/^ResKey/.test(String(key)) ? resources[key] ?? key : key);
  function spec(rule: any): any {
    const g = () => group.get(rule.group), u = () => unit.get(rule.unit), z = () => zone.get(rule.zone);
    const say = (kind: string, more: object = {}) => ({ kind, ...more, text: text(rule.text), seconds: rule.seconds, clearview: rule.clearview === true, delaySeconds: rule.start_delay ?? 0 });
    const sound = (kind: string, more: object = {}) => ({ kind, ...more, file: file(rule.file), delaySeconds: rule.start_delay ?? 0 });
    const radio = (kind: string, more: object = {}) => ({ kind, ...more, text: text(rule.radiotext), flag: rule.flag, value: rule.value ?? 1 });
    const count = (value: any) => (value === "" || value === undefined ? undefined : Number(value));
    const build: Record<string, () => any> = {
      or: () => ({ kind: "or" }), c_time_after: () => ({ kind: "time_after", seconds: rule.seconds }), c_time_since_flag: () => ({ kind: "time_since_flag", flag: rule.flag, seconds: rule.seconds }),
      c_flag_is_true: () => ({ kind: "flag_is_true", flag: rule.flag }), c_flag_is_false: () => ({ kind: "flag_is_false", flag: rule.flag }),
      c_flag_equals: () => ({ kind: "flag_equals", flag: rule.flag, value: rule.value }), c_flag_more: () => ({ kind: "flag_more", flag: rule.flag, value: rule.value }),
      c_unit_in_zone: () => ({ kind: "unit_in_zone", unit: u(), zone: z() }), c_unit_out_zone: () => ({ kind: "unit_out_zone", unit: u(), zone: z() }),
      c_unit_in_zone_unit: () => ({ kind: "unit_in_zone_unit", unit: u(), zone: z(), zoneUnit: unit.get(rule.zoneunit) }),
      c_unit_dead: () => ({ kind: "unit_dead", unit: u() }), c_unit_damaged: () => ({ kind: "unit_damaged", unit: u() }),
      c_group_dead: () => ({ kind: "group_dead", group: g() }), c_group_alive: () => ({ kind: "group_alive", group: g() }), c_group_life_less: () => ({ kind: "group_life_less", group: g(), percent: rule.percent }),
      c_part_of_group_in_zone: () => ({ kind: "part_of_group_in_zone", group: g(), zone: z() }), c_all_of_group_in_zone: () => ({ kind: "all_of_group_in_zone", group: g(), zone: z() }), c_part_of_group_out_zone: () => ({ kind: "part_of_group_out_zone", group: g(), zone: z() }),
      c_part_of_coalition_in_zone: () => ({ kind: "part_of_coalition_in_zone", coalition: side(rule.coalitionlist), zone: z(), unitType: rule.unitType ?? "ALL" }),
      c_random_less: () => ({ kind: "random_less", percent: rule.percent }),
      c_unit_altitude_higher: () => ({ kind: "unit_altitude_higher", unit: u(), altitudeMetres: rule.altitude }), c_unit_altitude_higher_AGL: () => ({ kind: "unit_altitude_higher_agl", unit: u(), altitudeMetres: rule.altitude }),
      c_unit_altitude_lower: () => ({ kind: "unit_altitude_lower", unit: u(), altitudeMetres: rule.altitude }), c_unit_altitude_lower_AGL: () => ({ kind: "unit_altitude_lower_agl", unit: u(), altitudeMetres: rule.altitude }),
      c_missile_in_zone: () => ({ kind: "missile_in_zone", zone: z(), types: list(rule.typemissile), count: rule.nummissiles }), c_bomb_in_zone: () => ({ kind: "bomb_in_zone", zone: z(), types: list(rule.typebomb), count: rule.numbombs }),
      a_out_text_delay: () => say("message"), a_out_text_delay_s: () => say("message_to_coalition", { coalition: side(rule.coalitionlist) }), a_out_text_delay_g: () => say("message_to_group", { group: g() }),
      a_out_text_delay_u: () => say("message_to_unit", { unit: u() }), a_out_text_delay_c: () => say("message_to_country", { countryId: rule.countrylist }),
      a_set_flag: () => ({ kind: "set_flag", flag: rule.flag }), a_set_flag_value: () => ({ kind: "set_flag", flag: rule.flag, value: rule.value }), a_clear_flag: () => ({ kind: "clear_flag", flag: rule.flag }),
      a_set_flag_random: () => ({ kind: "set_flag_random", flag: rule.flag, min: rule.min_value, max: rule.max_value }),
      a_activate_group: () => ({ kind: "activate_group", group: g() }), a_deactivate_group: () => ({ kind: "deactivate_group", group: g() }), a_group_on: () => ({ kind: "group_on", group: g() }), a_group_off: () => ({ kind: "group_off", group: g() }), a_group_resume: () => ({ kind: "group_resume", group: g() }),
      a_explosion: () => ({ kind: "explode", zone: z(), power: rule.volume, altitudeMetres: rule.altitude ?? 1 }), a_explosion_unit: () => ({ kind: "explode_unit", unit: u(), power: rule.volume }),
      a_effect_smoke: () => ({ kind: "smoke", zone: z(), preset: rule.preset, density: rule.density, name: rule.name ?? "" }), a_explosion_marker: () => ({ kind: "smoke_marker", zone: z(), color: Number(rule.color ?? 0), altitudeMetres: rule.altitude ?? 1 }),
      a_explosion_marker_unit: () => ({ kind: "smoke_marker_unit", unit: u(), color: Number(rule.color ?? 0) }),
      a_signal_flare: () => ({ kind: "signal_flare", zone: z(), color: Number(rule.color), altitudeMetres: rule.altitude ?? 1, bearing: count(rule.bearing) }), a_signal_flare_unit: () => ({ kind: "signal_flare_unit", unit: u(), color: Number(rule.color ?? 0), bearing: count(rule.bearing) }),
      a_end_mission: () => ({ kind: "end_mission", winner: { RED: "red", BLUE: "blue" }[String(rule.winner).split(".").pop()!] ?? "neutrals", text: text(rule.text) || undefined, delaySeconds: rule.start_delay ?? 0 }),
      a_add_radio_item: () => radio("add_radio_item"), a_add_radio_item_for_group: () => radio("add_radio_item_for_group", { group: g() }), a_add_radio_item_for_coalition: () => radio("add_radio_item_for_coalition", { coalition: side(rule.coalitionlist) }),
      a_remove_radio_item: () => ({ kind: "remove_radio_item", text: text(rule.radiotext) }), a_remove_radio_item_for_group: () => ({ kind: "remove_radio_item_for_group", group: g(), text: text(rule.radiotext) }),
      a_out_sound: () => sound("sound"), a_out_sound_s: () => sound("sound_to_coalition", { coalition: side(rule.coalitionlist) }), a_out_sound_g: () => sound("sound_to_group", { group: g() }), a_out_sound_u: () => sound("sound_to_unit", { unit: u() }), a_out_sound_stop: () => ({ kind: "stop_sound" }),
      a_radio_transmission: () => ({ kind: "radio_transmission", file: file(rule.file), zone: z(), frequencyMHz: rule.frequency, name: rule.name, power: rule.power, modulationAM: rule.modulation !== false, loop: rule.loop === true, delaySeconds: rule.start_delay ?? 0,
        ...(rule.mic_effects === undefined ? {} : { micEffects: rule.mic_effects }), ...(rule.squelch_effects === undefined ? {} : { squelchEffects: rule.squelch_effects }) }),
      a_do_script: () => ({ kind: "do_script", text: text(rule.text) }), a_do_script_file: () => ({ kind: "do_script_file", file: file(rule.file) }),
      c_start_wait_for_user: () => ({ kind: "wait_for_user_flag", flag: rule.flag, flagBack: rule.flag_back }), c_stop_wait_for_user: () => ({ kind: "stop_wait_for_user" }),
      a_out_picture_s: () => ({ kind: "picture_to_coalition", coalition: side(rule.coalitionlist), file: file(rule.file), seconds: rule.seconds, clearview: rule.clearview === true, delaySeconds: rule.start_delay ?? 0, size: rule.size, horizontalAlignment: Number(rule.horzAlignment), verticalAlignment: Number(rule.vertAlignment), sizeUnits: Number(rule.size_units) }),
      a_mark_to_all: () => ({ kind: "mark_to_all", id: rule.value, text: text(rule.text), zone: z(), readonly: rule.readonly === true, comment: text(rule.comment) }),
      a_set_ATC_silent_mode: () => ({ kind: "set_atc_silent_mode", airdromeId: rule.object, silent: rule.silent !== false }), a_shelling_zone: () => ({ kind: "shelling_zone", zone: z(), tnt: rule.TNT, shells: rule.shells_count }), a_zone_increment_resize: () => ({ kind: "resize_zone", zone: z(), metres: rule.meters }),
      a_ai_task: () => ({ kind: "ai_task", group: group.get(rule.ai_task?.[1]), taskNumber: rule.ai_task?.[2] }), a_set_ai_task: () => ({ kind: "set_ai_task", group: group.get(rule.set_ai_task?.[1]), taskNumber: rule.set_ai_task?.[2] }),
    };
    if (build[rule.predicate]) return build[rule.predicate]();
    const row = ROW_BY_PREDICATE.get(rule.predicate);
    if (!row) return { kind: rule.predicate };
    return { kind: row.kind, ...Object.fromEntries(row.args.map((arg) => {
      const value = rule[arg.field] ?? arg.fallback;
      switch (arg.type) {
        case "unit": return [arg.name, unit.get(value)];
        case "group": return [arg.name, group.get(value)];
        case "zone": return [arg.name, zone.get(value)];
        case "side": return [arg.name, side(value)];
        case "sideId": return [arg.name, ["neutrals", "red", "blue"][value]];
        case "number": case "numberText": return [arg.name, Number(value)];
        case "text": case "comment": case "radio": return [arg.name, text(value)];
        case "resource": return ["file", file(value)];
        default: return [arg.name, value];
      }
    })) };
  }
  return { group, unit, zone, text, file, spec };
}

/** Real missions repeat names, which the tools refuse: make them unique in the original first, so both sides agree. */
export function uniqueNames(loaded: Loaded) {
  const taken = new Set<string>();
  const free = (name: any, n = String(name || "unnamed")) => { let out = n; for (let i = 2; taken.has(out); i++) out = `${n} (${i})`; taken.add(out); return out; };
  for (const { group } of loaded.groups) group.name = free(loaded.words[group.name] ?? group.name);
  taken.clear();
  for (const { group } of loaded.groups) for (const unit of luaArray(group.units) as any[]) unit.name = free(loaded.words[unit.name] ?? unit.name);
  taken.clear();
  for (const zone of luaArray(loaded.mission.triggers?.zones) as any[]) zone.name = free(loaded.words[zone.name] ?? zone.name);
}

const EDITOR_KEYS = new Set(["name", "x", "y", "units", "route", "groupId", "unitId", "zoneId", "tasks", "task", "points", "verticies", "payload", "heading", "type", "action", "skill"]);
export type Call = (tool: string, args: any) => Promise<any>;

export async function rebuild(from: Loaded, call: Call): Promise<void> {
  const { mission: m, groups } = from, names = namesOf(from), inside = (name: string) => `${from.file}::${name}`;
  const known = editorFields().fields;
  const nameIds = (value: any, key = ""): any => {
    if (Array.isArray(value)) return value.map((one) => nameIds(one));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, one]) => [k, nameIds(one, k)]));
    if (["linkUnit", "helipadId", "missionUnitId", "unitId"].includes(key)) return names.unit.get(value) ?? value;
    return key === "groupId" ? names.group.get(value) ?? value : value;
  };
  // The tool refuses fields no real mission has; leave the rare ones out here and let the comparison count them.
  const fieldsOf = (scope: string, table: any) => Object.fromEntries(Object.entries(table).filter(([key, value]) => (!EDITOR_KEYS.has(key) || (key === "task" && scope.endsWith("group"))) && known[scope]?.[key]?.types.includes(typeof value === "object" ? "table" : typeof value)).map(([key, value]) => [key, nameIds(plain(value), key)]));
  const text = (key: any) => { const value = names.text(key); return typeof value === "string" ? value : ""; };

  const day = m.date && { year: m.date.Year, month: m.date.Month, day: m.date.Day }, bulls = (side: string) => { const at = m.coalition?.[side]?.bullseye; return at && { x: at.x, y: at.y }; };
  await call("miz_configure_mission", { configuration: { ...(day ? { date: day } : {}), title: text(m.sortie), briefing: text(m.descriptionText),
    coalitionBriefing: { blue: text(m.descriptionBlueTask), red: text(m.descriptionRedTask), neutrals: text(m.descriptionNeutralsTask) }, bullseyes: { ...(bulls("blue") ? { blue: bulls("blue") } : {}), ...(bulls("red") ? { red: bulls("red") } : {}) } } });
  await call("miz_set_fields", { target: { weather: true }, fields: fieldsOf("weather", m.weather ?? {}) });
  for (const [key, value] of Object.entries(m.forcedOptions ?? {})) await call("miz_set_mission_options", { forcedOptions: { [key]: value } });
  for (const [side, letter] of [["blue", "B"], ["red", "R"], ["neutrals", "N"]]) for (const key of list(m[`pictureFileName${letter}`])) await call("miz_embed_asset", { kind: "briefing_image", path: inside(names.file(key)), fileName: names.file(key), side });

  const statics = groups.filter((g) => g.category === "static"), rest = groups.filter((g) => g.category !== "static").sort((a, b) => Number(b.category === "ship") - Number(a.category === "ship"));
  for (const { side, country, group } of statics) {
    const unit = luaArray(group.units)[0] as any;
    if (!unit) continue;
    const base = { side, country: country.name, countryId: country.id, x: unit.x, y: unit.y, heading: degrees(unit.heading) };
    const kind = ({ FARP: "FARP", SINGLE_HELIPAD: "SINGLE_HELIPAD", "Invisible FARP": "INVISIBLE" } as any)[unit.type];
    const done = unit.category === "Heliports"
      ? await call("miz_add_farp", { ...base, name: group.name, ...(kind ? { kind } : { type: unit.type }), frequencyMHz: Number(unit.heliport_frequency ?? 127.5), modulation: unit.heliport_modulation ?? 0, callsignId: unit.heliport_callsign_id ?? 1 })
      : await call("miz_add_static", { ...base, name: group.name, unitName: unit.name, type: unit.type, ...(unit.category === "Effects" ? { effectPreset: Number(unit.effectPreset ?? 1) } : {}) });
    if (!done) continue;
    const made = await call("miz_get_group", { group: group.name });
    const now = made?.units?.[0]?.name;
    if (now && now !== unit.name) await call("miz_rename_unit", { from: now, to: unit.name });
    const groupFields = fieldsOf("static group", group), unitFields = fieldsOf("static unit", unit);
    if (Object.keys(groupFields).length) await call("miz_set_fields", { target: { group: group.name }, fields: groupFields });
    if (Object.keys(unitFields).length) await call("miz_set_fields", { target: { unit: unit.name }, fields: unitFields });
  }
  for (const zone of luaArray(m.triggers?.zones) as any[]) {
    const corners = list(zone.verticies);
    if (corners.length === 4) await call("miz_add_quad_zone", { name: zone.name, vertices: corners.map((at) => ({ x: at.x, y: at.y })) });
    else await call("miz_add_trigger_zone", { name: zone.name, x: zone.x, y: zone.y, radius: zone.radius });
    const { linkUnit: _later, ...fields } = fieldsOf("zone", zone);
    if (Object.keys(fields).length) await call("miz_set_fields", { target: { zone: zone.name }, fields });
  }

  const drawn = new Set<string>();
  for (const layer of luaArray(m.drawings?.layers) as any[]) for (const one of luaArray(layer.objects) as any[]) {
    let name = text(one.name) || String(one.name || "drawing");
    for (let i = 2; drawn.has(`${layer.name}/${name}`); i++) name = `${one.name} (${i})`;
    drawn.add(`${layer.name}/${name}`);
    one.name = name;
    const origin = { x: one.mapX, y: one.mapY }, points = list(one.points).map((at) => ({ x: at.x + origin.x, y: at.y + origin.y }));
    const base = { name, layer: layer.name, origin, color: one.colorString, visible: one.visible !== false, ...(one.fillColorString ? { fill: one.fillColorString } : {}), ...(one.style ? { style: one.style } : {}), ...((one.thickness ?? one.borderThickness) !== undefined ? { thickness: one.thickness ?? one.borderThickness } : {}) };
    const angle = one.angle ?? 0, mode = one.polygonMode;
    await call("miz_add_drawing", { drawing: one.primitiveType === "TextBox" ? { ...base, kind: "text", text: text(one.text), fontSize: one.fontSize, angle }
      : one.primitiveType === "Icon" ? { ...base, kind: "icon", icon: Object.keys(ICON_FILES).find((icon) => ICON_FILES[icon] === one.file) ?? one.file, scale: one.scale, angle }
      : one.primitiveType === "Line" ? { ...base, kind: "line", mode: one.lineMode, closed: one.closed === true, points }
      : mode === "circle" ? { ...base, kind: "circle", radiusMetres: one.radius } : mode === "oval" ? { ...base, kind: "oval", radius1Metres: one.r1, radius2Metres: one.r2, angle }
      : mode === "rect" ? { ...base, kind: "rectangle", widthMetres: one.width, heightMetres: one.height, angle } : mode === "arrow" ? { ...base, kind: "arrow", lengthMetres: one.length, angle } : { ...base, kind: "polygon", points } });
  }

  const request = (entry: any): any => {
    const controlled = entry.id === "ControlledTask", held = controlled ? entry.params?.task : entry, action = held?.id === "WrappedAction" ? held.params?.action : held;
    const window = (at: any) => at && { ...(at.userFlag === undefined ? {} : { flag: at.userFlag }), ...(at.userFlagValue === undefined ? {} : { flagValue: at.userFlagValue }), ...(at.time === undefined ? {} : { timeSeconds: at.time }), ...(at.probability === undefined ? {} : { probability: at.probability }),
      ...(at.duration === undefined ? {} : { durationSeconds: at.duration }), ...(at.lastWaypoint === undefined ? {} : { lastWaypoint: at.lastWaypoint }), ...(at.condition === undefined ? {} : { lua: at.condition }) };
    const start = window(entry.params?.condition), stop = window(entry.params?.stopCondition);
    const params = nameIds(plain(action?.params ?? {}));
    if (action?.id === "TransmitMessage") Object.assign(params, params.file && !/^ResKey_/.test(names.file(params.file)) ? { file: inside(names.file(params.file)) } : {}, params.subtitle === undefined ? {} : { subtitle: text(params.subtitle) });
    return { ...(action?.id === "Option" ? { action: `option:${params.name}`, value: params.value, params: Object.fromEntries(Object.entries(params).filter(([key]) => key !== "name" && key !== "value")) } : { action: action?.id ?? "nothing", params: Array.isArray(params) ? {} : params }),
      ...(controlled && start && Object.keys(start).length ? { startWhen: start } : {}), ...(controlled && stop && Object.keys(stop).length ? { stopWhen: stop } : {}),
      ...(entry.name === undefined ? {} : { name: text(entry.name) }), enabled: entry.enabled !== false, auto: entry.auto === true, ...(entry.key === undefined ? {} : { key: entry.key }) };
  };
  const later = new Map<string, any>();
  const complete = ({ side, country, category, group }: any, tasks = true) => {
    const kind = category === "plane" || category === "helicopter" ? "aircraft" : category;
    return { side, country: country.name, countryId: country.id, category, name: group.name, fields: fieldsOf(`${kind} group`, group),
      units: (luaArray(group.units) as any[]).map((unit) => ({ name: unit.name, type: unit.type, x: unit.x, y: unit.y, heading: degrees(unit.heading), skill: unit.skill, fields: fieldsOf(`${kind} unit`, unit),
        ...(kind === "aircraft" && unit.payload ? { payload: { fuel: Number(unit.payload.fuel ?? 0), flare: unit.payload.flare ?? 0, chaff: unit.payload.chaff ?? 0, gun: unit.payload.gun ?? 100, ...(unit.payload.ammo_type === undefined ? {} : { ammoType: unit.payload.ammo_type }),
          pylons: Object.entries(unit.payload.pylons ?? {}).filter(([, held]: any) => held?.CLSID).map(([pylon, held]: any) => ({ pylon: Number(pylon), CLSID: held.CLSID, ...(held.settings ? { settings: plain(held.settings) } : {}) })) } } : {}) })),
      route: (luaArray(group.route?.points) as any[]).map((point) => ({ x: point.x, y: point.y, altitudeMetres: point.alt, speedMps: point.speed, type: point.type, action: point.action, ...(point.name ? { name: text(point.name) } : {}), fields: fieldsOf(`${kind} waypoint`, point),
        ...(tasks ? { tasks: list(point.task?.params?.tasks).map(request) } : {}) })),
      ...(tasks && list(group.tasks).length ? { storedTasks: list(group.tasks).map(request) } : {}) };
  };
  // A task can name a group that comes later: go round until nothing more fits, then add the rest without its tasks.
  let waiting = rest;
  for (;;) {
    const left: any[] = [];
    for (const one of waiting) if (!(await call("miz_add_group", { ...complete(one), quiet: true }))) left.push(one);
    const stuck = left.length === waiting.length;
    waiting = left;
    if (stuck || !left.length) break;
  }
  const added: any[] = [];
  for (const one of waiting) {
    const plan = complete(one, false);
    // Flights can list each other's aircraft on their datalinks.
    for (const unit of plan.units as any[]) if (unit.fields.datalinks) { later.set(unit.name, { datalinks: unit.fields.datalinks }); delete unit.fields.datalinks; }
    if (await call("miz_add_group", plan)) added.push(one);
  }
  for (const [unit, fields] of later) await call("miz_set_fields", { target: { unit }, fields });
  for (const one of added) {
    for (const [i, point] of (luaArray(one.group.route?.points) as any[]).entries()) for (const task of list(point.task?.params?.tasks)) await call("miz_add_waypoint_action", { group: one.group.name, waypointIndex: i + 1, ...request(task) });
    for (const task of list(one.group.tasks)) await call("miz_add_waypoint_action", { group: one.group.name, triggered: true, ...request(task) });
  }

  // Last, because a zone can move with a unit and a static can stand on a ship.
  for (const zone of luaArray(m.triggers?.zones) as any[]) if (zone.linkUnit) await call("miz_set_fields", { target: { zone: zone.name }, fields: { linkUnit: names.unit.get(zone.linkUnit) ?? zone.linkUnit } });
  for (const { group } of statics) {
    const point = luaArray(group.route?.points)[0] as any, fields = point ? fieldsOf("static waypoint", point) : {};
    if (Object.keys(fields).length) await call("miz_set_fields", { target: { group: group.name, waypoint: 1 }, fields });
  }

  const withPath = (spec: any) => (spec.file ? { ...spec, file: inside(spec.file) } : spec);
  const type = { triggerOnce: "once", triggerContinious: "continuous", triggerFront: "change", triggerStart: "start" } as any;
  for (const rule of luaArray(m.trigrules) as any[])
    await call("miz_add_trigger", { type: type[rule.predicate], comment: String(rule.comment ?? "").slice(0, 200), conditions: (luaArray(rule.rules) as any[]).map(names.spec), actions: (luaArray(rule.actions) as any[]).map((action) => withPath(names.spec(action))) });
  for (const goal of luaArray(m.goals) as any[])
    await call("miz_add_goal", { goal: { side: String(goal.side).toLowerCase(), comment: goal.comment, score: goal.score, conditions: (luaArray(goal.rules) as any[]).map(names.spec) } });
}

const BOOKKEEPING = /\.ETA$|\.spans\.|routeRelativeTOT|^failures|^groundControl|^map\.|^currentKey|^version|^maxDictId|^requiredModules|^needModules|^usedModules|^ext_loader|^initScriptFile|weather\.name|modifiedTime|^goals\.\d+\.predicate|\.taskSelected$|\.colorItem$/;
/** Every value in a mission by a path that does not depend on ids, order or dictionary keys. */
function facts(loaded: Loaded): Map<string, any> {
  const { mission, groups } = loaded, names = namesOf(loaded), out = new Map<string, any>();
  const walk = (value: any, at: string, key = "") => {
    if (value && typeof value === "object") { for (const [k, one] of Object.entries(value)) walk(one, `${at}.${k}`, k); return; }
    if (["groupId", "unitId", "linkUnit", "helipadId", "missionUnitId"].includes(key)) value = (key === "groupId" ? names.group : names.unit).get(value) ?? value;
    value = names.file(names.text(value));
    if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value)) value = Number(value);
    if ((key === "heading" || key === "psi") && typeof value === "number") value = degrees(value);
    out.set(at, value);
  };
  for (const { side, category, country, group } of groups) {
    const { units, groupId: _g, ...rest } = group, at = `group[${group.name}]`;
    walk({ side, category, country: country.name }, at);
    walk(rest, at);
    for (const { unitId: _u, ...unit } of luaArray(units) as any[]) walk(unit, `${at}.unit[${unit.name}]`);
  }
  for (const { zoneId: _z, ...zone } of luaArray(mission.triggers?.zones) as any[]) walk(zone, `zone[${zone.name}]`);
  const { coalition, coalitions: _c, trig: _t, result: _r, triggers: _z, trigrules, goals, drawings, ...rest } = mission;
  walk(rest, "");
  for (const layer of luaArray(drawings?.layers) as any[]) for (const one of luaArray(layer.objects) as any[]) walk(one, `drawings[${layer.name}/${one.name}]`);
  for (const side of ["blue", "red"]) walk(coalition?.[side]?.bullseye, `bullseye.${side}`);
  const rules = (entries: any, at: string) => (luaArray(entries) as any[]).forEach((entry, i) => walk(names.spec(entry), `${at}.${i + 1}`));
  (luaArray(trigrules) as any[]).forEach((rule, i) => { walk({ type: rule.predicate, comment: rule.comment ?? "" }, `trigger.${i + 1}`); rules(rule.rules, `trigger.${i + 1}.if`); rules(rule.actions, `trigger.${i + 1}.do`); });
  (luaArray(goals) as any[]).forEach((goal, i) => { walk({ side: goal.side, score: goal.score, comment: goal.comment }, `goal.${i + 1}`); rules(goal.rules, `goal.${i + 1}.if`); });
  return new Map([...out].map(([at, value]) => [at.replace(/^\./, ""), value]));
}
const alike = (a: any, b: any) => a === b || (typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= 1e-3 * Math.max(1, Math.abs(a) / 1000));
function areaOf(at: string): string {
  if (BOOKKEEPING.test(at)) return "bookkeeping";
  if (/^group/.test(at)) return /\.unit\[/.test(at) ? "units" : /\]\.tasks|\.task\./.test(at) ? "tasks" : /\]\.route/.test(at) ? "routes" : "groups";
  return /^(zone|trigger|goal|weather|drawings)/.exec(at)?.[1] ?? "briefing, date, options";
}
const shapeOf = (at: string) => at.replace(/\[.*\]/, "[]").replace(/\.\d+(?=\.|$)/g, ".#");

export interface Comparison { same: Record<string, number>; all: Record<string, number>; missed: Record<string, number> }
/** Count, per area, the values of `from` that `copy` has too. `examples` adds the first values to each miss. */
export function compareMissions(from: Loaded, copy: Loaded, examples = false): Comparison {
  const out: Comparison = { same: {}, all: {}, missed: {} }, made = facts(copy);
  const short = (value: any) => JSON.stringify(value)?.slice(0, 60);
  for (const [at, value] of facts(from)) {
    const area = areaOf(at);
    out.all[area] = (out.all[area] ?? 0) + 1;
    if (alike(value, made.get(at))) out.same[area] = (out.same[area] ?? 0) + 1;
    else {
      const shape = `${area}: ${shapeOf(at)}${made.has(at) ? " (differs)" : ""}${examples ? ` ${short(value)} -> ${short(made.get(at))}` : ""}`;
      out.missed[shape] = (out.missed[shape] ?? 0) + 1;
    }
  }
  return out;
}

/** Share of the content (without the editor's bookkeeping) that is the same, in percent. */
export function contentShare({ same, all }: Pick<Comparison, "same" | "all">): number {
  const sum = (table: Record<string, number>) => Object.entries(table).reduce((n, [area, count]) => n + (area === "bookkeeping" ? 0 : count), 0);
  return (100 * sum(same)) / Math.max(1, sum(all));
}

export const PARTS = ["setup", "statics", "zones", "drawings", "groups", "triggers", "goals"] as const;
export type Part = (typeof PARTS)[number];
const partOf = (tool: string): Part => /static|farp/.test(tool) ? "statics" : /zone/.test(tool) ? "zones" : /drawing/.test(tool) ? "drawings" : /group/.test(tool) ? "groups" : /trigger/.test(tool) ? "triggers" : /goal/.test(tool) ? "goals" : "setup";
export interface Step { tool: string; part: Part; name?: string; arguments: Record<string, unknown> }

/** The calls that write this mission, in order. Nothing is run. */
export async function explainMission(from: Loaded): Promise<Step[]> {
  const steps: Step[] = [], owner = new Map<string, Step>();
  await rebuild(from, async (tool, { quiet: _quiet, ...args }) => {
    if (tool === "miz_get_group" || tool === "miz_rename_unit") return {};
    const target = args.target, named = args.name ?? target?.group ?? target?.unit ?? target?.zone ?? args.comment ?? args.drawing?.name ?? args.goal?.comment;
    const parent = target && owner.get(`${target.zone ? "zone" : "group"} ${named}`);
    const step: Step = { tool: `dcs_${tool}`, part: parent?.part ?? partOf(tool), ...(named ? { name: String(named) } : {}), arguments: args };
    if (/add_(static|farp|group)$/.test(tool)) owner.set(`group ${args.name}`, step);
    if (/zone$/.test(tool)) owner.set(`zone ${args.name}`, step);
    steps.push(step);
    return {};
  });
  return steps;
}
