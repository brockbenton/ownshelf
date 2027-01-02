// `ownshelf init`: choosing collections, and bringing an older config up to date.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, readdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { setup } from "../src/setup.js";
import { starter, GENERATORS } from "../src/init.js";
import { loadConfig } from "../src/config.js";
import { chooseCollection } from "../src/import/index.js";

const BIN = fileURLToPath(new URL("../bin/ownshelf.js", import.meta.url));
const run = (...args) => new Promise((ok) => execFile(process.execPath, [BIN, ...args], (e, out, err) => ok({ code: e?.code ?? 0, out, err })));
const folder = () => mkdtemp(path.join(tmpdir(), "ownshelf-setup-"));
const configFile = (root) => path.join(root, "ownshelf.config.json");
const read = (root) => readFile(configFile(root), "utf8");
const ids = async (root) => JSON.parse(await read(root)).collections.map((c) => c.id);

/** setup() with scripted answers: what it asked, and what it printed. */
async function talk(root, answers, options = {}) {
  const asked = [], lines = [];
  await setup(root, { ...options, log: (l) => lines.push(l), ask: async (q) => {
    asked.push(q);
    assert.ok(answers.length, `no answer ready for: ${q}`);
    return answers.shift();
  } });
  assert.equal(answers.length, 0, "every answer was asked for");
  return { asked, out: lines.join("\n") };
}

/** A config from before channels, featured links, the backlog status and steam_appid. */
function oldConfig(generator = "jekyll") {
  const config = starter(generator);
  config.collections = config.collections.filter((c) => !["channels", "videos"].includes(c.id));
  const games = config.collections.find((c) => c.id === "games");
  games.fields = games.fields.filter((f) => f.name !== "steam_appid");
  games.fields.find((f) => f.name === "status").options = ["playing", "finished"];
  return config;
}

test("init: --collections writes only those, and the output lists them", async () => {
  const root = await folder();
  const { code, out } = await run("init", "--dir", root, "--collections", "books,films");
  assert.equal(code, 0);
  assert.deepEqual(await ids(root), ["books", "films"]);
  assert.match(out, /Jekyll folders \(no site found here\)/);
  assert.match(out, /with 2 collections:\n {2}Books +searches Open Library\n {2}Films +searches TMDB/);
  assert.match(out, /next: run `npx ownshelf`/);
  await loadConfig(root);
});

test("init: without a terminal or flags, every collection is made and nothing is asked", async () => {
  const root = await folder();
  await writeFile(path.join(root, "hugo.toml"), "");
  const { out } = await run("init", "--dir", root);
  assert.match(out, /Hugo folders \(found hugo\.toml\)/);
  assert.deepEqual(await ids(root), starter().collections.map((c) => c.id));
});

test("init: on a terminal, numbers leave collections out, and enter keeps them all", async () => {
  const some = await folder();
  const { asked, out } = await talk(some, ["9", "1 2 3 4 5 6 7 8", "2, 5"]);
  assert.equal(asked.length, 3);
  assert.match(out, /numbers from 1 to 8/);
  assert.match(out, /keep at least one/);
  assert.deepEqual(await ids(some), ["books", "tv", "albums", "games", "channels", "videos"]);
  const all = await folder();
  await talk(all, [""]);
  assert.equal((await ids(all)).length, 8);
});

test("init: stopping at a question writes nothing", async () => {
  const root = await folder();
  await assert.rejects(setup(root, { log() {}, ask: async () => { throw new Error("stopped"); } }), /stopped/);
  assert.deepEqual(await readdir(root), []);
});

test("init: an old config is reported on, and left exactly as it was", async () => {
  const root = await folder();
  const before = JSON.stringify(oldConfig(), null, 2);
  await writeFile(configFile(root), before);
  const { out } = await run("init", "--dir", root);
  assert.match(out, /Channels/);
  assert.match(out, /Featured links \(videos\)/);
  assert.match(out, /Games: steam_appid field; backlog option for status/);
  assert.equal(await read(root), before);
  assert.ok(!(await readdir(root)).includes("ownshelf.config.json.bak"));
});

