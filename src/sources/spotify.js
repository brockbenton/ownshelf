// Spotify: Account → Privacy settings → Download your data. Two packages,
// each a zip (or the JSON files from one):
//
// - Account data (a few days): YourLibrary.json, with your saved albums and
//   followed shows, and StreamingHistory_music_*.json / _podcast_*.json, a
//   year of plays. The music history names songs and artists but not albums.
// - Extended streaming history (up to 30 days): Streaming_History_Audio_*.json
//   (endsong_*.json in older ones), every play since the account began, with
//   the album and show.
//
// Saved albums and followed shows come in, and so do albums and shows you
// played a lot without saving them. Only the files named above are read.
import path from "node:path";
import { readZip } from "../import/zip.js";
import { ImportError } from "../import/errors.js";
import { isZip } from "./util.js";

const LIBRARY = /^YourLibrary\.json$/i;
const EXTENDED = /^(Streaming_History_Audio_.*|endsong_\d+)\.json$/i;
const ACCOUNT_MUSIC = /^StreamingHistory(_music)?_?\d+\.json$/i;
const ACCOUNT_PODCAST = /^StreamingHistory_podcast_?\d+\.json$/i;
const ours = (name) => [LIBRARY, EXTENDED, ACCOUNT_MUSIC, ACCOUNT_PODCAST].some((re) => re.test(path.basename(name)));

// Spotify counts a stream once it's played for 30 seconds
const PLAY_MS = 30_000;
// albums you never saved come in when you've played several of their songs for a while
const UNSAVED_ALBUM = { minutes: 30, tracks: 3 };
const UNFOLLOWED_SHOW = { minutes: 60 };

const key = (...parts) => parts.map((p) => String(p ?? "").toLowerCase().normalize("NFKC").replace(/\s+/g, " ").trim()).join("|");
const openUrl = (uri) => {
  const m = String(uri ?? "").match(/^spotify:(album|show|episode|track|artist):([A-Za-z0-9]+)$/);
  return m ? `https://open.spotify.com/${m[1]}/${m[2]}` : "";
};

/** What a JSON file is, from its contents: "library", "extended", "music", "podcast" or null. */
function classify(data) {
  if (data && !Array.isArray(data) && typeof data === "object") {
    return ["albums", "shows", "tracks"].some((k) => Array.isArray(data[k])) ? "library" : null;
  }
  const first = Array.isArray(data) ? data.find((x) => x && typeof x === "object") : null;
  if (!first) return Array.isArray(data) ? "empty" : null;
  if ("ms_played" in first) return "extended";
  if ("msPlayed" in first) return "podcastName" in first ? "podcast" : "artistName" in first ? "music" : null;
  return null;
}

function parse(buf, name) {
  try {
    return JSON.parse(buf.toString("utf8").replace(/^\uFEFF/, ""));
  } catch {
    throw new ImportError(`${name || "the file"} isn't valid JSON`);
  }
}

/** Every play and save in the files, gathered per album and per show. */
function gather(files) {
  const albums = new Map();
  const shows = new Map();
  const seen = { library: false, history: false, music: 0 };
  const album = (artist, title) => {
    const k = key(artist, title);
    if (!albums.has(k)) albums.set(k, { k, artist, title, ms: 0, plays: 0, tracks: new Set(), savedTracks: 0, dates: [] });
    return albums.get(k);
  };
  const show = (name) => {
    const k = key(name);
    if (!shows.has(k)) shows.set(k, { k, name, ms: 0, plays: 0, dates: [] });
    return shows.get(k);
  };
  const played = (x, ms, date) => {
    x.ms += ms;
    if (ms >= PLAY_MS) x.plays++;
    if (date) x.dates.push(date);
  };

  for (const { name, data } of files) {
    const what = classify(data);
    if (what === "library") {
      seen.library = true;
      for (const a of data.albums ?? []) {
        if (!a?.album) continue;
        Object.assign(album(a.artist, a.album), { saved: true, uri: a.uri });
      }
      for (const t of data.tracks ?? []) if (t?.album && albums.has(key(t.artist, t.album))) albums.get(key(t.artist, t.album)).savedTracks++;
      for (const s of data.shows ?? []) {
        if (!s?.name) continue;
        Object.assign(show(s.name), { followed: true, uri: s.uri, publisher: s.publisher ?? "" });
      }
    } else if (what === "extended") {
      seen.history = true;
      for (const r of data) {
        const ms = Number(r?.ms_played) || 0;
        const date = String(r?.ts ?? "").slice(0, 10);
        if (r?.episode_show_name) played(show(r.episode_show_name), ms, date);
        else if (r?.master_metadata_album_album_name && r.master_metadata_album_artist_name) {
          const a = album(r.master_metadata_album_artist_name, r.master_metadata_album_album_name);
          played(a, ms, date);
          if (r.master_metadata_track_name && ms >= PLAY_MS) a.tracks.add(r.master_metadata_track_name);
        }
      }
    } else if (what === "podcast") {
      seen.history = true;
      for (const r of data) if (r?.podcastName) played(show(r.podcastName), Number(r.msPlayed) || 0, String(r.endTime ?? "").slice(0, 10));
    } else if (what === "music") {
      seen.music += data.length;
    } else if (what !== "empty") {
      throw new ImportError(`${name} doesn't look like a Spotify file`);
    }
  }
  return { albums: [...albums.values()], shows: [...shows.values()], seen };
}

