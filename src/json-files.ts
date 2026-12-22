/** Listing the user's own data folders (packs, templates, donors). */
import { readdirSync } from "node:fs";

/** Names of the .json files in a folder; a missing or unreadable folder simply has none. */
export function jsonFiles(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
}
