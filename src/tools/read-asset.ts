/** Reading a file the client names, to embed it in a mission: only the kinds DCS uses, only regular local files, only up to the size limit. */
import { open } from "node:fs/promises";
import path from "node:path";
import { ARCHIVE_LIMITS } from "../constants.js";
import { readZipEntry } from "../dcs/zip-entry.js";

const KINDS = { sound: [".ogg", ".wav"], picture: [".png", ".jpg", ".jpeg", ".bmp"], script: [".lua"] } as const;
export type AssetKind = keyof typeof KINDS;

/** A file inside a mission is named <mission>.miz::<file>. No other colon than the drive's, so there is one way to split it. */
const INSIDE = /^((?:[a-z]:)?[^:]+\.miz)::([^\\/:]+)$/i;
export const assetName = (file: string) => INSIDE.exec(file)?.[2] ?? path.basename(file);

/** Call before touching a path the client names. */
export function assertLocalPath(file: string): void {
  // \\server\share would send the user's Windows sign-in to that server; \\.\ and \\?\ are devices.
  if (/^[\\/]{2}/.test(file)) throw new Error("Network and device paths are not read; copy the file to this PC first");
  if (!path.isAbsolute(file)) throw new Error(`Give the full path of '${file}'`);
}

/** Without `kind` the caller checks what sort of file it is. */
export async function readAsset(file: string, kind?: AssetKind): Promise<Buffer> {
  assertLocalPath(file);
  const allowed: readonly string[] | undefined = kind && KINDS[kind];
  if (allowed && !allowed.includes(path.extname(file).toLowerCase())) throw new Error(`A ${kind} file must end in ${allowed.join(", ")}`);
  // The name comes from the mission, so one like ..\..\x.ogg must never be looked up on the disk instead.
  if (/\.miz::/i.test(file) && !INSIDE.test(file)) throw new Error("Not a valid file name inside a mission");
  const [, mission, name] = INSIDE.exec(file) ?? [];
  if (mission) {
    const bytes = readZipEntry(mission, `l10n/DEFAULT/${name}`);
    if (!bytes) throw new Error(`${path.basename(mission)} holds no file '${name}'`);
    return bytes;
  }
  const handle = await open(file, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("Not a regular file");
    if (info.size > ARCHIVE_LIMITS.maxEntryUncompressed) throw new Error(`The file is over the limit of ${ARCHIVE_LIMITS.maxEntryUncompressed} bytes`);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/** Refuses once the files of one call together pass the mission's own size limit. */
export function assetBudget(): (bytes: Buffer) => Buffer {
  let total = 0;
  return (bytes) => {
    total += bytes.byteLength;
    if (total > ARCHIVE_LIMITS.maxTotalUncompressed) throw new Error("These files together are over the mission size limit");
    return bytes;
  };
}
