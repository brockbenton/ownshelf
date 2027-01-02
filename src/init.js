// `ownshelf init`: writes a starter config and, optionally, the library
// pages that display it for Jekyll, Hugo, Astro or Eleventy.
import { readFile, writeFile, appendFile, readdir, mkdir, copyFile, access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_FILE, ConfigError, normalize } from "./config.js";
import { writeAtomic } from "./store.js";
import { compare, beside, tidyPath, addCollections, fillGap } from "./upgrade.js";

const TEMPLATES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "templates");

// The starter collections, with Jekyll's folders. Other generators keep the
// same collections in their own folders (see LAYOUTS).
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
        { name: "shelf", type: "select", options: ["currently-reading", "read", "to-read"], default: "currently-reading" },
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
        { name: "rating", type: "rating", max: 5 },
        { name: "poster", type: "image", from: "image" },
        { name: "tmdb_id", type: "hidden", from: "id" },
      ],
    },
    {
      id: "tv",
      label: "TV",
      catalog: "tmdb-tv",
      format: "json",
      file: "_data/tv.json",
      subtitleField: "status",
      images: { dir: "assets/img/library/tv" },
      fields: [
        { name: "title", from: "title" },
        { name: "year", label: "first aired", from: "year" },
        { name: "status", type: "select", options: ["watching", "finished"], default: "watching" },
        { name: "started", type: "date", default: "today" },
        { name: "finished", type: "date" },
        { name: "rating", type: "rating", max: 5 },
        { name: "poster", type: "image", from: "image" },
        { name: "tmdb_id", type: "hidden", from: "id" },
      ],
    },
    {
      id: "albums",
      label: "Albums",
      catalog: "musicbrainz",
      format: "json",
      file: "_data/albums.json",
      subtitleField: "artist",
      images: { dir: "assets/img/library/albums" },
      fields: [
        { name: "title", from: "title" },
        { name: "artist", from: "creator" },
        { name: "year", label: "released", from: "year" },
        { name: "listened", type: "date", default: "today" },
        { name: "rating", type: "rating", max: 5 },
        { name: "cover", type: "image", from: "image" },
        { name: "musicbrainz_id", type: "hidden", from: "id" },
      ],
    },
    {
      id: "podcasts",
      label: "Podcasts",
      catalog: "applepodcasts",
      format: "json",
      file: "_data/podcasts.json",
      subtitleField: "host",
      images: { dir: "assets/img/library/podcasts" },
      fields: [
        { name: "title", from: "title" },
        { name: "host", from: "creator" },
        { name: "started", label: "listening since", type: "date", default: "today" },
        { name: "rating", type: "rating", max: 5 },
        { name: "cover", type: "image", from: "image" },
        { name: "apple_id", type: "hidden", from: "id" },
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
        { name: "developer", from: "creator" },
        { name: "year", label: "released", from: "year" },
        { name: "description", type: "textarea" },
        { name: "status", type: "select", options: ["playing", "finished", "backlog"], default: "playing" },
        { name: "started", type: "date", default: "today" },
        { name: "finished", type: "date" },
        { name: "rating", type: "rating", max: 5 },
        { name: "cover", type: "image", from: "image" },
        { name: "milestones", type: "checklist" },
        { name: "steam_appid", type: "hidden" },
      ],
    },
    {
      id: "channels",
      label: "Channels",
      catalog: "channels",
      format: "json",
      file: "_data/channels.json",
      subtitleField: "site",
      images: { dir: "assets/img/library/channels" },
      fields: [
        { name: "title", from: "title" },
        { name: "site", from: "site" },
        { name: "url", label: "link", type: "url", from: "url" },
        { name: "channel_id", type: "hidden", from: "channel_id" },
        { name: "followed", type: "date", default: "today" },
        { name: "avatar", type: "image", from: "image" },
      ],
    },
    {
      id: "videos",
      label: "Featured links",
      catalog: "oembed",
      format: "json",
      file: "_data/videos.json",
      aspect: "16/9",
      subtitleField: "creator",
      images: { dir: "assets/img/library/videos" },
      fields: [
        { name: "title", from: "title" },
        { name: "creator", from: "creator" },
        { name: "url", label: "link", type: "url", from: "url" },
        { name: "provider", type: "hidden", from: "provider" },
        { name: "added", type: "date", default: "today" },
        { name: "rating", type: "rating", max: 5 },
        { name: "thumbnail", type: "image", from: "image" },
      ],
    },
  ],
};

