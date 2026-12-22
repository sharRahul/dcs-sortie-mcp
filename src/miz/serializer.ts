/**
 * Serialize a raw Lua data table back to DCS mission Lua.
 *
 * The serializer is the ONLY component permitted to write mission data. It emits
 * deterministic output (numeric keys ascending, string keys sorted) so diffs are
 * stable, and preserves every field present in the table for lossless round-trips.
 */
import type { LuaTable, LuaValue } from "./lua.js";

const STRING_ESCAPES: Record<string, string> = {
  "\\": "\\\\",
  '"': '\\"',
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
  "\x07": "\\a",
  "\b": "\\b",
  "\f": "\\f",
  "\v": "\\v",
};

/** Backslash, double quote, C0 control characters, and DEL. */
const NEEDS_ESCAPE = /[\\"\x00-\x1f\x7f]/g;

/**
 * Quote a string as a Lua literal.
 *
 * Done in a single pass so escaping can never re-process its own output: chained
 * `String.replace` calls corrupt data because a later rule can rewrite a
 * backslash an earlier rule just emitted. Control characters without a named
 * escape become zero-padded `\ddd`, which stays unambiguous when the next
 * character is itself a digit.
 */
function quote(s: string): string {
  if (s.search(NEEDS_ESCAPE) < 0) return `"${s}"`;
  const escaped = s.replace(
    NEEDS_ESCAPE,
    (c) => STRING_ESCAPES[c] ?? `\\${c.charCodeAt(0).toString().padStart(3, "0")}`
  );
  return `"${escaped}"`;
}

/**
 * Quote a string as a Lua literal, for the compiled `mission.trig` code strings.
 *
 * Exported so the trigger compiler reuses this single escaping implementation
 * rather than growing a second, subtly different one.
 */
export function quoteLuaString(s: string): string {
  return quote(s);
}

const isNumericKey = (key: string) => {
  const first = key.charCodeAt(0);
  return first >= 48 && first <= 57 && /^\d+$/.test(key);
};

/** `["key"] = ` for the few hundred field names every group and unit repeats. */
const keyText = new Map<string, string>();
const KEY_CACHE_LIMIT = 4096;

function stringKey(key: string): string {
  let text = keyText.get(key);
  if (text === undefined) {
    text = `[${quote(key)}] = `;
    if (keyText.size < KEY_CACHE_LIMIT) keyText.set(key, text);
  }
  return text;
}

const TABS: string[] = [""];
const tabs = (depth: number) => (TABS[depth] ??= "\t".repeat(depth));

function serializeValue(value: LuaValue, indent: number): string {
  if (value === null) return "nil";
  switch (typeof value) {
    case "string":
      return quote(value);
    case "number":
      return Number.isFinite(value) ? String(value) : "0";
    case "boolean":
      return value ? "true" : "false";
    case "object":
      return serializeTable(value as LuaTable, indent);
    default:
      return "nil";
  }
}

/** Runs over the whole mission after every edit, so it appends to one string and formats each key once. */
function serializeTable(table: LuaTable, indent: number): string {
  const numeric: string[] = [];
  const strings: string[] = [];
  for (const key of Object.keys(table)) (isNumericKey(key) ? numeric : strings).push(key);
  if (!numeric.length && !strings.length) return "{}";
  // JavaScript already lists plain array indices in ascending order; only odd keys ("007", over 2^32) need sorting.
  if (numeric.some((key) => key.length > 9 || (key.length > 1 && key[0] === "0"))) numeric.sort((a, b) => Number(a) - Number(b));
  if (strings.length > 1) strings.sort();
  const pad = `\n${tabs(indent + 1)}`;
  let out = "{";
  for (const key of numeric) {
    const value = table[key];
    if (value !== undefined) out += `${pad}[${key}] = ${serializeValue(value, indent + 1)},`;
  }
  for (const key of strings) {
    const value = table[key];
    if (value !== undefined) out += pad + stringKey(key) + serializeValue(value, indent + 1) + ",";
  }
  return `${out}\n${tabs(indent)}}`;
}

/** Serialize a global assignment: `name = \n{ ... }` in DCS mission-file style. */
export function serializeLuaAssignment(name: string, table: LuaTable): string {
  return `${name} = \n${serializeTable(table, 0)}\n`;
}