test("init: --add-missing adds the collections in the site's folders, and every byte already there stays", async () => {
  for (const generator of GENERATORS) {
    const root = await folder();
    // laid out by hand, with an extra key and Windows line endings
    const before = `{\r\n\t"mine": "a \\"quoted\\" ] }",\r\n\t"collections": [\r\n${oldConfig(generator).collections.map((c) => `\t\t${JSON.stringify(c)}`).join(",\r\n")}\r\n\t]\r\n}\r\n`;
    await writeFile(configFile(root), before);
    const { out } = await run("init", "--dir", root, "--add-missing");
    const after = await read(root);
    const end = before.lastIndexOf("\r\n\t]");
    assert.ok(after.startsWith(before.slice(0, end)), generator);
    assert.ok(after.endsWith(before.slice(end)), generator);
    assert.doesNotMatch(after, /[^\r]\n/);
    const wanted = starter(generator).collections;
    assert.deepEqual(JSON.parse(after).collections.slice(-2), wanted.slice(-2), generator);
    assert.equal(await readFile(`${configFile(root)}.bak`, "utf8"), before);
    assert.match(out, /added 2 collections/);
    assert.match(out, /Games: steam_appid field/); // said, not done
    await loadConfig(root);
  }
});

test("init: --add-fields fills in fields and options where the starter has them, and nothing else", async () => {
  const root = await folder();
  const old = oldConfig();
  const films = old.collections.find((c) => c.id === "films");
  films.fields = films.fields.filter((f) => f.name !== "rating");
  await writeFile(configFile(root), JSON.stringify(old, null, 2));
  await run("init", "--dir", root, "--add-fields", "--collections", "games");
  let now = JSON.parse(await read(root));
  const want = structuredClone(old);
  want.collections.find((c) => c.id === "games").fields = starter().collections.find((c) => c.id === "games").fields;
  assert.deepEqual(now, want); // films still has no rating, and no collection was added
  await run("init", "--dir", root, "--add-fields");
  now = JSON.parse(await read(root));
  assert.deepEqual(now.collections.find((c) => c.id === "films"), starter().collections.find((c) => c.id === "films"));
});

test("init: on a terminal, each missing collection and each gap is its own question", async () => {
  const root = await folder();
  await writeFile(configFile(root), JSON.stringify(oldConfig(), null, 2));
  const { asked, out } = await talk(root, ["", "n", ""]);
  assert.match(asked[0], /add Channels\?.*\[Y\/n\]/);
  assert.match(asked[1], /add Featured links/);
  assert.match(asked[2], /Games.*steam_appid.*\[y\/N\]/);
  const now = JSON.parse(await read(root)).collections;
  assert.equal(now.at(-1).id, "channels");
  assert.ok(!now.some((c) => c.id === "videos"));
  assert.ok(!now.find((c) => c.id === "games").fields.some((f) => f.name === "steam_appid"));
  assert.doesNotMatch(out, /--add-missing/); // they just said no
});

test("init: collections and fields kept under other names aren't offered again", async () => {
  const root = await folder();
  const config = starter();
  const films = config.collections.find((c) => c.id === "films");
  Object.assign(films, { id: "movies", label: "Movies" });
  films.fields.find((f) => f.name === "poster").name = "art";
  config.collections.find((c) => c.id === "videos").catalog = "none"; // their own, with the same id
  await writeFile(configFile(root), JSON.stringify(config));
  const before = await read(root);
  const { out } = await run("init", "--dir", root, "--add-missing", "--add-fields");
  assert.match(out, /everything the starter config has/);
  assert.equal(await read(root), before);
  assert.match((await run("init", "--dir", root, "--collections", "films")).out, /films is already there, as movies/);
});

