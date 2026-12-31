import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { readFileSource, detectSource, scoreRecord } from "../../src/sources/index.js";
import { clock } from "../../src/sources/launchers.js";
import { normalize } from "../../src/config.js";
import { STARTER } from "../../src/init.js";
import { runImport } from "../../src/import/index.js";
import { listInbox } from "../../src/inbox.js";

const FIX = new URL("../fixtures/launchers/", import.meta.url);
const bytes = (name) => readFile(new URL(name, FIX));
clock.now = () => Date.UTC(2026, 11, 27);

test("launchers: Legendary's CSV, TSV and JSON, and GOG Galaxy's gameDB.csv are each recognized, ahead of the catch-all CSV", async () => {
  assert.equal(detectSource(await bytes("legendary.csv"), "epic.csv").id, "legendary");
  assert.equal(detectSource(await bytes("legendary.json"), "epic.json").id, "legendary");
  assert.equal(detectSource(Buffer.from("App name\tApp title\tVersion\tIs DLC\nx\tY\t1\tFalse\n")).id, "legendary");
  assert.equal(detectSource(await bytes("gameDB.csv"), "gameDB.csv").id, "gog-galaxy");
  // -d "," and only some columns
  assert.equal(detectSource(Buffer.from("title,platformList,gameMins\nA,GOG,5\n")).id, "gog-galaxy");
  // a plain games CSV is still the catch-all's
  assert.equal(detectSource(Buffer.from("title,developer,status\nA,B,finished\n")).id, "csv");
});

test("legendary CSV: one record per game, DLC rows dropped, every row neutral", async () => {
  const { source, kind, records, notes } = await readFileSource(await bytes("legendary.csv"), { name: "epic.csv" });
  assert.equal(kind, "games");
  assert.deepEqual(records.map((r) => [r.sourceId, r.title]), [
    ["a1b2c3d4e5f60001", "Copper Saints"],
    ["Fern0001", "Fern & Fable, Part One"],
    ["Mist0002", "Mistwalk Trails"],
  ]);
  assert.deepEqual(notes, ["1 DLC left out"]);
  assert.deepEqual(records[0].extra, { platform: "Epic" });
  assert.equal(records[0].askStatus, true);
  for (const r of records) assert.deepEqual(scoreRecord(source, r), { score: 0.5, reasons: [] });
});

test("legendary JSON: games with Epic's developer and tall cover, DLC left out", async () => {
  const { records, notes } = await readFileSource(await bytes("legendary.json"), { name: "epic.json" });
  assert.deepEqual(records.map((r) => [r.sourceId, r.title, r.creator, r.image]), [
    ["a1b2c3d4e5f60001", "Copper Saints", "Bellwright Games", "https://cdn1.epicgames.com/example/tall.jpg"],
    ["Fern0001", "Fern & Fable, Part One", "", ""],
  ]);
  assert.deepEqual(notes, ["1 DLC left out"]);
});

test("gog galaxy: platforms, playtime, last played, rating, finished tag; one record per title", async () => {
  const { source, kind, records } = await readFileSource(await bytes("gameDB.csv"), { name: "gameDB.csv" });
  assert.equal(kind, "games");
  const by = Object.fromEntries(records.map((r) => [r.title, r]));
  assert.deepEqual(Object.keys(by), ["Ember Lighthouse", "Signal Drift", "Velvet Orbit", "Hidden Moss"]);

  // the same game on Xbox too: one record, platforms joined, minutes added, latest play kept
  const ember = by["Ember Lighthouse"];
  assert.equal(ember.sourceId, "ember lighthouse");
  assert.deepEqual(ember.extra, { platform: "GOG, Steam, Xbox" });
  assert.deepEqual(ember.groups, ["GOG", "Steam", "Xbox"]);
  assert.deepEqual(ember.signals, { minutes: 1860, playtimeHours: 31, lastPlayed: "2023-05-01" });
  assert.equal(ember.creator, "Kettle Works");
  assert.equal(ember.year, "2019");
  assert.equal(ember.rating, 4);
  assert.equal(ember.status, "finished"); // tagged "completed" in Galaxy
  assert.match(ember.image, /^https:\/\/images\.gog-statics\.com\//);

  // two developers, joined; played in the past 60 days
  assert.equal(by["Signal Drift"].creator, "Low Orbit, Moth & Co.");
  assert.equal(by["Signal Drift"].status, "playing");
  // owned, never started: the backlog
  assert.equal(by["Velvet Orbit"].status, "backlog");
  assert.equal(by["Velvet Orbit"].askStatus, undefined);
  // played, but not lately: finished or put down? triage asks
  assert.equal(by["Hidden Moss"].status, "");
  assert.equal(by["Hidden Moss"].askStatus, true);
  assert.deepEqual(by["Hidden Moss"].groups, ["GOG", "hidden in Galaxy"]);

  const s = Object.fromEntries(records.map((r) => [r.title, scoreRecord(source, r)]));
  assert.deepEqual(s["Ember Lighthouse"], { score: 0.9, reasons: ["finished", "31 h played", "rated 4★"] });
  assert.deepEqual(s["Signal Drift"], { score: 0.5, reasons: ["1.6 h played"] });
  assert.deepEqual(s["Velvet Orbit"], { score: 0.1, reasons: ["never played"] });
  assert.deepEqual(s["Hidden Moss"], { score: 0.7, reasons: ["12 h played"] });
});

test("gog galaxy: --py-lists cells and comma-separated files read the same", async () => {
  const csv = 'title,platformList,developers,gameMins,lastPlayed,myRating\n"Ember Lighthouse","[\'GOG\', \'Steam\']","[\'Kettle Works\']",1830,2023-05-01 21:14:03,8\n';
  const { records } = await readFileSource(Buffer.from(csv), { name: "gameDB.csv" });
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].extra, { platform: "GOG, Steam" });
  assert.equal(records[0].creator, "Kettle Works");
  assert.equal(records[0].rating, 4); // a 10-point rating, halved
});

test("launchers: both land in the games inbox, and a re-import finds the same entries", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-launchers-"));
  try {
    const config = normalize(structuredClone(STARTER), root);
    const games = config.collections.find((c) => c.id === "games");
    const gog = await runImport({ config, buf: await bytes("gameDB.csv"), name: "gameDB.csv" });
    assert.deepEqual([gog.collection, gog.added, gog.suggested], ["games", 4, 3]);
    const epic = await runImport({ config, buf: await bytes("legendary.csv"), name: "epic.csv" });
    assert.deepEqual([epic.added, epic.suggested], [3, 3]);
    assert.deepEqual(epic.notes, ["1 DLC left out"]);
    const again = await runImport({ config, buf: await bytes("gameDB.csv"), name: "gameDB.csv" });
    assert.deepEqual([again.added, again.waiting], [0, 4]);
    const inbox = Object.fromEntries((await listInbox(config, games)).map((e) => [e.record.title, e]));
    assert.deepEqual(inbox["Hidden Moss"].picks.map((p) => [p.field, p.fit]), [["status", ""]]);
    assert.equal(inbox["Velvet Orbit"].shelf.value, "backlog");
    assert.equal(inbox["Ember Lighthouse"].shelf.value, "finished");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
