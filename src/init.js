// `ownshelf init`: writes a starter config and, for Jekyll sites, the
// library pages that display it.
import { readFile, writeFile, appendFile, readdir, mkdir, copyFile, access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_FILE } from "./config.js";

const TEMPLATES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "templates");

export const STARTER = {
  collections: [
    {
      id: "books",
      label: "Books",
      catalog: "openlibrary",
      format: "markdown",
      dir: "_books",
      body: "notes",
      subtitleField: "author",
      images: { dir: "assets/img/library/books" },
      fields: [
        { name: "title", from: "title" },
        { name: "author", from: "creator" },
        { name: "shelf", type: "select", options: ["currently-reading", "read"], default: "currently-reading" },
        { name: "started", type: "date", default: "today" },
        { name: "finished", type: "date" },
        { name: "rating", type: "rating", max: 5 },
        { name: "pages", type: "number", from: "pages" },
        { name: "published", from: "year" },
        { name: "isbn", from: "isbn" },
        { name: "cover", type: "image", from: "image" },
      ],
    },
    {
      id: "films",
      label: "Films",
      catalog: "tmdb",
      format: "json",
      file: "_data/films.json",
      subtitleField: "year",
      images: { dir: "assets/img/library/films" },
      fields: [
        { name: "title", from: "title" },
        { name: "year", label: "released", from: "year" },
        { name: "watched", type: "date", default: "today" },
        { name: "poster", type: "image", from: "image" },
        { name: "tmdb_id", type: "hidden", from: "id" },
      ],
    },
    {
      id: "games",
      label: "Games",
      catalog: "igdb",
      format: "json",
      file: "_data/games.json",
      subtitleField: "status",
      images: { dir: "assets/img/library/games" },
      fields: [
        { name: "title", from: "title" },
        { name: "description", type: "textarea" },
        { name: "status", type: "select", options: ["playing", "finished"], default: "playing" },
        { name: "started", type: "date", default: "today" },
        { name: "finished", type: "date" },
        { name: "cover", type: "image", from: "image" },
        { name: "milestones", type: "checklist" },
      ],
    },
  ],
};

// What Jekyll needs to turn _books/*.md into pages.
export const JEKYLL_CONFIG = `
# ownshelf: one page per book, at /library/reading/<book>/
collections:
  books:
    output: true
    permalink: /library/reading/:name/

defaults:
  - scope: { path: "", type: books }
    values: { layout: ownshelf-book }
`;

const exists = (p) => access(p).then(() => true, () => false);

export async function detectGenerator(root) {
  if (await exists(path.join(root, "_config.yml")) || await exists(path.join(root, "_config.yaml"))) return "jekyll";
  return null;
}

/**
 * Returns { config: {created, file}, templates: {added, skipped} | null,
 *           jekyllConfig: "patched" | "present" | "manual" | null }
 */
export async function init(root, { templates = null } = {}) {
  const result = { config: await writeConfig(root), templates: null, jekyllConfig: null };
  await ignoreEnv(root);
  if (templates === "jekyll") {
    result.templates = await copyTemplates(path.join(TEMPLATES, "jekyll"), root);
    result.jekyllConfig = await patchJekyllConfig(root);
  }
  return result;
}

async function writeConfig(root) {
  const file = path.join(root, CONFIG_FILE);
  if (await exists(file)) return { created: false, file };
  await writeFile(file, JSON.stringify(STARTER, null, 2) + "\n");
  return { created: true, file };
}

/** Make sure API keys in .env never get committed. */
async function ignoreEnv(root) {
  const ignore = path.join(root, ".gitignore");
  const current = await readFile(ignore, "utf8").catch(() => "");
  if (!current.split(/\r?\n/).some((l) => /^\/?\.env\s*$/.test(l.trim()))) {
    await appendFile(ignore, `${current && !current.endsWith("\n") ? "\n" : ""}.env\n`);
  }
}

/** Copy a template tree into the site, never overwriting anything. */
async function copyTemplates(from, root, rel = "", out = { added: [], skipped: [] }) {
  for (const entry of await readdir(path.join(from, rel), { withFileTypes: true })) {
    const relPath = path.join(rel, entry.name);
    if (entry.isDirectory()) {
      await copyTemplates(from, root, relPath, out);
      continue;
    }
    const dest = path.join(root, relPath);
    if (await exists(dest)) {
      out.skipped.push(relPath);
      continue;
    }
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(path.join(from, relPath), dest);
    out.added.push(relPath);
  }
  return out;
}

/** Add the books collection to _config.yml, but only when that can't clobber anything. */
async function patchJekyllConfig(root) {
  const file = path.join(root, "_config.yml");
  const text = await readFile(file, "utf8").catch(() => null);
  if (text === null) return "manual";
  if (/^collections:\s*(#.*)?$/m.test(text) && /^\s+books:\s*$/m.test(text)) return "present";
  if (/^(collections|defaults):/m.test(text)) return "manual";
  await appendFile(file, (text.endsWith("\n") ? "" : "\n") + JEKYLL_CONFIG);
  return "patched";
}
