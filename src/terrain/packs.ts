/**
 * Offline terrain packs: elevation/surface grids sampled from DCS's OWN terrain
 * (land.getHeight / land.getSurfaceType through the structured `land` bridge command)
 * and cached on disk, so terrain analysis works later with DCS closed.
 *
 * A pack is exactly what was sampled: bilinear interpolation between nodes, null outside
 * coverage. It is bare-earth (DCS's height field, no buildings or trees) and only as
 * fine as its spacing. Nothing is invented: no flat fallback, no data from elsewhere.
 */
import { reportProgress } from '../request.js';
import { jsonFiles } from '../json-files.js';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { resolveTheatreName } from '../data/reference.js';
import { MAX_SAMPLES, TerrainUnavailable, type Point, type Sample, type TerrainProvider } from './analysis.js';
import { gridProvider, type ElevationGrid } from './providers.js';

export const PACK_FORMAT = 'dcs-mcp-terrain-pack/1';
/** Per build call: 512 x 512 nodes. Larger areas are several tiles. */
export const MAX_PACK_NODES = 262144;

export interface TerrainPack extends ElevationGrid { format: string; name: string; createdAt: string; dcsVersion?: string }

export function packDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.DCS_MCP_TERRAIN_DIR) return env.DCS_MCP_TERRAIN_DIR;
  const base = env.LOCALAPPDATA ?? path.join(homedir(), '.dcs-mcp');
  return path.join(base, env.LOCALAPPDATA ? 'dcs-mcp' : '', 'terrain');
}
const canon = (t: string) => resolveTheatreName(t) ?? t;
const safeName = (n: string) => { if (!/^[A-Za-z0-9_-]{1,64}$/.test(n)) throw new Error('Pack name: 1-64 letters, digits, _ or -'); return n; };
const fileFor = (dir: string, theatre: string, name: string) => path.join(dir, `${canon(theatre)}__${safeName(name)}.json`);

/** Validated once per loaded pack: checking every node costs milliseconds on a large one. */
const gridProviders = new WeakMap<TerrainPack, TerrainProvider>();
function providerFor(p: TerrainPack): TerrainProvider {
  let provider = gridProviders.get(p);
  if (!provider) gridProviders.set(p, provider = gridProvider(p, p.theatre, p.rows * p.columns));
  return provider;
}

/** What each pack file held when last read. `pack` is absent for a file that is not a usable pack or was evicted. */
interface CachedFile { stamp: string; theatre?: string; pack?: TerrainPack }
const fileCache = new Map<string, CachedFile>();
/** Nodes kept in memory: eight packs of the largest size. The least recently used go first. */
export const MAX_CACHED_NODES = 8 * MAX_PACK_NODES;

function parsePack(text: string): CachedFile {
  try {
    const p = JSON.parse(text) as TerrainPack;
    if (p.format !== PACK_FORMAT) return { stamp: '' };
    providerFor(p);
    return { stamp: '', theatre: p.theatre, pack: p };
  } catch { return { stamp: '' }; /* a damaged pack is skipped, never fatal */ }
}

function evict() {
  let nodes = 0;
  for (const [, entry] of [...fileCache].reverse()) {
    nodes += entry.pack?.heights.length ?? 0;
    if (nodes > MAX_CACHED_NODES) delete entry.pack;
  }
}

/** The usable packs in the folder. They are shared between calls while their files are unchanged: treat them as read-only. */
export function loadPacks(theatre?: string, dir = packDir()): TerrainPack[] {
  const wanted = theatre && canon(theatre);
  const packs: TerrainPack[] = [];
  const folder = path.dirname(path.join(dir, 'x'));
  const files = new Set(jsonFiles(dir).map(f => path.join(dir, f)));
  for (const file of fileCache.keys()) if (path.dirname(file) === folder && !files.has(file)) fileCache.delete(file);
  for (const file of files) {
    let stamp: string;
    try { const s = statSync(file); stamp = `${s.size}:${s.mtimeMs}:${s.ctimeMs}:${s.ino}`; } catch { continue; }
    let entry = fileCache.get(file);
    if (entry?.stamp === stamp && (!entry.theatre || (wanted && canon(entry.theatre) !== wanted))) continue;
    if (entry?.stamp !== stamp || !entry.pack) {
      let text: string;
      try { text = readFileSync(file, 'utf8'); } catch { continue; } // perhaps locked for a moment: try again next call
      entry = { ...parsePack(text), stamp };
    }
    fileCache.delete(file); // re-inserted last: the map's order is the order of use
    fileCache.set(file, entry);
    if (!entry.pack) continue;
    if (wanted && canon(entry.pack.theatre) !== wanted) { delete entry.pack; continue; } // another map: remember only which
    packs.push(entry.pack);
  }
  evict();
  return packs;
}

