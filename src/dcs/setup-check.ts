/**
 * One list of everything that has to be in place, each line with what to do about it. Served as
 * `dcs-sortie-mcp doctor` and as dcs_status setup=true. Nothing is changed, and this
 * goes online only when the caller asks for the release check.
 */
import { existsSync, statSync } from "node:fs";
import { speechAvailable } from "../audio/speech.js";
import { bridgeRequest } from "../bridge/client.js";
import { missionOutputDirectory } from "../mission-output.js";
import { PACKAGE_VERSION } from "../paths.js";
import { findSavedGamesDirs, installHook } from "./install.js";
import { installInfo } from "./install-info.js";
import { compareVersions, installedCopies, type InstalledCopy } from "./installed-copies.js";
import { knownUpdate, latestRelease, RELEASES_PAGE } from "./update.js";

export interface SetupCheck {
  name: string;
  /** problem = something will not work; optional = a feature is off; ok = nothing to do. */
  status: "ok" | "optional" | "problem";
  message: string;
  fix?: string;
}

export interface SetupReport {
  version: string;
  ready: boolean;
  checks: SetupCheck[];
  copies: InstalledCopy[];
}

export function checkCopies(copies: InstalledCopy[], version = PACKAGE_VERSION): SetupCheck[] {
  const checks: SetupCheck[] = [];
  const label = (copy: InstalledCopy) => `'${copy.name}'${copy.version ? ` ${copy.version}` : ""}`;
  for (const app of new Set(copies.map((copy) => copy.app))) {
    const own = copies.filter((copy) => copy.app === app);
    if (own.length > 1)
      checks.push({ name: `${app}: duplicate servers`, status: "problem",
        message: `${app} starts this server ${own.length} times: ${own.map(label).join(", ")}. The assistant sees every tool more than once.`,
        fix: `Keep one and remove or turn off the others in ${app}, then restart it. They are set in: ${[...new Set(own.map((copy) => copy.where))].join("; ")}` });
    for (const copy of own) {
      if (!copy.exists)
        checks.push({ name: `${app}: ${copy.name}`, status: "problem", message: `The entry in ${copy.where} points to a server that is not there.`,
          fix: "Remove the entry, or install the server again." });
      else if (copy.version && compareVersions(copy.version, version) < 0)
        checks.push({ name: `${app}: ${copy.name}`, status: "problem", message: `This copy is version ${copy.version}; the one checking is ${version}.`,
          fix: `Update it from ${RELEASES_PAGE} and restart ${app}.` });
      else if (copy.version && compareVersions(copy.version, version) > 0)
        checks.push({ name: `${app}: ${copy.name}`, status: "optional", message: `This copy is version ${copy.version}, newer than the one checking (${version}).`,
          fix: "Use the newer copy everywhere." });
    }
  }
  if (!checks.length && copies.length) checks.push({ name: "Installed copies", status: "ok", message: copies.map((copy) => `${copy.app}: ${label(copy)}`).join("; ") });
  return checks;
}

async function releaseCheck(online: boolean): Promise<SetupCheck | undefined> {
  const name = "Latest release";
  const fix = "Ask your assistant to update DCS Sortie MCP, or run the server with 'update'.";
  if (!online) {
    const version = knownUpdate();
    return version ? { name, status: "optional", message: `${version} is available; this is ${PACKAGE_VERSION}.`, fix } : undefined;
  }
  try {
    const { version } = await latestRelease();
    return compareVersions(PACKAGE_VERSION, version) < 0
      ? { name, status: "optional", message: `${version} is available; this is ${PACKAGE_VERSION}.`, fix }
      : { name, status: "ok", message: `${PACKAGE_VERSION} is up to date (latest release: ${version}).` };
  } catch (error) {
    return { name, status: "optional", message: `Could not check for a newer release: ${(error as Error).message}` };
  }
}

