// Catalog search. Every catalog returns the same shape so the config's
// `from` mapping works the same everywhere:
//   { id, title, creator, year, image, isbn, pages, description, url }
import { openlibrary } from "./openlibrary.js";
import { tmdb, tmdbTv } from "./tmdb.js";
import { musicbrainz } from "./musicbrainz.js";
import { applepodcasts } from "./applepodcasts.js";
import { igdb } from "./igdb.js";
import { steam } from "./steam.js";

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
  try {
    return { source: chosen.name, results: await chosen.catalog.search(q, env, options) };
  } catch (e) {
    throw new CatalogError(`${chosen.name} search failed: ${e.message}`);
  }
}
