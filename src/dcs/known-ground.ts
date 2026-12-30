/**
 * Ground the Mission Editor already accepted vehicles on: positions read from missions on this PC, so
 * units can be placed sensibly with DCS closed. A spot is evidence, not a survey: someone put a vehicle there
 * in the editor. It says nothing about trees, buildings or slope.
 *
 * Missions are only read. What is learned stays in this user's data folder and holds positions and
 * counts, no names or text. Missions made by this server are skipped: their positions were never checked.
 *
 * The same reading also collects what people fly (flown.ts) and, for maps without bundled airfields, the airfields
 * and parking slots those missions use (learned-airfields.ts).
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { findUnitType, resolveTheatreName, theatres } from "../data/reference.js";
import { missionOutputDirectory } from "../mission-output.js";
import { readMizArchive, type MizArchive } from "../miz/archive.js";
import { allGroups } from "../miz/lookup.js";
import { asTable, luaArray, parseLuaAssignment, type LuaTable } from "../miz/lua.js";
import { reportProgress, throwIfCancelled } from "../request.js";
import { atomicWrite } from "../security/files.js";
import { waterTester } from "../terrain/packs.js";
import { flownIn, type Flown } from "./flown.js";
import { findInstallDirs } from "./install-info.js";
import { findSavedGamesDirs } from "./install.js";
import { learnAirfields, type LearnedAirfield } from "./learned-airfields.js";
import { readZipEntry } from "./zip-entry.js";

const FORMAT = "dcs-mcp-known-ground/2";
/** Positions closer than this count as the same place. */
const CELL = 100;
/** A unit this close to known ground counts as standing on it. */
export const NEAR_METRES = 150;

export interface GroundSpot {
  x: number;
  y: number;
  /** Different missions with something here. */
  missions: number;
  /** Units in the largest group whose lead stood here; 0 = only other units of a group. */
  largestGroup: number;
  airDefence: boolean;
}
interface TheatreGround { spots: Map<string, GroundSpot>; roads: Map<string, GroundSpot> }
interface Learned {
  files: Set<string>;
  missions: Set<string>;
  theatres: Map<string, TheatreGround>;
  flights: Flown[];
  /** Per map without bundled airfields. */
  airfields: Record<string, LearnedAirfield[]>;
}

export function groundDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.DCS_MCP_GROUND_DIR) return env.DCS_MCP_GROUND_DIR;
  return path.join(env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, "dcs-mcp") : path.join(homedir(), ".dcs-mcp"), "known-ground");
}

const canon = (theatre: string) => resolveTheatreName(theatre) ?? theatre;
const cellOf = (x: number, y: number) => `${Math.round(x / CELL)},${Math.round(y / CELL)}`;

// --- storage: one file, positions as compact rows ---------------------------------------------------

type Row = [x: number, y: number, missions: number, largestGroup: number, airDefence: 0 | 1];
const toRows = (spots: Map<string, GroundSpot>): Row[] => [...spots.values()].map((s) => [s.x, s.y, s.missions, s.largestGroup, s.airDefence ? 1 : 0]);
const fromRows = (rows: Row[]) =>
  new Map(rows.map(([x, y, missions, largestGroup, ad]) => [cellOf(x, y), { x, y, missions, largestGroup, airDefence: ad === 1 }] as const));

let cache: { file: string; stamp: number; data: Learned } | undefined;

function load(dir = groundDir()): Learned {
  const file = path.join(dir, "known-ground.json");
  try {
    const stamp = statSync(file).mtimeMs;
    if (cache?.file === file && cache.stamp === stamp) return cache.data;
    const raw = JSON.parse(readFileSync(file, "utf8")) as {
      format: string; files: string[]; missions: string[]; theatres: Record<string, { spots: Row[]; roads: Row[] }>;
      flights: Flown[]; airfields: Record<string, LearnedAirfield[]>;
    };
    if (raw.format === FORMAT) {
      const theatres = new Map(Object.entries(raw.theatres).map(([name, t]) => [name, { spots: fromRows(t.spots), roads: fromRows(t.roads) }]));
      cache = { file, stamp, data: { files: new Set(raw.files), missions: new Set(raw.missions), theatres, flights: raw.flights, airfields: raw.airfields } };
      return cache.data;
    }
  } catch { /* nothing learned yet, or unreadable: start again */ }
  return { files: new Set(), missions: new Set(), theatres: new Map(), flights: [], airfields: {} };
}

