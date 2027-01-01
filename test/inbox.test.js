import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { normalize } from "../src/config.js";
import { STARTER, init } from "../src/init.js";
import { Store } from "../src/store.js";
import { runImport } from "../src/import/index.js";
import { listInbox, setState, keep, inboxFile, inboxCounts, coversFor, warmCovers } from "../src/inbox.js";

// These tests use "to-read" as a shelf the site doesn't have, so it's taken
// out of the starter's options here; new sites have it.
const NO_TO_READ = structuredClone(STARTER);
for (const c of NO_TO_READ.collections) for (const f of c.fields) if (f.options) f.options = f.options.filter((o) => o !== "to-read");

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "ownshelf.js");

// Made-up books in Goodreads' export format.
const GOODREADS = `Book Id,Title,Author,ISBN,ISBN13,My Rating,Number of Pages,Year Published,Original Publication Year,Date Read,Date Added,Bookshelves,Exclusive Shelf,My Review,Private Notes
101,The Glass Orchard,Wren Ashby,,,4,300,2020,2020,2026/01/05,2025/12/01,,read,,
102,Salt Lanterns,Ode Marlow,,,0,210,,2019,,2026/02/01,,currently-reading,,
103,A Map of Small Rivers,Ines Vale,,,0,,,2021,,2026/02/01,to-read,to-read,,
104,Paper Comets,Tam Okoro,,,5,,,2018,2026/03/01,2026/03/01,,read,Loved <i>it</i>,
`;

async function site(csv = GOODREADS) {
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-inbox-"));
  const config = normalize(structuredClone(NO_TO_READ), root);
  const file = path.join(root, "goodreads_library_export.csv");
  await writeFile(file, csv);
  const books = config.collections.find((c) => c.id === "books");
  return { root, config, file, books };
}

const keys = (entries) => entries.map((e) => e.key);

