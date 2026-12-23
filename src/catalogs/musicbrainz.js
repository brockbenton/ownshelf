// Albums from MusicBrainz, with art from the Cover Art Archive. Free, no key.
// https://musicbrainz.org/doc/MusicBrainz_API/Search
import { getJson } from "./http.js";

// MusicBrainz allows about one request a second per client.
let last = Promise.resolve();
export async function mbJson(url) {
  const mine = last;
  last = mine.then(() => new Promise((r) => setTimeout(r, 1100)));
  await mine;
  try {
    return await getJson(url);
  } catch (e) {
    if (e.message !== "HTTP 503") throw e;
    await new Promise((r) => setTimeout(r, 2000)); // throttled: one more try
    return getJson(url);
  }
}

export const musicbrainz = {
  ready: () => true,
  missing: null,

  async search(q) {
    const params = new URLSearchParams({ query: q, fmt: "json", limit: "20" });
    const data = await mbJson(`https://musicbrainz.org/ws/2/release-group?${params}`);
    return (data["release-groups"] ?? [])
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
