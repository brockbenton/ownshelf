import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { normalize } from "../src/config.js";
import { STARTER } from "../src/init.js";
import { parseCsv } from "../src/import/csv.js";
import { htmlToMarkdown } from "../src/import/html.js";
import { readExport, isoDate, ImportError } from "../src/import/sources.js";
import { runImport, toValues } from "../src/import/index.js";

// These tests use "to-read" as a shelf the site doesn't have, so it's taken
// out of the starter's options here; new sites have it.
const NO_TO_READ = structuredClone(STARTER);
for (const c of NO_TO_READ.collections) for (const f of c.fields) if (f.options) f.options = f.options.filter((o) => o !== "to-read");

async function site() {
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-import-"));
  return { root, config: normalize(structuredClone(NO_TO_READ), root) };
}

test("csv: quotes, doubled quotes, newlines inside fields", () => {
  assert.deepEqual(parseCsv('a,"b, c","say ""hi""\nthere"\r\n1,2,3'), [["a", "b, c", 'say "hi"\nthere'], ["1", "2", "3"]]);
});

test("review html becomes markdown; unpaired tags are dropped", () => {
  assert.equal(htmlToMarkdown("One<br/><br/>Two <i>three</i> <b>four</b> &amp; <i>five"), "One\n\nTwo *three* **four** & five");
  assert.equal(htmlToMarkdown('<a href="https://x.y">link</a>'), "[link](https://x.y)");
});

test("dates in the formats exports use", () => {
  assert.equal(isoDate("2026/3/4"), "2026-03-04");
  assert.equal(isoDate("12/22/2026"), "2026-12-22");
  assert.equal(isoDate(""), "");
});

const GOODREADS = `Book Id,Title,Author,ISBN,ISBN13,My Rating,Number of Pages,Year Published,Original Publication Year,Date Read,Date Added,Exclusive Shelf,My Review,Private Notes
1,Dune (Dune #1),Frank Herbert,"=""0441013597""","=""9780441013593""",5,604,2005,1965,2026/11/20,2026/10/01,read,Great <i>book</i>,secret
2,Emma,Jane Austen,,,0,474,,1815,,2026/12/01,currently-reading,,
3,Ulysses,James Joyce,,,0,,,1922,,2026/12/01,to-read,,
`;

test("goodreads: fields, shelves, notes, and private notes stay out", async () => {
  const { root, config } = await site();
  const file = path.join(root, "export.csv");
  await writeFile(file, GOODREADS);
  const r = await runImport({ config, env: {}, direct: true, file, covers: false });
  assert.equal(r.source, "goodreads");
  assert.deepEqual(r.added, ["Dune", "Emma"]);
  assert.deepEqual(r.skipped, [{ title: "Ulysses", why: 'shelf "to-read"' }]);

  const dune = await readFile(path.join(root, "_books", "dune.md"), "utf8");
  assert.match(dune, /title: "Dune"\nauthor: "Frank Herbert"\nshelf: "read"\nfinished: "2026-11-20"\nrating: 5\npages: 604\npublished: "1965"\nisbn: "9780441013593"/);
  assert.match(dune, /\n\nGreat \*book\*\n$/);
  assert.doesNotMatch(dune, /secret/);
  assert.match(await readFile(path.join(root, "_books", "emma.md"), "utf8"), /started: "2026-12-01"/);

  const again = await runImport({ config, env: {}, direct: true, file, covers: false });
  assert.equal(again.added.length, 0);
  assert.equal(again.duplicates.length, 2);
});

test("letterboxd zip: latest diary date, ratings and one entry per film", async () => {
  const { root, config } = await site();
  const dir = path.join(root, "lb");
  execFileSync("mkdir", ["-p", dir]);
  await writeFile(path.join(dir, "watched.csv"), "Date,Name,Year,Letterboxd URI\n2026-01-01,Heat,1995,u1\n2026-01-01,Alien,1979,u2\n2026-01-01,Up,2009,u3\n");
  await writeFile(path.join(dir, "diary.csv"), "Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date\nx,Heat,1995,d1,4,,,2026-02-01\nx,Heat,1995,d2,4.5,Yes,,2026-06-01\nx,Alien,1979,d3,,,,2026-03-01\n");
  await writeFile(path.join(dir, "ratings.csv"), "Date,Name,Year,Letterboxd URI,Rating\nx,Up,2009,u3,3\n");
  const zip = path.join(root, "letterboxd.zip");
  execFileSync("zip", ["-qj", zip, ...["watched.csv", "diary.csv", "ratings.csv"].map((f) => path.join(dir, f))]);

  const { source, records } = readExport(await readFile(zip));
  assert.equal(source, "letterboxd");
  const { title, year, letterboxd, watched, rating, ...shared } = records.find((f) => f.title === "Heat");
  assert.deepEqual({ title, year, letterboxd, watched, rating }, { title: "Heat", year: "1995", letterboxd: "u1", watched: "2026-06-01", rating: 4.5 });
  assert.deepEqual(shared, { kind: "films", source: "letterboxd", sourceId: "heat (1995)", url: "u1", signals: { watched: true }, extra: {}, groups: ["watched"] });

  const r = await runImport({ config, env: {}, direct: true, file: zip, covers: false });
  assert.equal(r.collection, "films");
  const films = JSON.parse(await readFile(path.join(root, "_data", "films.json"), "utf8"));
  // newest first, undated last
  assert.deepEqual(films.map((f) => f.title), ["Heat", "Alien", "Up"]);
  assert.deepEqual(films[0], { title: "Heat", year: "1995", watched: "2026-06-01", rating: 5 }); // whole stars: 4.5 rounds up
});

