import { test } from "node:test";
import assert from "node:assert/strict";
import { parseYouTube, parseChannel, channelPage, channels } from "../../src/catalogs/channels.js";
import { search, searchCache } from "../../src/catalogs/index.js";
import { findCovers } from "../../src/catalogs/covers.js";

const ID = "UCAa1Aa1Aa1Aa1Aa1Aa1Aa1x";
const AVATAR = "https://yt3.googleusercontent.com/made-up-avatar=s900-c-k-c0x00ffffff-no-rj";
// the parts of a channel page this reads, attributes in YouTube's order
const PAGE = `<!DOCTYPE html><html><head>
<link rel="canonical" href="https://www.youtube.com/channel/${ID}">
<meta property="og:title" content="Lathe &amp; Lumber">
<meta property="og:image" content="${AVATAR}">
<meta property="og:type" content="profile">
</head><body><script>var ytInitialData = {"metadata":{"externalId":"${ID}"}};</script></body></html>`;

/** Stand in for fetch: answers by URL, records what was asked. */
function fakeYouTube(t, pages) {
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    url = String(url);
    asked.push({ url, cookie: init?.headers?.Cookie });
    const hit = Object.entries(pages).find(([prefix]) => url.startsWith(prefix));
    if (!hit) return new Response("not found", { status: 404 });
    const [, answer] = hit;
    if (typeof answer === "function") return answer(url);
    return typeof answer === "string" ? new Response(answer, { headers: { "content-type": "text/html" } }) : Response.json(answer);
  });
  return asked;
}

test("channels catalog, YouTube: channel URLs in every form, and videos", () => {
  const channel = (url) => ({ type: "channel", url });
  assert.deepEqual(parseYouTube("https://www.youtube.com/@lathe"), channel("https://www.youtube.com/@lathe"));
  assert.deepEqual(parseYouTube("youtube.com/@lathe/videos"), channel("https://www.youtube.com/@lathe"));
  assert.deepEqual(parseYouTube("https://m.youtube.com/@lathe?si=abc"), channel("https://www.youtube.com/@lathe"));
  assert.deepEqual(parseYouTube(`http://www.youtube.com/channel/${ID}`), channel(`https://www.youtube.com/channel/${ID}`));
  assert.deepEqual(parseYouTube(`https://music.youtube.com/channel/${ID}`), channel(`https://www.youtube.com/channel/${ID}`));
  assert.deepEqual(parseYouTube("https://www.youtube.com/c/LatheLumber"), channel("https://www.youtube.com/c/LatheLumber"));
  assert.deepEqual(parseYouTube("https://www.youtube.com/user/lathelumber"), channel("https://www.youtube.com/user/lathelumber"));
  assert.equal(parseYouTube("https://youtu.be/dQw4w9WgXcQ?t=42").type, "video");
  assert.equal(parseYouTube("https://www.youtube.com/watch?v=dQw4w9WgXcQ").id, "dQw4w9WgXcQ");
  for (const no of ["lathe and lumber", "https://vimeo.com/123", "https://www.youtube.com/channel/nope", "https://www.youtube.com/", "https://www.youtube.com/@", ""]) {
    assert.equal(parseYouTube(no), null, no);
  }
});

test("channels catalog, YouTube: reads the channel's name, avatar and id from its page", async (t) => {
  const asked = fakeYouTube(t, { "https://www.youtube.com/@lathe": PAGE });
  const [r] = await channels.search("https://www.youtube.com/@lathe");
  assert.deepEqual(r, {
    id: ID, title: "Lathe & Lumber", creator: "", year: "", image: AVATAR, thumb: AVATAR,
    isbn: "", pages: "", description: "", url: `https://www.youtube.com/channel/${ID}`, channel_id: ID, site: "YouTube",
  });
  // says no to tracking cookies, which skips the EU consent page
  assert.equal(asked[0].cookie, "SOCS=CAI");
});

test("channels catalog, YouTube: a video URL finds its channel through oEmbed", async (t) => {
  const asked = fakeYouTube(t, {
    "https://www.youtube.com/oembed": { title: "Turning a Bowl", author_name: "Lathe & Lumber", author_url: "https://www.youtube.com/@lathe" },
    "https://www.youtube.com/@lathe": PAGE,
  });
  const [r] = await channels.search("https://youtu.be/dQw4w9WgXcQ?t=42");
  assert.equal(r.id, ID);
  assert.match(asked[0].url, /oembed\?url=https%3A%2F%2Fwww\.youtube\.com%2Fwatch%3Fv%3DdQw4w9WgXcQ&format=json/);
});

test("channels catalog, YouTube: the id falls back to the page's data when there's no canonical link", async (t) => {
  fakeYouTube(t, { "https://www.youtube.com/@lathe": PAGE.replace(/<link rel="canonical"[^>]*>/, "") });
  assert.equal((await channelPage("https://www.youtube.com/@lathe")).id, ID);
});

