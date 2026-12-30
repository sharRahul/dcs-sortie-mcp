import { bridgeHost, bridgePort, bridgeRequest, type BridgeOptions } from '../bridge/client.js';
import { resolveTheatreName } from '../data/reference.js';
import { finite, positive, MAX_SAMPLES, TerrainUnavailable, type Point, type TerrainProvider, type Sample } from './analysis.js';

export interface ElevationGrid {
  theatre: string;
  source: string;
  origin: Point;
  spacingMetres: number;
  rows: number;
  columns: number;
  /** Row increases north (x), column increases east (y). null means no data. */
  heights: (number | null)[];
  /** DCS land surface codes 1..5, nearest node. Optional: suitability becomes indeterminate. */
  surfaces?: (number | null)[];
}
const SURFACE_CODES = [1, 2, 3, 4, 5];
export function gridProvider(grid: ElevationGrid, theatre: string, maxNodes = 65536): TerrainProvider {
  if ((resolveTheatreName(grid.theatre) ?? grid.theatre) !== (resolveTheatreName(theatre) ?? theatre))
    throw new TerrainUnavailable(`Grid theatre '${grid.theatre}' does not match '${theatre}'`);
  positive(grid.spacingMetres, 'grid spacing'); finite(grid.origin.x, 'origin.x'); finite(grid.origin.y, 'origin.y');
  if (!grid.source.trim()) throw new Error('Grid source/provenance is required');
  const size = grid.rows * grid.columns;
  if (![grid.rows, grid.columns].every(n => Number.isInteger(n) && n >= 2) || size > maxNodes ||
    grid.heights.length !== size || (grid.surfaces && grid.surfaces.length !== size)) throw new Error(`Invalid grid dimensions or data length (maximum ${maxNodes} nodes)`);
  if (grid.heights.some(h => h !== null && !Number.isFinite(h))) throw new Error('Invalid grid elevation');
  let known = 0; // counted while validating: a pack has up to 262144 nodes
  for (const s of grid.surfaces ?? []) {
    if (s === null) continue;
    if (!SURFACE_CODES.includes(s)) throw new Error('Invalid DCS surface code');
    known++;
  }
  const surfaceData = known === 0 ? 'none' : known === size ? 'all' : 'some';
  return { source: grid.source, theatre, resolutionMetres: grid.spacingMetres, surfaceData, hasElevation: grid.heights.some(h => h !== null), async sample(points) {
    return points.map(p => {
      finite(p.x, 'x'); finite(p.y, 'y');
      const row = (p.x - grid.origin.x) / grid.spacingMetres;
      const col = (p.y - grid.origin.y) / grid.spacingMetres;
      if (row < 0 || col < 0 || row > grid.rows - 1 || col > grid.columns - 1) return { ...p, height: null };
      const r = Math.min(Math.floor(row), grid.rows - 2), c = Math.min(Math.floor(col), grid.columns - 2);
      const dr = row - r, dc = col - c;
      const corners = [[r, c, (1 - dr) * (1 - dc)], [r + 1, c, dr * (1 - dc)],
        [r, c + 1, (1 - dr) * dc], [r + 1, c + 1, dr * dc]];
      let height: number | null = 0;
      for (const [rr, cc, weight] of corners) {
        if (weight === 0) continue;
        const h = grid.heights[rr * grid.columns + cc];
        if (h === null) { height = null; break; }
        height += h * weight;
      }
      const surface = grid.surfaces?.[Math.round(row) * grid.columns + Math.round(col)] ?? undefined;
      return { ...p, height, surface };
    });
  } };
}
/** Uses the existing structured land command, with no raw Lua execution. */
export async function liveProvider(theatre: string, options: BridgeOptions): Promise<TerrainProvider> {
  try {
    const mission = await bridgeRequest({ cmd: 'mission' }, options) as { theatre?: string };
    if ((resolveTheatreName(mission.theatre ?? '') ?? mission.theatre) !== (resolveTheatreName(theatre) ?? theatre))
      throw new TerrainUnavailable(`Running theatre '${mission.theatre ?? 'unknown'}' does not match '${theatre}'`);
  } catch (error) {
    throw new TerrainUnavailable(`Live terrain unavailable: ${(error as Error).message}`);
  }
  return { source: 'DCS bridge land.getHeight/getSurfaceType (coordinates rounded to millimetres)', theatre,
    resolutionMetres: null, surfaceData: 'all', hasElevation: true, async sample(points) {
      if (points.length > MAX_SAMPLES) throw new Error('Terrain sample budget exceeded');
      const samples: Sample[] = [];
      for (let i = 0; i < points.length; i += 500) {
        const batch = points.slice(i, i + 500);
        try {
          const data = await bridgeRequest({ cmd: 'land', args: { points: batch } }, options) as { points?: Sample[] };
          if (!Array.isArray(data.points) || data.points.length !== batch.length) throw new Error('Malformed terrain response');
          data.points.forEach((s, j) => {
            if (!Number.isFinite(s.x) || !Number.isFinite(s.y) || Math.abs(s.x - batch[j].x) > .002 || Math.abs(s.y - batch[j].y) > .002 || !Number.isFinite(s.height)) throw new Error('Malformed terrain point');
            samples.push({ ...batch[j], height: s.height, surface: s.surface });
          });
        } catch (error) { throw new TerrainUnavailable(`Live terrain query failed: ${(error as Error).message}`); }
      }
      return samples;
    } };
}

