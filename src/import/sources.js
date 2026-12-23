// Readers for export files. Each turns an export into plain records:
//   { title, creator, year, isbn, pages, rating, shelf, status,
//     started, finished, watched, notes, ...source ids }
// and says which kind of catalog they belong with ("books", "films", "any").
import path from "node:path";
import { csvObjects, parseCsv } from "./csv.js";
import { readZip } from "./zip.js";
import { htmlToMarkdown } from "./html.js";

import { ImportError } from "./errors.js";

export { ImportError };

/** "2026/03/14", "2026-03-14", "3/14/2026" -> "2026-03-14" (or "") */
export function isoDate(s) {
  s = String(s ?? "").trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  return "";
}

const num = (s) => {
  const n = Number(String(s ?? "").trim());
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

// ---------- Goodreads: My Books → Import and export → Export library ----------

function goodreads(rows) {
  return rows.map((r) => {
    const isbn13 = (r.ISBN13 || "").replace(/[="]/g, "");
    const isbn10 = (r.ISBN || "").replace(/[="]/g, "");
    return {
      title: r.Title.replace(/\s*\([^)]*#\d+(\.\d+)?\)\s*$/, ""), // drop "(Series, #2)"
      creator: r.Author,
      year: r["Original Publication Year"] || r["Year Published"] || "",
      isbn: isbn13 || isbn10,
      pages: num(r["Number of Pages"]),
      rating: num(r["My Rating"]),
      shelf: r["Exclusive Shelf"],
      finished: isoDate(r["Date Read"]),
      // Goodreads doesn't export start dates; "date added" is the closest for books in progress
      started: r["Exclusive Shelf"] === "currently-reading" ? isoDate(r["Date Added"]) : "",
      notes: htmlToMarkdown(r["My Review"]),
      goodreads_id: r["Book Id"],
      // Private Notes are deliberately left out: they're private.
    };
  });
}

// ---------- Letterboxd: Settings → Data → Export your data (a .zip) ----------

const filmKey = (r) => `${(r.Name || "").toLowerCase()}|${r.Year || ""}`;

function letterboxdArchive(files) {
  const get = (name) => {
    for (const [k, v] of files) if (path.basename(k) === name && !k.includes("/lists/") && !k.includes("deleted/")) return csvObjects(v.toString("utf8"));
    return [];
  };
  const films = new Map();
  const film = (r) => {
    const key = filmKey(r);
    if (!films.has(key)) films.set(key, { title: r.Name, year: r.Year || "", letterboxd: r["Letterboxd URI"] || "" });
    return films.get(key);
  };
  for (const r of get("watched.csv")) film(r);
  // reviews.csv has diary columns too, which matters when it's imported on its own
  for (const r of [...get("diary.csv"), ...get("reviews.csv")]) {
    const f = film(r);
    const d = isoDate(r["Watched Date"] || r.Date);
    if (d && (!f.watched || d > f.watched)) f.watched = d; // latest watch wins; no rewatch history
    if (r.Rating) f.rating = num(r.Rating);
    if (r.Review) f.notes = htmlToMarkdown(r.Review);
  }
  for (const r of get("ratings.csv")) film(r).rating = num(r.Rating);
  return [...films.values()].filter((f) => f.title);
}

/** One Letterboxd CSV on its own: diary, watched, ratings, reviews or a list. */
function letterboxdCsv(text) {
  const rows = parseCsv(text);
  const isList = /^Letterboxd list export/i.test(rows[0]?.[0] ?? "");
  const header = isList ? rows.findIndex((r) => r[0] === "Position") : 0;
  const objs = csvObjects(text, () => header);
  // reviews.csv has a Watched Date column too, so look for Review first
  const as = objs[0]?.Review !== undefined ? "reviews.csv" : objs[0]?.["Watched Date"] !== undefined ? "diary.csv" : "watched.csv";
  return letterboxdArchive(new Map([[as, Buffer.from(isList ? toCsv(rows.slice(header)) : text)]]));
}

const toCsv = (rows) => rows.map((r) => r.map((x) => `"${x.replace(/"/g, '""')}"`).join(",")).join("\n");

// ---------- any other CSV (Backloggd/Backloggery/StoryGraph/spreadsheets) ----------

const COLUMNS = {
  title: ["title", "name", "game", "game title", "book title", "film", "movie"],
  creator: ["author", "authors", "director", "developer", "artist", "creator", "studio", "host", "hosts"],
  year: ["year", "release year", "released", "release date", "original publication year", "published"],
  isbn: ["isbn", "isbn13", "isbn/uid"],
  pages: ["pages", "number of pages", "page count"],
  rating: ["rating", "my rating", "star rating", "score", "your rating"],
  status: ["status", "shelf", "read status", "exclusive shelf", "play status", "played status"],
  started: ["started", "start date", "date started", "started on", "last date started"],
  finished: ["finished", "completed", "date completed", "finished on", "date finished", "date read", "last date read", "completion date", "beaten"],
  watched: ["watched", "watched date", "date watched"],
  listened: ["listened", "date listened", "listened on", "listened date"],
  notes: ["review", "notes", "my review", "comment", "comments"],
};

const STATUS = [
  [/^(read|finished|completed?|beaten|done|played|mastered|100%)$/i, "finished"],
  [/^(currently[- ]reading|reading|playing|in progress|currently[- ]playing|started|watching)$/i, "playing"],
  [/^(to[- ]read|want to read|backlog|wishlist|want to play|plan to play|shelved|unplayed)$/i, "backlog"],
  [/^(abandoned|did not finish|dnf|retired|dropped)$/i, "abandoned"],
];

function generic(rows) {
  if (!rows.length) return [];
  const headers = Object.keys(rows[0]);
  const col = {};
  for (const [key, names] of Object.entries(COLUMNS)) {
    col[key] = headers.find((h) => names.includes(h.toLowerCase().trim()));
  }
  if (!col.title) throw new ImportError(`couldn't find a title column (looked for ${COLUMNS.title.join(", ")})`);
  const ratings = col.rating ? rows.map((r) => Number(r[col.rating])).filter(Number.isFinite) : [];
  const scale = Math.max(0, ...ratings) > 5 ? (Math.max(...ratings) > 10 ? 20 : 2) : 1; // 10- or 100-point scales → 5

  return rows.map((r) => {
    const raw = col.status ? r[col.status] : "";
    const status = STATUS.find(([re]) => re.test(raw.trim()))?.[1] ?? raw.trim().toLowerCase();
    const rating = col.rating ? num(r[col.rating]) : undefined;
    return {
      title: r[col.title],
      creator: col.creator ? r[col.creator] : "",
      year: col.year ? (r[col.year].match(/\d{4}/)?.[0] ?? "") : "",
      isbn: col.isbn ? r[col.isbn].replace(/[="]/g, "") : "",
      pages: col.pages ? num(r[col.pages]) : undefined,
      rating: rating && rating / scale,
      status,
      shelf: status,
      started: col.started ? isoDate(r[col.started]) : "",
      finished: col.finished ? isoDate(r[col.finished]) : "",
      watched: col.watched ? isoDate(r[col.watched]) : "",
      listened: col.listened ? isoDate(r[col.listened]) : "",
      notes: col.notes ? htmlToMarkdown(r[col.notes]) : "",
    };
  });
}

// ---------- detection ----------

/** buf: the file's bytes. Returns { source, kind, records }. */
export function readExport(buf, { from } = {}) {
  if (buf.length === 0) throw new ImportError("the file is empty");
  if (buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50) {
    const files = readZip(buf);
    if (![...files.keys()].some((k) => /(^|\/)(watched|diary)\.csv$/.test(k))) {
      throw new ImportError("this zip doesn't look like a Letterboxd export (no watched.csv or diary.csv)");
    }
    return { source: "letterboxd", kind: "films", records: letterboxdArchive(files) };
  }
  const text = buf.toString("utf8");
  const first = parseCsv(text.slice(0, 4000))[0] ?? [];
  const source = from
    ?? (first.includes("Book Id") && first.includes("Exclusive Shelf") ? "goodreads"
      : /^Letterboxd list export/i.test(first[0] ?? "") || first.includes("Letterboxd URI") ? "letterboxd"
      : "csv");

  if (source === "goodreads") return { source, kind: "books", records: goodreads(csvObjects(text)) };
  if (source === "letterboxd") return { source, kind: "films", records: letterboxdCsv(text) };
  if (source === "csv") return { source, kind: "any", records: generic(csvObjects(text)) };
  throw new ImportError(`unknown source "${source}" (use goodreads, letterboxd or csv)`);
}