/** Where each value sits in the spread of all of them: 0 (least) up to just under 1 (most). */
function ranks(values) {
  const sorted = values.filter((v) => v > 0).sort((a, b) => a - b);
  return (v) => (v > 0 ? sorted.findIndex((x) => x >= v) / sorted.length : undefined);
}

function toRecords({ albums, shows, seen }) {
  const albumRank = ranks(albums.map((a) => a.ms));
  const showRank = ranks(shows.map((s) => s.ms));
  const listening = (x) => {
    const dates = x.dates.filter(Boolean).sort();
    const minutes = Math.round(x.ms / 60_000);
    return {
      started: dates[0] ?? "",
      listened: dates.at(-1) ?? "",
      signals: seen.history ? { minutes, plays: x.plays } : {},
    };
  };

  const out = [];
  for (const a of albums) {
    const keepIt = a.saved || (a.ms >= UNSAVED_ALBUM.minutes * 60_000 && a.tracks.size >= UNSAVED_ALBUM.tracks);
    if (!keepIt) continue;
    const l = listening(a);
    const rank = albumRank(a.ms);
    if (seen.library) l.signals.saved = Boolean(a.saved);
    if (a.savedTracks) l.signals.savedTracks = a.savedTracks;
    if (rank !== undefined) l.signals.rank = Math.round(rank * 100) / 100;
    out.push({
      kind: "albums", source: "spotify", sourceId: `album:${a.k}`,
      title: a.title, creator: a.artist, year: "",
      ...l,
      url: openUrl(a.uri),
      extra: a.uri ? { spotify_uri: a.uri } : {},
      // "not saved" only when the library was read; the history alone can't tell
      groups: [a.saved ? "saved albums" : seen.library ? "played, not saved" : "played", ...(rank >= 0.75 ? ["most played"] : [])],
    });
  }
  for (const s of shows) {
    if (!s.followed && s.ms < UNFOLLOWED_SHOW.minutes * 60_000) continue;
    const l = listening(s);
    const rank = showRank(s.ms);
    if (seen.library) l.signals.followed = Boolean(s.followed);
    if (rank !== undefined) l.signals.rank = Math.round(rank * 100) / 100;
    out.push({
      kind: "podcasts", source: "spotify", sourceId: `show:${s.k}`,
      title: s.name, creator: s.publisher ?? "", year: "",
      ...l,
      url: openUrl(s.uri),
      extra: s.uri ? { spotify_uri: s.uri } : {},
      groups: [s.followed ? "followed shows" : seen.library ? "played, not followed" : "played"],
    });
  }
  return out;
}

function notesFor(seen) {
  const notes = [];
  if (seen.music) {
    notes.push(`${seen.music.toLocaleString("en-US")} song plays in StreamingHistory_music left out: that file doesn't say which album a song is on. Import your extended streaming history for album plays.`);
  }
  return notes;
}

const peek = (buf) => buf.toString("utf8", 0, 4000);

export const spotify = {
  id: "spotify",
  label: "Spotify",
  kinds: ["albums", "podcasts"],
  export: "Account → Privacy settings → Download your data (account data, and extended streaming history)",
  groups: ["saved albums", "most played", "played, not saved", "followed shows", "played, not followed", "played"],
  more: "",
  // the two packages arrive weeks apart: importing one mustn't forget what the other said
  merge: true,

  detect(buf, name = "") {
    if (isZip(buf)) return [...readZip(buf).keys()].some(ours);
    const head = peek(buf);
    if (!/^\s*[[{]/.test(head)) return false;
    if (/"(ms_played|master_metadata_album_album_name)"/.test(head)) return true;
    if (/"msPlayed"/.test(head) && /"endTime"/.test(head)) return true;
    return /"spotify:(album|show|track|artist):/.test(head) || (LIBRARY.test(path.basename(name)) && /"(albums|shows|tracks)"/.test(head));
  },

  read(buf, name = "") {
    let files;
    if (isZip(buf)) {
      files = [...readZip(buf)].filter(([k]) => ours(k)).map(([k, v]) => ({ name: path.basename(k), data: parse(v, k) }));
      if (!files.length) throw new ImportError("this zip doesn't look like a Spotify download (no YourLibrary.json or streaming history)");
    } else {
      files = [{ name: path.basename(name) || "the file", data: parse(buf, name) }];
    }
    const gathered = gather(files);
    return { records: toRecords(gathered), notes: notesFor(gathered.seen) };
  },

  score(r) {
    const s = r.signals ?? {};
    const minutes = s.minutes ?? 0;
    const time = minutes >= 60 ? `${Math.round(minutes / 6) / 10} h played` : `${minutes} min played`;
    if (r.kind === "podcasts") {
      const hours = minutes / 60;
      if (hours >= 10) return { score: 0.9, reasons: [time] };
      if (hours >= 1) return { score: 0.7, reasons: [time] };
      if (minutes > 0) return { score: s.followed ? 0.6 : 0.4, reasons: [time, ...(s.followed ? ["followed"] : [])] };
      if (s.followed) return { score: 0.5, reasons: ["followed"] };
      return { score: 0.5, reasons: [] };
    }
    const saved = s.saved ? ["saved"] : [];
    if (minutes > 0) {
      if (s.rank >= 0.75) return { score: 0.9, reasons: ["among your most played", time, ...saved] };
      if (s.rank >= 0.5) return { score: 0.7, reasons: [time, ...saved] };
      return { score: s.saved ? 0.6 : 0.4, reasons: [time, ...saved] };
    }
    if (s.saved) return { score: 0.6, reasons: ["saved"] };
    return { score: 0.5, reasons: [] };
  },
};
