// Regressions: each of these once lost data, mixed titles up, or failed without saying why.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { normalize, ConfigError } from "../src/config.js";
import { Store, Invalid, slugify, freeName, clean, parseMarkdown } from "../src/store.js";
import { libraryIndex, runImport } from "../src/import/index.js";
import { parseCsv } from "../src/import/csv.js";
import { htmlToMarkdown } from "../src/import/html.js";
import { csv } from "../src/sources/csv.js";
import { isoDate, norm } from "../src/sources/util.js";
import { loadEnv, tidy } from "../src/env.js";
import { saveImage } from "../src/images.js";
import { fillInbox, inboxFile, keep, listInbox, setState } from "../src/inbox.js";
import { createPublisher, git } from "../src/publish.js";
import { startServer } from "../src/server.js";

const fields = [
  { name: "title" }, { name: "author", from: "creator" }, { name: "finished", type: "date" },
  { name: "rating", type: "rating" }, { name: "pages", type: "number" },
];
async function site(under = "") {
  const top = await mkdtemp(path.join(tmpdir(), "ownshelf-audit-"));
  const root = path.join(top, under);
  await mkdir(path.join(root, "_books"), { recursive: true });
  await mkdir(path.join(root, "_data"));
  const config = normalize({ publish: "commit", collections: [
    { id: "books", dir: "_books", fields },
    { id: "films", format: "json", file: "_data/films.json", fields },
  ] }, root);
  const [books, films] = config.collections;
  return { top, root, config, books: new Store(books), films: new Store(films), c: books };
}

test("saving leaves untouched values the form can't show as they were", async () => {
  const { root, books } = await site();
  const file = path.join(root, "_books/x.md");
  await writeFile(file, "---\ntitle: A\nauthor: [B, C]\nfinished: 2026-11\nrating: 4.5\npages: about 300\n---\n");
  const { data } = await books.get("x");
  await books.update("x", { ...data, title: "A2" }, "note");
  const after = await books.get("x");
  assert.deepEqual(after.data, { ...data, title: "A2" });
});

test("checklist items keep keys added by hand", () => {
  assert.deepEqual(clean({ type: "checklist" }, [{ name: "Boss", done: true, on: "2026-01-02" }]), [{ name: "Boss", done: true, on: "2026-01-02" }]);
});

test("a new book never takes a file that differs only by case", async () => {
  const { root, books } = await site();
  await writeFile(path.join(root, "_books/Dune.md"), "---\ntitle: Dune\n---\nmy notes\n");
  assert.equal((await books.create({ title: "Dune" }, "")).id, "dune-2");
  assert.match(await readFile(path.join(root, "_books/Dune.md"), "utf8"), /my notes/);
  assert.equal(freeName(["DUNE.JPG", "dune-2.jpg"], "dune", "jpg"), "dune-3");
});

test("titles in other scripts get their own file names and aren't each other's duplicates", async () => {
  assert.equal(slugify("Идиот"), "идиот");
  assert.equal(slugify("Amélie"), "amelie");
  assert.equal(slugify("÷"), "untitled");
  assert.notEqual(norm("÷"), norm("×"));
  const { root, books, c } = await site();
  await books.create({ title: "Мастер и Маргарита" }, "");
  assert.deepEqual(await readdir(path.join(root, "_books")), ["мастер-и-маргарита.md"].map((n) => n.normalize("NFC")));
  const index = await libraryIndex(c);
  assert.ok(index.has({ title: "Мастер и Маргарита" }));
  assert.ok(!index.has({ title: "Идиот" }));
});

test("files that can't be read are named, and never treated as empty", async () => {
  const { root, books, films } = await site();
  await writeFile(path.join(root, "_books/bad.md"), '---\ntitle: "a\nb: [\n---\n');
  await assert.rejects(books.list(), (e) => e instanceof Invalid && /bad\.md/.test(e.message));
  const json = path.join(root, "_data/films.json");
  await writeFile(json, "[{oops");
  await assert.rejects(films.create({ title: "Heat" }), (e) => e instanceof Invalid && /films\.json/.test(e.message));
  assert.equal(await readFile(json, "utf8"), "[{oops");
  await writeFile(json, "\n");
  assert.deepEqual(await films.list(), []);
});

