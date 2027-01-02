// `ownshelf import <file | source>`: read an export (or an account) and put
// what it finds in the collection's inbox, or straight into the collection
// with --direct.
import { readFile } from "node:fs/promises";
import { Store, clean } from "../store.js";
import { saveImage } from "../images.js";
import { findCovers, within } from "../catalogs/covers.js";
import { ImportError } from "./errors.js";
import { KINDS, readFileSource, fetchAccountSource, scoreRecord } from "../sources/index.js";
import { isBacklog } from "../sources/score.js";
import { pool, norm } from "../sources/util.js";

export { pool };
import { fillInbox, boostInbox, appends, withSection, sameNotes } from "../inbox.js";

export { ImportError };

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

export { norm };
const dash = (s) => String(s ?? "").toLowerCase().trim().replace(/\s+/g, "-");
const present = (v) => v !== undefined && v !== null && v !== "";

/** Fit a value to a select field's options, or null if nothing matches. */
export function fitOption(field, value) {
  const v = dash(value);
  const exact = field.options.find((o) => dash(o) === v);
  if (exact) return exact;
  const group = SAME.find((g) => g.includes(v));
  return group ? field.options.find((o) => group.includes(dash(o))) ?? null : null;
}

// A text field by one of these names collects a source's lists and shelves.
const TAG_FIELDS = new Set(["tags", "lists"]);
const tagsOf = (rec) => [...(rec.extra?.lists ?? []), ...(rec.extra?.shelves ?? [])].join(", ");

/** The record's value for a field: its own key, a hidden value in `extra`, then `from`, then an alias. */
export function rawValue(field, rec) {
  return [
    rec[field.name], rec.extra?.[field.name], field.from && rec[field.from], ALIASES[field.name] && rec[ALIASES[field.name]],
    field.type !== "select" && TAG_FIELDS.has(field.name) ? tagsOf(rec) : undefined,
  ].find((v) => present(v) && !Array.isArray(v)); // lists and shelves arrive joined, above
}

/** The select that holds a status (shelf, status…), if the collection has one. */
export function statusField(collection) {
  return collection.fields.find((f) => f.type === "select" && /status|shelf/i.test(f.name)) ?? null;
}

/**
 * A watchlist film (or to-read book…) kept into a collection with no status
 * would look watched, so it has no place there. Returns { reason, hint } or null.
 */
export function blockedFor(collection, rec) {
  const status = String(rec.status || rec.shelf || "").trim();
  if (!status || !isBacklog(status) || statusField(collection)) return null;
  return {
    reason: `no place for ${status} ${collection.label.toLowerCase()} in this collection`,
    hint: `add a status field with a ${status} option to keep these`,
  };
}

/** Why `--direct` leaves out a film that's only on one of your lists. */
export const ONLY_LISTED = "only on a list";

/**
 * Map a record onto a collection's fields. `override` holds field values
 * chosen by hand (in triage), which win (null leaves a field blank). Returns { values, body } or { skip }.
 */
export function toValues(collection, rec, override = {}) {
  const values = {};
  for (const f of collection.fields) {
    if (f.type === "image" || f.type === "checklist") continue;
    if (Object.hasOwn(override, f.name) && override[f.name] === null) continue; // left blank by hand: no default either
    let x = Object.hasOwn(override, f.name) ? override[f.name] : rawValue(f, rec);
    // sources' ratings are out of 5 (but for a CSV that can't say); the field may not be
    if (f.type === "rating" && f.max && f.max !== 5 && !rec.ratingAsWritten &&!Object.hasOwn(override, f.name) && Number(x)) x = Number(x) * f.max / 5;
    // a game whose status the source couldn't tell (askStatus) stays blank rather than taking the default, "playing"
    const unknown = rec.askStatus && f === statusField(collection);
    if (!present(x) && !unknown && f.default !== undefined && f.default !== "today") x = f.default;
    if (!present(x)) continue;
    if (f.type === "select") {
      const fit = fitOption(f, x);
      if (!fit) return { skip: `${f.name} "${x}"`, field: f.name };
      x = fit;
    }
    if (clean(f, x) !== undefined) values[f.name] = x;
  }
  return { values, body: collection.body ? rec.notes ?? "" : undefined };
}

