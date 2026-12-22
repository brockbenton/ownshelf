// Films from The Movie Database. Needs a free key:
// https://www.themoviedb.org/settings/api  ->  TMDB_TOKEN (the "API Read Access Token")
// or TMDB_API_KEY (the shorter v3 key). Either works.
import { getJson } from "./http.js";

const IMG = "https://image.tmdb.org/t/p/w780";

export const tmdb = {
  ready: (env) => Boolean(env.TMDB_TOKEN || env.TMDB_API_KEY),
  missing: "Film search needs a free TMDB key. Add TMDB_TOKEN to .env (themoviedb.org → settings → API).",

  async search(q, env) {
    const params = new URLSearchParams({ query: q, include_adult: "false" });
    const init = {};
    if (env.TMDB_TOKEN) init.headers = { Authorization: `Bearer ${env.TMDB_TOKEN}` };
    else params.set("api_key", env.TMDB_API_KEY);
    const data = await getJson(`https://api.themoviedb.org/3/search/movie?${params}`, init);
    return (data.results ?? []).slice(0, 20).map((m) => ({
      id: String(m.id),
      title: m.title,
      creator: m.original_title && m.original_title !== m.title ? m.original_title : "",
      year: (m.release_date ?? "").slice(0, 4),
      image: m.poster_path ? IMG + m.poster_path : "",
      isbn: "",
      pages: "",
      description: m.overview ?? "",
      url: `https://www.themoviedb.org/movie/${m.id}`,
    }));
  },
};
