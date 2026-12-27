// Last.fm: your top albums of all time. Since 1 December 2026 a Last.fm API
// key needs a Pro subscription for anything but scrobbling, so ListenBrainz
// is the way for everyone else (it can import your Last.fm history).
// Needs LASTFM_API_KEY and LASTFM_USER (or --user) in .env.
import { ImportError } from "../import/errors.js";
import { MIN_PLAYS, playsScore, rankPlays } from "./score.js";

const API = "https://ws.audioscrobbler.com/2.0/";
const UA = "ownshelf (+https://github.com/brockbenton/ownshelf)";
const PER_PAGE = 200;
const MAX_PAGES = 25;
// Last.fm's grey star, shown for albums with no art
const PLACEHOLDER = /2a96cbd8b46e442fc41c2b86b821562f/;
// error codes that mean the key itself won't do: invalid, suspended, or not allowed this method
const KEY_ERRORS = new Set([10, 26, 27]);

const PRO = "Last.fm now needs a Pro subscription for API keys; use ListenBrainz instead";

/** A message from Last.fm or the network, with the key taken out wherever it shows up. */
const scrub = (s, key) => (key ? String(s).split(key).join("…") : String(s));

function image(images) {
  const list = Array.isArray(images) ? images : [];
  const best = ["extralarge", "large", "medium"].map((size) => list.find((i) => i.size === size)?.["#text"]).find(Boolean);
  return best && !PLACEHOLDER.test(best) ? best : "";
}

export function toRecord(a) {
  const artist = (typeof a.artist === "object" ? a.artist?.name : a.artist) ?? "";
  const title = a.name ?? "";
  const mbid = a.mbid || "";
  return {
    kind: "albums",
    source: "lastfm",
    sourceId: mbid || `name:${artist.toLowerCase()}|${title.toLowerCase()}`,
    title,
    creator: artist,
    year: "",
    image: image(a.image),
    url: a.url ?? "",
    signals: { plays: Number(a.playcount) || 0 },
    extra: mbid ? { musicbrainz_id: mbid } : {},
    groups: [],
  };
}

async function page(http, env, n) {
  const key = env.LASTFM_API_KEY.trim();
  const params = new URLSearchParams({ method: "user.gettopalbums", user: env.LASTFM_USER.trim(), period: "overall", limit: String(PER_PAGE), page: String(n), api_key: key, format: "json" });
  let res;
  let data;
  try {
    res = await http(`${API}?${params}`, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30000) });
    data = await res.json().catch(() => null);
  } catch (e) {
    throw new ImportError(`couldn't reach Last.fm (${scrub(e.message, key)})`);
  }
  if (data?.error) {
    const said = scrub(data.message ?? "", key);
    if (KEY_ERRORS.has(Number(data.error)) || /\b(pro|subscri)/i.test(said)) throw new ImportError(`${PRO} (Last.fm said: ${said || `error ${data.error}`})`);
    if (Number(data.error) === 6) throw new ImportError(`there's no Last.fm user called "${env.LASTFM_USER.trim()}"`);
    throw new ImportError(`Last.fm said: ${said || `error ${data.error}`}`);
  }
  if (!res.ok || !data?.topalbums) throw new ImportError(`Last.fm answered HTTP ${res.status}`);
  return data.topalbums;
}

export const lastfm = {
  id: "lastfm",
  label: "Last.fm (Pro)",
  kinds: ["albums"],
  needs: ["LASTFM_API_KEY", "LASTFM_USER"],
  user: "LASTFM_USER",
  groups: ["most played"],
  more: "",

  async fetch(env, { http = fetch } = {}) {
    const albums = [];
    for (let n = 1; n <= MAX_PAGES; n++) {
      const top = await page(http, env, n);
      const got = Array.isArray(top.album) ? top.album : top.album ? [top.album] : [];
      albums.push(...got);
      const pages = Number(top["@attr"]?.totalPages) || 1;
      // most played first: stop once they're passing listens
      if (n >= pages || !got.length || (Number(got.at(-1).playcount) || 0) < MIN_PLAYS) break;
    }
    const records = rankPlays(albums.map(toRecord).filter((r) => r.title && r.signals.plays >= MIN_PLAYS));
    for (const r of records) if (r.signals.rank >= 0.9) r.groups.push("most played");
    return records;
  },

  score: (r) => playsScore(r.signals?.plays ?? 0, r.signals?.rank, ""),
};