// Where each generator wants books, data, images and the stylesheet.
// `url` is where the site serves the images from, when it isn't "/" + images.
const LAYOUTS = {
  jekyll: { books: "_books", data: "_data", images: "assets/img/library", css: "assets/css/ownshelf.css" },
  hugo: { books: "content/library/reading", data: "data", images: "static/img/library", url: "/img/library", css: "static/css/ownshelf.css" },
  astro: { books: "src/content/books", data: "src/data", images: "public/img/library", url: "/img/library", css: "src/styles/ownshelf.css" },
  eleventy: { books: "library/reading", data: "_data", images: "img/library", url: "/img/library", css: "css/ownshelf.css" },
};
export const GENERATORS = Object.keys(LAYOUTS);

/** A generator's folders, under `input` (Eleventy sites often build from src/). */
function layout(generator, input = "") {
  const l = LAYOUTS[generator] ?? LAYOUTS.jekyll;
  const under = (p) => (input ? `${input}/${p}` : p);
  return { ...l, books: under(l.books), data: under(l.data), images: under(l.images), css: under(l.css) };
}

/** The starter config with a generator's folders. */
export function starter(generator = "jekyll", input = "") {
  const l = layout(generator, input);
  const config = structuredClone(STARTER);
  for (const c of config.collections) {
    if (c.format === "markdown") c.dir = l.books;
    else c.file = `${l.data}/${c.id}.json`;
    c.images = { dir: `${l.images}/${c.id}`, ...(l.url && { url: `${l.url}/${c.id}` }) };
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

// For an Astro site that already has a content.config.ts.
export const ASTRO_CONFIG = `
import { glob } from "astro/loaders";
// ownshelf: your books, one markdown file each
const books = defineCollection({
  loader: glob({ pattern: "**/*.md", base: "./src/content/books" }),
});
// ...and add \`books\` to \`export const collections\`
`;

// Eleventy only copies files it's told to.
export const eleventyConfig = (input = "") => {
  const l = layout("eleventy", input);
  return `
  // ownshelf: covers and the library stylesheet
  eleventyConfig.addPassthroughCopy("${l.images}");
  eleventyConfig.addPassthroughCopy("${l.css}");
`;
};

const exists = (p) => access(p).then(() => true, () => false);

const MARKERS = {
  astro: ["astro.config.mjs", "astro.config.ts", "astro.config.js", "astro.config.mts"],
  eleventy: ["eleventy.config.js", "eleventy.config.mjs", "eleventy.config.cjs", ".eleventy.js", ".eleventy.cjs"],
  hugo: ["hugo.toml", "hugo.yaml", "hugo.json", "config.toml"],
  jekyll: ["_config.yml", "_config.yaml"],
};

async function findMarker(root, generator) {
  for (const f of MARKERS[generator] ?? []) if (await exists(path.join(root, f))) return f;
  return null;
}

export async function detectGenerator(root) {
  for (const name of Object.keys(MARKERS)) if (await findMarker(root, name)) return name;
  return null;
}

/** Eleventy's input folder, read from its config (`dir: { input: "src" }`). */
async function eleventyInput(root) {
  const file = await findMarker(root, "eleventy");
  if (!file) return "";
  const text = await readFile(path.join(root, file), "utf8");
  const m = text.match(/\binput\s*:\s*["'`]([^"'`]+)["'`]/);
  const input = (m?.[1] ?? "").replace(/^\.\/?/, "").replace(/\/+$/, "");
  return input === "." ? "" : input;
}

/**
 * What's in the site folder: its generator and the file that gave it away, and
 * how its config compares with the starter one (see compare in upgrade.js).
 * `wanted` is the generator asked for, if one was. A config that's already
 * there decides its own folders, so new collections land beside the old ones;
 * `ownFolders` says they're no generator's.
 */
export async function inspect(root, wanted = null) {
  const detected = await detectGenerator(root);
  const marker = detected && (await findMarker(root, detected));
  const text = await readConfig(root);
  const raw = text === null ? null : parseConfig(text, root);
  const theirs = raw && (await configGenerator(raw, root, detected));
  const generator = theirs ?? wanted ?? detected ?? "jekyll";
  let fresh = starter(generator, generator === "eleventy" ? await eleventyInput(root) : "");
  if (raw) fresh = beside(fresh, raw);
  return {
    exists: raw !== null, ownFolders: raw !== null && !theirs, detected, marker, generator, starter: fresh,
    ...(raw ? compare(raw, fresh) : { missing: [], similar: [], covered: [], gaps: [] }),
  };
}

async function readConfig(root) {
  return readFile(path.join(root, CONFIG_FILE), "utf8").catch((e) => {
    if (e.code === "ENOENT") return null;
    throw new ConfigError(`couldn't read ${CONFIG_FILE}: ${e.message}`);
  });
}

function parseConfig(text, root) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ConfigError(`${CONFIG_FILE} is not valid JSON: ${e.message}`);
  }
  normalize(raw, root); // says what's wrong, if anything is
  return raw;
}

