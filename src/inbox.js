// The inbox: what an import found, waiting to be kept or skipped. One JSON
// file per collection in .ownshelf/inbox/, outside the site's published files.
//
//   { key: "<source>:<sourceId>", record, score, reasons, state: "new" | "skipped", added: "YYYY-MM-DD" }
//
// Kept entries leave the inbox (they're in the collection now). Skipped ones
// stay, so importing again never brings them back as new.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Store, Invalid, wholeStars, writeAtomic, serially } from "./store.js";
import { SOURCES, scoreRecord } from "./sources/index.js";
import { isBacklog } from "./sources/score.js";
import { titleKey } from "./sources/util.js";
import { toValues, rawValue, fitOption, libraryIndex, fetchCover, pool, when, statusField, blockedFor, norm, sameCreator } from "./import/index.js";
import { findCover, coverAtKeep } from "./catalogs/covers.js";

export const OWNSHELF_DIR = ".ownshelf";
const SUGGEST = 0.5;

export const inboxFile = (config, collection) => path.join(config.root, OWNSHELF_DIR, "inbox", `${collection.id}.json`);

const dash = (s) => String(s ?? "").toLowerCase().trim().replace(/\s+/g, "-");
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
export const entryKey = (rec, sourceId) => `${rec.source ?? sourceId}:${rec.sourceId ?? titleKey(rec.title, rec.year)}`;

async function read(file) {
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch (e) {
    // only a missing file is an empty inbox: anything else must not be written over
    if (e.code !== "ENOENT") throw e;
    return [];
  }
  let entries;
  try {
    entries = JSON.parse(text);
  } catch (e) {
    throw new Invalid(`${OWNSHELF_DIR}/inbox/${path.basename(file)} isn't valid JSON (${e.message}): fix it, or delete it and import again`);
  }
  return Array.isArray(entries) ? entries : [];
}

const write = (file, entries) => writeAtomic(file, JSON.stringify(entries, null, 2) + "\n");

/** Change the inbox under its lock: fn(entries) returns the new list. */
function change(config, collection, fn) {
  const file = inboxFile(config, collection);
  return serially(file, async () => {
    const entries = await read(file);
    const out = await fn(entries);
    await write(file, out.entries);
    return out.result;
  });
}

/** New first, then highest score, then newest date. */
export function sortEntries(entries) {
  return entries.sort((a, b) =>
    (a.state === "new" ? 0 : 1) - (b.state === "new" ? 0 : 1)
    || b.score - a.score
    || when(b.record).localeCompare(when(a.record))
    || String(a.record.title).localeCompare(String(b.record.title)));
}

/**
 * Select fields a record's value doesn't fit exactly. Each needs a pick in
 * triage: { field, value, fit (the closest option, or ""), options }.
 */
export function picksFor(collection, rec) {
  const picks = [];
  const status = statusField(collection);
  for (const f of collection.fields) {
    if (f.type !== "select") continue;
    const raw = rawValue(f, rec);
    // the source can't tell (Steam: finished, or stopped?), so triage asks
    if (raw === undefined && rec.askStatus && f === status) picks.push({ field: f.name, value: "", fit: "", options: f.options, blankOk: true });
    if (raw === undefined) continue;
    const fit = fitOption(f, raw);
    if (fit && dash(fit) === dash(raw)) continue;
    // "no status" is offered unless the record is a watchlist one: with no status, the site would show it as seen
    picks.push({ field: f.name, value: String(raw), fit: fit ?? "", options: f.options, blankOk: !(f === status && isBacklog(raw)) });
  }
  return picks;
}

/** Field overrides from triage, with "status" meaning the collection's status-like select, and null for none. */
function fieldOverrides(collection, override = {}, rec = {}) {
  const out = {};
  const status = statusField(collection);
  for (const [k, v] of Object.entries(override ?? {})) {
    // "" is "nothing picked": the record's own value stands, not the default; null is "no status", left blank
    if (v !== null && (typeof v !== "string" || !v)) continue;
    const name = collection.fields.some((f) => f.name === k) ? k : k === "status" ? statusField(collection)?.name : null;
    // no status for a watchlist record would publish it as seen: its own value stands (and doesn't fit), so it's skipped
    if (v === null && name === status?.name && isBacklog(rawValue(status, rec))) continue;
    if (name) out[name] = v;
  }
  return out;
}

