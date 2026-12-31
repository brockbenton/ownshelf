// Apple Music (or iTunes) library: on a Mac, Music → File → Library → Export
// Library… saves an XML property list. iTunes on Windows makes the same file.
//
// Tracks are grouped into albums by album artist (or artist) and album, with
// their plays, dates and ratings added up. Podcast episodes are grouped into
// shows. Films, TV, music videos, audiobooks and voice memos are left out.
import { isZip } from "./util.js";
import { parsePlist } from "./xml.js";
import { spread } from "./score.js";
import { ImportError } from "../import/errors.js";

const NOT_MUSIC = ["Movie", "TV Show", "Music Video", "Has Video"];
const isVoiceMemo = (t) => /voice memo/i.test(t.Genre ?? "") || /^voice memos$/i.test(t.Album ?? "");
const isAudiobook = (t) => /audiobook|audible/i.test(t.Kind ?? "") || /audiobook/i.test(t.Genre ?? "");
const isPodcast = (t) => t.Podcast === true || /^podcasts?$/i.test(t.Genre ?? "");
const day = (s) => (String(s ?? "").match(/^\d{4}-\d{2}-\d{2}/) ?? [""])[0];
const key = (...parts) => parts.map((p) => String(p ?? "").toLowerCase().normalize("NFKC").replace(/\s+/g, " ").trim()).join("|");
// Apple rates 0–100 in steps of 20; computed ratings are Apple's guesses, not yours
const stars = (n) => Math.round((n / 20) * 2) / 2;

/** Albums and shows, in the library's order, with their tracks. */
function group(tracks) {
  const groups = new Map();
  for (const t of tracks) {
    if (!t || typeof t !== "object" || !t.Album) continue;
    if (NOT_MUSIC.some((k) => t[k] === true) || isVoiceMemo(t) || isAudiobook(t)) continue;
    const kind = isPodcast(t) ? "podcasts" : "albums";
    const artist = (kind === "albums" && t["Album Artist"]) || t.Artist || "";
    const k = `${kind}:${key(artist, t.Album)}`;
    if (!groups.has(k)) groups.set(k, { k, kind, artist, album: t.Album, tracks: [] });
    groups.get(k).tracks.push(t);
  }
  return [...groups.values()];
}

function rating(tracks) {
  const album = tracks.find((t) => t["Album Rating"] > 0 && !t["Album Rating Computed"]);
  if (album) return stars(album["Album Rating"]);
  const own = tracks.filter((t) => t.Rating > 0 && !t["Rating Computed"]).map((t) => t.Rating);
  return own.length ? stars(own.reduce((a, b) => a + b, 0) / own.length) : undefined;
}

function toRecord(g) {
  const { tracks } = g;
  const plays = tracks.reduce((n, t) => n + (Number(t["Play Count"]) || 0), 0);
  const played = tracks.map((t) => day(t["Play Date UTC"])).filter(Boolean).sort();
  const added = tracks.map((t) => day(t["Date Added"])).filter(Boolean).sort();
  const year = tracks.map((t) => t.Year).find((y) => y > 0);
  return {
    kind: g.kind,
    source: "apple-music",
    // from what makes it an album (kind, artist, title), not from a track's
    // id: tracks get deleted and Track IDs change between exports, and a new
    // id would bring a skipped album back as new
    sourceId: g.k,
    title: g.album,
    creator: g.artist,
    year: year ? String(year) : "",
    rating: rating(tracks),
    started: added[0] ?? "",
    listened: played.at(-1) ?? "",
    signals: g.kind === "podcasts"
      ? { plays, episodes: tracks.length, episodesPlayed: tracks.filter((t) => t["Play Count"] > 0).length }
      : { plays, tracks: tracks.length },
    extra: {},
  };
}

/** Each record's place in the spread of play counts, per kind, and the inbox's groups. */
function rank(records) {
  const albums = records.filter((r) => r.kind === "albums" && r.signals.plays > 0);
  const at = spread(albums.map((r) => r.signals.plays));
  for (const r of albums) r.signals.rank = at(r.signals.plays);
  for (const r of records) {
    r.groups = [
      r.signals.rank >= 0.75 ? "most played" : null,
      r.signals.plays ? "played" : "never played",
      r.rating ? "rated" : null,
      r.kind === "albums" && r.signals.tracks === 1 ? "single tracks" : null,
    ].filter(Boolean);
  }
  return records;
}

export const appleMusic = {
  id: "apple-music",
  label: "Apple Music (Library.xml)",
  short: "Apple Music",
  kinds: ["albums", "podcasts"],
  export: "Music on a Mac → File → Library → Export Library…",
  groups: ["most played", "played", "rated", "never played", "single tracks"],
  more: "",

  detect(buf) {
    if (isZip(buf)) return false;
    const head = buf.toString("utf8", 0, 4000);
    return /<plist[\s>]/.test(head) && /<key>(Library Persistent ID|Tracks|Music Folder)<\/key>/.test(head);
  },

  read(buf) {
    const root = parsePlist(buf.toString("utf8"));
    if (!root || typeof root.Tracks !== "object") throw new ImportError("this property list has no Tracks: export it from Music → File → Library → Export Library…");
    return rank(group(Object.values(root.Tracks)).map(toRecord));
  },

  score(r) {
    const s = r.signals ?? {};
    if (r.kind === "podcasts") {
      // like a podcast app's: by episodes you've played
      const n = s.episodesPlayed ?? 0;
      const episodes = `${n} episode${n === 1 ? "" : "s"} played`;
      if (n > 10) return { score: 0.9, reasons: [episodes] };
      if (n > 0) return { score: 0.6, reasons: [episodes] };
      return { score: 0.5, reasons: ["in your library"] };
    }
    const plays = s.plays ?? 0;
    const reasons = [];
    let score;
    if (plays && s.rank >= 0.75) score = 0.9;
    else if (plays && s.rank >= 0.5) score = 0.7;
    else if (plays) score = 0.5;
    else score = 0.3;
    if (plays) reasons.push(`${plays} play${plays === 1 ? "" : "s"}`);
    else reasons.push("never played");
    if (r.rating) {
      reasons.push(`rated ${r.rating}★`);
      if (r.rating >= 4) score = Math.max(score, 0.8);
      else if (r.rating <= 2) score = Math.min(score, 0.4);
    }
    // one song saved from a playlist isn't an album you have
    if (r.kind === "albums" && s.tracks === 1) {
      reasons.push("1 track in library");
      if (!(r.rating >= 4)) score = Math.min(score, 0.3);
    }
    if (s.rank >= 0.75 && plays) reasons.unshift("among your most played");
    return { score, reasons };
  },
};
