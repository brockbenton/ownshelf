import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectSource, getSource, readFileSource, scoreRecord } from "../../src/sources/index.js";
import { parsePlist } from "../../src/sources/xml.js";
import { normalize } from "../../src/config.js";
import { STARTER } from "../../src/init.js";
import { runImport } from "../../src/import/index.js";

const FILE = fileURLToPath(new URL("../fixtures/apple-music/Library.xml", import.meta.url));
const music = getSource("apple-music");
const read = async () => (await readFileSource(await readFile(FILE), { name: "Library.xml" })).records;

test("apple music: a library export is detected, not mistaken for a podcast OPML or a CSV", async () => {
  assert.equal(detectSource(await readFile(FILE), "Library.xml").id, "apple-music");
  assert.equal(detectSource(Buffer.from('<?xml version="1.0"?><plist version="1.0"><dict><key>Name</key><string>x</string></dict></plist>')).id, "csv");
});

test("apple music: tracks become albums and shows; films and voice memos are left out", async () => {
  const records = await read();
  assert.deepEqual(records.map((r) => [r.kind, r.title, r.creator]), [
    ["albums", "Lantern Season", "The Paper Wolves"],
    ["albums", "Coastline Sessions", "Various Artists"],
    ["albums", "Northbound", "Halcyon Drift"],
    ["albums", "Only Song - Single", "Someone Else"],
    ["podcasts", "Tidepool Radio", "Tidepool Media"],
  ]);
  const [lantern, coast, north] = records;
  assert.equal(lantern.source, "apple-music");
  // from the album itself, not a track's id, so it's the same in every export
  assert.equal(lantern.sourceId, "albums:the paper wolves|lantern season");
  assert.equal(lantern.year, "2019");
  assert.deepEqual(lantern.signals, { plays: 71, tracks: 3, rank: 1 });
  assert.equal(lantern.listened, "2024-06-11");
  assert.equal(lantern.started, "2019-08-01");
  assert.equal(lantern.rating, 5); // the album's own rating
  assert.equal(coast.rating, 3); // the album's rating is computed, so it's ignored; the tracks' own 80 and 40 average 60
  assert.equal(north.rating, undefined);
  assert.equal(north.listened, "");
});

test("apple music: scores by plays within your own spread, with rating as a boost", async () => {
  const s = Object.fromEntries((await read()).map((r) => [r.title, scoreRecord(music, r)]));
  assert.deepEqual(s["Lantern Season"], { score: 0.9, reasons: ["among your most played", "71 plays", "rated 5★"] });
  assert.deepEqual(s["Coastline Sessions"], { score: 0.5, reasons: ["3 plays", "rated 3★"] });
  assert.deepEqual(s.Northbound, { score: 0.3, reasons: ["never played"] });
  // one song saved from a playlist ranks low however often it played
  assert.deepEqual(s["Only Song - Single"], { score: 0.3, reasons: ["40 plays", "1 track in library"] });
  assert.deepEqual(s["Tidepool Radio"], { score: 0.6, reasons: ["1 episode played"] });
  // a rating of 4 or more lifts an album you've rarely played
  assert.equal(scoreRecord(music, { kind: "albums", rating: 4, signals: { plays: 0, tracks: 8 } }).score, 0.8);
});

test("apple music: groups for the inbox", async () => {
  const g = Object.fromEntries((await read()).map((r) => [r.title, r.groups]));
  assert.deepEqual(g["Lantern Season"], ["most played", "played", "rated"]);
  assert.deepEqual(g.Northbound, ["never played"]);
  assert.deepEqual(g["Only Song - Single"], ["played", "single tracks"]);
});

test("apple music: albums and the podcast go to their own inboxes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-apple-"));
  try {
    const config = normalize(structuredClone(STARTER), root);
    const r = await runImport({ config, file: FILE });
    assert.deepEqual([r.collection, r.added, r.suggested], ["albums", 4, 2]);
    assert.deepEqual([r.also[0].collection, r.also[0].added], ["podcasts", 1]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("plist: the value types Apple uses", () => {
  const v = parsePlist(`<?xml version="1.0"?><!DOCTYPE plist><plist version="1.0"><dict>
    <key>n</key><integer>-3</integer><key>r</key><real>1.5</real><key>t</key><true/><key>f</key><false/>
    <key>s</key><string>A &amp; B</string><key>e</key><string/><key>d</key><date>2020-01-01T00:00:00Z</date>
    <key>a</key><array><dict/><array/><string>x</string></array><key>b</key><data>
      AAEC
    </data></dict></plist>`);
  assert.deepEqual(v, { n: -3, r: 1.5, t: true, f: false, s: "A & B", e: "", d: "2020-01-01T00:00:00Z", a: [{}, [], "x"], b: "AAEC" });
});
