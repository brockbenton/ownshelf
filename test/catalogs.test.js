import { test } from "node:test";
import assert from "node:assert/strict";
import { musicbrainz, timing } from "../src/catalogs/musicbrainz.js";
import { search } from "../src/catalogs/index.js";
import { suggest } from "../src/catalogs/spelling.js";

timing.gap = 0;
timing.retryWaits = [0, 0];

const group = { id: "g1", title: "Third Eye", "primary-type": "Album", "artist-credit": [{ name: "Tool" }] };

/** Stand in for fetch with a list of statuses; records each URL asked for. */
function fakeFetch(t, statuses) {
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    asked.push(String(url));
    const status = statuses.shift() ?? 200;
    return new Response(JSON.stringify(status === 200 ? { "release-groups": [group] } : { error: "busy" }), { status });
  });
  return asked;
}

test("musicbrainz: retries through busy 503s", async (t) => {
  const asked = fakeFetch(t, [503, 503, 200]);
  const results = await musicbrainz.search("third eye");
  assert.equal(asked.length, 3);
  assert.deepEqual(results.map((r) => [r.title, r.creator]), [["Third Eye", "Tool"]]);
});

test("musicbrainz: gives up with a plain message when it stays busy", async (t) => {
  fakeFetch(t, [503, 503, 503]);
  await assert.rejects(musicbrainz.search("third eye"), /busy; try again in a moment/);
});

test("musicbrainz: a search typed past never reaches the network", async (t) => {
  const asked = fakeFetch(t, []);
  const [older, newer] = await Promise.all([musicbrainz.search("third"), musicbrainz.search("third eye")]);
  assert.deepEqual(older, []);
  assert.equal(newer.length, 1);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /query=third\+eye/);
});

// ---------- misspellings ----------

/** Fake fetch by URL: Wikipedia answers with `wiki`, Open Library finds only `known` titles. */
function fakeWeb(t, { wiki, known }) {
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = new URL(String(url));
    asked.push(u.hostname);
    if (u.hostname === "en.wikipedia.org") return Response.json({ query: wiki });
    const q = (u.searchParams.get("q") ?? "").toLowerCase();
    const docs = known.includes(q) ? [{ key: "/works/OL1W", title: "Heated Rivalry", author_name: ["Rachel Reid"] }] : [];
    return Response.json({ docs });
  });
  return asked;
}

test("spelling: Wikipedia's suggestion, or a top hit that's the query spelled right", async (t) => {
  fakeWeb(t, { wiki: { searchinfo: { suggestion: "heated rivalry" }, search: [] }, known: [] });
  assert.equal(await suggest("Heated Rivelry"), "heated rivalry");
  t.mock.restoreAll();
  fakeWeb(t, { wiki: { search: [{ title: "Severance (TV series)" }] }, known: [] });
  assert.equal(await suggest("severence"), "severance");
  t.mock.restoreAll();
  fakeWeb(t, { wiki: { search: [{ title: "Abbots Morton" }] }, known: [] });
  assert.equal(await suggest("spirted away"), null); // an unrelated article isn't a correction
});

test("search: a miss is retried with the likely spelling, and says so", async (t) => {
  fakeWeb(t, { wiki: { searchinfo: { suggestion: "heated rivalry" }, search: [] }, known: ["heated rivalry"] });
  const r = await search("openlibrary", "heated rivelry", {});
  assert.equal(r.corrected, "heated rivalry");
  assert.equal(r.results[0].title, "Heated Rivalry");
});

test("search: a hit never asks Wikipedia", async (t) => {
  const asked = fakeWeb(t, { wiki: {}, known: ["heated rivalry"] });
  const r = await search("openlibrary", "heated rivalry", {});
  assert.equal(r.corrected, undefined);
  assert.equal(r.results.length, 1);
  assert.ok(!asked.includes("en.wikipedia.org"));
});

test("search: if the spelling check fails, it's just no results", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => new URL(String(url)).hostname === "en.wikipedia.org"
    ? new Response("down", { status: 503 })
    : Response.json({ docs: [] }));
  assert.deepEqual(await search("openlibrary", "zzqx", {}), { source: "openlibrary", results: [] });
});

test("musicbrainz: a search goes ahead of background cover lookups waiting their turn", async (t) => {
  const { mbJson } = await import("../src/catalogs/musicbrainz.js");
  const order = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    order.push(new URL(url).searchParams.get("query"));
    return Response.json({ "release-groups": [] });
  });
  await new Promise((r) => setTimeout(r, 10)); // let earlier tests' turns finish
  const covers = ["a", "b", "c"].map((q) => mbJson(`https://musicbrainz.org/ws/2/release-group?query=${q}`));
  const search = musicbrainz.search("wanted");
  await Promise.all([...covers, search]);
  // the first lookup was already on its way; the search went next
  assert.deepEqual(order, ["a", "wanted", "b", "c"]);
});

