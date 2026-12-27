import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { normalize } from "../src/config.js";
import { STARTER } from "../src/init.js";
import { readFileSource, scoreRecord } from "../src/sources/index.js";
import { runImport } from "../src/import/index.js";
import { listInbox, keep } from "../src/inbox.js";

// Made-up films in Letterboxd's export format.
const WATCHLIST = "Date,Name,Year,Letterboxd URI\n2026-05-01,Glass Tides,2019,https://boxd.it/w1\n2026-05-02,The Lamplighter,2022,https://boxd.it/w2\n";

async function site(edit = (c) => c) {
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-lists-"));
  return { root, config: normalize(edit(structuredClone(STARTER)), root) };
}

test("letterboxd: a watchlist.csv on its own is never marked watched", async () => {
  const { source, records } = await readFileSource(Buffer.from(WATCHLIST), { name: "watchlist.csv" });
  assert.equal(source.id, "letterboxd");
  for (const r of records) {
    assert.equal(r.status, "watchlist");
    assert.equal(r.watched ?? "", "");
    assert.ok(!r.signals.watched, r.title);
  }
  // and --direct into the starter films collection, which has no status, keeps them out
  const { root, config } = await site();
  const file = path.join(root, "watchlist.csv");
  await writeFile(file, WATCHLIST);
  const r = await runImport({ config, file, direct: true, covers: false });
  assert.deepEqual(r.added, []);
  assert.deepEqual(r.skipped.map((s) => s.title), ["Glass Tides", "The Lamplighter"]);
});

const LIST_CSV = (name, films) => `Letterboxd list export v7\nDate,Name,Tags,URL,Description\n2026-01-01,${name},,https://letterboxd.com/u/list/x/,\n\nPosition,Name,Year,URL,Description\n${films.map(([t, y], i) => `${i + 1},${t},${y},https://letterboxd.com/film/${i}/,`).join("\n")}\n`;

/** A Letterboxd-shaped zip, from { "path/in/zip.csv": text }. */
async function zip(root, files) {
  const dir = path.join(root, "export");
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await writeFile(path.join(dir, name), text);
  }
  const out = path.join(root, "letterboxd.zip");
  execFileSync("zip", ["-qr", out, "."], { cwd: dir });
  return out;
}

const EXPORT = {
  "watched.csv": "Date,Name,Year,Letterboxd URI\n2026-01-01,Low Tide,2015,https://boxd.it/a\n2026-01-02,Night Ferry,2011,https://boxd.it/b\n",
  "diary.csv": "Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date\n2026-02-01,Night Ferry,2011,https://boxd.it/d1,4,,,2026-02-01\n",
  "watchlist.csv": WATCHLIST,
  "likes/films.csv": "Date,Name,Year,Letterboxd URI\n2026-01-03,Low Tide,2015,https://boxd.it/a\n",
  "lists/rainy-days.csv": LIST_CSV("Rainy days", [["Low Tide", 2015], ["Glass Tides", 2019], ["Not In The Export", 2001]]),
  "lists/favorites.csv": LIST_CSV("Favorites", [["Low Tide", 2015]]),
  "deleted/watchlist.csv": "Date,Name,Year,Letterboxd URI\n2026-01-01,Gone Film,2000,https://boxd.it/z\n",
};

test("letterboxd zip: the watchlist reaches the inbox with status watchlist, liked and listed films too", async () => {
  const { root, config } = await site();
  const file = await zip(root, EXPORT);
  const r = await runImport({ config, file });
  assert.deepEqual([r.collection, r.added], ["films", 5]);
  const films = config.collections.find((c) => c.id === "films");
  const byTitle = Object.fromEntries((await listInbox(config, films)).map((e) => [e.record.title, e]));
  assert.deepEqual(Object.keys(byTitle).sort(), ["Glass Tides", "Low Tide", "Night Ferry", "Not In The Export", "The Lamplighter"]);

  // each film's categories: what it is, then its lists
  assert.deepEqual(byTitle["Low Tide"].record.groups, ["watched", "liked", "Favorites", "Rainy days"]);
  assert.deepEqual(byTitle["Glass Tides"].record.groups, ["watchlist", "Rainy days"]);
  assert.deepEqual(byTitle["Night Ferry"].record.groups, ["watched"]);
  // a film that's only on a list comes in, unticked
  const only = byTitle["Not In The Export"];
  assert.deepEqual(only.record.groups, ["Rainy days"]);
  assert.deepEqual([only.score, only.reasons], [0.4, ["on your list Rainy days"]]);

  const tides = byTitle["Glass Tides"];
  assert.equal(tides.record.status, "watchlist");
  assert.equal(tides.record.watched ?? "", "");
  assert.deepEqual(tides.record.extra.lists, ["Rainy days"]);
  assert.deepEqual([tides.score, tides.reasons], [0.3, ["on your watchlist"]]);

  const low = byTitle["Low Tide"];
  assert.equal(low.record.signals.liked, true);
  assert.deepEqual(low.record.extra.lists, ["Favorites", "Rainy days"]);
  assert.deepEqual([low.score, low.reasons], [0.9, ["liked", "watched"]]);
  assert.equal(byTitle["Night Ferry"].score, 0.8);
});

