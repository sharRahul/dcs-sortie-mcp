/** The evaluation set must stay answerable: recompute every expected answer through the server. */
import { after, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { searchTools } from "../src/tools/search.js";
import { toolsetOf } from "../src/tools/toolsets.js";
// @ts-ignore Plain JavaScript, shared with scripts/dev/run-evals.mjs.
import { questions } from "../evals/questions.mjs";
// @ts-ignore Plain JavaScript, shared with scripts/dev/run-evals.mjs.
import { requests } from "../evals/requests.mjs";
import { findUnitType, resolveTheatreName } from "../src/data/reference.js";

/** An empty PC: no missions, no DCS. What the tools answer must not depend on this machine. */
const nothing = mkdtempSync(path.join(tmpdir(), "dcs-evals-"));
after(() => rmSync(nothing, { recursive: true, force: true }));
const client = new Client({ name: "evals", version: "1" });
const connected = client.connect(new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", "src/index.ts"],
  env: { ...process.env, DCS_MCP_STATE_DIR: "off", DCS_MCP_CORE_TOOLS: "false", DCS_SAVED_GAMES: nothing, DCS_INSTALL_DIR: nothing, DCS_MCP_GROUND_DIR: path.join(nothing, "ground") } as Record<string, string>, stderr: "ignore" }));

test("every evaluation answer can be reached with the tools", async () => {
  await connected;
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    assert.ok(!r.isError, `${name}: ${JSON.stringify(r.content)}`);
    return r.structuredContent;
  };
  assert.equal(questions.length, 10);
  const wrong: string[] = [];
  for (const q of questions) {
    const got = await q.solve(call);
    if (got !== q.answer) wrong.push(`${q.id}: expected ${q.answer}, tools give ${got}`);
  }
  assert.deepEqual(wrong, []);
});

test("the whole-mission requests name real maps and aircraft", () => {
  assert.equal(new Set(requests.map((r: { id: string }) => r.id)).size, requests.length);
  for (const { id, expect } of requests) {
    if (expect.map) assert.equal(resolveTheatreName(expect.map), expect.map, id);
    if (expect.aircraft) assert.ok(findUnitType(expect.aircraft), id);
  }
});

test("a PC that has never flown DCS still gets a mission from one call", async () => {
  await connected;
  const r = await client.callTool({ name: "dcs_miz_build_mission", arguments: { kind: "CAP", map: "Caucasus", aircraft: "F-16C_50", voice: false, save: false } });
  const data = r.structuredContent as { sessionId: string; saved: boolean; validation: { ok: boolean }; choices: unknown[] };
  assert.ok(!r.isError, JSON.stringify(r.content));
  assert.deepEqual([data.saved, data.validation.ok, data.choices.length > 0], [false, true, true]);
});

/** Plain requests, each with a tool that must be among the first five results. */
const REQUESTS: [string, string][] = [
  ["make me a mission", "dcs_miz_build_mission"],
  ["build a complete strike mission", "dcs_miz_build_mission"],
  ["something different every time", "dcs_miz_add_random_event"],
  ["place a sam site", "dcs_miz_add_ground_group"],
  ["sam site templates", "dcs_list_site_templates"],
  ["refuelling tanker", "dcs_miz_create_flight"],
  ["add airplane", "dcs_miz_add_aircraft_group"],
  ["delete group", "dcs_miz_remove_group"],
  ["erase a trigger", "dcs_miz_remove_trigger"],
  ["spawn enemies when player enters zone", "dcs_miz_add_reactive_spawn"],
  ["carrier landing", "dcs_miz_add_carrier_recovery"],
  ["fog", "dcs_miz_set_weather"],
  ["change the weather", "dcs_miz_set_weather"],
  ["save the mission", "dcs_miz_save_as"],
  ["open an existing mission", "dcs_miz_open"],
  ["waypoints", "dcs_miz_add_waypoint"],
  ["radio voice lines", "dcs_audio_convert"],
  ["airport frequencies", "dcs_airfield_radio"],
  ["what weapons can it carry", "dcs_list_loadouts"],
  ["skynet", "dcs_miz_configure_iads"],
  ["check mission for errors", "dcs_miz_validate"],
  ["is DCS running", "dcs_bridge_status"],
  ["draw a circle on the map", "dcs_miz_add_drawing"],
  ["helicopter troop pickup", "dcs_miz_make_troop_transport"],
  ["dcs_miz_set_route", "dcs_miz_set_route"],
];

test("plain requests find the right tool near the top", async (t) => {
  t.after(() => client.close());
  await connected;
  const sets = toolsetOf();
  const tools = (await client.listTools()).tools.map((x) => ({ name: x.name, title: x.title, description: x.description ?? "", toolset: sets.get(x.name) }));
  const missed = REQUESTS.flatMap(([query, wanted]) => {
    const top = searchTools(tools, query).slice(0, 5).map((x) => x.name);
    return top.includes(wanted) ? [] : [`${query}: wanted ${wanted}, got ${top.join(" ")}`];
  });
  assert.deepEqual(missed, []);
  assert.deepEqual(searchTools(tools, "zzzz qqqq"), []);
  assert.equal(searchTools(tools, "").length, tools.length);
});
