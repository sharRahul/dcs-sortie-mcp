/**
 * The other aircraft in real missions, seen from the player: how many, how high and fast, how far away, on what track
 * and what wakes them. Prints quartiles only; src/miz/air-picture.ts takes its numbers from it. Missions are only read.
 *
 *   node --import tsx scripts/dev/sweep-air-picture.ts "<folder>" ["<more>" ...]
 *
 * One flight per task and mission is counted, so a mission with 30 CAP flights does not outvote the rest. Missions
 * this server wrote (empty options, or its embedded report) are skipped.
 */
import { fork } from "node:child_process";
import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readMizArchive } from "../../src/miz/archive.js";
import { allGroups } from "../../src/miz/lookup.js";
import { asTable, luaArray, parseLuaAssignment, type LuaTable } from "../../src/miz/lua.js";

interface Flight { who: string; numbers: Record<string, number | undefined>; start: string; type: string; wokenBy?: string }
interface Row { digest: string; flights: Flight[] }
const away = (a: LuaTable, b: LuaTable) => Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y));

function read(mission: LuaTable): Flight[] | undefined {
  const groups = [...allGroups(mission)], points = (group: LuaTable) => luaArray(asTable(group.route)?.points);
  const flown = (group: LuaTable) => luaArray(group.units).some((unit) => unit.skill === "Player" || unit.skill === "Client");
  const player = groups.find(({ group }) => flown(group)), route = player ? points(player.group) : [];
  if (!player || !route.length) return undefined;
  const causes = new Map<number, string>();
  for (const rule of luaArray(mission.trigrules)) for (const action of luaArray(rule.actions)) {
    if (action.predicate === "a_activate_group") causes.set(Number(action.group), luaArray(rule.rules).map((condition) => String(condition.predicate)).join(" + ") || "always");
  }
  const seen = new Set<string>();
  return groups.flatMap(({ side, category, group }) => {
    const mine = points(group), who = `${side === player.side ? "friendly" : "enemy"} ${String(group.task)}`;
    if ((category !== "plane" && category !== "helicopter") || flown(group) || !mine.length || seen.has(who)) return [];
    seen.add(who);
    const cruise = mine.filter((point) => point.type !== "Land").reduce((a, b) => (Number(b.alt) > Number(a.alt) ? b : a), mine[0]);
    const track = mine.flatMap((point, i) => luaArray(asTable(asTable(point.task)?.params)?.tasks).flatMap((task) => {
      const orbit = task.id === "Orbit" ? asTable(task.params) : asTable(asTable(asTable(task.params)?.task)?.params);
      return orbit?.pattern ? [{ orbit, length: orbit.pattern === "Race-Track" && mine[i + 1] ? away(point, mine[i + 1]) : undefined }] : [];
    }))[0];
    return [{
      who, start: String(mine[0].type), type: String(luaArray(group.units)[0]?.type),
      ...(group.lateActivation === true ? { wokenBy: causes.get(Number(group.groupId)) ?? "no trigger" } : {}),
      numbers: {
        aircraft: luaArray(group.units).length, "height m": Number(cruise.alt), "speed m/s": Number(cruise.speed),
        "start km from player": away(mine[0], route[0]) / 1000,
        "nearest km to player's route": Math.min(...mine.flatMap((a) => route.map((b) => away(a, b)))) / 1000,
        "orbit height m": track && Number(track.orbit.altitude), "orbit speed m/s": track && Number(track.orbit.speed), "track km": track?.length && track.length / 1000,
      },
    }];
  });
}

if (process.send) {
  process.on("message", async (files: string[]) => {
    const rows: Row[] = [];
    for (const file of files) {
      try {
        const { digest, entries } = await readMizArchive(file);
        if (/options\s*=\s*\{\s*\}/.test(String(entries.get("options") ?? "")) || entries.has("l10n/DEFAULT/scenario-report.json")) continue;
        const flights = read(parseLuaAssignment(entries.get("mission")!, "mission"));
        if (flights) rows.push({ digest, flights });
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
  const rows = [...new Map(parts.flat().map((row) => [row.digest, row])).values()], flights = rows.flatMap((row) => row.flights);
  console.log(`${rows.length} distinct missions with a player`);
  const common = (values: string[], n = 5) => {
    const counts = new Map<string, number>();
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]).slice(0, n).map(([value, count]) => `${value} ${Math.round((100 * count) / values.length)}%`).join(", ");
  };
  for (const who of [...new Set(flights.map((flight) => flight.who))].sort()) {
    const same = flights.filter((flight) => flight.who === who);
    if (same.length < 25) continue;
    console.log(`\n${who}: in ${Math.round((100 * same.length) / rows.length)}% of missions (${same.length})`);
    for (const key of Object.keys(same[0].numbers)) {
      const values = same.map((flight) => flight.numbers[key]).filter((value): value is number => Number.isFinite(value)).sort((a, b) => a - b);
      if (values.length >= 10) console.log(`  ${key}: ${[0.25, 0.5, 0.75].map((p) => Math.round(values[Math.floor(p * (values.length - 1))])).join(" / ")}`);
    }
    const late = same.flatMap((flight) => flight.wokenBy ?? []);
    console.log(`  starts: ${common(same.map((flight) => flight.start))}\n  types: ${common(same.map((flight) => flight.type), 8)}\n  late: ${Math.round((100 * late.length) / same.length)}%${late.length ? ` (${common(late)})` : ""}`);
  }
}
