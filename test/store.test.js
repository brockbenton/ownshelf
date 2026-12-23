import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { normalize, ConfigError } from "../src/config.js";
import { Store, Conflict, slugify, clean, parseMarkdown } from "../src/store.js";
import { saveImage } from "../src/images.js";
import { STARTER } from "../src/init.js";
import { tidy } from "../src/env.js";

async function site() {
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-"));
  const config = normalize(structuredClone(STARTER), root);
  const col = (id) => config.collections.find((c) => c.id === id);
  return { root, config, books: new Store(col("books")), films: new Store(col("films")), games: new Store(col("games")), col };
}

test("slugify keeps it short and plain", () => {
  assert.equal(slugify("Human Action: A Treatise on Economics"), "human-action");
  assert.equal(slugify("Crazy, Stupid, Love."), "crazy-stupid-love");
  assert.equal(slugify("Amélie (2001)"), "amelie");
  assert.equal(slugify(""), "untitled");
});

test("clean() normalizes form values by type", () => {
  assert.equal(clean({ type: "number" }, "212"), 212);
  assert.equal(clean({ type: "number" }, ""), undefined);
  assert.equal(clean({ type: "rating", max: 5 }, "9"), 5);
  assert.equal(clean({ type: "rating", max: 5 }, 0), undefined);
  assert.equal(clean({ type: "date" }, "2026-12-22"), "2026-12-22");
  assert.equal(clean({ type: "date" }, "12/22/2026"), undefined);
  assert.equal(clean({ type: "text" }, "  hi "), "hi");
  assert.deepEqual(clean({ type: "checklist" }, [{ name: " King Slime ", done: 1 }, { name: "" }]), [{ name: "King Slime", done: true }]);
});

test("markdown: create, then edit keeps unknown keys, order and notes", async () => {
  const { root, books } = await site();
  const made = await books.create({ title: "The Road to Serfdom", author: "F. A. Hayek", shelf: "read", rating: "4", pages: "" }, "My notes.");
  assert.equal(made.id, "the-road-to-serfdom");

  const file = path.join(root, "_books", "the-road-to-serfdom.md");
  let text = await readFile(file, "utf8");
  assert.match(text, /^---\ntitle: "The Road to Serfdom"\nauthor: "F. A. Hayek"\nshelf: "read"\nrating: 4\n---\n\nMy notes.\n$/);

  // a hand-added key ownshelf doesn't know about
  await writeFile(file, text.replace("rating: 4\n", "rating: 4\ngoodreads_id: \"999\"\n"));
  await books.update("the-road-to-serfdom", { finished: "2026-12-19", rating: "5" }, undefined);
  text = await readFile(file, "utf8");
  const { data, body } = parseMarkdown(text);
  assert.deepEqual(Object.keys(data), ["title", "author", "shelf", "rating", "goodreads_id", "finished"]);
  assert.equal(data.goodreads_id, "999");
  assert.equal(data.rating, 5);
  assert.equal(data.finished, "2026-12-19"); // a string, quoted, not a YAML date
  assert.match(text, /finished: "2026-12-19"/);
  assert.equal(body, "My notes.\n");
});

test("markdown: clearing a field removes it; duplicate titles get a suffix", async () => {
  const { books } = await site();
  await books.create({ title: "Dune", rating: 5 });
  await books.update("dune", { rating: "" });
  assert.equal((await books.get("dune")).data.rating, undefined);
  const second = await books.create({ title: "Dune" });
  assert.equal(second.id, "dune-2");
});

test("markdown: ids can't escape the folder", async () => {
  const { books } = await site();
  await assert.rejects(books.get("../../etc/passwd"));
  await assert.rejects(books.update("../x", { title: "x" }));
});

test("json: new items go first, edits check the title, deletes work", async () => {
  const { root, films } = await site();
  await mkdir(path.join(root, "_data"));
  await writeFile(path.join(root, "_data", "films.json"), JSON.stringify([{ title: "Heat", year: "1995", watched_year: 2026 }]));

  await films.create({ title: "Ratatouille", year: "2007", watched: "2026-12-20" });
  let list = await films.list();
  assert.deepEqual(list.map((x) => x.data.title), ["Ratatouille", "Heat"]);

  await films.update("1", { watched: "2026-01-02" }, undefined, "Heat");
  assert.equal((await films.get("1")).data.watched, "2026-01-02");
  assert.equal((await films.get("1")).data.watched_year, 2026); // unknown key kept

  await assert.rejects(films.update("1", { title: "x" }, undefined, "Ratatouille"), Conflict);
  await films.remove("0", "Ratatouille");
  list = await films.list();
  assert.deepEqual(list.map((x) => x.data.title), ["Heat"]);
});

