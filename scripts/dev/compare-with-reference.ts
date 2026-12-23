/**
 * How close built missions are to real ones: measure both the same way, per kind of mission, and show where
 * the built ones fall. Many measures here are not used by the builder, so agreement is not built in.
 *
 *   node --import tsx scripts/dev/compare-with-reference.ts --built "<folder>" "<real missions>" ["<more>" ...]
 *
 * Real missions are chosen as in sweep-mission-build.ts. Only numbers are printed, no names or texts.
 */
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findUnitType } from "../../src/data/reference.js";
import { readMizArchive } from "../../src/miz/archive.js";
import { allGroups } from "../../src/miz/lookup.js";
import { asTable, luaArray, parseLuaAssignment, type LuaTable } from "../../src/miz/lua.js";
import { FEATURES, missionFeatures, missionKind } from "../../src/miz/mission-features.js";

type Row = { sha: string; kind: string; values: Record<string, number> };
type At = { x: number; y: number };
const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const gap = (a: At, b: At) => Math.hypot(a.x - b.x, a.y - b.y);
const isPlayer = (unit: LuaTable) => unit.skill === "Player" || unit.skill === "Client";

function measure(mission: LuaTable, dictionary: LuaTable, entries: string[]): Omit<Row, "sha"> | undefined {
  const found = missionFeatures(mission, dictionary, entries);
  if (!found.player) return undefined;
  const v: Record<string, number> = {};
  for (const id of FEATURES) v[`count ${id}`] = found.counts[id];
  const groups = [...allGroups(mission)].map((g) => ({ ...g, units: luaArray(g.group.units), points: luaArray(asTable(g.group.route)?.points) }))
    .filter(({ units }) => Number.isFinite(Number(units[0]?.x)))
    .map((g) => ({ ...g, x: Number(g.units[0].x), y: Number(g.units[0].y), airDefence: g.units.some((u) => (findUnitType(String(u.type))?.entry as { group?: string } | undefined)?.group === "AirDefence") }));
  const me = groups.find((g) => g.units.some(isPlayer))!;
  if (!me) return undefined;
  const put = (name: string, list: number[], how = median) => { const ok = list.filter(Number.isFinite); if (ok.length) v[name] = how(ok); };
  const enemy = groups.filter((g) => g.side !== me.side && g.side !== "neutrals"), land = enemy.filter((g) => g.category === "vehicle");
  const targets = land.filter((g) => !g.airDefence), defence = land.filter((g) => g.airDefence), air = enemy.filter((g) => g.category === "plane" || g.category === "helicopter");
  const nearest = (from: At, to: At[]) => Math.min(...to.map((at) => gap(from, at)));
  // Route of the player
  const legs = me.points.slice(1).map((p, i) => gap(p as unknown as At, me.points[i] as unknown as At) / 1000);
  if (legs.length) { v["player route km"] = legs.reduce((a, b) => a + b, 0); v["player leg km"] = median(legs); }
  put("player cruise height m", me.points.map((p) => Number(p.alt)), (l) => Math.max(...l));
  put("player speed m/s", me.points.slice(1).map((p) => Number(p.speed)));
  v["player flight size"] = me.units.length;
  // Forces
  if (land.length) {
    v["enemy vehicles"] = land.reduce((n, g) => n + g.units.length, 0);
    v["enemy vehicle types"] = new Set(land.flatMap((g) => g.units.map((u) => u.type))).size;
    put("units per enemy group", land.map((g) => g.units.length));
    v["single-vehicle groups %"] = (100 * land.filter((g) => g.units.length === 1).length) / land.length;
    v["enemy groups that move %"] = (100 * land.filter((g) => g.points.length > 1).length) / land.length;
    v["distinct enemy headings"] = new Set(land.map((g) => Math.round((Number(g.units[0].heading) * 180) / Math.PI / 10))).size / land.length;
    const centre = { x: median(land.map((g) => g.x)), y: median(land.map((g) => g.y)) };
    put("enemy ground spread km", land.map((g) => gap(g, centre) / 1000));
    if (land.length > 1) put("between enemy groups km", land.map((g) => nearest(g, land.filter((o) => o !== g)) / 1000));
  }
  if (targets.length) v["player to nearest target km"] = nearest(me, targets) / 1000;
  if (targets.length && defence.length) put("air defence to nearest target km", defence.map((g) => nearest(g, targets) / 1000));
  if (air.length) {
    v["player to nearest enemy aircraft km"] = nearest(me, air) / 1000;
    v["enemy aircraft types"] = new Set(air.flatMap((g) => g.units.map((u) => u.type))).size;
    put("aircraft per enemy flight", air.map((g) => g.units.length));
  }
  put("AI skill (1 average - 4 excellent)", groups.flatMap((g) => g.units.map((u) => ["Average", "Good", "High", "Excellent"].indexOf(String(u.skill)) + 1)).filter((n) => n > 0), (l) => l.reduce((a, b) => a + b, 0) / l.length);
  const statics = groups.filter((g) => g.category === "static");
  if (statics.length) { v["static types"] = new Set(statics.map((g) => g.units[0].type)).size; put("player to static km", statics.map((g) => gap(g, me) / 1000)); }
  // Logic
  const rules = luaArray(mission.trigrules);
  if (rules.length) {
    v["conditions per trigger"] = rules.reduce((n, r) => n + luaArray(r.rules).length, 0) / rules.length;
    v["actions per trigger"] = rules.reduce((n, r) => n + luaArray(r.actions).length, 0) / rules.length;
    v["kinds of condition"] = new Set(rules.flatMap((r) => luaArray(r.rules).map((c) => c.predicate))).size;
    v["kinds of action"] = new Set(rules.flatMap((r) => luaArray(r.actions).map((c) => c.predicate))).size;
  }
  put("zone radius m", luaArray(asTable(mission.triggers)?.zones).map((z) => Number(z.radius)).filter((r) => r > 0));
  // Words
  const text = (value: unknown) => { const s = String(value ?? ""); return String(dictionary[s] ?? s); };
  v["briefing characters"] = text(mission.descriptionText).length;
  v["task characters"] = text(me.side === "red" ? mission.descriptionRedTask : mission.descriptionBlueTask).length;
  v["groups in all"] = groups.length;
  return { kind: missionKind(found.player), values: v };
}