/**
 * Entries with what triage needs to show them: picks for statuses that don't
 * fit, `blocked` ({ reason, hint }) for ones with no place here, and
 * `milestones` ({ field, count }) when its achievements could fill a
 * checklist. Sorted.
 */
export async function listInbox(config, collection) {
  let entries = await read(inboxFile(config, collection));
  const library = await libraryIndex(collection);
  // books added since they were imported (by hand, or from another export) have no business here
  const stale = new Set(entries.filter((e) => e.state === "new" && !appends(collection, e.record) && library.same(e.record)).map((e) => e.key));
  if (stale.size) {
    entries = await change(config, collection, (all) => {
      const left = all.filter((e) => !stale.has(e.key));
      return { entries: left, result: left };
    });
  }
  const status = statusField(collection);
  const list = checklistField(collection);
  const byKey = new Map(entries.map((e) => [e.key, e]));
  const folded = foldedNotes(collection, entries);
  const notesOf = new Map([...folded].map(([note, book]) => [book, byKey.get(note)]));
  return sortEntries(entries).filter((e) => !folded.has(e.key)).map((e) => {
    if (appends(collection, e.record)) {
      // adds notes to a book you have: one line saying so, and nothing to pick
      const item = library.find(e.record)?.item;
      const { into, ...rest } = e;
      if (item) {
        const title = item.data[collection.titleField];
        // say which book, when it isn't plain from the row ("Field Notes" for "Field Notes: A Year Outside")
        const reason = norm(title) === norm(e.record.title) ? appendReason(e.record) : `${appendReason(e.record)} of "${title}"`;
        return { ...rest, into: { title }, reasons: [reason], picks: [] };
      }
      e = rest;
    }
    const blocked = blockedFor(collection, e.record);
    const picks = blocked ? [] : picksFor(collection, e.record);
    const count = list && !blocked && Array.isArray(e.record.achievements) ? e.record.achievements.length : 0;
    const out = { ...e, picks, ...(blocked && { blocked }), ...(!blocked && shelfOf(status, e.record, picks)), ...(count && { milestones: { field: list.name, count } }) };
    // its highlights, waiting too, come with it
    const notes = notesOf.get(e.key);
    if (notes) Object.assign(out, { reasons: [...(e.reasons ?? []), appendReason(notes.record)], withNotes: notes.key });
    return out;
  });
}

const appendReason = (rec) => SOURCES.find((x) => x.id === rec.source)?.appendReason?.(rec) ?? "add to your notes";

// "Field Notes: A Year Outside" and "Field Notes" are the same book
const bookKeys = (rec) => [...new Set([norm(rec.title), norm(String(rec.title ?? "").split(/:\s/)[0])])].filter(Boolean);

/**
 * Notes for a book (Kindle highlights) waiting beside that book's own entry
 * (from the Kindle library, Audible…): they show and go as one row, the
 * book's, when both are waiting (or both skipped). Returns Map(notes key → book key).
 */
export function foldedNotes(collection, entries) {
  // skipped together, they come back together
  const books = new Map();
  for (const e of entries) {
    if (appends(collection, e.record)) continue;
    for (const k of bookKeys(e.record)) if (!books.has(`${e.state}|${k}`)) books.set(`${e.state}|${k}`, e.key);
  }
  const out = new Map();
  for (const e of entries) {
    if (!appends(collection, e.record)) continue;
    const book = bookKeys(e.record).map((k) => books.get(`${e.state}|${k}`)).find(Boolean);
    if (book) out.set(e.key, book);
  }
  return out;
}

/** The keys with the notes folded into them added, for keeping or skipping a row. */
function withFolded(collection, entries, keys) {
  const wanted = new Set(keys);
  const more = [...foldedNotes(collection, entries)].filter(([note, book]) => wanted.has(book) && !wanted.has(note)).map(([note]) => note);
  return [...keys, ...more];
}

const checklistField = (collection) => collection.fields.find((f) => f.type === "checklist") ?? null;

/**
 * Achievements as the checklist's items (names and done), when triage ticked
 * "add achievements as milestones": override { <checklist field>: "achievements" }.
 */
