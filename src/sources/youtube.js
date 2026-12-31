// YouTube channels you subscribe to, from Google Takeout: "YouTube and
// YouTube Music" → subscriptions/subscriptions.csv, or the whole Takeout zip.
//
// The CSV's columns are Channel Id, Channel Url, Channel Title. Takeout
// translates the headers (and the folder names) into the account's language,
// so a file whose first column holds UC… ids is read by position instead.
// When the zip also holds the watch history (JSON or HTML), videos watched
// per channel rank the channels you actually watch first.
import { StringDecoder } from "node:string_decoder";
import { parseCsv } from "../import/csv.js";
import { ImportError } from "../import/errors.js";
import { zipEntries, zipNames, readZip, streamEntry } from "../import/zip.js";
import { isZip } from "./util.js";

const CHANNEL_ID = /^UC[\w-]{22}$/;
const HEADER = ["channel id", "channel url", "channel title"];
// Takeout's own top folder always names YouTube, in any language
const inTakeout = (name) => /youtube/i.test(name);
const isCsv = (name) => /\.csv$/i.test(name);
const isHistory = (name) => /watch-history\.(json|html)$/i.test(name);

/** The rows of a subscriptions CSV, or null when it isn't one. */
function subscriptions(text) {
  const rows = parseCsv(text).filter((r) => r.some((c) => c.trim()));
  if (!rows.length) return null;
  const head = rows[0].map((c) => c.trim().toLowerCase());
  const named = HEADER.every((h) => head.includes(h));
  const body = CHANNEL_ID.test(rows[0][0]?.trim() ?? "") ? rows : rows.slice(1);
  if (!named && !(body.length && CHANNEL_ID.test(body[0][0]?.trim() ?? ""))) return null;
  // by name in English, by position otherwise
  // by position, column 2 has to be a channel link (or empty): Takeout's own
  // channel.csv also starts with a UC… id, then a title
  if (!named && !/^(|https?:\/\/(www\.)?youtube\.com\/channel\/.*)$/i.test(body[0][1]?.trim() ?? "")) return null;
  const [id, url, title] = named ? HEADER.map((h) => head.indexOf(h)) : [0, 1, 2];
  return body
    .map((r) => ({ id: r[id]?.trim() ?? "", url: r[url]?.trim() ?? "", title: r[title]?.trim() ?? "" }))
    .filter((r) => CHANNEL_ID.test(r.id));
}

// A channel link in either format of the watch history; JSON may escape its slashes.
const CHANNEL_LINK = /youtube\.com\\?\/channel\\?\/(UC[\w-]{22})/g;

/**
 * Videos watched per channel id, read a piece at a time: the history can be
 * hundreds of MB, and only the counts are kept.
 */
export async function countWatched(chunks) {
  const counts = new Map();
  const decoder = new StringDecoder("utf8");
  let tail = "";
  const scan = (text, after) => {
    for (const m of text.matchAll(CHANNEL_LINK)) {
      // a link wholly inside the carried-over tail was counted last time
      if (m.index + m[0].length <= after) continue;
      counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
    }
  };
  for await (const chunk of chunks) {
    const text = tail + decoder.write(chunk);
    scan(text, tail.length);
    tail = text.slice(-80);
  }
  scan(tail + decoder.end(), tail.length);
  return counts;
}

const canonical = (url, id) => {
  const u = String(url ?? "").replace(/^http:/, "https:");
  return /^https:\/\/(www\.)?youtube\.com\//.test(u) ? u : `https://www.youtube.com/channel/${id}`;
};

function records(rows, watched) {
  const seen = new Set();
  return rows.filter((r) => !seen.has(r.id) && seen.add(r.id)).map((r) => {
    const url = canonical(r.url, r.id);
    const rec = {
      kind: "channels", source: "youtube", sourceId: r.id,
      title: r.title || r.id, creator: "", year: "",
      url,
      signals: {},
      extra: { channel_id: r.id, url, site: "YouTube" },
      groups: [],
    };
    if (watched) {
      rec.signals.videosWatched = watched.get(r.id) ?? 0;
      rec.groups = [rec.signals.videosWatched ? "watched" : "not watched"];
    }
    return rec;
  });
}

export const youtube = {
  id: "youtube",
  label: "YouTube subscriptions (Takeout)",
  short: "a YouTube Takeout",
  kinds: ["channels"],
  export: "takeout.google.com → YouTube and YouTube Music → subscriptions (add history to rank the channels you watch)",
  groups: ["watched", "not watched"],

  detect(buf) {
    if (isZip(buf)) return zipNames(buf).some((n) => inTakeout(n) && isCsv(n));
    return subscriptions(buf.toString("utf8", 0, 4000).split(/\r?\n/).slice(0, 3).join("\n")) !== null;
  },

  async read(buf) {
    if (!isZip(buf)) {
      const rows = subscriptions(buf.toString("utf8"));
      if (!rows) throw new ImportError("this doesn't look like YouTube's subscriptions.csv");
      return records(rows, null);
    }
    const csvs = readZip(buf, (n) => inTakeout(n) && isCsv(n));
    // subscriptions.csv first, ahead of channel.csv and the rest
    const named = [...csvs].sort(([a], [b]) => Number(/subscriptions\.csv$/i.test(b)) - Number(/subscriptions\.csv$/i.test(a)));
    const rows = named.map(([, b]) => subscriptions(b.toString("utf8"))).find(Boolean);
    if (!rows) throw new ImportError("this Takeout zip has no YouTube subscriptions.csv (pick \"subscriptions\" under YouTube and YouTube Music)");
    // JSON and HTML histories hold the same views; count one
    const history = zipEntries(buf).filter((e) => isHistory(e.name)).sort((a, b) => a.name.localeCompare(b.name))[0];
    const notes = [];
    const watched = history ? await countWatched(streamEntry(history)) : null;
    if (!history) notes.push("no watch history in the zip, so channels aren't ranked: add history to the Takeout to rank them by what you watch");
    return { records: records(rows, watched), notes };
  },

  score(r) {
    const n = r.signals?.videosWatched;
    if (n === undefined) return { score: 0.5, reasons: ["subscribed"] };
    const said = `${n.toLocaleString("en-US")} video${n === 1 ? "" : "s"} watched`;
    if (n > 20) return { score: 0.9, reasons: [said] };
    if (n > 0) return { score: 0.6, reasons: [said] };
    return { score: 0.3, reasons: ["subscribed, none watched"] };
  },
};
