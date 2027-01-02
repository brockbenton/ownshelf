// Regressions from the second audit: saves over hand edits, covers, imports and the notes preview.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { normalize } from "../src/config.js";
import { starter } from "../src/init.js";
import { Store, Conflict, clean } from "../src/store.js";
import { search, searchCache } from "../src/catalogs/index.js";
import { timing } from "../src/catalogs/musicbrainz.js";
import { fillInbox, listInbox, setState } from "../src/inbox.js";
import { SOURCES } from "../src/sources/index.js";
import { csv } from "../src/sources/csv.js";
import { envNotIgnored } from "../src/env.js";
import { startServer } from "../src/server.js";
import { markdown } from "../ui/markdown.js";

const tmp = () => mkdtemp(path.join(tmpdir(), "ownshelf-two-"));
const fields = [{ name: "title" }, { name: "author" }, { name: "rating", type: "rating" }];
const PNG = `data:image/png;base64,${Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(4000, 1)]).toString("base64")}`;

async function admin(t, config) {
  const { server, url } = await startServer({ config, env: {}, port: 0, warm: null });
  t.after(() => { server.close(); server.closeAllConnections(); });
  const page = await fetch(url);
  const token = (await page.text()).match(/name="ownshelf-token" content="([^"]+)"/)[1];
  const cookie = page.headers.get("set-cookie").split(";")[0];
  const api = async (method, p, body) => {
    const r = await fetch(`${url}api/${p}`, { method, headers: { "X-Ownshelf-Token": token }, body: body && JSON.stringify(body) });
    return { status: r.status, json: await r.json() };
  };
  return { url, cookie, api };
}

test("a save keeps what was edited in the file meanwhile, and refuses to undo it", async (t) => {
  const root = await tmp();
  const config = normalize({ collections: [
    { id: "books", dir: "_books", fields }, { id: "films", format: "json", file: "films.json", fields },
  ] }, root);
  const { api } = await admin(t, config);
  await mkdir(path.join(root, "_books"));
  const book = path.join(root, "_books", "a.md");
  const films = path.join(root, "films.json");
  await writeFile(book, '---\ntitle: "A"\nauthor: "By hand"\nrating: 3\n---\n\nold\n\nadded by hand\n');
  await writeFile(films, JSON.stringify([{ title: "A", author: "By hand", rating: 3, notes: "added by hand" }]));

  for (const [where, file] of [["books/items/a", book], ["films/items/0", films]]) {
    // the editor opened it before "By hand" and the notes were there, and changed only the rating
    const ok = await api("PUT", where, { values: { rating: 5 }, expect: "A", base: { values: { rating: 3 } } });
    assert.equal(ok.status, 200);
    assert.match(await readFile(file, "utf8"), /rating"?: 5[\s\S]*added by hand|By hand[\s\S]*rating"?: 5/);
    assert.match(await readFile(file, "utf8"), /added by hand/);
    const before = await readFile(file, "utf8");
    const notes = await api("PUT", where, { values: {}, body: "mine", expect: "A", base: { values: {}, body: "old" } });
    assert.equal(notes.status, 409);
    assert.match(notes.json.error, /^notes changed in the file/);
    const field = await api("PUT", where, { values: { author: "Mine" }, expect: "A", base: { values: { author: null } } });
    assert.equal(field.status, 409);
    assert.equal(await readFile(file, "utf8"), before);
  }
  assert.equal((await api("PUT", "books/items/a", { values: {}, base: [] })).status, 400);
  // a base that still matches saves, and so does one where both made the same change
  const store = new Store(config.collections[0]);
  await store.update("a", { author: "New" }, undefined, "A", { values: { author: "By hand" } });
  await store.update("a", { author: "New" }, undefined, "A", { values: { author: "older" } });
  await assert.rejects(store.update("a", { author: "" }, undefined, "A", { values: { author: "older" } }), Conflict);
});

