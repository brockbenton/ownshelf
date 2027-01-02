// Catalog search. Every catalog returns the same shape so the config's
// `from` mapping works the same everywhere:
//   { id, title, creator, year, image, isbn, pages, description, url }
import { openlibrary } from "./openlibrary.js";
import { tmdb, tmdbTv } from "./tmdb.js";
import { musicbrainz } from "./musicbrainz.js";
import { applepodcasts } from "./applepodcasts.js";
import { igdb } from "./igdb.js";
import { steam } from "./steam.js";
import { channels } from "./channels.js";
import { oembed } from "./oembed.js";
import { suggest } from "./spelling.js";

const CATALOGS = { openlibrary, tmdb, "tmdb-tv": tmdbTv, igdb, steam, musicbrainz, applepodcasts, channels, oembed };

export class CatalogError extends Error {}

/** The catalog to use for a collection, given which keys are set. */
export function pick(name, env) {
  // IGDB needs Twitch keys; without them, games fall back to Steam.
  if (name === "igdb" && !igdb.ready(env)) return { catalog: steam, name: "steam", note: igdb.missing, setup: igdb.setup };
  const catalog = CATALOGS[name];
  if (!catalog) return null;
  const ready = catalog.ready(env);
  return { catalog, name, note: ready ? null : catalog.missing, setup: ready ? null : catalog.setup ?? null };
}

// Searches that found something, remembered a while: typing the same thing
// again (or reopening the add dialog) answers at once, and MusicBrainz isn't
// asked again. Empty answers aren't kept: a search typed past comes back
// empty on purpose, and a catalog may just have been slow.
let newest = 0; // counts searches, so one typed past isn't taken further
const recent = new Map(); // key -> { at, value }
export const searchCache = { ttl: 15 * 60_000, max: 300, clear: () => recent.clear() };

function remember(key, value) {
  recent.delete(key);
  recent.set(key, { at: Date.now(), value });
  while (recent.size > searchCache.max) recent.delete(recent.keys().next().value); // the oldest
  return value;
}

export async function search(name, query, env, options = {}) {
  const chosen = pick(name, env);
  if (!chosen) return { source: null, results: [] };
  if (!chosen.catalog.ready(env)) throw new CatalogError(chosen.note);
  const q = String(query ?? "").trim().slice(0, 200);
  if (!q) return { source: chosen.name, results: [] };
  // too short for this catalog: no request, and the admin says to keep typing
  const min = chosen.catalog.minLength ?? 1;
  if (q.length < min) return { source: chosen.name, results: [], tooShort: min };
  // catalogs that take a pasted link say what to paste
  if (chosen.catalog.accepts && !chosen.catalog.accepts(q)) return { source: chosen.name, results: [], hint: chosen.catalog.hint };
  // a pasted link keeps its case: YouTube ids are case-sensitive
  const typed = chosen.catalog.accepts ? q : q.toLowerCase().replace(/\s+/g, " ");
  const key = `${chosen.name}\n${options.language ?? ""}\n${typed}`;
  const mine = ++newest;
  const hit = recent.get(key);
  if (hit && Date.now() - hit.at < searchCache.ttl) return remember(key, hit.value);
  const found = await searchCatalog(chosen, q, env, options, () => mine !== newest);
  return found.results.length ? remember(key, found) : found;
}

async function searchCatalog(chosen, q, env, options, stale) {
  let results;
  try {
    results = await chosen.catalog.search(q, env, options);
  } catch (e) {
    throw new CatalogError(`${chosen.name} search failed: ${e.message}`);
  }
  if (results.length || chosen.catalog.accepts) return { source: chosen.name, results };

  // Someone still typing isn't misspelling, and a retry now would take the
  // newer search's turn.
  if (stale()) return { source: chosen.name, results: [] };
  // Nothing found: maybe it's misspelled. Try the likely spelling once.
  try {
    const corrected = await suggest(q);
    if (corrected && !stale()) {
      const retry = await chosen.catalog.search(corrected, env, options);
      if (retry.length) return { source: chosen.name, results: retry, corrected };
    }
  } catch {
    // the spelling check is a bonus; no results is still a fine answer
  }
  return { source: chosen.name, results: [] };
}
