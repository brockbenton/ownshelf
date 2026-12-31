// Every file ownshelf writes or removes in a site, so publishing commits
// exactly those and never someone's other work in the same folders.
import path from "node:path";

export const written = new Set();

/** Record that ownshelf wrote (or deleted) this file. */
export function wrote(file) {
  written.add(path.resolve(file));
}

/** Take the recorded files under `root`, as paths relative to it. */
export function takeWritten(root) {
  const out = [];
  for (const file of written) {
    const rel = path.relative(root, file);
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      written.delete(file);
      out.push(rel.split(path.sep).join("/"));
    }
  }
  return out;
}
