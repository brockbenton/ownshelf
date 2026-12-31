import { test } from "node:test";
import assert from "node:assert/strict";
import { SOURCES, detectSource, getSource, readFileSource, fetchAccountSource, scoreRecord } from "../src/sources/index.js";
import { ImportError } from "../src/import/errors.js";
import { normalize } from "../src/config.js";
import { STARTER } from "../src/init.js";
import { chooseCollection } from "../src/import/index.js";

const GOODREADS = `Book Id,Title,Author,ISBN,ISBN13,My Rating,Number of Pages,Year Published,Original Publication Year,Date Read,Date Added,Bookshelves,Exclusive Shelf,My Review,Private Notes
11,The Glass Orchard,Wren Ashby,,,4,300,2020,2020,2026/01/05,2025/12/01,,read,,
12,Salt Lanterns,Ode Marlow,,,0,,,2019,,2026/02/01,,currently-reading,,
13,A Map of Small Rivers,Ines Vale,,,0,,,2021,,2026/02/01,to-read,to-read,,
14,Paper Comets,Tam Okoro,,,0,,,2018,2026/03/01,2026/03/01,,read,Loved it,
`;
const LETTERBOXD = "Date,Name,Year,Letterboxd URI\n2026-01-01,Night Ferry,2011,https://boxd.it/a1\n";
const LIST = "Letterboxd list export v7\nDate,Name,Tags,URL,Description\n2026-01-01,Rainy days,,https://letterboxd.com/u/list/rainy/,\n\nPosition,Name,Year,URL,Description\n1,Night Ferry,2011,https://letterboxd.com/film/night-ferry/,\n";
const CSV = "Name,Status,Rating\nTin Moon,Completed,8\nHollow Keep,Backlog,\nRust Garden,,\n";

const buf = (s) => Buffer.from(s);

test("sources: every source has the shared shape", () => {
  for (const s of SOURCES) {
    assert.match(s.id, /^[a-z0-9-]+$/);
    assert.ok(s.label && Array.isArray(s.kinds) && typeof s.score === "function", s.id);
    assert.ok((s.detect && s.read) || (s.needs && s.fetch), `${s.id} reads files or fetches an account`);
  }
});

test("sources: detection order picks the specific reader before the catch-all CSV", () => {
  assert.deepEqual(SOURCES.map((s) => s.id).slice(-1), ["csv"]);
  assert.equal(detectSource(buf(GOODREADS)).id, "goodreads");
  assert.equal(detectSource(buf(LETTERBOXD)).id, "letterboxd");
  assert.equal(detectSource(buf(LIST)).id, "letterboxd");
  assert.equal(detectSource(buf(CSV)).id, "csv");
  // the generic reader would happily read a Goodreads file too, so order matters
  assert.ok(getSource("csv").detect(buf(GOODREADS)));
  assert.throws(() => detectSource(Buffer.alloc(0)), /empty/);
  assert.throws(() => getSource("nope"), ImportError);
});

test("sources: records carry kind, source and a stable sourceId", async () => {
  const gr = await readFileSource(buf(GOODREADS));
  assert.equal(gr.kind, "books");
  assert.deepEqual(gr.records.map((r) => [r.kind, r.source, r.sourceId]), [["books", "goodreads", "11"], ["books", "goodreads", "12"], ["books", "goodreads", "13"], ["books", "goodreads", "14"]]);
  assert.equal(gr.records[0].url, "https://www.goodreads.com/book/show/11");

  const lb = await readFileSource(buf(LETTERBOXD));
  assert.equal(lb.records[0].sourceId, "night ferry (2011)");

  const any = await readFileSource(buf(CSV));
  assert.equal(any.kind, "any");
  assert.equal(any.records[0].sourceId, "tin moon");
  // --from overrides detection
  assert.equal((await readFileSource(buf(GOODREADS), { from: "csv" })).source.id, "csv");
});

test("sources: goodreads scores", async () => {
  const { source, records } = await readFileSource(buf(GOODREADS));
  const s = records.map((r) => scoreRecord(source, r));
  assert.deepEqual(s[0], { score: 0.8, reasons: ["rated 4★", "read"] });
  assert.deepEqual(s[1], { score: 0.6, reasons: ["reading now"] });
  assert.deepEqual(s[2], { score: 0.3, reasons: ["want to read"] });
  assert.deepEqual(s[3], { score: 0.95, reasons: ["reviewed", "read"] });
});

test("sources: letterboxd scores", async () => {
  const { source, records } = await readFileSource(buf("Date,Name,Year,Letterboxd URI,Rating,Rewatch,Review,Tags,Watched Date\nx,Night Ferry,2011,u,3.5,,So good,,2026-01-01\nx,Low Tide,2015,u,,,,,2026-01-02\n"));
  assert.deepEqual(scoreRecord(source, records[0]), { score: 0.95, reasons: ["reviewed", "rated 3.5★", "watched"] });
  assert.deepEqual(scoreRecord(source, records[1]), { score: 0.7, reasons: ["watched"] });
});

test("sources: generic csv scores, and neutral without signals", async () => {
  const { source, records } = await readFileSource(buf(CSV));
  assert.deepEqual(records.map((r) => scoreRecord(source, r).score), [0.8, 0.3, 0.5]);
  assert.deepEqual(scoreRecord(source, records[2]), { score: 0.5, reasons: [] });
  assert.deepEqual(scoreRecord(null, {}), { score: 0.5, reasons: [] });
});

test("sources: a kind picks its collection by catalog, --into overrides it", () => {
  const config = normalize(structuredClone(STARTER), "/tmp/site");
  assert.equal(chooseCollection(config, "books").id, "books");
  assert.equal(chooseCollection(config, "games").id, "games");
  assert.equal(chooseCollection(config, "podcasts").id, "podcasts");
  assert.equal(chooseCollection(config, "films", "tv").id, "tv");
  assert.equal(chooseCollection(config, "channels").id, "channels");
  // a site from before channels has none to put them in
  const older = normalize({ collections: structuredClone(STARTER).collections.filter((c) => c.id !== "channels") }, "/tmp/site");
  // so it says to add one, instead of offering to put channels anywhere
  assert.throws(() => chooseCollection(older, "channels"), /no channels collection/);
  assert.equal(chooseCollection(older, "channels", "films").id, "films"); // --into still overrides
  assert.throws(() => chooseCollection(config, "any"), /--into/);
});

test("sources: account sources name the keys they're missing", async () => {
  const fake = { id: "fake-account", label: "Fake", kinds: ["games"], needs: ["FAKE_KEY", "FAKE_ID"], fetch: async () => [{ kind: "games", title: "x" }], score: () => ({ score: 0.9, reasons: [] }) };
  SOURCES.unshift(fake);
  try {
    await assert.rejects(fetchAccountSource("fake-account", { FAKE_ID: "1" }), /needs FAKE_KEY in \.env/);
    const r = await fetchAccountSource("fake-account", { FAKE_KEY: "k", FAKE_ID: "1" });
    assert.equal(r.kind, "games");
    await assert.rejects(readFileSource(buf("x"), { from: "fake-account" }), /account, not a file/);
  } finally {
    SOURCES.shift();
  }
});
