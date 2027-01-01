// Albums from MusicBrainz, with art from the Cover Art Archive. Free, no key.
// https://musicbrainz.org/doc/MusicBrainz_API/Search
import { getJson } from "./http.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// MusicBrainz allows about one request a second per client, and answers 503
// when it's throttling us or just busy. (Tests shorten these.)
export const timing = { gap: 1100, retryWaits: [2000, 4000] };

// Requests take turns, a gap apart. Urgent ones (a search someone is
// waiting on) go ahead of the rest (covers for the inbox, looked up in the
// background), so a long run of cover lookups can't starve the search box.
const queue = []; // { go, urgent, stale }
let pumping = false;
async function pump() {
  if (pumping) return;
  pumping = true;
  while (queue.length) {
    const next = queue.shift();
    // one that has given up is let go without a request, so it costs no gap
    if (next.stale()) { next.go(false); continue; }
    next.go(true);
    await sleep(timing.gap);
  }
  pumping = false;
}
/** Wait for a turn: true when it comes, false if `stale()` said to give up first. */
function turn(urgent, stale) {
  return new Promise((go) => {
    // after the other urgent ones, ahead of everything else
    const at = urgent ? queue.findIndex((w) => !w.urgent) : -1;
    queue.splice(at < 0 ? queue.length : at, 0, { go, urgent, stale });
    pump();
  });
}

/**
 * GET a MusicBrainz URL in turn. `stale()` lets a caller give up its place
 * before each try (and get null); `urgent` goes ahead of background lookups.
 */
export async function mbJson(url, { stale = () => false, urgent = false } = {}) {
  for (let attempt = 0; ; attempt++) {
    if (!(await turn(urgent, stale))) return null;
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
  // what adding searches, for the line under the collection's name
  label: "MusicBrainz",
  about: "search MusicBrainz",

  async search(q) {
    const mine = ++latestSearch;
    const params = new URLSearchParams({ query: q, fmt: "json", limit: "20" });
    const data = await mbJson(`https://musicbrainz.org/ws/2/release-group?${params}`, { stale: () => mine !== latestSearch, urgent: true });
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
