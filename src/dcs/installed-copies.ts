/**
 * Every copy of this server that an AI app on this machine is set up to start. Two entries in one
 * app show the model two sets of the same tools, and a copy left behind by an old install keeps
 * running old code; neither gives any error. Settings files are only read, and only names, paths
 * and versions leave this module: entries can hold API keys.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { claudeDesktopConfigPath } from "./claude-desktop.js";

export interface InstalledCopy {
  /** The app that starts it. Entries of one app are all loaded together. */
  app: string;
  /** Name of the entry in that app. */
  name: string;
  /** Settings file or folder that holds the entry. */
  where: string;
  version?: string;
  /** False when the entry's script is gone, so the app cannot start it. */
  exists: boolean;
}

const PACKAGE_NAMES = new Set(["dcs-sortie-mcp", "dcs-mcp-server", "dcs-mcp"]);

type Entry = { command?: unknown; args?: unknown; cwd?: unknown };

function readJson(file: string): any {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

function folders(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** The version of this package that contains `script`, found from the nearest package.json. */
function packageVersion(script: string): string | undefined {
  for (let dir = path.dirname(script); ; dir = path.dirname(dir)) {
    const pkg = readJson(path.join(dir, "package.json"));
    if (pkg?.name) return PACKAGE_NAMES.has(pkg.name) ? String(pkg.version) : undefined;
    if (dir === path.dirname(dir)) return undefined;
  }
}

/** The entry as a copy of this server, or undefined when it starts something else. */
function copyOf(app: string, name: string, where: string, entry: Entry, base?: string): InstalledCopy | undefined {
  const args = Array.isArray(entry?.args) ? entry.args.filter((arg): arg is string => typeof arg === "string") : [];
  const script = args.find((arg) => /\.[cm]?js$/i.test(arg));
  if (script) {
    const cwd = typeof entry.cwd === "string" ? entry.cwd : base;
    if (!path.isAbsolute(script) && !cwd) return undefined;
    const file = path.resolve(cwd ?? "", script);
    const version = packageVersion(file);
    if (version) return { app, name, where, version, exists: existsSync(file) };
    // The folder is gone, so only its name can say what it was.
    if (!existsSync(file) && /dcs-(sortie-)?mcp/i.test(file)) return { app, name, where, exists: false };
    return undefined;
  }
  // An npx entry: this project is not on npm, so it can never be a good copy.
  return args.some((arg) => /^dcs-(sortie-mcp|mcp-server)(@|$)/i.test(arg)) ? { app, name, where, exists: false } : undefined;
}

/** `[mcp_servers.<name>]` tables of Codex's config.toml: only command, args, cwd and enabled are read. */
function codexServers(text: string): Map<string, Entry & { enabled?: boolean }> {
  const servers = new Map<string, Entry & { enabled?: boolean }>();
  let table: (Entry & { enabled?: boolean }) | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      const name = /^\[mcp_servers\.(?:"([^"]+)"|([^\].]+))\]$/.exec(line);
      table = name ? {} : undefined;
      if (table) servers.set(name![1] ?? name![2], table);
      continue;
    }
    const field = /^(args|cwd|enabled)\s*=\s*(.+)$/.exec(line);
    if (!table || !field) continue;
    const strings = [...field[2].matchAll(/'([^']*)'|"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1] ?? m[2].replace(/\\(.)/g, "$1"));
    if (field[1] === "args") table.args = strings;
    else if (field[1] === "cwd") table.cwd = strings[0];
    else table.enabled = !field[2].startsWith("false");
  }
  return servers;
}

/** `cwd` is the project folder, for Claude Code entries that belong to one project. */
export function installedCopies(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): InstalledCopy[] {
  const out: InstalledCopy[] = [];
  const add = (copy: InstalledCopy | undefined) => {
    if (copy) out.push(copy);
  };
  const home = env.USERPROFILE ?? env.HOME ?? "";

  let config = "";
  try {
    config = claudeDesktopConfigPath(process.platform, env);
  } catch {
    /* no home folder: nothing to look at */
  }
  if (config) {
    for (const [name, entry] of Object.entries<Entry>(readJson(config)?.mcpServers ?? {})) add(copyOf("Claude Desktop", name, config, entry));
    const extensions = path.join(path.dirname(config), "Claude Extensions");
    for (const id of folders(extensions)) {
      const manifest = readJson(path.join(extensions, id, "manifest.json"));
      if (!PACKAGE_NAMES.has(manifest?.name)) continue;
      if (readJson(path.join(path.dirname(config), "Claude Extensions Settings", `${id}.json`))?.isEnabled === false) continue;
      out.push({ app: "Claude Desktop", name: `${manifest.display_name ?? manifest.name} (extension)`, where: path.join(extensions, id),
        version: String(manifest.version), exists: existsSync(path.join(extensions, id, manifest.server?.entry_point ?? "")) });
    }
  }
  if (!home) return out;

  const claudeCode = path.join(home, ".claude.json");
  const settings = readJson(claudeCode);
  for (const [name, entry] of Object.entries<Entry>(settings?.mcpServers ?? {})) add(copyOf("Claude Code", name, claudeCode, entry));
  const samePath = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  for (const [project, value] of Object.entries<any>(settings?.projects ?? {})) {
    if (!samePath(project, cwd)) continue;
    for (const [name, entry] of Object.entries<Entry>(value?.mcpServers ?? {})) add(copyOf("Claude Code", name, claudeCode, entry, cwd));
  }
  const shared = path.join(cwd, ".mcp.json");
  for (const [name, entry] of Object.entries<Entry>(readJson(shared)?.mcpServers ?? {})) add(copyOf("Claude Code", name, shared, entry, cwd));

  const codex = path.join(home, ".codex", "config.toml");
  let toml = "";
  try {
    toml = readFileSync(codex, "utf8");
  } catch {
    /* Codex is not installed */
  }
  for (const [name, entry] of codexServers(toml)) if (entry.enabled !== false) add(copyOf("Codex", name, codex, entry));
  return out;
}

/** Negative when `a` is the older version. */
export function compareVersions(a: string, b: string): number {
  const parts = (version: string) => version.replace(/^v/, "").split(/[.-]/).map((part) => Number(part) || 0);
  const [left, right] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((left[i] ?? 0) !== (right[i] ?? 0)) return (left[i] ?? 0) - (right[i] ?? 0);
  return 0;
}
