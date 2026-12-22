import type { McpServer, RegisteredTool } from "@modelcontextprotocol/server";
import { z } from "zod";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { buildResult, errorResult } from "./format.js";
import { packagePath } from "../paths.js";
import { publishInput, publishOutput, schemaAt } from "./published-schema.js";
import { searchTools } from "./search.js";
import { toolsetOf } from "./toolsets.js";

/** The mission-production guides, served through this tool as well as resources: some clients never let the model read a resource. */
const GUIDES = { archetypes: "mission-archetypes.md", checklist: "mission-content.md" } as const;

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
 */
export function captureCatalogue(server: McpServer, selected?: Set<string>) {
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
          return await callback(...args);
        } catch (err) {
          return errorResult(err);
        }
      },
    );
    if (selected && !selected.has(name)) tool.disable();
    else entries.set(name, { ...config, name, title, annotations, toolset: sets.get(name) });
    return tool;
  }) as unknown as typeof server.registerTool;
  return { entries, known };
}

/** A page of a guide, cut at a line end so nothing is lost: read on from nextOffset. */
function page(text: string, offset: number) {
  if (offset >= text.length && offset > 0) throw new Error(`offset ${offset} is past the end (${text.length} characters)`);
  let end = Math.min(text.length, offset + GUIDE_PAGE);
  if (end < text.length) end = text.lastIndexOf("\n", end) > offset ? text.lastIndexOf("\n", end) + 1 : end;
  return { text: text.slice(offset, end), nextOffset: end < text.length ? end : null };
}
const GUIDE_PAGE = 20_000;

export function registerCatalogueTool(server: McpServer, entries: Map<string, CatalogueEntry>) {
  server.registerTool(
    "dcs_tool_catalogue",
    {
      title: "Find DCS Sortie MCP tools",
      description:
        "Find the right tool from plain words (query), or read a guide. Search results are ranked, name each tool's toolset and are paged with nextOffset. guide=archetypes: mission-type recipes (deep interdiction, Fulda Gap, emergency CAS, SEAD, scramble, fleet defense, CAP, escort, convoy/SCUD hunt, helicopter ops, strike package, historical, night). guide=checklist: mission build order and toolsets; topic=<toolset id> (terrain-placement, mission-scripting, voice-comms, ...) for when to use one, its calling order and tools. guide=scenario: example specifications; topic=<name> for one full JSON to copy and edit. guide=schema: the complete argument schema of a tool that is listed in outline; topic=<tool>.<argument>.<field>.",
      inputSchema: z
        .object({
          guide: z.enum(["archetypes", "checklist", "scenario", "schema"]).optional(),
          topic: z.string().max(200).default(""),
          query: z.string().max(200).default(""),
          offset: z.number().int().nonnegative().default(0),
          limit: z.number().int().min(1).max(50).default(20),
        })
        .strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ guide, topic, query, offset, limit }) => {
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
          })),
      };
      return buildResult(JSON.stringify(data), data);
    },
  );
}
