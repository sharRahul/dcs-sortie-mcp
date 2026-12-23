/** Shortcuts taken for speed must not change what is written, restored or reported. */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseLuaAssignment, type LuaTable } from "../src/miz/lua.js";
import { serializeLuaAssignment } from "../src/miz/serializer.js";
import { asOneEdit, closeSession, enableSessionPersistence, newSession, refresh, saveSessionAs } from "../src/miz/sessions.js";
import { addGroundGroup, assertNamesFree, findGroup } from "../src/miz/authoring.js";
import { missionReport } from "../src/miz/report.js";

const state = mkdtempSync(path.join(tmpdir(), "dcs-perf-"));
after(() => {
  enableSessionPersistence("off");
  rmSync(state, { recursive: true, force: true });
});
const group = (name: string) => ({ side: "blue" as const, country: "USA", name, type: "M-1 Abrams", count: 2, x: 0, y: 0 });

test("serializer orders odd numeric keys by value and escapes keys and strings", () => {
  const table = { b: 1, a: "q\"\\\n\x01" + "2", "10": 1, "2": 1, "007": 1, "9999999999": 1, "1x": null, 'k"': true, skip: undefined } as unknown as LuaTable;
  assert.equal(
    serializeLuaAssignment("t", table),
    't = \n{\n\t[2] = 1,\n\t[007] = 1,\n\t[10] = 1,\n\t[9999999999] = 1,\n\t["1x"] = nil,\n\t["a"] = "q\\"\\\\\\n\\0012",\n\t["b"] = 1,\n\t["k\\""] = true,\n}\n'
  );
});

test("a __proto__ key in a mission stays data", () => {
  const t = parseLuaAssignment('t = { ["__proto__"] = { ["x"] = 1 }, ["toString"] = "s" }', "t");
  assert.deepEqual(Object.keys(t), ["__proto__", "toString"]);
  assert.equal(({} as Record<string, unknown>).x, undefined);
});

test("snapshots skip unchanged files but repair ones changed behind our back", () => {
  enableSessionPersistence(state);
  const s = newSession("Caucasus", 0);
  const file = (name: string) => path.join(state, s.id, name);
  s.files.set("a.lua", Buffer.from("first"));
  refresh(s);
  const before = statSync(file("files/a.lua")).mtimeMs;

  addGroundGroup(s.mission, "vehicle", group("One"));
  s.dictionary.k = "v";
  refresh(s);
  assert.equal(statSync(file("files/a.lua")).mtimeMs, before);
  assert.match(readFileSync(file("mission.lua"), "utf8"), /"One"/);
  assert.match(readFileSync(file("dictionary.lua"), "utf8"), /"k"/);
  const meta = JSON.parse(readFileSync(file("meta.json"), "utf8"));
  assert.equal(meta.groupCount, 1);
  assert.equal(meta.baseline.groups.length, 0, "the baseline is the mission as first created");

  writeFileSync(file("files/a.lua"), "tampered!");
  s.files.set("b.lua", Buffer.from("second"));
  refresh(s);
  assert.equal(readFileSync(file("files/a.lua"), "utf8"), "first");
  s.files.set("a.lua", Buffer.from("FIRST"));
  s.files.delete("b.lua");
  refresh(s);
  assert.equal(readFileSync(file("files/a.lua"), "utf8"), "FIRST");
  assert.throws(() => statSync(file("files/b.lua")));

  s.archiveFiles = new Map([["KNEEBOARD/x.png", Buffer.from("one")]]);
  refresh(s);
  s.archiveFiles.set("KNEEBOARD/x.png", Buffer.from("two"));
  refresh(s);
  assert.equal(Buffer.from(JSON.parse(readFileSync(file("archive-edits.json"), "utf8")).files[0][1], "base64").toString(), "two");
  closeSession(s.id);
});

test("the mission report reads the right group when its name is a dictionary key", () => {
  const s = newSession("Caucasus", 0);
  addGroundGroup(s.mission, "vehicle", group("One"));
  addGroundGroup(s.mission, "vehicle", group("Two"));
  findGroup(s.mission, "Two")!.group.name = "DictKey_GroupName_1";
  findGroup(s.mission, "DictKey_GroupName_1")!.group.lateActivation = true;
  s.dictionary.DictKey_GroupName_1 = "Two";
  assert.deepEqual(missionReport(s).forces.map((f) => [f.name, f.lateActivation]), [["One", false], ["Two", true]]);
  assert.throws(() => assertNamesFree(s.mission, "One"), /already exists/);
  assert.throws(() => assertNamesFree(s.mission, "Three", [String(findGroup(s.mission, "One")!.group.units && "One-1")]), /already exists/);
});

test("an edit made while a save is running survives in the snapshot and stays unsaved", async () => {
  enableSessionPersistence(state);
  const s = newSession("Caucasus", 0);
  const saving = saveSessionAs(s, path.join(state, "racing.miz"));
  addGroundGroup(s.mission, "vehicle", group("Late"));
  s.dirty = true;
  refresh(s);
  await saving;
  assert.match(readFileSync(path.join(state, s.id, "mission.lua"), "utf8"), /"Late"/);
  assert.equal(s.dirty, true);
  await saveSessionAs(s, path.join(state, "after.miz"));
  assert.equal(s.dirty, false);
  closeSession(s.id);
});

test("many edits as one: the document stays current, the snapshot is written once at the end, also after a failure", async () => {
  enableSessionPersistence(state);
  const s = newSession("Caucasus", 0), file = path.join(state, s.id, "mission.lua");
  const add = (name: string) => { addGroundGroup(s.mission, "vehicle", group(name)); refresh(s); };
  add("Before");
  const digest = s.document.sourceDigest;
  await assert.rejects(asOneEdit(s, async () => {
    add("Inside");
    await asOneEdit(s, async () => add("Nested"));
    assert.equal(s.document.groups.length, 3);
    assert.doesNotMatch(readFileSync(file, "utf8"), /"Inside"|"Nested"/);
    throw new Error("stopped");
  }), /stopped/);
  assert.match(readFileSync(file, "utf8"), /"Inside"[^]*"Nested"/);
  assert.notEqual(s.document.sourceDigest, digest);
  add("After");
  assert.match(readFileSync(file, "utf8"), /"After"/);

  await asOneEdit(s, async () => { add("Late"); closeSession(s.id); });
  assert.throws(() => statSync(file), "a closed session must not get its snapshot back");
});