export async function checkSetup({ host, port, checkUpdates }: { host: string; port: number; checkUpdates?: boolean }): Promise<SetupReport> {
  const checks: SetupCheck[] = [];

  try {
    const folder = missionOutputDirectory();
    if (!existsSync(folder)) checks.push({ name: "Mission folder", status: "ok", message: `${folder} (created on the first save)` });
    else if (statSync(folder).isDirectory()) checks.push({ name: "Mission folder", status: "ok", message: folder });
    else checks.push({ name: "Mission folder", status: "problem", message: `${folder} is a file, not a folder.`, fix: "Set DCS_MISSION_OUTPUT_DIR to a folder." });
  } catch (error) {
    checks.push({ name: "Mission folder", status: "problem", message: (error as Error).message, fix: "Set DCS_MISSION_OUTPUT_DIR to a full folder path, or clear it." });
  }

  const install = installInfo(process.env, true);
  checks.push(install.root
    ? { name: "DCS World", status: "ok", message: `${install.root}${install.version ? ` (${install.version})` : ""}` }
    : { name: "DCS World", status: "optional", message: "Not found. Missions can still be built; installed maps, mods, liveries and loadouts cannot be checked.",
        fix: "Set the DCS install folder (DCS_INSTALL_DIR), or run DCS once so it can be found." });

  const profiles = findSavedGamesDirs();
  if (!profiles.length)
    checks.push({ name: "DCS profile", status: "optional", message: "No Saved Games/DCS folder found, so the DCS log cannot be read.",
      fix: "Run DCS once, or set the DCS Saved Games folder (DCS_SAVED_GAMES)." });
  for (const profile of profiles) {
    const name = `Live link in ${profile.path}`;
    try {
      const { files } = await installHook({ savedGames: profile.path, dryRun: true });
      checks.push(files[0].status === "unchanged"
        ? { name, status: "ok", message: "The script is installed and current." }
        : files[0].status === "differs"
          ? { name, status: "optional", message: "The installed script differs from this version (older, or edited by you).",
              fix: "Ask for dcs_install_hook with overwrite (a backup is kept), then restart DCS." }
          : { name, status: "optional", message: "Not installed. Only needed for live control of a running DCS.", fix: "Ask for dcs_install_hook, then restart DCS." });
    } catch (error) {
      checks.push({ name, status: "problem", message: (error as Error).message, fix: "Correct the DCS Saved Games folder (DCS_SAVED_GAMES)." });
    }
  }

  try {
    await bridgeRequest({ cmd: "ping" }, { host, port });
    checks.push({ name: "Running DCS", status: "ok", message: `Connected at ${host}:${port}.` });
  } catch {
    checks.push({ name: "Running DCS", status: "optional", message: `No answer at ${host}:${port}. That is normal while DCS is closed.` });
  }

  const speech = await speechAvailable();
  checks.push(speech.ok
    ? { name: "Spoken ATC and briefings", status: "ok", message: `Available with ${speech.provider === "elevenlabs" ? "ElevenLabs" : "Windows"} voices.` }
    : { name: "Spoken ATC and briefings", status: "optional", message: `Off: ${speech.reason}. Missions keep DCS's own ATC.`,
        fix: "Install FFmpeg, and use Windows voices or an ElevenLabs key." });

  const copies = installedCopies();
  checks.push(...checkCopies(copies));
  const release = await releaseCheck(checkUpdates ?? false);
  if (release) checks.push(release);
  return { version: PACKAGE_VERSION, ready: !checks.some((check) => check.status === "problem"), checks, copies };
}

const MARK = { ok: "OK      ", optional: "OPTIONAL", problem: "PROBLEM " } as const;

export function renderSetup(report: SetupReport): string {
  const problems = report.checks.filter((check) => check.status === "problem").length;
  return [
    `DCS Sortie MCP ${report.version}: ${problems ? `${problems} thing(s) to fix` : "ready to build missions"}`,
    ...report.checks.map((check) => `${MARK[check.status]}  ${check.name}: ${check.message}${check.fix ? `\n          -> ${check.fix}` : ""}`),
  ].join("\n");
}
