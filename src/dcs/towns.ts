/** Town centres from the installed maps' own files, the only offline hint of where buildings are. */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { resolveTheatreName } from "../data/reference.js";
import { latLonToXY } from "../miz/projection.js";
import { installInfo } from "./install-info.js";

/** Air defence stays this far from a town centre when DCS cannot be asked about buildings, in metres. */
export const TOWN_METRES = 1000;

/** The coordinates in a map's towns.lua, read as text: the file is never run. */
export const readTowns = (source: string): { lat: number; lon: number }[] =>
  [...source.matchAll(/latitude\s*=\s*(-?[\d.]+)\s*,\s*longitude\s*=\s*(-?[\d.]+)/g)].map(([, lat, lon]) => ({ lat: Number(lat), lon: Number(lon) }));

const cache = new Map<string, { x: number; y: number }[]>();

function towns(theatre: string): { x: number; y: number }[] {
  const key = resolveTheatreName(theatre) ?? theatre, known = cache.get(key);
  if (known) return known;
  let found: { x: number; y: number }[] = [];
  try {
    const info = installInfo(), map = info.theatres.find((each) => each.bundledKey === key);
    if (map && info.root) {
      const folder = path.join(info.root, "Mods", "terrains", map.folder), inner = readdirSync(folder).find((name) => name.toLowerCase() === "map");
      if (inner) found = readTowns(readFileSync(path.join(folder, inner, "towns.lua"), "utf8")).map(({ lat, lon }) => latLonToXY(key, lat, lon));
    }
  } catch { /* no DCS here, or a map without a list */ }
  cache.set(key, found);
  return found;
}

/** A test for "this is not in a town"; undefined when no list of towns can be read for this map. */
export function outsideTowns(theatre: string, list = towns(theatre)): ((x: number, y: number) => boolean) | undefined {
  return list.length ? (x, y) => list.every((town) => Math.hypot(town.x - x, town.y - y) >= TOWN_METRES) : undefined;
}
