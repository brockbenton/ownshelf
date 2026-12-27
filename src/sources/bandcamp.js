// Bandcamp: a fan's collection is public at bandcamp.com/<username>. Run
// `ownshelf import bandcamp --user <name>`, or set BANDCAMP_USER in .env.
//
// The page carries its first items as JSON in a data-blob attribute; the
// rest come from the endpoint its "view all" button calls, a page at a time.
import { ImportError } from "../import/errors.js";
import { decodeEntities } from "./xml.js";

const UA = "ownshelf (+https://github.com/brockbenton/ownshelf)";
const MAX_PAGES = 500; // 10,000 items: well past any real collection
// a pause between pages, to be gentle (tests set it to 0)
export const timing = { gap: 300 };
const sleep = (ms) => (ms ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/** "02 Aug 2026 20:28:45 GMT" -> "2026-08-02" */
function day(s) {
  const t = Date.parse(String(s ?? ""));
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : "";
}

/** The page's data blob: the JSON in data-blob on #pagedata (or the first one with fan_data). */
export function pageBlob(html) {
  const blobs = [...html.matchAll(/<[^>]*\bdata-blob="([^"]*)"[^>]*>/g)];
  const pick = blobs.find((m) => /\bid="pagedata"/.test(m[0])) ?? blobs.find((m) => /fan_data/.test(m[1]));
  if (!pick) return null;
  try {
    return JSON.parse(decodeEntities(pick[1]));
  } catch {
    return null;
  }
}

/** A collection item as a record. Physical packages count as their album. */
export function toRecord(i) {
  const track = i.tralbum_type === "t" || i.item_type === "track";
  const title = (track ? i.item_title : i.album_title || i.item_title) ?? "";
  const why = String(i.why ?? "").trim();
  return {
    kind: "albums",
    source: "bandcamp",
    sourceId: `${i.tralbum_type ?? (track ? "t" : "a")}${i.tralbum_id ?? i.item_id}`,
    title: title.trim(),
    creator: String(i.band_name ?? "").trim(),
    year: "",
    listened: day(i.purchased || i.added),
    notes: why,
    image: i.item_art_id ? `https://f4.bcbits.com/img/a${i.item_art_id}_10.jpg` : "",
    url: i.item_url ?? "",
    signals: { bought: true, ...(track && { track: true }), ...(i.item_type === "package" && { physical: true }), ...(why && { reviewed: true }) },
    extra: { bandcamp_id: String(i.tralbum_id ?? i.item_id) },
    groups: [track ? "tracks" : "albums", ...(why ? ["with a why"] : [])],
  };
}

async function getPage(http, user) {
  const url = `https://bandcamp.com/${encodeURIComponent(user)}`;
  let res;
  try {
    res = await http(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
  } catch (e) {
    throw new ImportError(`couldn't reach Bandcamp (${e.message})`);
  }
  if (res.status === 404) throw new ImportError(`there's no Bandcamp fan called "${user}" (it's the name in bandcamp.com/<name>)`);
  if (!res.ok) throw new ImportError(`Bandcamp answered HTTP ${res.status} for ${url}`);
  const blob = pageBlob(await res.text());
  if (!blob?.fan_data?.fan_id) throw new ImportError(`couldn't read the collection on ${url}: it may be private, or Bandcamp has changed its page`);
  return blob;
}

async function morePage(http, body) {
  let res;
  try {
    res = await http("https://bandcamp.com/api/fancollection/1/collection_items", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": UA },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    throw new ImportError(`couldn't reach Bandcamp (${e.message})`);
  }
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  if (!res.ok || !data || !Array.isArray(data.items)) throw new ImportError(`Bandcamp turned down the request for more of the collection (HTTP ${res.status})`);
  return data;
}

/** Every item in the fan's collection, in the page's order. */
export async function collectionItems(user, http = fetch) {
  const blob = await getPage(http, user);
  const data = blob.collection_data ?? {};
  const cache = blob.item_cache?.collection ?? {};
  const items = (data.sequence ?? Object.keys(cache)).map((k) => cache[k]).filter(Boolean);
  let token = data.last_token;
  const total = data.item_count ?? items.length;
  for (let page = 0; token && items.length < total && page < MAX_PAGES; page++) {
    await sleep(timing.gap);
    const more = await morePage(http, { fan_id: blob.fan_data.fan_id, older_than_token: token, count: data.batch_size || 20 });
    items.push(...more.items);
    if (!more.more_available || !more.items.length) break;
    token = more.last_token;
  }
  return items;
}

export const bandcamp = {
  id: "bandcamp",
  label: "Bandcamp",
  kinds: ["albums"],
  needs: ["BANDCAMP_USER"],
  // `--user <name>` stands in for this key
  user: "BANDCAMP_USER",
  groups: ["albums", "with a why", "tracks"],
  more: "",

  async fetch(env, { http = fetch } = {}) {
    const seen = new Set();
    const records = [];
    for (const item of await collectionItems(env.BANDCAMP_USER.trim(), http)) {
      const r = toRecord(item);
      if (!r.title || seen.has(r.sourceId)) continue; // a download and a vinyl of the same album
      seen.add(r.sourceId);
      records.push(r);
    }
    return records;
  },

  score(r) {
    const s = r.signals ?? {};
    if (r.notes || s.reviewed) return { score: 0.95, reasons: ["you wrote why", ...(s.track ? ["a single track"] : [])] };
    if (s.track) return { score: 0.4, reasons: ["bought", "a single track"] };
    return { score: 0.7, reasons: [s.physical ? "bought a physical copy" : "bought"] };
  },
};
