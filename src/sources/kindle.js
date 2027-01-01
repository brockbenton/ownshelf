// Kindle: Amazon has no export, so the admin hands out a bookmarklet
// (ui/bookmarklets/kindle.js) that reads your library or your highlights
// from read.amazon.com in your own browser and downloads a file. These two
// sources read those files.
//
//   { "ownshelf": "kindle-library", "version": 1, "exported": "YYYY-MM-DD",
//     "books": [{ asin, title, authors: [""], image, percentRead, acquired, origin: "purchase|ku|sample|pdoc" }] }
//
//   { "ownshelf": "kindle-highlights", "version": 1, "exported": "YYYY-MM-DD",
//     "books": [{ asin, title, author, image, highlights: [{ text, note, location, page, color }] }] }
import { ImportError } from "../import/errors.js";
import { isZip } from "./util.js";

/** The parsed file when it's ours and of this `type`, else null. */
function ours(buf, type) {
  if (isZip(buf)) return null;
  const head = buf.toString("utf8", 0, 200);
  if (!new RegExp(`"ownshelf"\\s*:\\s*"${type}"`).test(head)) return null;
  return head;
}

function parse(buf, type) {
  let data;
  try {
    data = JSON.parse(buf.toString("utf8"));
  } catch {
    throw new ImportError(`this ${type} file is cut short or damaged: download it again`);
  }
  if (data?.ownshelf !== type || !Array.isArray(data.books)) throw new ImportError(`not an ownshelf ${type} file`);
  if (data.version > 1) throw new ImportError(`this ${type} file is newer than this ownshelf: update ownshelf`);
  return data;
}