test("an item whose title is a number can be saved and deleted", async () => {
  const { root, films } = await site();
  await writeFile(path.join(root, "_data/films.json"), '[{"title":1917}]');
  await films.update("0", { title: 1917, rating: 4 }, undefined, "1917");
  await films.remove("0", "1917");
  assert.deepEqual(await films.list(), []);
});

test("CSV: an inch mark is a character, and ; or tab files are read", () => {
  assert.equal(parseCsv('title,x\n7" single,1\nDune,2').length, 3);
  for (const sep of [";", "\t"]) {
    const [r] = csv.read(Buffer.from(["Title", "Rating"].join(sep) + "\n" + ["Dune", "4"].join(sep)));
    assert.equal(r.title, "Dune");
  }
});

test("CSV: a finish date with no status means finished", () => {
  const read = (text) => csv.read(Buffer.from(text))[0].status;
  assert.equal(read("title,finished\nDune,2024-03-14"), "finished");
  assert.equal(read("title,finished\nDune,"), "");
  assert.equal(read("title,finished,status\nDune,2024-03-14,dropped").length > 0, true);
  assert.notEqual(read("title,finished,status\nDune,2024-03-14,dropped"), "finished");
});

test("dates: day first when it can't be month first", () => {
  assert.equal(isoDate("14/03/2024"), "2024-03-14");
  assert.equal(isoDate("03/14/2024"), "2024-03-14");
  assert.equal(isoDate("14/14/2024"), "");
});

test("HTML: a character code that doesn't exist is left as text", () => {
  assert.match(htmlToMarkdown("a &#99999999; b"), /a .*b/);
});

test(".env: notes after a value are dropped, and names like placeholders are kept", async () => {
  const { root } = await site();
  await writeFile(path.join(root, ".env"), 'STEAM_ID=abc # mine\nSTEAM_API_KEY="k#1" # key\n');
  const env = await loadEnv(root);
  if (!process.env.STEAM_ID) assert.equal(env.STEAM_ID, "abc");
  if (!process.env.STEAM_API_KEY) assert.equal(env.STEAM_API_KEY, "k#1");
  assert.deepEqual(tidy({ LISTENBRAINZ_USER: "todorov", TMDB_TOKEN: "your-tmdb-key" }), { LISTENBRAINZ_USER: "todorov" });
});

test("publish: works when the site is a folder inside its repository", async () => {
  const { top, config, books } = await site("site");
  await git(top, ["init", "-q"]);
  for (const [k, v] of [["user.name", "Test"], ["user.email", "test@example.com"], ["commit.gpgsign", "false"]]) await git(top, ["config", k, v]);
  const p = createPublisher(config, { delay: 60_000, log: { warn() {} } });
  await books.create({ title: "Dune" }, "");
  p.note("Add Dune to books");
  const s = await p.flush();
  assert.notEqual(s.state, "failed", s.message);
  assert.equal((await git(top, ["show", "--name-only", "--format="])).trim(), "site/_books/dune.md");
});

test("server: a port another server has on ::1 counts as taken", async (t) => {
  const other = createServer();
  const up = await new Promise((ok) => other.once("error", () => ok(false)).listen(0, "::1", () => ok(true)));
  if (!up) return t.skip("no IPv6 here");
  const { config } = await site();
  await assert.rejects(startServer({ config, env: {}, port: other.address().port, warm: null }), { code: "EADDRINUSE" });
  other.close();
});

test("CLI: mistakes get one line, not a stack trace", async () => {
  const bin = fileURLToPath(new URL("../bin/ownshelf.js", import.meta.url));
  const run = (...args) => new Promise((ok) => execFile(process.execPath, [bin, ...args], (e, out, err) => ok({ code: e?.code ?? 0, out, err })));
  for (const args of [["--nope"], ["--port", "abc"], ["--dir", "/no/such/folder"]]) {
    const { code, err } = await run(...args);
    assert.equal(code, 1, args.join(" "));
    assert.doesNotMatch(err, /\n\s+at /);
  }
  assert.match((await run("--version")).out, /^\d+\.\d+\.\d+\s*$/);
});

