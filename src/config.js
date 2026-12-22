// Loads shelfmark.config.json from the site folder and fills in defaults.
import { readFile } from "node:fs/promises";
import path from "node:path";

export const CONFIG_FILE = "shelfmark.config.json";

const FIELD_TYPES = new Set([
  "text", "textarea", "number", "date", "select", "rating", "image", "checklist", "hidden",
]);
const CATALOGS = new Set(["openlibrary", "tmdb", "igdb", "none"]);

export class ConfigError extends Error {}

export async function loadConfig(root) {
  const file = path.join(root, CONFIG_FILE);
  let raw;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    throw new ConfigError(`No ${CONFIG_FILE} in ${root}. Run \`shelfmark init\` to create one.`);
  }
  let config;
  try {
    config = JSON.parse(raw);
  } catch (e) {
    throw new ConfigError(`${CONFIG_FILE} is not valid JSON: ${e.message}`);
  }
  return normalize(config, root);
}

export function normalize(config, root) {
  if (!Array.isArray(config.collections) || config.collections.length === 0) {
    throw new ConfigError("config needs a non-empty `collections` array");
  }
  const ids = new Set();
  const collections = config.collections.map((c, i) => {
    const where = `collections[${i}]`;
    if (!c.id || !/^[a-z0-9-]+$/.test(c.id)) throw new ConfigError(`${where}: \`id\` must be lowercase letters, digits or dashes`);
    if (ids.has(c.id)) throw new ConfigError(`${where}: duplicate id "${c.id}"`);
    ids.add(c.id);

    const format = c.format ?? "markdown";
    if (format === "markdown" && !c.dir) throw new ConfigError(`${where}: markdown collections need \`dir\``);
    if (format === "json" && !c.file) throw new ConfigError(`${where}: json collections need \`file\``);
    if (format !== "markdown" && format !== "json") throw new ConfigError(`${where}: format must be "markdown" or "json"`);

    const catalog = c.catalog ?? "none";
    if (!CATALOGS.has(catalog)) throw new ConfigError(`${where}: unknown catalog "${catalog}"`);

    const fields = (c.fields ?? []).map((f, j) => {
      if (!f.name) throw new ConfigError(`${where}.fields[${j}]: needs a \`name\``);
      const type = f.type ?? "text";
      if (!FIELD_TYPES.has(type)) throw new ConfigError(`${where}.fields[${j}]: unknown type "${type}"`);
      if (type === "select" && !Array.isArray(f.options)) throw new ConfigError(`${where}.fields[${j}]: select needs \`options\``);
      return { label: f.name.replace(/_/g, " "), ...f, type };
    });
    const title = c.titleField ?? "title";
    if (!fields.some((f) => f.name === title)) throw new ConfigError(`${where}: no field named "${title}"`);

    const images = c.images ?? null;
    if (fields.some((f) => f.type === "image") && !images?.dir) {
      throw new ConfigError(`${where}: has an image field, so it needs \`images.dir\``);
    }

    return {
      id: c.id,
      label: c.label ?? c.id,
      format,
      dir: c.dir ? inside(root, c.dir) : null,
      file: c.file ? inside(root, c.file) : null,
      insert: c.insert === "end" ? "end" : "start",
      body: format === "markdown" ? (c.body ?? "notes") : null,
      catalog,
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
  return { root, language, collections };
}

/** Resolve `rel` under `root`, refusing anything that escapes it. */
export function inside(root, rel) {
  const full = path.resolve(root, rel);
  if (full !== root && !full.startsWith(root + path.sep)) {
    throw new ConfigError(`path "${rel}" is outside the site folder`);
  }
  return full;
}