/** Built up: anything within OPEN_METRES, or more than FEW_OBJECTS buildings or other map objects within AROUND_METRES (a square). */
export const OPEN_METRES = 50, AROUND_METRES = 300, FEW_OBJECTS = 10;
/** The usual limit for air defence; `steepestFor` knows the types that need flatter ground or take steeper. */
export const FLAT_DEGREES = 4;

/** Asks the running game which points are unfit for air defence, built up or steeper than `steepest`; undefined when no mission runs on this map. */
export async function liveUnfit(theatre: string): Promise<((points: (Point & { steepest?: number })[]) => Promise<boolean[]>) | undefined> {
  const options = { host: bridgeHost(), port: bridgePort() }, asked = new Map<string, { slope: number; built: boolean }>();
  const unfit = async ({ x, y, steepest = FLAT_DEGREES }: Point & { steepest?: number }) => {
    const key = `${x},${y}`, before = asked.get(key);
    if (before) return before.built || before.slope > steepest;
    // One node, any slope: it is found when nothing stands within the clearance.
    const args = { centre: { x, y }, radius: AROUND_METRES, spacing: 2000, clearance: OPEN_METRES, maxSlopeDegrees: 60, limit: 1 };
    const found = await bridgeRequest({ cmd: 'clearspot', args }, options) as { sceneryObjects?: number; found?: number; searched?: boolean };
    if (!found.searched || !Number.isFinite(found.sceneryObjects)) throw new TerrainUnavailable('DCS did not search for map objects');
    const heights = (await live.sample([{ x: x - 5, y }, { x: x + 5, y }, { x, y: y - 5 }, { x, y: y + 5 }])).map(({ height }) => height!);
    const slope = (Math.atan(Math.hypot(heights[1] - heights[0], heights[3] - heights[2]) / 10) * 180) / Math.PI;
    const built = found.sceneryObjects! > FEW_OBJECTS || (found.sceneryObjects! > 0 && !found.found);
    asked.set(key, { slope, built });
    return built || slope > steepest;
  };
  let live: TerrainProvider;
  try {
    live = await liveProvider(theatre, options);
    await unfit({ x: 0, y: 0 });
    return async points => { const answers: boolean[] = []; for (const point of points) answers.push(await unfit(point)); return answers; };
  } catch { return undefined; }
}

/** Asks the running game which points are water; undefined when no mission runs on this map. */
export async function liveWater(theatre: string): Promise<((points: Point[]) => Promise<boolean[]>) | undefined> {
  try {
    const live = await liveProvider(theatre, { host: bridgeHost(), port: bridgePort() });
    await live.sample([{ x: 0, y: 0 }]); // `mission` also answers where `land` cannot
    return async points => (await live.sample(points)).map(p => p.surface === 2 || p.surface === 3);
  } catch { return undefined; }
}
