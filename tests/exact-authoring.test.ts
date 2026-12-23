import { test } from "node:test";
import assert from "node:assert/strict";
import AdmZip from "adm-zip";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { readMizArchive } from "../src/miz/archive.js";
import { applyEditorFields, editorFields } from "../src/miz/editor-fields.js";
import { findGroup } from "../src/miz/lookup.js";
import { parseLuaAssignment } from "../src/miz/lua.js";
import { loadMission } from "../src/miz/rebuild.js";
import { ROW_BY_KIND } from "../src/miz/trigger-table.js";
import { conditionSchema, actionSchema } from "../src/miz/trigger-schema.js";

const folder = mkdtempSync(path.join(tmpdir(), "dcs-exact-"));
const client = new Client({ name: "exact-test", version: "1" });
test.before(() => client.connect(new StdioClientTransport({
  command: process.execPath, args: ["--import", "tsx", "src/index.ts"], stderr: "ignore",
  env: { ...process.env, DCS_MCP_STATE_DIR: "off", DCS_MCP_CORE_TOOLS: "false", DCS_MCP_BACKGROUND_LEARNING: "false", DCS_MCP_UPDATE_CHECK: "false",
    DCS_MISSION_OUTPUT_DIR: folder, DCS_SAVED_GAMES: folder, DCS_INSTALL_DIR: folder, DCS_MCP_GROUND_DIR: folder } as Record<string, string>,
})));
test.after(async () => { await client.close(); rmSync(folder, { recursive: true, force: true }); });

const raw = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
async function call(name: string, args: Record<string, unknown>) {
  const reply = await raw(name, args);
  assert.ok(!reply.isError, `${name}: ${JSON.stringify(reply.content)}`);
  return reply.structuredContent as Record<string, any>;
}
async function refused(name: string, args: Record<string, unknown>, why: RegExp) {
  const reply = await raw(name, args);
  assert.equal(reply.isError, true, `${name} should be refused`);
  assert.match(JSON.stringify(reply.content), why);
}
async function saved(sessionId: string, name: string) {
  const { outPath } = await call("dcs_miz_save_as", { sessionId, outPath: name, overwrite: true });
  const { entries } = await readMizArchive(outPath);
  const table = (entry: string, key: string) => parseLuaAssignment(entries.get(entry)!, key) as any;
  return { mission: table("mission", "mission"), dictionary: table("l10n/DEFAULT/dictionary", "dictionary"), mapResource: table("l10n/DEFAULT/mapResource", "mapResource") };
}

test("a complete group keeps every position, task, condition and setting", async () => {
  const { sessionId } = await call("dcs_miz_new", { theatre: "Caucasus" });
  const sound = path.join(folder, "call.ogg");
  writeFileSync(sound, "OggS test");
  await call("dcs_miz_add_group", {
    sessionId, side: "red", country: "Russia", category: "vehicle", name: "Convoy",
    units: [{ type: "Ural-375", x: -281000, y: 647000, heading: 90 }, { name: "Tail", type: "BTR-80", x: -281013, y: 646950, heading: 45, skill: "Good" }],
    route: [
      { x: -281000, y: 647000, action: "On Road", speedMps: 10 },
      { x: -282000, y: 648000, action: "On Road", speedMps: 10, tasks: [
        { action: "GoToWaypoint", params: { fromWaypointIndex: 2, nWaypointIndx: 1 }, startWhen: { flag: 9, flagValue: false } },
        { action: "TransmitMessage", params: { file: sound, subtitle: "Turning back", duration: 5, loop: false }, stopWhen: { timeSeconds: 60 } },
      ] },
    ],
    fields: { start_time: 120, hidden: true },
  });
  const { mission, dictionary, mapResource } = await saved(sessionId, "convoy.miz");
  const group = findGroup(mission, "Convoy")!.group as any;
  assert.equal(group.start_time, 120);
  assert.equal(group.hidden, true);
  assert.deepEqual([group.units[2].name, group.units[2].x, group.units[2].y, group.units[2].skill], ["Tail", -281013, 646950, "Good"]);
  assert.ok(Math.abs(group.units[1].heading - Math.PI / 2) < 1e-9);
  assert.equal(group.route.points[2].action, "On Road");
  const [loop, radio] = [group.route.points[2].task.params.tasks[1], group.route.points[2].task.params.tasks[2]];
  assert.equal(loop.id, "ControlledTask");
  assert.deepEqual(loop.params.condition, { userFlag: "9", userFlagValue: false });
  assert.equal(loop.params.task.id, "GoToWaypoint");
  const message = radio.params.task.params.action.params;
  assert.equal(mapResource[message.file], "call.ogg");
  assert.equal(dictionary[message.subtitle], "Turning back");
  assert.deepEqual(radio.params.stopCondition, { time: 60 });
});

