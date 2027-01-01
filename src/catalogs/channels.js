// Channels, from a pasted link: YouTube, Rumble, Odysee, BitChute, Nebula,
// Twitch, Kick, or any other channel page that names itself in its meta tags
// (a PeerTube instance, say). Searching these needs API keys, so this doesn't
// search: it reads the channel's page for its name and avatar.
import { getJson, getText } from "./http.js";
import { attributes, decodeEntities } from "../sources/xml.js";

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

/** A page's meta tags (by property or name) and its canonical link. */
function pageMeta(text) {
  const meta = {};
  let canonical = "";
  for (const m of text.matchAll(/<(meta|link)\b([^>]*)>/gi)) {
    const a = attributes(m[2]);
    const key = a.property ?? a.name;
    if (m[1].toLowerCase() === "meta" && key) meta[key] ??= a.content ?? "";
    if (m[1].toLowerCase() === "link" && a.rel === "canonical") canonical ||= a.href ?? "";
  }
  return { meta, canonical };
}

/** A YouTube channel's name, avatar and id, read from its page. */
export async function channelPage(url) {
  // SOCS=CAI says no to tracking cookies, which skips the EU consent page
  const { text, url: landed } = await getText(url, { headers: { Cookie: "SOCS=CAI", "Accept-Language": "en" } });
  if (/^https?:\/\/consent\./i.test(landed)) {
    throw new Error("YouTube showed a cookie consent page instead of the channel; try again, or add it by hand");
  }
  const { meta, canonical } = pageMeta(text);
  const id = canonical.match(/\/channel\/(UC[\w-]{22})/)?.[1] ?? text.match(/"(?:externalId|channelId)":"(UC[\w-]{22})"/)?.[1] ?? "";
  if (!id || !meta["og:title"]) throw new Error("that page doesn't look like a YouTube channel");
  return {
    id,
    title: meta["og:title"],
    image: meta["og:image"] ?? "",
    url: `https://www.youtube.com/channel/${id}`,
  };
}

