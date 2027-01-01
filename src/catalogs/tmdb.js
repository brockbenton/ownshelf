// Films and TV from The Movie Database. Needs a free key:
// https://www.themoviedb.org/settings/api  ->  TMDB_TOKEN (the "API Read Access Token")
// or TMDB_API_KEY (the shorter v3 key). Either works.
import { getJson } from "./http.js";

const IMG = "https://image.tmdb.org/t/p/w780";

/** Auth for a TMDB request: a bearer header, or the key as a query param. */
export function tmdbAuth(env) {
  return env.TMDB_TOKEN
    ? { init: { headers: { Authorization: `Bearer ${env.TMDB_TOKEN}` } }, params: {} }
    : { init: {}, params: { api_key: env.TMDB_API_KEY } };
}

function catalog(kind) {
  const tv = kind === "tv";
  return {
    ready: (env) => Boolean(env.TMDB_TOKEN || env.TMDB_API_KEY),
    // what adding searches, for the line under the collection's name
    label: "TMDB",
    about: "search TMDB",
    missing: `${tv ? "TV" : "film"} search needs a free TMDB key. add TMDB_TOKEN to .env (themoviedb.org → settings → API).`,
    // the same, for the admin to show as a callout
    setup: {
      title: `${tv ? "TV" : "film"} search needs a TMDB key`,
      // {keys} is where the key names go
      body: "it's free. add {keys} to .env in your site folder, then restart ownshelf.",
      keys: ["TMDB_TOKEN"],
      link: { href: "https://www.themoviedb.org/settings/api", label: "get a key" },
    },

    async search(q, env) {
      const auth = tmdbAuth(env);
      const params = new URLSearchParams({ query: q, include_adult: "false", ...auth.params });
      const data = await getJson(`https://api.themoviedb.org/3/search/${kind}?${params}`, auth.init);
      return (data.results ?? []).slice(0, 20).map((m) => {
        const title = tv ? m.name : m.title;
        const original = tv ? m.original_name : m.original_title;
        return {
          id: String(m.id),
          title,
          // the original title, when it really differs ("Perfect Days" vs "PERFECT DAYS" doesn't)
          creator: original && original.toLowerCase() !== String(title).toLowerCase() ? original : "",
          year: ((tv ? m.first_air_date : m.release_date) ?? "").slice(0, 4),
          image: m.poster_path ? IMG + m.poster_path : "",
          isbn: "",
          pages: "",
          description: m.overview ?? "",
          url: `https://www.themoviedb.org/${kind}/${m.id}`,
        };
      });
    },
  };
}

export const tmdb = catalog("movie");
export const tmdbTv = catalog("tv");