/** A book file's text after its rating is changed in the admin. */
async function rated(text) {
  const { root, books } = await site();
  const file = path.join(root, "_books/x.md");
  await writeFile(file, text);
  const item = await books.get("x");
  await books.update("x", { ...item.data, rating: 4 }, item.body);
  return readFile(file, "utf8");
}

test("front matter: a save keeps comments, empty keys and digits a number can't hold", async () => {
  assert.equal(
    await rated("---\n# from my shelf\ntitle: Emma # a reread\nisbn: 0140449132\nlent_to:\ncopies: 2\nrating: 3 # was 2\n---\nhi\n"),
    '---\n# from my shelf\ntitle: "Emma" # a reread\nisbn: "0140449132"\nlent_to:\ncopies: 2\nrating: 4 # was 2\n---\n\nhi\n',
  );
});

test("front matter: found after a byte order mark, with spaces after the dashes, or with nothing in it", async () => {
  const want = '---\ntitle: "A"\nrating: 4\n---\n\nhi\n';
  assert.equal(await rated("\uFEFF---\ntitle: A\n---\nhi\n"), want);
  assert.equal(await rated("--- \r\ntitle: A\r\n---\t\r\nhi\r\n"), want);
  assert.deepEqual(parseMarkdown("---\n---\nhi\n\n---\nmore"), { data: {}, body: "hi\n\n---\nmore" });
});

test("front matter: TOML is refused, not wrapped in a second block", async () => {
  const { root, books } = await site();
  const text = "+++\ntitle = 'A'\n+++\nhi\n";
  await writeFile(path.join(root, "_books/x.md"), text);
  await assert.rejects(books.update("x", { title: "A" }, "hi"), (e) => e instanceof Invalid && /x\.md has TOML/.test(e.message));
  assert.equal(await readFile(path.join(root, "_books/x.md"), "utf8"), text);
});

const PNG = `data:image/png;base64,${Buffer.alloc(400, 1).toString("base64")}`;

test("covers saved at the same moment for the same title get a file each", async () => {
  const { root } = await site();
  const c = { id: "films", images: { dir: path.join(root, "img"), url: "/img" } };
  const urls = await Promise.all([1, 2, 3].map(() => saveImage(c, PNG, "Dune")));
  assert.equal(new Set(urls).size, 3);
  assert.equal((await readdir(c.images.dir)).length, 3);
});