test("covers saved under Hugo's static/ and Astro's public/ show in the admin, and nothing else does", async (t) => {
  for (const gen of ["jekyll", "hugo", "astro", "eleventy"]) {
    const root = await tmp();
    const config = normalize(starter(gen), root);
    const { api, url, cookie } = await admin(t, config);
    const made = await api("POST", "books/items", { values: { title: "Cover" }, image: { source: PNG } });
    assert.equal(made.status, 201, gen);
    const get = (p) => fetch(`${url}site/${p}`, { headers: { cookie } }).then((r) => r.status);
    const cover = made.json.data.cover.replace(/^\//, "");
    assert.equal(await get(cover), 200, gen);
    assert.equal(await get(`${path.posix.dirname(cover)}/missing.png`), 404, gen);
    await writeFile(path.join(root, "..", `${path.basename(root)}.png`), "x");
    assert.equal(await get(`${path.posix.dirname(cover)}/${"..%2f".repeat(8)}${path.basename(root)}.png`), 404, gen);
  }
});

test("ratings are whole stars out of 5: under a half rounds down, a half or more rounds up", async () => {
  const rating = { name: "rating", type: "rating" };
  assert.deepEqual([3.4, 3.49, 3.5, 4.5, 0.4, 9].map((n) => clean(rating, n)), [3, 3, 4, 5, undefined, 5]);
  const config = (max) => normalize({ collections: [{ id: "g", format: "json", file: "g.json", fields: [{ name: "title" }, { ...rating, max }] }] }, "/tmp/x");
  assert.ok(config(5) && config(undefined));
  assert.throws(() => config(10), /ratings are out of 5/);
  const stars = (text) => csv.read(Buffer.from(text)).map((r) => clean(rating, r.rating));
  assert.deepEqual(stars("title,rating\nA,3\nB,4.5\n"), [3, 5]);
  assert.deepEqual(stars("title,rating\nA,7\nB,9\nC,6\n"), [4, 5, 3]);
  assert.deepEqual(stars("title,rating\nA,69\nB,70\n"), [3, 4]);
  // the inbox holds and says the same
  const root = await tmp();
  const site = normalize(starter("jekyll"), root);
  const films = site.collections.find((c) => c.id === "films");
  await fillInbox({ config: site, collection: films, source: SOURCES.find((s) => s.id === "letterboxd"), records: [{ kind: "films", source: "letterboxd", sourceId: "a", title: "A", creator: "", year: "", rating: 3.5, signals: {}, extra: {}, groups: [] }] });
  const [entry] = await listInbox(site, films);
  assert.equal(entry.record.rating, 4);
  assert.ok(entry.reasons.includes("rated 4★"));
});

test("checklist items written as plain text are kept", () => {
  assert.deepEqual(clean({ name: "m", type: "checklist" }, ["Beat it", { name: "B", done: true }, "", null]),
    [{ name: "Beat it", done: false }, { name: "B", done: true }]);
});

test("a search typed past isn't checked for spelling", async (t) => {
  const real = globalThis.fetch;
  const gap = timing.gap;
  t.after(() => { globalThis.fetch = real; timing.gap = gap; searchCache.clear(); });
  timing.gap = 1;
  const asked = [];
  globalThis.fetch = async (u) => {
    const at = new URL(u);
    asked.push(at.hostname);
    return new Response(JSON.stringify(at.hostname.includes("wiki") ? { query: { searchinfo: {}, search: [] } } : { "release-groups": [{ id: "x", title: "T" }] }));
  };
  const all = await Promise.all(["rad", "radi", "radio"].map((q) => search("musicbrainz", q, {})));
  assert.equal(all.at(-1).results.length, 1);
  assert.ok(!asked.some((host) => host.includes("wiki")), asked.join());
});

test("inbox: a podcast followed in two apps is one row, with both apps' details", async () => {
  const root = await tmp();
  const config = normalize(starter("jekyll"), root);
  const collection = config.collections.find((c) => c.id === "podcasts");
  const show = (source, title, creator, more = {}) => ({ kind: "podcasts", source, sourceId: `${source}:${title}:${creator}`, title, creator, year: "", signals: { subscribed: true }, extra: {}, groups: [], ...more });
  const put = (source, ...records) => fillInbox({ config, collection, source: { id: source }, records });
  const opml = show("opml", "Small Engines", "", { extra: { feed: "https://example.com/f" } });
  assert.equal((await put("opml", opml)).added, 1);
  const second = await put("spotify", show("spotify", "Small Engines", "Garage Hours"), show("spotify", "Other", "Someone"));
  assert.deepEqual([second.added, second.waiting], [1, 1]);
  // another show by that name is its own row
  assert.equal((await put("apple", show("apple", "Small Engines", "Somebody Else"))).added, 1);
  await put("opml", opml); // again: what the other app added stays
  const rows = (await listInbox(config, collection)).filter((e) => e.record.title === "Small Engines");
  assert.deepEqual(rows.map((e) => e.record.creator).sort(), ["Garage Hours", "Somebody Else"]);
  const mine = rows.find((e) => e.record.creator === "Garage Hours");
  assert.equal(mine.record.extra.feed, "https://example.com/f");
  // skipped once is skipped from the other app too
  await setState(config, collection, [mine.key], "skipped");
  assert.equal((await put("spotify", show("spotify", "Small Engines", "Garage Hours"))).skippedBefore, 1);
});

test("inbox: a show from two apps keeps both apps' plays, dates and best score, through later imports", async () => {
  const root = await tmp();
  const config = normalize(starter("jekyll"), root);
  const collection = config.collections.find((c) => c.id === "podcasts");
  const source = (id) => SOURCES.find((s) => s.id === id);
  const put = (id, rec) => fillInbox({ config, collection, source: source(id), records: [{ kind: "podcasts", source: id, title: "Small Engines", creator: "", year: "", extra: {}, groups: [], ...rec }] });
  const opml = { sourceId: "f", extra: { feed: "f" }, signals: { subscribed: false, plays: 0 }, groups: ["no longer subscribed"] };
  const spotify = { sourceId: "show:x", creator: "Garage Hours", started: "2024-02-03", signals: { minutes: 720 }, groups: ["played, not followed"] };
  await put("opml", opml);
  assert.equal((await listInbox(config, collection))[0].score, 0.3);
  const check = async () => {
    const rows = await listInbox(config, collection);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].score, 0.9);
    assert.deepEqual(rows[0].reasons, ["12 h played"]);
    assert.equal(rows[0].record.started, "2024-02-03");
    assert.equal(rows[0].record.source, "opml");
    assert.deepEqual([...rows[0].record.groups].sort(), ["no longer subscribed", "played, not followed"]);
  };
  await put("spotify", spotify);
  await check();
  await put("opml", opml);
  await check();
  await put("spotify", spotify);
  await check();
});

