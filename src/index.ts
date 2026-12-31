#!/usr/bin/env node
import {registerProductionTools} from './tools/production.js';
/**
 * DCS World MCP server.
 *
 * Capability groups over stdio (Claude, Codex, OpenCode, any MCP client):
 *   1. Offline .miz authoring, editing and inspection (no running DCS required).
 *   2. Offline reference data: unit types, countries, airfields, coordinates.
 *   3. Live control of a running DCS through runtime/dcs/Hooks/dcs-mcp-hook.lua.
 *   4. Diagnostics from dcs.log, which work with DCS closed.
 *
 * The server never executes Lua from a mission and never writes to a source mission file.
 *
 * `dcs-sortie-mcp install-hook [--saved-games <dir>] [--telemetry] [--force] [--dry-run]`
 * installs the live hook instead of starting the server.
 *
 * `dcs-sortie-mcp doctor [--check-updates]` lists what is set up and what is not.
 *
 * `dcs-sortie-mcp update` installs the latest GitHub release over this copy.
 *
 * `--toolsets <id,id>` and `--tools <name,name>` limit which tools the client sees; they add up.
 * By default only the everyday tools are listed and the assistant turns on the rest when needed;
 * `--toolsets all` or DCS_MCP_CORE_TOOLS=false lists everything from the start.
 *
 * `dcs-sortie-mcp install-claude-desktop [--config <file>]
 * [--name <key>] [--saved-games <dir>] [--dcs-install <dir>] [--bridge-host <host>]
 * [--bridge-port <port>] [--ffmpeg <exe>] [--force] [--dry-run]` registers this
 * server with the Claude Desktop app instead of starting the server.
 */
import { McpServer, type JSONRPCMessage } from "@modelcontextprotocol/server";
import { GuardedStdioTransport } from "./security/transport.js";
import { ALL, CORE, toolsInSets } from "./tools/toolsets.js";
import { captureCatalogue, registerCatalogueTool } from "./tools/catalogue.js";
import { registerMissionDesignTools } from "./tools/mission-design.js";
import { registerAdvancedAuthoringTools } from "./tools/advanced-authoring.js";
import { registerTerrainPlacementTools } from "./tools/terrain-placement.js";
import { registerTerrainTools } from "./tools/terrain.js";
import { registerAudioTools } from "./tools/audio.js";
import { registerMizTools } from "./tools/miz.js";
import { registerMizAuthoringTools } from "./tools/miz-authoring.js";
import { registerMizEditingTools } from "./tools/miz-editing.js";
import { registerMizDressingTools } from "./tools/miz-dressing.js";
import { registerReferenceTools } from "./tools/reference.js";
import { registerAcceptanceTools } from "./tools/acceptance.js";
import { registerRuntimeTools } from "./tools/runtime.js";
import { registerAircraftRuntimeTools } from "./tools/aircraft-runtime.js";
import { hostField, portField, registerBridgeTools } from "./tools/bridge.js";
import { registerMizExtendedTools } from "./tools/miz-extended.js";
import { registerMizRebuildTools } from "./tools/miz-rebuild.js";
import { registerMizExactTools } from "./tools/miz-exact.js";
import { registerMizInspectEditTools } from "./tools/miz-inspect-edit.js";
import { registerDataQualityTools } from "./tools/data-quality.js";
import { registerCampaignSceneTools } from "./tools/campaign-scene.js";
import { registerLearnedTypeTools } from "./tools/learned-types.js";
import { registerKnownGroundTools } from "./tools/known-ground.js";
import { registerBuildMissionTools } from "./tools/build-mission.js";
import { registerBattlefieldTools } from "./tools/battlefield.js";
import { registerDiagnosticTools } from "./tools/diagnostics.js";
import { registerPrompts, registerResources } from "./tools/resources.js";
import { enableSessionPersistence } from "./miz/sessions.js";
import { learnInBackground } from "./dcs/known-ground.js";
import { enableAirbasePacks } from "./dcs/airbase-packs.js";
import { enableLearnedTypes } from "./dcs/mission-learned.js";
import { enableCoreModTypes } from "./dcs/coremods.js";
import { enableInstalledSceneryTypes } from "./dcs/scenery-assets.js";
import { findSavedGamesDirs, installHook } from "./dcs/install.js";
import { configureClaudeDesktop } from "./dcs/claude-desktop.js";
import { checkSetup, renderSetup } from "./dcs/setup-check.js";
import { knownUpdate, refreshKnownUpdate, updateServer } from "./dcs/update.js";
import { SERVER_INSTRUCTIONS } from "./guide.js";
import { readFileSync } from "node:fs";
import { packagePath, PACKAGE_HOMEPAGE, PACKAGE_VERSION } from "./paths.js";

