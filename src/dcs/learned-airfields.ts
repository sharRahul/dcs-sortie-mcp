/**
 * Airfields of maps pydcs never exported (Iraq, Marianas WWII), read from editor-saved missions: the id and position a
 * landing or take-off point carries, and every parking slot an aircraft was put on. A slot is only as large as the
 * largest aircraft seen on it, so nothing is parked where it is not known to fit. Slots no mission used are missing.
 *
 * Names come from DCS's own files. Those number the airfields too, but nothing says it is the mission's number, so a
 * name is taken only when that airfield's beacons stand within 5 km; when every airfield that can be checked this way
 * agrees and there are at least five, the number is trusted for the rest.
 */
import { asTable, luaArray, type LuaTable } from "../miz/lua.js";
import { allGroups } from "../miz/lookup.js";
import { findUnitType, SLOT_AIRPLANES, SLOT_HELI, type Airport, type FlyingType } from "../data/reference.js";
import type { AtcRadio, Beacon } from "./terrain-files.js";

/** [index, name, x, y, flags, width, length, height], as in the bundled catalogue. */
export type LearnedSlot = Airport["slots"][number];
export interface LearnedAirfield { id: number; /** From landing points; undefined = only take-offs seen. */ at?: { x: number; y: number }; slots: LearnedSlot[] }

export function learnAirfields(mission: LuaTable, known: LearnedAirfield[]): LearnedAirfield[] {
  const fields = new Map(known.map((field) => [field.id, field]));
  const of = (id: number) => fields.get(id) ?? fields.set(id, { id, slots: [] }).get(id)!;
  for (const { category, group } of allGroups(mission)) {
    if (category !== "plane" && category !== "helicopter") continue;
    for (const [n, point] of luaArray(asTable(group.route)?.points).entries()) {
      const id = point.airdromeId, type = String(point.type), x = Number(point.x), y = Number(point.y);
      if (typeof id !== "number" || !Number.isInteger(id) || id < 1 || !Number.isFinite(x + y)) continue;
      if (type === "Land") of(id).at ??= { x: Math.round(x), y: Math.round(y) };
      if (n || !type.startsWith("TakeOffParking")) continue;
      const slots = of(id).slots;
      for (const unit of luaArray(group.units)) {
        const index = Number(unit.parking), name = String(unit.parking_id ?? ""), ux = Number(unit.x), uy = Number(unit.y);
        const size = findUnitType(String(unit.type))?.entry as FlyingType | undefined;
        if (!Number.isInteger(index) || !name || name === "undefined" || !Number.isFinite(ux + uy) || !size?.width || !size.length) continue;
        const flag = category === "helicopter" ? SLOT_HELI : SLOT_AIRPLANES;
        // The catalogue's fit test is "smaller than", so the aircraft seen needs a hair more than its own size.
        const room = [size.width + 0.01, size.length + 0.01, (size.height ?? 0) + 0.01];
        const slot = slots.find((s) => s[1] === name && s[0] === index);
        if (!slot) slots.push([index, name, ux, uy, flag, room[0], room[1], room[2]]);
        else {
          slot[4] |= flag;
          for (const i of [0, 1, 2] as const) slot[(5 + i) as 5 | 6 | 7] = Math.max(slot[(5 + i) as 5 | 6 | 7], room[i]);
        }
      }
    }
  }
  return [...fields.values()].sort((a, b) => a.id - b.id);
}

const NAMED_WITHIN = 5_000;

export function namedAirfields(fields: LearnedAirfield[], files: { radios: AtcRadio[]; beacons: Beacon[] }): (Airport & { source: string })[] {
  const position = ({ at, slots }: LearnedAirfield) => at ?? (slots.length ? { x: slots.reduce((n, s) => n + s[2], 0) / slots.length, y: slots.reduce((n, s) => n + s[3], 0) / slots.length } : undefined);
  const names = new Map(files.radios.flatMap((radio) => (radio.airfieldIndex && radio.comment ? [[radio.airfieldIndex, radio.comment.replace(/_/g, " ")] as const] : [])));
  /** Number in DCS's files of the airfield whose beacons stand here. */
  const numberAt = (at: { x: number; y: number }) => {
    const near = files.beacons.filter((b) => b.airfieldIndex && b.position && Math.hypot(b.position.x - at.x, b.position.y - at.y) <= NAMED_WITHIN).map((b) => b.airfieldIndex!);
    return new Set(near).size === 1 ? near[0] : undefined;
  };
  const placed = fields.flatMap((field) => { const at = position(field); return at ? [{ field, at, number: numberAt(at) }] : []; });
  const checked = placed.filter(({ number }) => number !== undefined), agree = checked.length >= 5 && checked.every(({ field, number }) => field.id === number);
  return placed.map(({ field, at, number }) => ({
    id: field.id, name: names.get(number ?? (agree ? field.id : -1)) ?? `Airfield ${field.id}`, x: Math.round(at.x), y: Math.round(at.y), slots: field.slots,
    source: "editor-saved missions on this PC; only parking slots seen in use",
  }));
}
