import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLink, oembed } from "../../src/catalogs/oembed.js";
import { search, searchCache } from "../../src/catalogs/index.js";
import { findCovers } from "../../src/catalogs/covers.js";

const V = "aBcDeFgHiJ0";
const WATCH = `https://www.youtube.com/watch?v=${V}`;

test("oembed: every YouTube video URL form, the start time kept", () => {
  const yt = (url = WATCH) => ({ provider: "youtube", id: WATCH, url, video: V });
  assert.deepEqual(parseLink(WATCH), yt());
  assert.deepEqual(parseLink(`https://youtu.be/${V}`), yt());
  assert.deepEqual(parseLink(`youtu.be/${V}?si=tracking`), yt());
  assert.deepEqual(parseLink(`https://www.youtube.com/shorts/${V}`), yt());
  assert.deepEqual(parseLink(`https://www.youtube.com/live/${V}?feature=share`), yt());
  assert.deepEqual(parseLink(`https://www.youtube.com/embed/${V}?start=90`), yt(`${WATCH}&t=90`));
  assert.deepEqual(parseLink(`https://m.youtube.com/watch?v=${V}&t=1m30s&list=PLx`), yt(`${WATCH}&t=1m30s`));
  assert.deepEqual(parseLink(`https://youtu.be/${V}?t=42`), yt(`${WATCH}&t=42`));
  assert.deepEqual(parseLink(`https://music.youtube.com/watch?v=${V}`), yt());
});

test("oembed: SoundCloud and Vimeo links, in their plain form", () => {
  assert.deepEqual(parseLink("https://soundcloud.com/quiet-orbit/night-shift-mix?utm_source=x"),
    { provider: "soundcloud", id: "https://soundcloud.com/quiet-orbit/night-shift-mix", url: "https://soundcloud.com/quiet-orbit/night-shift-mix" });
  assert.equal(parseLink("m.soundcloud.com/quiet-orbit/sets/winter").url, "https://soundcloud.com/quiet-orbit/sets/winter");
  assert.equal(parseLink("https://on.soundcloud.com/AbCd1234").url, "https://on.soundcloud.com/AbCd1234");
  assert.equal(parseLink("https://vimeo.com/123456789").url, "https://vimeo.com/123456789");
  assert.equal(parseLink("https://vimeo.com/123456789/0a1b2c3d4e").url, "https://vimeo.com/123456789/0a1b2c3d4e");
  assert.equal(parseLink("https://vimeo.com/channels/staffpicks/123456789").url, "https://vimeo.com/123456789");
  assert.equal(parseLink("https://player.vimeo.com/video/123456789?h=0a1b2c3d4e").url, "https://vimeo.com/123456789/0a1b2c3d4e");
});

test("oembed: anything else isn't a link to feature", () => {
  for (const no of ["a talk about lathes", "https://www.youtube.com/@lathe", `https://www.youtube.com/channel/UC${"x".repeat(22)}`, "https://vimeo.com/staff",
    "https://example.com/watch?v=" + V, "https://soundcloud.com/", "https://youtu.be/short", ""]) {
    assert.equal(parseLink(no), null, no);
  }
});

/** Stand in for fetch: oEmbed answers by host, image HEADs by `images`. */
function fakeProviders(t, { images = {} } = {}) {
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const u = new URL(String(url));
    asked.push({ url: String(url), method: init?.method ?? "GET" });
    if (init?.method === "HEAD") return new Response(null, { status: images[String(url)] ?? 404 });
    const target = u.searchParams.get("url");
    if (u.hostname === "www.youtube.com") return Response.json({ title: "Turning a Bowl", author_name: "Lathe & Lumber", author_url: "https://www.youtube.com/@lathe", thumbnail_url: `https://i.ytimg.com/vi/${V}/hqdefault.jpg` });
    if (u.hostname === "soundcloud.com") return Response.json({ title: "Night Shift Mix by Quiet Orbit", author_name: "Quiet Orbit", thumbnail_url: "https://i1.sndcdn.com/artworks-000000-abc-t500x500.jpg", url: target });
    if (u.hostname === "vimeo.com") return Response.json({ title: "Tidepools", author_name: "Small Engines", upload_date: "2019-06-02 10:00:00", thumbnail_url: "https://i.vimeocdn.com/video/1-abc-d_295x166?region=us" });
    return new Response("not found", { status: 404 });
  });
  return asked;
}

test("oembed: a YouTube video maps to the catalog shape, preferring the HD thumbnail", async (t) => {
  const max = `https://i.ytimg.com/vi/${V}/maxresdefault.jpg`;
  const asked = fakeProviders(t, { images: { [max]: 200 } });
  const [r] = await oembed.search(`https://youtu.be/${V}?t=42`);
  assert.deepEqual(r, {
    id: WATCH, title: "Turning a Bowl", creator: "Lathe & Lumber", year: "",
    image: max, thumb: `https://i.ytimg.com/vi/${V}/hqdefault.jpg`,
    isbn: "", pages: "", description: "", url: `${WATCH}&t=42`, provider: "youtube",
  });
  // oEmbed is asked about the plain link
  assert.match(asked[0].url, /^https:\/\/www\.youtube\.com\/oembed\?url=https%3A%2F%2Fwww\.youtube\.com%2Fwatch%3Fv%3DaBcDeFgHiJ0&format=json$/);
});

test("oembed: no HD thumbnail falls back to hqdefault", async (t) => {
  fakeProviders(t);
  const [r] = await oembed.search(WATCH);
  assert.equal(r.image, `https://i.ytimg.com/vi/${V}/hqdefault.jpg`);
});

test("oembed: SoundCloud drops the \"by artist\" from titles; Vimeo gives its year and a bigger thumbnail", async (t) => {
  fakeProviders(t);
  const [sc] = await oembed.search("https://soundcloud.com/quiet-orbit/night-shift-mix");
  assert.deepEqual([sc.title, sc.creator, sc.provider, sc.image], ["Night Shift Mix", "Quiet Orbit", "soundcloud", "https://i1.sndcdn.com/artworks-000000-abc-t500x500.jpg"]);
  const [vm] = await oembed.search("https://vimeo.com/123456789");
  assert.deepEqual([vm.title, vm.creator, vm.year, vm.provider], ["Tidepools", "Small Engines", "2019", "vimeo"]);
  assert.equal(vm.image, "https://i.vimeocdn.com/video/1-abc-d_1280x720?region=us");
  assert.equal(vm.thumb, "https://i.vimeocdn.com/video/1-abc-d_295x166?region=us");
});

test("oembed: words get the hint and never reach the network", async (t) => {
  searchCache.clear();
  const asked = fakeProviders(t);
  assert.deepEqual(await search("oembed", "a talk about lathes", {}), { source: "oembed", results: [], hint: "paste a YouTube, SoundCloud or Vimeo link" });
  assert.equal(asked.length, 0);
});

test("oembed: the cover picker finds a link's thumbnails from its url", async (t) => {
  fakeProviders(t);
  const covers = await findCovers("oembed", { title: "Tidepools", url: "https://vimeo.com/123456789" }, {});
  assert.deepEqual(covers.map((c) => c.image), ["https://i.vimeocdn.com/video/1-abc-d_1280x720?region=us", "https://i.vimeocdn.com/video/1-abc-d_295x166?region=us"]);
});
