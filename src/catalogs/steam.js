// Games from the Steam store. No key needed, but only covers games on Steam.
// Used for games until IGDB keys are set.
import { getJson } from "./http.js";

export const CDN = "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps";

export const steam = {
  ready: () => true,
  missing: null,
  // what adding searches, for the line under the collection's name
  label: "the Steam store",
  about: "search the Steam store",

  async search(q) {
    const data = await getJson(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(q)}&cc=us&l=en`);
    return (data.items ?? [])
      // storesearch also returns soundtracks, artbooks and DLC as "app"
      .filter((i) => i.type === "app" && !/\b(soundtrack|ost|artbook|art book|dlc|season pass|demo)\b/i.test(i.name))
      .map((i) => ({
        id: String(i.id),
        title: i.name.replace(/[™®]/g, "").trim(),
        creator: "",
        year: "",
        // the tall library art; the result list shows a fallback if a game lacks it
        image: `${CDN}/${i.id}/library_600x900.jpg`,
        thumb: i.tiny_image,
        isbn: "",
        pages: "",
        description: "",
        url: `https://store.steampowered.com/app/${i.id}/`,
      }));
  },
};
