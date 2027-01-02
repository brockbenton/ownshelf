// Any other CSV (Backloggd, Backloggery, StoryGraph, a spreadsheet…), read by
// its column names. It belongs to no kind, so it needs --into.
import { csvObjects } from "../import/csv.js";
import { htmlToMarkdown } from "../import/html.js";
import { ImportError } from "../import/errors.js";
import { isoDate, num, isZip, titleKey, delimiter, firstLine } from "./util.js";
import { scoreMedia } from "./score.js";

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

// a CSV can hold anything, so its groups don't use a game's words for a book
const GROUP = { playing: "in progress", backlog: "not started" };

export const csv = {
  id: "csv",
  label: "Any CSV",
  kinds: [],
  groups: ["finished", "in progress", "not started", "abandoned"],
  more: "other statuses",
  export: "a spreadsheet or another site's CSV, with title, author, rating, status… columns",

  // the fallback: any text file is worth a try
  detect: (buf) => !isZip(buf),

  read(buf) {
    const rows = csvObjects(buf.toString("utf8"), () => 0, delimiter(firstLine(buf)));
    if (!rows.length) return [];
    const headers = Object.keys(rows[0]);
    const col = {};
    for (const [key, names] of Object.entries(COLUMNS)) {
      col[key] = headers.find((h) => names.includes(h.toLowerCase().trim()));
    }
    if (!col.title) throw new ImportError(`couldn't find a title column (looked for ${COLUMNS.title.join(", ")})`);
    const ratings = col.rating ? rows.map((r) => Number(r[col.rating])).filter(Number.isFinite) : [];
    const scale = Math.max(0, ...ratings) > 5 ? (Math.max(...ratings) > 10 ? 20 : 2) : 1; // 10- or 100-point scales → 5

    // two books can share a title, so the author is part of the id, whatever order the rows are in
    const idFor = (title, year, creator) => [titleKey(title, year), creator.trim().toLowerCase()].filter(Boolean).join(" | ");

    return rows.map((r) => {
      const raw = col.status ? r[col.status] : "";
      const finished = col.finished ? isoDate(r[col.finished]) : "";
      // a finish date with no status says it's finished: left blank, it would take the default, "currently-reading"
      const status = STATUS.find(([re]) => re.test(raw.trim()))?.[1] ?? (raw.trim().toLowerCase() || (finished && "finished"));
      const rating = col.rating ? num(r[col.rating]) : undefined;
      const year = col.year ? (r[col.year].match(/\d{4}/)?.[0] ?? "") : "";
      return {
        kind: "any",
        source: "csv",
        sourceId: idFor(r[col.title], year, col.creator ? r[col.creator] : ""),
        title: r[col.title],
        creator: col.creator ? r[col.creator] : "",
        year,
        isbn: col.isbn ? r[col.isbn].replace(/[="]/g, "") : "",
        pages: col.pages ? num(r[col.pages]) : undefined,
        rating: rating && rating / scale,
        // nothing above 5 could be out of 5, or a 10-point list of low scores: kept as written
        ...(rating && scale === 1 && { ratingAsWritten: true }),
        status,
        shelf: status,
        started: col.started ? isoDate(r[col.started]) : "",
        finished,
        watched: col.watched ? isoDate(r[col.watched]) : "",
        listened: col.listened ? isoDate(r[col.listened]) : "",
        notes: col.notes ? htmlToMarkdown(r[col.notes]) : "",
        signals: {},
        extra: {},
        groups: status ? [GROUP[status] ?? status] : [],
      };
    });
  },

  // the id up to 0.4.0, without the author: rows waiting or skipped under it are still found
  oldId: (r) => titleKey(r.title, r.year),

  score: (r) => scoreMedia(r, { backlog: "not started yet" }),
};
