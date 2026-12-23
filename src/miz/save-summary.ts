/** What a person wants to know about the mission they just saved, read from the mission itself. */
import { asTable, luaArray, type LuaTable } from "./lua.js";
import type { MissionDocument, MissionGroup, ValidationReport } from "../types.js";

export interface SaveSummary {
  map: string;
  startTime?: string;
  player: { group: string; aircraft: string; count: number; start: string; multiplayer: boolean }[];
  /** Aircraft the player slots need; DCS sells most of them, and most maps, separately. */
  aircraftNeeded: string[];
  forces: Record<string, string>;
  triggers: number;
  goals: number;
  warnings: { code: string; count: number; example: string }[];
  /** What a mission built here still lacks, from next-steps.ts. */
  unfinished: string[];
  flown: false;
}

const START: Record<string, string> = {
  TakeOff: "on the runway",
  TakeOffParking: "parked, engines off",
  TakeOffParkingHot: "parked, engines running",
  TakeOffGround: "on the ground, engines off",
  TakeOffGroundHot: "on the ground, engines running",
};

function clock(seconds: unknown): string | undefined {
  if (typeof seconds !== "number") return undefined;
  const pad = (n: number) => String(Math.floor(n)).padStart(2, "0");
  return `${pad((seconds / 3600) % 24)}:${pad((seconds % 3600) / 60)}`;
}

export function saveSummary(document: MissionDocument, mission: LuaTable, validation: ValidationReport, unfinished: string[]): SaveSummary {
  const starts = new Map<unknown, string>();
  for (const side of Object.values(asTable(mission.coalition) ?? {}))
    for (const country of luaArray(asTable(side)?.country))
      for (const kind of ["plane", "helicopter"])
        for (const group of luaArray(asTable(country[kind])?.group))
          starts.set(group.groupId, START[String(luaArray(asTable(group.route)?.points)[0]?.type)] ?? "in the air");

  const flown = (group: MissionGroup) => group.units.filter((unit) => unit.skill === "Player" || unit.skill === "Client");
  const player = document.groups.filter((group) => flown(group).length).map((group) => ({
    group: group.name,
    aircraft: flown(group)[0].type,
    count: group.units.length,
    start: starts.get(group.id) ?? "unknown",
    multiplayer: flown(group).every((unit) => unit.skill === "Client"),
  }));

  const forces: Record<string, string> = {};
  for (const side of new Set(document.groups.map((group) => group.coalition))) {
    const units = new Map<string, number>();
    for (const group of document.groups) if (group.coalition === side) units.set(group.category, (units.get(group.category) ?? 0) + group.units.length);
    forces[side] = [...units].map(([category, count]) => `${count} ${category}`).join(", ");
  }

  const warnings = new Map<string, { code: string; count: number; example: string }>();
  for (const { code, message } of validation.warnings) {
    const seen = warnings.get(code);
    if (seen) seen.count++;
    else warnings.set(code, { code, count: 1, example: message });
  }
  return {
    map: document.theatre,
    startTime: clock(mission.start_time),
    player,
    aircraftNeeded: [...new Set(document.groups.flatMap((group) => flown(group).map((unit) => unit.type)))],
    forces,
    triggers: document.triggers.length,
    goals: Object.keys(asTable(mission.goals) ?? {}).length,
    warnings: [...warnings.values()],
    unfinished,
    flown: false,
  };
}

export function renderSaveSummary(outPath: string, s: SaveSummary): string {
  const slots = s.player.map((p) => `${p.group}, ${p.aircraft}${p.count > 1 ? ` x${p.count}` : ""}, starts ${p.start}${p.multiplayer ? " (multiplayer slot)" : ""}`);
  return [
    `Saved: ${outPath}`,
    `Map: ${s.map}${s.startTime ? `, starting ${s.startTime}` : ""}`,
    `You fly: ${slots.join("; ") || "nothing - there is no player slot, so this mission can only be watched"}`,
    `You need: the ${s.map} map${s.aircraftNeeded.length ? ` and ${s.aircraftNeeded.join(", ")}` : ""}`,
    ...Object.entries(s.forces).map(([side, units]) => `${side}: ${units} units`),
    `Logic: ${s.triggers} triggers, ${s.goals} goals`,
    s.warnings.length ? "Warnings (DCS still opens the file):" : "Warnings: none",
    ...s.warnings.map((w) => `- ${w.code}${w.count > 1 ? ` x${w.count}` : ""}: ${w.example}`),
    ...s.unfinished,
    "Not flown yet: the file was checked, but how it plays was not.",
  ].join("\n");
}
