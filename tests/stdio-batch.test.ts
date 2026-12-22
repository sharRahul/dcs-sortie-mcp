/** Clients such as the Raiker launcher write a batch and close stdin; every request must still be answered. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "batch", version: "1" } } };
const call = (id: number, name: string, args: object) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

/** Send everything at once, close stdin, and wait for the server to exit by itself. */
function batch(messages: object[], env: Record<string, string>) {
  return new Promise<Map<number, any>>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "ignore"] });
    const timer = setTimeout(() => { child.kill(); reject(new Error("the server did not exit after stdin closed")); }, 20_000);
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.on("close", () => {
      clearTimeout(timer);
      resolve(new Map(out.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)).map((r) => [r.id, r])));
    });
    child.stdin.end([initialize, { jsonrpc: "2.0", method: "notifications/initialized" }, ...messages].map((m) => JSON.stringify(m) + "\n").join(""));
  });
}

test("a batch is answered in full after stdin closes, then the server exits", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "dcs-batch-"));
  const env = { DCS_MCP_STATE_DIR: path.join(dir, "state"), DCS_MISSION_OUTPUT_DIR: dir };
  try {
    const { sessionId } = (await batch([call(2, "dcs_miz_new", { theatre: "Caucasus" })], env)).get(2).result.structuredContent;
    // Saving does real file work, so it is still running when stdin ends.
    const replies = await batch([call(2, "dcs_miz_save_as", { sessionId, outPath: "a.miz" }), call(3, "dcs_miz_save_as", { sessionId, outPath: "b.miz" })], env);
    assert.equal(replies.get(2)?.result.structuredContent.saved, true);
    assert.equal(replies.get(3)?.result.structuredContent.saved, true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a cancelled request does not keep the server alive", async () => {
  await batch([call(2, "dcs_bridge_status", {}), { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 2 } }], { DCS_MCP_STATE_DIR: "off" });
});
