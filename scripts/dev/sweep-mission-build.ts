/**
 * How missions are really built: read every whole mission in the folders given, count what each contains
 * and in what order the editor added it, and write the shares to data/mission-patterns.json, which
 * dcs_miz_next_steps compares a mission with. Missions are only read; the output holds no name or text.
 *
 *   node --import tsx scripts/dev/sweep-mission-build.ts "<folder>" ["<more>" ...]
 *
 * Left out: folders this project writes into, training and quick-start missions (not whole missions),
 * and DCS's paid campaigns if you pass them: their files ship without triggers and would read as "no logic".
 * Order: the editor numbers every text, sound and (in older versions) name from one rising counter
 * (DictKey_ActionText_12, ResKey_Action_13), and groups by a rising id, so both record what came first.
 */
import { createHash } from "node:crypto";
import { fork } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readMizArchive } from "../../src/miz/archive.js";
import { findUnitType } from "../../src/data/reference.js";
import { asTable, luaArray, parseLuaAssignment, type LuaTable } from "../../src/miz/lua.js";
import { allGroups } from "../../src/miz/lookup.js";
import { FEATURES, missionFeatures, missionKind, type MissionFeatures } from "../../src/miz/mission-features.js";

type Row = { sha: string; features: MissionFeatures; order: Record<string, number>; placement: Record<string, number> };

/** Mean position (0 = first thing added, 1 = last) of each kind of dictionary entry. */
function buildOrder(keys: string[]): Record<string, number> {
  const seen = keys.flatMap((key) => /^(?:DictKey|ResKey)_([A-Za-z]+)_(\d+)$/.exec(key)?.slice(1, 3) ? [/^(DictKey|ResKey)_([A-Za-z]+)_(\d+)$/.exec(key)!] : [])
    .map(([, table, kind, n]) => ({ kind: table === "ResKey" ? `file:${kind}` : kind, n: Number(n) }))
    .sort((a, b) => a.n - b.n);
  if (seen.length < 10) return {};
  const places = new Map<string, number[]>();
  seen.forEach(({ kind }, i) => places.set(kind, [...(places.get(kind) ?? []), i / (seen.length - 1)]));
  return Object.fromEntries([...places].map(([kind, at]) => [kind, at.reduce((a, b) => a + b, 0) / at.length]));
}

/** The same for groups: ids rise as groups are placed, whatever their kind. */
function groupOrder(mission: LuaTable): Record<string, number> {
  const all = [...allGroups(mission)].map(({ side, category, group }) => ({
    id: Number(group.groupId), side,
    kind: luaArray(group.units).some((unit) => unit.skill === "Player" || unit.skill === "Client") ? "player" : category,
  })).sort((a, b) => a.id - b.id);
  const mine = all.find(({ kind }) => kind === "player")?.side;
  if (all.length < 6 || !mine) return {};
  const places = new Map<string, number[]>();
  all.forEach(({ kind, side }, i) => {
    const name = `group:${kind === "player" || kind === "static" ? kind : `${side === mine ? "friendly" : "enemy"} ${kind}`}`;
    places.set(name, [...(places.get(name) ?? []), i / (all.length - 1)]);
  });
  return Object.fromEntries([...places].map(([kind, at]) => [kind, at.reduce((a, b) => a + b, 0) / at.length]));
}

const middle = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** Where this mission puts enemy ground forces, one number per question so big missions do not outvote small ones. */
function placementOf(mission: LuaTable): Record<string, number> {
  const all = [...allGroups(mission)].map(({ side, category, group }) => {
    const units = luaArray(group.units), points = luaArray(asTable(group.route)?.points);
    return {
      side, category, size: units.length, x: Number(units[0]?.x), y: Number(units[0]?.y),
      player: units.some((unit) => unit.skill === "Player" || unit.skill === "Client"),
      airDefence: units.some((unit) => (findUnitType(String(unit.type))?.entry as { group?: string } | undefined)?.group === "AirDefence"),
      moves: points.length > 1, road: points.length ? points.filter((point) => point.action === "On Road").length / points.length : 0,
    };
  }).filter(({ x, y }) => Number.isFinite(x + y));
  const player = all.find((group) => group.player);
  if (!player) return {};
  const enemy = all.filter(({ side, category }) => category === "vehicle" && side !== player.side && side !== "neutrals");
  const targets = enemy.filter((group) => !group.airDefence), defence = enemy.filter((group) => group.airDefence), moving = enemy.filter((group) => group.moves);
  type At = { x: number; y: number };
  const nearest = (from: At, to: At[]) => Math.min(...to.map((at) => Math.hypot(at.x - from.x, at.y - from.y)));
  return {
    ...(targets.length ? { playerToNearestTargetMetres: nearest(player, targets) } : {}),
    ...(targets.length && defence.length ? { airDefenceToNearestTargetMetres: middle(defence.map((group) => nearest(group, targets))) } : {}),
    ...(enemy.length > 1 ? { betweenEnemyGroupsMetres: middle(enemy.map((group) => nearest(group, enemy.filter((other) => other !== group)))) } : {}),
    ...(enemy.length ? { unitsPerEnemyGroup: middle(enemy.map((group) => group.size)), enemyGroupsThatMovePercent: (100 * moving.length) / enemy.length } : {}),
    ...(moving.length ? { movingGroupsPointsOnRoadPercent: (100 * moving.reduce((sum, group) => sum + group.road, 0)) / moving.length } : {}),
  };
}

