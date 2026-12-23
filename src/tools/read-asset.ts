/** Reading a file the client names, to embed it in a mission: only the kinds DCS uses, only regular local files, only up to the size limit. */
import { open } from "node:fs/promises";
import path from "node:path";
import { ARCHIVE_LIMITS } from "../constants.js";

const KINDS = { sound: [".ogg", ".wav"], picture: [".png", ".jpg", ".jpeg", ".bmp"], script: [".lua"] } as const;
export type AssetKind = keyof typeof KINDS;

export async function readAsset(file: string, kind: AssetKind): Promise<Buffer> {
  // \\server\share would send the user's Windows sign-in to that server; \\.\ and \\?\ are devices.
  if (/^[\\/]{2}/.test(file)) throw new Error("Network and device paths are not read; copy the file to this PC first");
  const allowed: readonly string[] = KINDS[kind];
  if (!allowed.includes(path.extname(file).toLowerCase())) throw new Error(`A ${kind} file must end in ${allowed.join(", ")}`);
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
