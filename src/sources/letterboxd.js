// Letterboxd: Settings → Data → Export your data (a .zip), or one CSV from it.
import path from "node:path";
import { csvObjects, parseCsv } from "../import/csv.js";
import { readZip } from "../import/zip.js";
import { htmlToMarkdown } from "../import/html.js";
import { ImportError } from "../import/errors.js";
import { isoDate, num, isZip, titleKey } from "./util.js";
import { scoreMedia } from "./score.js";

const LIST = /^Letterboxd list export/i;

/** Films from the export's CSVs, one record per film. `files`: Map(name -> Buffer). */
function fromFiles(files) {
  const get = (name) => {
    for (const [k, v] of files) if (path.basename(k) === name && !k.includes("/lists/") && !k.includes("deleted/")) return csvObjects(v.toString("utf8"));
    return [];
  };
  const films = new Map();
  const film = (r) => {
    const key = titleKey(r.Name, r.Year);
    if (!films.has(key)) {
      films.set(key, {
        kind: "films", source: "letterboxd", sourceId: key,
        title: r.Name, year: r.Year || "", url: r["Letterboxd URI"] || "",
        signals: {}, extra: {},
        letterboxd: r["Letterboxd URI"] || "",
      });
    }
    return films.get(key);
  };
  for (const r of get("watched.csv")) film(r).signals.watched = true;
  // reviews.csv has diary columns too, which matters when it's imported on its own
  for (const r of [...get("diary.csv"), ...get("reviews.csv")]) {
    const f = film(r);
    f.signals.watched = true;
    const d = isoDate(r["Watched Date"] || r.Date);
    if (d && (!f.watched || d > f.watched)) f.watched = d; // latest watch wins; no rewatch history
    if (r.Rating) f.rating = num(r.Rating);
    if (r.Review) f.notes = htmlToMarkdown(r.Review);
  }
  for (const r of get("ratings.csv")) film(r).rating = num(r.Rating);
  return [...films.values()].filter((f) => f.title);
}

/** One Letterboxd CSV on its own: diary, watched, ratings, reviews or a list. */
function fromCsv(text) {
  const rows = parseCsv(text);
  const isList = LIST.test(rows[0]?.[0] ?? "");
  const header = isList ? rows.findIndex((r) => r[0] === "Position") : 0;
  const objs = csvObjects(text, () => header);
  // reviews.csv has a Watched Date column too, so look for Review first
  const as = objs[0]?.Review !== undefined ? "reviews.csv" : objs[0]?.["Watched Date"] !== undefined ? "diary.csv" : "watched.csv";
  return fromFiles(new Map([[as, Buffer.from(isList ? toCsv(rows.slice(header)) : text)]]));
}

const toCsv = (rows) => rows.map((r) => r.map((x) => `"${x.replace(/"/g, '""')}"`).join(",")).join("\n");

export const letterboxd = {
  id: "letterboxd",
  label: "Letterboxd",
  kinds: ["films"],
  export: "Settings → Data → Export your data",

  detect(buf) {
    if (isZip(buf)) {
      const names = [...readZip(buf).keys()];
      return names.some((k) => /(^|\/)(watched|diary)\.csv$/.test(k));
    }
    const first = parseCsv(buf.toString("utf8", 0, 4000))[0] ?? [];
    return LIST.test(first[0] ?? "") || first.includes("Letterboxd URI");
  },

  read(buf) {
    if (isZip(buf)) {
      const files = readZip(buf);
      if (![...files.keys()].some((k) => /(^|\/)(watched|diary)\.csv$/.test(k))) {
        throw new ImportError("this zip doesn't look like a Letterboxd export (no watched.csv or diary.csv)");
      }
      return fromFiles(files);
    }
    return fromCsv(buf.toString("utf8"));
  },

  score: (r) => scoreMedia(r, { done: "watched", now: "watching", backlog: "on your watchlist" }),
};
