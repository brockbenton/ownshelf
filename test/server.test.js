import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { request } from "node:http";
import { normalize } from "../src/config.js";
import { STARTER } from "../src/init.js";
import { startServer } from "../src/server.js";
import { saveImage, isPrivate } from "../src/images.js";

// These tests use "to-read" as a shelf the site doesn't have, so it's taken
// out of the starter's options here; new sites have it.
const NO_TO_READ = structuredClone(STARTER);
for (const c of NO_TO_READ.collections) for (const f of c.fields) if (f.options) f.options = f.options.filter((o) => o !== "to-read");

const root = await mkdtemp(path.join(tmpdir(), "ownshelf-server-"));
const config = normalize(structuredClone(NO_TO_READ), root);
const { server, url } = await startServer({ config, env: {}, port: 0, warm: null }); // no cover lookups
after(() => server.close());

const index = await fetch(url);
const token = (await index.text()).match(/name="ownshelf-token" content="([^"]+)"/)[1];
const cookie = index.headers.get("set-cookie").split(";")[0];

const api = (method, p, body, headers = {}) =>
  fetch(url + "api/" + p, {
    method,
    headers: { "X-Ownshelf-Token": token, "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

/** fetch() won't let us set Host, so use http.request for that one. */
const rawGet = (p, headers) =>
  new Promise((resolve, reject) => {
    request(url + p, { headers }, (res) => { res.resume(); resolve(res.statusCode); }).on("error", reject).end();
  });

test("server: refuses other Host headers and requests without the token", async () => {
  assert.equal(await rawGet("api/config", { Host: "evil.example", "X-Ownshelf-Token": token }), 403);
  assert.equal((await fetch(url + "api/config")).status, 403);
  assert.equal((await api("GET", "config")).status, 200);
});

test("server: the config hands Kindle's sources the bookmarklet that makes their files", async () => {
  const { sources } = await (await api("GET", "config")).json();
  const kindle = sources.filter((s) => s.bookmarklet);
  assert.deepEqual(kindle.map((s) => s.id), ["kindle-library", "kindle-highlights"]);
  assert.match(kindle[0].bookmarklet, /^javascript:/);
  assert.equal(kindle[0].bookmarklet, kindle[1].bookmarklet);
  assert.equal(sources.find((s) => s.id === "goodreads").bookmarklet, undefined);
});

test("server: static files can't escape their folders", async () => {
  assert.equal((await fetch(url + "ui/..%2f..%2fpackage.json")).status, 404);
  assert.equal((await fetch(url + "site/..%2f..%2fetc%2fpasswd.png", { headers: { cookie } })).status, 404);
});

test("server: site images need the admin's cookie", async () => {
  await mkdir(path.join(root, "img"), { recursive: true });
  await writeFile(path.join(root, "img", "x.png"), Buffer.alloc(300));
  assert.equal((await fetch(url + "site/img/x.png")).status, 403);
  assert.equal((await fetch(url + "site/img/x.png", { headers: { cookie } })).status, 200);
});

test("server: bad input is a 4xx, not a crash", async () => {
  assert.equal((await api("GET", "films/items/%E0%A4%A")).status, 400);
  assert.equal((await api("POST", "films/items", { values: null })).status, 400);
  assert.equal((await api("POST", "films/items", [])).status, 400);
  assert.equal((await api("POST", "books/items", { values: { title: "X" }, body: 5 })).status, 400);
  assert.equal((await api("POST", "books/items", { values: { title: { a: 1 } } })).status, 422);
  assert.equal((await api("POST", "books/items", { values: { title: "X" }, image: "nope" })).status, 400);
  const bad = await api("POST", "books/items", { values: { title: "Y", shelf: "<b>pwn</b>" } });
  assert.equal(bad.status, 422);
  assert.match((await bad.json()).error, /shelf must be one of/);
});

test("server: saves at the same moment don't lose each other", async () => {
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => api("POST", "films/items", { values: { title: `F${i}` } })));
  assert.ok(results.every((r) => r.status === 201));
  const films = JSON.parse(await readFile(path.join(root, "_data", "films.json"), "utf8"));
  assert.equal(films.filter((f) => /^F\d+$/.test(f.title)).length, 20);
});

test("server: hand-named markdown files can be edited and deleted", async () => {
  await mkdir(path.join(root, "_books"), { recursive: true });
  await writeFile(path.join(root, "_books", "My Book.md"), "---\ntitle: hand made\nshelf: someday\n---\n");
  // keeps a select value the file already had, even though it isn't an option
  const put = await api("PUT", `books/items/${encodeURIComponent("My Book")}`, { values: { title: "Renamed", shelf: "someday" } });
  assert.equal(put.status, 200);
  assert.match(await readFile(path.join(root, "_books", "My Book.md"), "utf8"), /title: "Renamed"/);
  assert.equal((await api("DELETE", `books/items/${encodeURIComponent("My Book")}`)).status, 200);
  assert.equal((await api("GET", `books/items/${encodeURIComponent("../x")}`)).status, 404);
  assert.equal((await api("GET", `books/items/_index`)).status, 404);
});

test("images: refuses to download from this machine or the LAN", async () => {
  const col = config.collections.find((c) => c.id === "films");
  for (const u of ["http://127.0.0.1:1/x.jpg", "http://localhost/x.jpg", "http://[::1]/x.jpg", "http://169.254.169.254/latest"]) {
    await assert.rejects(saveImage(col, u, "x"), /public internet/, u);
  }
  assert.equal(isPrivate("192.168.0.10"), true);
  assert.equal(isPrivate("::ffff:10.0.0.1"), true);
  assert.equal(isPrivate("8.8.8.8"), false);
});

const GOODREADS = `Book Id,Title,Author,ISBN,ISBN13,My Rating,Number of Pages,Year Published,Original Publication Year,Date Read,Date Added,Bookshelves,Exclusive Shelf,My Review,Private Notes
201,Quiet Harbor,Lin Arden,,,4,,,2017,2026/04/01,2026/04/01,,read,,
202,The Ninth Kite,Ro Benn,,,0,,,2022,,2026/04/02,,to-read,,
203,Copper Weather,Sal Imre,,,5,,,2015,2026/04/03,2026/04/03,,read,Short and sharp.,
`;
const dataUrl = (text) => `data:text/csv;base64,${Buffer.from(text).toString("base64")}`;

test("server: inbox routes need the token", async () => {
  for (const [method, p] of [["GET", "books/inbox"], ["POST", "books/inbox/keep"], ["POST", "books/inbox/skip"], ["POST", "books/inbox/unskip"], ["POST", "import"]]) {
    const res = await fetch(url + "api/" + p, { method, headers: { "Content-Type": "application/json" }, body: method === "POST" ? JSON.stringify({ keys: [] }) : undefined });
    assert.equal(res.status, 403, `${method} ${p}`);
  }
});

test("server: import an upload, then list, skip, unskip and keep from the inbox", async () => {
  const imported = await api("POST", "import", { file: dataUrl(GOODREADS), name: "goodreads_library_export.csv" });
  assert.equal(imported.status, 200);
  const summary = await imported.json();
  assert.deepEqual([summary.collection, summary.added, summary.suggested], ["books", 3, 2]);

  let entries = await (await api("GET", "books/inbox")).json();
  assert.deepEqual(entries.map((e) => e.key), ["goodreads:203", "goodreads:201", "goodreads:202"]);
  assert.deepEqual(entries[2].picks.map((p) => [p.field, p.value, p.fit]), [["shelf", "to-read", ""]]);

  assert.deepEqual(await (await api("POST", "books/inbox/skip", { keys: ["goodreads:201"] })).json(), { changed: 1 });
  entries = await (await api("GET", "books/inbox")).json();
  assert.equal(entries.at(-1).state, "skipped");
  assert.deepEqual(await (await api("POST", "books/inbox/unskip", { keys: ["goodreads:201"] })).json(), { changed: 1 });

  const kept = await api("POST", "books/inbox/keep", {
    keys: ["goodreads:203", "goodreads:202", "goodreads:missing"],
    overrides: { "goodreads:202": { shelf: "currently-reading" } },
    covers: false,
  });
  assert.equal(kept.status, 200);
  const results = await kept.json();
  assert.deepEqual(results.map((r) => [r.key, r.ok]), [["goodreads:203", true], ["goodreads:202", true], ["goodreads:missing", false]]);
  assert.match(await readFile(path.join(root, "_books", "the-ninth-kite.md"), "utf8"), /shelf: "currently-reading"/);
  entries = await (await api("GET", "books/inbox")).json();
  assert.deepEqual(entries.map((e) => e.key), ["goodreads:201"]);
});

test("server: inbox and import reject bad input", async () => {
  assert.equal((await api("POST", "books/inbox/keep", { keys: "goodreads:1" })).status, 400);
  assert.equal((await api("POST", "books/inbox/keep", { keys: [], overrides: { a: 1 } })).status, 400);
  assert.equal((await api("POST", "books/inbox/nope", { keys: [] })).status, 404);
  assert.equal((await api("DELETE", "books/inbox")).status, 405);
  assert.equal((await api("POST", "import", {})).status, 400);
  assert.equal((await api("POST", "import", { file: "not a data url" })).status, 400);
  const unknown = await api("POST", "import", { source: "nope" });
  assert.equal(unknown.status, 422);
  assert.match((await unknown.json()).error, /unknown source/);
  const config = await (await api("GET", "config")).json();
  assert.ok(config.sources.some((s) => s.id === "goodreads" && s.export && !s.account));
});

test("server: a new shelf is added to the config, and books on it no longer need a pick", async () => {
  await writeFile(path.join(root, "ownshelf.config.json"), JSON.stringify(NO_TO_READ, null, 2));
  await api("POST", "import", { file: dataUrl("Book Id,Title,Author,ISBN,ISBN13,My Rating,Number of Pages,Year Published,Original Publication Year,Date Read,Date Added,Bookshelves,Exclusive Shelf,My Review,Private Notes\n401,Moss Clocks,Ida Fenn,,,0,,,2019,,2026/05/01,,to-read,,\n"), name: "goodreads_library_export.csv" });
  let entry = (await (await api("GET", "books/inbox")).json()).find((e) => e.key === "goodreads:401");
  assert.equal(entry.picks[0]?.value, "to-read");

  const added = await api("POST", "books/fields/shelf/options", { option: "To Read" });
  assert.equal(added.status, 200);
  assert.deepEqual(await added.json(), { option: "to-read", options: ["currently-reading", "read", "to-read"] });
  const saved = JSON.parse(await readFile(path.join(root, "ownshelf.config.json"), "utf8"));
  assert.deepEqual(saved.collections.find((c) => c.id === "books").fields.find((f) => f.name === "shelf").options, ["currently-reading", "read", "to-read"]);
  // adding it twice changes nothing
  assert.deepEqual((await (await api("POST", "books/fields/shelf/options", { option: "to-read" })).json()).options, ["currently-reading", "read", "to-read"]);

  entry = (await (await api("GET", "books/inbox")).json()).find((e) => e.key === "goodreads:401");
  assert.deepEqual(entry.picks, []);
  const [kept] = await (await api("POST", "books/inbox/keep", { keys: ["goodreads:401"], covers: false })).json();
  assert.equal(kept.ok, true);
  assert.match(await readFile(path.join(root, "_books", "moss-clocks.md"), "utf8"), /shelf: "to-read"/);

  assert.equal((await api("POST", "books/fields/title/options", { option: "x" })).status, 422);
  assert.equal((await api("POST", "books/fields/shelf/options", { option: "<b>" })).status, 422);
  assert.equal((await api("POST", "books/fields/shelf/options", {})).status, 400);
});

test("server: every catalog says what adding searches, and sources have short names, for the line under a collection's name", async () => {
  const { collections, sources } = await (await api("GET", "config")).json();
  const about = Object.fromEntries(collections.map((c) => [c.id, c.catalog.about]));
  assert.deepEqual(about, {
    books: "search Open Library",
    films: "search TMDB",
    tv: "search TMDB",
    albums: "search MusicBrainz",
    podcasts: "search Apple Podcasts",
    // no IGDB keys here, so games search Steam
    games: "search the Steam store",
    channels: "paste a channel from YouTube, Rumble, Odysee, BitChute, Nebula, Twitch, Kick, PeerTube and more",
    videos: "paste a YouTube or Vimeo video",
  });
  const short = Object.fromEntries(sources.map((s) => [s.id, s.short]));
  assert.equal(short.goodreads, "Goodreads");
  assert.equal(short["apple-music"], "Apple Music");
  assert.equal(short.opml, "a podcast app");
  assert.equal(short.youtube, "a YouTube Takeout");
});
