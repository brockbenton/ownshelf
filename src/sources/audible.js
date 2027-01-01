// Audible has no export of its own. Two desktop apps that download your
// library write one as a CSV:
//
// - Libation (free, open source): Export library, or `libationcli export`.
//   Its columns are the [Name]s of ExportDto.cs. It writes in the computer's
//   own locale, so the delimiter can be ";" and dates can be "14.03.2024".
// - OpenAudible: File → Export to CSV. Its column names aren't documented;
//   these are its field names (BookElement), read loosely.
//
// Each row is an audiobook in your library. Libation says whether you
// finished it; neither says how far into one you are, though a progress
// column is read if one turns up.
import { csvObjects } from "../import/csv.js";
import { isZip } from "./util.js";

/** "Is Audible Plus?" → "isaudibleplus": a header compared without case, spaces or punctuation. */
const key = (h) => String(h ?? "").toLowerCase().replace(/[^a-z0-9#]/g, "");

const COLUMNS = {
  asin: ["audibleproductid", "asin", "productid"],
  title: ["title", "fulltitle", "titleshort"],
  subtitle: ["subtitle"],
  author: ["authors", "author"],
  narrator: ["narrators", "narratedby", "narrator"],
  published: ["datepublished", "releasedate", "published"],
  added: ["dateaddedtolibrary", "purchasedate", "dateadded"],
  rating: ["myratingoverall", "myrating", "userrating"],
  finished: ["isfinished", "finished", "read"],
  progress: ["progress", "percentcomplete", "percentlistened", "listeningprogress"],
  plus: ["isaudibleplus", "audibleplus", "plus"],
  type: ["contenttype"],
  cover: ["coverid", "coveridlarge"],
  image: ["imageurl", "image", "cover", "coverurl"],
  locale: ["locale"],
  link: ["link", "infolink"],
  minutes: ["lengthinminutes"],
  absent: ["absentfromlastscan"],
};

// Libation's locale codes, to link back to the right store
const STORES = { us: "audible.com", uk: "audible.co.uk", de: "audible.de", fr: "audible.fr", ca: "audible.ca", au: "audible.com.au", it: "audible.it", es: "audible.es", jp: "audible.co.jp", in: "audible.in", br: "audible.com.br" };

const firstLine = (buf) => buf.toString("utf8", 0, 4000).replace(/^\uFEFF/, "").split(/\r?\n/)[0];
/** The delimiter the header uses most: Libation follows the computer's locale. */
const delimiter = (line) => [",", ";", "\t"].map((d) => [d, line.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];

function which(line) {
  const cols = line.split(delimiter(line)).map((h) => key(h.replace(/^"|"$/g, "")));
  if (cols.includes("audibleproductid")) return "libation";
  if (cols.includes("asin") && cols.includes("narratedby") && cols.some((c) => c === "author" || c === "authors")) return "openaudible";
  return null;
}

const yes = (s) => /^(true|yes|1|y)$/i.test(String(s ?? "").trim());
const year = (s) => String(s ?? "").match(/\b(1[5-9]|20)\d{2}\b/)?.[0] ?? "";
/** A number in either locale's way of writing it ("4.5" or "4,5"). */
const number = (s) => {
  const n = Number(String(s ?? "").trim().replace(",", ".").replace(/%$/, ""));
  return Number.isFinite(n) ? n : undefined;
};

/** A date in any of the shapes these apps write, as YYYY-MM-DD, or "". */
export function looseDate(s) {
  s = String(s ?? "").trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
  if (m) {
    // 3/14/2024 is American; 14.03.2024 and 14/03/2024 put the day first
    let [, a, b, y] = m;
    const dayFirst = s[m[1].length] === "." || Number(a) > 12;
    const [mo, d] = dayFirst ? [b, a] : [a, b];
    if (Number(mo) > 12) return "";
    return `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }
  return "";
}

/**
 * Progress as a fraction from 0 to 1. A whole number or "%" is a percent
 * ("1" is 1%, not all of it); only a decimal up to 1 ("0.4") is a fraction.
 */
function fraction(s) {
  const n = number(s);
  if (n === undefined || n <= 0) return 0;
  const fractional = !/%/.test(s) && n <= 1 && /[.,]/.test(String(s));
  return fractional ? n : Math.min(1, n / 100);
}

export const audible = {
  id: "audible",
  label: "Audible (Libation or OpenAudible)",
  kinds: ["books"],
  export: "Libation: Export library (or OpenAudible: File → Export to CSV)",
  groups: ["finished", "in progress", "not started", "Audible Plus", "podcasts"],

  detect(buf) {
    if (isZip(buf)) return false;
    return Boolean(which(firstLine(buf)));
  },

  read(buf) {
    const text = buf.toString("utf8");
    const line = firstLine(buf);
    const rows = csvObjects(text, () => 0, delimiter(line));
    if (!rows.length) return [];
    const headers = Object.keys(rows[0]);
    const col = {};
    for (const [k, names] of Object.entries(COLUMNS)) {
      col[k] = names.map((n) => headers.find((h) => key(h) === n)).find(Boolean);
    }
    const get = (r, k) => (col[k] ? r[col[k]] ?? "" : "");
    const records = [];
    let left = 0;
    for (const r of rows) {
      const asin = get(r, "asin").trim();
      const title = get(r, "title").trim();
      if (!title) continue;
      // a podcast's show is a "Parent", its episodes "Episode"; ordinary books are "Product"
      const type = get(r, "type").trim();
      const podcast = /^(episode|parent|podcast)$/i.test(type);
      if (/^episode$/i.test(type)) {
        left++; // the show stands for its episodes
        continue;
      }
      const finished = yes(get(r, "finished"));
      const progress = finished ? 1 : fraction(get(r, "progress"));
      const status = finished || progress >= 0.98 ? "read" : progress > 0 ? "currently-reading" : "to-read";
      const plus = yes(get(r, "plus"));
      const rating = number(get(r, "rating"));
      const cover = get(r, "cover").trim();
      const image = get(r, "image").trim() || (cover ? `https://images-na.ssl-images-amazon.com/images/I/${cover}._SL500_.jpg` : "");
      const store = STORES[get(r, "locale").trim().toLowerCase()] ?? "audible.com";
      const narrator = get(r, "narrator").trim();
      const added = looseDate(get(r, "added"));
      records.push({
        kind: "books",
        source: "audible",
        sourceId: asin || `${title.toLowerCase()}|${get(r, "author").toLowerCase()}`,
        title,
        creator: get(r, "author").trim(),
        // the audiobook's release, not the book's (Dune came out in 1965, its audiobook in 2007):
        // no year, so it matches the Dune you have; the release stays in signals
        year: "",
        rating: rating > 0 ? Math.min(5, rating) : undefined,
        status,
        shelf: status,
        image: /^https?:\/\//.test(image) ? image : "",
        url: get(r, "link").trim() || (asin ? `https://www.${store}/pd/${asin}` : ""),
        signals: {
          progress,
          ...(added && { added }),
          ...(year(get(r, "published")) && { released: year(get(r, "published")) }),
          ...(plus && { plus: true }),
          ...(podcast && { podcast: true }),
          ...(number(get(r, "minutes")) > 0 && { minutes: number(get(r, "minutes")) }),
        },
        extra: { format: "audiobook", ...(narrator && { narrator }) },
        groups: [
          { read: "finished", "currently-reading": "in progress", "to-read": "not started" }[status],
          ...(plus ? ["Audible Plus"] : []),
          ...(podcast ? ["podcasts"] : []),
        ],
      });
    }
    const notes = left ? [`${left} podcast episode${left === 1 ? "" : "s"} left out: their shows come in instead`] : [];
    return { records, notes };
  },

  score(r) {
    const s = r.signals ?? {};
    const rules = [];
    if (r.rating) rules.push([0.8, `rated ${Math.round(r.rating * 2) / 2}★`]);
    if (r.status === "read") rules.push([0.9, "finished"]);
    else if (s.progress > 0.5) rules.push([0.6, `${Math.round(s.progress * 100)}% listened`]);
    else if (s.progress > 0) rules.push([0.4, `${Math.round(s.progress * 100)}% listened`]);
    // the free ones and podcasts say little about what you'd choose to read
    if (s.podcast) return { score: 0.2, reasons: ["podcast", ...rules.map(([, why]) => why)] };
    if (s.plus && r.status !== "read") return { score: 0.2, reasons: ["free with Audible Plus", ...rules.map(([, why]) => why)] };
    if (!rules.length) return { score: 0.2, reasons: ["in your library, not started"] };
    return { score: Math.max(...rules.map(([n]) => n)), reasons: rules.map(([, why]) => why) };
  },
};