test("inbox: import fills the inbox, not the collection", async () => {
  const { root, config, file, books } = await site();
  const r = await runImport({ config, file });
  assert.deepEqual(
    { inbox: r.inbox, collection: r.collection, added: r.added, suggested: r.suggested, already: r.already, skippedBefore: r.skippedBefore },
    { inbox: true, collection: "books", added: 4, suggested: 3, already: 0, skippedBefore: 0 },
  );
  assert.deepEqual(await readdir(path.join(root, ".ownshelf", "inbox")), ["books.json"]);
  assert.equal((await new Store(books).list()).length, 0);

  const entries = await listInbox(config, books);
  // sorted by score: reviewed, rated, reading now, want to read
  assert.deepEqual(keys(entries), ["goodreads:104", "goodreads:101", "goodreads:102", "goodreads:103"]);
  const [top] = entries;
  assert.equal(top.state, "new");
  assert.equal(top.score, 0.95);
  assert.deepEqual(top.reasons, ["reviewed", "rated 5★", "read"]);
  assert.match(top.added, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(top.record.title, "Paper Comets");
  assert.deepEqual((await inboxCounts(config)).books, { new: 4, skipped: 0 });
});

test("inbox: dry run counts without writing", async () => {
  const { root, config, file } = await site();
  const r = await runImport({ config, file, dryRun: true });
  assert.equal(r.added, 4);
  await assert.rejects(readdir(path.join(root, ".ownshelf")));
});

test("inbox: re-import updates entries in place and doesn't duplicate", async () => {
  const { config, file, books } = await site();
  await runImport({ config, file });
  await writeFile(file, GOODREADS.replace("102,Salt Lanterns,Ode Marlow,,,0,", "102,Salt Lanterns,Ode Marlow,,,3,"));
  const again = await runImport({ config, file });
  assert.deepEqual([again.added, again.waiting], [0, 4]);
  const entries = await listInbox(config, books);
  assert.equal(entries.length, 4);
  const salt = entries.find((e) => e.key === "goodreads:102");
  assert.equal(salt.record.rating, 3);
  assert.equal(salt.score, 0.8);
  assert.ok(salt.reasons.includes("rated 3★"));
});

test("inbox: skip and unskip; skipped entries stay skipped on re-import", async () => {
  const { config, file, books } = await site();
  await runImport({ config, file });
  assert.equal(await setState(config, books, ["goodreads:101", "goodreads:nope"], "skipped"), 1);
  const again = await runImport({ config, file });
  assert.equal(again.skippedBefore, 1);
  assert.equal(again.added, 0);
  let entries = await listInbox(config, books);
  assert.equal(entries.at(-1).key, "goodreads:101"); // skipped sort last
  assert.equal(entries.at(-1).state, "skipped");

  assert.equal(await setState(config, books, ["goodreads:101"], "new"), 1);
  entries = await listInbox(config, books);
  assert.equal(entries.find((e) => e.key === "goodreads:101").state, "new");
});

test("inbox: keep writes to the collection and removes the entry", async () => {
  const { root, config, file, books } = await site();
  await runImport({ config, file });
  const results = await keep({ config, collection: books, keys: ["goodreads:104", "goodreads:101"], covers: false });
  assert.deepEqual(results.map((r) => [r.key, r.ok, r.id]), [["goodreads:104", true, "paper-comets"], ["goodreads:101", true, "the-glass-orchard"]]);
  const md = await readFile(path.join(root, "_books", "paper-comets.md"), "utf8");
  assert.match(md, /title: "Paper Comets"\nauthor: "Tam Okoro"\nshelf: "read"\nfinished: "2026-03-01"\nrating: 5\npublished: "2018"/);
  assert.match(md, /\n\nLoved \*it\*\n$/);
  assert.deepEqual(keys(await listInbox(config, books)), ["goodreads:102", "goodreads:103"]);

  // keeping again, or a key that isn't there, fails on its own without stopping the rest
  const twice = await keep({ config, collection: books, keys: ["goodreads:104", "goodreads:102"], covers: false });
  assert.deepEqual(twice.map((r) => [r.ok, r.error ?? ""]), [[false, "not in the inbox"], [true, ""]]);
});

test("inbox: items already in the collection are left out", async () => {
  const { config, file, books } = await site();
  await new Store(books).create({ title: "The Glass Orchard", author: "Wren Ashby", published: "2020" });
  const r = await runImport({ config, file });
  assert.equal(r.already, 1);
  assert.equal(r.added, 3);
  assert.ok(!keys(await listInbox(config, books)).includes("goodreads:101"));
});

test("inbox: a hidden id field also matches what's already there", async () => {
  const { root, config } = await site();
  const films = config.collections.find((c) => c.id === "films");
  await new Store(films).create({ title: "Night Ferry (Director's Cut)", tmdb_id: "4242" });
  // a source that knows the hidden id puts it in extra
  const { fillInbox } = await import("../src/inbox.js");
  const source = { id: "test", score: () => ({ score: 0.6, reasons: [] }) };
  const records = [
    { kind: "films", source: "test", sourceId: "1", title: "Night Ferry", year: "2011", extra: { tmdb_id: "4242" } },
    { kind: "films", source: "test", sourceId: "2", title: "Low Tide", year: "2015", extra: { tmdb_id: "77" } },
  ];
  const counts = await fillInbox({ config, collection: films, source, records });
  assert.deepEqual([counts.added, counts.already], [1, 1]);
  // and the hidden value is written on keep
  await keep({ config, collection: films, keys: ["test:2"], covers: false });
  const saved = JSON.parse(await readFile(path.join(root, "_data", "films.json"), "utf8"));
  assert.deepEqual(saved[0], { title: "Low Tide", year: "2015", tmdb_id: "77" });
});

test("inbox: a status that doesn't fit needs a pick, and the override applies on keep", async () => {
  const { root, config, file, books } = await site();
  await runImport({ config, file });
  const toRead = (await listInbox(config, books)).find((e) => e.key === "goodreads:103");
  assert.deepEqual(toRead.picks, [{ field: "shelf", value: "to-read", fit: "", options: ["currently-reading", "read"], blankOk: false }]);

  const [refused] = await keep({ config, collection: books, keys: ["goodreads:103"], covers: false });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /pick a shelf/);

  // by field name, or "status" for the collection's status-like select
  const [kept] = await keep({ config, collection: books, keys: ["goodreads:103"], overrides: { "goodreads:103": { status: "currently-reading" } }, covers: false });
  assert.equal(kept.ok, true);
  assert.match(await readFile(path.join(root, "_books", "a-map-of-small-rivers.md"), "utf8"), /shelf: "currently-reading"/);
});

test("inbox: a status with a near fit defaults to it", async () => {
  const { books } = await site();
  const { picksFor } = await import("../src/inbox.js");
  assert.deepEqual(picksFor(books, { status: "finished", shelf: "finished" }), [{ field: "shelf", value: "finished", fit: "read", options: ["currently-reading", "read"], blankOk: true }]);
  assert.deepEqual(picksFor(books, { shelf: "read" }), []);
});