function milestonesFrom(collection, rec, override = {}) {
  const f = checklistField(collection);
  if (!f || override?.[f.name] !== "achievements" || !Array.isArray(rec.achievements)) return null;
  const items = rec.achievements.filter((a) => String(a?.name ?? "").trim()).map((a) => ({ name: String(a.name).trim(), done: Boolean(a.done) }));
  return items.length ? { [f.name]: items } : null;
}

/**
 * Where a record goes on the status-like select (shelf…) when it already
 * fits: { shelf: { field, value, options } }, so triage can change it.
 * Nothing when it needs a pick instead, or the collection has no such field.
 */
function shelfOf(field, rec, picks) {
  if (!field || picks.some((p) => p.field === field.name)) return null;
  const raw = rawValue(field, rec);
  const value = raw === undefined ? field.default ?? "" : fitOption(field, raw) ?? "";
  return value ? { shelf: { field: field.name, value, options: field.options } } : null;
}

const filled = (v) => v !== undefined && v !== null && v !== "";

// Groups that say the same thing different ways: a record is in one of each.
// The bare "played" is what a file that can't tell says, so it never
// replaces one of the others.
const EXCLUSIVE = [
  ["saved albums", "played, not saved", "played"],
  ["followed shows", "played, not followed", "played"],
  // how far along; the last two are what CSV imports said up to 0.4.0
  ["finished", "in progress", "not started", "abandoned", "playing", "backlog"],
];

/**
 * A record read again from a different file of the same export (Spotify's
 * library, then its streaming history weeks later): what the new file says
 * wins, and what only the old one said stays. Counts (minutes, plays) keep
 * the larger, since one file can cover less time than another: a year of
 * history against all of it.
 */
export function mergeRecords(old, rec) {
  const out = { ...old };
  for (const [k, v] of Object.entries(rec)) if (filled(v)) out[k] = v;
  out.signals = { ...old.signals, ...rec.signals };
  for (const [k, v] of Object.entries(old.signals ?? {})) {
    if (typeof v === "number" && typeof out.signals[k] === "number") out.signals[k] = Math.max(v, out.signals[k]);
  }
  out.extra = { ...old.extra, ...rec.extra };
  const fresh = rec.groups ?? [];
  const kept = (old.groups ?? []).filter((g) => !EXCLUSIVE.some((family) => family.includes(g)
    && fresh.some((n) => family.includes(n) && (n !== "played" || g === "played"))));
  out.groups = [...new Set([...fresh, ...kept])];
  // a specific one makes the bare "played" redundant
  if (out.groups.includes("played") && EXCLUSIVE.some((f) => out.groups.some((g) => g !== "played" && f.includes(g)))) {
    out.groups = out.groups.filter((g) => g !== "played");
  }
  return out;
}

// What `import … --boost` added to an entry, which a re-import of the entry's
// own source doesn't know about and mustn't drop.
const BOOSTED = ["scrobbles", "scrobbleRank", "scrobbledOn"];
function keepBoost(old, rec) {
  if (!BOOSTED.some((k) => old.signals?.[k] !== undefined)) return rec;
  const signals = { ...rec.signals };
  for (const k of BOOSTED) if (old.signals[k] !== undefined && signals[k] === undefined) signals[k] = old.signals[k];
  const id = old.extra?.musicbrainz_id;
  const extra = id && !rec.extra?.musicbrainz_id ? { ...rec.extra, musicbrainz_id: id } : rec.extra;
  return { ...rec, signals, extra };
}

/**
 * Notes with `section` (markdown starting "## Heading") in them: in place of
 * a section under the same heading, or after everything else. The rest of
 * the notes stay as they were.
 */
