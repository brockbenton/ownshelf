import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, copyFile, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectSource, getSource, readFileSource, scoreRecord } from "../../src/sources/index.js";
import { normalize } from "../../src/config.js";
import { STARTER } from "../../src/init.js";
import { runImport } from "../../src/import/index.js";
import { listInbox, mergeRecords, boostInbox } from "../../src/inbox.js";

const DIR = fileURLToPath(new URL("../fixtures/spotify/", import.meta.url));
const LIBRARY = "YourLibrary.json";
const EXTENDED = "Streaming_History_Audio_2021-2023_0.json";
const MUSIC = "StreamingHistory_music_0.json";
const PODCAST = "StreamingHistory_podcast_0.json";
const fixture = (name) => readFile(path.join(DIR, name));
const spotify = getSource("spotify");

async function zipOf(names, root) {
  const out = path.join(root, "my_spotify_data.zip");
  // the real zips put everything in a folder
  const dir = path.join(root, "Spotify Account Data");
  execFileSync("mkdir", ["-p", dir]);
  for (const n of names) await copyFile(path.join(DIR, n), path.join(dir, n));
  await copyFile(path.join(DIR, LIBRARY), path.join(root, "Somebody_Elses_Notes.json"));
  execFileSync("zip", ["-qr", out, "Spotify Account Data", "Somebody_Elses_Notes.json"], { cwd: root });
  return out;
}

const byTitle = (records) => Object.fromEntries(records.map((r) => [r.title, r]));