const CORE_NOTE = `Only the everyday tools are listed. Find others with dcs_tool_catalogue query=<words> and turn them on with enable=[<toolset id>]; if one still cannot be called, use dcs_run_tool.`;

function createServer({ names: selected, expandable }: Selection): { server: McpServer; beforeCall: (message: JSONRPCMessage) => void } {
  const update = knownUpdate();
  const base = update ? `${SERVER_INSTRUCTIONS}\n- Version ${update} of this server is out (this is ${PACKAGE_VERSION}). Tell the user once. Use dcs_check_update to show the update button on request.` : SERVER_INSTRUCTIONS;
  const server = new McpServer(
    {
      name: "dcs-sortie-mcp", title: "DCS Sortie MCP", version: PACKAGE_VERSION,
      websiteUrl: PACKAGE_HOMEPAGE,
      icons: [{
        src: `data:image/png;base64,${readFileSync(packagePath("assets", "branding", "chart", "icon-64.png")).toString("base64")}`,
        mimeType: "image/png", sizes: ["64x64"],
      }],
    },
    { instructions: expandable ? `${CORE_NOTE}\n\n${base}` : selected
      ? `This client exposes only these tools: ${[...selected].join(', ')}. Use only this selection; other tool examples in the guide are unavailable in this connection.\n\n${base}`
      : base }
  );
  const catalogue = captureCatalogue(server, selected, expandable);
  registerMizTools(server);
  registerAudioTools(server);
  registerAdvancedAuthoringTools(server);
  registerMissionDesignTools(server);
  registerTerrainTools(server);
  registerTerrainPlacementTools(server);
  registerMizAuthoringTools(server);
  registerMizEditingTools(server);
  registerMizDressingTools(server);
  registerMizExtendedTools(server);
  registerMizExactTools(server);
  registerMizInspectEditTools(server);
  registerDataQualityTools(server);
  registerCampaignSceneTools(server);
  registerLearnedTypeTools(server);
  registerKnownGroundTools(server);
  registerBuildMissionTools(server);
  registerBattlefieldTools(server);
  registerReferenceTools(server);
  registerBridgeTools(server);
  registerRuntimeTools(server);
  registerAircraftRuntimeTools(server);
  registerAcceptanceTools(server);
  registerProductionTools(server);
  registerDiagnosticTools(server);
  registerResources(server);
  registerPrompts(server);
  registerMizRebuildTools(server, catalogue.entries);
  registerCatalogueTool(server, catalogue.entries);
  const unknown = [...(selected ?? [])].filter(name => !catalogue.known.has(name));
  if (unknown.length) throw new Error(`Unknown --tools names: ${unknown.join(', ')}`);
  return { server, beforeCall: catalogue.beforeCall };
}

function cliFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function cliValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function installHookCli(args: string[]): Promise<number> {
  const flag = (name: string) => cliFlag(args, name);
  const value = (name: string) => cliValue(args, name);
  let savedGames = value("--saved-games");
  if (!savedGames) {
    const candidates = findSavedGamesDirs();
    if (candidates.length !== 1) {
      console.error(
        candidates.length === 0
          ? "No DCS Saved Games folder found. Pass --saved-games <dir> (or set DCS_SAVED_GAMES)."
          : `Several DCS profiles found; pass --saved-games with one of:\n${candidates.map((c) => `  ${c.path}`).join("\n")}`
      );
      return 2;
    }
    savedGames = candidates[0].path;
  }
  const result = await installHook({
    savedGames,
    telemetry: flag("--telemetry"),
    overwrite: flag("--force"),
    dryRun: flag("--dry-run"),
  });
  for (const f of result.files) {
    console.log(`${f.status.padEnd(13)} ${f.target}${f.backup ? `  (previous kept at ${f.backup})` : ""}`);
  }
  for (const note of result.notes) console.log(`\n${note}`);
  return result.files.some((f) => f.status === "differs") ? 1 : 0;
}

