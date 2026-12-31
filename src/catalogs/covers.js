// Cover candidates for the picker. Catalog results often carry one small or
// odd-edition cover; this gathers several, best first, so you can choose.
//   [{ image, thumb, source, label }]
import { getJson } from "./http.js";
import { tmdbAuth } from "./tmdb.js";
import { big } from "./applepodcasts.js";
import { mbJson } from "./musicbrainz.js";
import { lookupChannel, parseChannel } from "./channels.js";
import { parseLink, lookup } from "./oembed.js";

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

// Apple's search allows about 20 requests a minute and answers 403 past
// that: rest it for a minute and let the other sources answer meanwhile.
let appleRestUntil = 0;

async function appleBooks({ title, creator }) {
  if (Date.now() < appleRestUntil) throw new Error("apple books is resting");
  const term = [title, creator].filter(Boolean).join(" ");
  let data;
  try {
    data = await getJson(`https://itunes.apple.com/search?${new URLSearchParams({ term, entity: "ebook", limit: "40" })}`);
  } catch (err) {
    if (/HTTP (403|429)/.test(err.message)) appleRestUntil = Date.now() + 60_000;
    throw err;
  }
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
  let work = /^\/works\/OL\d+W$/.test(id ?? "") ? id : null;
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

const tmdbPosters = (kind) => async ({ id, title, year }, env) => {
  if (!(env.TMDB_TOKEN || env.TMDB_API_KEY)) return [];
  const { init: auth, params: key } = tmdbAuth(env);
  let show = /^\d+$/.test(id ?? "") ? id : null;
  if (!show) {
    const yearKey = kind === "tv" ? "first_air_date_year" : "year";
    const params = new URLSearchParams({ query: title, ...(year ? { [yearKey]: year } : {}), ...key });
    show = (await getJson(`https://api.themoviedb.org/3/search/${kind}?${params}`, auth)).results?.[0]?.id;
  }
  if (!show) return [];
  const params = new URLSearchParams({ include_image_language: "en,null", ...key });
  const data = await getJson(`https://api.themoviedb.org/3/${kind}/${show}/images?${params}`, auth);
  return (data.posters ?? []).slice(0, 16).map((p) => ({
    image: `https://image.tmdb.org/t/p/original${p.file_path}`,
    thumb: `https://image.tmdb.org/t/p/w342${p.file_path}`,
    source: "tmdb",
    label: `${p.width}×${p.height}`,
  }));
};

// ---------- games ----------

async function steamArt({ title }) {
  const data = await getJson(`https://store.steampowered.com/api/storesearch/?${new URLSearchParams({ term: title, cc: "us", l: "en" })}`);
  const cdn = "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps";
  return (data.items ?? [])
    .filter((i) => i.type === "app" && sameTitle(i.name.replace(/[™®]/g, ""), title))
    .slice(0, 4)
    .map((i) => ({ image: `${cdn}/${i.id}/library_600x900_2x.jpg`, thumb: `${cdn}/${i.id}/library_600x900.jpg`, source: "steam", label: i.name.replace(/[™®]/g, "") }));
}

// ---------- music ----------

/**
 * `deadline`: when the caller stops waiting (findCover's thumbnails), so the
 * lookup gives up its place in MusicBrainz's line then too. Without one (the
 * cover picker, which someone is waiting on) it waits, ahead of the thumbnails.
 */
async function coverArtArchive({ id, title, creator }, env, { deadline } = {}) {
  let group = /^[0-9a-f-]{36}$/.test(id ?? "") ? id : null;
  if (!group) {
    const query = `releasegroup:"${title.replace(/"/g, "")}"` + (creator ? ` AND artist:"${creator.replace(/"/g, "")}"` : "");
    const wait = deadline ? { stale: () => Date.now() > deadline } : { urgent: true };
    group = (await mbJson(`https://musicbrainz.org/ws/2/release-group?${new URLSearchParams({ query, fmt: "json", limit: "1" })}`, wait))?.["release-groups"]?.[0]?.id;
  }
  if (!group) return [];
  const data = await getJson(`https://coverartarchive.org/release-group/${group}`).catch(() => ({ images: [] }));
  return (data.images ?? [])
    .filter((i) => i.front)
    .map((i) => ({ image: i.thumbnails?.["1200"] ?? i.image, thumb: i.thumbnails?.["500"] ?? i.thumbnails?.large ?? i.image, source: "cover art archive", label: "" }));
}

async function appleAlbums({ title, creator }) {
  const term = [title, creator].filter(Boolean).join(" ");
  const data = await getJson(`https://itunes.apple.com/search?${new URLSearchParams({ term, entity: "album", limit: "20" })}`);
  return (data.results ?? [])
    .filter((r) => r.artworkUrl100 && sameTitle(r.collectionName.replace(/\s*[-–]\s*(single|ep)$/i, ""), title))
    .slice(0, 6)
    .map((r) => ({ image: big(r.artworkUrl100), thumb: r.artworkUrl100.replace(/\/\d+x\d+bb\./, "/300x300bb."), source: "apple music", label: [r.artistName, r.releaseDate?.slice(0, 4)].filter(Boolean).join(" · ") }));
}

// ---------- podcasts ----------

async function applePodcastArt({ title }) {
  const data = await getJson(`https://itunes.apple.com/search?${new URLSearchParams({ term: title, media: "podcast", entity: "podcast", limit: "10" })}`);
  return (data.results ?? [])
    // shows often carry the host's name ("Dan Carlin's Hardcore History")
    .filter((r) => r.artworkUrl100 && (sameTitle(r.collectionName, title) || norm(r.collectionName).includes(norm(title))))
    .slice(0, 4)
    .map((r) => ({ image: big(r.artworkUrl600 ?? r.artworkUrl100), thumb: r.artworkUrl100, source: "apple podcasts", label: r.artistName ?? "" }));
}

// ---------- channels ----------

/** A channel's avatar, from its page; `url` is the record's link to the channel. */
async function channelAvatar({ url }) {
  const found = parseChannel(url);
  if (!found?.url || found.type === "video") return [];
  const c = await lookupChannel(found);
  return c.image ? [{ image: c.image, thumb: c.image, source: c.site.toLowerCase(), label: c.title }] : [];
}

// ---------- featured links ----------

/** A featured link's thumbnail, from its provider; `url` is the record's link. */
async function linkThumbnail({ url }) {
  const link = parseLink(url);
  if (!link) return [];
  const r = await lookup(link);
  const big = r.image ? [{ image: r.image, thumb: r.thumb || r.image, source: link.provider, label: "" }] : [];
  return r.thumb && r.thumb !== r.image ? [...big, { image: r.thumb, thumb: r.thumb, source: link.provider, label: "smaller" }] : big;
}

/**
 * Catalogs whose art is only looked up when an item is kept, not for the
 * inbox's thumbnails: a channel page is about 1 MB, and a Takeout brings
 * hundreds of channels.
 */
export const coverAtKeep = (catalog) => catalog === "channels";

const SOURCES = {
  openlibrary: [appleBooks, openLibraryEditions],
  tmdb: [tmdbPosters("movie")],
  "tmdb-tv": [tmdbPosters("tv")],
  musicbrainz: [coverArtArchive, appleAlbums],
  applepodcasts: [applePodcastArt],
  igdb: [steamArt],
  steam: [steamArt],
  channels: [channelAvatar],
  oembed: [linkThumbnail],
};

/**
 * The first cover any source finds, for a thumbnail that shouldn't wait on
 * the slowest source. null when every source answered and none had one;
 * throws when one failed and none had one, so the answer isn't remembered.
 */
export async function findCover(catalog, query, env) {
  const sources = SOURCES[catalog] ?? [];
  if (!query.title || !sources.length) return null;
  const NONE = new Error("no cover");
  try {
    const deadline = Date.now() + 6000;
    return await within(6000, Promise.any(sources.map(async (s) => {
      const [best] = await s(query, env, { deadline });
      if (!best) throw NONE;
      return best;
    })));
  } catch (err) {
    if (err.errors?.every((e) => e === NONE)) return null;
    throw err.errors?.find((e) => e !== NONE) ?? err;
  }
}

/** The promise, or a rejection after ms: a slow source shouldn't hold things up. */
export function within(ms, promise) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), ms); })])
    .finally(() => clearTimeout(timer));
}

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
