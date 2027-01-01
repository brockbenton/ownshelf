// Bookmarklets the admin hands out: each is a readable file in
// ui/bookmarklets/, one function expression called with the page's window,
// turned here into a `javascript:` link you drag to your bookmarks bar.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "ui", "bookmarklets");

/** The code without its whole-line comments, blank lines and indentation. */
export function compact(code) {
  return code.split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("//") && !/^\/\*.*\*\/$/.test(l))
    .join("\n");
}

/** A `javascript:` link that runs ui/bookmarklets/<name>.js on the page it's clicked on. */
export async function bookmarklet(name) {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`no bookmarklet "${name}"`);
  const code = compact(await readFile(path.join(DIR, `${name}.js`), "utf8"));
  return `javascript:${encodeURIComponent(`(${code})(window);void 0`)}`;
}
