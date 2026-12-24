// Albums from MusicBrainz, with art from the Cover Art Archive. Free, no key.
// https://musicbrainz.org/doc/MusicBrainz_API/Search
import { getJson } from "./http.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// MusicBrainz allows about one request a second per client, and answers 503
// when it's throttling us or just busy. (Tests shorten these.)
export const timing = { gap: 1100, retryWaits: [2000, 4000] };

// Requests take turns, a gap apart.
let last = Promise.resolve();
function turn() {
  const mine = last;
  last = mine.then(() => sleep(timing.gap));
  return mine;
}

/** GET a MusicBrainz URL in turn. `stale()` lets a caller give up its place before each try. */
export async function mbJson(url, { stale = () => false } = {}) {
  for (let attempt = 0; ; attempt++) {
    await turn();
    if (stale()) return null;
    try {
      return await getJson(url);
    } catch (e) {
      if (e.message !== "HTTP 503") throw e;
      if (attempt === timing.retryWaits.length) throw new Error("the server is busy; try again in a moment");
      await sleep(timing.retryWaits[attempt]);
    }
  }
}

// Search-as-you-type sends a search per pause; only the newest one is worth
// a turn, since the admin ignores answers to older ones.
let latestSearch = 0;

export const musicbrainz = {
  ready: () => true,
  missing: null,

  async search(q) {
    const mine = ++latestSearch;
    const params = new URLSearchParams({ query: q, fmt: "json", limit: "20" });
    const data = await mbJson(`https://musicbrainz.org/ws/2/release-group?${params}`, { stale: () => mine !== latestSearch });
    return (data?.["release-groups"] ?? [])
      // albums and EPs first; singles and bootlegs crowd results otherwise
      .sort((a, b) => rank(a) - rank(b))
      .map((g) => ({
        id: g.id,
        title: g.title,
        creator: (g["artist-credit"] ?? []).map((a) => (a.name ?? a.artist?.name ?? "") + (a.joinphrase ?? "")).join("").trim(),
        year: (g["first-release-date"] ?? "").slice(0, 4),
        image: `https://coverartarchive.org/release-group/${g.id}/front-500`,
        isbn: "",
        pages: "",
        description: [g["primary-type"], ...(g["secondary-types"] ?? [])].filter(Boolean).join(" · "),
        url: `https://musicbrainz.org/release-group/${g.id}`,
      }));
  },
};

const rank = (g) => (g["primary-type"] === "Album" ? 0 : g["primary-type"] === "EP" ? 1 : 2) + (g["secondary-types"]?.length ? 1 : 0);
