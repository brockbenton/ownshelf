// `ownshelf init`: writes a starter config and, for Jekyll sites, the
// library pages that display it.
import { readFile, writeFile, appendFile, readdir, mkdir, copyFile, access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_FILE } from "./config.js";

const TEMPLATES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "templates");

// The starter config for a Jekyll site. Other generators keep the same
// collections in their own folders (see PATHS).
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

// Where each generator wants content, data and static files.
const PATHS = {
  jekyll: { books: "_books", films: "_data/films.json", games: "_data/games.json", images: "assets/img/library", css: "assets/css/ownshelf.css" },
  hugo: { books: "content/library/reading", films: "data/films.json", games: "data/games.json", images: "static/img/library", url: "/img/library", css: "static/css/ownshelf.css" },
  astro: { books: "src/content/books", films: "src/data/films.json", games: "src/data/games.json", images: "public/img/library", url: "/img/library", css: "src/styles/ownshelf.css" },
};
export const GENERATORS = Object.keys(PATHS);

/** The starter config with a generator's folders. */
export function starter(generator = "jekyll") {
  const p = PATHS[generator] ?? PATHS.jekyll;
  const config = structuredClone(STARTER);
  for (const c of config.collections) {
    if (c.format === "markdown") c.dir = p[c.id];
    else c.file = p[c.id];
    c.images = { dir: `${p.images}/${c.id}`, ...(p.url && { url: `${p.url}/${c.id}` }) };
    // Hugo reads `published` as the page's publish date
    if (generator === "hugo") for (const f of c.fields) if (f.name === "published") Object.assign(f, { name: "year", label: "published" });
  }
  return config;
}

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

const MARKERS = {
  astro: ["astro.config.mjs", "astro.config.ts", "astro.config.js", "astro.config.mts"],
  hugo: ["hugo.toml", "hugo.yaml", "hugo.json", "config.toml"],
  jekyll: ["_config.yml", "_config.yaml"],
};

export async function detectGenerator(root) {
  for (const [name, files] of Object.entries(MARKERS)) {
    for (const f of files) if (await exists(path.join(root, f))) return name;
  }
  return null;
}

/**
 * generator: which folders to use ("jekyll", "hugo", "astro"); templates:
 * copy that generator's library pages too.
 * Returns { config: {created, file}, templates: {added, skipped} | null,
 *           siteConfig: "patched" | "present" | "manual" | null }
 */
export async function init(root, { generator = "jekyll", templates = false } = {}) {
  const result = { config: await writeConfig(root, generator), templates: null, siteConfig: null };
  await ignoreEnv(root);
  if (templates) {
    result.templates = await copyTemplates(path.join(TEMPLATES, generator), root);
    const css = path.join(root, PATHS[generator].css);
    if (await exists(css)) result.templates.skipped.push(PATHS[generator].css);
    else {
      await mkdir(path.dirname(css), { recursive: true });
      await copyFile(path.join(TEMPLATES, "ownshelf.css"), css);
      result.templates.added.push(PATHS[generator].css);
    }
    if (generator === "jekyll") result.siteConfig = await patchJekyllConfig(root);
    // Astro's content.config.ts is a template file; if one existed, it was skipped
    if (generator === "astro" && result.templates.skipped.includes(path.join("src", "content.config.ts"))) result.siteConfig = "manual";
  }
  return result;
}

// For an Astro site that already has a content.config.ts.
export const ASTRO_CONFIG = `
import { glob } from "astro/loaders";
// ownshelf: your books, one markdown file each
const books = defineCollection({
  loader: glob({ pattern: "**/*.md", base: "./src/content/books" }),
});
// ...and add \`books\` to \`export const collections\`
`;

async function writeConfig(root, generator) {
  const file = path.join(root, CONFIG_FILE);
  if (await exists(file)) return { created: false, file };
  await writeFile(file, JSON.stringify(starter(generator), null, 2) + "\n");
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