test("a refused group leaves nothing behind", async () => {
  const { sessionId } = await call("dcs_miz_new", { theatre: "Caucasus" });
  const sound = path.join(folder, "other.ogg");
  writeFileSync(sound, "OggS other");
  const group = { sessionId, side: "red", country: "Russia", category: "vehicle", name: "Half", units: [{ type: "BTR-80", x: -281000, y: 647000 }] };
  await refused("dcs_miz_add_group", { ...group, route: [{ x: -281000, y: 647000, tasks: [
    { action: "TransmitMessage", params: { file: sound, subtitle: "Never", duration: 5, loop: false } }, { action: "NoSuchTask" }] }] }, /Unknown action/);
  await refused("dcs_miz_add_group", { ...group, route: [{ x: -281000, y: 647000, action: "Sideways" }] }, /never type/);
  await refused("dcs_miz_add_group", { ...group, units: [{ type: "BTR-80", x: 0, y: 0, fields: { warpSpeed: 9 } }] }, /writes no 'warpSpeed'/);
  const { mission, dictionary, mapResource } = await saved(sessionId, "refused.miz");
  assert.equal(findGroup(mission, "Half"), undefined);
  assert.ok(!Object.values(dictionary).includes("Never"));
  assert.ok(!Object.values(mapResource).includes("other.ogg"));
  await call("dcs_miz_add_group", group);
});

test("only sound, picture and script files on this PC are embedded", async () => {
  const { sessionId } = await call("dcs_miz_new", { theatre: "Caucasus" });
  const secret = path.join(folder, "secret.txt"), directory = mkdtempSync(path.join(folder, "folder-")) + ".ogg";
  writeFileSync(secret, "private");
  mkdirSync(directory);
  const send = (file: string) => ({ sessionId, side: "red", country: "Russia", category: "vehicle", name: "Radio", units: [{ type: "BTR-80", x: -281000, y: 647000 }],
    route: [{ x: -281000, y: 647000, tasks: [{ action: "TransmitMessage", params: { file, subtitle: "", duration: 5, loop: false } }] }] });
  await refused("dcs_miz_add_group", send(secret), /must end in/);
  await refused("dcs_miz_add_group", send("\\\\server\\share\\a.ogg"), /Network and device paths/);
  await refused("dcs_miz_add_group", send("a.ogg"), /full path/);
  // A mission can hold any name: it must not lead out of the mission to a real file.
  writeFileSync(path.join(folder, "private.ogg"), "private");
  for (const name of ["..\\private.ogg", "../private.ogg", "x\\..\\..\\private.ogg", "a::..\\private.ogg", "x\\..\\..\\source.miz::alarm.ogg", "..\\other.miz::a.ogg"]) await refused("dcs_miz_add_group", send(`${path.join(folder, "any.miz")}::${name}`), /Not a valid file name inside a mission/);
  await refused("dcs_miz_add_group", send(directory), /regular file|EISDIR|EPERM|EACCES/);
  const play = (kind: string, file: string) => ({ sessionId, type: "once", conditions: [], actions: [{ kind, file }] });
  await refused("dcs_miz_add_trigger", play("sound", secret), /must end in/);
  await refused("dcs_miz_add_trigger", play("do_script_file", secret), /must end in/);
});