/** The generator whose folders a config uses, or null when they're all its own. */
async function configGenerator(raw, root, detected) {
  let best = null, most = 0;
  for (const g of new Set([detected, ...GENERATORS].filter(Boolean))) {
    const l = layout(g, g === "eleventy" ? await eleventyInput(root) : "");
    const score = raw.collections.reduce((n, c) => n
      + (c.file ? path.posix.dirname(tidyPath(c.file)) === l.data : tidyPath(c.dir) === l.books)
      + (c.images?.dir ? tidyPath(c.images.dir).startsWith(`${l.images}/`) : false), 0);
    if (score > most) [best, most] = [g, score];
  }
  return best;
}

/**
 * generator: which folders to use ("jekyll", "hugo", "astro", "eleventy");
 * templates: copy that generator's library pages too;
 * collections: ids for a new config (default: all);
 * add, fill: for a config that exists, ids of starter collections to add, and
 * of its own collections to give the starter fields and options they lack.
 * Returns { config: {created, file, collections, added, filled, backup}, input,
 *           templates: {added, skipped} | null,
 *           siteConfig: "patched" | "present" | "manual" | null,
 *           siteFile: Jekyll's config file, when there is one }
 */
export async function init(root, { generator = "jekyll", templates = false, collections = null, add = [], fill = [] } = {}) {
  const input = generator === "eleventy" ? await eleventyInput(root) : "";
  const config = (await readConfig(root)) === null
    ? await writeConfig(root, generator, input, collections)
    : await updateConfig(root, generator, add, fill);
  const result = { config, input, templates: null, siteConfig: null, siteFile: null };
  await ignoreEnv(root);
  if (!templates) return result;

  const l = layout(generator, input);
  result.templates = await copyTemplates(path.join(TEMPLATES, generator), path.join(root, input), input);
  const css = path.join(root, l.css);
  if (await exists(css)) result.templates.skipped.push(l.css);
  else {
    await mkdir(path.dirname(css), { recursive: true });
    await copyFile(path.join(TEMPLATES, "ownshelf.css"), css);
    result.templates.added.push(l.css);
  }
  if (generator === "jekyll") {
    result.siteFile = await findMarker(root, "jekyll");
    result.siteConfig = await patchJekyllConfig(root);
  }
  // Astro's content.config.ts is a template file; if one existed, it was skipped
  if (generator === "astro" && result.templates.skipped.includes(path.join("src", "content.config.ts"))) result.siteConfig = "manual";
  if (generator === "eleventy") result.siteConfig = await patchEleventyConfig(root, input);
  return result;
}

