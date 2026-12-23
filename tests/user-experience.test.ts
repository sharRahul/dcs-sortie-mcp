/** Setup check, core tool list, progress, questions, save summary and starting DCS. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { compareVersions, installedCopies } from "../src/dcs/installed-copies.js";
import { checkCopies } from "../src/dcs/setup-check.js";
import { learnFromMissions } from "../src/dcs/mission-learned.js";
import { allOrNothing, newSession } from "../src/miz/sessions.js";
import { SdkError, SdkErrorCode } from "@modelcontextprotocol/server";
import { confirmFirst, reportProgress, runInRequest } from "../src/request.js";
import { launchCommand } from "../src/dcs/launch.js";
import { claudeDesktopConfigPath } from "../src/dcs/claude-desktop.js";
import { CORE, toolsInSets, toolsets } from "../src/tools/toolsets.js";

function scratch(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(path.join(tmpdir(), "dcs-ux-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function write(file: string, content: unknown) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  return file;
}
async function connect(t: { after(fn: () => unknown): void }, args: string[] = [], env: Record<string, string> = {}, answer?: (options: string[]) => string) {
  const client = new Client({ name: "ux", version: "1" }, { capabilities: answer ? { elicitation: {} } : {} });
  if (answer)
    client.setRequestHandler("elicitation/create", (request) => {
      const schema = (request.params as any).requestedSchema;
      return { action: "accept" as const, content: { choice: answer(schema.properties.choice.enum) } };
    });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", "src/index.ts", ...args],
    env: { ...process.env, DCS_MCP_STATE_DIR: "off", ...env } as Record<string, string>, stderr: "ignore" }));
  t.after(() => client.close());
  return client;
}
const text = (r: any): string => r.content[0].text;

test("copies of the server are found per app, without leaking their settings", (t) => {
  const home = scratch(t);
  const env = { USERPROFILE: home, HOME: home, APPDATA: path.join(home, "AppData", "Roaming") };
  const server = (name: string, version: string, pkg = "dcs-sortie-mcp") => {
    write(path.join(home, name, "package.json"), { name: pkg, version });
    return write(path.join(home, name, "dist", "index.js"), "");
  };
  const current = server("current", "9.9.9"), other = server("other", "1.0.0", "something-else");
  const config = claudeDesktopConfigPath(process.platform, env);
  write(config, { mcpServers: { dcs: { command: "node", args: [current], env: { ELEVENLABS_API_KEY: "secret-key" } }, unrelated: { command: "node", args: [other] },
    gone: { command: "node", args: [path.join(home, "dcs-sortie-mcp", "dist", "index.js")] } } });
  const extension = path.join(path.dirname(config), "Claude Extensions", "ext");
  write(path.join(extension, "manifest.json"), { name: "dcs-mcp", version: "0.0.1", server: { entry_point: "index.js" } });
  write(path.join(extension, "index.js"), "");
  write(path.join(home, ".codex", "config.toml"), `[mcp_servers.dcs]\nargs = ['${current}']\n[mcp_servers.dcs.env]\nKEY = 'secret-key'\n[mcp_servers.off]\nargs = ['${current}']\nenabled = false\n`);

  const copies = installedCopies(env, home);
  assert.deepEqual(copies.map((c) => [c.app, c.name, c.version, c.exists]), [
    ["Claude Desktop", "dcs", "9.9.9", true],
    ["Claude Desktop", "gone", undefined, false],
    ["Claude Desktop", "dcs-mcp (extension)", "0.0.1", true],
    ["Codex", "dcs", "9.9.9", true],
  ]);
  const checks = checkCopies(copies, "9.9.9");
  assert.doesNotMatch(JSON.stringify([copies, checks]), /secret-key/);
  assert.deepEqual(checks.map((c) => c.name), ["Claude Desktop: duplicate servers", "Claude Desktop: gone", "Claude Desktop: dcs-mcp (extension)"]);

  write(path.join(path.dirname(config), "Claude Extensions Settings", "ext.json"), { isEnabled: false });
  assert.equal(installedCopies(env, home).some((c) => c.name.includes("extension")), false, "a switched-off extension is not loaded");
  assert.ok(compareVersions("0.1.10", "v0.1.9") > 0);
});

test("dcs_status setup=true reports checks with fixes, and stays silent without it", async (t) => {
  const client = await connect(t, [], { DCS_MISSION_OUTPUT_DIR: "relative" });
  const args = { port: 1, logPath: "none.log" };
  assert.equal(((await client.callTool({ name: "dcs_status", arguments: args })).structuredContent as any).setup, undefined);
  const r = await client.callTool({ name: "dcs_status", arguments: { ...args, setup: true } });
  const { setup } = r.structuredContent as any;
  assert.equal(setup.ready, false);
  assert.match(setup.checks.find((c: any) => c.name === "Mission folder").fix, /DCS_MISSION_OUTPUT_DIR/);
  assert.match(text(r), /PROBLEM\s+Mission folder/);
});

test("core tools: a short list whose hidden tools can be found and turned on", async (t) => {
  const client = await connect(t);
  const listed = async () => (await client.listTools()).tools.map((tool) => tool.name).sort();
  assert.deepEqual(await listed(), [...new Set(toolsInSets([CORE]))].sort());
  let changed = 0;
  client.setNotificationHandler("notifications/tools/list_changed", () => { changed++; });
  const search = await client.callTool({ name: "dcs_tool_catalogue", arguments: { query: "terrain clear spot" } });
  const hit = (search.structuredContent as any).tools.find((tool: any) => tool.name === "dcs_terrain_clear_spot");
  assert.equal(hit.listed, false);
  const enabled = await client.callTool({ name: "dcs_tool_catalogue", arguments: { enable: [hit.toolset] } });
  assert.ok((enabled.structuredContent as any).enabled.includes("dcs_terrain_clear_spot"));
  assert.ok(changed > 0);
  assert.deepEqual(await listed(), [...new Set([...toolsInSets([CORE]), ...toolsets().get(hit.toolset)!])].sort());
  assert.match(text(await client.callTool({ name: "dcs_tool_catalogue", arguments: { enable: ["nope"] } })), /Unknown toolset: nope/);
});

test("a hidden tool can be called directly, or through dcs_run_tool with its own checks", async (t) => {
  const client = await connect(t);
  const listed = async (name: string) => (await client.listTools()).tools.some((tool) => tool.name === name);
  const run = (args: Record<string, unknown>) => client.callTool({ name: "dcs_run_tool", arguments: args });
  const points = { start: { x: 0, y: 0 }, end: { x: 3000, y: 4000 } };
  const viaRun = await run({ name: "dcs_distance_bearing", arguments: points });
  assert.ok(!viaRun.isError, text(viaRun));
  assert.equal(await listed("dcs_distance_bearing"), false);
  assert.deepEqual((await client.callTool({ name: "dcs_distance_bearing", arguments: points })).content, viaRun.content);
  assert.equal(await listed("dcs_distance_bearing"), true);
  assert.match(text(await run({ name: "dcs_list_radios", arguments: { nonsense: 1 } })), /Invalid arguments for dcs_list_radios[^]*nonsense/);
  for (const name of ["dcs_run_tool", "dcs_execute_lua", "nope"]) assert.match(text(await run({ name })), /No tool '/);
  // Listed tools are allowed or blocked by name in the app, so they cannot be reached this way.
  assert.match(text(await run({ name: "dcs_miz_new" })), /call it directly/);
  const raw = await connect(t, [], { DCS_ALLOW_RAW_LUA: "1" });
  assert.match(text(await raw.callTool({ name: "dcs_run_tool", arguments: { name: "dcs_execute_lua", arguments: { code: "return 1" } } })), /call it directly/);

  const limited = await connect(t, ["--tools", "dcs_run_tool,dcs_miz_new"]);
  assert.match(text(await limited.callTool({ name: "dcs_run_tool", arguments: { name: "dcs_list_radios" } })), /No tool '/);
});

test("--toolsets all lists everything", async (t) => {
  const client = await connect(t, ["--toolsets", "all"]);
  assert.equal((await client.listTools()).tools.length, [...toolsets().values()].flat().length);
});

test("something hard to undo waits for a yes, in a dialog or in the chat", async () => {
  const ask = (elicitInput: () => unknown, confirmed = false) =>
    runInRequest({ mcpReq: { signal: new AbortController().signal, elicitInput: async () => elicitInput() } }, () => confirmFirst("Start?", confirmed));
  assert.equal(await ask(() => ({ action: "accept", content: { confirm: true } })), undefined);
  // The person's own answer wins over the assistant's confirm=true.
  assert.match((await ask(() => ({ action: "accept", content: { confirm: false } }), true))!, /did not confirm/);
  assert.match((await ask(() => ({ action: "decline" }), true))!, /did not confirm/);
  const unsupported = () => { throw new SdkError(SdkErrorCode.CapabilityNotSupported, "no dialogs"); };
  assert.match((await ask(unsupported))!, /Ask them: "Start\?"/);
  assert.equal(await ask(unsupported, true), undefined);
  // A client with dialogs whose dialog failed: the assistant's word is not enough.
  assert.match((await ask(() => { throw new Error("closed"); }, true))!, /not answered/);
});

test("cancelling stops a scan before it writes, and undoes a half-made change", async (t) => {
  const dir = scratch(t), packs = path.join(dir, "packs");
  write(path.join(dir, "missions", "a.miz"), "");
  const cancelled = <T>(work: () => T) => runInRequest({ mcpReq: { signal: AbortSignal.abort() } }, work);
  await assert.rejects(async () => cancelled(() => learnFromMissions({ folders: [path.join(dir, "missions")], name: "x", dir: packs } as never)), /Cancelled/);
  assert.equal(existsSync(packs), false);
  const session = newSession("Caucasus", 28800);
  const before = structuredClone(session.mission);
  await assert.rejects(allOrNothing(session, async () => {
    session.mission.start_time = 1;
    await cancelled(() => reportProgress(0, 1, "step"));
  }), /Cancelled/);
  assert.deepEqual(session.mission, before);
});

test("an explicit tool selection cannot be widened", async (t) => {
  const client = await connect(t, ["--toolsets", "mission-session"], { DCS_MCP_CORE_TOOLS: "true" });
  const before = (await client.listTools()).tools.length;
  const r = await client.callTool({ name: "dcs_tool_catalogue", arguments: { enable: ["voice-comms"] } });
  assert.deepEqual((r.structuredContent as any).enabled, []);
  assert.equal((await client.listTools()).tools.length, before);
});

test("the map is asked for when it was not named, a save explains the mission, and scans report progress", async (t) => {
  const out = scratch(t);
  let offered: string[] = [];
  const client = await connect(t, [], { DCS_MISSION_OUTPUT_DIR: out, DCS_MCP_LEARNED_DIR: path.join(out, "learned") }, (options) => (offered = options).at(-1)!);
  const call = async (name: string, args: Record<string, unknown>, options = {}) => {
    const r = await client.callTool({ name, arguments: args }, options);
    assert.ok(!r.isError, text(r));
    return r as any;
  };
  assert.equal((await call("dcs_miz_new", {})).structuredContent.theatre, offered.at(-1));
  const { sessionId } = (await call("dcs_miz_new", { theatre: "Caucasus" })).structuredContent;
  await call("dcs_miz_add_aircraft_group", { sessionId, side: "blue", country: "USA", name: "Viper", type: "F-16C_50", skill: "Player",
    x: 0, y: 0, start: { kind: "parking_hot", airfield: "Kutaisi" } });
  const saved = await call("dcs_miz_save_as", { sessionId, outPath: "ux.miz" });
  assert.match(text(saved), /You fly: Viper, F-16C_50 x2, starts parked, engines running\n/);
  assert.match(text(saved), /You need: the Caucasus map and F-16C_50\n/);
  assert.match(text(saved), /Not flown yet/);
  assert.equal(saved.structuredContent.summary.startTime, "12:00");

  const progress: any[] = [];
  await call("dcs_learn_mission_types", { folders: [out] }, { onprogress: (p: unknown) => progress.push(p) });
  assert.match(progress[0].message, /Reading mission 1 of 1/);
});

test("without dialogs an unnamed map falls back to Caucasus", async (t) => {
  const client = await connect(t);
  assert.equal(((await client.callTool({ name: "dcs_miz_new", arguments: {} })).structuredContent as any).theatre, "Caucasus");
});

test("the DCS start command takes one existing mission and leaves VR alone unless asked", (t) => {
  const root = scratch(t);
  const exe = write(path.join(root, "bin", "DCS.exe"), ""), mission = write(path.join(root, "a b.miz"), "");
  assert.deepEqual(launchCommand(mission, { root }), { exe, args: ["--no-launcher", mission] });
  assert.deepEqual(launchCommand(mission, { root, disableVr: true }).args, ["--force_disable_VR", "--no-launcher", mission]);
  assert.throws(() => launchCommand(path.join(root, "none.miz"), { root }), /does not exist/);
  assert.throws(() => launchCommand(exe, { root }), /\.miz/);
  assert.throws(() => launchCommand(mission, { root: path.join(root, "bin") }), /No DCS\.exe/);
});
