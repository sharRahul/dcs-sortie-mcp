/**
 * Keeping an installed copy current. This project is distributed only through GitHub releases, so
 * no package manager or extension store updates it. A running server looks for a newer release at
 * most once a day and mentions it; installing one always takes a request from the user.
 *
 * Downloads come from this repository's latest release and must match the SHA-256 GitHub lists.
 */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import AdmZip from "adm-zip";
import { PACKAGE_ROOT, PACKAGE_VERSION } from "../paths.js";
import { requestSignal } from "../request.js";
import { compareVersions } from "./installed-copies.js";

export const RELEASES_PAGE = "https://github.com/sharRahul/dcs-sortie-mcp/releases/latest";
const RELEASES_API = "https://api.github.com/repos/sharRahul/dcs-sortie-mcp/releases/latest";
const HEADERS = { "User-Agent": "dcs-sortie-mcp" };
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DOWNLOAD = 100 * 1024 * 1024;

export interface Release {
  version: string;
  assets: { name: string; url: string; size: number; sha256?: string }[];
}

/** How this copy was installed, which decides how it can be replaced. */
export type InstallKind = "extension" | "package" | "plugin" | "clone";

export interface UpdateResult {
  current: string;
  latest: string;
  kind: InstallKind;
  /** installed = restart the app; downloaded = the user finishes in the app; manual = steps only. */
  status: "current" | "installed" | "downloaded" | "manual" | "not_confirmed";
  file?: string;
  message: string;
}

export function installKind(root = PACKAGE_ROOT): InstallKind {
  if (existsSync(path.join(path.dirname(root), "manifest.json"))) return "extension";
  if (existsSync(path.join(path.dirname(root), "plugin.json")) || root.split(path.sep).includes(".codex")) return "plugin";
  if (path.basename(path.dirname(root)) === "node_modules") return "package";
  return "clone";
}

