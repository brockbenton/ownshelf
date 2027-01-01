// Steam: the games you own, with playtime and achievements, from Steam's Web
// API. Needs STEAM_API_KEY (free, steamcommunity.com/dev/apikey) and STEAM_ID
// (a SteamID64, or your profile's URL) in .env, and a profile whose game
// details are public. The key goes only to api.steampowered.com and never
// into a message.
import { ImportError } from "../import/errors.js";
import { pool } from "./util.js";
import { CDN } from "../catalogs/steam.js";
import { scoreGame } from "./score.js";

const API = "https://api.steampowered.com";
const UA = "ownshelf (+https://github.com/brockbenton/ownshelf)";
const DAY = 86400000;
const PRIVATE = "Steam returned no games: set Profile → Privacy → Game details to Public";

/** What the user put in STEAM_ID: { id } for a SteamID64, or { vanity } for a custom URL's name. */
export function parseSteamId(raw) {
  const s = String(raw ?? "").trim().replace(/\/+$/, "");
  // anywhere in a link copied from Steam: /profiles/<id>/games, /<id>/inventory, ?id=…
  let m = s.match(/(?:^|[^\d])(7656\d{13})(?!\d)/) || s.match(/^(\d{17})$/);
  if (m) return { id: m[1] };
  m = s.match(/(?:^|\/)id\/([^/?#]+)/);
  if (m) return { vanity: decodeURIComponent(m[1]) };
  if (/^[\w-]{2,32}$/.test(s) && !/^\d+$/.test(s)) return { vanity: s };
  throw new ImportError("STEAM_ID should be your SteamID64 (17 digits) or your profile's URL (steamcommunity.com/id/<name> or /profiles/<id>)");
}

/** A caller for Steam's API that keeps the key out of anything it says. */
function steamApi(http, key) {
  const hide = (text) => String(text ?? "").split(key).join("…");
  return async (route, params, { quiet = false } = {}) => {
    const url = `${API}/${route}/?${new URLSearchParams({ key, ...params, format: "json" })}`;
    let res;
    try {
      res = await http(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30000) });
    } catch (e) {
      // quiet: one game's achievements that don't come back cost that game its achievements, not the whole import
      if (quiet) return { ok: false, failed: true, status: 0, body: null };
      throw new ImportError(`couldn't reach Steam (${hide(e.message)})`);
    }
    // quiet: an answer that's an error is still an answer (achievements for a game without any),
    // but a busy or broken Steam (429, 5xx) is a failure, so it can be told apart and reported
    if (quiet && (res.status === 429 || res.status >= 500)) return { ok: false, failed: true, status: res.status, body: null };
    if (!res.ok && !quiet) {
      if (res.status === 401 || res.status === 403) throw new ImportError("Steam turned down STEAM_API_KEY: check it at steamcommunity.com/dev/apikey");
      if (res.status === 429) throw new ImportError("Steam says too many requests: wait a few minutes and try again");
      throw new ImportError(`Steam answered HTTP ${res.status}`);
    }
    try {
      return { ok: res.ok, status: res.status, body: JSON.parse(await res.text()) };
    } catch {
      // not JSON: a page from a revoked key, a proxy or an outage, not Steam saying the game has no achievements
      if (quiet) return { ok: false, failed: true, status: res.status, body: null };
      throw new ImportError("Steam sent something that isn't JSON");
    }
  };
}

async function steamId(call, raw) {
  const { id, vanity } = parseSteamId(raw);
  if (id) return id;
  const { body } = await call("ISteamUser/ResolveVanityURL/v1", { vanityurl: vanity });
  const r = body?.response ?? {};
  if (r.success !== 1 || !/^\d{17}$/.test(String(r.steamid))) throw new ImportError(`Steam has no profile at steamcommunity.com/id/${vanity}`);
  return String(r.steamid);
}

const FAILED = Symbol("failed");

/**
 * { done, total, list: [{ name, done }] } for one game, null when it has none (or Steam won't say),
 * or FAILED when Steam didn't answer (busy, down, unreachable).
 */
async function achievements(call, steamid, appid) {
  const { ok, failed, body } = await call("ISteamUserStats/GetPlayerAchievements/v1", { steamid, appid, l: "en" }, { quiet: true });
  if (failed) return FAILED;
  const got = body?.playerstats;
  if (!ok || !got?.success || !Array.isArray(got.achievements) || !got.achievements.length) return null;
  const list = got.achievements.map((a) => ({ name: String(a.name || a.apiname || "").trim(), done: a.achieved === 1 }));
  return { done: list.filter((a) => a.done).length, total: list.length, list: list.filter((a) => a.name) };
}

const isoDay = (t) => new Date(t).toISOString().slice(0, 10);

/** One owned game as a record. `now` is a timestamp, for "played lately". */
export function toRecord(g, ach, now = Date.now()) {
  const appid = String(g.appid);
  const minutes = Number(g.playtime_forever) || 0;
  const last = Number(g.rtime_last_played) > 0 ? g.rtime_last_played * 1000 : 0;
  const share = ach?.total ? ach.done / ach.total : 0;
  // owned but never started: the backlog
  const status = share >= 0.9 ? "finished" : last && now - last <= 60 * DAY ? "playing" : !minutes ? "backlog" : "";
  return {
    kind: "games",
    source: "steam",
    sourceId: appid,
    title: String(g.name ?? "").replace(/[™®]/g, "").trim(),
    creator: "",
    year: "",
    status,
    // Steam can't tell a game you finished from one you stopped: triage asks
    ...(!status && { askStatus: true }),
    image: `${CDN}/${appid}/library_600x900.jpg`,
    url: `https://store.steampowered.com/app/${appid}/`,
    signals: {
      playtimeHours: Math.round((minutes / 60) * 10) / 10,
      ...(last && { lastPlayed: isoDay(last) }),
      ...(ach && { achievements: { done: ach.done, total: ach.total } }),
    },
    // the names, for "add achievements as milestones" in triage
    ...(ach?.list.length && { achievements: ach.list }),
    extra: { steam_appid: appid },
    groups: [minutes ? (status === "playing" ? "played lately" : "played") : "never played"],
  };
}

export const steam = {
  id: "steam",
  label: "Steam",
  kinds: ["games"],
  needs: ["STEAM_API_KEY", "STEAM_ID"],
  export: "the games you own, with playtime and achievements",
  groups: ["played lately", "played", "never played"],
  more: "",
  // a tile in the admin's import dialog (it needs no username, only keys)
  admin: true,
  keysLink: { href: "https://steamcommunity.com/dev/apikey", label: "get a Steam key" },

  async fetch(env, { http = fetch, progress = () => {}, now = Date.now() } = {}) {
    const call = steamApi(http, String(env.STEAM_API_KEY).trim());
    const steamid = await steamId(call, env.STEAM_ID);
    const { body } = await call("IPlayerService/GetOwnedGames/v1", { steamid, include_appinfo: 1, include_played_free_games: 1 });
    const games = (body?.response?.games ?? []).filter((g) => g.appid && g.name);
    if (!games.length) throw new ImportError(PRIVATE);
    // achievements only for games played over an hour: the rest can't have many
    const played = games.filter((g) => g.playtime_forever > 60);
    let done = 0;
    const found = await pool(played, 4, async (g) => {
      const a = await achievements(call, steamid, g.appid);
      progress(++done, played.length);
      return a;
    });
    const failed = found.filter((a) => a === FAILED).length;
    const byApp = new Map(played.map((g, i) => [g.appid, found[i] === FAILED ? null : found[i]]));
    const records = games.map((g) => toRecord(g, byApp.get(g.appid) ?? null, now));
    const notes = [];
    if (failed) notes.push(`no achievements for ${failed.toLocaleString("en-US")} game${failed === 1 ? "" : "s"}, because Steam didn't answer: import again later to fill them in`);
    // only when Steam answered every time: with some unanswered, a quiet rest is no sign of privacy settings
    const hidden = played.length && !failed && found.every((a) => a === null);
    if (hidden) notes.push("Steam didn't share any achievements: if you have some, set Profile → Privacy → Game details to Public");
    return { records, notes };
  },

  score: scoreGame,
};
