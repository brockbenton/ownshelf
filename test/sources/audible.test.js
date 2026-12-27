import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { detectSource, getSource, readFileSource, scoreRecord } from "../../src/sources/index.js";
import { looseDate } from "../../src/sources/audible.js";

const fixture = (name) => readFile(new URL(`../fixtures/audible/${name}`, import.meta.url));
const audible = getSource("audible");
const score = (r) => scoreRecord(audible, r);

test("audible: Libation and OpenAudible CSVs are detected, before the catch-all CSV and Goodreads", async () => {
  for (const name of ["libation.csv", "libation-de.csv", "openaudible.csv"]) {
    assert.equal(detectSource(await fixture(name), name).id, "audible", name);
  }
  assert.equal(detectSource(Buffer.from("Title,Author,ASIN\nx,y,z\n")).id, "csv");
});

test("audible: a Libation export gives books with narrators, ratings and finished status", async () => {
  const { kind, records, notes } = await readFileSource(await fixture("libation.csv"));
  assert.equal(kind, "books");
  // the podcast episode is left out; its show comes in
  assert.deepEqual(records.map((r) => r.title), ["The Lantern Keeper", "Small Engines of Tuesday", "Tidewater Almanac", "The Quiet Hour Podcast", "Paper Harbors"]);
  assert.deepEqual(notes, ["1 podcast episode left out: their shows come in instead"]);
  const by = Object.fromEntries(records.map((r) => [r.title, r]));

  const lantern = by["The Lantern Keeper"];
  assert.equal(lantern.source, "audible");
  assert.equal(lantern.sourceId, "B0EXAMPLE1");
  assert.equal(lantern.creator, "Mara Quill, Ted Ashby");
  assert.equal(lantern.year, "2021");
  assert.equal(lantern.rating, 5);
  assert.equal(lantern.status, "read");
  assert.equal(lantern.image, "https://images-na.ssl-images-amazon.com/images/I/51AbCdEfGhL._SL500_.jpg");
  assert.equal(lantern.url, "https://www.audible.com/pd/B0EXAMPLE1");
  assert.deepEqual(lantern.extra, { format: "audiobook", narrator: "Ines Dorado" });
  assert.equal(lantern.signals.added, "2024-03-14");
  assert.deepEqual(lantern.groups, ["finished"]);
  assert.deepEqual(score(lantern), { score: 0.9, reasons: ["rated 5★", "finished"] });

  const engines = by["Small Engines of Tuesday"];
  assert.equal(engines.url, "https://www.audible.co.uk/pd/B0EXAMPLE2");
  assert.equal(engines.extra.narrator, "Ola Brandt, Pim Varga");
  assert.equal(engines.status, "to-read");
  assert.equal(engines.image, "https://images-na.ssl-images-amazon.com/images/I/41ZyXwVuTsL._SL500_.jpg");
  assert.deepEqual(score(engines), { score: 0.2, reasons: ["in your library, not started"] });

  const plus = by["Tidewater Almanac"];
  assert.equal(plus.image, "");
  assert.deepEqual(plus.groups, ["not started", "Audible Plus"]);
  assert.deepEqual(score(plus), { score: 0.2, reasons: ["free with Audible Plus"] });

  const show = by["The Quiet Hour Podcast"];
  assert.deepEqual(show.groups, ["not started", "podcasts"]);
  assert.deepEqual(score(show), { score: 0.2, reasons: ["podcast"] });

  // rated but not finished: the rating carries it
  assert.deepEqual(score(by["Paper Harbors"]), { score: 0.8, reasons: ["rated 3.5★"] });
});

test("audible: a Libation export from a German computer (semicolons, day-first dates, decimal commas)", async () => {
  const { records } = await readFileSource(await fixture("libation-de.csv"));
  assert.deepEqual(records.map((r) => [r.title, r.status, r.rating, r.year, r.signals.added, r.url]), [
    ["Der Nachtzug", "read", 4.5, "2021", "2024-03-14", "https://www.audible.de/pd/B0EXAMPLE7"],
    ["Leise Felder", "to-read", undefined, "2019", "2025-02-01", "https://www.audible.de/pd/B0EXAMPLE8"],
  ]);
});

test("audible: an OpenAudible export reads its field names; with no progress, everything is not started", async () => {
  const { records } = await readFileSource(await fixture("openaudible.csv"));
  assert.deepEqual(records.map((r) => [r.sourceId, r.title, r.creator, r.extra.narrator, r.year, r.status, r.url]), [
    ["B0EXAMPLE1", "The Lantern Keeper", "Mara Quill, Ted Ashby", "Ines Dorado", "2021", "to-read", "https://www.audible.com/pd/B0EXAMPLE1"],
    ["B0EXAMPLE9", "Glass Orchard", "Pim Varga", "Rue Fenn", "2017", "to-read", "https://www.audible.com/pd/B0EXAMPLE9"],
  ]);
  // "Ave. Rating" is everyone's, not yours
  assert.equal(records[0].rating, undefined);
  assert.equal(records[1].signals.added, "2023-11-02");
});

test("audible: a progress column, when an export has one, says how far in you are", async () => {
  const csv = "ASIN,Title,Author,Narrated By,Progress\nB01,Halfway Book,A. Writer,N. Reader,65%\nB02,Barely Begun,A. Writer,N. Reader,0.1\nB03,All Done,A. Writer,N. Reader,100\n";
  const { records } = await readFileSource(Buffer.from(csv));
  assert.deepEqual(records.map((r) => [r.title, r.status, score(r).score, score(r).reasons]), [
    ["Halfway Book", "currently-reading", 0.6, ["65% listened"]],
    ["Barely Begun", "currently-reading", 0.4, ["10% listened"]],
    ["All Done", "read", 0.9, ["finished"]],
  ]);
});

test("audible: dates in every shape the two apps write", () => {
  assert.equal(looseDate("3/14/2024 10:02:11 AM"), "2024-03-14");
  assert.equal(looseDate("14.03.2024 10:02:11"), "2024-03-14");
  assert.equal(looseDate("14/03/2024"), "2024-03-14");
  assert.equal(looseDate("03-14-2024"), "2024-03-14");
  assert.equal(looseDate("2024-03-14T10:02:11"), "2024-03-14");
  assert.equal(looseDate("02-Jun-2021"), "");
});
