/** Shared response formatting helpers for tools. */
import { z } from "zod";
import { CHARACTER_LIMIT } from "../constants.js";

export enum ResponseFormat {
  MARKDOWN = "markdown",
  JSON = "json",
}

export const responseFormatField = z
  .nativeEnum(ResponseFormat)
  .default(ResponseFormat.MARKDOWN)
  .describe("Output format: 'markdown' for human-readable or 'json' for machine-readable");

export type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

/** Validation report shape, shared by dcs_miz_validate and dcs_miz_save_as. */
export const validationIssueSchema = z.object({
  severity: z.enum(["error", "warning"]),
  code: z.string(),
  message: z.string(),
  location: z.string().optional(),
});

export const validationReportSchema = z.object({
  ok: z.boolean(),
  errors: z.array(validationIssueSchema),
  warnings: z.array(validationIssueSchema),
});

/** Things to know or do that the data alone does not say. */
export const notesField = z.array(z.string()).optional();

export const weatherSchema = z.object({
  temperatureCelsius: z.number().optional(),
  qnhMmHg: z.number().optional(),
  cloudsBase: z.number().optional(),
  windGroundSpeed: z.number().optional(),
  windGroundDir: z.number().optional(),
  turbulence: z.number().optional(),
});

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

type Found = { list: Json[]; path: string; size: number };

/** The JSON length of `value` and the longest list inside it, measured in one pass from the leaves up. */
function measure(value: Json, path = ""): { size: number; largest?: Found } {
  if (!value || typeof value !== "object") return { size: JSON.stringify(value).length };
  const isArray = Array.isArray(value);
  const entries = Object.entries(value);
  let size = 2 + Math.max(0, entries.length - 1); // brackets and commas
  let inner: Found | undefined;
  for (const [key, child] of entries) {
    const found = measure(child, isArray ? `${path}[${key}]` : path ? `${path}.${key}` : key);
    size += found.size + (isArray ? 0 : JSON.stringify(key).length + 1);
    if (found.largest && (!inner || found.largest.size > inner.size)) inner = found.largest;
  }
  const own = isArray && value.length > 1 ? { list: value, path: path || "(root)", size } : undefined;
  // Prefer the inner list only when it holds most of the bulk: shortening the outer one loses whole records.
  return { size, largest: own && inner && inner.size > own.size / 2 ? inner : own ?? inner };
}

/**
 * Shorten JSON text to `limit` by dropping list entries, never by cutting it mid-value, and say
 * what was dropped in `_shortened`. Text that is still too long without its lists is returned
 * whole: broken JSON is worse than long JSON.
 */
function shortenJson(value: Json, limit: number): string {
  const whole = JSON.stringify(value);
  if (whole.length <= limit) return whole;
  const totals = new Map<Json[], { path: string; total: number }>();
  const wrap = (): string => {
    const lists = [...totals].map(([list, { path, total }]) => ({ path, shown: list.length, total }));
    const note = { note: "Lists were shortened to fit. structuredContent has everything; otherwise page or filter the call.", lists };
    return JSON.stringify(Array.isArray(value) || !value || typeof value !== "object" ? { items: value, _shortened: note } : { ...value, _shortened: note });
  };
  for (let text = wrap(); ; text = wrap()) {
    if (text.length <= limit) return text;
    const found = measure(value).largest;
    if (!found) return text;
    if (!totals.has(found.list)) totals.set(found.list, { path: found.path, total: found.list.length });
    // Aim straight for the target size, but always make progress.
    const excess = text.length - limit;
    const keep = Math.floor(found.list.length * Math.max(0, 1 - excess / found.size));
    found.list.length = Math.max(1, Math.min(found.list.length - 1, keep));
  }
}

/** Fit text into one response: whole list entries for JSON, whole lines for anything else. */
export function fitText(text: string, limit = CHARACTER_LIMIT): string {
  if (text.length <= limit) return text;
  if (/^\s*[[{]/.test(text)) {
    try {
      return shortenJson(JSON.parse(text) as Json, limit);
    } catch {
      /* not JSON after all */
    }
  }
  const end = text.lastIndexOf("\n", limit);
  const kept = text.slice(0, end > 0 ? end : limit);
  return `${kept}\n\n[Shortened: ${text.length - kept.length} more characters. Filter or page the call to see the rest.]`;
}

/**
 * Build a tool result: text that fits one response, plus the complete structured data. Claude Code gives the
 * model ONLY the structured data when there is any, so nothing the model needs may be in the text alone.
 */
export function buildResult(text: string, structured?: Record<string, unknown>): ToolResult {
  return {
    content: [{ type: "text", text: fitText(text) }],
    ...(structured ? { structuredContent: structured } : {}),
  };
}

/** Build an error result with an actionable message. */
export function errorResult(err: unknown): ToolResult {
  const message = err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

/** Render text or JSON based on requested format. */
export function render(
  format: ResponseFormat,
  markdown: () => string,
  structured: Record<string, unknown>
): ToolResult {
  const text = format === ResponseFormat.JSON ? JSON.stringify(structured, null, 2) : markdown();
  return buildResult(text, structured);
}
