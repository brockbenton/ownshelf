import { test } from "node:test";
import assert from "node:assert/strict";
import { parseYouTube, channelPage, youtube } from "../../src/catalogs/youtube.js";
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

test("youtube catalog: channel URLs in every form, and videos", () => {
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

test("youtube catalog: reads the channel's name, avatar and id from its page", async (t) => {
  const asked = fakeYouTube(t, { "https://www.youtube.com/@lathe": PAGE });
  const [r] = await youtube.search("https://www.youtube.com/@lathe");
  assert.deepEqual(r, {
    id: ID, title: "Lathe & Lumber", creator: "", year: "", image: AVATAR, thumb: AVATAR,
    isbn: "", pages: "", description: "", url: `https://www.youtube.com/channel/${ID}`,
  });
  // says no to tracking cookies, which skips the EU consent page
  assert.equal(asked[0].cookie, "SOCS=CAI");
});

test("youtube catalog: a video URL finds its channel through oEmbed", async (t) => {
  const asked = fakeYouTube(t, {
    "https://www.youtube.com/oembed": { title: "Turning a Bowl", author_name: "Lathe & Lumber", author_url: "https://www.youtube.com/@lathe" },
    "https://www.youtube.com/@lathe": PAGE,
  });
  const [r] = await youtube.search("https://youtu.be/dQw4w9WgXcQ?t=42");
  assert.equal(r.id, ID);
  assert.match(asked[0].url, /oembed\?url=https%3A%2F%2Fwww\.youtube\.com%2Fwatch%3Fv%3DdQw4w9WgXcQ&format=json/);
});

test("youtube catalog: the id falls back to the page's data when there's no canonical link", async (t) => {
  fakeYouTube(t, { "https://www.youtube.com/@lathe": PAGE.replace(/<link rel="canonical"[^>]*>/, "") });
  assert.equal((await channelPage("https://www.youtube.com/@lathe")).id, ID);
});

test("youtube catalog: consent pages and non-channel pages are clear errors", async (t) => {
  fakeYouTube(t, {
    "https://www.youtube.com/@eu": () => {
      const res = new Response("<html>Before you continue</html>");
      Object.defineProperty(res, "url", { value: "https://consent.youtube.com/m?continue=x" });
      return res;
    },
    "https://www.youtube.com/@empty": "<html><head><title>YouTube</title></head></html>",
  });
  await assert.rejects(channelPage("https://www.youtube.com/@eu"), /cookie consent page/);
  await assert.rejects(channelPage("https://www.youtube.com/@empty"), /doesn't look like a YouTube channel/);
  await assert.rejects(channelPage("https://www.youtube.com/@gone"), /HTTP 404/);
});

test("youtube catalog: typed words get the hint, not a search or a spelling check", async (t) => {
  searchCache.clear();
  const asked = fakeYouTube(t, { "https://www.youtube.com/@lathe": PAGE });
  assert.deepEqual(await search("youtube", "lathe and lumber", {}), { source: "youtube", results: [], hint: "paste a channel URL" });
  assert.equal(asked.length, 0);
  const found = await search("youtube", "https://www.youtube.com/@lathe", {});
  assert.equal(found.results[0].title, "Lathe & Lumber");
});

test("youtube catalog: a kept channel's avatar comes from its page", async (t) => {
  fakeYouTube(t, { [`https://www.youtube.com/channel/${ID}`]: PAGE });
  const covers = await findCovers("youtube", { title: "Lathe & Lumber", url: `https://www.youtube.com/channel/${ID}` }, {});
  assert.deepEqual(covers.map((c) => c.image), [AVATAR]);
  // no link, nothing to look up
  assert.deepEqual(await findCovers("youtube", { title: "Lathe & Lumber" }, {}), []);
});

test("youtube catalog: the admin sends no referrer, since YouTube's image host refuses localhost ones", async () => {
  const { readFile } = await import("node:fs/promises");
  const html = await readFile(new URL("../../ui/index.html", import.meta.url), "utf8");
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
});