export function withSection(body, section) {
  section = String(section ?? "").replace(/\r\n?/g, "\n").trim();
  const heading = section.match(/^##\s+(.+)$/m)?.[1].trim().toLowerCase();
  const text = String(body ?? "").replace(/\r\n?/g, "\n").replace(/\s+$/, "");
  const lines = text ? text.split("\n") : [];
  const isHeading = (l) => /^##\s+/.test(l) && l.replace(/^##\s+/, "").trim().toLowerCase() === heading;
  const start = heading ? lines.findIndex(isHeading) : -1;
  if (start < 0) return [text, section].filter(Boolean).join("\n\n") + "\n";
  // the section runs to the next heading of its level or above
  let end = lines.findIndex((l, i) => i > start && /^#{1,2}\s/.test(l));
  if (end < 0) end = lines.length;
  const before = lines.slice(0, start).join("\n").trimEnd();
  const after = lines.slice(end).join("\n").trim();
  return [before, section, after].filter(Boolean).join("\n\n") + "\n";
}

// line endings aside: a file checked out with Windows ones holds the same notes
const lf = (s) => String(s ?? "").replace(/\r\n?/g, "\n").trim();
export const sameNotes = (a, b) => lf(a) === lf(b);

/**
 * A record that adds to a book you have (`mode: "append-notes"`, like Kindle
 * highlights) rather than being one, in a collection that keeps notes.
 */
export const appends = (collection, rec) => rec.mode === "append-notes" && Boolean(collection.body) && Boolean(rec.notes);

/** The entry a record had under its source's older id (`oldId`), moved to its key now. Another creator's is left alone. */
function rekey(byKey, source, rec, key) {
  const old = source.oldId && entryKey({ ...rec, sourceId: source.oldId(rec) }, source.id);
  const entry = old && byKey.get(old);
  if (!entry || !sameCreator({ creator: norm(entry.record.creator) }, rec)) return undefined;
  byKey.delete(old);
  entry.key = key;
  byKey.set(key, entry);
  return entry;
}

/**
 * The entry for the same show from another source: one you follow in two apps
 * is one row. When either side has no host (OPML never does), the title is all
 * there is to go on, so it has to be the only entry with it, and not a skipped
 * one: a show you follow mustn't vanish behind another that shares its name.
 */
function sameShow(byKey, rec, sourceId) {
  const title = norm(rec.title);
  if (rec.kind !== "podcasts" || !title) return undefined;
  const named = [...byKey.values()].filter((e) => e.record.kind === "podcasts" && norm(e.record.title) === title);
  const others = named.filter(({ record: r }) => r.source !== (rec.source ?? sourceId)
    && !(r.extra?.feed && rec.extra?.feed && r.extra.feed !== rec.extra.feed));
  const host = norm(rec.creator);
  const sure = others.filter(({ record: r }) => host && norm(r.creator) && sameCreator({ creator: norm(r.creator) }, rec));
  if (sure.length) return sure.find((e) => e.state === "new") ?? sure[0];
  const [only] = others;
  return named.length === 1 && only?.state === "new" && !(host && norm(only.record.creator)) ? only : undefined;
}

/** Score an entry's record; a show from several apps (`apps`) takes the best of what each makes of it. */
function scoreEntry(source, rec) {
  return (rec.apps ?? []).filter((id) => id !== source?.id)
    .map((id) => scoreRecord(SOURCES.find((x) => x.id === id), rec))
    .reduce((best, x) => (x.score > best.score ? x : best), scoreRecord(source, rec));
}

/**
 * Put records in the inbox. Returns counts: added (new entries), suggested
 * (of those, scored to keep), already (in the collection), skippedBefore,
 * waiting (already in the inbox, refreshed).
 */
export async function fillInbox({ config, collection, source, records, dryRun = false }) {
  const library = await libraryIndex(collection);
  const work = (entries) => {
    const byKey = new Map(entries.map((e) => [e.key, e]));
    const counts = { added: 0, suggested: 0, already: 0, skippedBefore: 0, waiting: 0 };
    for (let rec of records) {
      if (!rec.title) continue;
      if (rec.rating) rec = { ...rec, rating: wholeStars(rec.rating) || undefined };
      const key = entryKey(rec, source.id);
      const known = byKey.get(key) ?? rekey(byKey, source, rec, key);
      // highlights for a book you have go into its notes, unless they're there already
      const target = appends(collection, rec) ? library.find(rec)?.item : undefined;
      if (target && sameNotes(withSection(target.body, rec.notes), target.body)) {
        counts.already++;
        if (known?.state === "new") byKey.delete(key);
        continue;
      }
      if (!target && library.has(rec)) {
        counts.already++;
        if (known?.state === "new") byKey.delete(key); // added by hand since
        continue;
      }
      const twin = known ? undefined : sameShow(byKey, rec, source.id);
      if (twin) {
        // the row stays its first app's, and gains what the other knows: plays, dates, groups, a host
        const from = twin.record.source;
        const apps = [...new Set([...(twin.record.apps ?? [from]), rec.source ?? source.id])];
        twin.record = { ...mergeRecords(rec, twin.record), apps };
        Object.assign(twin, scoreEntry(SOURCES.find((x) => x.id === from), twin.record));
        if (twin.state === "skipped") counts.skippedBefore++;
        else counts.waiting++;
        continue;
      }
      if (known && (source.merge || known.record.apps)) rec = mergeRecords(known.record, rec);
      else if (known) rec = keepBoost(known.record, rec);
      let { score, reasons } = scoreEntry(source, rec);
      const into = target ? { title: target.data[collection.titleField] } : undefined;
      if (into) reasons = [source.appendReason?.(rec) ?? "add to your notes"];
      if (known) {
        Object.assign(known, { record: rec, score, reasons });
        if (into) known.into = into;
        else delete known.into;
        if (known.state === "skipped") counts.skippedBefore++;
        else counts.waiting++;
        continue;
      }
      byKey.set(key, { key, record: rec, score, reasons, state: "new", added: today(), ...(into && { into }) });
      counts.added++;
      if (score >= SUGGEST) counts.suggested++;
    }
    return { entries: [...byKey.values()], result: counts };
  };
  if (dryRun) return work(await read(inboxFile(config, collection))).result;
  return change(config, collection, work);
}

// "(Deluxe Edition)", "[2011 Remaster]", " - EP": the same album, as far as matching goes
const EDITION = /\s*[([][^)\]]*\b(deluxe|remaster(ed)?|expanded|anniversary|bonus|special|edition|version)\b[^)\]]*[)\]]/gi;
const albumKey = (rec) => `${norm(rec.creator)}|${norm(String(rec.title ?? "").replace(EDITION, "").replace(/\s+-\s+(single|ep)$/i, ""))}`;