test("json: checklists round-trip", async () => {
  const { games } = await site();
  await games.create({ title: "Terraria", status: "playing", milestones: [{ name: "King Slime", done: true }, { name: "Moon Lord", done: false }] });
  const g = await games.get("0");
  assert.deepEqual(g.data.milestones, [{ name: "King Slime", done: true }, { name: "Moon Lord", done: false }]);
});

test("json: notes live in a notes key, and clearing them removes it", async () => {
  const { root, films } = await site();
  await films.create({ title: "Heat", year: "1995" }, "  The diner scene.  ");
  let [heat] = await films.list();
  assert.equal(heat.data.notes, "The diner scene.");
  assert.equal(heat.body, "The diner scene.");

  await films.update("0", { watched: "2026-12-01" }, undefined, "Heat"); // no body: notes kept
  assert.equal((await films.get("0")).data.notes, "The diner scene.");

  await films.update("0", {}, "", "Heat");
  heat = await films.get("0");
  assert.equal(heat.body, "");
  assert.equal("notes" in heat.data, false);
  assert.equal("notes" in JSON.parse(await readFile(path.join(root, "_data", "films.json"), "utf8"))[0], false);
});

test("config: notes can be turned off, and can't share a json field's name", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-"));
  const json = (extra) => ({ collections: [{ id: "films", format: "json", file: "f.json", fields: [{ name: "title" }], ...extra }] });
  assert.equal(normalize(json({}), root).collections[0].body, "notes");
  assert.equal(normalize(json({ body: false }), root).collections[0].body, null);
  const clash = json({});
  clash.collections[0].fields.push({ name: "notes", type: "textarea" });
  assert.throws(() => normalize(clash, root), ConfigError);
  clash.collections[0].body = false;
  assert.doesNotThrow(() => normalize(clash, root));

  const films = new Store(normalize(json({ body: false }), root).collections[0]);
  await films.create({ title: "Heat" }, "ignored");
  const [heat] = await films.list();
  assert.equal("notes" in heat.data, false);
  assert.equal(heat.body, undefined);
});

test("a title is required", async () => {
  const { books } = await site();
  await assert.rejects(books.create({ author: "Nobody" }), Conflict);
});

test("images: uploads are saved under the images folder with a free name", async () => {
  const { root, col } = await site();
  const png = Buffer.alloc(400, 1).toString("base64");
  const a = await saveImage(col("books"), `data:image/png;base64,${png}`, "Dune");
  const b = await saveImage(col("books"), `data:image/png;base64,${png}`, "Dune");
  assert.equal(a, "/assets/img/library/books/dune.png");
  assert.equal(b, "/assets/img/library/books/dune-2.png");
  assert.deepEqual((await readdir(path.join(root, "assets/img/library/books"))).sort(), ["dune-2.png", "dune.png"]);
  await assert.rejects(saveImage(col("books"), `data:text/html;base64,${png}`, "x"));
});

test("config: rejects paths outside the site and bad field types", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-"));
  const bad = structuredClone(STARTER);
  bad.collections[0].dir = "../elsewhere";
  assert.throws(() => normalize(bad, root), ConfigError);
  const bad2 = structuredClone(STARTER);
  bad2.collections[0].fields.push({ name: "x", type: "colour" });
  assert.throws(() => normalize(bad2, root), ConfigError);
});

test("env: placeholders are ignored and a v3 TMDB key works in either slot", () => {
  const env = tidy({ TMDB_TOKEN: "0123456789abcdef0123456789abcdef", IGDB_CLIENT_ID: "paste-your-twitch-client-id", IGDB_CLIENT_SECRET: "" });
  assert.deepEqual(env, { TMDB_API_KEY: "0123456789abcdef0123456789abcdef" });
  const jwt = tidy({ TMDB_TOKEN: "eyJhbGciOiJIUzI1NiJ9.x.y" });
  assert.equal(jwt.TMDB_TOKEN, "eyJhbGciOiJIUzI1NiJ9.x.y");
});