test("inbox: the CLI reports the inbox, and --direct writes straight to the collection", async () => {
  const { root, file } = await site();
  await writeFile(path.join(root, "ownshelf.config.json"), JSON.stringify(NO_TO_READ));
  const run = (...args) => execFileSync(process.execPath, [BIN, "import", file, "--dir", root, "--no-covers", ...args], { encoding: "utf8" });

  const out = run();
  assert.match(out, /^4 new in the books inbox \(3 suggested\)\nOpen the admin to choose: npx ownshelf\n$/);
  assert.match(run(), /0 new in the books inbox \(0 suggested\), 4 already waiting in the inbox/);

  const direct = run("--direct");
  assert.match(direct, /goodreads → books: added 3\n {2}1 skipped: shelf "to-read" isn't one of your options/);
  assert.deepEqual((await readdir(path.join(root, "_books"))).sort(), ["paper-comets.md", "salt-lanterns.md", "the-glass-orchard.md"]);
  // now they're in the library, so a normal import leaves them out
  assert.match(run(), /0 new in the books inbox \(0 suggested\), 3 already in your library, 1 already waiting/);
  const inbox = JSON.parse(await readFile(inboxFile({ root }, { id: "books" }), "utf8"));
  assert.deepEqual(keys(inbox), ["goodreads:103"]);
});

test("init: .gitignore gets .env and .ownshelf/, once", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-init-"));
  await writeFile(path.join(root, ".gitignore"), "node_modules\n.env\n");
  await init(root, { generator: "jekyll" });
  await init(root, { generator: "jekyll" });
  assert.equal(await readFile(path.join(root, ".gitignore"), "utf8"), "node_modules\n.env\n.ownshelf/\n");
});

test("admin: warns when git would commit .ownshelf/", async () => {
  const { ownshelfNotIgnored } = await import("../src/env.js");
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-git-"));
  assert.equal(await ownshelfNotIgnored(root), false); // not a repo: nothing to warn about
  execFileSync("git", ["init", "-q"], { cwd: root });
  assert.equal(await ownshelfNotIgnored(root), true);
  await writeFile(path.join(root, ".gitignore"), ".ownshelf/\n");
  assert.equal(await ownshelfNotIgnored(root), false);
});

test("inbox: covers are looked up once, and remembered, even when none is found", async () => {
  const { config, file, books } = await site();
  await runImport({ config, file });
  const asked = [];
  const find = async (catalog, q) => {
    asked.push(q.title);
    return q.title === "Paper Comets" ? { image: "https://covers.example/pc-L.jpg", thumb: "https://covers.example/pc-M.jpg" } : null;
  };
  const keys = ["goodreads:104", "goodreads:101"];
  assert.deepEqual(await coversFor({ config, collection: books, keys, find }), { "goodreads:104": "https://covers.example/pc-M.jpg", "goodreads:101": "" });
  assert.deepEqual(await coversFor({ config, collection: books, keys, find }), { "goodreads:104": "https://covers.example/pc-M.jpg", "goodreads:101": "" });
  assert.deepEqual(asked.sort(), ["Paper Comets", "The Glass Orchard"]); // once each, "none" remembered too

  const entries = await listInbox(config, books);
  assert.deepEqual(entries.find((e) => e.key === "goodreads:104").cover, { image: "https://covers.example/pc-L.jpg", thumb: "https://covers.example/pc-M.jpg" });
  assert.equal(entries.find((e) => e.key === "goodreads:101").cover, null);
});

test("inbox: an export's cover that doesn't load is looked up in the catalog instead, once", async () => {
  const { config, books } = await site();
  await runImport({ config, file: fileURLToPath(new URL("fixtures/audible/libation.csv", import.meta.url)) });
  const asked = [];
  const find = async (catalog, q) => {
    asked.push(q.title);
    return { image: "https://covers.example/lk-L.jpg", thumb: "https://covers.example/lk-M.jpg" };
  };
  const keys = ["audible:B0EXAMPLE1"];
  const own = "https://images-na.ssl-images-amazon.com/images/I/51AbCdEfGhL._SL500_.jpg";
  // the export has a cover: that's the one, with no lookup
  assert.deepEqual(await coversFor({ config, collection: books, keys, find }), { "audible:B0EXAMPLE1": own });
  assert.deepEqual(asked, []);
  // the page says it didn't load: ask the catalog, and remember both
  assert.deepEqual(await coversFor({ config, collection: books, keys, broken: keys, find }), { "audible:B0EXAMPLE1": "https://covers.example/lk-M.jpg" });
  assert.deepEqual(await coversFor({ config, collection: books, keys, broken: keys, find }), { "audible:B0EXAMPLE1": "https://covers.example/lk-M.jpg" });
  assert.deepEqual(asked, ["The Lantern Keeper"]);
  const entry = (await listInbox(config, books)).find((e) => e.key === "audible:B0EXAMPLE1");
  assert.equal(entry.imageBroken, true);
  assert.deepEqual(entry.cover, { image: "https://covers.example/lk-L.jpg", thumb: "https://covers.example/lk-M.jpg" });
  // a key the page calls broken that has no export cover changes nothing
  await coversFor({ config, collection: books, keys: ["audible:B0EXAMPLE3"], broken: ["audible:B0EXAMPLE3"], find });
  assert.equal((await listInbox(config, books)).find((e) => e.key === "audible:B0EXAMPLE3").imageBroken, undefined);
});