/** Dates that order a record, newest last. */
export const when = (rec) => rec.finished || rec.watched || rec.listened || rec.started || "";

export function chooseCollection(config, kind, into) {
  if (into) {
    const c = config.collections.find((x) => x.id === into);
    if (!c) throw new ImportError(`no collection "${into}" (have: ${config.collections.map((x) => x.id).join(", ")})`);
    return c;
  }
  const k = KINDS[kind];
  const c = k && config.collections.find((x) => (k.collection ? x.id === k.collection : k.catalogs.includes(x.catalog)));
  if (!c && k?.collection) throw new ImportError(`this site has no ${k.collection} collection: add one with \`npx ownshelf init --collections ${k.collection}\``);
  if (!c) throw new ImportError(`pick a collection with --into (have: ${config.collections.map((x) => x.id).join(", ")})`);
  return c;
}

/**
 * What's already in a collection: by title (and year, when both sides have
 * one, unless their creators have nothing in common), or by a hidden id field like steam_appid or a link. has(rec) / add(rec).
 */
export async function libraryIndex(collection) {
  const yearField = collection.fields.find((f) => f.from === "year")?.name;
  const creatorField = collection.fields.find((f) => f.from === "creator")?.name;
  const idFields = collection.fields.filter((f) => f.type === "hidden" || f.type === "url").map((f) => f.name);
  // channels and links: the same name on another site is another item
  const linked = collection.fields.some((f) => f.type === "url");
  const titles = new Map(); // title -> its items
  const ids = new Set();
  const items = []; // { item, title, short, year, creator, ids }, for find() and same()
  // "Foo: A Novel" and "Foo" are the same book, when finding one to add notes to
  const short = (t) => norm(String(t ?? "").split(/:\s/)[0]);
  const add = (title, year, data, item = null, creator = "") => {
    const key = norm(title);
    const mine = idFields.filter((name) => present(data[name])).map((name) => `${name}=${data[name]}`);
    for (const id of mine) ids.add(id);
    const entry = { item, title: key, short: short(title), year: String(year ?? ""), creator: norm(creator), ids: mine };
    items.push(entry);
    if (!titles.has(key)) titles.set(key, []);
    titles.get(key).push(entry);
  };
  for (const item of await new Store(collection).list()) {
    add(item.data[collection.titleField], yearField && item.data[yearField], item.data, item, creatorField && item.data[creatorField]);
  }
  const recIds = (rec) => idFields.filter((name) => present(rec.extra?.[name] ?? rec[name])).map((name) => `${name}=${rec.extra?.[name] ?? rec[name]}`);
  return {
    has(rec) {
      const given = recIds(rec);
      if (given.some((id) => ids.has(id))) return true;
      if (linked && given.length) return false;
      return (titles.get(norm(rec.title)) ?? []).some((x) => (!rec.year || !x.year || x.year === String(rec.year)) && !otherCreator(x, rec));
    },
    /**
     * The item a record is, for adding to it: by id, then by title, then by
     * title without its subtitle. { item: { id, data, body } }, with `item`
     * null for one added in this run; undefined when there's none.
     */
    find(rec) {
      const theirs = recIds(rec);
      const fits = (x) => (!rec.year || !x.year || x.year === String(rec.year)) && sameCreator(x, rec);
      return items.find((x) => x.ids.some((id) => theirs.includes(id)))
        ?? items.find((x) => x.title === norm(rec.title) && fits(x))
        // "Sapiens: A Graphic History" is another book than "Sapiens: A Brief History": only by the same author
        ?? items.find((x) => x.short && x.short === short(rec.title) && fits(x) && x.creator && norm(rec.creator));
    },
    /**
     * Stricter than has(): the same id, or the same title by the same creator
     * (when both name one). For dropping inbox rows without asking, and for
     * keeping one: a row that was picked is refused only when it's surely there.
     */
    same(rec) {
      const theirs = recIds(rec);
      if (items.some((x) => x.ids.some((id) => theirs.includes(id)))) return true;
      if (linked && theirs.length) return false;
      return items.some((x) => x.title === norm(rec.title) && (!rec.year || !x.year || x.year === String(rec.year)) && sameCreator(x, rec));
    },
    add(rec) {
      const data = {};
      for (const name of idFields) data[name] = rec.extra?.[name] ?? rec[name];
      add(rec.title, rec.year, data, null, rec.creator);
    },
  };
}

