// Goodreads: My Books → Import and export → Export library (a CSV).
import { csvObjects, parseCsv } from "../import/csv.js";
import { htmlToMarkdown } from "../import/html.js";
import { isoDate, num } from "./util.js";
import { scoreMedia } from "./score.js";

const EXCLUSIVE = new Set(["read", "currently-reading", "to-read"]);
// how Goodreads itself names its three shelves
const SHELF_NAMES = { read: "read", "currently-reading": "currently reading", "to-read": "want to read" };
const shelfName = (s) => SHELF_NAMES[s] ?? s.replace(/-/g, " ");

function header(buf) {
  return parseCsv(buf.toString("utf8", 0, 4000))[0] ?? [];
}

export const goodreads = {
  id: "goodreads",
  label: "Goodreads",
  kinds: ["books"],
  export: "My Books → Import and export → Export library",
  // the inbox's categories: these first, in this order, then the rest under `more`
  groups: ["read", "currently reading", "want to read"],
  more: "your Goodreads shelves",
  // so the admin calls a "to-read" shelf what Goodreads does
  names: SHELF_NAMES,

  detect(buf) {
    const first = header(buf);
    return first.includes("Book Id") && first.includes("Exclusive Shelf");
  },

  read(buf) {
    return csvObjects(buf.toString("utf8")).map((r) => {
      const isbn13 = (r.ISBN13 || "").replace(/[="]/g, "");
      const isbn10 = (r.ISBN || "").replace(/[="]/g, "");
      const shelf = r["Exclusive Shelf"];
      const id = r["Book Id"];
      // custom shelves; the Bookshelves column repeats the exclusive one sometimes
      const shelves = (r.Bookshelves || "").split(",").map((s) => s.trim()).filter((s) => s && !EXCLUSIVE.has(s) && s !== shelf);
      return {
        kind: "books",
        source: "goodreads",
        sourceId: id,
        title: r.Title.replace(/\s*\([^)]*#\d+(\.\d+)?\)\s*$/, ""), // drop "(Series, #2)"
        creator: r.Author,
        year: r["Original Publication Year"] || r["Year Published"] || "",
        isbn: isbn13 || isbn10,
        pages: num(r["Number of Pages"]),
        rating: num(r["My Rating"]),
        shelf,
        status: shelf,
        finished: isoDate(r["Date Read"]),
        // Goodreads doesn't export start dates; "date added" is the closest for books in progress
        started: shelf === "currently-reading" ? isoDate(r["Date Added"]) : "",
        notes: htmlToMarkdown(r["My Review"]),
        url: id ? `https://www.goodreads.com/book/show/${id}` : "",
        signals: {},
        extra: { ...(shelves.length && { shelves }) },
        groups: [shelf, ...shelves].filter(Boolean).map(shelfName),
        goodreads_id: id,
        // Private Notes are deliberately left out: they're private.
      };
    });
  },

  score: (r) => scoreMedia(r, { done: "read", now: "reading now", backlog: "want to read" }),
};
