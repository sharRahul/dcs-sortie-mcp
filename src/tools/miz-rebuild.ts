/** Learn from a real mission: its parts as calls to this server's tools, or the whole mission built again that way and compared. */
import { copyFile, mkdtemp, realpath, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { compareMissions, contentShare, explainMission, loadMission, PARTS, rebuild, uniqueNames, type Loaded } from "../miz/rebuild.js";
import { reportProgress, throwIfCancelled } from "../request.js";
import type { CatalogueEntry } from "./catalogue.js";
import { buildResult } from "./format.js";
import { assertLocalPath } from "./read-asset.js";
import { asOneEdit, requireSession } from "../miz/sessions.js";
import { missionOutputPath } from "../mission-output.js";

const PAGE = 18_000;
const source = z.string().min(1).max(4096).describe("Full path of a .miz file; it is only read");
const result = (data: Record<string, unknown>) => buildResult(JSON.stringify(data), data);

/** Repeated names are refused by the tools, so both the calls and the comparison use names made unique. */
async function load(file: string): Promise<Loaded> {
  assertLocalPath(file);
  const from = await loadMission(path.resolve(file));
  uniqueNames(from);
  return from;
}
const top = (counts: Map<string, number> | Record<string, number>, most: number) =>
  (counts instanceof Map ? [...counts] : Object.entries(counts)).sort((a, b) => b[1] - a[1]).slice(0, most).map(([what, times]) => ({ what, times }));

export function registerMizRebuildTools(server: McpServer, entries: Map<string, CatalogueEntry>) {
  server.registerTool(
    "dcs_miz_explain",
    {
      title: "Explain a real mission as tool calls",
      description:
        "Show how a mission on this PC is made, as the exact tool calls that would write it. " +
        "Use it to learn from a real mission before building something like it: how its SAM site, convoy, patrol, trigger chain or briefing is set up. " +
        "Take over the calls you want, with your own names and positions.\n\n" +
        "Without `part` it returns only an overview. Sounds and pictures inside the mission are named <mission>.miz::<file>, which the tools accept as a file.\n\n" +
        "Returns JSON: { overview, steps: [{ tool, part, name, arguments }], nextOffset }.",
      inputSchema: z.object({
        path: source,
        part: z.enum(PARTS).optional().describe("Which part to show"),
        name: z.string().max(200).optional().describe("Only steps whose name contains this text"),
        offset: z.number().int().nonnegative().default(0).describe("Start at this step; use nextOffset"),
      }).strict(),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (a) => {
      const from = await load(a.path), steps = await explainMission(from);
      const overview = Object.fromEntries(PARTS.map((part) => [part, steps.filter((step) => step.part === part).length]));
      if (!a.part && !a.name) {
        const names = [...new Set(steps.filter((step) => step.part === "groups").map((step) => step.name))];
        return result({ theatre: from.mission.theatre, overview, groups: names.slice(0, 200), moreGroups: Math.max(0, names.length - 200), note: "Steps per part. Call again with part and, to narrow it, name." });
      }
      const wanted = steps.filter((step) => (!a.part || step.part === a.part) && (!a.name || step.name?.toLowerCase().includes(a.name.toLowerCase())));
      const page: typeof steps = [];
      for (let size = 0, i = a.offset; i < wanted.length; i++) {
        size += JSON.stringify(wanted[i]).length;
        if (page.length && size > PAGE) break;
        page.push(wanted[i]);
      }
      const next = a.offset + page.length;
      return result({ total: wanted.length, steps: page, nextOffset: next < wanted.length ? next : null });
    },
  );

  server.registerTool(
    "dcs_miz_rebuild",
    {
      title: "Rebuild a real mission and compare",
      description:
        "Build a copy of an existing mission from nothing with this server's own tools, save it, and report what did not come out the same. " +
        "It tests what the tools can do, and gives a copy to change. To only edit a mission, dcs_miz_open keeps everything and is quicker.\n\n" +
        "The copy goes to the MCP mission folder; the original is only read. `refused` lists calls a tool turned down, `different` the fields that differ. " +
        "Arrival times, road shapes and the map view are the editor's own bookkeeping and are not counted in samePercent. The same fields do not mean the copy has been flown.\n\n" +
        "Returns JSON: { outPath, samePercent, calls, refused, different, areas, notes }.",
      inputSchema: z.object({
        path: source,
        name: z.string().min(1).max(200).optional().describe("File name of the copy; default 'Rebuilt <original>'"),
        overwrite: z.boolean().default(false).describe("Replace an earlier copy of that name"),
        seconds: z.number().int().min(5).max(600).default(50).describe("Give up after this long"),
        details: z.number().int().min(1).max(1000).default(25).describe("Most lines in refused and in different"),
        examples: z.boolean().default(false).describe("Show an example value with each line"),
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async (a, ctx) => {
      const from = await load(a.path), stop = Date.now() + a.seconds * 1000, total = from.groups.length + 1;
      if (!from.bySomeoneElse) throw new Error("This mission was not saved by the Mission Editor, so it says nothing about real missions. Choose another, or edit it with dcs_miz_open.");
      const outName = a.name ? a.name.replace(/(\.miz)?$/i, ".miz") : `Rebuilt ${path.basename(from.file)}`;
      // The new session does not know this source, so the usual "never overwrite the source" check cannot see it.
      const existing = await realpath(await missionOutputPath(outName)).catch(() => undefined);
      if (existing && existing.toLowerCase() === (await realpath(from.file)).toLowerCase()) throw new Error("That name is the original mission, which is never overwritten. Choose another name.");
      const refused = new Map<string, number>(), notes: string[] = [];
      let sessionId = "", calls = 0, learned = false, groups = 0;
      const run = async (tool: string, { quiet, ...args }: Record<string, any>): Promise<any> => {
        throwIfCancelled();
        if (Date.now() > stop) throw new Error(`Not finished in ${a.seconds} seconds (${from.groups.length} groups). Call again with more seconds.`);
        calls++;
        const entry = entries.get(`dcs_${tool}`);
        if (!entry) throw new Error(`This connection does not allow dcs_${tool}, which a rebuild needs`);
        let why: string;
        try {
          const parsed = await (entry.inputSchema as z.ZodType).safeParseAsync({ ...(sessionId && tool !== "learn_mission_types" ? { sessionId } : {}), ...args });
          if (parsed.success) {
            const reply = (await entry.run(parsed.data, ctx)) as { isError?: boolean; structuredContent?: any; content?: { text?: string }[] };
            if (!reply.isError) {
              if (/add_(group|static|farp)$/.test(tool) && ++groups % 25 === 0) await reportProgress(Math.min(groups, total - 1), total, `${groups} of ${from.groups.length} groups`);
              return reply.structuredContent ?? {};
            }
            why = String(reply.content?.[0]?.text);
          } else why = z.prettifyError(parsed.error);
        } catch (error) { why = (error as Error).message; }
        throwIfCancelled();
        why = why.replace(/\s+/g, " ");
        // The other group may simply not be there yet; the rebuild tries again.
        if (quiet && /no (group|unit) named/i.test(why)) return undefined;
        if (!learned && /Unknown (static|heliport) type/.test(why)) {
          learned = true;
          const folder = await mkdtemp(path.join(tmpdir(), "dcs-learn-")), pack = `rebuild-${createHash("sha256").update(from.file).digest("hex").slice(0, 8)}`;
          try {
            await copyFile(from.file, path.join(folder, "mission.miz"));
            await run("learn_mission_types", { folders: [folder], name: pack, overwrite: true });
          } finally { await rm(folder, { recursive: true, force: true }); }
          notes.push(`Learned the object types of this mission that the bundled list lacks (pack ${pack}; dcs_remove_learned_types takes it out again).`);
          return run(tool, args);
        }
        const line = `dcs_${tool}: ${a.examples ? why.slice(0, 300) : why.replace(/'[^']*'/g, "'…'").replace(/\d+(\.\d+)?/g, "#").slice(0, 230)}`;
        refused.set(line, (refused.get(line) ?? 0) + 1);
        return undefined;
      };
      try {
        sessionId = (await run("miz_new", { theatre: from.mission.theatre, startTime: from.mission.start_time }))?.sessionId ?? "";
        if (!sessionId) throw new Error(`The mission could not be started: ${[...refused.keys()].join("; ")}`);
        await asOneEdit(requireSession(sessionId), () => rebuild(from, run));
        const saved = await run("miz_save_as", { outPath: outName, overwrite: a.overwrite });
        if (!saved?.outPath) throw new Error(`The copy was not saved: ${[...refused.keys()].filter((line) => line.includes("save_as")).join("; ")}`);
        const copy = await loadMission(saved.outPath), { same, all, missed } = compareMissions(from, copy, a.examples);
        return result({ outPath: saved.outPath, samePercent: Math.round(contentShare({ same, all }) * 10) / 10, calls, refused: top(refused, a.details),
          different: top(Object.fromEntries(Object.entries(missed).filter(([what]) => a.details > 100 || !what.startsWith("bookkeeping"))), a.details), areas: { same, all }, notes: [...notes, "Not opened in the Mission Editor and not flown."] });
      } finally {
        const close = entries.get("dcs_miz_close");
        if (sessionId && close) await Promise.resolve(close.run({ sessionId }, ctx)).catch(() => undefined);
      }
    },
  );
}