async function installClaudeDesktopCli(args: string[]): Promise<number> {
  const flag = (name: string) => cliFlag(args, name);
  const value = (name: string) => cliValue(args, name);
  if (flag("--published")) {
    console.error("--published was removed: this server is not on the npm registry, so npx could run someone else's package. Run without it.");
    return 2;
  }
  const result = await configureClaudeDesktop({
    configPath: value("--config"),
    serverName: value("--name"),
    overwrite: flag("--force"),
    dryRun: flag("--dry-run"),
    env: {
      DCS_SAVED_GAMES: value("--saved-games"),
      DCS_INSTALL_DIR: value("--dcs-install"),
      DCS_BRIDGE_HOST: value("--bridge-host"),
      DCS_BRIDGE_PORT: value("--bridge-port"),
      DCS_FFMPEG_PATH: value("--ffmpeg"),
    },
  });
  console.log(`${result.status.padEnd(13)} ${result.serverName} in ${result.configPath}`);
  console.log(`${"".padEnd(13)} ${result.entry.command} ${result.entry.args.join(" ")}`);
  if (result.entry.env) {
    for (const [key, val] of Object.entries(result.entry.env)) {
      console.log(`${"".padEnd(13)} env ${key}=${val}`);
    }
  }
  if (result.backup) console.log(`${"".padEnd(13)} previous config kept at ${result.backup}`);
  for (const note of result.notes) console.log(`\n${note}`);
  return result.status === "differs" ? 1 : 0;
}

/** `names` undefined = list every tool. `expandable` = the rest can be turned on during the session. */
interface Selection { names?: Set<string>; expandable: boolean }

/** Tools chosen with --toolsets and --tools together, else the everyday ones unless DCS_MCP_CORE_TOOLS=false. */
function selectedTools(args: string[]): Selection {
  const list = (flag: string, example: string): string[] => {
    if (!args.includes(flag)) return [];
    const items = (cliValue(args, flag) ?? "").split(",").map((item) => item.trim()).filter(Boolean);
    if (!items.length) throw new Error(`Pass ${flag} followed by comma-separated ${example}. Omit it to expose all tools.`);
    return items;
  };
  let sets = list("--toolsets", "toolset ids such as core,terrain-placement,voice-comms");
  const tools = list("--tools", "DCS tool names");
  if (!sets.length && !tools.length) sets = [/^(0|false|off|no)$/i.test(process.env.DCS_MCP_CORE_TOOLS?.trim() ?? "") ? ALL : CORE];
  if (sets.includes(ALL)) return { expandable: false };
  const names = [...toolsInSets(sets), ...tools];
  return { names: names.length ? new Set(names) : undefined, expandable: sets.includes(CORE) };
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "install-hook") {
    process.exit(await installHookCli(rest));
  }
  if (command === "install-claude-desktop") {
    process.exit(await installClaudeDesktopCli(rest));
  }
  if (command === "update") {
    console.log((await updateServer()).message);
    return;
  }
  if (command === "doctor") {
    const report = await checkSetup({ host: hostField.parse(undefined), port: portField.parse(undefined), checkUpdates: rest.includes("--check-updates") });
    console.log(renderSetup(report));
    // Not process.exit: Node on Windows aborts when it is called while a fetch is still closing.
    process.exitCode = report.ready ? 0 : 1;
    return;
  }
  if (command === "--version" || command === "-v") {
    console.log(PACKAGE_VERSION);
    return;
  }
  const stateDir = enableSessionPersistence();
  // Airfields sampled from a running DCS (airbase packs) become visible to the airfield
  // lookup, which is what makes a theatre pydcs never exported usable offline.
  enableAirbasePacks();
  // Types learned from the user's own missions: mod airframes, and DCS types
  // newer than the pinned pydcs. Never shadows a bundled type.
  enableLearnedTypes();
  // First-party aircraft definitions from the install's CoreMods fill types pydcs lacks
  // with real fuel/dimensions/tasks; ranked after the bundled catalogue, before learned.
  try { enableCoreModTypes(); } catch (e) { console.error(`CoreMods scan failed: ${(e as Error).message}`); }
  enableInstalledSceneryTypes();
  const args = process.argv.slice(2);
  const { server, beforeCall } = createServer(selectedTools(args));
  const transport = new GuardedStdioTransport();
  transport.beforeMessage = beforeCall;
  await server.connect(transport);
  void refreshKnownUpdate();
  learnInBackground();
  console.error(
    `dcs-sortie-mcp ${PACKAGE_VERSION} running on stdio` +
      (stateDir ? ` (session snapshots: ${stateDir})` : " (session snapshots disabled)")
  );
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