test("init: another collection on the same catalog doesn't stand in for the starter's, or get its fields", async () => {
  const root = await folder();
  const config = starter();
  Object.assign(config.collections[0], { id: "comics", label: "Comics", dir: "_comics", fields: [{ name: "title", from: "title" }] });
  delete config.collections[0].images;
  await writeFile(configFile(root), JSON.stringify(config, null, 2));
  const before = await read(root);
  const { out } = await run("init", "--dir", root, "--add-missing", "--add-fields");
  assert.match(out, /books isn't in it, but comics searches the same place/);
  assert.equal(await read(root), before);
  const { asked } = await talk(root, [""]);
  assert.match(asked[0], /add Books\? \(you have comics.*\[y\/N\]/);
  assert.equal(await read(root), before);
  await run("init", "--dir", root, "--collections", "books");
  assert.deepEqual(JSON.parse(await read(root)).collections, [...config.collections, starter().collections[0]]);
});

test("init: a path spelled another way is still the same folder", async () => {
  const root = await folder();
  const config = starter();
  Object.assign(config.collections[0], { id: "reading", dir: "./_books/" });
  delete config.collections[0].catalog;
  config.collections[1].id = "movies";
  config.collections[1].file = "./_data/films.json";
  await writeFile(configFile(root), JSON.stringify(config));
  const before = await read(root);
  await run("init", "--dir", root, "--add-missing", "--collections", "books,films");
  assert.equal(await read(root), before);
});

test("init: a renamed collection can be filled by its own name, as the tip says", async () => {
  const root = await folder();
  const config = oldConfig();
  const films = config.collections.find((c) => c.id === "films");
  films.id = "movies"; // still in _data/films.json
  films.fields = films.fields.filter((f) => f.name !== "rating");
  await writeFile(configFile(root), JSON.stringify(config));
  assert.match((await run("init", "--dir", root)).out, /--add-fields --collections movies/);
  const { code } = await run("init", "--dir", root, "--add-fields", "--collections", "movies");
  assert.equal(code, 0);
  const now = JSON.parse(await read(root)).collections;
  assert.deepEqual(now.find((c) => c.id === "movies").fields, starter().collections.find((c) => c.id === "films").fields);
  assert.ok(!now.find((c) => c.id === "games").fields.some((f) => f.name === "steam_appid"));
  const wrong = await run("init", "--dir", root, "--collections", "comics");
  assert.equal(wrong.code, 1);
  assert.match(wrong.err, /--collections takes books.*not comics/);
});

test("init: on a site with its own folders, what's added goes beside what's there", async () => {
  const root = await folder();
  await writeFile(path.join(root, "_config.yml"), "title: T\n");
  const config = oldConfig();
  for (const c of config.collections) {
    if (c.file) c.file = `content/library-data/${c.id}.json`;
    else c.dir = "content/books";
    c.images = { dir: `static/covers/${c.id}`, url: `/covers/${c.id}` };
  }
  await writeFile(configFile(root), JSON.stringify(config));
  const { out } = await run("init", "--dir", root, "--add-missing");
  assert.match(out, /its own folders/);
  const channels = JSON.parse(await read(root)).collections.find((c) => c.id === "channels");
  assert.equal(channels.file, "content/library-data/channels.json");
  assert.deepEqual(channels.images, { dir: "static/covers/channels", url: "/covers/channels" });
});

test("init: flags never stop to ask, not even about library pages", async () => {
  for (const options of [{ collections: ["books"] }, { addMissing: true }, { addFields: true }]) {
    const root = await folder();
    await writeFile(path.join(root, "_config.yml"), "title: T\n");
    const { asked, out } = await talk(root, [], options);
    assert.deepEqual(asked, []);
    assert.match(out, /tip: .*--templates jekyll/);
  }
});

test("init: a space in --collections is an error, not a shorter list", async () => {
  const root = await folder();
  const { code, err } = await run("init", "--dir", root, "--collections", "books,", "films");
  assert.equal(code, 1);
  assert.match(err, /without spaces/);
  assert.deepEqual(await readdir(root), []);
});

test("init: says which library pages nothing chosen will fill", async () => {
  const { out } = await run("init", "--dir", await folder(), "--collections", "films,albums", "--templates", "hugo");
  assert.match(out, /nothing you chose fills the reading, playing pages/);
  assert.doesNotMatch((await run("init", "--dir", await folder(), "--templates", "hugo")).out, /nothing you chose/);
});

test("import: a site with no channels collection is told the command that adds one", () => {
  assert.throws(() => chooseCollection({ collections: [{ id: "books" }] }, "channels", undefined), /npx ownshelf init --collections channels/);
});

test("init: a config it can't read, or a collection it doesn't know, is one line and no change", async () => {
  const root = await folder();
  await writeFile(configFile(root), "{ nope");
  for (const args of [["--add-missing"], ["--collections", "books,comics"]]) {
    const { code, err } = await run("init", "--dir", root, ...args);
    assert.equal(code, 1);
    assert.equal(err.trim().split("\n").length, 1, err);
  }
  assert.equal(await read(root), "{ nope");
  assert.deepEqual(await readdir(root), ["ownshelf.config.json"]);
});

test("init: with no _config.yml, Jekyll's snippet doesn't talk about merging", async () => {
  const { out } = await run("init", "--dir", await folder(), "--templates", "jekyll");
  assert.match(out, /make a _config\.yml with this in it/);
  assert.doesNotMatch(out, /merge/);
});

test("CLI: an unknown flag is one line, with the one it looks like, for every command", async () => {
  for (const [args, hint] of [
    [["init", "--template", "jekyll"], /did you mean --templates\?/],
    [["import", "x.csv", "--dryrun"], /did you mean --dry-run\?/],
    [["--prot", "4000"], /did you mean --port\?/],
    [["--zzzzzz"], /see `npx ownshelf --help`/],
    [["--dir", "--port"], /see `npx ownshelf --help`/],
  ]) {
    const { code, out, err } = await run(...args);
    assert.equal(code, 1);
    assert.equal(out, "");
    assert.match(err, hint);
    assert.equal(err.trim().split("\n").length, 1, err);
  }
});
