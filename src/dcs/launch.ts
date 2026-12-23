/**
 * Start DCS straight into a mission: `DCS.exe --no-launcher <file.miz>`. It is the only way in
 * from a closed DCS, and the working one when a single-player session ignores net.load_mission.
 * A running DCS is never closed: unsaved Mission Editor work would be lost.
 */
import { execFile, spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { findInstallDirs } from "./install-info.js";

/** Program and arguments for starting `mission`. Throws when either file is missing. */
export function launchCommand(mission: string, options: { root?: string; disableVr?: boolean } = {}): { exe: string; args: string[] } {
  if (!path.isAbsolute(mission) || !/\.miz$/i.test(mission)) throw new Error("Pass the full path of a .miz file");
  if (!existsSync(mission) || !statSync(mission).isFile()) throw new Error(`'${mission}' does not exist`);
  const root = options.root ?? findInstallDirs()[0]?.path;
  if (!root) throw new Error("DCS World was not found. Set DCS_INSTALL_DIR, or run DCS once so its folder can be found.");
  const exe = ["bin", "bin-mt"].map((folder) => path.join(root, folder, "DCS.exe")).find((file) => existsSync(file));
  if (!exe) throw new Error(`No DCS.exe under '${root}'`);
  return { exe, args: [...(options.disableVr ? ["--force_disable_VR"] : []), "--no-launcher", mission] };
}

async function dcsIsRunning(): Promise<boolean> {
  const { stdout } = await promisify(execFile)("tasklist.exe", ["/FI", "IMAGENAME eq DCS.exe", "/FO", "CSV", "/NH"], { windowsHide: true, timeout: 15_000 });
  return /"DCS\.exe"/i.test(stdout);
}

/** `confirm` is asked once everything else is in order; it answers with text to refuse. */
export async function launchMission(
  mission: string,
  disableVr: boolean,
  confirm: () => Promise<string | undefined>,
): Promise<{ started: boolean; mission: string; message: string }> {
  if (process.platform !== "win32") throw new Error("DCS World only runs on Windows");
  const { exe, args } = launchCommand(mission, { disableVr });
  if (await dcsIsRunning()) throw new Error("DCS is already running. Save your work and close it, then try again; this never closes DCS for you.");
  const refused = await confirm();
  if (refused) return { started: false, mission, message: refused };
  const child = spawn(exe, args, { cwd: path.dirname(exe), detached: true, stdio: "ignore" });
  await new Promise<void>((resolve, reject) => child.once("spawn", resolve).once("error", reject));
  child.unref();
  return { started: true, mission,
    message: `Starting DCS into ${mission}. It takes a few minutes and then waits at the briefing until you click FLY. Check dcs_status afterwards for load errors.` };
}
