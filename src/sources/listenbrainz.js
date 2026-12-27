// ListenBrainz: free, open listening history from MetaBrainz (the people
// behind MusicBrainz). A user's stats are public, so all it needs is the
// username: `ownshelf import listenbrainz --user <name>`, or
// LISTENBRAINZ_USER in .env. It can import a whole Last.fm history, and
// track Spotify as you go.
import { ImportError } from "../import/errors.js";
import { MIN_PLAYS, playsScore, rankPlays } from "./score.js";

const API = "https://api.listenbrainz.org/1";
const UA = "ownshelf (+https://github.com/brockbenton/ownshelf)";
// the most the stats routes give at once (tests make it smaller)
export const paging = { size: 1000 };
const MAX_PAGES = 10;

export function toRecord(g) {
  const id = g.release_group_mbid ?? "";
  const artist = g.artist_name ?? "";
  const title = g.release_group_name ?? "";
  const image = id ? `https://coverartarchive.org/release-group/${id}/front-500`
    : g.caa_release_mbid && g.caa_id ? `https://coverartarchive.org/release/${g.caa_release_mbid}/${g.caa_id}-500.jpg` : "";
  return {
    kind: "albums",
    source: "listenbrainz",
    sourceId: id || `name:${artist.toLowerCase()}|${title.toLowerCase()}`,
    title,
    creator: artist,
    year: "",
    image,
    url: id ? `https://musicbrainz.org/release-group/${id}` : "",
    signals: { plays: Number(g.listen_count) || 0 },
    extra: id ? { musicbrainz_id: id } : {},
    groups: [],
  };
}

async function page(http, user, offset, token) {
  const url = `${API}/stats/user/${encodeURIComponent(user)}/release-groups?range=all_time&count=${paging.size}&offset=${offset}`;
  let res;
  try {
    res = await http(url, { headers: { "User-Agent": UA, ...(token && { Authorization: `Token ${token}` }) }, signal: AbortSignal.timeout(30000) });
  } catch (e) {
    throw new ImportError(`couldn't reach ListenBrainz (${e.message})`);
  }
  if (res.status === 204) return null; // not calculated yet
  if (res.status === 404) throw new ImportError(`there's no ListenBrainz user called "${user}"`);
  if (res.status === 401 || res.status === 403) throw new ImportError(`ListenBrainz won't show ${user}'s stats: they may be private (set LISTENBRAINZ_TOKEN in .env if they're yours)`);
  if (!res.ok) throw new ImportError(`ListenBrainz answered HTTP ${res.status}`);
  const text = await res.text();
  if (!text.trim()) return null;
  try {
    return JSON.parse(text).payload ?? null;
  } catch {
    throw new ImportError("ListenBrainz sent something that isn't JSON");
  }
}

export const listenbrainz = {
  id: "listenbrainz",
  label: "ListenBrainz",
  kinds: ["albums"],
  needs: ["LISTENBRAINZ_USER"],
  user: "LISTENBRAINZ_USER",
  groups: ["most played"],
  more: "",

  async fetch(env, { http = fetch } = {}) {
    const user = env.LISTENBRAINZ_USER.trim();
    const groups = [];
    let total = 0;
    for (let n = 0; n < MAX_PAGES; n++) {
      const p = await page(http, user, n * paging.size, env.LISTENBRAINZ_TOKEN);
      if (!p) {
        if (n === 0) throw new ImportError("ListenBrainz hasn't calculated your stats yet; try again later");
        break;
      }
      const got = p.release_groups ?? [];
      total = p.total_release_group_count ?? 0;
      groups.push(...got);
      // sorted most played first: stop once they're passing listens
      if (got.length < paging.size || (got.at(-1)?.listen_count ?? 0) < MIN_PLAYS || groups.length >= total) break;
    }
    // the same album can come twice when MusicBrainz doesn't know it: add up its plays
    const byId = new Map();
    for (const g of groups) {
      if (!g.release_group_name || !(g.listen_count > 0)) continue;
      const r = toRecord(g);
      const known = byId.get(r.sourceId);
      if (known) known.signals.plays += r.signals.plays;
      else byId.set(r.sourceId, r);
    }
    const records = rankPlays([...byId.values()].filter((r) => r.signals.plays >= MIN_PLAYS));
    for (const r of records) if (r.signals.rank >= 0.9) r.groups.push("most played");
    // ListenBrainz keeps stats for your top 1,000 or so; the rest are listened to less
    const notes = total > groups.length && (groups.at(-1)?.listen_count ?? 0) >= MIN_PLAYS
      ? [`ListenBrainz's stats cover your ${groups.length.toLocaleString("en-US")} most played albums of ${total.toLocaleString("en-US")}; the rest are left out`]
      : [];
    return { records, notes };
  },

  score: (r) => playsScore(r.signals?.plays ?? 0, r.signals?.rank, ""),
};
