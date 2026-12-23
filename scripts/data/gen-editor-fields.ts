/**
 * Which settings the Mission Editor writes, read from missions it saved: the fields of groups, units, waypoints,
 * zones and weather, the parameters of every AI task, and the conditions around tasks. Writes data/editor-fields.json.
 *
 *   node --import tsx scripts/data/gen-editor-fields.ts "<folder>" ["<more>" ...]
 *
 * Only field names, types and counts are kept: no values, names, text or positions. Missions made by this server
 * are skipped (the editor fills in `options` on its first save), and a fact needs at least three missions.
 */
import { createHash } from "node:crypto";
import { fork } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readMizArchive } from "../../src/miz/archive.js";
import { allGroups } from "../../src/miz/lookup.js";
import { asTable, luaArray, parseLuaAssignment, type LuaTable, type LuaValue } from "../../src/miz/lua.js";

const MIN_MISSIONS = 3;
/** Set by the tools themselves, or holding other listed things. */
const STRUCTURE = new Set(["name", "x", "y", "units", "route", "groupId", "unitId", "zoneId", "tasks", "task", "points", "verticies", "payload"]);
const FORMATION = 5;
const typeOf = (value: LuaValue | undefined) => (typeof value === "object" ? "table" : typeof value);

function factsOf(mission: LuaTable): string[] {
  const facts = new Set<string>();
  const add = (...parts: unknown[]) => facts.add(JSON.stringify(parts));
  const fields = (scope: string, table: LuaTable) => {
    for (const [key, value] of Object.entries(table)) {
      if (STRUCTURE.has(key) && !(scope.endsWith(" group") && key === "task")) continue;
      add("field", scope, key, typeOf(value));
      for (const inner of Object.keys(asTable(value) ?? {})) if (!/^\d+$/.test(inner)) add("key", scope, key, inner);
    }
  };
  const task = (entry: LuaTable, category: string) => {
    const params = asTable(entry.params) ?? {};
    if (entry.id === "ComboTask") return luaArray(params.tasks).forEach((one) => task(one, category));
    if (entry.id === "ControlledTask") {
      for (const when of ["condition", "stopCondition"]) for (const [key, value] of Object.entries(asTable(params[when]) ?? {})) add("control", when, key, typeOf(value));
      const inner = asTable(params.task);
      return inner && task(inner, category);
    }
    const action = entry.id === "WrappedAction" ? asTable(params.action) : entry;
    for (const key of ["key"]) if (entry[key] !== undefined) add("entry", key, typeOf(entry[key]));
    if (!action?.id) return;
    if (action.id === "Option") {
      const { name, value, ...extra } = asTable(action.params) ?? {}, domain = category === "plane" || category === "helicopter" ? "Air" : category === "ship" ? "Naval" : "Ground", at = `${domain} ${String(name)}`;
      add("option", at, typeOf(value));
      for (const [key, one] of Object.entries(extra)) add("optionParam", at, key, typeOf(one));
      // A formation is a code; the codes in use are part of the format.
      if (domain === "Air" && name === FORMATION && typeof value === "number") add("code", at, value);
      return;
    }
    const given = asTable(action.params) ?? {}, kind = entry.id === "WrappedAction" ? "command" : "task";
    add("action", String(action.id), kind, category);
    for (const [key, value] of Object.entries(given)) add("param", String(action.id), key, typeOf(value));
    add("params", String(action.id), Object.keys(given).sort());
  };
  for (const { category, group } of allGroups(mission)) {
    const kind = category === "plane" || category === "helicopter" ? "aircraft" : category;
    fields(`${kind} group`, group);
    for (const unit of luaArray(group.units)) fields(`${kind} unit`, unit);
    if (kind === "static") {
      for (const point of luaArray(asTable(group.route)?.points)) fields("static waypoint", point);
      continue;
    }
    for (const point of luaArray(asTable(group.route)?.points)) {
      fields(`${kind} waypoint`, point);
      add("point", kind, point.type, point.action);
      if (asTable(point.task)) task(point.task as LuaTable, category);
    }
    luaArray(group.tasks).forEach((one) => task(one, category));
  }
  for (const zone of luaArray(asTable(mission.triggers)?.zones)) fields("zone", zone);
  fields("weather", asTable(mission.weather) ?? {});
  return [...facts];
}

async function read(file: string) {
  const { entries } = await readMizArchive(file);
  const options = entries.get("options");
  if (options && !Object.keys(parseLuaAssignment(options, "options")).length) return null;
  const mission = entries.get("mission")!;
  return { digest: createHash("sha256").update(mission).digest("hex"), facts: factsOf(parseLuaAssignment(mission, "mission")) };
}

