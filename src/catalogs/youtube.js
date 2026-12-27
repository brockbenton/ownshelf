// YouTube channels, from a pasted channel or video URL. YouTube's search
// needs an API key, so this doesn't search: it reads the channel's page
// (og:title, og:image, and the channel id from its canonical link).
import { getJson, getText } from "./http.js";
import { attributes } from "../sources/xml.js";

const HOSTS = /^(www\.|m\.|music\.)?youtube\.com$/i;
const VIDEO_ID = /^[\w-]{11}$/;

/**
 * What a YouTube URL points at, or null when it isn't one:
 *   { type: "channel", url } for /@handle, /channel/UC…, /c/name, /user/name
 *   { type: "video", id, url, at? } for youtu.be, /watch?v=, /shorts/, /live/, /embed/
 * `url` is the plain form, without tracking or a start time; `at` is the start time.
 */
export function parseYouTube(input) {
  let s = String(input ?? "").trim();
  if (!s || /\s/.test(s)) return null;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  // where a link starts playing: ?t=90, ?t=1m30s, or an embed's ?start=90
  const at = (u.searchParams.get("t") ?? u.searchParams.get("start") ?? "").replace(/[^\dhms]/g, "");
  const video = (id) => (VIDEO_ID.test(id ?? "") ? { type: "video", id, url: `https://www.youtube.com/watch?v=${id}`, ...(at && { at }) } : null);
  if (/^(www\.)?youtu\.be$/i.test(u.hostname)) return video(u.pathname.split("/")[1]);
  if (!HOSTS.test(u.hostname)) return null;
  const [first, second] = u.pathname.split("/").filter(Boolean);
  if (first === "watch") return video(u.searchParams.get("v"));
  if (["shorts", "live", "embed", "v"].includes(first)) return video(second);
  if (first?.startsWith("@") && first.length > 1) return { type: "channel", url: `https://www.youtube.com/${first}` };
  if (first === "channel" && /^UC[\w-]{22}$/.test(second ?? "")) return { type: "channel", url: `https://www.youtube.com/channel/${second}` };
  if ((first === "c" || first === "user") && second) return { type: "channel", url: `https://www.youtube.com/${first}/${second}` };
  return null;
}

/** A channel's name, avatar and id, read from its page. */
export async function channelPage(url) {
  // SOCS=CAI says no to tracking cookies, which skips the EU consent page
  const { text, url: landed } = await getText(url, { headers: { Cookie: "SOCS=CAI", "Accept-Language": "en" } });
  if (/^https?:\/\/consent\./i.test(landed)) {
    throw new Error("YouTube showed a cookie consent page instead of the channel; try again, or add it by hand");
  }
  const meta = {};
  let canonical = "";
  for (const m of text.matchAll(/<(meta|link)\b([^>]*)>/gi)) {
    const a = attributes(m[2]);
    if (m[1].toLowerCase() === "meta" && a.property) meta[a.property] ??= a.content ?? "";
    if (m[1].toLowerCase() === "link" && a.rel === "canonical") canonical ||= a.href ?? "";
  }
  const id = canonical.match(/\/channel\/(UC[\w-]{22})/)?.[1] ?? text.match(/"(?:externalId|channelId)":"(UC[\w-]{22})"/)?.[1] ?? "";
  if (!id || !meta["og:title"]) throw new Error("that page doesn't look like a YouTube channel");
  return {
    id,
    title: meta["og:title"],
    image: meta["og:image"] ?? "",
    url: `https://www.youtube.com/channel/${id}`,
  };
}

export const youtube = {
  ready: () => true,
  missing: null,
  hint: "paste a channel URL",
  accepts: (q) => parseYouTube(q) !== null,

  async search(q) {
    const found = parseYouTube(q);
    if (!found) return [];
    let url = found.url;
    // a video: its oEmbed names the channel
    if (found.type === "video") {
      url = (await getJson(`https://www.youtube.com/oembed?${new URLSearchParams({ url: found.url, format: "json" })}`)).author_url;
      if (!url) throw new Error("YouTube didn't say whose video that is");
    }
    const c = await channelPage(url);
    return [{ id: c.id, title: c.title, creator: "", year: "", image: c.image, thumb: c.image, isbn: "", pages: "", description: "", url: c.url }];
  },
};