test("any csv: column names, status words and 10-point ratings", async () => {
  const { root, config } = await site();
  const file = path.join(root, "games.csv");
  await writeFile(file, "Name,Status,Rating,Completed\nHades,Completed,9,2026-05-02\nCeleste,Playing,,\nElden Ring,Backlog,,\nTunic,Dropped,,\n");
  const r = await runImport({ config, env: {}, direct: true, file, into: "games", covers: false });
  assert.deepEqual(r.added, ["Celeste", "Elden Ring", "Hades"]);
  // the starter games statuses have backlog, but nothing for dropped games
  assert.deepEqual(r.skipped, [{ title: "Tunic", why: 'status "abandoned"' }]);
  const games = JSON.parse(await readFile(path.join(root, "_data", "games.json"), "utf8"));
  assert.deepEqual(games[0], { title: "Hades", status: "finished", finished: "2026-05-02", rating: 5 }); // 9/10 → 4.5 → 5

  await assert.rejects(runImport({ config, env: {}, direct: true, file, covers: false }), /--into/);
});

test("reviews become notes in json collections too", async () => {
  const { root, config } = await site();
  const file = path.join(root, "reviews.csv");
  await writeFile(file, "Date,Name,Year,Letterboxd URI,Rating,Rewatch,Review,Tags,Watched Date\nx,Heat,1995,u1,4.5,,The <i>diner</i> scene.,,2026-06-01\n");
  await runImport({ config, env: {}, direct: true, file, covers: false });
  const [heat] = JSON.parse(await readFile(path.join(root, "_data", "films.json"), "utf8"));
  assert.equal(heat.notes, "The *diner* scene.");
});

test("statuses fit whatever options a collection uses", () => {
  const books = { format: "markdown", fields: [{ name: "title", type: "text" }, { name: "shelf", type: "select", options: ["reading", "done"] }] };
  assert.equal(toValues(books, { title: "x", shelf: "read" }).values.shelf, "done");
  assert.equal(toValues(books, { title: "x", shelf: "currently-reading" }).values.shelf, "reading");
});

test("review html: escaped markup stays inert text", () => {
  const md = htmlToMarkdown("&lt;script&gt;alert(1)&lt;/script&gt; and &lt;img src=x onerror=alert(1)&gt;");
  assert.doesNotMatch(md, /<script|<img/i);
  assert.match(md, /&lt;script>alert\(1\)/);
  // a "<" that can't start a tag reads normally
  assert.equal(htmlToMarkdown("a &lt; b, &lt;3"), "a < b, <3");
});

test("review html: only web and mail links survive", () => {
  assert.equal(htmlToMarkdown('<a href="javascript:alert(1)">click</a>'), "click");
  assert.equal(htmlToMarkdown('<a href="java&#115;cript:alert(1)">click</a>'), "click");
  assert.equal(htmlToMarkdown('<a href="https://e.com/a b(c)">ok</a>'), "[ok](https://e.com/a%20b%28c%29)");
  assert.equal(htmlToMarkdown("[x](javascript:alert(1))"), "[x](#alert(1))");
});

test("an empty file is a clear import error", () => {
  assert.throws(() => readExport(Buffer.alloc(0)), (e) => e instanceof ImportError && /empty/.test(e.message));
  assert.doesNotThrow(() => readExport(Buffer.from("ab")), RangeError);
});

test("a damaged zip is an import error, not a crash", () => {
  // a local header signature, then garbage, then an end record pointing nowhere
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(9999, 16);
  const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(40, 7), eocd]);
  assert.throws(() => readExport(zip), (e) => e instanceof ImportError && /damaged/.test(e.message));
  // only the zip magic, no end record
  assert.throws(() => readExport(Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2])), ImportError);
});