async function main(folders: string[]) {
  if (!folders.length) throw new Error('usage: gen-editor-fields.ts "<folder>" ["<more>" ...]');
  const files = folders.flatMap((folder) => (readdirSync(folder, { recursive: true }) as string[]).filter((file) => /\.miz$/i.test(file)).map((file) => path.join(folder, file)));
  const digests = new Set<string>(), counts = new Map<string, number>();
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(14, availableParallelism() - 2)) }, () => new Promise<void>((done) => {
    const worker = fork(fileURLToPath(import.meta.url), ["--worker"]);
    const feed = () => {
      if (next < files.length) worker.send(files[next++]);
      else { worker.kill(); done(); }
    };
    worker.on("message", (row: Awaited<ReturnType<typeof read>>) => {
      if (row && !digests.has(row.digest)) {
        digests.add(row.digest);
        for (const fact of row.facts) counts.set(fact, (counts.get(fact) ?? 0) + 1);
      }
      feed();
    });
    feed();
  })));

  type Field = { types: string[]; missions: number; keys?: string[] };
  const fields: Record<string, Record<string, Field>> = {}, points: Record<string, Record<string, string[]>> = {}, control: Record<string, Record<string, string>> = {};
  const actions: Record<string, { kind: string; categories: string[]; params: Record<string, { types: string[]; always: boolean }> }> = {};
  const options: Record<string, { types: string[]; params: Record<string, string[]>; codes?: number[] }> = {}, entry: Record<string, string> = {};
  const shapes = new Map<string, string[][]>();
  const facts = [...counts].filter(([, n]) => n >= MIN_MISSIONS).map(([fact, n]) => ({ parts: JSON.parse(fact) as [string, ...unknown[]], n }));
  // Every parameter list counts here, however rare: "always written" must hold without exception.
  for (const fact of counts.keys()) {
    const [kind, id, keys] = JSON.parse(fact) as [string, string, string[]];
    if (kind === "params") shapes.set(id, [...(shapes.get(id) ?? []), keys]);
  }
  for (const { parts: [kind, a, b, c], n } of facts as { parts: [string, string, string, string]; n: number }[]) {
    if (kind === "field") {
      const field = ((fields[a] ??= {})[b] ??= { types: [], missions: 0 });
      field.types.push(c);
      field.missions = Math.max(field.missions, n);
    } else if (kind === "option") (options[a] ??= { types: [], params: {} }).types.push(b);
    else if (kind === "entry") entry[a] = b;
    else if (kind === "control") (control[a] ??= {})[b] = c;
    else if (kind === "point") ((points[a] ??= {})[b] ??= []).push(c);
    else if (kind === "action") {
      const action = (actions[a] ??= { kind: b, categories: [], params: {} });
      if (!action.categories.includes(c)) action.categories.push(c);
    }
  }
  for (const { parts: [kind, a, b, c] } of facts as { parts: [string, string, string, string] }[]) {
    if (kind === "key" && fields[a]?.[b]) (fields[a][b].keys ??= []).push(c);
    if (kind === "optionParam" && options[a]) (options[a].params[b] ??= []).push(c);
    if (kind === "code" && options[a]) (options[a].codes ??= []).push(Number(b));
    if (kind === "param" && actions[a]) (actions[a].params[b] ??= { types: [], always: shapes.get(a)!.every((keys) => keys.includes(b)) }).types.push(c);
  }
  // A long key list is per aircraft or per store, not a format.
  for (const scope of Object.values(fields)) for (const field of Object.values(scope)) if ((field.keys?.length ?? 0) > 40) delete field.keys;
  const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted).sort((x, y) => (JSON.stringify(x) < JSON.stringify(y) ? -1 : 1))
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([x], [y]) => (x < y ? -1 : 1)).map(([key, inner]) => [key, sorted(inner)])) : value;
  const out = {
    _source: "Field names, types and counts from missions saved by the Mission Editor. No values, names, text or positions.",
    _missions: digests.size,
    _sha256: createHash("sha256").update([...digests].sort().join("\n")).digest("hex"),
    fields: sorted(fields), actions: sorted(actions), options: sorted(options), entry: sorted(entry), control: sorted(control), points: sorted(points),
  };
  writeFileSync(new URL("../../data/editor-fields.json", import.meta.url), `${JSON.stringify(out, null, 1)}\n`);
  console.log(`${files.length} files, ${digests.size} different editor-saved missions, ${Object.keys(actions).length} actions`);
}

if (process.argv[2] === "--worker") {
  process.on("message", async (file: string) => process.send!(await read(file).catch(() => null)));
} else await main(process.argv.slice(2));