/** Give up after `ms`, or when the client cancels the call. */
function deadline(ms: number): AbortSignal {
  const cancelled = requestSignal();
  return cancelled ? AbortSignal.any([cancelled, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
}

/** npm's own script, run with this Node: npm.cmd would need a shell. */
function npmScript(): string {
  const folders = [path.dirname(process.execPath), ...(process.env.PATH ?? "").split(path.delimiter)].filter(Boolean);
  const script = folders
    .flatMap((folder) => [path.join(folder, "node_modules", "npm", "bin", "npm-cli.js"), path.join(folder, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js")])
    .find((file) => existsSync(file));
  if (!script) throw new Error(`npm was not found, so the update cannot be installed. Download it from ${RELEASES_PAGE}`);
  return script;
}

export async function latestRelease(): Promise<Release> {
  const response = await fetch(RELEASES_API, { headers: { ...HEADERS, Accept: "application/vnd.github+json" }, signal: deadline(10_000) });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  const body = (await response.json()) as { tag_name?: unknown; assets?: { name: string; browser_download_url: string; size: number; digest?: string }[] };
  const version = /^v?(\d+\.\d+\.\d+)$/.exec(String(body.tag_name))?.[1];
  if (!version) throw new Error("The latest release has no usable version number");
  return {
    version,
    assets: (body.assets ?? []).map((asset) => ({ name: asset.name, url: asset.browser_download_url, size: asset.size,
      sha256: /^sha256:([a-f0-9]{64})$/.exec(asset.digest ?? "")?.[1] })),
  };
}

export async function downloadAsset(release: Release, name: string): Promise<Buffer> {
  const asset = release.assets.find((candidate) => candidate.name === name);
  if (!asset) throw new Error(`Release ${release.version} has no ${name}. See ${RELEASES_PAGE}`);
  if (!asset.sha256) throw new Error(`GitHub lists no checksum for ${name}, so it was not downloaded`);
  if (asset.size > MAX_DOWNLOAD) throw new Error(`${name} is unexpectedly large (${asset.size} bytes)`);
  const response = await fetch(asset.url, { headers: HEADERS, signal: deadline(300_000) });
  if (!response.ok) throw new Error(`Downloading ${name} failed: GitHub answered ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== asset.sha256) throw new Error(`${name} does not match its published checksum; nothing was installed`);
  return bytes;
}

async function save(folder: string, name: string, bytes: Buffer): Promise<string> {
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, name);
  await writeFile(file, bytes);
  return file;
}

/** Install the latest release over this copy, or get as far as this kind of install allows. */
export async function updateServer(options: { root?: string; downloads?: string; reveal?: boolean; checkOnly?: boolean; confirm?: (question: string) => Promise<string | undefined> } = {}): Promise<UpdateResult> {
  const root = options.root ?? PACKAGE_ROOT;
  const release = await latestRelease();
  const current = (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version: string }).version;
  const kind = installKind(root);
  const base = { current, latest: release.version, kind };
  if (compareVersions(current, release.version) >= 0) return { ...base, status: "current", message: `${current} is up to date (latest release: ${release.version}).` };

  if (kind !== "clone") {
    const question = kind === "package"
      ? `Update DCS Sortie MCP from ${current} to ${release.version}?`
      : `Download the ${kind === "plugin" ? "ChatGPT plugin" : "Claude Desktop extension"} for DCS Sortie MCP ${release.version} from GitHub? (This is ${current}.)`;
    if (options.checkOnly) return { ...base, status: "not_confirmed", message: `${question} Choose the update action or say “Update DCS Sortie MCP” to continue.` };
    const refused = await options.confirm?.(question);
    if (refused) return { ...base, status: "not_confirmed", message: refused };
  }
  if (kind === "extension" || kind === "plugin") {
    const name = kind === "plugin" ? `dcs-chatgpt-plugin-${release.version}.zip` : `dcs-claude-desktop-${release.version}.mcpb`;
    const file = await save(options.downloads ?? path.join(homedir(), "Downloads"), name, await downloadAsset(release, name));
    if (options.reveal !== false && process.platform === "win32")
      spawn("explorer.exe", [`/select,"${file}"`], { detached: true, stdio: "ignore", windowsVerbatimArguments: true }).on("error", () => {}).unref();
    if (kind === "plugin") return { ...base, status: "downloaded", file,
      message: `Downloaded and verified ${file}. Extract it into plugins/dcs-chatgpt in your repository clone, reinstall the plugin from the local marketplace and restart the app.` };
    return { ...base, status: "downloaded", file,
      message: `Version ${release.version} was downloaded and checked: ${file}\nClaude Desktop only lets you install it: open Settings > Desktop app, choose Manage next to Extensions, drag the file onto that page, choose Install, then restart Claude Desktop.` };
  }
  if (kind === "package") {
    const folder = path.dirname(path.dirname(root));
    const name = `dcs-sortie-mcp-${release.version}.tgz`;
    const inner = new AdmZip(await downloadAsset(release, `dcs-others-${release.version}.zip`)).getEntry(name);
    if (!inner) throw new Error(`The release download does not contain ${name}`);
    const file = await save(folder, name, inner.getData());
    await promisify(execFile)(process.execPath, [npmScript(), "install", "--ignore-scripts", "--no-audit", "--no-fund", file], { cwd: folder, windowsHide: true, timeout: 300_000 });
    const installed = (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version: string }).version;
    if (installed !== release.version) throw new Error(`npm finished, but ${root} is still version ${installed}`);
    return { ...base, status: "installed", file, message: `Updated ${current} to ${release.version}. Restart every app that uses this server.` };
  }
  return { ...base, status: "manual", message: `Version ${release.version} is available. This copy is a source folder (${root}). In it run: git pull, then npm ci, then npm run build. Then restart the app.` };
}

const cacheFile = () => path.join(tmpdir(), "dcs-mcp-latest-release.json");

/** Off with DCS_MCP_UPDATE_CHECK=false, and whenever the server may not keep state. */
export function updateCheckEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !/^(0|false|off|no)$/i.test(env.DCS_MCP_UPDATE_CHECK?.trim() ?? "") && !/^off$/i.test(env.DCS_MCP_STATE_DIR?.trim() ?? "");
}

/** The newer version found by an earlier check, if any. Reads one local file; never goes online. */
export function knownUpdate(file = cacheFile(), current = PACKAGE_VERSION): string | undefined {
  if (!updateCheckEnabled()) return undefined;
  try {
    const { version } = JSON.parse(readFileSync(file, "utf8")) as { version?: unknown };
    return typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version) && compareVersions(current, version) < 0 ? version : undefined;
  } catch {
    return undefined;
  }
}

/** Look for a newer release at most once a day, for the next start. Never throws. */
export async function refreshKnownUpdate(file = cacheFile()): Promise<void> {
  if (!updateCheckEnabled()) return;
  try {
    const checked = existsSync(file) ? Number((JSON.parse(readFileSync(file, "utf8")) as { checked?: unknown }).checked) : 0;
    if (Date.now() - checked < DAY_MS) return;
  } catch {
    /* unreadable: check again */
  }
  try {
    const { version } = await latestRelease();
    await writeFile(file, JSON.stringify({ checked: Date.now(), version }));
  } catch {
    /* offline or rate-limited: the next start tries again */
  }
}
