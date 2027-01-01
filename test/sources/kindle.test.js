import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectSource, getSource, readFileSource, scoreRecord } from "../../src/sources/index.js";
import { authorName, bookTitle, highlightsSection } from "../../src/sources/kindle.js";
import { normalize } from "../../src/config.js";
import { STARTER } from "../../src/init.js";
import { Store } from "../../src/store.js";
import { runImport } from "../../src/import/index.js";
import { listInbox, keep, setState, inboxCounts, withSection, sameNotes, inboxFile } from "../../src/inbox.js";

const fixturePath = (name) => fileURLToPath(new URL(`../fixtures/kindle/${name}`, import.meta.url));
const fixture = (name) => readFile(fixturePath(name));

test("kindle: both files are detected by their ownshelf marker", async () => {
  assert.equal(detectSource(await fixture("ownshelf-kindle.json"), "ownshelf-kindle.json").id, "kindle-library");
  assert.equal(detectSource(await fixture("ownshelf-kindle-highlights.json"), "x.json").id, "kindle-highlights");
  await assert.rejects(readFileSource(Buffer.from('{"ownshelf": "kindle-library", "books": [')), /cut short or damaged/);
  await assert.rejects(readFileSource(Buffer.from('{"ownshelf": "kindle-library", "version": 2, "books": []}')), /newer than this ownshelf/);
});

test("kindle: titles lose their series, authors turn around", () => {
  assert.equal(bookTitle("The Salt Road (Saltwind Saga Book 1)"), "The Salt Road");
  assert.equal(bookTitle("Dune: Deluxe Edition"), "Dune: Deluxe Edition");
  assert.equal(bookTitle("Quiet (Volume 3 of 4)"), "Quiet");
  assert.equal(authorName("Okafor, Lune:"), "Lune Okafor");
  assert.equal(authorName("Field Guides Press:"), "Field Guides Press");
  assert.equal(authorName("Acme Books, Inc."), "Acme Books, Inc.");
});

test("kindle library: progress sets the shelf and the score; personal documents are left out", async () => {
  const { kind, records, notes } = await readFileSource(await fixture("ownshelf-kindle.json"));
  const source = getSource("kindle-library");
  assert.equal(kind, "books");
  assert.deepEqual(notes, ["1 personal document left out"]);
  assert.deepEqual(records.map((r) => [r.title, r.creator, r.status, scoreRecord(source, r).score, scoreRecord(source, r).reasons, r.groups]), [
    ["The Salt Road", "Lune Okafor", "read", 0.9, ["finished"], ["finished"]],
    ["Gardens of the Low Moon", "Ada Pell, Tomas Ruiz", "currently-reading", 0.6, ["42% read"], ["reading", "Kindle Unlimited"]],
    ["Notes on Weather", "Field Guides Press", "to-read", 0.2, ["not opened"], ["not opened"]],
    ["A Long Sample", "Jo Hart", "to-read", 0.1, ["a sample, not opened"], ["not opened", "samples"]],
    ["Unread Borrow", "Mo Vane", "to-read", 0.1, ["borrowed with Kindle Unlimited, not opened"], ["not opened", "Kindle Unlimited"]],
    ["Barely Opened", "Kit Stone", "currently-reading", 0.4, ["3% read"], ["reading"]],
  ]);
  const [salt] = records;
  assert.equal(salt.sourceId, "B0KEXAMPL1");
  assert.equal(salt.url, "https://www.amazon.com/dp/B0KEXAMPL1");
  assert.equal(salt.image, "https://m.media-amazon.com/images/I/71SaltRoadL._SY400_.jpg");
  assert.deepEqual(salt.extra, { format: "ebook" });
  assert.equal(salt.signals.added, "2024-02-11");
});