async function read(file: string): Promise<Row | undefined> {
  try {
    const archive = await readMizArchive(file), text = archive.entries.get("mission");
    if (!text) return undefined;
    const entry = archive.entries.get("l10n/DEFAULT/dictionary");
    let dictionary: LuaTable = {};
    try { if (entry) dictionary = parseLuaAssignment(entry, "dictionary"); } catch { /* texts stay keys */ }
    const row = measure(parseLuaAssignment(text, "mission"), dictionary, archive.manifest.map((e) => e.name));
    return row && { sha: createHash("sha256").update(text).digest("hex"), ...row };
  } catch { return undefined; }
}

const missionsIn = (folder: string) => readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((f) => f.toLowerCase().endsWith(".miz")).map((f) => path.join(folder, f));

async function readAll(jobs: string[]): Promise<Row[]> {
  const workers = Math.max(1, Math.min(8, availableParallelism() - 2, jobs.length));
  const parts = await Promise.all(Array.from({ length: workers }, (_, w) => new Promise<Row[]>((done, fail) => {
    const child = fork(fileURLToPath(import.meta.url), { execArgv: process.execArgv });
    child.on("message", (rows) => done(rows as Row[])).on("error", fail).on("exit", (code) => { if (code) fail(new Error(`worker exited ${code}`)); });
    child.send(jobs.filter((_, i) => i % workers === w));
  })));
  return [...new Map(parts.flat().map((row) => [row.sha, row])).values()];
}

if (process.send) {
  process.on("message", async (jobs: string[]) => {
    const rows: Row[] = [];
    for (const file of jobs) { const row = await read(file); if (row) rows.push(row); }
    process.send!(rows, () => process.exit(0));
  });
} else {
  const [flag, builtFolder, ...folders] = process.argv.slice(2);
  if (flag !== "--built" || !folders.length) throw new Error('Use: --built "<folder>" "<real missions>" ["<more>" ...]');
  const left = /[\\/](vs code missions|opencode missions|my mission|cli test|quickstart|training|mods[\\/]campaigns)[\\/]/i;
  const built = await readAll(missionsIn(builtFolder)), real = await readAll(folders.flatMap(missionsIn).filter((f) => !left.test(f)));
  const show = (n: number) => (Math.abs(n) >= 100 ? n.toFixed(0) : n.toFixed(1));
  for (const kind of [...new Set(built.map((r) => r.kind))].sort()) {
    const ours = built.filter((r) => r.kind === kind), theirs = real.filter((r) => r.kind === kind);
    console.log(`\n## ${kind}: ${ours.length} built, ${theirs.length} real`);
    console.log("measure | has it, built / real | built low-median-high | real 10-25-50-75-90% | built inside real 10-90%");
    for (const name of [...new Set(ours.concat(theirs).flatMap((r) => Object.keys(r.values)))]) {
      const values = (rows: Row[]) => rows.map((r) => r.values[name]).filter((n) => n !== undefined && (n > 0 || !name.startsWith("count "))).sort((a, b) => a - b);
      const a = values(ours), b = values(theirs), at = (share: number) => b[Math.min(b.length - 1, Math.floor(b.length * share))];
      if (b.length < 10) continue;
      const inside = a.length ? a.filter((n) => n >= at(0.1) && n <= at(0.9)).length / a.length : NaN;
      console.log(`${inside < 0.5 || Math.abs(a.length / ours.length - b.length / theirs.length) > 0.4 ? "!! " : "   "}${name} | ${Math.round((100 * a.length) / ours.length)}% / ${Math.round((100 * b.length) / theirs.length)}% | ${a.length ? [a[0], median(a), a.at(-1)!].map(show).join("  ") : "-"} | ${[0.1, 0.25, 0.5, 0.75, 0.9].map((s) => show(at(s))).join("  ")} | ${Number.isNaN(inside) ? "-" : `${Math.round(100 * inside)}%`}`);
    }
  }
}