async function store(data: Learned, dir = groundDir()): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const theatres = Object.fromEntries([...data.theatres].map(([name, t]) => [name, { spots: toRows(t.spots), roads: toRows(t.roads) }]));
  const file = path.join(dir, "known-ground.json");
  await atomicWrite(file, JSON.stringify({ format: FORMAT, files: [...data.files], missions: [...data.missions], theatres, flights: data.flights, airfields: data.airfields }), { overwrite: true });
  cache = { file, stamp: statSync(file).mtimeMs, data };
}

// --- learning ---------------------------------------------------------------------------------------

/** Recorded flights and the user's own missions first, then the ones DCS ships. */
export function missionFolders(env: NodeJS.ProcessEnv = process.env): string[] {
  return [
    ...findSavedGamesDirs(env).flatMap((dir) => [path.join(dir.path, "Tracks"), path.join(dir.path, "Missions")]),
    ...findInstallDirs(env).flatMap((dir) => ["aircraft", "campaigns", "terrains"].map((name) => path.join(dir.path, "Mods", name))),
  ];
}

function mizFiles(folder: string): string[] {
  try {
    const extension = path.basename(folder).toLowerCase() === "tracks" ? ".trk" : ".miz";
    return readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((f) => f.toLowerCase().endsWith(extension)).map((f) => path.join(folder, f));
  } catch { return []; }
}

/** A mission this server wrote and nobody has saved in the editor since (the editor fills in `options`). */
function madeHere(archive: MizArchive): boolean {
  return /^options\s*=\s*\{\s*\}/.test((archive.entries.get("options") ?? "").trim()) ||
    archive.manifest.some((entry) => /^l10n\/DEFAULT\/(dcs-mcp-telemetry\.lua|scenario-report\.json)$/.test(entry.name));
}

function mark(into: Map<string, GroundSpot>, seen: Set<string>, x: unknown, y: unknown, group = 0, airDefence = false): void {
  if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x + y)) return;
  const cell = cellOf(x, y), known = into.get(cell);
  if (!known) into.set(cell, { x: Math.round(x), y: Math.round(y), missions: 1, largestGroup: group, airDefence });
  else {
    if (!seen.has(cell)) known.missions++;
    // Prefer where a group stood over where one of its trailing units did.
    if (group && !known.largestGroup) { known.x = Math.round(x); known.y = Math.round(y); }
    known.largestGroup = Math.max(known.largestGroup, group);
    known.airDefence ||= airDefence;
  }
  seen.add(cell);
}

function learnMission(mission: LuaTable, ground: TheatreGround): void {
  const seen = new Set<string>(), seenRoad = new Set<string>();
  for (const { category, group } of allGroups(mission)) {
    if (category !== "vehicle") continue;
    const units = luaArray(group.units);
    // Trains stand on rails, which is no use to anything else.
    if (units.some((unit) => unit.type === "Train")) continue;
    const airDefence = units.some((unit) => (findUnitType(String(unit.type))?.entry as { group?: string } | undefined)?.group === "AirDefence");
    units.forEach((unit, i) => mark(ground.spots, seen, unit.x, unit.y, i ? 0 : units.length, airDefence));
    for (const point of luaArray(asTable(group.route)?.points)) if (point.action === "On Road") mark(ground.roads, seenRoad, point.x, point.y);
  }
}

let queue: Promise<unknown> = Promise.resolve();
/** One reader at a time: the background reader and a tool call would otherwise overwrite each other's file. */
export function learnGround(folders = missionFolders(), budgetMs = 40_000, dir = groundDir()): Promise<{ read: number; left: number }> {
  const turn = queue.then(() => learn(folders, budgetMs, dir));
  queue = turn.catch(() => undefined);
  return turn;
}

