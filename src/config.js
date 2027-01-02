// Loads ownshelf.config.json from the site folder and fills in defaults.
import { readFile } from "node:fs/promises";
import path from "node:path";

export const CONFIG_FILE = "ownshelf.config.json";
// where json collections keep an item's notes
export const NOTES_KEY = "notes";

const FIELD_TYPES = new Set([
  "text", "textarea", "number", "date", "select", "rating", "image", "checklist", "hidden", "url",
]);
const CATALOGS = new Set(["openlibrary", "tmdb", "tmdb-tv", "igdb", "musicbrainz", "applepodcasts", "channels", "oembed", "none"]);
// cover shape, as a CSS aspect-ratio; album, podcast and channel art is square
const SQUARE = new Set(["musicbrainz", "applepodcasts", "channels"]);

export class ConfigError extends Error {}

export async function loadConfig(root) {
  const file = path.join(root, CONFIG_FILE);
  let raw;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    throw new ConfigError(`No ${CONFIG_FILE} in ${root}. Run \`npx ownshelf init\` to create one.`);
  }
  let config;
  try {
    config = JSON.parse(raw);
  } catch (e) {
    throw new ConfigError(`${CONFIG_FILE} is not valid JSON: ${e.message}`);
  }
  return normalize(config, root);
}

const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

export function normalize(config, root) {
  if (!isObject(config)) throw new ConfigError(`${CONFIG_FILE} must be an object, { "collections": [...] }`);
  if (!Array.isArray(config.collections) || config.collections.length === 0) {
    throw new ConfigError("config needs a non-empty `collections` array");
  }
  const ids = new Set();
  const collections = config.collections.map((c, i) => {
    const where = `collections[${i}]`;
    if (!isObject(c)) throw new ConfigError(`${where}: must be an object`);
    for (const k of ["label", "dir", "file", "titleField", "subtitleField", "imageField"]) {
      if (c[k] !== undefined && c[k] !== null && typeof c[k] !== "string") throw new ConfigError(`${where}: \`${k}\` must be text`);
    }
    if (!c.id || !/^[a-z0-9-]+$/.test(c.id)) throw new ConfigError(`${where}: \`id\` must be lowercase letters, digits or dashes`);
    if (ids.has(c.id)) throw new ConfigError(`${where}: duplicate id "${c.id}"`);
    ids.add(c.id);

    const format = c.format ?? "markdown";
    if (format === "markdown" && !c.dir) throw new ConfigError(`${where}: markdown collections need \`dir\``);
    if (format === "json" && !c.file) throw new ConfigError(`${where}: json collections need \`file\``);
    if (format !== "markdown" && format !== "json") throw new ConfigError(`${where}: format must be "markdown" or "json"`);

    const catalog = c.catalog ?? "none";
    if (!CATALOGS.has(catalog)) throw new ConfigError(`${where}: unknown catalog "${catalog}"`);

    if (!Array.isArray(c.fields ?? [])) throw new ConfigError(`${where}: \`fields\` must be a list`);
    const fields = (c.fields ?? []).map((f, j) => {
      if (!f?.name || typeof f.name !== "string") throw new ConfigError(`${where}.fields[${j}]: needs a \`name\``);
      const type = f.type ?? "text";
      if (!FIELD_TYPES.has(type)) throw new ConfigError(`${where}.fields[${j}]: unknown type "${type}"`);
      if (type === "select" && !Array.isArray(f.options)) throw new ConfigError(`${where}.fields[${j}]: select needs \`options\``);
      if (type === "rating" && (f.max ?? 5) !== 5) {
        throw new ConfigError(`${where}.fields[${j}]: ratings are out of 5, so \`max\` can't be ${JSON.stringify(f.max)}; change the ratings already saved to out of 5, then remove \`max\``);
      }
      return { label: f.name.replace(/_/g, " "), ...f, type };
    });
    // json collections keep notes in a `notes` key, so a field can't also be called that
    if (format === "json" && c.body !== false && fields.some((f) => f.name === NOTES_KEY)) {
      throw new ConfigError(`${where}: a field is named "${NOTES_KEY}", which json collections use for notes; rename it or set "body": false`);
    }
    const title = c.titleField ?? "title";
    if (!fields.some((f) => f.name === title)) throw new ConfigError(`${where}: no field named "${title}"`);

    const images = c.images ?? null;
    if (fields.some((f) => f.type === "image") && !images?.dir) {
      throw new ConfigError(`${where}: has an image field, so it needs \`images.dir\``);
    }
    if (images && typeof images.dir !== "string") throw new ConfigError(`${where}: \`images.dir\` must be text`);

    const aspect = c.aspect ?? (SQUARE.has(catalog) ? "1/1" : "2/3");
    if (!/^\d+(\.\d+)?\s*\/\s*\d+(\.\d+)?$/.test(aspect)) throw new ConfigError(`${where}: aspect must look like "2/3" or "1/1"`);

    return {
      id: c.id,
      label: c.label ?? c.id,
      format,
      dir: c.dir ? inside(root, c.dir) : null,
      file: c.file ? inside(root, c.file) : null,
      insert: c.insert === "end" ? "end" : "start",
      body: c.body === false ? null : typeof c.body === "string" && c.body ? c.body : "notes",
      catalog,
      aspect: aspect.replace(/\s+/g, "").replace("/", " / "),
      titleField: title,
      subtitleField: c.subtitleField ?? null,
      imageField: c.imageField ?? fields.find((f) => f.type === "image")?.name ?? null,
      images: images && {
        dir: inside(root, images.dir),
        url: images.url ?? "/" + images.dir.replace(/^\/+|\/+$/g, ""),
      },
      fields,
    };
  });
  const language = typeof config.language === "string" && /^[a-z]{2}$/.test(config.language) ? config.language : "en";
  if (config.publish !== undefined && config.publish !== false && !["push", "commit"].includes(config.publish)) {
    throw new ConfigError('`publish` must be "push" (commit and push saves), "commit" (commit only) or false');
  }
  const publish = config.publish || null;
  return { root, language, publish, collections };
}