/**
 * Plays from a listening service (ListenBrainz) on entries already
 * in the inbox from other sources, matched by MusicBrainz id, then by artist
 * and album. Adds nothing new. Returns { matched, raised } counts.
 */
export async function boostInbox({ config, collection, source, records, dryRun = false }) {
  const byId = new Map();
  const byName = new Map();
  for (const r of records) {
    if (r.extra?.musicbrainz_id) byId.set(r.extra.musicbrainz_id, r);
    if (!byName.has(albumKey(r))) byName.set(albumKey(r), r);
  }
  const work = (entries) => {
    let matched = 0;
    let raised = 0;
    for (const e of entries) {
      if (e.record.source === source.id) continue;
      const id = e.record.extra?.musicbrainz_id;
      const hit = (id && byId.get(id)) || byName.get(albumKey(e.record));
      if (!hit) continue;
      matched++;
      e.record.signals = { ...e.record.signals, scrobbles: hit.signals.plays, scrobbleRank: hit.signals.rank, scrobbledOn: source.label.replace(/\s*\(.*\)$/, "") };
      if (!id && hit.extra?.musicbrainz_id) e.record.extra = { ...e.record.extra, musicbrainz_id: hit.extra.musicbrainz_id };
      const { score, reasons } = scoreEntry(SOURCES.find((x) => x.id === e.record.source), e.record);
      if (score > e.score) raised++;
      Object.assign(e, { score, reasons });
    }
    return { entries, result: { matched, raised } };
  };
  if (dryRun) return work(await read(inboxFile(config, collection))).result;
  return change(config, collection, work);
}

/** Mark entries skipped ("skipped") or back to "new". Returns how many changed. */
export function setState(config, collection, keys, state) {
  const asked = new Set(keys);
  return change(config, collection, (entries) => {
    // a book's row takes its waiting highlights with it
    const wanted = new Set(withFolded(collection, entries, keys));
    let n = 0;
    for (const e of entries) {
      if (wanted.has(e.key) && e.state !== state) {
        e.state = state;
        if (asked.has(e.key)) n++;
      }
    }
    return { entries, result: n };
  });
}

/**
 * Keep entries: write each to the collection (with a cover) and take it out
 * of the inbox. One failure doesn't stop the others.
 * Returns [{ key, ok, title, id } | { key, ok: false, title, error }], in `keys` order.
 */
export function keep(options) {
  // one at a time: the same row kept twice at once (two tabs, say) is added once
  return serially(`keep ${inboxFile(options.config, options.collection)}`, () => keepNow(options));
}