export function describePack(p: TerrainPack) {
  return { name: p.name, theatre: p.theatre, source: p.source, createdAt: p.createdAt, dcsVersion: p.dcsVersion ?? null,
    origin: p.origin, spacingMetres: p.spacingMetres, rows: p.rows, columns: p.columns,
    extent: { xMin: p.origin.x, xMax: p.origin.x + (p.rows - 1) * p.spacingMetres, yMin: p.origin.y, yMax: p.origin.y + (p.columns - 1) * p.spacingMetres },
    nullNodes: p.heights.filter(h => h === null).length, surfaces: !!p.surfaces };
}

/**
 * May this point be water, going by the installed packs? Says yes when any corner of the grid square around it is water,
 * because a shoreline can run anywhere inside the square. Undefined: no pack knows. Packs coarser than 250 m are left
 * out: one water point would rule out kilometres of dry coast.
 */
export function waterTester(theatre: string, dir = packDir()): (at: Point) => boolean | undefined {
  const packs = loadPacks(theatre, dir).filter(p => p.surfaces && p.spacingMetres <= 250).sort((a, b) => a.spacingMetres - b.spacingMetres);
  return at => {
    for (const p of packs) {
      const row = (at.x - p.origin.x) / p.spacingMetres, column = (at.y - p.origin.y) / p.spacingMetres;
      if (row < 0 || column < 0 || row > p.rows - 1 || column > p.columns - 1) continue;
      const corners = [Math.floor(row), Math.ceil(row)].flatMap(r => [Math.floor(column), Math.ceil(column)].map(c => p.surfaces![r * p.columns + c]));
      if (corners.some(s => s === 2 || s === 3)) return true;
      if (corners.every(s => s !== null)) return false;
    }
    return undefined;
  };
}

interface Area { x0: number; x1: number; y0: number; y1: number }
const areaOf = (p: TerrainPack): Area => ({ x0: p.origin.x, x1: p.origin.x + (p.rows - 1) * p.spacingMetres,
  y0: p.origin.y, y1: p.origin.y + (p.columns - 1) * p.spacingMetres });

/** Is every part of `area` inside at least one of `others`? Cuts it along their edges and checks the middle of each piece. */
function coveredBy(area: Area, others: Area[]): boolean {
  const near = others.filter(o => o.x0 < area.x1 && o.x1 > area.x0 && o.y0 < area.y1 && o.y1 > area.y0);
  const middles = (lo: number, hi: number, edges: number[]) => {
    const cuts = [lo, ...edges.filter(e => e > lo && e < hi).sort((a, b) => a - b), hi];
    return cuts.slice(1).map((c, i) => (c + cuts[i]) / 2);
  };
  const ys = middles(area.y0, area.y1, near.flatMap(o => [o.y0, o.y1]));
  return middles(area.x0, area.x1, near.flatMap(o => [o.x0, o.x1]))
    .every(x => ys.every(y => near.some(o => x >= o.x0 && x <= o.x1 && y >= o.y0 && y <= o.y1)));
}

/**
 * Height and surface each come from the finest covering pack that knows them at that point, so a gap in a fine
 * pack does not hide a coarser one. Height is null where no pack knows it.
 */