/**
 * Read missions not read before, for at most `budgetMs` so the client does not give up waiting; what was read
 * is kept, and the next call carries on. `left` is how many files remain.
 */
async function learn(folders: string[], budgetMs: number, dir: string): Promise<{ read: number; left: number }> {
  const data = load(dir), own = path.resolve(missionOutputDirectory()).toLowerCase() + path.sep;
  const todo = folders.flatMap(mizFiles).filter((file) => !path.resolve(file).toLowerCase().startsWith(own)).flatMap((file) => {
    try {
      const { size, mtimeMs } = statSync(file);
      const key = createHash("sha256").update(`${file}|${size}|${mtimeMs}`).digest("hex").slice(0, 16);
      return data.files.has(key) ? [] : [{ file, key }];
    } catch { return []; }
  });
  const until = Date.now() + budgetMs, shipped = findInstallDirs().map((install) => path.resolve(install.path).toLowerCase() + path.sep);
  let read = 0;
  try {
    for (const { file, key } of todo) {
      if (Date.now() > until) break;
      if (read % 25 === 0) await reportProgress(read, todo.length, `Reading missions to learn good ground (${read} of ${todo.length})`);
      // Let other calls in between two missions.
      await new Promise((resolve) => setImmediate(resolve));
      try {
        if (file.toLowerCase().endsWith(".trk")) {
          const mission = parseLuaAssignment(readZipEntry(file, "mission")?.toString("utf8") ?? "", "mission");
          const flown = flownIn(mission, canon(String(mission.theatre ?? "").trim()), "track");
          if (flown) data.flights.push(flown);
          continue;
        }
        const archive = await readMizArchive(file), text = archive.entries.get("mission");
        const id = text && createHash("sha256").update(text).digest("hex").slice(0, 16);
        // The same mission in two folders is one piece of evidence.
        if (text && id && !data.missions.has(id) && !madeHere(archive)) {
          const mission = parseLuaAssignment(text, "mission");
          const theatre = canon(String(mission.theatre ?? archive.entries.get("theatre") ?? "").trim());
          const ground = data.theatres.get(theatre) ?? { spots: new Map(), roads: new Map() };
          learnMission(mission, ground);
          data.theatres.set(theatre, ground);
          const own = path.resolve(file).toLowerCase(), flown = flownIn(mission, theatre, shipped.some((root) => own.startsWith(root)) ? "dcs" : "own");
          if (flown) data.flights.push(flown);
          if (!theatres()[theatre]) data.airfields[theatre] = learnAirfields(mission, data.airfields[theatre] ?? []);
          data.missions.add(id);
        }
      } catch { throwIfCancelled(); /* otherwise: an unreadable mission teaches nothing */
      } finally {
        data.files.add(key);
        read++;
      }
    }
  } finally {
    if (read) await store(data, dir);
  }
  return { read, left: todo.length - read };
}

/**
 * Read everything there is in short turns while nobody waits, so the first mission does not have to. Never holds the
 * process open; stops at the first problem, and the next tool call reads what it needs itself.
 */
export function learnInBackground(delayMs = 15_000, sliceMs = 3_000): void {
  if (/^(0|false|off|no)$/i.test(process.env.DCS_MCP_BACKGROUND_LEARNING?.trim() ?? "")) return;
  const next = (wait: number) => setTimeout(() => {
    learnGround(undefined, sliceMs).then(({ read, left }) => { if (read && left) next(500); }, (error) => console.error(`Reading missions stopped: ${(error as Error).message}`));
  }, wait).unref();
  next(delayMs);
}

// --- asking -----------------------------------------------------------------------------------------

export const flownMissions = (dir = groundDir()): Flown[] => load(dir).flights;
export const learnedAirfields = (dir = groundDir()): Record<string, LearnedAirfield[]> => load(dir).airfields;

export interface FoundSpot extends GroundSpot { distanceMetres: number }
const distance = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

export interface GroundQuery { x: number; y: number; radiusMetres: number; kind: "any" | "air_defence" | "road"; minUnits: number; limit: number; apartMetres: number }

