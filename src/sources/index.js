// Every place history can come from. A source is either a file reader
// (detect + read) or an account (needs + fetch), and ranks its own records
// (score). See the shape in goodreads.js; records look like:
//
//   { kind, source, sourceId, title, creator, year, isbn, pages, rating, status,
//     started, finished, watched, listened, notes, image, url,
//     signals: { playtimeHours, plays, liked, ... }, extra: { <hidden field>: value },
//     groups: ["read", "favorites"] }
//
// sourceId is stable within its source, so a re-import finds the same entry.
// groups are the source's own categories (shelves, lists, playlists), most
// important first; the inbox lets you browse and pick by them.
import { ImportError } from "../import/errors.js";
import { NEUTRAL, playsScore } from "./score.js";
import { goodreads } from "./goodreads.js";
import { letterboxd } from "./letterboxd.js";
import { opml } from "./opml.js";
import { spotify } from "./spotify.js";
import { appleMusic } from "./apple-music.js";
import { listenbrainz } from "./listenbrainz.js";
import { steam } from "./steam.js";
import { youtube } from "./youtube.js";
import { audible } from "./audible.js";
import { kindleLibrary, kindleHighlights } from "./kindle.js";
import { csv } from "./csv.js";

/** In detection order: the first whose detect() says yes reads the file. The catch-all CSV goes last. */
export const SOURCES = [goodreads, letterboxd, opml, spotify, appleMusic, listenbrainz, steam, youtube, audible, kindleLibrary, kindleHighlights, csv];

/** What a kind of record lands in, by catalog (or by collection id when there's no catalog for it). */
export const KINDS = {
  books: { catalogs: ["openlibrary"] },
  films: { catalogs: ["tmdb"] },
  tv: { catalogs: ["tmdb-tv"] },
  albums: { catalogs: ["musicbrainz"] },
  podcasts: { catalogs: ["applepodcasts"] },
  games: { catalogs: ["igdb"] },
  channels: { collection: "channels" },
  videos: { collection: "videos" },
};

export function getSource(id) {
  const s = SOURCES.find((x) => x.id === id);
  if (!s) throw new ImportError(`unknown source "${id}" (use ${SOURCES.map((x) => x.id).join(", ")})`);
  return s;
}

/** The file source that recognizes these bytes. `name` is the file's name, when known. */
export function detectSource(buf, name = "") {
  if (buf.length === 0) throw new ImportError("the file is empty");
  const s = SOURCES.find((x) => x.detect?.(buf, name));
  if (!s) throw new ImportError(`couldn't tell what kind of export ${name || "this file"} is`);
  return s;
}

const kindOf = (source, records) => (source.kinds.length === 1 ? source.kinds[0] : records[0]?.kind ?? "any");

/**
 * A reader returns its records, or { records, notes } when there's something
 * to tell the user about the file (what it left out, and why).
 */
const unwrap = (out) => (Array.isArray(out) ? { records: out, notes: [] } : { records: out?.records ?? [], notes: out?.notes ?? [] });

/** Read an export file. `from` names the source instead of detecting it. Returns { source, kind, records, notes }. */
export async function readFileSource(buf, { name = "", from } = {}) {
  if (buf.length === 0) throw new ImportError("the file is empty");
  const source = from ? getSource(from) : detectSource(buf, name);
  if (!source.read) throw new ImportError(`${source.label} is an account, not a file: run \`npx ownshelf import ${source.id}\``);
  const { records, notes } = unwrap(await source.read(buf, name));
  return { source, kind: kindOf(source, records), records, notes };
}

/**
 * Fetch from an account source. Missing keys are a clear error that names
 * them. `options.user` fills the source's username key (`source.user`).
 */
export async function fetchAccountSource(id, env = {}, options = {}) {
  const source = getSource(id);
  if (!source.fetch) throw new ImportError(`${source.label} reads a file: run \`npx ownshelf import <file>\``);
  // `--user <name>` stands in for the source's username key
  if (options.user && source.user) env = { ...env, [source.user]: String(options.user) };
  const missing = (source.needs ?? []).filter((k) => !env[k]);
  if (missing.length) {
    const or = source.user && missing.includes(source.user) ? " (or --user <name>)" : "";
    throw new ImportError(`${source.label} needs ${missing.join(" and ")} in .env${or}`);
  }
  const { records, notes } = unwrap(await source.fetch(env, options));
  return { source, kind: kindOf(source, records), records, notes };
}

/**
 * A source's score for a record, clamped, with a neutral fallback. Plays
 * counted elsewhere (`import listenbrainz --boost`) can raise it.
 */
export function scoreRecord(source, rec) {
  const r = source?.score?.(rec) ?? NEUTRAL;
  let score = Math.max(0, Math.min(1, Number(r.score) || 0));
  const reasons = Array.isArray(r.reasons) ? r.reasons.map(String) : [];
  const s = rec?.signals ?? {};
  if (s.scrobbles > 0) {
    const boost = playsScore(s.scrobbles, s.scrobbleRank, s.scrobbledOn);
    score = Math.max(score, boost.score);
    for (const why of boost.reasons) if (!reasons.includes(why)) reasons.push(why);
  }
  return { score, reasons };
}