test("a real mission can be explained as tool calls and rebuilt from them", async () => {
  const { sessionId } = await call("dcs_miz_new", { theatre: "Caucasus" });
  const sound = path.join(folder, "alarm.ogg");
  writeFileSync(sound, "OggS-test");
  await call("dcs_miz_add_group", { sessionId, side: "red", country: "Russia", category: "vehicle", name: "Column", units: [{ type: "BTR-80", x: -281000, y: 647000, heading: 90 }, { type: "BTR-80", x: -281000, y: 646950, heading: 90 }] });
  await call("dcs_miz_add_static", { sessionId, side: "red", country: "Russia", name: "Store", unitName: "Store itself", type: "Hangar A", x: -281200, y: 647200 });
  await call("dcs_miz_add_trigger_zone", { sessionId, name: "Everywhere", x: -281000, y: 647000, radius: 575757 });
  await call("dcs_miz_add_trigger", { sessionId, type: "once", comment: "Alarm", conditions: [{ kind: "group_dead", group: "Column" }], actions: [{ kind: "sound", file: sound }] });
  await call("dcs_miz_add_goal", { sessionId, goal: { side: "blue", comment: "Awarded by a script", score: 10, conditions: [] } });
  await call("dcs_miz_add_goal", { sessionId, goal: { side: "blue", comment: "Column gone", score: 50, conditions: [{ kind: "group_dead", group: "Column" }] } });
  const source = path.join(folder, "source.miz"), made = (await call("dcs_miz_save_as", { sessionId, outPath: "made.miz" })).outPath;
  await refused("dcs_miz_rebuild", { path: made }, /not saved by the Mission Editor/);
  // The editor fills in the options on its first save.
  const zip = new AdmZip(made);
  zip.deleteFile("options");
  zip.addFile("options", Buffer.from('options = { ["difficulty"] = { ["units"] = "imperial" } }'));
  zip.writeZip(source);
  const before = readFileSync(source);

  const { overview, groups } = await call("dcs_miz_explain", { path: source });
  assert.deepEqual(groups, ["Column"]);
  assert.equal(overview.triggers, 1);
  const [trigger] = (await call("dcs_miz_explain", { path: source, part: "triggers" })).steps;
  assert.equal(trigger.arguments.actions[0].file, `${source}::alarm.ogg`);
  // The call works as given, sound included.
  const next = await call("dcs_miz_new", { theatre: "Caucasus" });
  await call("dcs_miz_add_group", { sessionId: next.sessionId, ...(await call("dcs_miz_explain", { path: source, part: "groups", name: "col" })).steps[0].arguments });
  await call(trigger.tool, { sessionId: next.sessionId, ...trigger.arguments });

  const copy = await call("dcs_miz_rebuild", { path: source });
  assert.equal(path.dirname(copy.outPath), path.dirname(made), "the copy belongs in the mission folder");
  assert.equal(path.basename(copy.outPath), "Rebuilt source.miz");
  assert.deepEqual(copy.refused, []);
  assert.equal(copy.samePercent, 100, JSON.stringify(copy.different));
  assert.deepEqual(readFileSync(source), before);
  await refused("dcs_miz_rebuild", { path: source }, /not saved/);
  for (const name of ["source", "SOURCE.miz"]) await refused("dcs_miz_rebuild", { path: source, name, overwrite: true }, /never overwritten/);
  assert.deepEqual(readFileSync(source), before);
  for (const tool of ["dcs_miz_rebuild", "dcs_miz_explain"]) {
    await refused(tool, { path: "\\\\server\\share\\a.miz" }, /Network and device paths/);
    await refused(tool, { path: "//server/share/a.miz" }, /Network and device paths/);
  }
  const { mission } = await loadMission(copy.outPath);
  assert.deepEqual(Object.keys(mission.result.blue.conditions), ["2"], "a goal without conditions keeps its number but has no check");
});