test("inbox: a show with no host isn't hidden by a skipped or doubtful one that shares its name", async () => {
  const root = await tmp();
  const config = normalize(starter("jekyll"), root);
  const collection = config.collections.find((c) => c.id === "podcasts");
  const put = (source, creator, feed) => fillInbox({ config, collection, source: { id: source }, records: [{ kind: "podcasts", source, sourceId: `${creator}${feed ?? ""}`, title: "Small Engines", creator, year: "", signals: {}, extra: feed ? { feed } : {}, groups: [] }] });
  await put("spotify", "Garage Hours");
  await setState(config, collection, ["spotify:Garage Hours"], "skipped");
  assert.equal((await put("opml", "", "a")).added, 1);
  // two by that name now: which one a third means can't be told
  assert.equal((await put("other", "")).added, 1);
  // and different feeds are different shows
  const again = await tmp();
  const config2 = normalize(starter("jekyll"), again);
  const c2 = config2.collections.find((c) => c.id === "podcasts");
  const feed = (source, f) => fillInbox({ config: config2, collection: c2, source: { id: source }, records: [{ kind: "podcasts", source, sourceId: f, title: "Same", creator: "", year: "", signals: {}, extra: { feed: f }, groups: [] }] });
  await feed("opml", "a");
  assert.equal((await feed("other", "b")).added, 1);
});