test("channels catalog, YouTube: consent pages and non-channel pages are clear errors", async (t) => {
  fakeYouTube(t, {
    // redirects are followed by hand, so the consent page is a real redirect here
    "https://www.youtube.com/@eu": () => new Response(null, { status: 302, headers: { location: "https://consent.youtube.com/m?continue=x" } }),
    "https://consent.youtube.com/": "<html>Before you continue</html>",
    "https://www.youtube.com/@empty": "<html><head><title>YouTube</title></head></html>",
  });
  await assert.rejects(channelPage("https://www.youtube.com/@eu"), /cookie consent page/);
  await assert.rejects(channelPage("https://www.youtube.com/@empty"), /doesn't look like a YouTube channel/);
  await assert.rejects(channelPage("https://www.youtube.com/@gone"), /HTTP 404/);
});

test("channels catalog, YouTube: typed words get the hint, not a search or a spelling check", async (t) => {
  searchCache.clear();
  const asked = fakeYouTube(t, { "https://www.youtube.com/@lathe": PAGE });
  assert.deepEqual(await search("channels", "lathe and lumber", {}), { source: "channels", results: [], hint: "paste a channel link: YouTube, Rumble, Odysee, Twitch, Nebula…" });
  assert.equal(asked.length, 0);
  const found = await search("channels", "https://www.youtube.com/@lathe", {});
  assert.equal(found.results[0].title, "Lathe & Lumber");
});

test("channels catalog, YouTube: a kept channel's avatar comes from its page", async (t) => {
  fakeYouTube(t, { [`https://www.youtube.com/channel/${ID}`]: PAGE });
  const covers = await findCovers("channels", { title: "Lathe & Lumber", url: `https://www.youtube.com/channel/${ID}` }, {});
  assert.deepEqual(covers.map((c) => c.image), [AVATAR]);
  // no link, nothing to look up
  assert.deepEqual(await findCovers("channels", { title: "Lathe & Lumber" }, {}), []);
});

test("channels catalog, YouTube: the admin sends no referrer, since YouTube's image host refuses localhost ones", async () => {
  const { readFile } = await import("node:fs/promises");
  const html = await readFile(new URL("../../ui/index.html", import.meta.url), "utf8");
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
});

// Other sites: the parts of their channel pages this reads, made up, in each site's own markup
const RUMBLE = `<html><head><meta property=og:image content=https://cdn.example/banner.jpeg>
<meta property=og:title content="Workshop Weekly"><meta property=og:url content=https://rumble.com/c/workshopweekly>
</head><body><script>{"by":{"type":"channel","url":"https://rumble.com/c/workshopweekly","relative_url":"/c/workshopweekly","thumb":"https:\\/\\/cdn.example\\/avatar.jpeg"}}</script></body></html>`;
const ODYSEE = `<meta property="og:image" content="https://thumbs.example/odysee.jpg"/><meta property="og:title" content="Quiet Orbit Science"/>
<meta property="og:url" content="https://odysee.com/@quietorbit:4"/>`;
const NEBULA = `<meta data-ssr="true" property="og:title" content="Pixel Ferns"/><meta data-ssr="true" property="og:image" content="https://images.example/wide"/>
<script>{"id":"video_channel:1","images":{"avatar":{"alt_text":"","height":640,"src":"https://images.example/square","width":640}}}</script>`;
const TWITCH = `<meta property="og:title" content="tinykitchen - Twitch"/><meta property="og:image" content="https://cdn.example/tk-300x300.png"/>`;
const KICK = `<meta property="og:title" content="tinykitchen Live Stream - Watch Live on KICK"><meta property="og:image" content="https://files.example/tk.webp">`;
const PEERTUBE = `<title>Lathe &amp; Lumber - Example Tube</title><meta name="twitter:image" content="https://tube.example/avatar.png">`;

test("channels catalog: channel links on other sites, and their videos' links lead to the channel", () => {
  assert.deepEqual(parseChannel("https://rumble.com/c/WorkshopWeekly/videos"), { site: "Rumble", url: "https://rumble.com/c/WorkshopWeekly" });
  assert.deepEqual(parseChannel("rumble.com/user/someone"), { site: "Rumble", url: "https://rumble.com/user/someone" });
  // a Rumble video's link doesn't name its channel
  assert.deepEqual(parseChannel("https://rumble.com/v6abc-a-video.html"), { site: "Rumble", url: null });
  assert.deepEqual(parseChannel("https://odysee.com/@quietorbit:4/some-video:9"), { site: "Odysee", url: "https://odysee.com/@quietorbit:4" });
  assert.deepEqual(parseChannel("https://www.bitchute.com/channel/pixelferns/"), { site: "BitChute", url: "https://www.bitchute.com/channel/pixelferns" });
  assert.deepEqual(parseChannel("https://nebula.tv/pixelferns"), { site: "Nebula", url: "https://nebula.tv/pixelferns" });
  assert.deepEqual(parseChannel("https://nebula.tv/videos/pixelferns-a-video"), { site: "Nebula", url: null });
  assert.deepEqual(parseChannel("https://m.twitch.tv/tinykitchen/videos"), { site: "Twitch", url: "https://twitch.tv/tinykitchen" });
  assert.deepEqual(parseChannel("https://www.twitch.tv/directory"), { site: "Twitch", url: null });
  assert.deepEqual(parseChannel("https://kick.com/tinykitchen"), { site: "Kick", url: "https://kick.com/tinykitchen" });
  // any other page is read for what it says about itself
  assert.deepEqual(parseChannel("https://tube.example/c/lathe/videos/"), { site: "tube.example", url: "https://tube.example/c/lathe/videos" });
  for (const no of ["lathe and lumber", "lathe", "", "ftp://tube.example/c/lathe", "https://localhost/c/x"]) assert.equal(parseChannel(no), null, no);
});

test("channels catalog: reads each site's name and avatar, not its banner", async (t) => {
  fakeYouTube(t, {
    "https://rumble.com/c/WorkshopWeekly": RUMBLE,
    "https://odysee.com/@quietorbit:4": ODYSEE,
    "https://nebula.tv/pixelferns": NEBULA,
    "https://www.twitch.tv/tinykitchen": TWITCH,
    "https://kick.com/tinykitchen": KICK,
    "https://tube.example/c/lathe": PEERTUBE,
  });
  const one = async (url) => {
    const [r] = await channels.search(url);
    return { title: r.title, image: r.image, url: r.url, site: r.site, channel_id: r.channel_id };
  };
  assert.deepEqual(await one("https://rumble.com/c/WorkshopWeekly"), { title: "Workshop Weekly", image: "https://cdn.example/avatar.jpeg", url: "https://rumble.com/c/workshopweekly", site: "Rumble", channel_id: "" });
  assert.deepEqual(await one("https://odysee.com/@quietorbit:4/a-video:1"), { title: "Quiet Orbit Science", image: "https://thumbs.example/odysee.jpg", url: "https://odysee.com/@quietorbit:4", site: "Odysee", channel_id: "" });
  assert.equal((await one("https://nebula.tv/pixelferns")).image, "https://images.example/square");
  assert.deepEqual(await one("https://www.twitch.tv/tinykitchen"), { title: "tinykitchen", image: "https://cdn.example/tk-300x300.png", url: "https://www.twitch.tv/tinykitchen", site: "Twitch", channel_id: "" });
  assert.equal((await one("https://kick.com/tinykitchen")).title, "tinykitchen");
  assert.deepEqual(await one("https://tube.example/c/lathe"), { title: "Lathe & Lumber - Example Tube", image: "https://tube.example/avatar.png", url: "https://tube.example/c/lathe", site: "tube.example", channel_id: "" });
});

test("channels catalog: a link that isn't to a channel, or a page with no name, is a clear error", async (t) => {
  fakeYouTube(t, { "https://tube.example/blank": "<html><body>nothing</body></html>" });
  await assert.rejects(channels.search("https://rumble.com/v6abc-a-video.html"), /that Rumble link isn't to a channel/);
  await assert.rejects(channels.search("https://tube.example/blank"), /couldn't read a channel name/);
  // a YouTube playlist, search or home page isn't some other site's channel
  for (const link of ["https://www.youtube.com/playlist?list=PLxyz", "https://www.youtube.com/results?search_query=lathe", "https://www.youtube.com/"]) {
    assert.deepEqual(parseChannel(link), { site: "YouTube", url: null }, link);
    await assert.rejects(channels.search(link), /that YouTube link isn't to a channel/);
  }
});

test("channels catalog: pages on this machine or the local network are never fetched, redirects included", async (t) => {
  const asked = fakeYouTube(t, { "https://tube.example/moved": () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1:8080/admin" } }) });
  for (const link of ["http://127.0.0.1:8080/admin", "http://192.168.1.1/", "http://router.local/"]) {
    await assert.rejects(channels.search(link), /public internet/, link);
  }
  // a host with no dot isn't taken as a link at all
  assert.equal(parseChannel("http://localhost:4321/"), null);
  await assert.rejects(channels.search("https://tube.example/moved"), /public internet/);
  assert.deepEqual(asked.map((a) => a.url), ["https://tube.example/moved"]);
});

test("channels catalog: a page over 5 MB is given up on", async (t) => {
  fakeYouTube(t, { "https://tube.example/huge": `<title>x</title>${"x".repeat(6 * 1024 * 1024)}` });
  await assert.rejects(channels.search("https://tube.example/huge"), /over 5 MB/);
});

test("channels catalog: a kept channel's avatar comes from its page on any site", async (t) => {
  fakeYouTube(t, { "https://rumble.com/c/workshopweekly": RUMBLE });
  const covers = await findCovers("channels", { title: "Workshop Weekly", url: "https://rumble.com/c/workshopweekly" }, {});
  assert.deepEqual(covers.map((c) => [c.image, c.source]), [["https://cdn.example/avatar.jpeg", "rumble"]]);
});