/** Known spots near a point, nearest first, not on top of each other. */
export function findGround(theatre: string, q: GroundQuery, dir = groundDir()): FoundSpot[] {
  const ground = load(dir).theatres.get(canon(theatre));
  const near = [...(q.kind === "road" ? ground?.roads : ground?.spots)?.values() ?? []]
    .filter((s) => q.kind === "road" || (s.largestGroup >= q.minUnits && (q.kind !== "air_defence" || s.airDefence)))
    .map((s) => ({ ...s, distanceMetres: Math.round(distance(s, q)) }))
    .filter((s) => s.distanceMetres <= q.radiusMetres)
    .sort((a, b) => a.distanceMetres - b.distanceMetres);
  const picked: FoundSpot[] = [];
  for (const spot of near) {
    if (picked.length === q.limit) break;
    if (picked.every((other) => distance(other, spot) >= q.apartMetres)) picked.push(spot);
  }
  return picked;
}

/**
 * A test for "a known mission has a vehicle within `within` (at most 150) metres of here, and no terrain pack says this may be
 * water"; undefined = nothing learned for this map.
 */
export function groundTester(theatre: string, dir = groundDir()): ((at: { x: number; y: number }, within?: number) => boolean) | undefined {
  const ground = load(dir).theatres.get(canon(theatre));
  if (!ground?.spots.size) return undefined;
  const reach = Math.ceil(NEAR_METRES / CELL) + 1;
  const water = waterTester(theatre);
  return (at, within = NEAR_METRES) => {
    let nearest = Infinity;
    const row = Math.round(at.x / CELL), column = Math.round(at.y / CELL);
    for (let r = row - reach; r <= row + reach; r++) for (let c = column - reach; c <= column + reach; c++) {
      for (const spot of [ground.spots.get(`${r},${c}`), ground.roads.get(`${r},${c}`)]) if (spot) nearest = Math.min(nearest, distance(spot, at));
    }
    // Even the exact spot can be water: 5 of 1592 on Kola are.
    return nearest <= Math.min(within, NEAR_METRES) && !water(at);
  };
}

export type GroundCheck = { group: string; status: "known" | "unknown"; unitsOff: number; units: number; nearest?: FoundSpot };

/** Whether each vehicle group stands where the editor has accepted vehicles. undefined = nothing learned for this map. */
export function checkGround(mission: LuaTable, only?: string, dir = groundDir()): GroundCheck[] | undefined {
  const theatre = String(mission.theatre ?? ""), isKnown = groundTester(theatre, dir);
  if (!isKnown) return undefined;
  return [...allGroups(mission)].filter(({ category, group }) => category === "vehicle" && (!only || group.name === only)).map(({ group }) => {
    const units = luaArray(group.units).map((unit) => ({ x: Number(unit.x), y: Number(unit.y) }));
    const unitsOff = units.filter((unit) => !isKnown(unit)).length;
    const lead = units[0];
    const nearest = unitsOff && lead ? findGround(theatre, { ...lead, radiusMetres: 20_000, kind: "any", minUnits: 1, limit: 1, apartMetres: 0 }, dir)[0] : undefined;
    return { group: String(group.name), status: unitsOff ? "unknown" as const : "known" as const, unitsOff, units: units.length, ...(nearest ? { nearest } : {}) };
  });
}

/** One line about where a group was just put, for the answer of the tool that placed it. */
export function groundNote(mission: LuaTable, group: string): string {
  const checked = checkGround(mission, group);
  if (!checked) return "Position not checked. dcs_find_ground_spots lists ground near here where the Mission Editor has accepted vehicles (works with DCS closed).";
  const [found] = checked;
  if (!found || found.status === "known") return "Position looks fine: missions made in the Mission Editor have vehicles here.";
  return `Position not confirmed: ${found.unitsOff} of ${found.units} unit(s) stand where no known mission has a vehicle, so they may be in water, forest or on a slope. ` +
    (found.nearest ? `Nearest known ground: x=${found.nearest.x}, y=${found.nearest.y} (${found.nearest.distanceMetres} m away). ` : "No known ground within 20 km. ") +
    "Move it with dcs_miz_move_group, choose from dcs_find_ground_spots, or confirm with dcs_check_terrain while DCS runs.";
}