test("site images are never served from above the site folder", async (t) => {
  const top = await tmp();
  const root = path.join(top, "assets");
  await mkdir(path.join(root, "img"), { recursive: true });
  await mkdir(path.join(top, "Pictures"));
  await writeFile(path.join(top, "Pictures", "private.png"), "x");
  await writeFile(path.join(root, "img", "a.png"), "x");
  const config = normalize({ collections: [{ id: "b", dir: "b", images: { dir: "img", url: "/assets/img" }, fields: [{ name: "title" }, { name: "cover", type: "image" }] }] }, root);
  const { url, cookie } = await admin(t, config);
  const get = (p) => fetch(`${url}site/${p}`, { headers: { cookie } }).then((r) => r.status);
  assert.equal(await get("Pictures/private.png"), 404);
  assert.equal(await get("assets/img/a.png"), 200);
});

test("CLI: a library file that can't be read is one line, and a list-only film says why it's left out", async () => {
  const root = await tmp();
  await writeFile(path.join(root, "ownshelf.config.json"), JSON.stringify(starter("jekyll")));
  const list = path.join(root, "list.csv");
  await writeFile(list, "Letterboxd list export v7\nDate,Name,Tags,URL,Description\n2024-01-01,Favs,,https://x,\n\nPosition,Name,Year,URL,Description\n1,Some Film,2001,https://boxd.it/a,\n");
  const run = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [fileURLToPath(new URL("../bin/ownshelf.js", import.meta.url)), "import", list, "--dir", root, ...args], (err, out, errors) => resolve({ code: err?.code ?? 0, out, errors }));
  });
  const direct = await run("--direct", "--dry-run", "--no-covers");
  assert.match(direct.out, /1 skipped: only on a list, so/);
  assert.doesNotMatch(direct.out, /isn't one of your options/);
  await mkdir(path.join(root, "_data"), { recursive: true });
  await writeFile(path.join(root, "_data", "films.json"), "[{");
  const broken = await run();
  assert.equal(broken.code, 1);
  assert.match(broken.errors, /^ownshelf: films\.json isn't valid JSON[^\n]*(\n[^\n]*\))?\n$/);
});

test(".env* in .gitignore covers .env", async () => {
  const root = await tmp();
  await writeFile(path.join(root, ".env"), "A=1");
  await writeFile(path.join(root, ".gitignore"), ".env*\n");
  assert.equal(await envNotIgnored(root), false);
  await writeFile(path.join(root, ".gitignore"), ".env.local\n");
  assert.equal(await envNotIgnored(root), true);
});

test("notes preview: headings and lists need no blank line, images show, and markup stays escaped", () => {
  assert.equal(markdown("## Head\nText\n- one\n- two"), "<h4>Head</h4>\n<p>Text</p>\n<ul><li>one</li><li>two</li></ul>");
  assert.equal(markdown("1. a\n\n2. b\n   more"), "<ol><li>a</li><li>b more</li></ol>");
  assert.equal(markdown("written in\n1984. A year"), "<p>written in<br>1984. A year</p>");
  assert.equal(markdown("> quoted\n> - x\n\nafter"), "<blockquote><p>quoted</p>\n<ul><li>x</li></ul></blockquote>\n<p>after</p>");
  assert.equal(markdown("```\n# not\n\n- a <b>\n```\nend"), "<pre><code># not\n\n- a &lt;b&gt;</code></pre>\n<p>end</p>");
  assert.equal(markdown("```\nnever closed"), "<pre><code>never closed</code></pre>");
  assert.equal(markdown("![a map](/img/a_b_c.png)"), '<p><img src="/site/img/a_b_c.png" alt="a map"></p>');
  assert.equal(markdown('![x](https://e.com/a.png "t")'), '<p><img src="https://e.com/a.png" alt="x"></p>');
  assert.equal(markdown("[site](https://e.com/a_b_c) *it* **bold** `c*d*`"), '<p><a href="https://e.com/a_b_c" target="_blank" rel="noreferrer">site</a> <em>it</em> <strong>bold</strong> <code>c*d*</code></p>');
  for (const bad of ["<img src=x onerror=alert(1)>", '![" onerror="alert(1)](https://e.com/a.png)', "![x](javascript:alert(1))", "[x](javascript:alert(1))", '![x](https://e.com/"onerror="alert(1))']) {
    assert.doesNotMatch(markdown(bad), /<[^>]*"\s*onerror=|<img src=x|(src|href)="javascript/, bad);
  }
  assert.equal(markdown(""), "");
});
