// Games from IGDB (owned by Twitch). Needs a free Twitch app:
// https://dev.twitch.tv/console/apps  ->  IGDB_CLIENT_ID and IGDB_CLIENT_SECRET
import { getJson } from "./http.js";

let token = null; // { value, expires }

async function accessToken(env) {
  if (token && token.expires > Date.now() + 60_000) return token.value;
  const params = new URLSearchParams({
    client_id: env.IGDB_CLIENT_ID,
    client_secret: env.IGDB_CLIENT_SECRET,
    grant_type: "client_credentials",
  });
  const data = await getJson(`https://id.twitch.tv/oauth2/token?${params}`, { method: "POST" });
  token = { value: data.access_token, expires: Date.now() + data.expires_in * 1000 };
  return token.value;
}

export const igdb = {
  ready: (env) => Boolean(env.IGDB_CLIENT_ID && env.IGDB_CLIENT_SECRET),
  // what adding searches, for the line under the collection's name
  label: "IGDB",
  about: "search IGDB",
  missing: "searching all games needs a free Twitch app. add IGDB_CLIENT_ID and IGDB_CLIENT_SECRET to .env (dev.twitch.tv/console/apps). using Steam until then.",
  setup: {
    title: "searching Steam only",
    body: "to search every game on every platform, make a free Twitch app, add {keys} to .env, then restart ownshelf.",
    keys: ["IGDB_CLIENT_ID", "IGDB_CLIENT_SECRET"],
    link: { href: "https://dev.twitch.tv/console/apps", label: "make a Twitch app" },
  },

  async search(q, env) {
    const query = [
      `search "${q.replace(/["\\]/g, "")}";`,
      "fields name,first_release_date,cover.image_id,summary,url,involved_companies.developer,involved_companies.company.name;",
      "where version_parent = null;",
      "limit 20;",
    ].join(" ");
    const games = await getJson("https://api.igdb.com/v4/games", {
      method: "POST",
      headers: {
        "Client-ID": env.IGDB_CLIENT_ID,
        Authorization: `Bearer ${await accessToken(env)}`,
        "Content-Type": "text/plain",
      },
      body: query,
    });
    return games.map((g) => ({
      id: String(g.id),
      title: g.name,
      creator: (g.involved_companies ?? []).filter((c) => c.developer).map((c) => c.company?.name).filter(Boolean).join(", "),
      year: g.first_release_date ? String(new Date(g.first_release_date * 1000).getUTCFullYear()) : "",
      image: g.cover?.image_id ? `https://images.igdb.com/igdb/image/upload/t_cover_big_2x/${g.cover.image_id}.jpg` : "",
      isbn: "",
      pages: "",
      description: g.summary ?? "",
      url: g.url ?? "",
    }));
  },
};
