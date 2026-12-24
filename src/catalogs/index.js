// Catalog search. Every catalog returns the same shape so the config's
// `from` mapping works the same everywhere:
//   { id, title, creator, year, image, isbn, pages, description, url }
import { openlibrary } from "./openlibrary.js";
import { tmdb, tmdbTv } from "./tmdb.js";
import { musicbrainz } from "./musicbrainz.js";
import { applepodcasts } from "./applepodcasts.js";
import { igdb } from "./igdb.js";
import { steam } from "./steam.js";
import { suggest } from "./spelling.js";

const CATALOGS = { openlibrary, tmdb, "tmdb-tv": tmdbTv, igdb, steam, musicbrainz, applepodcasts };

export class CatalogError extends Error {}

/** The catalog to use for a collection, given which keys are set. */
export function pick(name, env) {
  // IGDB needs Twitch keys; without them, games fall back to Steam.
  if (name === "igdb" && !igdb.ready(env)) return { catalog: steam, name: "steam", note: igdb.missing };
  const catalog = CATALOGS[name];
  if (!catalog) return null;
  return { catalog, name, note: catalog.ready(env) ? null : catalog.missing };
}

export async function search(name, query, env, options = {}) {
  const chosen = pick(name, env);
  if (!chosen) return { source: null, results: [] };
  if (!chosen.catalog.ready(env)) throw new CatalogError(chosen.note);
  const q = String(query ?? "").trim().slice(0, 200);
  if (!q) return { source: chosen.name, results: [] };
  let results;
  try {
    results = await chosen.catalog.search(q, env, options);
  } catch (e) {
    throw new CatalogError(`${chosen.name} search failed: ${e.message}`);
  }
  if (results.length) return { source: chosen.name, results };

  // Nothing found: maybe it's misspelled. Try the likely spelling once.
  try {
    const corrected = await suggest(q);
    if (corrected) {
      const retry = await chosen.catalog.search(corrected, env, options);
      if (retry.length) return { source: chosen.name, results: retry, corrected };
    }
  } catch {
    // the spelling check is a bonus; no results is still a fine answer
  }
  return { source: chosen.name, results: [] };
}
