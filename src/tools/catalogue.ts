import type { CallToolResult, JSONRPCMessage, McpServer, RegisteredTool } from "@modelcontextprotocol/server";
import { z } from "zod";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { buildResult, errorResult } from "./format.js";
import { packagePath } from "../paths.js";
import { publishInput, publishOutput, schemaAt } from "./published-schema.js";
import { searchTools } from "./search.js";
import { toolsetOf, toolsets } from "./toolsets.js";
import { runInRequest } from "../request.js";

/** The mission-production guides, served through this tool as well as resources: some clients never let the model read a resource. */
const GUIDES = { archetypes: "mission-archetypes.md", checklist: "mission-content.md", "real-missions": "real-missions.md" } as const;

/**
 * guide=scenario: the shipped example specifications for dcs_scenario_validate/generate. No topic = the examples
 * README (what each one is, how to use them) plus the file list; topic = the full JSON of the example whose file
 * name or "name" field matches every word. Found live: a model read the plugin's source to learn the spec shape.
 */
export async function readScenarioGuide(topic = ""): Promise<{ guide: string; topic?: string; sections: string[]; text: string }> {
  const dir = packagePath("examples", "scenarios");
  const files = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort();
  const words = topic.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) {
    const readme = await readFile(path.join(dir, "README.md"), "utf8");
    return {
      guide: "scenario",
      sections: files,
      text: `${readme}\n\nFull example specifications: dcs_tool_catalogue guide=scenario topic=<file or mission name>. Files: ${files.join(", ")}`,
    };
  }
  for (const f of files) {
    const text = await readFile(path.join(dir, f), "utf8");
    let name = "";
    try {
      name = String((JSON.parse(text) as { name?: unknown }).name ?? "");
    } catch {
      /* listed by file name only */
    }
    if (words.every((w) => `${f} ${name}`.toLowerCase().includes(w))) return { guide: "scenario", topic, sections: files, text };
  }
  throw new Error(`No scenario example matches '${topic}'. Files: ${files.join(", ")}`);
}

