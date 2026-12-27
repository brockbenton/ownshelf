import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { bookmarklet, compact } from "../src/bookmarklet.js";

const SOURCE = new URL("../ui/bookmarklets/kindle.js", import.meta.url);

/** A pretend browser window on `href`, answering fetches from `pages` (path+query → body). */
function browser(href, pages = {}) {
  const loc = new URL(href);
  const w = {
    alerts: [], fetched: [], downloads: [],
    location: { hostname: loc.hostname, protocol: loc.protocol, pathname: loc.pathname, origin: loc.origin },
    alert: (m) => w.alerts.push(m),
    setTimeout: (fn) => { queueMicrotask(fn); return 0; },
    fetch: async (url, opts) => {
      const u = new URL(url);
      const key = u.pathname + u.search;
      w.fetched.push({ key, credentials: opts?.credentials });
      if (!(key in pages)) return { ok: false, status: 404 };
      const body = pages[key];
      return { ok: true, status: 200, json: async () => body, text: async () => body };
    },
    Blob: class { constructor(parts) { this.text = parts.join(""); } },
    URL: class extends URL {
      static createObjectURL(blob) { w.lastBlob = blob; return "blob:x"; }
      static revokeObjectURL() {}
    },
    document: {
      body: { appendChild() {} },
      createElement: () => {
        const el = { setAttribute() {}, remove() {}, textContent: "" };
        el.click = () => w.downloads.push({ name: el.download, data: JSON.parse(w.lastBlob.text) });
        return el;
      },
    },
  };
  return w;
}

const run = async (win) => vm.runInNewContext(await readFile(SOURCE, "utf8"))(win);

test("bookmarklet: refuses to run anywhere but read.amazon.com's library and notebook", async () => {
  for (const href of [
    "https://example.com/kindle-library",
    "https://read.amazon.com.example.com/kindle-library",
    "https://www.amazon.com/kindle-library",
    "http://read.amazon.com/kindle-library",
    "https://read.amazon.com/",
    "https://read.amazon.com/kindle-reader",
  ]) {
    const win = browser(href);
    assert.equal(await run(win), null, href);
    assert.equal(win.fetched.length, 0, href);
    assert.equal(win.downloads.length, 0, href);
    assert.match(win.alerts[0], /only runs on read\.amazon\.com/, href);
  }
});

test("bookmarklet: on the library, pages through it and downloads ownshelf-kindle.json", async () => {
  const q = "/kindle-library/search?query=&libraryType=BOOKS&sortType=acquisition_desc&querySize=50";
  const win = browser("https://read.amazon.co.uk/kindle-library?tab=books", {
    [q]: {
      itemsList: [
        { asin: "B0A", title: "First Book", authors: ["Okafor, Lune:"], productUrl: "https://m.media-amazon.com/images/I/a.jpg", percentageRead: 100, originType: "PURCHASE", acquiredTime: Date.UTC(2024, 1, 11) },
        { asin: "B0B", title: "Borrowed", authors: ["Pell, Ada:"], percentageRead: 0, originType: "KINDLE_UNLIMITED", acquiredDate: "2025-06-01T00:00:00Z" },
      ],
      paginationToken: "next 1",
    },
    [`${q}&paginationToken=next%201`]: {
      itemsList: [
        { asin: "B0C", title: "A Sample", authors: "Hart, Jo:", percentageRead: 0, resourceType: "EBOOK_SAMPLE" },
        { asin: "PD1", title: "my-doc", authors: [], percentageRead: 0, originType: "PDOC" },
      ],
    },
  });
  const result = await run(win);
  assert.equal(result.file, "ownshelf-kindle.json");
  assert.deepEqual(win.fetched.map((f) => f.credentials), ["include", "include"]);
  const [file] = win.downloads;
  assert.equal(file.name, "ownshelf-kindle.json");
  assert.equal(file.data.ownshelf, "kindle-library");
  assert.equal(file.data.version, 1);
  assert.deepEqual(file.data.books.map((b) => [b.asin, b.authors, b.percentRead, b.acquired, b.origin]), [
    ["B0A", ["Okafor, Lune:"], 100, "2024-02-11", "purchase"],
    ["B0B", ["Pell, Ada:"], 0, "2025-06-01", "ku"],
    ["B0C", ["Hart, Jo:"], 0, "", "sample"],
    ["PD1", [], 0, "", "pdoc"],
  ]);
  assert.equal(file.data.books[0].image, "https://m.media-amazon.com/images/I/a.jpg");
});