async function read(file: string): Promise<Row | undefined> {
  try {
    const archive = await readMizArchive(file);
    const text = archive.entries.get("mission");
    if (!text) return undefined;
    const table = (name: string): LuaTable => {
      const entry = archive.entries.get(`l10n/DEFAULT/${name}`);
      try { return entry ? parseLuaAssignment(entry, name) : {}; } catch { return {}; }
    };
    const dictionary = table("dictionary"), resources = table("mapResource");
    const mission = parseLuaAssignment(text, "mission");
    return {
      sha: createHash("sha256").update(text).digest("hex"),
      features: missionFeatures(mission, dictionary, archive.manifest.map((entry) => entry.name)),
      order: { ...buildOrder([...Object.keys(dictionary), ...Object.keys(resources)]), ...groupOrder(mission) },
      placement: placementOf(mission),
    };
  } catch { return undefined; }
}

if (process.send) {
  process.on("message", async (jobs: string[]) => {
    const rows: Row[] = [];
    for (const file of jobs) { const row = await read(file); if (row) rows.push(row); }
    process.send!(rows, () => process.exit(0));
  });
} else {
  const jobs = process.argv.slice(2).flatMap((folder) => readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((file) => file.toLowerCase().endsWith(".miz")).map((file) => path.join(folder, file)))
    .filter((file) => !/[\\/](vs code missions|opencode missions|my mission|cli test|quickstart|training|mods[\\/]campaigns)[\\/]/i.test(file));
  const workers = Math.max(1, Math.min(8, availableParallelism() - 2));
  const parts = await Promise.all(Array.from({ length: workers }, (_, w) => new Promise<Row[]>((done, fail) => {
    const child = fork(fileURLToPath(import.meta.url), { execArgv: process.execArgv });
    child.on("message", (rows) => done(rows as Row[])).on("error", fail).on("exit", (code) => { if (code) fail(new Error(`worker exited ${code}`)); });
    child.send(jobs.filter((_, i) => i % workers === w));
  })));
  const rows = [...new Map(parts.flat().filter((row) => row.features.player).map((row) => [row.sha, row])).values()];
  const at = (values: number[], share: number) => [...values].sort((a, b) => a - b)[Math.floor(values.length * share)] ?? 0;
  const median = (values: number[]) => at(values, 0.5);
  const pattern = (some: Row[]) => ({
    missions: some.length,
    features: Object.fromEntries(FEATURES.map((id) => {
      const present = some.map((row) => row.features.counts[id]).filter((n) => n > 0);
      return [id, { share: Math.round((100 * present.length) / some.length) / 100, low: at(present, 0.25), typical: median(present), high: at(present, 0.75) }];
    })),
  });
  const questions = [...new Set(rows.flatMap((row) => Object.keys(row.placement)))];
  const placement = Object.fromEntries(questions.map((question) => {
    const values = rows.flatMap((row) => row.placement[question] ?? []);
    return [question, { missions: values.length, low: Math.round(at(values, 0.25)), typical: Math.round(median(values)), high: Math.round(at(values, 0.75)) }];
  }));
  const kinds = Map.groupBy(rows, (row) => missionKind(row.features.player!));
  const order = new Map<string, number[]>();
  for (const row of rows) for (const [kind, at] of Object.entries(row.order)) order.set(kind, [...(order.get(kind) ?? []), at]);
  const data = {
    _source: `scripts/dev/sweep-mission-build.ts over ${rows.length} distinct flyable missions: DCS's own single and multiplayer missions plus a local collection of community missions. Shares and amounts only.`,
    _sha256: createHash("sha256").update(rows.map((row) => row.sha).sort().join("\n")).digest("hex"),
    all: pattern(rows),
    // Too few missions of a kind say little: those are compared with all missions.
    kinds: Object.fromEntries([...kinds].filter(([, some]) => some.length >= 25).sort().map(([kind, some]) => [kind, pattern(some)])),
    placement,
    order: [...order].filter(([, at]) => at.length >= 50).map(([what, at]) => ({ what, missions: at.length, position: Math.round(100 * median(at)) / 100 }))
      .sort((a, b) => a.position - b.position || a.what.localeCompare(b.what)),
  };
  writeFileSync(new URL("../../data/mission-patterns.json", import.meta.url), JSON.stringify(data, null, 1) + "\n");
  console.log(`${jobs.length} files, ${rows.length} distinct flyable missions:`, Object.fromEntries([...kinds].map(([kind, some]) => [kind, some.length])));
}