/** One guide, or the `### ` section of it that best matches every word of `topic` (heading first, then body). */
export async function readGuide(
  guide: keyof typeof GUIDES | "scenario",
  topic = "",
): Promise<{ guide: string; topic?: string; sections: string[]; text: string }> {
  if (guide === "scenario") return readScenarioGuide(topic);
  const text = await readFile(packagePath("skills", "dcs-mission-production", "references", GUIDES[guide]), "utf8");
  const lines = (x: string) => x.split(/\r?\n/);
  const parts = text.split(/\r?\n(?=### )/);
  const sections = parts.slice(1).map((x) => lines(x)[0].replace(/^###\s*/, ""));
  const words = topic.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return { guide, sections, text };
  const hit = parts.slice(1).filter((x) => words.every((w) => x.toLowerCase().includes(w)));
  const best = hit.find((x) => words.every((w) => lines(x)[0].toLowerCase().includes(w))) ?? hit[0];
  if (!best) throw new Error(`No ${guide} section matches '${topic}'. Sections: ${sections.join("; ")}`);
  return { guide, topic, sections, text: best.trim() };
}

const ACRONYMS: Record<string, string> = { miz: "mission", farp: "FARP", iads: "IADS", dcs: "DCS", ai: "AI" };
/** 'dcs_miz_add_farp' -> 'Add FARP', for tools registered without a title. */
export function titleFor(name: string): string {
  const words = name
    .replace(/^dcs_(miz_)?/, "")
    .split("_")
    .map((word) => ACRONYMS[word] ?? word)
    .join(" ");
  return words[0].toUpperCase() + words.slice(1);
}

export interface CatalogueEntry {
  name: string;
  description: string;
  title: string;
  toolset?: string;
  inputSchema?: unknown;
  annotations?: Record<string, unknown>;
  /** The registration, which knows whether the client is shown this tool. */
  tool: RegisteredTool;
  /** Shown to the client from the start, so the person may have allowed or blocked it by name. */
  listedAtStart: boolean;
  /** The handler as registered: (args, ctx), or (ctx) without an inputSchema. */
  run: (...args: unknown[]) => unknown;
}
type ToolConfig = {
  title?: string;
  description: string;
  inputSchema?: z.ZodType;
  outputSchema?: z.ZodType;
  annotations?: Record<string, unknown>;
};

/**
 * Wrap registerTool so every tool is recorded, titled, published through published-schema.ts, and
 * answers a thrown error as an error result: handlers just throw. Call before the first registration.
 * `expandable`: tools outside `selected` start hidden but can still be found, turned on and called. A tool in
 * no toolset is one the user switched on (raw Lua), so it is never hidden that way.
 */
export function captureCatalogue(server: McpServer, selected?: Set<string>, expandable = false) {
  const entries = new Map<string, CatalogueEntry>(),
    known = new Set<string>(),
    sets = toolsetOf();
  const register = server.registerTool.bind(server) as unknown as (name: string, config: unknown, callback: unknown) => RegisteredTool;
  server.registerTool = ((name: string, config: ToolConfig, callback: (...args: unknown[]) => unknown) => {
    if (known.has(name)) throw new Error(`Duplicate MCP tool '${name}'`);
    known.add(name);
    const title = config.title ?? titleFor(name),
      { inputSchema, outputSchema } = config;
    // Clients assume destructive when the hint is missing, even on a read.
    const annotations = config.annotations?.readOnlyHint ? { destructiveHint: false, ...config.annotations } : config.annotations;
    const tool = register(
      name,
      {
        ...config,
        title,
        annotations,
        ...(inputSchema ? { inputSchema: publishInput(name, inputSchema) } : {}),
        ...(outputSchema ? { outputSchema: publishOutput(outputSchema) } : {}),
      },
      async (...args: unknown[]) => {
        try {
          return await runInRequest(args.at(-1), () => callback(...args));
        } catch (err) {
          return errorResult(err);
        }
      },
    );
    const hidden = selected && !selected.has(name) && !(expandable && !sets.has(name));
    if (hidden) tool.disable();
    if (!hidden || expandable) entries.set(name, { ...config, name, title, annotations, toolset: sets.get(name), tool, listedAtStart: !hidden, run: callback });
    return tool;
  }) as unknown as typeof server.registerTool;
  /** A client that already knows a hidden tool may simply call it: turn it on first. */
  const beforeCall = (message: JSONRPCMessage) => {
    if (!expandable || !("method" in message) || message.method !== "tools/call") return;
    const tool = entries.get(String(message.params?.name))?.tool;
    if (tool && !tool.enabled) tool.enable();
  };
  return { entries, known, beforeCall };
}

/** A page of a guide, cut at a line end so nothing is lost: read on from nextOffset. */
function page(text: string, offset: number) {
  if (offset >= text.length && offset > 0) throw new Error(`offset ${offset} is past the end (${text.length} characters)`);
  let end = Math.min(text.length, offset + GUIDE_PAGE);
  if (end < text.length) end = text.lastIndexOf("\n", end) > offset ? text.lastIndexOf("\n", end) + 1 : end;
  return { text: text.slice(offset, end), nextOffset: end < text.length ? end : null };
}
const GUIDE_PAGE = 20_000;

/** Turn on hidden toolsets. Returns the tools that were not listed before. */
function enableToolsets(entries: Map<string, CatalogueEntry>, ids: string[]): string[] {
  const sets = toolsets();
  const unknown = ids.filter((id) => !sets.has(id));
  if (unknown.length) throw new Error(`Unknown toolset: ${unknown.join(", ")}. Use: ${[...sets.keys()].join(", ")}`);
  const added = ids.flatMap((id) => sets.get(id)!).filter((name) => entries.get(name)?.tool.enabled === false);
  for (const name of new Set(added)) entries.get(name)!.tool.enable();
  return [...new Set(added)];
}

export function registerCatalogueTool(server: McpServer, entries: Map<string, CatalogueEntry>) {
  server.registerTool(
    "dcs_tool_catalogue",
    {
      title: "Find DCS Sortie MCP tools",
      description:
        "Find the right tool from plain words (query), or read a guide. Search results are ranked, name each tool's toolset and are paged with nextOffset. guide=archetypes: mission-type recipes (deep interdiction, Fulda Gap, emergency CAS, SEAD, scramble, fleet defense, CAP, escort, convoy/SCUD hunt, helicopter ops, strike package, historical, night). guide=checklist: mission build order and toolsets; topic=<toolset id> (terrain-placement, mission-scripting, voice-comms, ...) for when to use one, its calling order and tools. guide=real-missions: how real missions are built, how to learn from one, and mistakes to avoid. guide=scenario: example specifications; topic=<name> for one full JSON to copy and edit. guide=schema: the complete argument schema of a tool that is listed in outline; topic=<tool>.<argument>.<field>. enable=[<toolset id>]: turn on toolsets when only the core tools are listed (a search result with listed=false needs this first; if it still cannot be called, use dcs_run_tool).",
      inputSchema: z
        .object({
          guide: z.enum(["archetypes", "checklist", "real-missions", "scenario", "schema"]).optional(),
          topic: z.string().max(200).default(""),
          query: z.string().max(200).default(""),
          enable: z.array(z.string().max(60)).min(1).max(30).optional(),
          offset: z.number().int().nonnegative().default(0),
          limit: z.number().int().min(1).max(50).default(20),
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ guide, topic, query, enable, offset, limit }) => {
      if (enable) {
        const enabled = enableToolsets(entries, enable);
        const text = enabled.length
          ? `Turned on ${enabled.length} tools: ${enabled.join(", ")}. If this app does not show them, call them through dcs_run_tool; arguments: dcs_tool_catalogue guide=schema topic=<tool>.`
          : "Nothing to turn on: every tool of these toolsets this connection allows is already listed.";
        return buildResult(text, { enabled, note: text });
      }
      if (guide) {
        if (guide === "schema") {
          const found = schemaAt(topic, new Map([...entries].map(([name, entry]) => [name, entry.inputSchema])));
          return buildResult(JSON.stringify(found.schema), { guide, topic, sections: found.sections, schema: found.schema });
        }
        const g = await readGuide(guide, topic),
          part = page(g.text, offset);
        const more = part.nextOffset === null ? "" : `\n\n[Continues: call again with offset=${part.nextOffset}]`;
        return buildResult(part.text + more, { ...g, ...part, totalCharacters: g.text.length });
      }
      const matches = searchTools([...entries.values()], query);
      const data = {
        total: matches.length,
        offset,
        nextOffset: offset + limit < matches.length ? offset + limit : null,
        ...(matches.length ? {} : { hint: "No tool matches. Use other words, or list the toolsets with guide=checklist." }),
        tools: matches
          .slice(offset, offset + limit)
          .map((e) => ({
            name: e.name,
            title: e.title,
            toolset: e.toolset,
            description: e.description.split("\n")[0].slice(0, 500),
            annotations: e.annotations ?? {},
            ...(e.tool.enabled ? {} : { listed: false }),
          })),
      };
      return buildResult(JSON.stringify(data), data);
    },
  );

  server.registerTool(
    "dcs_run_tool",
    {
      title: "Run an unlisted tool",
      description:
        "Run any tool of this server by name, for apps that do not show tools turned on during a chat. For a tool that is listed, call it directly: the app then shows what it does.\n\n" +
        "Find the name with dcs_tool_catalogue query=<words> and its arguments with dcs_tool_catalogue guide=schema topic=<tool>. The arguments are checked exactly as in a direct call, and the answer is that tool's own. Tools this connection was not given stay unavailable.\n\n" +
        "Args: name, arguments? (object)",
      inputSchema: z
        .object({
          name: z.string().max(64).describe("Tool name, e.g. dcs_terrain_roads"),
          arguments: z.record(z.string(), z.unknown()).default({}).describe("The tool's own arguments"),
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async ({ name, arguments: args }, ctx) => {
      const entry = entries.get(name);
      if (!entry || name === "dcs_run_tool") throw new Error(`No tool '${name}' to run. Find one with dcs_tool_catalogue query=<words>.`);
      // Going through here would sidestep the person's choice to allow or block that tool in their app. Covers raw Lua too.
      if (entry.listedAtStart) throw new Error(`${name} is already in the tool list: call it directly.`);
      if (!entry.inputSchema) return (await entry.run(ctx)) as CallToolResult;
      const parsed = await (entry.inputSchema as z.ZodType).safeParseAsync(args);
      if (!parsed.success) throw new Error(`Invalid arguments for ${name}: ${z.prettifyError(parsed.error)}`);
      return (await entry.run(parsed.data, ctx)) as CallToolResult;
    },
  );
}
