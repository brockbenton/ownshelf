// Cover candidates for the picker. Catalog results often carry one small or
// odd-edition cover; this gathers several, best first, so you can choose.
//   [{ image, thumb, source, label }]
import { getJson } from "./http.js";

// Spin-offs that search results are full of
const JUNK = /\b(summary|study guide|analysis of|reader'?s guide|workbook|sparknotes|cliffs ?notes|quicklet|lesson plans?|box ?set|bundle|collection|books? \d+\s*[-–]\s*\d+)\b/i;

const norm = (s) => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").split(":")[0].replace(/\(.*?\)/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** Does a candidate's title look like the book we're after? */
function sameTitle(candidate, wanted) {
  const a = norm(candidate);
  const b = norm(wanted);
  if (!a || !b) return false;
  return a === b || a.startsWith(b + " ") || b.startsWith(a + " ") || a.replace(/^the /, "") === b.replace(/^the /, "");
}

// ---------- books ----------

async function appleBooks({ title, creator }) {
  const term = [title, creator].filter(Boolean).join(" ");
  const data = await getJson(`https://itunes.apple.com/search?${new URLSearchParams({ term, entity: "ebook", limit: "40" })}`);
  return (data.results ?? [])
    .filter((r) => r.artworkUrl100 && sameTitle(r.trackName, title) && !(JUNK.test(r.trackName) && !JUNK.test(title)))
    // the edition most people bought is almost always the real one
    .sort((a, b) => (b.userRatingCount ?? 0) - (a.userRatingCount ?? 0))
    .slice(0, 8)
    .map((r) => ({
      image: r.artworkUrl100.replace(/\/\d+x\d+bb\.(jpg|png)$/, "/1200x1200bb.jpg"),
      thumb: r.artworkUrl100.replace(/\/\d+x\d+bb\.(jpg|png)$/, "/300x300bb.jpg"),
      source: "apple books",
      label: [r.artistName, r.releaseDate?.slice(0, 4)].filter(Boolean).join(" · "),
    }));
}

async function openLibraryEditions({ title, creator, id }) {
  let work = typeof id === "string" && id.startsWith("/works/") ? id : null;
  if (!work) {
    const params = new URLSearchParams({ title, fields: "key", limit: "1" });
    if (creator) params.set("author", creator);
    work = (await getJson(`https://openlibrary.org/search.json?${params}`)).docs?.[0]?.key;
  }
  if (!work) return [];
  const data = await getJson(`https://openlibrary.org${work}/editions.json?limit=60`);
  const seen = new Set();
  const out = [];
  for (const e of data.entries ?? []) {
    const cover = (e.covers ?? []).find((c) => c > 0);
    if (!cover || seen.has(cover)) continue;
    seen.add(cover);
    out.push({
      image: `https://covers.openlibrary.org/b/id/${cover}-L.jpg`,
      thumb: `https://covers.openlibrary.org/b/id/${cover}-M.jpg`,
      source: "open library",
      label: [e.publishers?.[0], e.publish_date].filter(Boolean).join(" · "),
    });
    if (out.length >= 12) break;
  }
  return out;
}

// ---------- films ----------

async function tmdbPosters({ id, title, year }, env) {
  if (!(env.TMDB_TOKEN || env.TMDB_API_KEY)) return [];
  const auth = env.TMDB_TOKEN ? { headers: { Authorization: `Bearer ${env.TMDB_TOKEN}` } } : {};
  const key = env.TMDB_TOKEN ? {} : { api_key: env.TMDB_API_KEY };
  let movie = id;
  if (!movie) {
    const params = new URLSearchParams({ query: title, ...(year ? { year } : {}), ...key });
    movie = (await getJson(`https://api.themoviedb.org/3/search/movie?${params}`, auth)).results?.[0]?.id;
  }
  if (!movie) return [];
  const params = new URLSearchParams({ include_image_language: "en,null", ...key });
  const data = await getJson(`https://api.themoviedb.org/3/movie/${movie}/images?${params}`, auth);
  return (data.posters ?? []).slice(0, 16).map((p) => ({
    image: `https://image.tmdb.org/t/p/original${p.file_path}`,
    thumb: `https://image.tmdb.org/t/p/w342${p.file_path}`,
    source: "tmdb",
    label: `${p.width}×${p.height}`,
  }));
}

// ---------- games ----------

async function steamArt({ title }) {
  const data = await getJson(`https://store.steampowered.com/api/storesearch/?${new URLSearchParams({ term: title, cc: "us", l: "en" })}`);
  const cdn = "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps";
  return (data.items ?? [])
    .filter((i) => i.type === "app" && sameTitle(i.name.replace(/[™®]/g, ""), title))
    .slice(0, 4)
    .map((i) => ({ image: `${cdn}/${i.id}/library_600x900_2x.jpg`, thumb: `${cdn}/${i.id}/library_600x900.jpg`, source: "steam", label: i.name.replace(/[™®]/g, "") }));
}

const SOURCES = {
  openlibrary: [appleBooks, openLibraryEditions],
  tmdb: [tmdbPosters],
  igdb: [steamArt],
  steam: [steamArt],
};

/** catalog: the collection's catalog name. Sources that fail are skipped. */
export async function findCovers(catalog, query, env) {
  const sources = SOURCES[catalog] ?? [];
  if (!query.title) return [];
  const results = await Promise.allSettled(sources.map((s) => s(query, env)));
  const seen = new Set();
  return results
    .flatMap((r) => (r.status === "fulfilled" ? r.value : []))
    .filter((c) => !seen.has(c.image) && seen.add(c.image));
}