/** Resolve `rel` under `root`, refusing anything that escapes it. */
export function inside(root, rel) {
  const full = path.resolve(root, rel);
  if (full !== root && !full.startsWith(root + path.sep)) {
    throw new ConfigError(`path "${rel}" is outside the site folder`);
  }
  return full;
}

/**
 * Add an option to a select field (a new shelf, say), in ownshelf.config.json
 * and in the running config. Options are stored like Goodreads' shelves:
 * lowercase, dashes for spaces. Returns { option, options }.
 */
export async function addOption(config, collectionId, fieldName, wanted) {
  const option = String(wanted ?? "").trim().toLowerCase().replace(/\s+/g, "-");
  if (!option || option.length > 60 || /[^\p{L}\p{N}-]/u.test(option)) {
    throw new ConfigError("a shelf name is letters, numbers and spaces, up to 60");
  }
  const live = config.collections.find((c) => c.id === collectionId)?.fields.find((f) => f.name === fieldName);
  if (!live || live.type !== "select") throw new ConfigError(`no select field "${fieldName}" in ${collectionId}`);
  const file = path.join(config.root, CONFIG_FILE);
  const { writeAtomic, serially } = await import("./store.js");
  await serially(file, async () => {
    let raw;
    try {
      raw = JSON.parse(await readFile(file, "utf8"));
    } catch {
      throw new ConfigError(`couldn't read ${CONFIG_FILE} to add the option`);
    }
    const field = raw.collections?.find((c) => c.id === collectionId)?.fields?.find((f) => f.name === fieldName);
    if (!field || !Array.isArray(field.options)) throw new ConfigError(`${CONFIG_FILE} has no select field "${fieldName}" in ${collectionId}`);
    if (!field.options.includes(option)) {
      field.options.push(option);
      await writeAtomic(file, JSON.stringify(raw, null, 2) + "\n");
    }
  });
  if (!live.options.includes(option)) live.options.push(option);
  return { option, options: live.options };
}