const SIDEBAR = `<div id="kp-notebook-library">
<div id="B0A" class="a-row kp-notebook-library-each-book"><span class="a-declarative"><a href="#"><img src="https://m.media-amazon.com/images/I/a._SY160.jpg" class="kp-notebook-cover-image"><h2 class="kp-notebook-searchable">First Book &amp; More</h2><p class="kp-notebook-searchable">By: Lune Okafor</p></a></span></div>
<div id="B0B" class="a-row kp-notebook-library-each-book"><h2 class="kp-notebook-searchable">Second</h2><p>By: Ada Pell</p></div>
</div>`;

const annotation = (loc, header, highlight, note = "") => `<div class="a-row a-spacing-base"><input type="hidden" name="" value="${loc}" id="kp-annotation-location">
<span id="annotationHighlightHeader" class="a-size-small">${header}</span>
<div class="kp-notebook-highlight"><span id="highlight" class="a-size-base-plus">${highlight}</span></div>
<div class="kp-notebook-note"><span id="note" class="a-size-base-plus">${note}</span></div></div>`;

test("bookmarklet: on the notebook, walks each book's highlights, page by page, and downloads them", async () => {
  const win = browser("https://read.amazon.com/notebook", {
    "/notebook": SIDEBAR,
    "/notebook?asin=B0A&contentLimitState=&token=":
      annotation(88, "Blue highlight | Page: 7 | Location: 88", "Salt keeps what the sea would take.", "Opening line.")
      + annotation(512, "Yellow highlight | Location: 512", "It&#39;s a &quot;road&quot;<br>that remembers.")
      + `<input type="hidden" name="" class="kp-notebook-annotations-next-page-start" value="T2"><input type="hidden" class="kp-notebook-content-limit-state" value="S2">`,
    "/notebook?asin=B0A&contentLimitState=S2&token=T2":
      annotation("1,204", "Pink highlight | Location: 1,204", "Last one.")
      + `<input type="hidden" name="" class="kp-notebook-annotations-next-page-start" value="">`,
    "/notebook?asin=B0B&contentLimitState=&token=": annotation(5, "Note | Location: 5", "", "Just a note."),
  });
  const result = await run(win);
  assert.equal(result.file, "ownshelf-kindle-highlights.json");
  const [file] = win.downloads;
  assert.equal(file.name, "ownshelf-kindle-highlights.json");
  assert.equal(file.data.ownshelf, "kindle-highlights");
  const [first, second] = file.data.books;
  assert.deepEqual({ ...first, highlights: undefined }, { asin: "B0A", title: "First Book & More", author: "Lune Okafor", image: "https://m.media-amazon.com/images/I/a._SY160.jpg", highlights: undefined });
  assert.deepEqual(first.highlights, [
    { text: "Salt keeps what the sea would take.", note: "Opening line.", location: 88, page: "7", color: "blue" },
    { text: "It's a \"road\"\nthat remembers.", note: "", location: 512, page: "", color: "yellow" },
    { text: "Last one.", note: "", location: 1204, page: "", color: "pink" },
  ]);
  assert.deepEqual(second.highlights, [{ text: "", note: "Just a note.", location: 5, page: "", color: "" }]);
});

test("bookmarklet: a failed request stops with a message, downloading nothing", async () => {
  const win = browser("https://read.amazon.com/notebook", {});
  assert.equal(await run(win), null);
  assert.equal(win.downloads.length, 0);
});

test("bookmarklet: the built link is the same code, minus comments, and still guards the host", async () => {
  const link = await bookmarklet("kindle");
  assert.match(link, /^javascript:/);
  const code = decodeURIComponent(link.slice("javascript:".length));
  assert.ok(!/^\s*\/\//m.test(code), "no line comments left");
  assert.ok(code.length < 9000, `short enough for a bookmark (${code.length})`);
  const win = browser("https://example.com/");
  vm.runInNewContext(code, { window: win });
  assert.match(win.alerts[0], /only runs on read\.amazon\.com/);
  assert.equal(compact("  // a\n  a();\n\n  /** b */\n  b();"), "a();\nb();");
  await assert.rejects(bookmarklet("../etc"), /no bookmarklet/);
});