test("editor settings are checked by name and type", async () => {
  const { sessionId } = await call("dcs_miz_new", { theatre: "Caucasus" });
  await call("dcs_miz_add_group", { sessionId, side: "blue", country: "USA", category: "vehicle", name: "Tanks", units: [{ type: "M-1 Abrams", x: -281000, y: 647000 }] });
  await call("dcs_miz_set_fields", { sessionId, target: { group: "Tanks" }, fields: { hiddenOnMFD: true } });
  await refused("dcs_miz_set_fields", { sessionId, target: { group: "Tanks" }, fields: { hiddenOnMFD: "yes" } }, /is boolean/);
  await refused("dcs_miz_set_fields", { sessionId, target: { unit: "Tanks-1" }, fields: { heading: 1 } }, /degrees/);
  await refused("dcs_miz_set_fields", { sessionId, target: { group: "Nobody" }, fields: { hidden: true } }, /No group named/);
  const { mission } = await saved(sessionId, "fields.miz");
  assert.equal((findGroup(mission, "Tanks")!.group as any).hiddenOnMFD, true);
});

test("a field name can never reach the object prototype", () => {
  const table = {};
  for (const fields of [JSON.parse('{"__proto__":{"polluted":1}}'), JSON.parse('{"constructor":1}')]) assert.throws(() => applyEditorFields({}, "zone", table, fields), /writes no/);
  assert.throws(() => applyEditorFields({}, "aircraft unit", table, { AddPropAircraft: JSON.parse('{"__proto__":{"polluted":1}}') }), /not a field name/);
  assert.equal(({} as any).polluted, undefined);
});

test("the catalogue holds names and types, no content", () => {
  const { fields, actions } = editorFields();
  for (const scope of ["aircraft group", "vehicle unit", "ship waypoint", "static group", "zone", "weather"]) assert.ok(Object.keys(fields[scope]).length, scope);
  assert.ok(actions.GoToWaypoint || actions.SwitchWaypoint);
  for (const scope of Object.values(fields)) for (const field of Object.values(scope)) assert.ok(field.missions >= 3);
});

test("ground vehicles in a zone, closing text and clearing the screen are written as the editor does", async () => {
  const { sessionId } = await call("dcs_miz_new", { theatre: "Caucasus" });
  await call("dcs_miz_add_trigger_zone", { sessionId, name: "Town", x: -281000, y: 647000, radius: 500 });
  await call("dcs_miz_add_trigger", { sessionId, type: "once", conditions: [{ kind: "part_of_coalition_in_zone", coalition: "blue", zone: "Town", unitType: "GROUND_UNIT" }],
    actions: [{ kind: "message", text: "", clearview: true }, { kind: "stop_wait_for_user" }, { kind: "end_mission", winner: "blue", text: "Town taken" }] });
  const { mission, dictionary } = await saved(sessionId, "words.miz");
  assert.match(mission.trig.conditions[1], /c_part_of_coalition_in_zone\("blue", \d+, "GROUND"\)/);
  assert.match(mission.trig.actions[1], /c_stop_wait_for_user\(\)/);
  assert.equal(dictionary[/a_end_mission\([^)]*?getValueDictByKey\("([^"]+)"/.exec(mission.trig.actions[1])![1]], "Town taken");
});

test("joint task forces and the UN carry the editor's own names", async () => {
  const { sessionId } = await call("dcs_miz_new", { theatre: "Caucasus" });
  await call("dcs_miz_add_group", { sessionId, side: "blue", country: "Combined Joint Task Forces Blue", category: "vehicle", name: "A", units: [{ type: "BTR-80", x: -281000, y: 647000 }] });
  await call("dcs_miz_add_group", { sessionId, side: "blue", country: "CJTF Blue", category: "vehicle", name: "B", units: [{ type: "BTR-80", x: -281100, y: 647000 }] });
  const { mission } = await saved(sessionId, "names.miz");
  assert.deepEqual([findGroup(mission, "A")!.country.name, findGroup(mission, "B")!.country.name], ["CJTF Blue", "CJTF Blue"]);
});

test("every table condition and action is accepted by the trigger schema", () => {
  const known = (schema: unknown) => JSON.stringify([...(schema as any).options].map((option: any) => option.shape.kind.value));
  const kinds = known(conditionSchema) + known(actionSchema);
  for (const kind of ROW_BY_KIND.keys()) assert.ok(kinds.includes(`"${kind}"`), kind);
});
