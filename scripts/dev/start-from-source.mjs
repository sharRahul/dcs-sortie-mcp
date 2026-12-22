#!/usr/bin/env node
/**
 * Start the server from a checkout, installing and building first when needed. `.mcp.json`
 * uses it because a fresh clone (every cloud session) has neither node_modules nor dist, and
 * the client would only report "connection closed". Released packages start dist/index.js.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const at = (...parts) => path.join(root, ...parts);

function run(command, args, options = {}) {
  // stdout belongs to the MCP protocol: send build output to stderr.
  const result = spawnSync(command, args, { cwd: root, stdio: ["ignore", 2, 2], ...options });
  if (result.status !== 0) {
    console.error(`dcs-sortie-mcp: '${command} ${args.join(" ")}' failed${result.error ? `: ${result.error.message}` : ""}`);
    process.exit(1);
  }
}

const modified = (file) => (existsSync(file) ? statSync(file).mtimeMs : 0);
const newestSource = () =>
  Math.max(...readdirSync(at("src"), { recursive: true }).map((file) => modified(at("src", file))), modified(at("package-lock.json")));

// npm writes node_modules/.package-lock.json when it installs: missing means never installed, and
// older than package-lock.json means a pull changed the dependencies.
if (modified(at("node_modules", ".package-lock.json")) < modified(at("package-lock.json"))) {
  run("npm", ["ci", "--no-audit", "--no-fund"], { shell: process.platform === "win32" });
}
if (modified(at("dist", "index.js")) < newestSource()) run(process.execPath, [at("node_modules", "typescript", "bin", "tsc")]);
await import(pathToFileURL(at("dist", "index.js")).href);