async function keepNow({ config, env = {}, collection, keys, overrides = {}, covers = true, onProgress = () => {} }) {
  const file = inboxFile(config, collection);
  const entries = await read(file);
  const byKey = new Map(entries.map((e) => [e.key, e]));
  const library = await libraryIndex(collection);
  const results = new Map();
  // a book's row brings its waiting highlights; they're answered for under the book's key
  const all = withFolded(collection, entries, keys);
  const asked = new Set(keys);
  const gone = new Set(); // keys to take out of the inbox
  const todo = [];
  const notes = []; // entries that add notes to a book, once the books are in

  // notes for books go last, so a book kept alongside them is there to take them
  const order = [...all].sort((a, b) => (appends(collection, byKey.get(a)?.record ?? {}) ? 1 : 0) - (appends(collection, byKey.get(b)?.record ?? {}) ? 1 : 0));
  for (const key of order) {
    const entry = byKey.get(key);
    const title = entry?.record.title ?? "";
    if (!entry) {
      results.set(key, { key, ok: false, title, error: "not in the inbox" });
      continue;
    }
    if (appends(collection, entry.record) && library.find(entry.record)) {
      notes.push({ key, entry });
      continue;
    }
    // highlights that came with their book's row wait for the book: never a book of their own
    if (!asked.has(key)) continue;
    if (library.same(entry.record)) {
      results.set(key, { key, ok: false, title, error: "already in your library" });
      gone.add(key);
      continue;
    }
    const blocked = blockedFor(collection, entry.record);
    if (blocked) {
      results.set(key, { key, ok: false, title, error: `${blocked.reason}: ${blocked.hint}` });
      continue;
    }
    let mapped;
    try {
      mapped = toValues(collection, entry.record, fieldOverrides(collection, overrides[key], entry.record));
    } catch (e) {
      results.set(key, { key, ok: false, title, error: e.message });
      continue;
    }
    if (mapped.skip) {
      results.set(key, { key, ok: false, title, error: `pick a ${mapped.field} for this one (${mapped.skip} isn't one of the options)` });
      continue;
    }
    Object.assign(mapped.values, milestonesFrom(collection, entry.record, overrides[key]));
    library.add(entry.record);
    todo.push({ key, entry, ...mapped });
  }

  // JSON collections put new items first: add oldest first to end up newest on top
  todo.sort((a, b) => when(a.entry.record).localeCompare(when(b.entry.record)));
  const wantCovers = covers && collection.imageField;
  let done = 0;
  const images = wantCovers
    ? await pool(todo, 4, async (t) => {
      // the cover the inbox already showed, when there is one; never the export's when it didn't load
      const own = t.entry.imageBroken ? "" : t.entry.record.image;
      const rec = { ...t.entry.record, image: own || t.entry.cover?.image || "" };
      // the inbox looked and found none: don't search again
      const url = t.entry.cover === null && !rec.image ? null : await fetchCover(collection, rec, env);
      onProgress(++done, todo.length, t.entry.record.title);
      return url;
    })
    : [];

  const store = new Store(collection);
  for (const [i, t] of todo.entries()) {
    if (images[i]) t.values[collection.imageField] = images[i];
    try {
      const item = await store.create(t.values, t.body);
      results.set(t.key, { key: t.key, ok: true, title: t.entry.record.title, id: item.id, cover: Boolean(images[i]) });
      gone.add(t.key);
    } catch (e) {
      results.set(t.key, { key: t.key, ok: false, title: t.entry.record.title, error: e.message });
    }
  }

  if (notes.length) {
    // looked up again: the books kept just now are in, and JSON items move
    const now = await libraryIndex(collection);
    for (const { key, entry } of notes) {
      const rec = entry.record;
      const item = now.find(rec)?.item;
      if (!item) {
        results.set(key, { key, ok: false, title: rec.title, error: "the book these go with isn't in your library" });
        continue;
      }
      try {
        const body = withSection(item.body, rec.notes);
        if (!sameNotes(body, item.body)) await store.update(item.id, {}, body, item.data[collection.titleField]);
        results.set(key, { key, ok: true, title: rec.title, id: item.id, cover: false, added: "notes" });
        gone.add(key);
      } catch (e) {
        results.set(key, { key, ok: false, title: rec.title, error: e.message });
      }
    }
  }

  if (gone.size) await change(config, collection, (entries) => ({ entries: entries.filter((e) => !gone.has(e.key)), result: null }));
  return keys.map((k) => results.get(k));
}