// Sites other than YouTube. `channel` keeps the part of a path that names the
// channel (so a link to one of its videos still finds it), or null when the
// link isn't to a channel. `avatar` reads the avatar from the page where the
// og:image is a wide banner instead; `title` tidies the page's title.
const RESERVED = new Set(["videos", "directory", "search", "settings", "browse", "categories", "category", "following", "p", "downloads", "login", "signup"]);
const firstSegment = (p) => {
  const first = p.split("/").filter(Boolean)[0];
  return first && !RESERVED.has(first.toLowerCase()) ? `/${first}` : null;
};
const SITES = [
  {
    site: "Rumble",
    host: /^(www\.)?rumble\.com$/i,
    channel: (p) => p.match(/^\/(c|user)\/[^/]+/)?.[0] ?? null,
    // its videos list the channel with a 150px thumb: "relative_url":"/c/name","thumb":"…"
    avatar: (text, url) => {
      const path = new URL(url).pathname.toLowerCase();
      for (const m of text.matchAll(/"relative_url":"([^"]+)","thumb":"([^"]+)"/g)) if (m[1].toLowerCase() === path) return m[2].replace(/\\\//g, "/");
      return "";
    },
  },
  { site: "Odysee", host: /^odysee\.com$/i, channel: (p) => p.match(/^\/@[^/]+/)?.[0] ?? null },
  { site: "BitChute", host: /^(www\.|old\.)?bitchute\.com$/i, channel: (p) => p.match(/^\/channel\/[^/]+/)?.[0] ?? null },
  {
    site: "Nebula",
    host: /^nebula\.tv$/i,
    channel: firstSegment,
    // the channel's own avatar is the first video channel in the page's data
    avatar: (text) => text.match(/"id":"video_channel:[^"]*","images":\{"avatar":\{[^}]*"src":"([^"]+)"/)?.[1] ?? "",
  },
  { site: "Twitch", host: /^(www\.|m\.)?twitch\.tv$/i, channel: firstSegment, title: (t) => t.replace(/\s+-\s+Twitch$/i, "") },
  { site: "Kick", host: /^kick\.com$/i, channel: firstSegment, title: (t) => t.replace(/\s+Live Stream\s+-\s+Watch Live on KICK$/i, "") },
];

/**
 * What a pasted channel link points at, or null when it isn't a link:
 *   YouTube: what parseYouTube gives, with site "YouTube"
 *   a site above: { site, url } with the channel's own page, or { site, url: null } for one of its other pages
 *   any other web page: { site: its host, url }
 */
export function parseChannel(input) {
  const yt = parseYouTube(input);
  if (yt) return { site: "YouTube", ...yt };
  let s = String(input ?? "").trim();
  if (!s || /\s/.test(s)) return null;
  if (!/^https?:\/\//i.test(s)) {
    if (!/^[\w-]+(\.[\w-]+)+\//.test(s)) return null; // words, not a link
    s = `https://${s}`;
  }
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes(".")) return null;
  // a playlist, search or home page: YouTube, but not a channel
  if (/(^|\.)(youtube\.com|youtu\.be)$/i.test(u.hostname)) return { site: "YouTube", url: null };
  const known = SITES.find((x) => x.host.test(u.hostname));
  if (!known) return { site: u.hostname.replace(/^www\./i, ""), url: `${u.origin}${u.pathname}`.replace(/\/$/, "") };
  const path = known.channel(u.pathname);
  return { site: known.site, url: path ? `https://${u.hostname.replace(/^(m\.)/i, "")}${path}` : null };
}

/** A channel's name, avatar and link, read from its page on any site. */
export async function lookupChannel(found) {
  if (!found.url) throw new Error(`that ${found.site} link isn't to a channel; paste the channel's page`);
  if (found.site === "YouTube") {
    let url = found.url;
    // a video: its oEmbed names the channel
    if (found.type === "video") {
      url = (await getJson(`https://www.youtube.com/oembed?${new URLSearchParams({ url: found.url, format: "json" })}`)).author_url;
      if (!url) throw new Error("YouTube didn't say whose video that is");
    }
    const c = await channelPage(url);
    return { ...c, channel_id: c.id, site: "YouTube" };
  }
  const known = SITES.find((x) => x.site === found.site);
  const { text, url: landed } = await getText(found.url, { headers: { "Accept-Language": "en" } });
  const { meta, canonical } = pageMeta(text);
  const raw = meta["og:title"] || meta["twitter:title"] || decodeEntities(text.match(/<title[^>]*>([^<]*)/i)?.[1] ?? "").trim();
  const title = known?.title ? known.title(raw) : raw;
  if (!title) throw new Error(`couldn't read a channel name from that ${found.site} page; add it by hand`);
  const image = known?.avatar ? known.avatar(text, found.url) : meta["og:image"] || meta["twitter:image"] || "";
  const url = (known && meta["og:url"]) || (known && canonical) || (known ? found.url : landed.replace(/\/$/, ""));
  return { id: url, channel_id: "", site: found.site, title, image, url };
}

export const channels = {
  ready: () => true,
  label: "the channel's page",
  missing: null,
  hint: "paste a channel link: YouTube, Rumble, Odysee, Twitch, Nebula…",
  // what it takes, shown under the collection's name
  about: "paste a channel from YouTube, Rumble, Odysee, BitChute, Nebula, Twitch, Kick, PeerTube and more",
  accepts: (q) => parseChannel(q) !== null,

  async search(q) {
    const found = parseChannel(q);
    if (!found) return [];
    const c = await lookupChannel(found);
    return [{ id: c.id, title: c.title, creator: "", year: "", image: c.image, thumb: c.image, isbn: "", pages: "", description: "", url: c.url, channel_id: c.channel_id, site: c.site }];
  },
};
