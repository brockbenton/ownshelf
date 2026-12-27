// Letterboxd: Settings → Data → Export your data (a .zip), or one CSV from it.
//
// In the zip: watched.csv, diary.csv, ratings.csv and reviews.csv are films
// you've seen; watchlist.csv is films you haven't; likes/films.csv are films
// you liked; lists/<list>.csv are your lists, each with a few lines about the
// list before its films. Every list becomes a group in the inbox, so a film
// that's only on a list comes in too, unticked.
import path from "node:path";
import { csvObjects, parseCsv } from "../import/csv.js";
import { readZip } from "../import/zip.js";
import { htmlToMarkdown } from "../import/html.js";
import { ImportError } from "../import/errors.js";
import { isoDate, num, isZip, titleKey } from "./util.js";
import { scoreMedia } from "./score.js";

const LIST = /^Letterboxd list export/i;
const EXPORT_FILE = /(^|\/)(watched|diary|watchlist)\.csv$/;

/** Where a file sits in the export: "top" (watched.csv…), "likes", "lists", or null (deleted/, orphaned/…). */
function place(name) {
  const dirs = path.dirname(name).split("/");
  if (dirs.some((d) => d === "deleted" || d === "orphaned")) return null;
  if (dirs.at(-1) === "likes") return "likes";
  if (dirs.at(-1) === "lists") return "lists";
  return "top";
}

/** A list CSV: its name (from the header block) and its films. */
function readList(text) {
  const rows = parseCsv(text);
  const meta = rows[1] ?? [];
  const name = (rows[2] ?? [])[meta.indexOf("Name")]?.trim() ?? "";
  const films = csvObjects(text, (rs) => rs.findIndex((r) => r[0] === "Position"));
  return { name, films };
}

/** Films from the export's CSVs, one record per film. `files`: Map(name -> Buffer). */
function fromFiles(files) {
  const get = (where, base) => {
    const out = [];
    for (const [k, v] of files) if (place(k) === where && path.basename(k) === base) out.push(...csvObjects(v.toString("utf8")));
    return out;
  };
  const films = new Map();
  const film = (r) => {
    const key = titleKey(r.Name, r.Year);
    if (!films.has(key)) {
      const uri = r["Letterboxd URI"] || r.URL || "";
      films.set(key, {
        kind: "films", source: "letterboxd", sourceId: key,
        title: r.Name, year: r.Year || "", url: uri,
        signals: {}, extra: {},
        letterboxd: uri,
      });
    }
    return films.get(key);
  };

  for (const r of get("top", "watched.csv")) film(r).signals.watched = true;
  // reviews.csv has diary columns too, which matters when it's imported on its own
  for (const r of [...get("top", "diary.csv"), ...get("top", "reviews.csv")]) {
    const f = film(r);
    f.signals.watched = true;
    const d = isoDate(r["Watched Date"] || r.Date);
    if (d && (!f.watched || d > f.watched)) f.watched = d; // latest watch wins; no rewatch history
    if (r.Rating) f.rating = num(r.Rating);
    if (r.Review) f.notes = htmlToMarkdown(r.Review);
  }
  for (const r of get("top", "ratings.csv")) film(r).rating = num(r.Rating);
  for (const r of get("likes", "films.csv")) film(r).signals.liked = true;
  // the watchlist is films you haven't seen: never watched, and no watch date
  for (const r of get("top", "watchlist.csv")) {
    const f = film(r);
    if (!f.signals.watched && !f.rating && !f.signals.liked) f.status = "watchlist";
  }
  // in file-name order, so a film's lists come out the same every time
  for (const [k, v] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    if (place(k) !== "lists" || !k.endsWith(".csv")) continue;
    const { name, films: rows } = readList(v.toString("utf8"));
    if (!name) continue;
    for (const r of rows) {
      const f = film(r);
      if (!f.extra.lists?.includes(name)) f.extra.lists = [...(f.extra.lists ?? []), name];
    }
  }
  return [...films.values()].filter((f) => f.title).map((f) => ({
    ...f,
    groups: [
      f.signals.watched || f.rating ? "watched" : null,
      f.status === "watchlist" ? "watchlist" : null,
      f.signals.liked ? "liked" : null,
      ...(f.extra.lists ?? []),
    ].filter(Boolean),
  }));
}

/** One Letterboxd CSV on its own: diary, watched, watchlist, ratings, reviews, likes or a list. */
function fromCsv(buf, name) {
  const text = buf.toString("utf8");
  if (LIST.test(parseCsv(text.slice(0, 4000))[0]?.[0] ?? "")) return fromFiles(new Map([["lists/list.csv", buf]]));
  const first = csvObjects(text)[0] ?? {};
  // watched.csv and watchlist.csv have the same columns, so the file's name decides
  const base = path.basename(String(name ?? "")).toLowerCase();
  const as = first.Review !== undefined ? "reviews.csv"
    : first["Watched Date"] !== undefined ? "diary.csv"
    : first.Rating !== undefined ? "ratings.csv"
    : /watchlist/.test(base) ? "watchlist.csv"
    : "watched.csv";
  return fromFiles(new Map([[as, buf]]));
}

export const letterboxd = {
  id: "letterboxd",
  label: "Letterboxd",
  kinds: ["films"],
  export: "Settings → Data → Export your data",
  groups: ["watched", "watchlist", "liked"],
  more: "your Letterboxd lists",

  detect(buf) {
    if (isZip(buf)) return [...readZip(buf).keys()].some((k) => EXPORT_FILE.test(k));
    const first = parseCsv(buf.toString("utf8", 0, 4000))[0] ?? [];
    return LIST.test(first[0] ?? "") || first.includes("Letterboxd URI");
  },

  read(buf, name) {
    if (isZip(buf)) {
      const files = readZip(buf);
      if (![...files.keys()].some((k) => EXPORT_FILE.test(k))) {
        throw new ImportError("this zip doesn't look like a Letterboxd export (no watched.csv, diary.csv or watchlist.csv)");
      }
      return fromFiles(files);
    }
    return fromCsv(buf, name);
  },

  score(r) {
    const s = scoreMedia(r, { done: "watched", now: "watching", backlog: "on your watchlist" });
    // only on a list: maybe seen, maybe not, so shown but not ticked
    if (!s.reasons.length && r.extra?.lists?.length) return { score: 0.4, reasons: [`on ${r.extra.lists.length === 1 ? "your list" : "your lists"} ${r.extra.lists.join(", ")}`] };
    return s;
  },
};
