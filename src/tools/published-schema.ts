/**
 * The JSON Schema clients see for a tool, kept apart from the Zod schema that validates.
 *
 * Every schema sits in the client's context for the whole conversation, so the public form is
 * smaller and better described than the raw conversion: arguments get their documentation from
 * param-docs.ts, meaningless bounds go, and the few very large arguments are shown in outline
 * with a pointer to the full schema (dcs_tool_catalogue guide=schema). Validation is untouched:
 * the server still checks every call against the complete Zod schema.
 */
import { z } from "zod";
import type { StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { describeParam } from "./param-docs.js";

export type JsonSchema = { [key: string]: unknown; type?: string; description?: string; properties?: Record<string, JsonSchema>; items?: JsonSchema };

/** Tool arguments published in outline. */
const OUTLINED: Record<string, string | string[]> = {
  dcs_miz_add_trigger: ["conditions", "actions"],
  dcs_miz_add_group: ["units", "route", "storedTasks"],
  dcs_scenario_validate: "specification",
  dcs_scenario_generate: "specification",
  dcs_production_generate: "specification",
  dcs_campaign_generate: "campaign",
  dcs_miz_direct_mission: "director",
  dcs_miz_replace_trigger: "trigger",
  dcs_miz_add_goal: "goal",
  dcs_miz_modify_goal: "change",
  dcs_miz_add_counter: "conditions",
  dcs_miz_add_unit_activation: "conditions",
};
/** Inside an outline, a part whose schema is longer than this is replaced by a pointer. */
const OUTLINE_PART = 500;
/** Longest schema one guide=schema answer returns whole. */
export const SCHEMA_PAGE = 20_000;

const size = (schema: unknown) => JSON.stringify(schema).length;
const UNIONS = ["anyOf", "oneOf", "allOf"] as const;

/** Drop bounds that only restate "is a safe integer"; keep everything that constrains a value. */
function clean(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(clean);
  if (!schema || typeof schema !== "object") return schema;
  return Object.fromEntries(
    Object.entries(schema)
      .filter(([key, value]) => !((key === "maximum" || key === "minimum") && Math.abs(value as number) === Number.MAX_SAFE_INTEGER))
      .map(([key, value]) => [key, clean(value)])
  );
}

function convert(schema: z.ZodType, io: "input" | "output"): JsonSchema {
  const { $schema: _dialect, ...json } = z.toJSONSchema(schema, { io, target: "draft-2020-12" });
  return clean(json) as JsonSchema;
}

/** `schema` with every large part replaced by its type and where to read it. */
function outline(schema: JsonSchema, topic: string, limit = OUTLINE_PART): JsonSchema {
  const target = schema.items?.properties ? schema.items : schema;
  // A list whose entries are one of many shapes, such as trigger conditions: the pointer is all that fits.
  if (!target.properties) {
    if (size(schema) <= limit) return schema;
    return { type: schema.type, description: `${schema.description ? `${schema.description}. ` : ""}Kinds: see dcs_miz_add_trigger. Full schema: guide=schema topic=${topic}` };
  }
  const properties = Object.fromEntries(
    Object.entries(target.properties).map(([key, part]) => {
      if (size(part) <= limit) return [key, part];
      const pointer: JsonSchema = {
        ...(part.type ? { type: part.type } : {}),
        description: `${part.description ? `${part.description}. ` : ""}Full schema: guide=schema topic=${topic}.${key}`,
      };
      return [key, pointer];
    })
  );
  const slim = { ...target, properties };
  return target === schema ? slim : { ...schema, items: slim };
}

function describeAll(tool: string, schema: JsonSchema): JsonSchema {
  if (!schema.properties) return schema;
  const properties = Object.fromEntries(
    Object.entries(schema.properties).map(([key, part]) => {
      const description = part.description ?? describeParam(tool, key);
      return [key, description ? { ...part, description } : part];
    })
  );
  return { ...schema, properties };
}

/** The complete, documented input schema of a tool: what guide=schema serves. */
export function fullInputSchema(tool: string, schema: z.ZodType): JsonSchema {
  return describeAll(tool, convert(schema, "input"));
}

/** The input schema as listed to clients. */
export function listedInputSchema(tool: string, schema: z.ZodType): JsonSchema {
  const full = fullInputSchema(tool, schema);
  const properties = { ...full.properties };
  for (const key of [OUTLINED[tool] ?? []].flat()) if (properties[key]) properties[key] = outline(properties[key], `${tool}.${key}`);
  return { ...full, properties };
}

/** `schema` for validation, publishing `json()` instead of the raw conversion. Conversions are cached. */
function publish<T extends z.ZodType>(schema: T, io: "input" | "output", json: () => JsonSchema): StandardSchemaWithJSON {
  const standard = schema["~standard"];
  let cached: JsonSchema | undefined;
  return {
    "~standard": {
      ...standard,
      jsonSchema: { input: () => (cached ??= json()), output: () => (cached ??= json()), [io]: () => (cached ??= json()) },
    },
  } as unknown as StandardSchemaWithJSON;
}

export const publishInput = (tool: string, schema: z.ZodType) => publish(schema, "input", () => listedInputSchema(tool, schema));
export const publishOutput = (schema: z.ZodType) => publish(schema, "output", () => convert(schema, "output"));

/** One step down a schema: a property, looking through arrays and union variants. */
function child(schema: JsonSchema, key: string): JsonSchema | undefined {
  const own = schema.properties?.[key];
  if (own) return own;
  if (schema.items) return child(schema.items, key);
  const hits = UNIONS.flatMap((union) => (Array.isArray(schema[union]) ? (schema[union] as JsonSchema[]) : [])).flatMap((variant) => child(variant, key) ?? []);
  return hits.length > 1 ? { anyOf: hits } : (hits[0] as JsonSchema | undefined);
}

function keys(schema: JsonSchema): string[] {
  if (schema.items) return keys(schema.items);
  const variants = UNIONS.flatMap((union) => (Array.isArray(schema[union]) ? (schema[union] as JsonSchema[]) : []));
  return [...new Set([...Object.keys(schema.properties ?? {}), ...variants.flatMap(keys)])];
}

/** guide=schema: the schema at `tool.argument.field`, outlined one level when it is too long for one answer. */
export function schemaAt(topic: string, schemas: Map<string, unknown>): { schema: JsonSchema; sections: string[] } {
  const [tool, ...path] = topic.trim().split(".").filter(Boolean);
  const source = tool ? schemas.get(tool) : undefined;
  if (!source) throw new Error(`guide=schema needs topic=<tool name>[.<argument>[.<field>]]; '${topic}' names no available tool. Find one with query=<words>.`);
  let schema = fullInputSchema(tool, source as z.ZodType);
  for (const [depth, key] of path.entries()) {
    const next = child(schema, key);
    if (!next) throw new Error(`'${[tool, ...path.slice(0, depth)].join(".")}' has no field '${key}'. Fields: ${keys(schema).join(", ") || "none"}`);
    schema = next;
  }
  const at = [tool, ...path].join(".");
  return { schema: size(schema) > SCHEMA_PAGE ? outline(schema, at) : schema, sections: keys(schema).map((key) => `${at}.${key}`) };
}
