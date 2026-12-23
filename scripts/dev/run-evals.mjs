#!/usr/bin/env node
/**
 * Ask a real model the questions in evals/questions.mjs with only this server's tools, and
 * compare its answers. Uses the installed `claude` CLI and its account, so it costs usage;
 * tests/evals.test.ts is the free check that the questions are still answerable.
 *   npm run build && node scripts/dev/run-evals.mjs [--missions] [--model <name>] [--only <id,id>] [--parallel <n>] [--all-tools]
 * --missions gives the requests in evals/requests.mjs instead and scores the mission file that comes
 * out: what is missing, what differs from the request, how many calls it took, and whether the model
 * asked something instead of building.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { questions } from "../../evals/questions.mjs";
import { requests } from "../../evals/requests.mjs";
import { missionOutputDirectory } from "../../dist/mission-output.js";

const { values } = parseArgs({ options: { model: { type: "string" }, only: { type: "string" }, parallel: { type: "string", default: "4" }, "all-tools": { type: "boolean", default: false }, missions: { type: "boolean", default: false } } });
const only = values.only?.split(",");
const all = values.missions ? requests : questions;
const chosen = all.filter((q) => !only || only.includes(q.id));
if (!chosen.length) throw new Error(`No such question. Ids: ${all.map((q) => q.id).join(", ")}`);

// An empty folder outside the repository: the model must use the tools, not read the source.
const work = mkdtempSync(path.join(tmpdir(), "dcs-evals-"));
const entry = fileURLToPath(new URL("../../dist/index.js", import.meta.url));
/** Each run gets its own server and its own folder for missions. */
function configFor(q) {
  // Missions go to the MCP mission folder like any other, each request in a folder of its own.
  const folder = values.missions ? path.join(missionOutputDirectory(), "Evaluation", q.id) : path.join(work, q.id), config = path.join(work, `${q.id}.json`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(config, JSON.stringify({ mcpServers: { dcs: { command: process.execPath, args: [entry], env: { DCS_MCP_STATE_DIR: "off", DCS_MISSION_OUTPUT_DIR: folder, DCS_MCP_CORE_TOOLS: String(!values["all-tools"]) } } } }));
  return config;
}

function ask(q) {
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--mcp-config", configFor(q),
    "--tools", "", "--allowedTools", "mcp__dcs", "--max-turns", values.missions ? "60" : "20", ...(values.model ? ["--model", values.model] : [])];
  const prompt = values.missions ? q.request : `${q.question}\n\nUse the dcs tools; do not answer from memory. End with a last line of the form ANSWER: <answer>`;
  return new Promise((resolve) => {
    const child = spawn("claude", args, { cwd: work, stdio: ["pipe", "pipe", "pipe"], timeout: values.missions ? 600_000 : 240_000 });
    let out = "", err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", (error) => resolve({ q, tools: [], saved: [], reply: "", failure: error.message }));
    child.on("close", () => {
      const events = out.split("\n").flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
      const tools = events.filter((e) => e.type === "assistant").flatMap((e) => e.message.content).filter((c) => c.type === "tool_use").map((c) => c.name.replace("mcp__dcs__", ""));
      const result = events.find((e) => e.type === "result");
      const saved = [...out.matchAll(/\\?"outPath\\?"\s*:\s*\\?"(.+?\.miz)\\?"/g)].map((m) => m[1].replace(/\\+/g, "/"));
      const got = /ANSWER:\s*(.+?)\s*$/.exec(result?.result ?? "")?.[1].replace(/[*`'"]/g, "").trim();
      resolve({ q, tools, saved, reply: result?.result ?? "", got, failure: got === undefined ? (result?.result ?? result?.subtype ?? err.trim()).slice(0, 200) || "no answer" : undefined });
    });
    child.stdin.end(prompt);
  });
}

/** What is wrong with the last saved mission, read from the file itself. */
async function inspect({ q, saved, reply }) {
  const file = saved.filter((one) => existsSync(one)).at(-1);
  if (!file) return [/\?/.test(reply) ? "asked instead of building" : "no mission was saved"];
  const load = (name) => import(new URL(`../../dist/${name}.js`, import.meta.url).href);
  const [{ openSession }, { sessionNextSteps }, { validateMission }, { allGroups }, { luaArray }] = await Promise.all(["miz/sessions", "miz/next-steps", "miz/validator", "miz/lookup", "miz/lua"].map(load));
  const session = await openSession(file), { mission } = session, problems = [];
  const flights = [...allGroups(mission)].filter(({ group }) => luaArray(group.units).some((unit) => ["Player", "Client"].includes(unit.skill)));
  const units = flights.flatMap(({ group }) => luaArray(group.units)).filter((unit) => ["Player", "Client"].includes(unit.skill));
  const want = (what, wanted, got) => { if (wanted !== undefined && wanted !== got) problems.push(`${what}: wanted ${wanted}, got ${got}`); };
  want("map", q.expect.map, mission.theatre);
  want("aircraft", q.expect.aircraft, units[0]?.type);
  want("side", q.expect.side, flights[0]?.side);
  want("start", q.expect.start, luaArray(flights[0]?.group.route?.points)[0]?.type);
  want("players", q.expect.players, units.length);
  problems.push(...validateMission(session.document, mission).errors.map((error) => `error: ${error.message ?? error}`));
  problems.push(...sessionNextSteps(session).missing.filter((step) => step.need !== "common").map((step) => `missing: ${step.add}`));
  return problems;
}

const results = [];
const queue = [...chosen];
await Promise.all(Array.from({ length: Math.max(1, Number(values.parallel) || 1) }, async () => {
  for (let q = queue.shift(); q; q = queue.shift()) {
    const r = await ask(q);
    if (values.missions) {
      const problems = await inspect(r).catch((error) => [error.message]);
      r.pass = !problems.length;
      results.push(r);
      console.log(`${r.pass ? "PASS" : "FAIL"} ${q.id}: ${r.tools.length} calls${problems.length ? `; ${problems.join("; ")}` : ""}  [${r.tools.join(" > ")}]`);
      continue;
    }
    r.pass = r.got?.toLowerCase() === q.answer.toLowerCase();
    results.push(r);
    console.log(`${r.pass ? "PASS" : "FAIL"} ${q.id}: ${r.failure ?? r.got}${r.pass ? "" : ` (expected ${q.answer})`}  [${r.tools.join(" > ")}]`);
  }
}));
rmSync(work, { recursive: true, force: true });
const passed = results.filter((r) => r.pass).length;
console.log(`${passed}/${results.length} correct, ${(results.reduce((n, r) => n + r.tools.length, 0) / results.length).toFixed(1)} tool calls on average`);
process.exitCode = passed === results.length ? 0 : 1;