export function packProvider(theatre: string, packs = loadPacks(theatre)): TerrainProvider {
  if (!packs.length) throw new TerrainUnavailable(`No terrain pack installed for '${theatre}'. Build one with dcs_terrain_build_pack while DCS runs this theatre.`);
  const sorted = [...packs].sort((a, b) => a.spacingMetres - b.spacingMetres);
  const other = packs.find(p => canon(p.theatre) !== canon(theatre));
  if (other) throw new TerrainUnavailable(`Terrain pack '${other.name}' is for '${other.theatre}', not '${theatre}'`);
  const providers = sorted.map(p => ({ p, provider: providerFor(p) }));
  // 'all' only where complete packs cover every incomplete one. Packs that merely fill each other's gaps count as 'some'.
  const complete = providers.filter(({ provider }) => provider.surfaceData === 'all').map(({ p }) => areaOf(p));
  const surfaceData = providers.every(({ provider }) => provider.surfaceData === 'none') ? 'none'
    : providers.every(({ p, provider }) => provider.surfaceData === 'all' || coveredBy(areaOf(p), complete)) ? 'all' : 'some';
  const covers = (p: TerrainPack, pt: Point) => pt.x >= p.origin.x && pt.y >= p.origin.y &&
    pt.x <= p.origin.x + (p.rows - 1) * p.spacingMetres && pt.y <= p.origin.y + (p.columns - 1) * p.spacingMetres;
  const named = (list: TerrainPack[]) => `terrain pack(s) ${list.map(p => `${p.name} [${p.source}]`).join('; ')}`;
  const heightFrom = new Set<TerrainPack>(), surfaceFrom = new Set<TerrainPack>();
  const coarsest = (from: Set<TerrainPack>) => from.size ? Math.max(...[...from].map(p => p.spacingMetres)) : null;
  return {
    source: named(sorted), theatre, resolutionMetres: sorted[0].spacingMetres,
    spacings: [...new Set(sorted.map(p => p.spacingMetres))],
    used: () => heightFrom.size || surfaceFrom.size ? { height: coarsest(heightFrom), surface: coarsest(surfaceFrom),
      source: named(sorted.filter(p => heightFrom.has(p) || surfaceFrom.has(p))) } : undefined,
    surfaceData, hasElevation: providers.some(({ provider }) => provider.hasElevation),
    async sample(points) {
      if (points.length > MAX_SAMPLES) throw new Error('Terrain sample budget exceeded');
      const out: Sample[] = [];
      for (const pt of points) {
        let sample: Sample | undefined;
        for (const { p, provider } of providers) {
          if (!covers(p, pt) || (sample && sample.height !== null && provider.surfaceData === 'none')) continue;
          const [found] = await provider.sample([pt]);
          if (found.height !== null && (!sample || sample.height === null)) heightFrom.add(p);
          if (found.surface !== undefined && sample?.surface === undefined) surfaceFrom.add(p);
          if (!sample) sample = found;
          else { sample.height ??= found.height; sample.surface ??= found.surface; }
          if (sample.height !== null && sample.surface !== undefined) break;
        }
        out.push(sample ?? { ...pt, height: null });
      }
      return out;
    },
  };
}

export interface BuildArgs { theatre: string; name: string; origin: Point; spacingMetres: number; rows: number; columns: number; dcsVersion?: string }

/** Sample a grid from a live provider (DCS) and write it as a pack. Atomic write. */
export async function buildPack(live: TerrainProvider, a: BuildArgs, dir = packDir()) {
  if (a.rows < 2 || a.columns < 2 || a.rows * a.columns > MAX_PACK_NODES) throw new Error(`rows x columns must be 4..${MAX_PACK_NODES}; build larger areas as several packs`);
  if (!(a.spacingMetres >= 10 && a.spacingMetres <= 10000)) throw new Error('spacingMetres must be 10..10000');
  const points: Point[] = [];
  for (let r = 0; r < a.rows; r++) for (let c = 0; c < a.columns; c++) points.push({ x: a.origin.x + r * a.spacingMetres, y: a.origin.y + c * a.spacingMetres });
  const heights: (number | null)[] = [], surfaces: (number | null)[] = [];
  for (let i = 0; i < points.length; i += MAX_SAMPLES) {
    await reportProgress(i, points.length, `Sampled ${i} of ${points.length} terrain points`);
    for (const s of await live.sample(points.slice(i, i + MAX_SAMPLES))) {
      heights.push(s.height === null || !Number.isFinite(s.height) ? null : Math.round(s.height * 100) / 100);
      surfaces.push(s.surface !== undefined && [1, 2, 3, 4, 5].includes(s.surface) ? s.surface : null);
    }
  }
  const pack: TerrainPack = { format: PACK_FORMAT, name: safeName(a.name), theatre: canon(a.theatre), createdAt: new Date().toISOString(),
    source: `${live.source}; sampled ${a.rows}x${a.columns} at ${a.spacingMetres} m`, dcsVersion: a.dcsVersion,
    origin: a.origin, spacingMetres: a.spacingMetres, rows: a.rows, columns: a.columns, heights,
    surfaces: surfaces.some(s => s !== null) ? surfaces : undefined };
  mkdirSync(dir, { recursive: true });
  const file = fileFor(dir, a.theatre, a.name), tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(pack));
  renameSync(tmp, file);
  fileCache.delete(file);
  return { file, ...describePack(pack) };
}

export function removePack(theatre: string, name: string, dir = packDir()) {
  const file = fileFor(dir, theatre, name);
  if (!existsSync(file)) throw new Error(`No pack '${name}' for '${canon(theatre)}'`);
  rmSync(file);
  return { removed: name, theatre: canon(theatre) };
}