// the same creator, or one side doesn't say; "Newport, Cal" and "Cal Newport" both count
export function sameCreator(x, rec) {
  const theirs = norm(rec.creator);
  if (!x.creator || !theirs) return true;
  const words = (s) => s.split(/\s+/).filter(Boolean).sort().join(" ");
  return x.creator === theirs || words(x.creator) === words(theirs) || x.creator.includes(theirs) || theirs.includes(x.creator);
}

// surely someone else: both are named, with no word in common ("Fyodor Dostoyevsky" could be "Fyodor Dostoevsky")
function otherCreator(x, rec) {
  if (sameCreator(x, rec)) return false;
  const words = new Set(x.creator.split(" "));
  return !norm(rec.creator).split(" ").some((w) => words.has(w));
}

/** Try the record's own image, then catalog candidates, until one downloads. Returns the site URL or null. */
export async function fetchCover(collection, rec, env) {
  // a cover the export (or the inbox) already found needs no search
  if (rec.image) {
    try {
      return await saveImage(collection, rec.image, rec.title);
    } catch {
      // gone or broken: search below
    }
  }
  const candidates = await within(8000, findCovers(collection.catalog, { title: rec.title, creator: rec.creator ?? "", year: rec.year ?? "", id: "", url: rec.url ?? "" }, env)).catch(() => []);
  const urls = candidates.map((c) => c.image).filter((u) => u !== rec.image);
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
 * Read the input: a file on disk (`file`), bytes (`buf`, with `name`), or an
 * account source (`account`, with `user`; `http` stands in for fetch in
 * tests; `onFetch(n, total)` follows a slow account). Returns { source, kind, records, notes }.
 */
export async function readInput({ env = {}, file, buf, name, account, from, user, http, onFetch }) {
  if (account) return fetchAccountSource(account, env, { user, ...(http && { http }), ...(onFetch && { progress: onFetch }) });
  if (!buf) {
    try {
      buf = await readFile(file);
    } catch {
      throw new ImportError(`can't read ${file}`);
    }
    name ??= file;
  }
  return readFileSource(buf, { name: name ? String(name).split(/[\\/]/).pop() : "", from });
}

/**
 * boost: play counts onto what's waiting in the inbox: { boost: true, matched, raised }.
 * Inbox (default): returns { source, collection, inbox: true, added, suggested,
 *   already, skippedBefore, waiting }, counts of each.
 * direct: returns { source, collection, added: [titles], duplicates: [titles],
 *   skipped: [{title, why}], missingCovers: [titles] }
 */
export async function runImport({ config, env = {}, file, buf, name, account, from, user, http, into, direct = false, boost = false, dryRun = false, covers = true, onProgress = () => {}, onFetch }) {
  const { source, kind, records, notes = [] } = await readInput({ env, file, buf, name, account, from, user, http, onFetch });
  const split = splitByKind(config, kind, records, into);
  if (boost) {
    // only play counts for what's already waiting; nothing new comes in
    const [part] = split.parts;
    const counts = await boostInbox({ config, collection: part.collection, source, records: part.records, dryRun });
    return { boost: true, source: source.id, label: source.label, collection: part.collection.id, collectionLabel: part.collection.label, ...counts };
  }
  const results = [];
  for (const part of split.parts) {
    results.push(await importInto({ config, env, source, ...part, direct, dryRun, covers, onProgress }));
  }
  const [first, ...also] = results;
  const out = { ...first };
  if (also.length) out.also = also;
  if (notes.length || split.notes.length) out.notes = [...notes, ...split.notes];
  return out;
}

/** The kind a collection holds, if it's one of KINDS'. */
export const kindOfCollection = (collection) =>
  Object.keys(KINDS).find((k) => (KINDS[k].collection ? KINDS[k].collection === collection.id : KINDS[k].catalogs.includes(collection.catalog)));

/**
 * Where each record goes. Most exports are one kind; some (Spotify, Apple
 * Music) hold albums and podcasts, which go to their own collections.
 * Returns { parts: [{ collection, records }], biggest first, notes }.
 */
export function splitByKind(config, kind, records, into) {
  const kinds = [...new Set(records.map((r) => r.kind).filter(Boolean))];
  if (kinds.length <= 1) return { parts: [{ collection: chooseCollection(config, kinds[0] ?? kind, into), records }], notes: [] };
  if (into) {
    // a mixed export into one collection: just the records of its kind, when it has one
    const collection = chooseCollection(config, kind, into);
    const own = kindOfCollection(collection);
    if (!own || !kinds.includes(own)) return { parts: [{ collection, records }], notes: [] };
    const rest = records.filter((r) => r.kind !== own);
    return { parts: [{ collection, records: records.filter((r) => r.kind === own) }], notes: rest.length ? [`${rest.length} ${plural(rest.length, "item")} of other kinds left out (${kinds.filter((k) => k !== own).join(", ")})`] : [] };
  }
  const parts = [];
  const notes = [];
  let firstError;
  for (const k of kinds) {
    const mine = records.filter((r) => r.kind === k);
    try {
      parts.push({ collection: chooseCollection(config, k), records: mine });
    } catch (e) {
      if (!(e instanceof ImportError)) throw e;
      firstError ??= e;
      notes.push(`${mine.length} ${k} left out: no collection for ${k} (add one, or import again with --into)`);
    }
  }
  if (!parts.length) throw firstError;
  parts.sort((a, b) => b.records.length - a.records.length);
  return { parts, notes };
}

const plural = (n, word) => (n === 1 ? word : `${word}s`);

/** Import records into one collection: its inbox, or straight in with `direct`. */
async function importInto({ config, env, source, collection, records, direct, dryRun, covers, onProgress }) {
  if (!direct) {
    const counts = await fillInbox({ config, collection, source, records, dryRun });
    return { source: source.id, collection: collection.id, label: collection.label, inbox: true, ...counts };
  }

  const library = await libraryIndex(collection);
  const result = { source: source.id, collection: collection.id, added: [], duplicates: [], skipped: [], missingCovers: [], notesAdded: [] };
  const todo = [];
  const notes = []; // highlights for books you have: into their notes
  for (const rec of records) {
    if (!rec.title) continue;
    const target = appends(collection, rec) ? library.find(rec)?.item : undefined;
    if (target) {
      const body = withSection(target.body, rec.notes);
      if (sameNotes(body, target.body)) result.duplicates.push(rec.title);
      else notes.push({ rec, target, body });
      continue;
    }
    if (library.has(rec)) {
      result.duplicates.push(rec.title);
      continue;
    }
    // no status and nothing to say you've seen it (a film only on one of your
    // lists): the inbox leaves these unticked, so straight in is wrong
    const onlyListed = !rec.status && !rec.shelf && scoreRecord(source, rec).score < 0.5;
    const mapped = onlyListed ? { skip: ONLY_LISTED }
      : blockedFor(collection, rec) ? { skip: `status "${rec.status || rec.shelf}"` } : toValues(collection, rec);
    if (mapped.skip) {
      result.skipped.push({ title: rec.title, why: mapped.skip });
      continue;
    }
    library.add(rec);
    todo.push({ rec, ...mapped });
  }

  // JSON collections put new items first, so add oldest first to end up newest on top.
  // (Appending wants oldest first too, and markdown files don't care.)
  todo.sort((a, b) => when(a.rec).localeCompare(when(b.rec)));

  if (dryRun) {
    result.added = todo.map((t) => t.rec.title);
    result.notesAdded = notes.map((n) => n.target.data[collection.titleField]);
    return result;
  }

  const store = new Store(collection);
  for (const { target, body } of notes) {
    const title = target.data[collection.titleField];
    try {
      await store.update(target.id, {}, body, title);
    } catch (e) {
      throw new ImportError(`stopped adding notes to "${title}" (${e.message})`);
    }
    result.notesAdded.push(title);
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
