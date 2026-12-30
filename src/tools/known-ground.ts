import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { scanGround, scannedGround } from "../dcs/ground-scan.js";
import { findGround, learnGround } from "../dcs/known-ground.js";
import { xyToLatLon } from "../miz/projection.js";
import { requireSession } from "../miz/sessions.js";
import { buildResult } from "./format.js";
import { positionFields, resolvePosition } from "./position.js";

const spotSchema = z.looseObject({ x: z.number(), y: z.number(), distanceMetres: z.number(), missions: z.number() });

export function registerKnownGroundTools(server: McpServer): void {
  server.registerTool(
    "dcs_find_ground_spots",
    {
      title: "Find good ground for vehicles",
      description:
        "Find places near a point where vehicles can stand, taken from missions on this PC that were made in the Mission Editor. Works with DCS closed.\n\n" +
        "Call it BEFORE placing ground units, SAM sites or convoys, and use the x/y it returns instead of a guessed coordinate. kind=any: ground where a vehicle group stood; air_defence: where air defence stood; road: route points set to On Road, for convoys. minUnits asks for ground that held a group at least that large. " +
        "The first call reads the user's missions and the ones DCS ships (up to 40 seconds, then remembered; `filesLeft` > 0 = call again to read the rest). Missions are only read, and nothing leaves the PC.\n\n" +
        "Evidence, not a survey: the editor accepted a vehicle there, but trees, buildings and slope are unknown, unless dcs_scan_ground was run on this map: then openFlat says whether the place is open, flat and dry. With DCS running, dcs_check_terrain and dcs_terrain_clear_spot are the authority.\n\n" +
        "Args: sessionId, x/y or lat/lon, radiusKm?, kind?, minUnits?, limit?\n\nReturns JSON: { theatre, spots: [{ x, y, lat?, lon?, distanceMetres, missions, largestGroup?, airDefence?, openFlat? }], filesLeft, notes }.",
      inputSchema: z
        .object({
          sessionId: z.string().min(1),
          ...positionFields,
          radiusKm: z.number().min(0.5).max(200).default(15).describe("How far from the point to look, in km"),
          kind: z.enum(["any", "air_defence", "road"]).default("any").describe("What stood there"),
          minUnits: z.number().int().min(1).max(100).default(1).describe("Only ground that held a group of at least this many units; ignored for road"),
          limit: z.number().int().min(1).max(50).default(10).describe("Most spots to return, nearest first"),
        })
        .strict(),
      outputSchema: z.object({ theatre: z.string(), spots: z.array(spotSchema), filesLeft: z.number(), notes: z.array(z.string()) }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (a) => {
      const session = requireSession(a.sessionId), at = resolvePosition(session, a), theatre = session.document.theatre;
      const { left } = await learnGround();
      const query = { ...at, radiusMetres: a.radiusKm * 1000, kind: a.kind, minUnits: a.minUnits, limit: a.limit, apartMetres: a.kind === "road" ? 200 : 500 };
      const found = findGround(theatre, query);
      const openFlat = scannedGround(theatre);
      const nearest = found.length ? undefined : findGround(theatre, { ...query, radiusMetres: Infinity, limit: 1 })[0];
      const spots = found.map(({ x, y, distanceMetres, missions, largestGroup, airDefence }) => {
        let latLon = {};
        try { latLon = xyToLatLon(theatre, x, y); } catch { /* a map without projection data: x/y is enough */ }
        return { x, y, ...latLon, distanceMetres, missions, ...(openFlat(x, y) === undefined ? {} : { openFlat: openFlat(x, y) }), ...(a.kind === "road" ? {} : { largestGroup, airDefence }) };
      });
      const notes = [
        ...(left ? [`${left} mission files are not read yet: call again for more spots.`] : []),
        ...(found.length ? [] : [nearest ? `None within ${a.radiusKm} km. The nearest is ${Math.round(nearest.distanceMetres / 1000)} km away at x=${nearest.x}, y=${nearest.y}.` : `No mission read so far has such ground on ${theatre}. Check positions with dcs_check_terrain while DCS runs.`]),
        spots.length && spots.every((s) => "openFlat" in s) ? "openFlat: open, flat and dry by a scan in DCS. Trees are not known." : "A vehicle stood here in a mission made in the editor. Trees, buildings and slope are not known.",
      ];
      const text = [...spots.map((s) => `- x=${s.x}, y=${s.y} (${s.distanceMetres} m away, ${s.missions} mission(s)${"openFlat" in s ? (s.openFlat ? ", open and flat" : ", built up, sloping or wet") : ""})`), ...notes].join("\n");
      return buildResult(text, { theatre, spots, filesLeft: left, notes });
    },
  );

  server.registerTool(
    "dcs_scan_ground",
    {
      title: "Scan ground for buildings and slope",
      description:
        "Remember which places on a map are open, flat and dry, so that air defence is not put in towns or on slopes when DCS is closed. Needs DCS running any mission on that map.\n\n" +
        "Once per map. It asks DCS about every place dcs_find_ground_spots knows there and saves the answers on this PC; the mission builders use them from then on. Each call works for `seconds` and continues where the last one stopped: call it again while left > 0. New missions add places, so a later call may find a few more.\n\n" +
        "Args: theatre, seconds?, again?\n\nReturns JSON: { theatre, scanned, left, total, good }: places scanned by this call, still to do, known on this map, and open, flat and dry so far.",
      inputSchema: z
        .object({
          theatre: z.string().min(1).describe("Map the running mission is on, e.g. Caucasus"),
          seconds: z.number().min(5).max(300).default(40).describe("How long this call may work"),
          again: z.boolean().default(false).describe("Forget the earlier scan first, e.g. after a DCS update changed the map"),
        })
        .strict(),
      outputSchema: z.object({ theatre: z.string(), scanned: z.number(), left: z.number(), total: z.number(), good: z.number() }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ theatre, seconds, again }) => {
      await learnGround(undefined, 10_000);
      const done = await scanGround(theatre, seconds * 1000, again);
      if (!done.total) throw new Error(`No mission on this PC shows where vehicles can stand on ${theatre}, so there is nothing to scan.`);
      return buildResult(`${done.scanned} places scanned, ${done.left} left of ${done.total}; ${done.good} are open, flat and dry.${done.left ? ` Call it again to continue${again ? ", with again=false" : ""}.` : ""}`, { theatre, ...done });
    },
  );
}
