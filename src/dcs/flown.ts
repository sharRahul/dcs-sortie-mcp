/**
 * What people fly, read from missions on this PC: aircraft, map, task, kind of start, home airfield and where the
 * enemy stands. Used for the choices a user leaves open. Kept beside the known ground, on this PC only, and without
 * mission names or text.
 */
import { asTable, luaArray, type LuaTable } from "../miz/lua.js";
import { allGroups } from "../miz/lookup.js";

/** track = a flight recorded on this PC, own = a mission in the user's folder (made or downloaded), dcs = shipped with DCS. */
export type FlownSource = "track" | "own" | "dcs";
export interface Flown {
  source: FlownSource;
  theatre: string;
  type: string;
  category: string;
  side: string;
  country: string;
  task: string;
  /** Type of the first route point, e.g. TakeOffParkingHot. */
  start: string;
  hour: number;
  airdromeId?: number;
  x: number;
  y: number;
  enemyCountry?: string;
  /** Middle of the enemy's ground forces. */
  front?: { x: number; y: number };
}

const middle = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

export function flownIn(mission: LuaTable, theatre: string, source: FlownSource): Flown | undefined {
  const groups = [...allGroups(mission)];
  const isFlown = (unit: LuaTable) => unit.skill === "Player" || unit.skill === "Client";
  // The one Player aircraft says more than one of forty multiplayer slots.
  const mine = groups.find(({ group }) => luaArray(group.units).some((unit) => unit.skill === "Player")) ?? groups.find(({ group }) => luaArray(group.units).some(isFlown));
  if (!mine || (mine.side !== "blue" && mine.side !== "red")) return undefined;
  const first = luaArray(asTable(mine.group.route)?.points)[0];
  const foes = groups.filter(({ side, category, group }) => category === "vehicle" && side !== mine.side && side !== "neutrals" && Number.isFinite(Number(group.x)) && Number.isFinite(Number(group.y)));
  const countries = new Map<string, number>();
  for (const { country } of foes) countries.set(String(country.name), (countries.get(String(country.name)) ?? 0) + 1);
  const x = Number(first?.x ?? mine.group.x), y = Number(first?.y ?? mine.group.y);
  if (!Number.isFinite(x + y)) return undefined;
  return {
    source, theatre, type: String(luaArray(mine.group.units).find(isFlown)?.type ?? ""), category: mine.category, side: mine.side, country: String(mine.country.name),
    task: String(mine.group.task ?? ""), start: String(first?.type ?? ""), hour: Math.floor(Number(mission.start_time ?? 0) / 3600) % 24,
    ...(typeof first?.airdromeId === "number" ? { airdromeId: first.airdromeId } : {}), x: Math.round(x), y: Math.round(y),
    ...(foes.length ? { enemyCountry: [...countries].sort((a, b) => b[1] - a[1])[0][0], front: { x: Math.round(middle(foes.map(({ group }) => Number(group.x)))), y: Math.round(middle(foes.map(({ group }) => Number(group.y)))) } } : {}),
  };
}

export interface Habit { value: string; count: number; of: number }
/** A flight someone recorded says more about them than a mission lying in a folder. */
const WEIGHT: Record<FlownSource, number> = { track: 3, own: 1, dcs: 0 };

/**
 * The values seen for one property, the most common first. The same mission flown twenty times counts once. Empty when
 * the user's own flights and missions say nothing.
 */
export function habits(flights: Flown[], of: (flight: Flown) => string | undefined): Habit[] {
  const seen = new Set<string>(), counts = new Map<string, number>();
  let total = 0;
  for (const flight of flights) {
    const value = of(flight), key = JSON.stringify([flight.source, flight.theatre, flight.type, flight.task, flight.start, flight.hour, flight.x, flight.y]);
    if (!WEIGHT[flight.source] || value === undefined || seen.has(key)) continue;
    seen.add(key);
    counts.set(value, (counts.get(value) ?? 0) + WEIGHT[flight.source]);
    total += WEIGHT[flight.source];
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([value, count]) => ({ value, count, of: total }));
}