/**
 * Covers for the inbox's rows, looked up as they scroll into view. Exports
 * like Goodreads' have none, so this asks the collection's catalog, the way
 * keeping does, and remembers the answer on the entry (`cover`: { image,
 * thumb }, or null for none found) so each is looked up once; keeping reuses
 * it. `broken` names rows whose export cover didn't load in the page: those
 * ask the catalog too, and the entry remembers (`imageBroken`) to skip it.
 * Returns { [key]: thumb URL or "" }.
 */
export async function coversFor({ config, env = {}, collection, keys, broken = [], find = findCover, at = 6 }) {
  const file = inboxFile(config, collection);
  const byKey = new Map((await read(file)).map((e) => [e.key, e]));
  const found = new Map();
  const fresh = new Set(); // keys whose answer is new, to remember
  const nowBroken = new Set(broken.filter((k) => byKey.get(k)?.record.image && !byKey.get(k).imageBroken));
  await pool(keys.filter((k) => byKey.has(k)), at, async (key) => {
    const e = byKey.get(key);
    if (e.cover !== undefined && !nowBroken.has(key)) return found.set(key, e.cover);
    const r = e.record;
    if (r.image && !e.imageBroken && !nowBroken.has(key)) return found.set(key, { image: r.image, thumb: r.image });
    if (coverAtKeep(collection.catalog)) return; // looked up when kept
    // the page and the background warm-up may ask for the same row at once
    const id = `${file}\n${key}`;
    if (!lookups.has(id)) {
      lookups.set(id, find(collection.catalog, { title: r.title, creator: r.creator ?? "", year: r.year ?? "", id: "" }, env)
        .then((best) => (best ? { image: best.image, thumb: best.thumb || best.image } : null))
        .finally(() => lookups.delete(id)));
    }
    // a failed lookup (offline, rate limited) shows a blank tile and is tried again later
    const cover = await lookups.get(id).catch(() => undefined);
    if (cover !== undefined) {
      found.set(key, cover);
      fresh.add(key);
    }
  });
  if (fresh.size || nowBroken.size) {
    await change(config, collection, (entries) => {
      for (const e of entries) {
        if (nowBroken.has(e.key)) e.imageBroken = true;
        if (fresh.has(e.key)) e.cover = found.get(e.key);
      }
      return { entries, result: null };
    });
  }
  return Object.fromEntries(keys.map((k) => [k, found.get(k)?.thumb ?? ""]));
}

const lookups = new Map();
const WARM = 40; // rows warmed up ahead; about a screen and a half
const warming = new Set();

/**
 * Look up covers for the top of the inbox in the background, so they're there
 * when it opens. Gently: the catalogs limit how often they can be asked, and
 * the page asks for whatever you scroll to. One run per collection at a time;
 * it stops early if lookups keep failing.
 */
export async function warmCovers({ config, env = {}, collection, find = findCover }) {
  const file = inboxFile(config, collection);
  if (warming.has(file) || coverAtKeep(collection.catalog)) return;
  warming.add(file);
  try {
    const keys = sortEntries(await read(file))
      .filter((e) => e.state === "new")
      .slice(0, WARM)
      .filter((e) => e.cover === undefined && !e.record.image)
      .map((e) => e.key);
    let misses = 0;
    for (let i = 0; i < keys.length && misses < 3; i += 6) {
      const chunk = keys.slice(i, i + 6);
      const got = await coversFor({ config, env, collection, keys: chunk, find, at: 2 });
      misses = chunk.every((k) => !got[k]) ? misses + 1 : 0;
    }
  } catch {
    // covers are a nicety; the page still asks for the rows it shows
  } finally {
    warming.delete(file);
  }
}

/** How many entries wait in each collection's inbox: { [id]: { new, skipped } }. */
export async function inboxCounts(config) {
  const out = {};
  for (const c of config.collections) {
    const all = await read(inboxFile(config, c));
    // highlights shown on their book's row aren't rows of their own
    const folded = foldedNotes(c, all);
    const entries = all.filter((e) => !folded.has(e.key));
    out[c.id] = { new: entries.filter((e) => e.state === "new").length, skipped: entries.filter((e) => e.state === "skipped").length };
  }
  return out;
}
