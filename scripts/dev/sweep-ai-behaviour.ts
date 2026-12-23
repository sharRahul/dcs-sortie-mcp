/**
 * How AI groups are set up in real missions: route, weapons, options and what wakes them. Prints shares only;
 * src/miz/ai-behaviour.ts, flight.ts and defended-area.ts take their defaults from it. Missions are only read.
 *
 *   node --import tsx scripts/dev/sweep-ai-behaviour.ts "<folder>" ["<more>" ...]
 *
 * Shares are per mission first and then averaged, so one mission with 200 groups does not outvote the rest.
 * Leave out missions made by this server: they would only confirm its own defaults.
 */
import { fork } from "node:child_process";
import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findUnitType } from "../../src/data/reference.js";
import { readMizArchive } from "../../src/miz/archive.js";
import { allGroups } from "../../src/miz/lookup.js";
import { asTable, luaArray, parseLuaAssignment, type LuaTable } from "../../src/miz/lua.js";

/** One AI group: what it is and the facts found, as tags. */
interface Group { what: string; tags: string[] }
interface Row { digest: string; groups: Group[]; causes: string[] }

const OPTIONS: Record<string, Record<number, string>> = {
  air: { 0: "ROE", 1: "reaction", 3: "radar", 13: "ECM", 15: "no jettison", 17: "no air-to-ground", 18: "missile range", 19: "no waypoint reports" },
  surface: { 0: "ROE", 8: "disperse", 9: "alarm state", 20: "engage weapons", 24: "engagement range %" },
};
const isAirDefence = (type: unknown) => (findUnitType(String(type))?.entry as { group?: string } | undefined)?.group === "AirDefence";

function read(mission: LuaTable): Omit<Row, "digest"> {
  const actions = luaArray(mission.trigrules).flatMap((rule) => luaArray(rule.actions).map((action) => ({ action, rule })));
  const kinds = new Map<number, string>(), groups: Group[] = [];
  for (const { category, group } of allGroups(mission)) {
    const units = luaArray(group.units);
    if (category === "static" || units.some((unit) => unit.skill === "Player" || unit.skill === "Client")) continue;
    const air = category === "plane" || category === "helicopter", points = luaArray(asTable(group.route)?.points);
    const what = air ? `${category} ${String(group.task)}` : units.some((unit) => isAirDefence(unit.type)) ? "air defence" : category;
    kinds.set(Number(group.groupId), what);
    const tags = new Set<string>();
    if (group.lateActivation === true) tags.add("late activation");
    if (points.length > 1) tags.add("has a route");
    if (air && points.some((point) => point.type === "Land")) tags.add("lands");
    if (air && units.some((unit) => luaArray(asTable(asTable(unit.payload)?.pylons)).length)) tags.add("armed");
    points.forEach((point, i) => {
      for (const task of luaArray(asTable(asTable(point.task)?.params)?.tasks)) {
        const action = asTable(asTable(task.params)?.action), params = asTable(action?.params);
        if (action?.id !== "Option") { if (task.id !== "WrappedAction") tags.add(`task ${String(task.id)}`); continue; }
        const option = OPTIONS[air ? "air" : "surface"][Number(params?.name)];
        if (option) tags.add(`${option} = ${JSON.stringify(params?.value)}${i ? " (later waypoint)" : ""}`);
      }
    });
    groups.push({ what, tags: [...tags] });
  }
  const causes = actions.flatMap(({ action, rule }) => {
    const pushed = asTable(action.ai_task), id = Number(pushed?.[1] ?? action.group), what = kinds.get(id);
    if (!what || (action.predicate !== "a_activate_group" && action.predicate !== "a_ai_task")) return [];
    const why = [...new Set(luaArray(rule.rules).map((condition) => String(condition.predicate)))].join(" + ") || "always";
    return [`${action.predicate} on ${what}: ${why}`];
  });
  return { groups, causes: [...new Set(causes)] };
}

if (process.send) {
  process.on("message", async (files: string[]) => {
    const rows: Row[] = [];
    for (const file of files) {
      try {
        const archive = await readMizArchive(file);
        rows.push({ digest: archive.digest, ...read(parseLuaAssignment(archive.entries.get("mission")!, "mission")) });
      } catch { /* not a readable mission */ }
    }
    process.send!(rows, () => process.exit(0));
  });
} else {
  const files = process.argv.slice(2).flatMap((folder) => readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((file) => file.toLowerCase().endsWith(".miz")).map((file) => path.join(folder, file)));
  if (!files.length) throw new Error("Give one or more folders with missions.");
  const workers = Math.max(1, availableParallelism() - 2);
  const parts = await Promise.all(Array.from({ length: workers }, (_, worker) => new Promise<Row[]>((resolve, reject) => {
    const child = fork(fileURLToPath(import.meta.url), { execArgv: process.execArgv });
    child.on("message", (rows) => resolve(rows as Row[]));
    child.on("error", reject);
    child.send(files.filter((_, i) => i % workers === worker));
  })));
  const rows = [...new Map(parts.flat().map((row) => [row.digest, row])).values()];
  console.log(`${rows.length} distinct missions`);

  const kinds = new Map<string, Map<string, number>>(), missions = new Map<string, number>(), causes = new Map<string, number>();
  for (const row of rows) {
    for (const cause of row.causes) causes.set(cause, (causes.get(cause) ?? 0) + 1);
    for (const what of new Set(row.groups.map((group) => group.what))) {
      const here = row.groups.filter((group) => group.what === what), shares = kinds.get(what) ?? new Map<string, number>();
      for (const tag of here.flatMap((group) => group.tags)) shares.set(tag, (shares.get(tag) ?? 0) + 1 / here.length);
      kinds.set(what, shares);
      missions.set(what, (missions.get(what) ?? 0) + 1);
    }
  }
  const most = (map: Map<string, number>, count: number) => [...map].sort((a, b) => b[1] - a[1]).slice(0, count);
  for (const [what, count] of most(missions, 20)) {
    console.log(`\n${what} (${count} missions)`);
    for (const [tag, sum] of most(kinds.get(what)!, 14)) if (sum / count >= 0.02) console.log(`  ${Math.round((100 * sum) / count)}%  ${tag}`);
  }
  console.log("\nWhat wakes or redirects groups (missions):");
  for (const [cause, count] of most(causes, 30)) console.log(`  ${count}  ${cause}`);
}
