// Podcasts from the Apple Podcasts directory. Free, no key.
import { getJson } from "./http.js";

export const big = (url) => url?.replace(/\/\d+x\d+bb\.(jpg|png|webp)$/, "/1200x1200bb.jpg") ?? "";

export const applepodcasts = {
  ready: () => true,
  missing: null,
  // what adding searches, for the line under the collection's name
  label: "Apple Podcasts",
  about: "search Apple Podcasts",

  async search(q) {
    const params = new URLSearchParams({ term: q, media: "podcast", entity: "podcast", limit: "20" });
    const data = await getJson(`https://itunes.apple.com/search?${params}`);
    return (data.results ?? []).map((p) => ({
      id: String(p.collectionId),
      title: p.collectionName,
      creator: p.artistName ?? "",
      year: (p.releaseDate ?? "").slice(0, 4), // the latest episode
      image: big(p.artworkUrl600 ?? p.artworkUrl100),
      thumb: p.artworkUrl100 ?? "",
      isbn: "",
      pages: "",
      description: (p.genres ?? []).filter((g) => g !== "Podcasts").join(", "),
      url: p.collectionViewUrl ?? "",
    }));
  },
};