test("musicbrainz: a lookup that's given up leaves the line without a request", async (t) => {
  const { mbJson } = await import("../src/catalogs/musicbrainz.js");
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json({});
  });
  assert.equal(await mbJson("https://musicbrainz.org/ws/2/x", { stale: () => true }), null);
  assert.equal(calls, 0);
});

test("musicbrainz: lookups that gave up while waiting don't hold up the ones behind them", async (t) => {
  const { mbJson, timing } = await import("../src/catalogs/musicbrainz.js");
  const gap = timing.gap;
  timing.gap = 60;
  t.after(() => { timing.gap = gap; });
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    asked.push([new URL(url).searchParams.get("query"), Date.now()]);
    return Response.json({});
  });
  await new Promise((r) => setTimeout(r, 1200)); // let earlier tests' turns finish
  const live = (q) => mbJson(`https://musicbrainz.org/ws/2/x?query=${q}`);
  const gaveUp = (q) => mbJson(`https://musicbrainz.org/ws/2/x?query=${q}`, { stale: () => true });
  await Promise.all([live("first"), gaveUp("b"), gaveUp("c"), gaveUp("d"), live("last")]);
  assert.deepEqual(asked.map(([q]) => q), ["first", "last"]);
  // one gap between them, not four
  assert.ok(asked[1][1] - asked[0][1] < 3 * timing.gap, `${asked[1][1] - asked[0][1]} ms apart`);
});

test("covers: the cover picker waits its turn at MusicBrainz instead of giving up", async (t) => {
  const { findCovers } = await import("../src/catalogs/covers.js");
  const { timing } = await import("../src/catalogs/musicbrainz.js");
  const gap = timing.gap;
  timing.gap = 0;
  t.after(() => { timing.gap = gap; });
  // every look at the clock is 10 s later, as if the line were long: a
  // lookup with a 6 s deadline would give up before its turn
  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => (clock += 10_000);
  t.after(() => { Date.now = realNow; });
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = new URL(url);
    if (u.hostname === "musicbrainz.org") return Response.json({ "release-groups": [{ id: "g" }] });
    if (u.hostname === "coverartarchive.org") return Response.json({ images: [{ front: true, image: "https://img/cover.jpg" }] });
    return Response.json({ results: [] });
  });
  const covers = await findCovers("musicbrainz", { title: "Some Album", creator: "Someone" }, {});
  assert.deepEqual(covers.map((c) => c.source), ["cover art archive"]);
});

test("search: a repeat search is answered from memory; an empty one isn't remembered", async (t) => {
  const { searchCache } = await import("../src/catalogs/index.js");
  searchCache.clear();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    calls++;
    const term = new URL(url).searchParams.get("term");
    return Response.json({ results: term === "nothing here" ? [] : [{ collectionId: 1, collectionName: "Tidepool Radio", artistName: "Tidepool Media" }] });
  });
  const first = await search("applepodcasts", "Tidepool", {});
  const again = await search("applepodcasts", "  tidepool ", {});
  assert.equal(first.results[0].title, "Tidepool Radio");
  assert.deepEqual(again, first);
  assert.equal(calls, 1);
  await search("applepodcasts", "nothing here", {}).catch(() => {});
  const before = calls;
  await search("applepodcasts", "nothing here", {}).catch(() => {});
  assert.ok(calls > before, "an empty answer is asked again");
  searchCache.clear();
});

test("search: a query shorter than the catalog takes isn't sent", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; return Response.json({ docs: [] }); });
  assert.deepEqual(await search("openlibrary", "ab", {}), { source: "openlibrary", results: [], tooShort: 3 });
  assert.equal(calls, 0);
});

test("openlibrary: the work's cover, unless the best edition is a translation", async (t) => {
  const { openlibrary } = await import("../src/catalogs/openlibrary.js");
  t.mock.method(globalThis, "fetch", async () => Response.json({ docs: [
    // same title: another country's printing, so the work's own cover
    { key: "/works/OL1W", title: "Digital Minimalism", cover_i: 1, editions: { docs: [{ title: "Digital Minimalism", cover_i: 2 }] } },
    // a translated title: its cover is the one wanted
    { key: "/works/OL2W", title: "The Lord of the Rings", cover_i: 3, editions: { docs: [{ title: "Der Herr der Ringe", cover_i: 4 }] } },
    // no work cover: the edition's is better than none
    { key: "/works/OL3W", title: "Dune", editions: { docs: [{ title: "Dune", cover_i: 5 }] } },
  ] }));
  const covers = (await openlibrary.search("x", {})).map((r) => r.image.match(/\/id\/(\d+)-/)[1]);
  assert.deepEqual(covers, ["1", "4", "5"]);
});