async function writeConfig(root, generator, input, ids) {
  const file = path.join(root, CONFIG_FILE);
  const config = starter(generator, input);
  if (ids) config.collections = config.collections.filter((c) => ids.includes(c.id));
  await writeFile(file, JSON.stringify(config, null, 2) + "\n", { flag: "wx" });
  return { created: true, file, collections: config.collections, added: [], filled: [], backup: null };
}

/** Add to a config that exists, keeping the old file as a .bak beside it. */
async function updateConfig(root, generator, add, fill) {
  const file = path.join(root, CONFIG_FILE);
  const result = { created: false, file, added: [], filled: [], backup: null };
  if (!add.length && !fill.length) return result;
  const { missing, gaps, starter: fresh } = await inspect(root, generator);
  result.added = missing.filter((c) => add.includes(c.id));
  result.filled = gaps.filter((g) => fill.includes(g.id));
  const before = await readConfig(root);
  let text = before;
  for (const gap of result.filled) text = fillGap(text, gap, fresh.collections.find((c) => c.id === gap.like).fields);
  text = addCollections(text, result.added);
  if (text === before) return result;
  parseConfig(text, root); // never leave a config the admin can't open
  result.backup = `${file}.bak`;
  await copyFile(file, result.backup);
  await writeAtomic(file, text);
  return result;
}

/** Make sure API keys in .env, and the inbox's personal data in .ownshelf/, never get committed. */
async function ignoreEnv(root) {
  const ignore = path.join(root, ".gitignore");
  const current = await readFile(ignore, "utf8").catch(() => "");
  const lines = current.split(/\r?\n/).map((l) => l.trim());
  const missing = [
    [".env", /^\/?\.env$/],
    [".ownshelf/", /^\/?\.ownshelf\/?$/],
  ].filter(([, re]) => !lines.some((l) => re.test(l))).map(([line]) => line);
  if (missing.length) {
    await appendFile(ignore, `${current && !current.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`);
  }
}

/** Copy a template tree into the site, never overwriting anything. `shown` prefixes reported paths. */
async function copyTemplates(from, root, shown = "", rel = "", out = { added: [], skipped: [] }) {
  for (const entry of await readdir(path.join(from, rel), { withFileTypes: true })) {
    const relPath = path.join(rel, entry.name);
    if (entry.isDirectory()) {
      await copyTemplates(from, root, shown, relPath, out);
      continue;
    }
    const dest = path.join(root, relPath);
    const report = shown ? path.join(shown, relPath) : relPath;
    if (await exists(dest)) {
      out.skipped.push(report);
      continue;
    }
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(path.join(from, relPath), dest);
    out.added.push(report);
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

/** Add the passthrough copies to Eleventy's config, when its shape is the usual one. */
async function patchEleventyConfig(root, input) {
  const name = await findMarker(root, "eleventy");
  if (!name) return "manual";
  const file = path.join(root, name);
  const text = await readFile(file, "utf8");
  const l = layout("eleventy", input);
  if (text.includes(l.images)) return "present";
  // export default function (eleventyConfig) {  /  module.exports = function (eleventyConfig) {
  const m = text.match(/(?:export\s+default|module\.exports\s*=)\s*(?:async\s+)?function\s*\w*\s*\(\s*(\w+)[^)]*\)\s*\{/);
  if (!m) return "manual";
  const snippet = eleventyConfig(input).replaceAll("eleventyConfig.", `${m[1]}.`);
  const at = m.index + m[0].length;
  await writeFile(file, text.slice(0, at) + snippet + text.slice(at));
  return "patched";
}
