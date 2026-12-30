/**
 * What the running game says about the ground around every known spot of a map: open, flat and dry, or not. Asked once,
 * kept beside the known ground, and used when DCS is closed.
 */
import { mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { bridgeHost, bridgePort, bridgeRequest, type BridgeOptions } from "../bridge/client.js";
import { resolveTheatreName } from "../data/reference.js";
import { reportProgress } from "../request.js";
import { atomicWrite } from "../security/files.js";
import { AROUND_METRES, FEW_OBJECTS, FLAT_DEGREES, liveProvider, OPEN_METRES } from "../terrain/providers.js";
import { findGround, groundDir } from "./known-ground.js";
import { SLOPES } from "../miz/templates.js";
import { outsideTowns } from "./towns.js";

const FORMAT = "dcs-mcp-ground-scan/3";
/** Around each spot a grid of 5 x 5 points, 75 m apart, is kept: as far as a unit may stand from a known spot. */
const STEP = 75, SIDE = 2, CELL = 200;
/** Slope is taken between heights this far apart, so that ditches and banks between the grid points count too. */
const FINE = 25, ACROSS = (STEP / FINE) * (2 * SIDE + 1) + 1;
/** A unit may stand up to half a step from a grid point, so buildings must be that much further from the point. */
const CLEARANCE = OPEN_METRES + STEP / 2;
/** x, y, map objects around it, and per limit of SLOPES one bit for each grid point that is open, dry and no steeper. */
type Row = [x: number, y: number, objects: number, ...good: number[]];
const goodFor = (row: Row, steepest = FLAT_DEGREES) => row[3 + Math.max(0, SLOPES.filter((limit) => limit <= steepest).length - 1)];
interface Scan { rows: Row[]; done: Set<string>; cells: Map<string, Row[]> }

const bit = (row: number, column: number) => 2 ** ((row + SIDE) * (2 * SIDE + 1) + column + SIDE);
const fileOf = (theatre: string, dir: string) => path.join(dir, `ground-scan-${(resolveTheatreName(theatre) ?? theatre).replace(/[^\w-]/g, "_")}.json`);

function index(rows: Row[]): Scan {
  const scan: Scan = { rows, done: new Set(rows.map(([x, y]) => `${x},${y}`)), cells: new Map() };
  for (const row of rows) {
    const cell = `${Math.floor(row[0] / CELL)},${Math.floor(row[1] / CELL)}`, there = scan.cells.get(cell);
    if (there) there.push(row); else scan.cells.set(cell, [row]);
  }
  return scan;
}

const cache = new Map<string, { stamp: number; scan: Scan }>();
function load(theatre: string, dir: string): Scan {
  const file = fileOf(theatre, dir);
  try {
    const stamp = statSync(file).mtimeMs, held = cache.get(file);
    if (held?.stamp === stamp) return held.scan;
    const raw = JSON.parse(readFileSync(file, "utf8")) as { format: string; rows: Row[] };
    if (raw.format === FORMAT) {
      const scan = index(raw.rows);
      cache.set(file, { stamp, scan });
      return scan;
    }
  } catch { /* not scanned yet, or unreadable: start again */ }
  return index([]);
}

/** The grid points of a spot whose whole surroundings are flat, by heights on the finer grid. */
function flatPoints(heights: number[], degrees: number): number {
  const steepest = Math.tan((degrees * Math.PI) / 180) * FINE, h = (i: number, j: number) => heights[i * ACROSS + j];
  let flat = 0;
  for (let row = -SIDE; row <= SIDE; row++) for (let column = -SIDE; column <= SIDE; column++) {
    const i0 = (row + SIDE) * (STEP / FINE), j0 = (column + SIDE) * (STEP / FINE);
    let ok = true;
    for (let i = i0; i < i0 + STEP / FINE; i++) for (let j = j0; j < j0 + STEP / FINE; j++)
      ok &&= Math.max(Math.hypot(h(i + 1, j) - h(i, j), h(i, j + 1) - h(i, j)), Math.hypot(h(i + 1, j + 1) - h(i, j + 1), h(i + 1, j + 1) - h(i + 1, j))) <= steepest;
    if (ok) flat += bit(row, column);
  }
  return flat;
}

/** The scanned spot nearest to a point, with the grid point it falls on; undefined where nothing was scanned. */
function nearestRow(theatre: string, dir: string): (x: number, y: number) => { row: Row; here: number } | undefined {
  const { cells } = load(theatre, dir);
  return (x, y) => {
    let nearest: Row | undefined, best = Infinity;
    const r = Math.floor(x / CELL), c = Math.floor(y / CELL);
    for (let i = r - 1; i <= r + 1; i++) for (let j = c - 1; j <= c + 1; j++) for (const row of cells.get(`${i},${j}`) ?? []) {
      const away = Math.hypot(row[0] - x, row[1] - y);
      if (away < best) { best = away; nearest = row; }
    }
    if (!nearest) return undefined;
    const row = Math.round((x - nearest[0]) / STEP), column = Math.round((y - nearest[1]) / STEP);
    if (Math.max(Math.abs(row), Math.abs(column)) > SIDE) return undefined;
    return { row: nearest, here: bit(row, column) };
  };
}

/** Whether a point is open, flat and dry by the scan; undefined where nothing was scanned. */
export function scannedGround(theatre: string, dir = groundDir()): (x: number, y: number, steepest?: number) => boolean | undefined {
  const near = nearestRow(theatre, dir);
  return (x, y, steepest) => {
    const found = near(x, y);
    return found && found.row[2] <= FEW_OBJECTS && Math.floor(goodFor(found.row, steepest) / found.here) % 2 === 1;
  };
}

/** Buildings around, plus one for each of the 25 grid points that is not open, flat and dry. Not scanned: between a village and a town. */
function poorness(theatre: string, dir: string, towns: ((x: number, y: number) => boolean) | undefined): (x: number, y: number) => number {
  const near = nearestRow(theatre, dir);
  return (x, y) => {
    const row = near(x, y)?.row;
    return row ? row[2] + 25 - goodFor(row).toString(2).replaceAll("0", "").length : towns?.(x, y) === false ? 1000 : 50;
  };
}

/** For placing air defence with DCS closed: the scan where there is one, else only the towns the map lists. */
export function openGround(theatre: string, dir = groundDir()): { open: (x: number, y: number, steepest?: number) => boolean; scanned: (x: number, y: number) => boolean; poor: (x: number, y: number) => number } {
  const scan = scannedGround(theatre, dir), towns = outsideTowns(theatre);
  return { open: (x, y, steepest) => scan(x, y, steepest) ?? towns?.(x, y) ?? true, scanned: (x, y) => scan(x, y) !== undefined, poor: poorness(theatre, dir, towns) };
}

/** Ask the running game about the known spots not scanned yet, air defence first, until the time is up. Saves what it has. */
export async function scanGround(theatre: string, budgetMs: number, again = false, dir = groundDir(), options: BridgeOptions = { host: bridgeHost(), port: bridgePort() }): Promise<{ scanned: number; left: number; total: number; good: number }> {
  const live = await liveProvider(theatre, options); // refuses when DCS is closed or runs another map
  const spots = findGround(theatre, { x: 0, y: 0, radiusMetres: Infinity, kind: "any", minUnits: 0, limit: Infinity, apartMetres: 0 }, dir);
  const before = again ? index([]) : load(theatre, dir), rows = [...before.rows];
  const todo = spots.filter(({ x, y }) => !before.done.has(`${x},${y}`)).sort((a, b) => Number(b.airDefence) - Number(a.airDefence));
  const end = Date.now() + budgetMs;
  let next = 0;
  const ask = async () => {
    while (next < todo.length && Date.now() < end) {
      const { x, y } = todo[next++];
      const found = await bridgeRequest({ cmd: "clearspot", args: { centre: { x, y }, radius: AROUND_METRES, spacing: STEP, clearance: CLEARANCE, maxSlopeDegrees: SLOPES.at(-1), limit: 100 } }, options) as
        { searched?: boolean; sceneryObjects?: number; spots?: Record<string, { x: number; y: number }> };
      if (!found.searched || !Number.isFinite(found.sceneryObjects)) throw new Error("DCS did not search for map objects");
      let good = 0;
      for (const spot of Object.values(found.spots ?? {})) {
        const row = Math.round((spot.x - x) / STEP), column = Math.round((spot.y - y) / STEP);
        if (Math.max(Math.abs(row), Math.abs(column)) <= SIDE) good += bit(row, column);
      }
      let byLimit: number[] = SLOPES.map(() => 0);
      if (good && found.sceneryObjects! <= FEW_OBJECTS) {
        const edge = ((ACROSS - 1) / 2) * FINE;
        const heights = await live.sample(Array.from({ length: ACROSS * ACROSS }, (_, n) => ({ x: x - edge + Math.floor(n / ACROSS) * FINE, y: y - edge + (n % ACROSS) * FINE })));
        byLimit = SLOPES.map((degrees) => good & flatPoints(heights.map(({ height }) => height!), degrees));
      }
      rows.push([x, y, found.sceneryObjects!, ...byLimit]);
      if (rows.length % 200 === 0) await reportProgress(rows.length, spots.length, `${rows.length} of ${spots.length} places`);
    }
  };
  try {
    await Promise.all(Array.from({ length: 4 }, ask));
  } finally {
    if (rows.length > before.rows.length) {
      mkdirSync(dir, { recursive: true });
      await atomicWrite(fileOf(theatre, dir), JSON.stringify({ format: FORMAT, rows }), { overwrite: true });
    }
  }
  const scanned = rows.length - before.rows.length;
  return { scanned, left: todo.length - scanned, total: spots.length, good: rows.filter((row) => Math.floor(goodFor(row) / bit(0, 0)) % 2 === 1).length };
}
