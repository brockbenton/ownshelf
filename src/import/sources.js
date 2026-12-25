// Export files in, plain records out. The readers live in ../sources/; this
// keeps the synchronous form the importer started with.
import { detectSource, getSource } from "../sources/index.js";
import { ImportError } from "./errors.js";

export { ImportError };
export { isoDate } from "../sources/util.js";

/** buf: the file's bytes. Returns { source, kind, records } for the file sources that read synchronously. */
export function readExport(buf, { from, name = "" } = {}) {
  if (buf.length === 0) throw new ImportError("the file is empty");
  const source = from ? getSource(from) : detectSource(buf, name);
  const records = source.read(buf, name);
  if (typeof records?.then === "function") throw new ImportError(`${source.label} reads asynchronously; use readFileSource`);
  return { source: source.id, kind: source.kinds.length === 1 ? source.kinds[0] : "any", records };
}
