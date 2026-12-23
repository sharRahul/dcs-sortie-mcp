#!/usr/bin/env node
/**
 * Run the test suite on every platform. `node --test tests/*.test.ts` relies on
 * the shell to expand the glob, which Windows shells do not, and node's own
 * glob support only arrived in Node 22.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// fileURLToPath, not import.meta.dirname: the latter is Node 20.11+.
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..", "tests");
const files = readdirSync(dir)
  .filter((f) => f.endsWith(".test.ts"))
  .sort()
  .map((f) => path.join("tests", f));
// Optional, checksum-verified local pydcs wheel source. Explicit CI/user configuration wins.
const localPydcs = path.resolve(dir, "..", ".verification-pydcs", "src");
const env = { ...process.env };
if (!env.PYDCS_SRC && existsSync(path.join(localPydcs, "dcs", "mission.py"))) {
  env.PYDCS_SRC = localPydcs;
}
// Tests must not depend on, or write to, what was learned from the missions on this PC.
env.DCS_MCP_BACKGROUND_LEARNING = 'false';
env.DCS_MCP_GROUND_DIR = path.join(tmpdir(), `dcs-mcp-test-ground-${process.pid}`);
const result = spawnSync(process.execPath, ["--test", "--import", "tsx", ...process.argv.slice(2), ...files], {
  stdio: "inherit",
  env,
});
process.exit(result.status ?? 1);
