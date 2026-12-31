// Featured links: a pasted YouTube, SoundCloud or Vimeo URL, looked up
// through the provider's oEmbed endpoint. No key, and no search: it takes
// the link you paste.
import { getJson } from "./http.js";
import { parseYouTube } from "./channels.js";

const HINT = "paste a YouTube, SoundCloud or Vimeo link";

/**
 * Which provider a link is on, and its plain form, or null:
 *   { provider: "youtube" | "soundcloud" | "vimeo", url, id }
 * `id` is the link without tracking or a start time; `url` keeps the start time.
 */
export function parseLink(input) {
  const yt = parseYouTube(input);
  if (yt?.type === "video") return { provider: "youtube", id: yt.url, url: yt.at ? `${yt.url}&t=${yt.at}` : yt.url, video: yt.id };
  if (yt) return null; // a channel isn't something to feature
  let s = String(input ?? "").trim();
  if (!s || /\s/.test(s)) return null;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  const parts = u.pathname.split("/").filter(Boolean);
  if (/^(www\.|m\.)?soundcloud\.com$/i.test(u.hostname) && parts.length >= 1) {
    const url = `https://soundcloud.com/${parts.join("/")}`;
    return { provider: "soundcloud", id: url, url };
  }
  // share links, which SoundCloud's oEmbed follows
  if (/^on\.soundcloud\.com$/i.test(u.hostname) && parts.length === 1) {
    const url = `https://on.soundcloud.com/${parts[0]}`;
    return { provider: "soundcloud", id: url, url };
  }
  if (/^(www\.|player\.)?vimeo\.com$/i.test(u.hostname)) {
    // vimeo.com/123, /123/abcdef (unlisted), /channels/x/123, player.vimeo.com/video/123?h=abcdef
    const at = parts.findIndex((p) => /^\d+$/.test(p));
    if (at < 0) return null;
    const hash = (/^[0-9a-f]{6,}$/i.test(parts[at + 1] ?? "") ? parts[at + 1] : u.searchParams.get("h")) ?? "";
    const url = `https://vimeo.com/${parts[at]}${hash ? `/${hash}` : ""}`;
    return { provider: "vimeo", id: url, url };
  }
  return null;
}

const ENDPOINTS = {
  youtube: (url) => `https://www.youtube.com/oembed?${new URLSearchParams({ url, format: "json" })}`,
  soundcloud: (url) => `https://soundcloud.com/oembed?${new URLSearchParams({ url, format: "json" })}`,
  vimeo: (url) => `https://vimeo.com/api/oembed.json?${new URLSearchParams({ url })}`,
};

/** Does this image exist? YouTube only has maxresdefault.jpg for HD uploads. */
async function exists(url) {
  try {
    const res = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(8000) });
    return res.ok;
  } catch {
    return false;
  }
}

/** The thumbnail, as big as the provider has it: { image, thumb }. */
async function thumbnails(link, data) {
  const given = data.thumbnail_url ?? "";
  if (link.provider === "youtube") {
    const hq = `https://i.ytimg.com/vi/${link.video}/hqdefault.jpg`;
    const max = `https://i.ytimg.com/vi/${link.video}/maxresdefault.jpg`;
    return { image: (await exists(max)) ? max : hq, thumb: hq };
  }
  // Vimeo names the size in the file: …-d_295x166
  if (link.provider === "vimeo") return { image: given.replace(/_\d+x\d+(?=$|\?)/, "_1280x720"), thumb: given };
  return { image: given, thumb: given };
}

/** A link's title, creator, year and thumbnail, from its provider's oEmbed. */
export async function lookup(link) {
  const data = await getJson(ENDPOINTS[link.provider](link.id));
  const creator = String(data.author_name ?? "").trim();
  let title = String(data.title ?? "").trim();
  // SoundCloud's titles end in " by <artist>"
  if (link.provider === "soundcloud" && creator && title.endsWith(` by ${creator}`)) title = title.slice(0, -` by ${creator}`.length);
  const { image, thumb } = await thumbnails(link, data);
  return {
    id: link.id,
    title,
    creator,
    year: String(data.upload_date ?? "").slice(0, 4), // only Vimeo says
    image,
    thumb,
    isbn: "",
    pages: "",
    description: "",
    url: link.url,
    provider: link.provider,
  };
}

export const oembed = {
  ready: () => true,
  missing: null,
  hint: HINT,
  // what it takes, shown under the collection's name
  about: "paste a YouTube or Vimeo video, or a SoundCloud track or set",
  accepts: (q) => parseLink(q) !== null,

  async search(q) {
    const link = parseLink(q);
    return link ? [await lookup(link)] : [];
  },
};