// "Dune (Dune Chronicles Book 1)", "Foo: A Novel (Series #2)": the book, not its place in a series
const SERIES = /\s*\([^)]*\b(book|vol\.?|volume|#|part)\s*\d+[^)]*\)\s*$/i;
export const bookTitle = (t) => String(t ?? "").replace(SERIES, "").trim();

/** Amazon writes authors as "Herbert, Frank:" ; ownshelf as "Frank Herbert". */
export function authorName(a) {
  const s = String(a ?? "").trim().replace(/:+$/, "").trim();
  const parts = s.split(",").map((x) => x.trim());
  return parts.length === 2 && parts[0] && parts[1] && !/\b(inc|ltd|llc|jr|sr)\.?$/i.test(parts[1]) ? `${parts[1]} ${parts[0]}` : s;
}

const amazon = (asin) => (asin ? `https://www.amazon.com/dp/${asin}` : "");
const day = (s) => (String(s ?? "").match(/^\d{4}-\d{2}-\d{2}/) ?? [""])[0];
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

const ORIGINS = { purchase: "bought", ku: "Kindle Unlimited", sample: "samples" };

export const kindleLibrary = {
  id: "kindle-library",
  label: "Kindle library",
  short: "Kindle",
  kinds: ["books"],
  export: "the Kindle bookmarklet, on read.amazon.com/kindle-library",
  bookmarklet: "kindle",
  groups: ["finished", "reading", "not opened", "Kindle Unlimited", "samples"],

  detect: (buf) => Boolean(ours(buf, "kindle-library")),

  read(buf) {
    const data = parse(buf, "kindle-library");
    let pdocs = 0;
    const records = [];
    for (const b of data.books) {
      if (!b?.title) continue;
      if (b.origin === "pdoc") {
        pdocs++; // your own documents aren't books you'd list
        continue;
      }
      const pct = Math.max(0, Math.min(100, Number(b.percentRead) || 0));
      const status = pct >= 90 ? "read" : pct > 0 ? "currently-reading" : "to-read";
      const origin = ORIGINS[b.origin] ? b.origin : "purchase";
      records.push({
        kind: "books",
        source: "kindle-library",
        sourceId: String(b.asin || bookTitle(b.title).toLowerCase()),
        title: bookTitle(b.title),
        // co-authors may come as one "Pratchett, Terry:Gaiman, Neil:" string
        creator: (Array.isArray(b.authors) ? b.authors : [b.authors]).flatMap((a) => String(a ?? "").split(":")).filter((a) => a.trim()).map(authorName).join(", "),
        year: "",
        status,
        shelf: status,
        image: /^https:\/\//.test(b.image ?? "") ? b.image : "",
        url: amazon(b.asin),
        signals: { progress: pct / 100, origin, ...(day(b.acquired) && { added: day(b.acquired) }) },
        extra: { format: "ebook" },
        groups: [{ read: "finished", "currently-reading": "reading", "to-read": "not opened" }[status], ...(origin !== "purchase" ? [ORIGINS[origin]] : [])],
      });
    }
    return { records, notes: pdocs ? [`${plural(pdocs, "personal document")} left out`] : [] };
  },

  score(r) {
    const s = r.signals ?? {};
    const pct = Math.round((s.progress ?? 0) * 100);
    if (pct >= 90) return { score: 0.9, reasons: ["finished"] };
    if (pct >= 10) return { score: 0.6, reasons: [`${pct}% read`] };
    if (pct > 0) return { score: 0.4, reasons: [`${pct}% read`] };
    if (s.origin === "sample") return { score: 0.1, reasons: ["a sample, not opened"] };
    if (s.origin === "ku") return { score: 0.1, reasons: ["borrowed with Kindle Unlimited, not opened"] };
    return { score: 0.2, reasons: ["not opened"] };
  },
};

/** One highlight as a markdown blockquote, with its note under it. */
function quote(h) {
  const text = String(h.text ?? "").trim().split(/\r?\n/).map((l) => `> ${l}`.trimEnd()).join("\n");
  // a note line starting with "#" would end the section
  const note = String(h.note ?? "").trim().replace(/^#/gm, "\\#");
  if (!String(h.text ?? "").trim()) return note; // a note on its own
  return note ? `${text}\n\n${note}` : text;
}

/** The "## Highlights" section for a book: highlights in reading order. */
export function highlightsSection(highlights) {
  const sorted = [...highlights].filter((h) => String(h.text ?? "").trim() || String(h.note ?? "").trim())
    .map((h, i) => ({ h, i }))
    .sort((a, b) => (Number(a.h.location) || 0) - (Number(b.h.location) || 0) || a.i - b.i)
    .map(({ h }) => h);
  return `## Highlights\n\n${sorted.map(quote).join("\n\n")}\n`;
}

export const kindleHighlights = {
  id: "kindle-highlights",
  label: "Kindle highlights",
  short: "Kindle",
  kinds: ["books"],
  export: "the Kindle bookmarklet, on read.amazon.com/notebook",
  bookmarklet: "kindle",
  groups: [],
  // a book you already have gets these highlights in its notes, instead of a second copy
  mode: "append-notes",
  appendReason: (r) => `add ${plural(r.signals?.highlights ?? 0, "highlight")} to your notes`,

  detect: (buf) => Boolean(ours(buf, "kindle-highlights")),

  read(buf) {
    const data = parse(buf, "kindle-highlights");
    return data.books.filter((b) => b?.title && b.highlights?.length).map((b) => {
      const n = b.highlights.filter((h) => String(h.text ?? "").trim()).length;
      return {
        kind: "books",
        source: "kindle-highlights",
        sourceId: String(b.asin || bookTitle(b.title).toLowerCase()),
        title: bookTitle(b.title),
        creator: String(b.author ?? "").split(/\s+and\s+|;\s*/).filter(Boolean).map(authorName).join(", "),
        year: "",
        notes: highlightsSection(b.highlights),
        mode: "append-notes",
        image: /^https:\/\//.test(b.image ?? "") ? b.image : "",
        url: amazon(b.asin),
        signals: { highlights: n, notes: b.highlights.filter((h) => String(h.note ?? "").trim()).length },
        extra: {},
        groups: [],
      };
    });
  },

  score(r) {
    const n = r.signals?.highlights ?? 0;
    const said = plural(n, "highlight");
    if (n > 10) return { score: 0.9, reasons: [said] };
    if (n > 0) return { score: 0.6, reasons: [said] };
    return { score: 0.3, reasons: ["notes, no highlights"] };
  },
};