test("letterboxd: the starter films collection has no place for watchlist films", async () => {
  const { root, config } = await site();
  const file = path.join(root, "watchlist.csv");
  await writeFile(file, WATCHLIST);
  await runImport({ config, file });
  const films = config.collections.find((c) => c.id === "films");
  const [entry] = await listInbox(config, films);
  assert.deepEqual(entry.blocked, { reason: "no place for watchlist films in this collection", hint: "add a status field with a watchlist option to keep these" });
  assert.deepEqual(entry.picks, []);
  const [refused] = await keep({ config, collection: films, keys: [entry.key], covers: false });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /no place for watchlist films/);
});

test("letterboxd zip --direct: films only on a list stay out, like watchlist films", async () => {
  const { root, config } = await site();
  const file = await zip(root, EXPORT);
  const r = await runImport({ config, file, direct: true, covers: false });
  assert.ok(!r.added.includes("Not In The Export"));
  assert.ok(r.skipped.some((s) => s.title === "Not In The Export" && s.why === "only on a list"));
  assert.ok(r.added.includes("Low Tide")); // watched, liked and listed: in
});

test("letterboxd: with a status field that has watchlist, they keep without a watched date", async () => {
  const { root, config } = await site((c) => {
    const films = c.collections.find((x) => x.id === "films");
    films.fields.splice(2, 0, { name: "status", type: "select", options: ["watchlist", "watched"] }, { name: "lists", type: "text" });
    return c;
  });
  const file = await zip(root, EXPORT);
  await runImport({ config, file });
  const films = config.collections.find((c) => c.id === "films");
  const entries = await listInbox(config, films);
  const tides = entries.find((e) => e.record.title === "Glass Tides");
  assert.equal(tides.blocked, undefined);
  assert.deepEqual(tides.picks, []);
  await keep({ config, collection: films, keys: entries.map((e) => e.key), covers: false });
  const saved = Object.fromEntries(JSON.parse(await readFile(path.join(root, "_data", "films.json"), "utf8")).map((f) => [f.title, f]));
  assert.deepEqual(saved["Glass Tides"], { title: "Glass Tides", year: "2019", status: "watchlist", lists: "Rainy days" });
  assert.deepEqual(saved["Low Tide"], { title: "Low Tide", year: "2015", lists: "Favorites, Rainy days" });
  assert.equal(saved["Night Ferry"].watched, "2026-02-01");
});

test("letterboxd: a list CSV on its own captures the list name, and isn't marked watched", async () => {
  const { source, records } = await readFileSource(Buffer.from(LIST_CSV("Rainy days", [["Low Tide", 2015], ["Glass Tides", 2019]])), { name: "rainy-days.csv" });
  assert.deepEqual(records.map((r) => [r.title, r.year, r.extra.lists]), [["Low Tide", "2015", ["Rainy days"]], ["Glass Tides", "2019", ["Rainy days"]]]);
  assert.ok(records.every((r) => !r.signals.watched && !r.status));
  assert.deepEqual(records[0].groups, ["Rainy days"]);
  assert.deepEqual(scoreRecord(source, records[0]), { score: 0.4, reasons: ["on your list Rainy days"] });
  assert.equal(records[0].url, "https://letterboxd.com/film/0/");
});

test("letterboxd: a watched.csv on its own is still watched", async () => {
  const { records } = await readFileSource(Buffer.from(EXPORT["watched.csv"]), { name: "watched.csv" });
  assert.ok(records.every((r) => r.signals.watched && !r.status));
});

test("goodreads: custom shelves are captured, and to-read scores low", async () => {
  const csv = `Book Id,Title,Author,ISBN,ISBN13,My Rating,Number of Pages,Year Published,Original Publication Year,Date Read,Date Added,Bookshelves,Exclusive Shelf,My Review,Private Notes
301,Fern Hollow,Ada Quill,,,0,,,2012,,2026/01/01,"to-read, someday, cozy",to-read,,
302,Iron Psalm,Bo Lattice,,,0,,,2010,2026/01/02,2026/01/01,favorites,read,,
`;
  const { source, records } = await readFileSource(Buffer.from(csv));
  assert.deepEqual(records.map((r) => r.extra.shelves), [["someday", "cozy"], ["favorites"]]);
  assert.deepEqual(records.map((r) => r.groups), [["want to read", "someday", "cozy"], ["read", "favorites"]]);
  assert.deepEqual(scoreRecord(source, records[0]), { score: 0.3, reasons: ["want to read"] });
  assert.deepEqual(scoreRecord(source, records[1]), { score: 0.7, reasons: ["read"] });

  // a books collection with a tags field gets them
  const { root, config } = await site((c) => {
    c.collections.find((x) => x.id === "books").fields.push({ name: "tags", type: "text" });
    return c;
  });
  const file = path.join(root, "goodreads_library_export.csv");
  await writeFile(file, csv);
  await runImport({ config, file, direct: true, covers: false });
  assert.match(await readFile(path.join(root, "_books", "iron-psalm.md"), "utf8"), /tags: "favorites"/);
});
