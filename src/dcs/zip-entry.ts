/** Read one member of a ZIP without loading the file: recorded flights can be hundreds of megabytes. */
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { ARCHIVE_LIMITS } from "../constants.js";

export function readZipEntry(file: string, name: string): Buffer | undefined {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const read = (offset: number, length: number) => {
      if (offset < 0 || length < 0 || length > ARCHIVE_LIMITS.maxEntryUncompressed || offset + length > size) throw new Error("Damaged archive");
      const bytes = Buffer.alloc(length);
      readSync(fd, bytes, 0, length, offset);
      return bytes;
    };
    // The end-of-archive record is 22 bytes plus a comment of at most 65535.
    const tailLength = Math.min(size, 65_557), tail = read(size - tailLength, tailLength), end = tail.lastIndexOf(Buffer.from("PK\x05\x06", "binary"));
    if (end < 0 || end + 22 > tail.length) return undefined;
    const list = read(tail.readUInt32LE(end + 16), tail.readUInt32LE(end + 12));
    for (let at = 0; at + 46 <= list.length; ) {
      const nameLength = list.readUInt16LE(at + 28);
      if (list.toString("utf8", at + 46, at + 46 + nameLength) === name) {
        const method = list.readUInt16LE(at + 10), packed = list.readUInt32LE(at + 20), start = list.readUInt32LE(at + 42), header = read(start, 30);
        const data = read(start + 30 + header.readUInt16LE(26) + header.readUInt16LE(28), packed);
        if (method === 0) return data;
        return method === 8 ? inflateRawSync(data, { maxOutputLength: ARCHIVE_LIMITS.maxEntryUncompressed }) : undefined;
      }
      at += 46 + nameLength + list.readUInt16LE(at + 30) + list.readUInt16LE(at + 32);
    }
    return undefined;
  } finally { closeSync(fd); }
}
