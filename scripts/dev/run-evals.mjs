#!/usr/bin/env node
/**
 * Ask a real model the questions in evals/questions.mjs with only this server's tools, and
 * compare its answers. Uses the installed `claude` CLI and its account, so it costs usage;
 * tests/evals.test.ts is the free check that the questions are still answerable.
 *   npm run build && node scripts/dev/run-evals.mjs [--model <name>] [--only <id,id>] [--parallel <n>] [--all-tools]
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { questions } from "../../evals/questions.mjs";

const { values } = parseArgs({ options: { model: { type: "string" }, only: { type: "string" }, parallel: { type: "string", default: "4" }, "all-tools": { type: "boolean", default: false } } });
const only = values.only?.split(",");
const chosen = questions.filter((q) => !only || only.includes(q.id));
if (!chosen.length) throw new Error(`No such question. Ids: ${questions.map((q) => q.id).join(", ")}`);

// An empty folder outside the repository: the model must use the tools, not read the source.
const work = mkdtempSync(path.join(tmpdir(), "dcs-evals-"));
const config = path.join(work, "mcp.json");
const entry = fileURLToPath(new URL("../../dist/index.js", import.meta.url));
writeFileSync(config, JSON.stringify({ mcpServers: { dcs: { command: process.execPath, args: [entry], env: { DCS_MCP_STATE_DIR: "off", DCS_MCP_CORE_TOOLS: String(!values["all-tools"]) } } } }));

function ask(q) {
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--mcp-config", config,
    "--tools", "", "--allowedTools", "mcp__dcs", "--max-turns", "20", ...(values.model ? ["--model", values.model] : [])];
  const prompt = `${q.question}\n\nUse the dcs tools; do not answer from memory. End with a last line of the form ANSWER: <answer>`;
  return new Promise((resolve) => {
    const child = spawn("claude", args, { cwd: work, stdio: ["pipe", "pipe", "pipe"], timeout: 240_000 });
    let out = "", err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", (error) => resolve({ q, tools: [], failure: error.message }));
    child.on("close", () => {
      const events = out.split("\n").flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
      const tools = events.filter((e) => e.type === "assistant").flatMap((e) => e.message.content).filter((c) => c.type === "tool_use").map((c) => c.name.replace("mcp__dcs__", ""));
      const result = events.find((e) => e.type === "result");
      const got = /ANSWER:\s*(.+?)\s*$/.exec(result?.result ?? "")?.[1].replace(/[*`'"]/g, "").trim();
      resolve({ q, tools, got, failure: got === undefined ? (result?.result ?? result?.subtype ?? err.trim()).slice(0, 200) || "no answer" : undefined });
    });
    child.stdin.end(prompt);
  });
}

const results = [];
const queue = [...chosen];
await Promise.all(Array.from({ length: Math.max(1, Number(values.parallel) || 1) }, async () => {
  for (let q = queue.shift(); q; q = queue.shift()) {
    const r = await ask(q);
    r.pass = r.got?.toLowerCase() === q.answer.toLowerCase();
    results.push(r);
    console.log(`${r.pass ? "PASS" : "FAIL"} ${q.id}: ${r.failure ?? r.got}${r.pass ? "" : ` (expected ${q.answer})`}  [${r.tools.join(" > ")}]`);
  }
}));
rmSync(work, { recursive: true, force: true });
const passed = results.filter((r) => r.pass).length;
console.log(`${passed}/${results.length} correct, ${(results.reduce((n, r) => n + r.tools.length, 0) / results.length).toFixed(1)} tool calls on average`);
process.exitCode = passed === results.length ? 0 : 1;