test("server: a refused save leaves no cover behind, and a bad upload is the sender's error", async (t) => {
  const { root } = await site();
  const config = normalize({ collections: [{ id: "books", dir: "_books", images: { dir: "img" }, fields: [...fields, { name: "cover", type: "image" }] }] }, root);
  const { server, url } = await startServer({ config, env: {}, port: 0, warm: null });
  t.after(() => server.close());
  const page = await fetch(url);
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  const token = (await page.text()).match(/ownshelf-token" content="([^"]+)"/)[1];
  const send = async (method, to, body) => (await fetch(`${url}api/${to}`, { method, headers: { "X-Ownshelf-Token": token }, body: JSON.stringify(body) })).status;
  assert.equal(await send("POST", "books/items", { values: {}, image: { source: PNG } }), 409);
  assert.equal(await send("PUT", "books/items/nope", { values: { title: "A" }, image: { source: PNG } }), 404);
  await assert.rejects(readdir(path.join(root, "img")), { code: "ENOENT" });
  assert.equal(await send("POST", "books/items", { values: { title: "A" }, image: { source: PNG } }), 201);
  assert.equal(await send("POST", "import", { file: "data:text/csv,%E0%A4%A", name: "x.csv" }), 400);
});

test("inbox: the same row kept twice at once is added once", async () => {
  const { root, config, c } = await site();
  await fillInbox({ config, collection: c, source: csv, records: csv.read(Buffer.from("title\nDune")) });
  const [{ key }] = await listInbox(config, c);
  const both = await Promise.all([1, 2].map(() => keep({ config, collection: c, keys: [key], covers: false })));
  assert.deepEqual(both.map(([r]) => r.ok), [true, false]);
  assert.deepEqual(await readdir(path.join(root, "_books")), ["dune.md"]);
});

test("front matter: a save that changes or clears an anchored value keeps what its aliases said", async () => {
  const text = "---\ntitle: A\nauthor: &a Jane Doe\nrating: &r 3\ntranslator: *a # the same\nmine: [*r]\nx: &x 1\ny: *x\n---\n";
  for (const values of [{ author: "Ann", rating: 5 }, { author: "", rating: "" }]) {
    const { root, books } = await site();
    const file = path.join(root, "_books/x.md");
    await writeFile(file, text);
    await books.update("x", values);
    const { data } = await books.get("x");
    assert.equal(data.author, values.author || undefined);
    assert.deepEqual([data.translator, data.mine, data.y], ["Jane Doe", [3], 1]);
    const after = await readFile(file, "utf8");
    assert.match(after, /# the same\n/);
    assert.match(after, /\ny: \*x\n/); // one whose anchor stays is left alone
  }
});

const poems = (...authors) => Buffer.from("title,author\n" + authors.map((a) => `Collected Poems,${a}\n`).join(""));

test("CSV: two authors' books with one title are both kept from the inbox", async () => {
  const authors = ["Philip Larkin", "Philip Levine", "Sylvia Plath"];
  const { config, c, books } = await site();
  const fill = (...who) => fillInbox({ config, collection: c, source: csv, records: csv.read(poems(...who)) });
  await fill(...authors);
  const keys = (await listInbox(config, c)).map((e) => e.key);
  assert.equal(keys.length, 3);
  assert.deepEqual((await keep({ config, collection: c, keys, covers: false })).map((r) => r.ok), [true, true, true]);
  assert.deepEqual((await books.list()).map((b) => b.data.author).sort(), authors);
  assert.equal((await fill(...authors)).already, 3);
  assert.equal((await fill("Anne Sexton")).added, 1); // with the others in the library
});

test("CSV: two authors' books with one title both go straight in with --direct, once", async () => {
  const { config } = await site();
  const text = "title,author,status\nCollected Poems,Larkin,read\nCollected Poems,Plath,read\n";
  const run = () => runImport({ config, buf: Buffer.from(text), name: "x.csv", into: "books", direct: true, covers: false });
  assert.equal((await run()).added.length, 2);
  const again = await run();
  assert.deepEqual([again.added.length, again.duplicates.length], [0, 2]);
});

test("library: one author spelled two ways is still the same book on import", async () => {
  const { c, books } = await site();
  await books.create({ title: "The Idiot", author: "Fyodor Dostoyevsky" });
  const index = await libraryIndex(c);
  assert.ok(index.has({ title: "The Idiot", creator: "Fyodor Dostoevsky" }));
  assert.ok(!index.has({ title: "The Idiot", creator: "Elif Batuman" }));
});

test("CSV: rows in another order, or fewer of them, find the same inbox entries", async () => {
  const { config, c } = await site();
  const fill = (...who) => fillInbox({ config, collection: c, source: csv, records: csv.read(poems(...who)) });
  await fill("Larkin", "Plath");
  const larkin = (await listInbox(config, c)).find((e) => e.record.creator === "Larkin");
  await setState(config, c, [larkin.key], "skipped");
  for (const order of [["Plath", "Larkin"], ["Plath"]]) {
    assert.equal((await fill(...order)).added, 0);
    assert.deepEqual((await listInbox(config, c)).map((e) => [e.record.creator, e.state]), [["Plath", "new"], ["Larkin", "skipped"]]);
  }
});

test("CSV: a book skipped in 0.4.0, when its key had no author, stays skipped", async () => {
  const { config, c } = await site();
  const records = csv.read(poems("Plath", "Larkin"));
  const file = inboxFile(config, c);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify([{ key: "csv:collected poems", record: records[1], score: 0.5, reasons: [], state: "skipped", added: "2026-01-01" }]));
  const counts = await fillInbox({ config, collection: c, source: csv, records });
  assert.deepEqual([counts.added, counts.skippedBefore], [1, 1]);
  assert.deepEqual((await listInbox(config, c)).map((e) => [e.record.creator, e.state]), [["Plath", "new"], ["Larkin", "skipped"]]);
});

test("publish: the site's own git hooks can still use patterns", { skip: process.platform === "win32" }, async () => {
  const { root, config, books } = await site();
  await git(root, ["init", "-q"]);
  for (const [k, v] of [["user.name", "Test"], ["user.email", "test@example.com"], ["commit.gpgsign", "false"], ["core.hooksPath", "hooks"]]) await git(root, ["config", k, v]);
  await mkdir(path.join(root, "hooks"));
  await writeFile(path.join(root, "hooks/pre-commit"), "#!/bin/sh\ngit diff --cached --name-only -- '*.md' > seen.txt\n", { mode: 0o755 });
  const p = createPublisher(config, { delay: 60_000, log: { warn() {} } });
  await books.create({ title: "Dune" });
  p.note("Add Dune to books");
  const s = await p.flush();
  assert.equal(s.state, "published", s.message);
  assert.equal((await readFile(path.join(root, "seen.txt"), "utf8")).trim(), "_books/dune.md");
});

test("publish: a file name with brackets commits that file, not others it would match", async () => {
  const { root, config, books } = await site();
  await git(root, ["init", "-q"]);
  for (const [k, v] of [["user.name", "Test"], ["user.email", "test@example.com"], ["commit.gpgsign", "false"]]) await git(root, ["config", k, v]);
  await writeFile(path.join(root, "_books/[ab].md"), "---\ntitle: Q\n---\n");
  await writeFile(path.join(root, "_books/a.md"), "---\ntitle: My draft\n---\n");
  const p = createPublisher(config, { delay: 60_000, log: { warn() {} } });
  await books.update("[ab]", { title: "Q2" });
  p.note("Update Q2 in books");
  const s = await p.flush();
  assert.equal(s.state, "published", s.message);
  assert.equal((await git(root, ["show", "--name-only", "--format="])).trim(), "_books/[ab].md");
});

test("config and data of the wrong shape say what's wrong", async () => {
  const books = { id: "books", dir: "_books", fields };
  for (const [config, say] of [
    [null, /must be an object/],
    [{ collections: [null] }, /collections\[0\]: must be an object/],
    [{ collections: [{ ...books, fields: "title" }] }, /`fields` must be a list/],
    [{ collections: [{ ...books, fields: [null] }] }, /fields\[0\]: needs a `name`/],
    [{ collections: [{ ...books, dir: 5 }] }, /`dir` must be text/],
    [{ collections: [{ ...books, images: { dir: 5 } }] }, /`images.dir` must be text/],
  ]) assert.throws(() => normalize(config, "/tmp/site"), (e) => e instanceof ConfigError && say.test(e.message));
  const { root, films } = await site();
  await writeFile(path.join(root, "_data/films.json"), '[{"title":"Heat"}, null]');
  await assert.rejects(films.list(), (e) => e instanceof Invalid && /films\.json .*position 2/.test(e.message));
});

test("inbox: a CSV's groups fit any collection, and a later import moves a row to its new one", async () => {
  const { config, c } = await site();
  const fill = (status) => fillInbox({ config, collection: c, source: csv, records: csv.read(Buffer.from(`title,status\nEmma,${status}`)) });
  const groups = async () => (await listInbox(config, c)).map((e) => e.record.groups);
  await fill("to-read");
  assert.deepEqual(await groups(), [["not started"]]);
  await fill("reading");
  assert.deepEqual(await groups(), [["in progress"]]);
  await fill("read");
  assert.deepEqual(await groups(), [["finished"]]);
});
