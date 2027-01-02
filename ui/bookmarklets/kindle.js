// ownshelf's Kindle bookmarklet. The admin turns this file into a
// `javascript:` link (src/bookmarklet.js) that you drag to your bookmarks bar.
// Clicked on read.amazon.com, it reads your own library or highlights from
// the page you're signed in to, and downloads a file to import. It sends
// nothing anywhere else, and ownshelf never sees your Amazon sign-in.
//
//   read.amazon.com/kindle-library → ownshelf-kindle.json
//   read.amazon.com/notebook       → ownshelf-kindle-highlights.json
//
// Amazon documents none of the requests below; they follow what open-source
// Kindle exporters use, and were checked on read.amazon.com on 2026-12-31. If
// Amazon changes its pages, the overlay says which request failed.
//
// This file is one function expression, called with the page's window. Keep
// it that way: no imports, no line comments at the end of a code line (the
// builder drops whole-line comments only).
(win) => {
  const HOSTS = /^read\.amazon\.(com|ca|co\.uk|de|fr|it|es|nl|in|co\.jp|com\.au|com\.br|com\.mx)$/;
  const { location, document } = win;
  const say = (text) => win.alert(`ownshelf: ${text}`);
  const page = HOSTS.test(location.hostname) && location.protocol === "https:"
    ? (/^\/kindle-library/.test(location.pathname) ? "library" : /^\/notebook/.test(location.pathname) ? "notebook" : null)
    : null;
  if (!page) {
    say("this only runs on read.amazon.com. Open read.amazon.com/kindle-library for your books, or read.amazon.com/notebook for your highlights, then click it again.");
    return Promise.resolve(null);
  }

  const today = () => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-"); };
  const wait = (ms) => new Promise((done) => win.setTimeout(done, ms));

  const box = document.createElement("div");
  box.setAttribute("style", "position:fixed;z-index:2147483647;top:16px;right:16px;padding:12px 16px;border-radius:8px;background:#1c1c1a;color:#f4f4f0;font:14px/1.4 system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.3)");
  const show = (text) => { box.textContent = `ownshelf: ${text}`; };
  document.body.appendChild(box);

  const get = async (path, as) => {
    const res = await win.fetch(new win.URL(path, location.origin).href, { credentials: "include" });
    if (!res.ok) throw new Error(`read.amazon.com answered ${res.status}`);
    return as === "json" ? res.json() : res.text();
  };

  const download = (name, data) => {
    const url = win.URL.createObjectURL(new win.Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    win.setTimeout(() => win.URL.revokeObjectURL(url), 10000);
  };

  // ---- your library: the JSON the library page loads as it scrolls ----

  const day = (v) => {
    if (typeof v === "number") return new Date(v).toISOString().slice(0, 10);
    const m = String(v ?? "").match(/^\d{4}-\d{2}-\d{2}/);
    return m ? m[0] : "";
  };
  const origin = (item) => {
    const kind = `${item.originType ?? ""} ${item.resourceType ?? ""}`.toUpperCase();
    if (/PDOC|PERSONAL/.test(kind)) return "pdoc";
    if (/SAMPLE/.test(kind)) return "sample";
    if (/KINDLE_UNLIMITED|PRIME|COMICS_UNLIMITED|RENTAL|LENDING/.test(kind)) return "ku";
    return "purchase";
  };

  async function library() {
    const books = [];
    let token = "";
    for (let round = 0; round < 400; round++) {
      const q = `/kindle-library/search?query=&libraryType=BOOKS&sortType=acquisition_desc&querySize=50${token ? `&paginationToken=${encodeURIComponent(token)}` : ""}`;
      const data = await get(q, "json");
      for (const item of data.itemsList ?? []) {
        books.push({
          asin: item.asin ?? "",
          title: item.title ?? "",
          authors: Array.isArray(item.authors) ? item.authors : [item.authors].filter(Boolean),
          image: item.productUrl ?? "",
          percentRead: Number(item.percentageRead) || 0,
          acquired: day(item.acquiredDate ?? item.acquiredTime),
          origin: origin(item),
        });
      }
      show(`${books.length} books so far…`);
      token = data.paginationToken ?? "";
      if (!token || !(data.itemsList ?? []).length) break;
      await wait(250);
    }
    return { file: "ownshelf-kindle.json", data: { ownshelf: "kindle-library", version: 1, exported: today(), books } };
  }

  // ---- your highlights: the notebook's sidebar, then each book's annotations ----

  const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };
  const text = (html) => String(html ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => (e[0] === "#"
      ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
      : ENTITIES[e.toLowerCase()] ?? all))
    .trim();
  const attr = (html, name) => (html.match(new RegExp(`\\b${name}="([^"]*)"`)) ?? [])[1] ?? "";
  const byId = (html, id) => (html.match(new RegExp(`id="${id}"[^>]*>([\\s\\S]*?)</span>`)) ?? [])[1] ?? "";
  /** The value of the first <input> whose id or class is `name`. */
  const input = (html, name) => attr((html.match(new RegExp(`<input[^>]*(id|class)="([^"]*\\s)?${name}(\\s[^"]*)?"[^>]*>`)) ?? [""])[0], "value");

  /** The books in the notebook's sidebar: [{ asin, title, author, image }]. */
  function shelf(html) {
    return html.split(/(?=<div[^>]*class="[^"]*kp-notebook-library-each-book)/).slice(1).map((part) => ({
      asin: attr(part, "id"),
      title: text((part.match(/<h2[^>]*>([\s\S]*?)<\/h2>/) ?? [])[1]),
      author: text((part.match(/<p[^>]*>([\s\S]*?)<\/p>/) ?? [])[1]).replace(/^By:\s*/i, ""),
      image: attr((part.match(/<img[^>]*>/) ?? [""])[0], "src"),
    })).filter((b) => b.asin && b.title);
  }

  /** One page of a book's annotations: { highlights, token, state }. */
  function annotations(html) {
    // each annotation starts with its hidden location input, or else its header
    const at = /<input[^>]*id="kp-annotation-location"/.test(html) ? /(?=<input[^>]*id="kp-annotation-location")/ : /(?=<span[^>]*id="annotationHighlightHeader")/;
    const highlights = html.split(at).slice(1).map((part) => {
      const header = text(byId(part, "annotationHighlightHeader"));
      return {
        text: text(byId(part, "highlight")),
        note: text(byId(part, "note")),
        location: Number((header.match(/Location:?\s*([\d,]+)/i) ?? [])[1]?.replace(/,/g, "")) || Number(input(part, "kp-annotation-location")) || 0,
        page: (header.match(/Page:?\s*([^\s|]+)/i) ?? [])[1] ?? "",
        color: ((header.match(/^(\w+) highlight/i) ?? [])[1] ?? "").toLowerCase(),
      };
    }).filter((h) => h.text || h.note);
    return { highlights, token: input(html, "kp-notebook-annotations-next-page-start"), state: input(html, "kp-notebook-content-limit-state") };
  }

  async function notebook() {
    const books = shelf(await get("/notebook", "text"));
    const out = [];
    for (const [i, book] of books.entries()) {
      show(`highlights from book ${i + 1} of ${books.length}…`);
      const highlights = [];
      let token = "";
      let state = "";
      for (let round = 0; round < 200; round++) {
        const page = annotations(await get(`/notebook?asin=${encodeURIComponent(book.asin)}&contentLimitState=${encodeURIComponent(state)}&token=${encodeURIComponent(token)}`, "text"));
        highlights.push(...page.highlights);
        if (!page.token || page.token === token) break;
        token = page.token;
        state = page.state;
        await wait(250);
      }
      out.push({ ...book, highlights });
      await wait(250);
    }
    return { file: "ownshelf-kindle-highlights.json", data: { ownshelf: "kindle-highlights", version: 1, exported: today(), books: out } };
  }

  show(page === "library" ? "reading your library…" : "reading your highlights…");
  return (page === "library" ? library() : notebook()).then((result) => {
    download(result.file, result.data);
    const n = result.data.books.length;
    show(`saved ${result.file} (${n} book${n === 1 ? "" : "s"}). Drop it on the ownshelf admin to import it.`);
    win.setTimeout(() => box.remove(), 8000);
    return result;
  }, (e) => {
    show(`stopped: ${e.message}`);
    win.setTimeout(() => box.remove(), 12000);
    return null;
  });
}