test("init: copies Jekyll templates without overwriting, patches _config.yml once", async () => {
  const { init } = await import("../src/init.js");
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-"));
  await writeFile(path.join(root, "_config.yml"), "title: Test\n");
  await mkdir(path.join(root, "library"));
  await writeFile(path.join(root, "library", "index.html"), "mine");

  const first = await init(root, { generator: "jekyll", templates: true });
  assert.equal(first.config.created, true);
  assert.equal(first.siteConfig, "patched");
  assert.ok(first.templates.added.includes(path.join("_layouts", "ownshelf-book.html")));
  assert.deepEqual(first.templates.skipped, [path.join("library", "index.html")]);
  assert.equal(await readFile(path.join(root, "library", "index.html"), "utf8"), "mine");
  assert.match(await readFile(path.join(root, ".gitignore"), "utf8"), /^\.env$/m);

  const second = await init(root, { generator: "jekyll", templates: true });
  assert.equal(second.config.created, false);
  assert.equal(second.siteConfig, "present");
  assert.equal(second.templates.added.length, 0);
  const cfg = await readFile(path.join(root, "_config.yml"), "utf8");
  assert.equal(cfg.match(/^collections:/gm).length, 1);
});

test("init: leaves an existing collections block alone and asks you to merge", async () => {
  const { init } = await import("../src/init.js");
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-"));
  const original = "title: Test\ncollections:\n  projects:\n    output: true\n";
  await writeFile(path.join(root, "_config.yml"), original);
  const r = await init(root, { generator: "jekyll", templates: true });
  assert.equal(r.siteConfig, "manual");
  assert.equal(await readFile(path.join(root, "_config.yml"), "utf8"), original);
});

test("init: hugo and astro get their own folders and pages", async () => {
  const { init, detectGenerator } = await import("../src/init.js");
  for (const [gen, marker, page, books, css] of [
    ["hugo", "hugo.toml", "layouts/library/reading.html", "content/library/reading", "static/css/ownshelf.css"],
    ["astro", "astro.config.mjs", "src/pages/library/index.astro", "src/content/books", "src/styles/ownshelf.css"],
    ["eleventy", "eleventy.config.js", "library/index.njk", "library/reading", "css/ownshelf.css"],
  ]) {
    const root = await mkdtemp(path.join(tmpdir(), "ownshelf-"));
    await writeFile(path.join(root, marker), "");
    assert.equal(await detectGenerator(root), gen);
    const r = await init(root, { generator: gen, templates: true });
    assert.ok(r.templates.added.includes(path.join(...page.split("/"))));
    assert.ok(r.templates.added.includes(path.join(...css.split("/"))));
    const config = normalize(JSON.parse(await readFile(path.join(root, "ownshelf.config.json"), "utf8")), root);
    const b = config.collections.find((c) => c.id === "books");
    assert.equal(b.dir, path.join(root, books));
    assert.match(b.images.url, /^\/img\/library\/books$/);
    assert.equal(b.fields.some((f) => f.name === "published"), gen !== "hugo");
  }
});

test("markdown: section pages like Hugo's _index.md aren't items", async () => {
  const { root, books } = await site();
  await mkdir(path.join(root, "_books"), { recursive: true });
  await writeFile(path.join(root, "_books", "_index.md"), "---\ntitle: Reading\n---\n");
  await books.create({ title: "Dune" });
  assert.deepEqual((await books.list()).map((b) => b.id), ["dune"]);
});

test("init: eleventy builds from its input folder and gets passthrough copies once", async () => {
  const { init } = await import("../src/init.js");
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-"));
  const original = 'export default function (cfg) {\n  cfg.addPassthroughCopy("fonts");\n  return { dir: { input: "src" } };\n}\n';
  await writeFile(path.join(root, "eleventy.config.js"), original);
  const r = await init(root, { generator: "eleventy", templates: true });
  assert.equal(r.input, "src");
  assert.equal(r.siteConfig, "patched");
  assert.ok(r.templates.added.includes(path.join("src", "library", "index.njk")));
  const cfg = await readFile(path.join(root, "eleventy.config.js"), "utf8");
  assert.match(cfg, /cfg\.addPassthroughCopy\("src\/img\/library"\);/);
  assert.match(cfg, /cfg\.addPassthroughCopy\("src\/css\/ownshelf\.css"\);/);
  const config = JSON.parse(await readFile(path.join(root, "ownshelf.config.json"), "utf8"));
  assert.equal(config.collections.find((c) => c.id === "books").dir, "src/library/reading");
  assert.equal(config.collections.find((c) => c.id === "albums").images.url, "/img/library/albums");

  const again = await init(root, { generator: "eleventy", templates: true });
  assert.equal(again.siteConfig, "present");
  assert.equal(await readFile(path.join(root, "eleventy.config.js"), "utf8"), cfg);
});