test("kindle highlights: one record per book, highlights in reading order with notes under them", async () => {
  const { records } = await readFileSource(await fixture("ownshelf-kindle-highlights.json"));
  const source = getSource("kindle-highlights");
  assert.deepEqual(records.map((r) => r.title), ["The Salt Road", "Field Notes: A Year Outside"]);
  const [salt, field] = records;
  assert.equal(salt.mode, "append-notes");
  assert.equal(salt.sourceId, "B0KEXAMPL1");
  assert.equal(salt.notes, [
    "## Highlights",
    "",
    "> Salt keeps what the sea would take.",
    "",
    "Opening line of part two.",
    "",
    "> The road remembers every cart.",
    "",
    "> Nobody walks the same road twice,",
    "> not even the road.",
    "",
  ].join("\n"));
  assert.deepEqual(scoreRecord(source, salt), { score: 0.6, reasons: ["3 highlights"] });
  // a note can't start a heading of its own
  assert.match(field.notes, /^\\# not a heading$/m);
  const many = highlightsSection(Array.from({ length: 11 }, (_, i) => ({ text: `line ${i}`, location: i })));
  assert.equal(scoreRecord(source, { signals: { highlights: 11 }, notes: many }).score, 0.9);
});

test("withSection: replaces a section under the same heading, or adds one at the end", () => {
  const section = "## Highlights\n\n> new\n";
  assert.equal(withSection("", section), "## Highlights\n\n> new\n");
  assert.equal(withSection("My thoughts.\n", section), "My thoughts.\n\n## Highlights\n\n> new\n");
  assert.equal(
    withSection("My thoughts.\n\n## highlights\n\n> old\n> older\n\n### A sub-part\n\n> still old\n\n## Later\n\nMore of mine.\n", section),
    "My thoughts.\n\n## Highlights\n\n> new\n\n## Later\n\nMore of mine.\n",
  );
  assert.equal(withSection("# Title\n\n## Highlights\n\n> old", section), "# Title\n\n## Highlights\n\n> new\n");
});

async function site() {
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-kindle-"));
  const config = normalize(structuredClone(STARTER), root);
  const books = config.collections.find((c) => c.id === "books");
  return { config, books, store: new Store(books) };
}

test("kindle highlights: for books you have, the inbox offers to add them to your notes, and keeping does", async () => {
  const { config, books, store } = await site();
  const salt = await store.create({ title: "The Salt Road", author: "Lune Okafor", shelf: "read" },
    "My thoughts.\n\n## Highlights\n\n> something I typed in by hand\n\n## Later\n\nMore of mine.\n");
  // "Field Notes: A Year Outside" in the export, without its subtitle here
  await store.create({ title: "Field Notes", author: "Ada Pell", shelf: "to-read" }, "");

  const r = await runImport({ config, file: fixturePath("ownshelf-kindle-highlights.json") });
  assert.equal(r.added, 2);
  const entries = await listInbox(config, books);
  const by = Object.fromEntries(entries.map((e) => [e.key, e]));
  const saltEntry = by["kindle-highlights:B0KEXAMPL1"];
  assert.deepEqual(saltEntry.into, { title: "The Salt Road" });
  assert.deepEqual(saltEntry.reasons, ["add 3 highlights to your notes"]);
  assert.deepEqual(saltEntry.picks, []);
  assert.equal(saltEntry.shelf, undefined);
  assert.deepEqual(by["kindle-highlights:B0KEXAMPL7"].into, { title: "Field Notes" });
  // matched by its title without the subtitle, so the row says which book
  assert.deepEqual(by["kindle-highlights:B0KEXAMPL7"].reasons, ['add 1 highlight to your notes of "Field Notes"']);

  const results = await keep({ config, collection: books, keys: ["kindle-highlights:B0KEXAMPL1", "kindle-highlights:B0KEXAMPL7"], covers: false });
  assert.deepEqual(results.map((x) => [x.ok, x.added]), [[true, "notes"], [true, "notes"]]);
  const items = await store.list();
  assert.equal(items.length, 2, "no second copy of either book");
  const kept = await store.get(salt.id);
  assert.deepEqual(kept.data, salt.data, "the book's fields are untouched");
  assert.equal(kept.body, [
    "My thoughts.",
    "",
    "## Highlights",
    "",
    "> Salt keeps what the sea would take.",
    "",
    "Opening line of part two.",
    "",
    "> The road remembers every cart.",
    "",
    "> Nobody walks the same road twice,",
    "> not even the road.",
    "",
    "## Later",
    "",
    "More of mine.",
    "",
  ].join("\n"));
  assert.match((await store.get("field-notes")).body, /^## Highlights\n\n> Look down first\.\n\n\\# not a heading\n$/);
  assert.equal((await listInbox(config, books)).length, 0);

  // the same highlights again: nothing to add
  const again = await runImport({ config, file: fixturePath("ownshelf-kindle-highlights.json") });
  assert.equal(again.added, 0);
  assert.equal(again.already, 2);

  // a new highlight since: offered again, and keeping replaces the section
  const file = JSON.parse(await readFile(fixturePath("ownshelf-kindle-highlights.json"), "utf8"));
  file.books[0].highlights.push({ text: "A last line.", note: "", location: 2000 });
  await runImport({ config, buf: Buffer.from(JSON.stringify(file)), name: "ownshelf-kindle-highlights.json" });
  const [entry] = await listInbox(config, books);
  assert.deepEqual(entry.reasons, ["add 4 highlights to your notes"]);
  await keep({ config, collection: books, keys: [entry.key], covers: false });
  const body = (await store.get(salt.id)).body;
  assert.equal(body.match(/## Highlights/g).length, 1);
  assert.match(body, /> not even the road\.\n\n> A last line\.\n\n## Later\n\nMore of mine\.\n$/);
  assert.match(body, /^My thoughts\.\n\n/);
});

test("kindle: a book and its highlights waiting together are one row, kept or skipped as one", async () => {
  const { config, books, store } = await site();
  await runImport({ config, file: fixturePath("ownshelf-kindle.json") });
  await runImport({ config, file: fixturePath("ownshelf-kindle-highlights.json") });
  let entries = await listInbox(config, books);
  // one row for The Salt Road: the book's, saying its highlights come too
  const salt = entries.filter((e) => e.record.title === "The Salt Road");
  assert.equal(salt.length, 1);
  assert.equal(salt[0].key, "kindle-library:B0KEXAMPL1");
  assert.equal(salt[0].withNotes, "kindle-highlights:B0KEXAMPL1");
  assert.deepEqual(salt[0].reasons, ["finished", "add 3 highlights to your notes"]);
  assert.ok(!entries.some((e) => e.key === "kindle-highlights:B0KEXAMPL1"));
  // highlights for a book that isn't waiting keep their own row
  assert.ok(entries.some((e) => e.key === "kindle-highlights:B0KEXAMPL7"));
  assert.equal((await inboxCounts(config)).books.new, entries.length);

  // skipping the row skips both; bringing it back brings both
  assert.equal(await setState(config, books, [salt[0].key], "skipped"), 1);
  entries = await listInbox(config, books);
  assert.deepEqual(entries.filter((e) => e.record.title === "The Salt Road").map((e) => [e.key, e.state]), [["kindle-library:B0KEXAMPL1", "skipped"]]);
  await setState(config, books, [salt[0].key], "new");

  const results = await keep({ config, collection: books, keys: [salt[0].key], covers: false });
  assert.deepEqual(results.map((x) => [x.key, x.ok]), [["kindle-library:B0KEXAMPL1", true]]);
  const kept = (await store.list()).filter((i) => i.data.title === "The Salt Road");
  assert.equal(kept.length, 1);
  assert.equal(kept[0].data.shelf, "read");
  assert.match(kept[0].body, /^## Highlights\n\n> Salt keeps/);
  assert.ok(!(await listInbox(config, books)).some((e) => e.record.title === "The Salt Road"), "both left the inbox");
});

test("inbox: a book added since it was imported leaves the inbox; its highlights offer to go into it", async () => {
  const { config, books, store } = await site();
  await runImport({ config, file: fixturePath("ownshelf-kindle.json") });
  await runImport({ config, file: fixturePath("ownshelf-kindle-highlights.json") });
  await store.create({ title: "The Salt Road", author: "Lune Okafor", shelf: "read" }, "Mine.");
  const entries = await listInbox(config, books);
  assert.deepEqual(entries.filter((e) => e.record.title === "The Salt Road").map((e) => [e.key, e.into, e.reasons]), [
    ["kindle-highlights:B0KEXAMPL1", { title: "The Salt Road" }, ["add 3 highlights to your notes"]],
  ]);
  // and it's gone from the file, not just hidden
  assert.equal((await inboxCounts(config)).books.new, entries.length);
});

test("kindle: when a book's row can't be kept, its highlights stay with it, never a book of their own", async () => {
  const { config, books, store } = await site();
  await runImport({ config, file: fixturePath("ownshelf-kindle.json") });
  await runImport({ config, file: fixturePath("ownshelf-kindle-highlights.json") });
  // a shelf this collection doesn't have: keeping the book needs a pick first
  const file = inboxFile(config, books);
  const all = JSON.parse(await readFile(file, "utf8"));
  const book = all.find((e) => e.key === "kindle-library:B0KEXAMPL1");
  book.record.status = book.record.shelf = "abandoned";
  await writeFile(file, JSON.stringify(all));
  const [result] = await keep({ config, collection: books, keys: [book.key], covers: false });
  assert.equal(result.ok, false);
  assert.match(result.error, /pick a shelf/);
  assert.equal((await store.list()).length, 0, "the highlights didn't become a book");
  const left = (await listInbox(config, books)).find((e) => e.key === book.key);
  assert.equal(left.withNotes, "kindle-highlights:B0KEXAMPL1", "both still waiting, as one row");
});

test("kindle: highlights go only into a book by the same author when just the main title matches", async () => {
  const { config, books, store } = await site();
  // "Field Notes: A Year Outside" by Ada Pell in the export; this one is someone else's
  await store.create({ title: "Field Notes", author: "Someone Else", shelf: "read" }, "");
  await runImport({ config, file: fixturePath("ownshelf-kindle-highlights.json") });
  const field = (await listInbox(config, books)).find((e) => e.key === "kindle-highlights:B0KEXAMPL7");
  assert.equal(field.into, undefined, "not offered to the other book");
});

test("kindle highlights: --direct adds them to the notes of books you have", async () => {
  const { config, store } = await site();
  await store.create({ title: "The Salt Road", author: "Lune Okafor", shelf: "read" }, "Mine.\n");
  const dry = await runImport({ config, file: fixturePath("ownshelf-kindle-highlights.json"), direct: true, dryRun: true, covers: false });
  assert.deepEqual(dry.notesAdded, ["The Salt Road"]);
  const r = await runImport({ config, file: fixturePath("ownshelf-kindle-highlights.json"), direct: true, covers: false });
  assert.deepEqual(r.notesAdded, ["The Salt Road"]);
  assert.deepEqual(r.added, ["Field Notes: A Year Outside"]);
  const salt = (await store.list()).filter((i) => i.data.title === "The Salt Road");
  assert.equal(salt.length, 1, "no second copy");
  assert.match(salt[0].body, /^Mine\.\n\n## Highlights\n\n> Salt keeps/);
  // again: nothing changes
  const again = await runImport({ config, file: fixturePath("ownshelf-kindle-highlights.json"), direct: true, covers: false });
  assert.deepEqual(again.notesAdded, []);
});

test("notes: a file with Windows line endings holds the same highlights", () => {
  const section = "## Highlights\n\n> new\n";
  const crlf = "Mine.\r\n\r\n## Highlights\r\n\r\n> new\r\n";
  assert.equal(withSection(crlf, section), "Mine.\n\n## Highlights\n\n> new\n");
  assert.ok(sameNotes(withSection(crlf, section), crlf));
});

test("kindle: co-authors in one colon-joined string come out as names", async () => {
  const buf = Buffer.from(JSON.stringify({ ownshelf: "kindle-library", version: 1, books: [
    { asin: "B0KEXAMPL9", title: "Two Hands", authors: ["Quill, Mara:Ashby, Ted:"], percentRead: 0, origin: "purchase" },
  ] }));
  const { records } = await readFileSource(buf);
  assert.equal(records[0].creator, "Mara Quill, Ted Ashby");
});

test("kindle highlights: a book you don't have comes in as a new book with them as its notes", async () => {
  const { config, books, store } = await site();
  await runImport({ config, file: fixturePath("ownshelf-kindle-highlights.json") });
  const [first] = await listInbox(config, books);
  assert.equal(first.into, undefined);
  await keep({ config, collection: books, keys: [first.key], covers: false });
  const [item] = await store.list();
  assert.equal(item.data.title, first.record.title);
  assert.match(item.body, /^## Highlights\n/);
});