test("spotify: each file, and a zip of them, is detected before the catch-all CSV", async () => {
  for (const n of [LIBRARY, EXTENDED, MUSIC, PODCAST]) assert.equal(detectSource(await fixture(n), n).id, "spotify", n);
  assert.equal(detectSource(Buffer.from('[{"title":"x"}]'), "other.json").id, "csv");
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-spotify-"));
  try {
    assert.equal(detectSource(await readFile(await zipOf([LIBRARY], root))).id, "spotify");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("spotify: the library gives saved albums and followed shows", async () => {
  const { records, notes } = await readFileSource(await fixture(LIBRARY), { name: LIBRARY });
  assert.deepEqual(notes, []);
  assert.deepEqual(records.map((r) => [r.kind, r.title, r.creator]), [
    ["albums", "Harbor Lights", "The Paper Wolves"],
    ["albums", "Glass Season", "Mira Solano"],
    ["albums", "Untouched Shelf", "Quill & Ember"],
    ["podcasts", "Tidepool Radio", "Tidepool Media"],
    ["podcasts", "Small Engines", "Garage Hours"],
  ]);
  const hl = records[0];
  assert.equal(hl.sourceId, "album:the paper wolves|harbor lights");
  assert.equal(hl.url, "https://open.spotify.com/album/1bbbbbbbbbbbbbbbbbbbb1");
  assert.equal(hl.extra.spotify_uri, "spotify:album:1bbbbbbbbbbbbbbbbbbbb1");
  assert.deepEqual(hl.signals, { saved: true, savedTracks: 2 });
  assert.deepEqual(scoreRecord(spotify, hl), { score: 0.6, reasons: ["saved"] });
  assert.deepEqual(scoreRecord(spotify, records[3]), { score: 0.5, reasons: ["followed"] });
});

test("spotify: extended history sums plays and minutes per album and show, and finds unsaved favorites", async () => {
  const { records } = await readFileSource(await fixture(EXTENDED), { name: EXTENDED });
  const r = byTitle(records);
  // a single song played from a playlist isn't an album you listened to
  assert.deepEqual(Object.keys(r).sort(), ["Harbor Lights", "Northbound", "Tidepool Radio", "Unfollowed Hour"]);
  const hl = r["Harbor Lights"];
  assert.equal(hl.signals.plays, 20);
  assert.equal(hl.signals.minutes, 80);
  assert.equal(hl.started, "2021-01-10");
  assert.equal(hl.listened, "2022-09-18");
  assert.deepEqual(hl.groups, ["played", "most played"]);
  assert.deepEqual(scoreRecord(spotify, hl), { score: 0.9, reasons: ["among your most played", "1.3 h played"] });
  assert.deepEqual(scoreRecord(spotify, r.Northbound), { score: 0.7, reasons: ["42 min played"] });
  assert.equal(r["Tidepool Radio"].signals.minutes, 400);
  assert.deepEqual(scoreRecord(spotify, r["Tidepool Radio"]), { score: 0.7, reasons: ["6.7 h played"] });
  assert.deepEqual(scoreRecord(spotify, r["Unfollowed Hour"]), { score: 0.7, reasons: ["1.3 h played"] });
});

test("spotify: account-data music history has no albums, and the summary says so", async () => {
  const { records, notes } = await readFileSource(await fixture(MUSIC), { name: MUSIC });
  assert.deepEqual(records, []);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /3 song plays in StreamingHistory_music left out: that file doesn't say which album/);
  // the podcast one does name shows
  const pod = await readFileSource(await fixture(PODCAST), { name: PODCAST });
  assert.deepEqual(pod.records.map((x) => [x.title, x.signals.minutes, x.started, x.listened]), [["Small Engines", 80, "2023-04-01", "2023-04-08"]]);
});

test("spotify: a zip reads only Spotify's files, and its albums and podcasts go to their own inboxes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-spotify-"));
  try {
    const file = await zipOf([LIBRARY, EXTENDED, MUSIC, PODCAST], root);
    const { records, notes } = await readFileSource(await readFile(file));
    const albums = byTitle(records.filter((x) => x.kind === "albums"));
    const shows = byTitle(records.filter((x) => x.kind === "podcasts"));
    // in whatever order the zip holds the files
    assert.deepEqual(Object.keys(albums).sort(), ["Glass Season", "Harbor Lights", "Northbound", "Untouched Shelf"]);
    assert.deepEqual(Object.keys(shows).sort(), ["Small Engines", "Tidepool Radio", "Unfollowed Hour"]);
    assert.equal(notes.length, 1);

    assert.deepEqual(scoreRecord(spotify, albums["Harbor Lights"]), { score: 0.9, reasons: ["among your most played", "1.3 h played", "saved"] });
    assert.deepEqual(albums["Harbor Lights"].groups, ["saved albums", "most played"]);
    // a skip adds minutes but no play
    assert.equal(albums["Glass Season"].signals.plays, 1);
    assert.deepEqual(scoreRecord(spotify, albums["Glass Season"]), { score: 0.6, reasons: ["3 min played", "saved"] });
    assert.deepEqual(scoreRecord(spotify, albums["Untouched Shelf"]), { score: 0.6, reasons: ["saved"] });
    assert.deepEqual(albums.Northbound.groups, ["played, not saved"]);
    assert.deepEqual(scoreRecord(spotify, shows["Small Engines"]), { score: 0.7, reasons: ["1.3 h played"] });

    const config = normalize(structuredClone(STARTER), root);
    const r = await runImport({ config, file });
    assert.equal(r.collection, "albums");
    assert.equal(r.added, 4);
    assert.equal(r.also.length, 1);
    assert.equal(r.also[0].collection, "podcasts");
    assert.equal(r.also[0].added, 3);
    assert.match(r.notes[0], /StreamingHistory_music/);
    const inbox = await listInbox(config, config.collections.find((c) => c.id === "podcasts"));
    assert.deepEqual(inbox.map((e) => e.record.title), ["Small Engines", "Unfollowed Hour", "Tidepool Radio"]); // equal scores: newest listen first
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("spotify: the history imported after the library keeps what the library said", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-spotify-"));
  try {
    const config = normalize(structuredClone(STARTER), root);
    const albums = config.collections.find((c) => c.id === "albums");
    await runImport({ config, file: path.join(DIR, LIBRARY) });
    const again = await runImport({ config, file: path.join(DIR, EXTENDED) });
    assert.equal(again.waiting, 1); // Harbor Lights was waiting; Northbound is new
    const hl = (await listInbox(config, albums)).find((e) => e.record.title === "Harbor Lights");
    assert.equal(hl.record.signals.saved, true);
    assert.equal(hl.record.signals.minutes, 80);
    assert.equal(hl.record.url, "https://open.spotify.com/album/1bbbbbbbbbbbbbbbbbbbb1");
    assert.deepEqual(hl.reasons, ["among your most played", "1.3 h played", "saved"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("inbox: merging keeps old values the new record leaves empty", () => {
  const old = { title: "A", url: "u", signals: { saved: true }, extra: { x: 1 }, groups: ["saved albums"] };
  const rec = { title: "A", url: "", started: "2020-01-01", signals: { minutes: 5 }, extra: {}, groups: ["played"] };
  // "saved albums" says more than the history's bare "played"
  assert.deepEqual(mergeRecords(old, rec), { title: "A", url: "u", started: "2020-01-01", signals: { saved: true, minutes: 5 }, extra: { x: 1 }, groups: ["saved albums"] });
});

test("inbox: a year of history merged after all of it keeps the bigger counts", () => {
  // extended history first: 12 h, most played, not saved at the time
  const old = { title: "A", signals: { saved: false, minutes: 720, plays: 300 }, groups: ["played, not saved", "most played"] };
  // then the account data: saved now, and its year of history has nothing for albums
  const rec = { title: "A", signals: { saved: true, minutes: 0, plays: 0 }, groups: ["saved albums"] };
  const out = mergeRecords(old, rec);
  assert.deepEqual(out.signals, { saved: true, minutes: 720, plays: 300 });
  assert.deepEqual(out.groups, ["saved albums", "most played"]);
});

test("inbox: re-importing a source keeps the play counts --boost added", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-boost-"));
  try {
    const config = normalize(structuredClone(STARTER), root);
    const albums = config.collections.find((c) => c.id === "albums");
    const xml = fileURLToPath(new URL("../fixtures/apple-music/Library.xml", import.meta.url));
    const find = async () => (await listInbox(config, albums)).find((e) => e.record.title === "Lantern Season");
    await runImport({ config, file: xml });
    const before = await find();
    await boostInbox({ config, collection: albums, source: getSource("listenbrainz"),
      records: [{ title: "Lantern Season", creator: before.record.creator, signals: { plays: 900, rank: 1 }, extra: { musicbrainz_id: "mbid-1" } }] });
    const boosted = await find();
    assert.ok(boosted.score > before.score);
    await runImport({ config, file: xml });
    const after = await find();
    assert.equal(after.record.signals.scrobbles, 900);
    assert.equal(after.record.extra.musicbrainz_id, "mbid-1");
    assert.equal(after.score, boosted.score);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
