// Just enough of a ZIP reader for export archives (Letterboxd): stored and
// deflated entries, read through the central directory.
import { inflateRawSync, createInflateRaw } from "node:zlib";
import { Readable } from "node:stream";
import { ImportError } from "./errors.js";

// Letterboxd exports are a few MB; anything near this is a zip bomb.
const MAX_TOTAL = 200 * 1024 * 1024;
const damaged = () => new ImportError("the zip file is damaged");

/** Every file in the archive, still packed: { name, method, unpacked, data }. */
export function zipEntries(buf) {
  // The end-of-central-directory record sits in the last 64 KB.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ImportError("not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const fits = (at, len) => at >= 0 && len >= 0 && at + len <= buf.length;
  const out = [];
  for (let n = 0; n < count; n++) {
    if (!fits(p, 46) || buf.readUInt32LE(p) !== 0x02014b50) throw damaged();
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const unpacked = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    if (!fits(p + 46, nameLen)) throw damaged();
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;

    if (!fits(local, 30) || buf.readUInt32LE(local) !== 0x04034b50) throw damaged();
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (!fits(start, size)) throw damaged();
    out.push({ name, method, unpacked, data: buf.subarray(start, start + size) });
  }
  return out;
}

/** The names of the files in the archive, without unpacking any. */
export const zipNames = (buf) => zipEntries(buf).map((e) => e.name);

/** Returns Map(name -> Buffer) for every file in the archive, or those `want(name)` says yes to. */
export function readZip(buf, want = () => true) {
  const files = new Map();
  let total = 0;
  for (const { name, method, unpacked, data } of zipEntries(buf)) {
    if (!want(name)) continue;
    let out;
    if (method === 0) out = data;
    else if (method === 8) {
      const limit = Math.min(unpacked + 1024, MAX_TOTAL - total);
      if (limit <= 0) throw new ImportError("the zip file unpacks to more than 200 MB");
      try {
        out = inflateRawSync(data, { maxOutputLength: limit });
      } catch {
        throw damaged();
      }
    } else continue; // other compression methods are skipped
    total += out.length;
    if (total > MAX_TOTAL) throw new ImportError("the zip file unpacks to more than 200 MB");
    files.set(name, out);
  }
  return files;
}

/**
 * One entry's bytes, unpacked a piece at a time, for files too big to hold
 * whole (a Takeout watch history). An async iterable of Buffers.
 */
export function streamEntry(entry) {
  if (entry.method === 0) return Readable.from([entry.data]);
  if (entry.method !== 8) return Readable.from([]);
  return Readable.from([entry.data]).pipe(createInflateRaw());
}
