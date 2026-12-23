// `ownshelf import <file>`: bring a Goodreads, Letterboxd or spreadsheet
// export into a collection, with covers.
import { readFile } from "node:fs/promises";
import { Store, clean } from "../store.js";
import { saveImage } from "../images.js";
import { findCovers } from "../catalogs/covers.js";
import { readExport } from "./sources.js";
import { ImportError } from "./errors.js";

export { ImportError };

// Which catalog a source's records belong with.
const KIND_CATALOGS = { books: ["openlibrary"], films: ["tmdb"] };

// Field names that mean the same thing as a record key.
const ALIASES = {
  author: "creator", authors: "creator", director: "creator", developer: "creator", artist: "creator", host: "creator",
  released: "year", published: "year", release_year: "year",
  status: "shelf", shelf: "status", review: "notes", date: "watched",
};

// Statuses that mean the same thing across sites, so "read" fits a books
// collection and "finished" fits a games one.
const SAME = [
  ["finished", "read", "completed", "complete", "watched", "beaten", "played", "done"],
  ["playing", "currently-reading", "reading", "in-progress", "watching", "listening"],
  ["backlog", "to-read", "want-to-read", "want-to-play", "wishlist", "to-watch", "watchlist"],
  ["abandoned", "dnf", "did-not-finish", "dropped"],
];

const norm = (s) => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const dash = (s) => String(s ?? "").toLowerCase().trim().replace(/\s+/g, "-");

/** Fit a value to a select field's options, or null if nothing matches. */
function fitOption(field, value) {
  const v = dash(value);
  const exact = field.options.find((o) => dash(o) === v);
  if (exact) return exact;
  const group = SAME.find((g) => g.includes(v));
  return group ? field.options.find((o) => group.includes(dash(o))) ?? null : null;
}

/** Map a record onto a collection's fields. Returns { values, body } or { skip }. */
export function toValues(collection, rec) {
  const values = {};
  for (const f of collection.fields) {
    if (f.type === "image" || f.type === "checklist") continue;
    let x = [rec[f.name], f.from && rec[f.from], ALIASES[f.name] && rec[ALIASES[f.name]]].find((v) => v !== undefined && v !== null && v !== "");
    if (x === undefined && f.default !== undefined && f.default !== "today") x = f.default;
    if (x === undefined) continue;
    if (f.type === "select") {
      const fit = fitOption(f, x);
      if (!fit) return { skip: `${f.name} "${x}"` };
      x = fit;
    }
    if (clean(f, x) !== undefined) values[f.name] = x;
  }
  return { values, body: collection.format === "markdown" ? rec.notes ?? "" : undefined };
}

/** Dates that order a record, newest last. */
const when = (rec) => rec.finished || rec.watched || rec.listened || rec.started || "";

export function chooseCollection(config, kind, into) {
  if (into) {
    const c = config.collections.find((x) => x.id === into);
    if (!c) throw new ImportError(`no collection "${into}" (have: ${config.collections.map((x) => x.id).join(", ")})`);
    return c;
  }
  const catalogs = KIND_CATALOGS[kind];
  const c = catalogs && config.collections.find((x) => catalogs.includes(x.catalog));
  if (!c) throw new ImportError(`pick a collection with --into (have: ${config.collections.map((x) => x.id).join(", ")})`);
  return c;
}

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

/** Try cover candidates until one downloads. Returns the site URL or null. */
async function fetchCover(collection, rec, env) {
  const candidates = await findCovers(collection.catalog, { title: rec.title, creator: rec.creator ?? "", year: rec.year ?? "", id: "" }, env).catch(() => []);
  const urls = candidates.map((c) => c.image);
  if (collection.catalog === "openlibrary" && rec.isbn) urls.push(`https://covers.openlibrary.org/b/isbn/${rec.isbn}-L.jpg?default=false`);
  for (const url of urls.slice(0, 4)) {
    try {
      return await saveImage(collection, url, rec.title);
    } catch {
      // try the next one
    }
  }
  return null;
}

/**
 * Returns { source, collection, added: [titles], duplicates: [titles],
 *           skipped: [{title, why}], missingCovers: [titles] }
 */
export async function runImport({ config, env, file, from, into, dryRun = false, covers = true, onProgress = () => {} }) {
  let buf;
  try {
    buf = await readFile(file);
  } catch {
    throw new ImportError(`can't read ${file}`);
  }
  const { source, kind, records } = readExport(buf, { from });
  const collection = chooseCollection(config, kind, into);
  const store = new Store(collection);

  // What's already there, by title (and year, when both sides have one).
  const yearField = collection.fields.find((f) => f.from === "year")?.name;
  const have = new Map();
  for (const { data } of await store.list()) {
    const key = norm(data[collection.titleField]);
    if (!have.has(key)) have.set(key, new Set());
    have.get(key).add(String((yearField && data[yearField]) ?? ""));
  }
  const isDuplicate = (title, year) => {
    const years = have.get(norm(title));
    return Boolean(years) && (!year || years.has("") || years.has(String(year)));
  };

  const result = { source, collection: collection.id, added: [], duplicates: [], skipped: [], missingCovers: [] };
  const todo = [];
  for (const rec of records) {
    if (!rec.title) continue;
    if (isDuplicate(rec.title, rec.year)) {
      result.duplicates.push(rec.title);
      continue;
    }
    const mapped = toValues(collection, rec);
    if (mapped.skip) {
      result.skipped.push({ title: rec.title, why: mapped.skip });
      continue;
    }
    have.set(norm(rec.title), new Set([String(rec.year ?? "")]));
    todo.push({ rec, ...mapped });
  }

  // JSON collections put new items first, so add oldest first to end up newest on top.
  // (Appending wants oldest first too, and markdown files don't care.)
  todo.sort((a, b) => when(a.rec).localeCompare(when(b.rec)));

  if (dryRun) {
    result.added = todo.map((t) => t.rec.title);
    return result;
  }

  const wantCovers = covers && collection.imageField;
  let done = 0;
  const images = wantCovers
    ? await pool(todo, 4, async (t) => {
      const url = await fetchCover(collection, t.rec, env);
      onProgress(++done, todo.length, t.rec.title);
      return url;
    })
    : [];

  for (const [i, t] of todo.entries()) {
    if (images[i]) t.values[collection.imageField] = images[i];
    else if (wantCovers) result.missingCovers.push(t.rec.title);
    try {
      await store.create(t.values, t.body);
    } catch (e) {
      const n = result.added.length;
      throw new ImportError(`stopped at "${t.rec.title}" (${e.message}); ${n} of ${todo.length} ${n === 1 ? "was" : "were"} added before that`);
    }
    result.added.push(t.rec.title);
  }
  return result;
}