test("inbox: covers warm up in the background, and a failed lookup is tried again", async () => {
  const { config, file, books } = await site();
  await runImport({ config, file });
  let down = true;
  const find = async (catalog, q) => {
    if (down) throw new Error("rate limited");
    return q.title === "Paper Comets" ? { image: "https://covers.example/pc-L.jpg", thumb: "https://covers.example/pc-M.jpg" } : null;
  };
  await warmCovers({ config, collection: books, find });
  assert.ok((await listInbox(config, books)).every((e) => e.cover === undefined)); // nothing remembered

  down = false;
  await warmCovers({ config, collection: books, find });
  const entries = await listInbox(config, books);
  assert.equal(entries.find((e) => e.key === "goodreads:104").cover.thumb, "https://covers.example/pc-M.jpg");
  assert.ok(entries.filter((e) => e.state === "new").every((e) => e.cover !== undefined));
});

test("inbox: a new site has a to-read shelf, so want-to-read books need no pick", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-inbox-"));
  const config = normalize(structuredClone(STARTER), root);
  const file = path.join(root, "goodreads_library_export.csv");
  await writeFile(file, GOODREADS);
  const books = config.collections.find((c) => c.id === "books");
  await runImport({ config, file });
  const toRead = (await listInbox(config, books)).find((e) => e.record.status === "to-read");
  assert.deepEqual(toRead.picks, []);
  const [r] = await keep({ config, collection: books, keys: [toRead.key], covers: false });
  assert.equal(r.ok, true);
  assert.equal((await new Store(books).get(r.id)).data.shelf, "to-read");
});

test("inbox: a book that fits a shelf says which, and keeping can move it", async () => {
  const { config, file, books } = await site();
  await runImport({ config, file });
  const entries = await listInbox(config, books);
  const read = entries.find((e) => e.record.status === "read");
  assert.deepEqual(read.shelf, { field: "shelf", value: "read", options: ["currently-reading", "read"] });
  const toRead = entries.find((e) => e.record.status === "to-read");
  assert.equal(toRead.shelf, undefined); // it needs a pick instead

  const [r] = await keep({ config, collection: books, keys: [read.key], overrides: { [read.key]: { shelf: "currently-reading" } }, covers: false });
  assert.equal((await new Store(books).get(r.id)).data.shelf, "currently-reading");
});

test("inbox: an empty pick left over after adding the shelf keeps the book's own shelf", async () => {
  const { config, file, books } = await site();
  await runImport({ config, file });
  books.fields.find((f) => f.name === "shelf").options.push("to-read"); // as adding the shelf in triage does
  const toRead = (await listInbox(config, books)).find((e) => e.record.status === "to-read");
  const [r] = await keep({ config, collection: books, keys: [toRead.key], overrides: { [toRead.key]: { shelf: "" } }, covers: false });
  assert.equal(r.ok, true);
  assert.equal((await new Store(books).get(r.id)).data.shelf, "to-read"); // not the default, currently-reading
});

test("inbox: no shelf isn't offered for a to-read book, and isn't taken if sent: the site would show it as read", async () => {
  const { config, file, books } = await site();
  await runImport({ config, file });
  const toRead = (await listInbox(config, books)).find((e) => e.record.status === "to-read");
  assert.equal(toRead.picks[0].blankOk, false);
  const [r] = await keep({ config, collection: books, keys: [toRead.key], overrides: { [toRead.key]: { status: null } }, covers: false });
  assert.equal(r.ok, false);
  assert.equal((await new Store(books).list()).length, 0);
});
