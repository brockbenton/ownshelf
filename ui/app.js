// ownshelf admin UI. No framework: state lives here, the DOM is rebuilt from it.
import { imgSrc, markdown } from "./markdown.js";

const TOKEN = document.querySelector('meta[name="ownshelf-token"]').content;
const $ = (id) => document.getElementById(id);

const state = {
  config: null,
  collection: null, // current collection config
  items: [],
  loading: false, // the items of a tab just opened haven't come yet
  loadError: "",
  edit: null, // { id, expect, values, body, image, isNew, dirty }
  view: "library", // or "inbox"
  inbox: null, // see emptyInbox()
};

// ---------- helpers ----------

const RESTARTED = "ownshelf restarted since this page opened: copy anything unsaved, then reload the page";

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      headers: { "X-Ownshelf-Token": TOKEN, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("can't reach ownshelf: check it's still running in your terminal");
  }
  const data = await res.json().catch(() => ({}));
  // each run has its own token, so a page from before a restart is turned away
  if (res.status === 403 && data.error === "bad token") throw new Error(RESTARTED);
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  // a save may have queued a publish
  if (method !== "GET" && path !== "publish" && state.config?.publish) refreshPublish();
  return data;
}

// ---------- publishing: the header says whether saves reached the site ----------

let publishTimer = null;
let publishInfo = null;

async function refreshPublish() {
  clearTimeout(publishTimer);
  try {
    publishInfo = await api("GET", "publish");
  } catch {
    publishInfo = null;
  }
  renderPublish();
  const busy = publishInfo && (publishInfo.state === "waiting" || publishInfo.state === "publishing");
  publishTimer = setTimeout(refreshPublish, busy ? 1000 : 30_000);
}

function ago(t) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const hr = Math.round(m / 60);
  return hr < 24 ? `${hr} h ago` : new Date(t).toLocaleDateString();
}

function renderPublish() {
  const el = $("publish-status");
  const p = publishInfo;
  if (!p?.mode || p.state === "off" || (p.state === "idle")) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.dataset.state = p.state;
  const verb = p.mode === "push" ? "publish" : "commit";
  let text = "", title = "", clickable = false;
  if (p.state === "waiting") {
    const s = Math.max(1, Math.ceil(((p.due ?? Date.now()) - Date.now()) / 1000));
    text = `${verb}ing in ${s}s`;
    title = `your changes go out together in ${s}s; click to ${verb} now`;
    clickable = true;
  } else if (p.state === "publishing") {
    text = `${verb}ing…`;
  } else if (p.state === "published") {
    text = `${p.message === "up to date" || p.message === "nothing to commit" ? "up to date" : p.mode === "push" ? "published" : "committed"} ${ago(p.at)}`;
    title = p.mode === "push" ? "saved, committed and pushed to your site's repository" : "saved and committed";
  } else if (p.state === "failed") {
    text = `couldn't ${verb} · retry`;
    title = `${p.message}\n\nyour changes are saved; click to try again`;
    clickable = true;
  }
  el.textContent = text;
  el.title = title;
  el.disabled = !clickable;
}

$("publish-status").addEventListener("click", async () => {
  publishInfo = { ...publishInfo, state: "publishing" };
  renderPublish();
  try {
    publishInfo = await api("POST", "publish");
  } catch (e) {
    publishInfo = { ...publishInfo, state: "failed", message: e.message, at: Date.now() };
  }
  renderPublish();
  refreshPublish();
});

/** h("div", { class: "x", onclick }, child, "text", ...) */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

/** A value as text: a list written by hand (two authors) reads "A, B". */
const words = (v) => (Array.isArray(v) ? v.join(", ") : v);

/** replaceChildren, skipping null/false (which the DOM would print as text) */
function fill(el, ...children) {
  el.replaceChildren(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
}

function art(src, title, onfail) {
  const box = h("div", { class: "art" });
  const blank = () => box.replaceChildren(h("span", { class: "blank" }, title || ""));
  if (!src) blank();
  else {
    const img = h("img", { src, alt: "", loading: "lazy" });
    img.addEventListener("error", () => { blank(); onfail?.(); });
    box.append(img);
  }
  return box;
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

function latestDate(data, fields) {
  return fields.filter((f) => f.type === "date").map((f) => String(data[f.name] ?? "")).sort().at(-1) || "";
}

const DATE = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
/** "2026-11-20" → "Nov 20, 2026" in the viewer's locale */
function stampDate(iso) {
  return /^\d{4}-\d{2}-\d{2}$/.test(iso ?? "") ? DATE.format(new Date(`${iso}T00:00:00Z`)) : "";
}

const MONTH = new Intl.DateTimeFormat(undefined, { month: "short", year: "numeric", timeZone: "UTC" });
// statuses that mean it's still going; with no status at all (podcasts), a start is a "since" too
const UNDERWAY = /reading|playing|watching|listening|progress|current/i;
const statusOf = (c) => c.fields.find((f) => f.type === "select" && /status|shelf/i.test(f.name));

/** "★★★★½" for 4.5 */
const starText = (n) => "★".repeat(Math.floor(n)) + (n % 1 >= 0.5 ? "½" : "");

/**
 * The card's stamp: its latest date, and its rating. One that's only been
 * started says so, by month, which leaves room for the stars: "since Jan
 * 2026" while it's going, "from Jan 2026" once it's done with no end date.
 */
function stamp(data, c) {
  const status = data[statusOf(c)?.name];
  const begun = !status || UNDERWAY.test(status) ? "since " : "from ";
  let when = "";
  let whole = "";
  let latest = "";
  for (const f of c.fields) {
    const date = String(data[f.name] ?? "");
    if (f.type !== "date" || !date || date <= latest) continue;
    latest = date;
    // one that isn't a whole date ("2026-11") shows as it's written
    const day = stampDate(latest) || latest;
    const started = /start|since/i.test(`${f.name} ${f.label}`);
    when = started ? begun + (stampDate(latest) ? MONTH.format(new Date(`${latest}T00:00:00Z`)) : latest) : day;
    whole = started ? `started ${day}` : "";
  }
  const ratingField = c.fields.find((f) => f.type === "rating");
  const rating = ratingField ? Math.max(0, Math.min(ratingField.max ?? 5, Number(data[ratingField.name]) || 0)) : 0;
  if (!when && !rating) return null;
  return h("span", { class: "stamp" },
    h("span", { class: "when", title: whole || null }, when),
    rating ? h("span", { class: "rated", "aria-label": `${rating} of ${ratingField.max ?? 5}` }, starText(rating)) : null);
}

// ---------- collections + grid ----------

async function boot() {
  state.config = await api("GET", "config");
  $("version").textContent = state.config.version ? `v${state.config.version}` : "";
  $("site").textContent = state.config.site;
  if (state.config.publish) refreshPublish();
  const tabs = $("tabs");
  for (const c of state.config.collections) {
    tabs.append(h("a", { href: `#${c.id}`, "data-id": c.id }, c.label.toLowerCase()));
  }
  const [wanted, view] = location.hash.slice(1).split("/");
  if (state.config.collections.some((c) => c.id === wanted)) select(wanted, view);
  else select(state.config.collections[0].id);
}

/** #books is the library, #books/inbox its inbox. */
const route = (id, view) => `#${id}${view === "inbox" ? "/inbox" : ""}`;

async function select(id, view = "library") {
  state.collection = state.config.collections.find((c) => c.id === id);
  state.view = view === "inbox" ? "inbox" : "library";
  state.inbox = emptyInbox();
  if (location.hash !== route(id, state.view)) history.replaceState(null, "", route(id, state.view));
  for (const b of $("tabs").children) {
    if (b.dataset.id === id) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  $("page-title").textContent = state.collection.label.toLowerCase();
  const about = aboutLine(state.collection);
  $("page-about").textContent = about;
  $("page-about").hidden = !about;
  document.title = `${state.collection.label.toLowerCase()} · ownshelf`;
  $("filter").value = "";
  const aspect = state.collection.aspect || "2 / 3";
  const [w, tall] = aspect.split("/").map(Number);
  document.documentElement.style.setProperty("--art", aspect);
  $("grid").classList.toggle("wide-art", w > tall);
  // the last tab's cards would open in this one's editor: clear them now, not when the new ones come
  state.items = [];
  state.loading = true;
  state.loadError = "";
  renderGrid();
  renderCatalogNote();
  renderViews();
  if (state.view === "inbox") renderInbox();
  await Promise.all([loadItems(), loadInbox()]);
}

let loadSeq = 0;

async function loadItems() {
  const c = state.collection;
  const seq = ++loadSeq;
  let items = [];
  let error = "";
  try {
    items = await api("GET", `${c.id}/items`);
  } catch (err) {
    error = err.message;
  }
  if (seq !== loadSeq) return; // the user switched tabs meanwhile
  state.items = items; // renderGrid sorts them
  state.loading = false;
  state.loadError = error;
  renderGrid();
}

// ---------- sorting ----------

// the same choices on every tab, and one choice for all of them (per view);
// "rating" only shows where the collection has a rating field
const SORTS = {
  library: [["newest", "newest first"], ["oldest", "oldest first"], ["title", "A–Z"], ["rating", "highest rated"]],
  inbox: [["suggested", "suggested"], ["title", "A–Z"]],
};
const viewName = () => (state.view === "inbox" ? "inbox" : "library");
const ratingField = (c) => c.fields.find((f) => f.type === "rating")?.name;
const sortOptions = () => SORTS[viewName()].filter(([k]) => k !== "rating" || ratingField(state.collection));
const sortKey = () => `ownshelf-sort:${viewName()}`;

/**
 * The chosen order for this view, remembered in the browser and shared by
 * every tab. A tab without that choice (rating, on channels) shows its first,
 * and the choice stays for the others.
 */
function sortChoice() {
  let saved = null;
  try { saved = localStorage.getItem(sortKey()); } catch { /* storage off: the default */ }
  return sortOptions().some(([k]) => k === saved) ? saved : sortOptions()[0][0];
}

function renderSort() {
  fill($("sort"), ...sortOptions().map(([k, label]) => h("option", { value: k }, label)));
  $("sort").value = sortChoice();
}

// "The Expanse" sorts under E, and "Episode 10" after "Episode 9"; invisible
// characters (a channel named only a zero-width space) don't count, and a
// title that's nothing goes last
const titleKey = (s) => String(s ?? "").replace(/[\u200B-\u200D\u2060\uFEFF]/g, "").trim().replace(/^(the|a|an)\s+/i, "");
const byTitle = (get) => (a, b) => {
  const [x, y] = [titleKey(get(a)), titleKey(get(b))];
  return (!x - !y) || x.localeCompare(y, undefined, { numeric: true, sensitivity: "base" });
};

/**
 * The library's items in the chosen order. Ties (the same day, or no date, as
 * with channels from a Takeout, which has none) go A–Z; undated ones go last
 * whichever way the dates run.
 */
function sortItems(items, c) {
  const title = byTitle((it) => it.data[c.titleField] ?? it.id);
  const byDate = (dir) => (a, b) => {
    const [x, y] = [latestDate(a.data, c.fields), latestDate(b.data, c.fields)];
    return (!x - !y) || dir * x.localeCompare(y) || title(a, b);
  };
  switch (sortChoice()) {
    case "oldest": return [...items].sort(byDate(1));
    case "title": return [...items].sort(title);
    case "rating": {
      const r = ratingField(c);
      return [...items].sort((a, b) => (Number(b.data[r]) || 0) - (Number(a.data[r]) || 0) || byDate(-1)(a, b));
    }
    default: return [...items].sort(byDate(-1));
  }
}

// ---------- filtering ----------

// "cafe" finds "Café"; case and accents don't count
const fold = (s) => String(s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Does the title, or another text (creator, site), match what's typed? At the
 * start of a word, so "a" finds "Academy of Ideas" and "You Suck At Cooking",
 * not every name with an a in it. From three letters a title also matches
 * inside a word ("tube" finds "Techtube"), but the others don't, or "tube"
 * would find every channel on YouTube.
 */
function matcher(typed) {
  const q = fold(typed.trim());
  if (!q) return () => true;
  const start = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRe(q)}`, "u");
  return (title, ...others) => {
    const t = fold(title);
    return start.test(t) || (q.length >= 3 && t.includes(q)) || others.some((o) => start.test(fold(o)));
  };
}

function renderGrid() {
  const c = state.collection;
  if (state.loading) return $("grid").replaceChildren();
  if (state.loadError) {
    const stale = state.loadError === RESTARTED;
    return fill($("grid"), h("li", { class: "empty" }, h("b", {}, `couldn't open ${c.label.toLowerCase()}`), state.loadError, ". ",
      h("button", { type: "button", class: "link-btn inline", onclick: stale ? () => location.reload() : loadItems }, stale ? "reload" : "try again")));
  }
  const q = $("filter").value.trim().toLowerCase();
  const match = matcher(q);
  const shown = sortItems(state.items.filter((it) =>
    match(it.data[c.titleField], c.subtitleField && words(it.data[c.subtitleField]))), c);
  const empty = q
    ? h("li", { class: "empty" }, h("b", {}, "nothing matches"), `nothing in ${c.label.toLowerCase()} matches “${q}”`)
    : fresh().length
      ? h("li", { class: "empty" }, h("b", {}, "nothing kept yet"),
        `${fresh().length.toLocaleString()} from your import are waiting. `,
        h("button", { type: "button", class: "link-btn inline", onclick: () => setView("inbox") }, "open the inbox"))
      : h("li", { class: "empty" }, h("b", {}, "nothing here yet"),
        h("button", { type: "button", class: "link-btn inline", onclick: openSearch }, "add your first one"), ", or ",
        h("button", { type: "button", class: "link-btn inline", onclick: openImport }, "import"), " what you have elsewhere");
  fill($("grid"),
    ...(shown.length ? shown.map((it) => h("li", {},
      h("button", { class: "card", type: "button", onclick: () => openEditor(it) },
        art(imgSrc(c.imageField && it.data[c.imageField]), it.data[c.titleField]),
        h("span", { class: "t" }, it.data[c.titleField] ?? it.id),
        c.subtitleField && it.data[c.subtitleField] ? h("span", { class: "s" }, words(it.data[c.subtitleField])) : null,
        stamp(it.data, c),
      ))) : [empty]),
  );
}

// ---------- add: catalog search ----------

let searchTimer, searchSeq = 0;

// what each catalog can search by
const SEARCH_BY = { openlibrary: "title, author or both…", musicbrainz: "album, artist or both…" };
/** What the line under the search box says before there's anything to report. */
const searchHint = ({ catalog: k }) => k.hint ?? (k.name === "steam" ? null : k.note) ?? k.about ?? "";

function openSearch() {
  const c = state.collection;
  if (!c.catalog) return openEditor(null, null); // nothing to search: straight to the form
  clearTimeout(searchTimer);
  searchSeq++; // an answer still on its way belongs to the last time this was open
  $("search-title").textContent = `add to ${c.label.toLowerCase()}`;
  $("search").value = "";
  $("results").replaceChildren();
  $("source").textContent = searchHint(c);
  // catalogs that take a link (YouTube, oEmbed) say so in the box
  $("search").placeholder = c.catalog.hint ? "https://…" : SEARCH_BY[c.catalog.name] ?? "title…";
  $("search-dialog").showModal();
  $("search").focus();
}

async function runSearch() {
  const c = state.collection;
  const q = $("search").value.trim();
  const seq = ++searchSeq;
  if (!q) {
    $("source").textContent = searchHint(c);
    return $("results").replaceChildren();
  }
  const { label } = c.catalog;
  $("source").textContent = c.catalog.hint ? `reading ${label}…` : `searching ${label}…`;
  try {
    const { results, corrected, tooShort, hint } = await api("GET", `${c.id}/search?q=${encodeURIComponent(q)}`);
    if (seq !== searchSeq) return; // a newer search is on its way
    if (hint) {
      $("source").textContent = hint;
      return $("results").replaceChildren();
    }
    if (tooShort) {
      $("source").textContent = `keep typing: ${label} needs ${tooShort} letters`;
      return $("results").replaceChildren();
    }
    // a misspelling that found nothing gets searched as Wikipedia would spell it
    $("source").textContent = corrected ? `${results.length} from ${label} for “${corrected}”, nothing for “${q}”` : `${results.length} from ${label}`;
    $("results").replaceChildren(...results.map((r) => h("li", {},
      h("button", { class: "result", type: "button", onclick: () => { $("search-dialog").close(); openEditor(null, r); } },
        h("span", { class: "thumb" }, r.image || r.thumb ? (() => {
          const img = h("img", { src: r.image || r.thumb, alt: "", loading: "lazy" });
          img.addEventListener("error", () => { if (r.thumb && img.src !== r.thumb) img.src = r.thumb; else img.remove(); }, { once: false });
          return img;
        })() : null),
        h("span", {},
          h("div", { class: "t" }, r.title),
          h("div", { class: "s" }, r.creator ? h("span", {}, r.creator) : null, r.year ? h("span", { class: "year" }, r.year) : null),
        ),
      ))));
    if (!results.length) $("results").append(h("li", { class: "empty" }, h("b", {}, `nothing found for “${q}”`), "try fewer words, or add it by hand"));
  } catch (e) {
    if (seq !== searchSeq) return;
    $("source").textContent = e.message;
    $("results").replaceChildren(); // the last search's, which these no longer are
  }
}

/** In the add dialog: ↓ and ↑ move through the results, and enter in the box searches now. */
function searchKey(ev) {
  const found = [...$("results").querySelectorAll(".result")];
  const at = found.indexOf(document.activeElement);
  if (ev.key === "Enter" && ev.target === $("search") && !ev.isComposing) {
    clearTimeout(searchTimer);
    runSearch();
  } else if (ev.key === "ArrowDown" && found.length) {
    ev.preventDefault();
    found[Math.min(at + 1, found.length - 1)].focus();
  } else if (ev.key === "ArrowUp" && at >= 0) {
    ev.preventDefault();
    (found[at - 1] ?? $("search")).focus();
  }
}

// ---------- editor ----------

function openEditor(item, result) {
  const c = state.collection;
  const isNew = !item;
  const values = {};
  for (const f of c.fields) {
    if (!isNew) values[f.name] = item.data[f.name];
    else if (result && f.from && result[f.from] !== undefined && result[f.from] !== "") values[f.name] = f.type === "image" ? undefined : result[f.from];
    else if (f.default === "today") values[f.name] = today();
    else if (f.default !== undefined) values[f.name] = f.default;
  }
  if (isNew) startDates(c, values, {});
  // a catalog cover is downloaded into the site when you save
  const fromImage = result && c.fields.find((f) => f.type === "image" && f.from);
  state.edit = {
    id: item?.id,
    // what was loaded: a save sends only what's different, so edits made to the file meanwhile stay
    loaded: { values: structuredClone(values), body: item?.body ?? "" },
    expect: item ? String(item.data[c.titleField] ?? "") : undefined,
    values,
    body: item?.body ?? "",
    image: fromImage && result[fromImage.from] ? { source: result[fromImage.from] } : null,
    isNew,
    dirty: false,
    catalogId: result?.id,
  };
  $("edit-title").textContent = isNew ? `new ${c.kind === "tv" ? "show" : singular(c.label)}` : item.data[c.titleField] ?? item.id;
  $("delete").hidden = isNew;
  $("status").textContent = "";
  $("status").className = "status";
  renderImage();
  renderFields();
  renderNotes();
  disarmDelete();
  $("save").disabled = false;
  $("edit-dialog").showModal();
  // the dialog is reused, so start each item at its top, not where the last one
  // was left (after showModal: a closed dialog ignores scrollTop)
  document.querySelector(".editor-scroll").scrollTop = 0;
  // only start typing in the title when there's no title yet (adding by hand);
  // otherwise focus the dialog, so a stray key doesn't edit anything
  const title = $("editor-fields").querySelector(".field.title input");
  if (title && !title.value) title.focus();
  else $("edit-dialog").focus();
  if (isNew && result && c.catalog?.name === "openlibrary") preferBetterCover(state.edit);
}

/** Catalog covers are often small; swap in the top match from the picker's sources. */
async function preferBetterCover(e) {
  try {
    const [best] = await coverCandidates(e);
    // only if the user hasn't picked something else meanwhile
    if (best && best.source !== "open library" && state.edit === e && !e.pickedCover) {
      e.image = { source: best.image };
      e.coverNote = `cover from ${best.source}`;
      renderImage();
    }
  } catch {
    // keep the catalog's cover
  }
}

function coverCandidates(e) {
  const c = state.collection;
  const byFrom = (from) => words(e.values[c.fields.find((f) => f.from === from)?.name]) ?? "";
  const params = new URLSearchParams({
    title: e.values[c.titleField] ?? "",
    creator: byFrom("creator"),
    year: byFrom("year"),
    id: e.catalogId ?? byFrom("id") ?? "",
    // channels and featured links find their art from their link
    url: byFrom("url"),
  });
  return api("GET", `${c.id}/covers?${params}`);
}

async function openCoverPicker() {
  const e = state.edit;
  const list = $("covers");
  list.replaceChildren();
  $("cover-status").textContent = "looking for covers…";
  $("cover-dialog").showModal();
  let options;
  try {
    options = await coverCandidates(e);
  } catch (err) {
    $("cover-status").textContent = err.message;
    return;
  }
  if (state.edit !== e) return;
  // Some candidates turn out to be broken or blank and get dropped as they
  // load, so the count follows what's actually shown.
  const recount = () => {
    const n = list.children.length;
    $("cover-status").textContent = n ? `${n} found` : "no covers found. try upload or url.";
  };
  const drop = (li) => { li.remove(); recount(); };
  const current = e.image?.source;
  fill(list, options.map((o) => {
    const size = h("span", {}, "");
    const thumb = art(o.thumb || o.image, "", () => drop(li));
    const btn = h("button", {
      type: "button", class: "cover-option", "aria-pressed": String(current === o.image),
      onclick: () => {
        e.image = { source: o.image };
        e.pickedCover = true;
        e.coverNote = `cover from ${o.source}`;
        touch();
        renderImage();
        $("cover-dialog").close();
      },
    }, thumb, h("span", { class: "meta" }, h("b", {}, o.source), " ", size, h("br"), o.label || ""));
    const li = h("li", {}, btn);
    // measure the full image so tiny covers are obvious
    const probe = new Image();
    probe.onload = () => {
      if (probe.naturalWidth < 60) return drop(li); // placeholder pixel
      size.textContent = `${probe.naturalWidth}×${probe.naturalHeight}`;
      if (probe.naturalWidth < 400) size.className = "small";
    };
    probe.onerror = () => drop(li);
    probe.src = o.image;
    return li;
  }));
  recount();
}

// shelves for what you haven't started; the server's list (src/sources/score.js)
const WANTED = /^(backlog|to-?read|want-?to-?read|watchlist|to-?watch|wishlist|want-?to-?play|plan-?to-?play|unplayed)$/i;

/** A new item's dates default to today, but one you only want to read hasn't been started. Ones you've set (`touched`) stay. */
function startDates(c, values, touched) {
  const wanted = WANTED.test(String(values[statusOf(c)?.name] ?? "").trim().replace(/\s+/g, "-"));
  for (const f of c.fields) if (f.type === "date" && f.default === "today" && !touched[f.name] && [undefined, today()].includes(values[f.name])) {
    values[f.name] = wanted ? undefined : today();
  }
}

const singular = (label) => label.toLowerCase().replace(/s$/, "");
const touch = () => { if (state.edit) state.edit.dirty = true; };

function renderImage() {
  const c = state.collection;
  const box = $("editor-image");
  if (!c.imageField) return box.replaceChildren();
  const e = state.edit;
  const src = e.image?.source ?? imgSrc(e.values[c.imageField]);
  // only what the server takes: an iPhone's HEIC photo would fail on save
  const file = h("input", { type: "file", accept: "image/jpeg,image/png,image/webp,image/gif,image/avif", hidden: true });
  file.addEventListener("change", () => {
    const f = file.files[0];
    if (!f) return;
    if (f.size > MAX_COVER) { e.coverNote = "that image is over 15 MB"; return renderImage(); }
    const reader = new FileReader();
    reader.onload = () => { e.image = { source: reader.result }; e.pickedCover = true; e.coverNote = "uploaded"; touch(); renderImage(); };
    reader.readAsDataURL(f);
  });
  const urlInput = h("input", { type: "url", placeholder: "paste image url", hidden: true });
  const useUrl = () => {
    if (urlInput.value.trim()) { e.image = { source: urlInput.value.trim() }; e.pickedCover = true; e.coverNote = ""; touch(); renderImage(); }
  };
  urlInput.addEventListener("change", useUrl);
  // enter shows the cover, rather than saving and closing before you've seen it
  urlInput.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); useUrl(); } });
  fill(box,
    art(src, e.values[c.titleField], () => {
      // the catalog had no usable image; don't try to download it on save
      if (!e.image || e.image.source.startsWith("data:")) return;
      e.image = null;
      // one you chose yourself: say so, and show what will be saved instead
      if (e.pickedCover) { e.coverNote = "that image didn't load. it needs to be an https link to the image itself"; renderImage(); }
    }),
    h("div", { class: "row" },
      c.catalog ? h("button", { type: "button", class: "ghost", onclick: openCoverPicker }, "covers") : null,
      h("button", { type: "button", class: "ghost", onclick: () => file.click() }, "upload"),
      h("button", { type: "button", class: "ghost", onclick: () => { urlInput.hidden = false; urlInput.focus(); } }, "url"),
      src ? h("button", { type: "button", class: "ghost", onclick: () => { e.image = null; e.values[c.imageField] = ""; touch(); renderImage(); } }, "remove") : null,
    ),
    e.coverNote ? h("span", { class: "cover-note" }, e.coverNote) : null,
    urlInput,
    file,
  );
}

function renderFields() {
  const c = state.collection;
  const e = state.edit;
  const touched = {};
  const dates = {}; // each date field's way to show a new value
  const set = (name) => (v) => {
    e.values[name] = v;
    touched[name] = true;
    touch();
    if (!e.isNew || name !== statusOf(c)?.name) return;
    startDates(c, e.values, touched);
    for (const [date, show] of Object.entries(dates)) show(e.values[date]);
  };
  $("editor-fields").replaceChildren(...c.fields
    .filter((f) => f.type !== "image" && f.type !== "hidden")
    .map((f) => {
      const full = ["textarea", "checklist", "url"].includes(f.type) || f.name === c.titleField;
      const label = h("span", { class: "label" }, f.label);
      const cls = ["field", full && "full", f.name === c.titleField && "title"].filter(Boolean).join(" ");
      // stars and checklists are several controls, so a <label> would click the first one
      return h(["checklist", "rating"].includes(f.type) ? "div" : "label", { class: cls }, label, input(f, e.values[f.name], set(f.name), label, (show) => { dates[f.name] = show; }));
    }));
}

/** A small "clear" link in a field's label row; returns a function that shows or hides it. */
function clearLink(label, onclear) {
  const btn = h("button", { type: "button", class: "link-btn", onclick: (ev) => { ev.preventDefault(); onclear(); } }, "clear");
  label.append(btn);
  return (show) => { btn.hidden = !show; };
}

/** `onshow` (dates) is given a function that puts a new value in the field. */
function input(f, value, set, label, onshow) {
  switch (f.type) {
    case "textarea": {
      const el = h("textarea", { rows: 3 });
      el.value = value ?? "";
      el.addEventListener("input", () => set(el.value));
      return el;
    }
    case "select": {
      // keep a value the file already has even if it isn't one of the options
      const extra = value && !f.options.includes(value) ? [value] : [];
      const el = h("select", {}, h("option", { value: "" }, `no ${(f.label || f.name).toLowerCase()}`), ...[...f.options, ...extra].map((o) => h("option", { value: o }, optionName(o))));
      el.value = value ?? "";
      el.addEventListener("change", () => set(el.value));
      return el;
    }
    case "rating": return stars(f.max ?? 5, Number(value) || 0, set, label);
    case "checklist": return checklist(Array.isArray(value) ? value.map((x) => (x && typeof x === "object" ? { ...x, name: String(x.name ?? "") } : { name: String(x ?? ""), done: false })) : [], set);
    case "url": {
      // a link the item came from, with a way to open it
      const el = h("input", { type: "url", spellcheck: "false" });
      el.value = value ?? "";
      const open = h("a", { class: "field-open", target: "_blank", rel: "noopener noreferrer" }, "open ↗");
      label.append(open);
      const show = () => { const ok = /^https?:\/\/\S+$/.test(el.value.trim()); open.hidden = !ok; if (ok) open.href = el.value.trim(); };
      show();
      el.addEventListener("input", () => { set(el.value); show(); });
      return el;
    }
    case "date": {
      // a native date input is fiddly to empty, so its label gets a clear link
      const el = h("input", { type: "date" });
      el.value = value ?? "";
      // a date input can't hold "2026-11", so that shows as it's written until it's cleared
      const partial = value && !el.value ? h("span", { class: "date-as-written", title: "clear it to pick a full date" }, String(value)) : null;
      el.hidden = Boolean(partial);
      const show = clearLink(label, () => { partial?.remove(); el.hidden = false; el.value = ""; set(""); show(false); });
      show(Boolean(el.value || partial));
      el.addEventListener("input", () => { set(el.value); show(Boolean(el.value)); });
      onshow?.((v) => { el.value = v ?? ""; show(Boolean(el.value)); });
      return partial ? h("span", { class: "date-field" }, partial, el) : el;
    }
    default: {
      const el = h("input", { type: f.type === "number" ? "number" : "text" });
      el.value = words(value) ?? "";
      el.addEventListener("input", () => set(el.value));
      return el;
    }
  }
}

function stars(max, value, set, label) {
  const wrap = h("div", { class: "stars", role: "radiogroup" });
  const show = clearLink(label, () => { value = 0; set(""); draw(); });
  const draw = () => {
    fill(wrap, ...Array.from({ length: max }, (_, i) => h("button", {
      type: "button", role: "radio", "aria-checked": String(i + 1 === value), class: i + 1 <= value ? "on" : i + 0.5 <= value ? "on half-star" : "", "aria-label": `${i + 1} of ${max}`,
      // drawn again, so the keyboard's place goes back on the star just pressed
      onclick: () => { value = i + 1; set(value); draw(); wrap.children[i].focus(); },
    }, "★")));
    show(value > 0);
  };
  draw();
  return wrap;
}

// Long checklists (a game's achievements can run to hundreds) fold up and
// get a search box; short ones show every row.
const LONG_LIST = 12;
const LIST_PAGE = 100;

function checklist(items, set) {
  const wrap = h("div", { class: "checklist" });
  const list = h("div", { class: "checklist-list" });
  let open = items.length <= LONG_LIST;
  let shown = LIST_PAGE;
  let query = "";
  let found = null; // how many match the search, while there is one

  // only for long lists: progress, a search box, and show all / hide list
  const summary = h("span", { class: "checklist-sum" });
  const bar = h("span", { class: "checklist-bar" }, h("span", {}));
  const find = h("input", { type: "search", class: "checklist-find", placeholder: "find a milestone…", "aria-label": "find a milestone" });
  find.addEventListener("input", () => { query = find.value.trim().toLowerCase(); shown = LIST_PAGE; draw(); });
  find.addEventListener("keydown", (e) => { if (e.key === "Enter") e.preventDefault(); }); // searching, not saving
  // both labels sit in one cell, so the button keeps the width of the longer one and the bar beside it never jumps
  const showAll = h("span", {}, `show all ${items.length.toLocaleString()}`);
  const hide = h("span", {}, "hide list");
  const toggle = h("button", { type: "button", class: "ghost checklist-toggle", onclick: () => { open = !open; shown = LIST_PAGE; draw(); } }, showAll, hide);
  const head = h("div", { class: "checklist-head" }, h("span", { class: "checklist-progress" }, summary, bar), find, toggle);

  /** Move item `from` to `to` and redraw, keeping focus on the moved row's handle when asked. */
  const reorder = (from, to, focus) => {
    if (to === from || to < 0 || to >= items.length) return;
    items.splice(to, 0, ...items.splice(from, 1));
    set(items);
    draw();
    if (focus) list.querySelectorAll(".checklist-grip")[to]?.focus();
  };

  // drag a row by its handle: the row follows the pointer and the others slide out of its way
  function drag(e, grip) {
    if (e.button !== 0) return;
    e.preventDefault();
    const rows = [...list.querySelectorAll(".check")];
    const el = grip.closest(".check");
    const from = rows.indexOf(el);
    const step = rows.length > 1 ? rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top : el.offsetHeight;
    const scroller = (() => { for (let n = list.parentElement; n; n = n.parentElement) if (n.scrollHeight > n.clientHeight && ["auto", "scroll"].includes(getComputedStyle(n).overflowY)) return n; return null; })();
    const listTop = () => list.getBoundingClientRect().top;
    const start = e.clientY - listTop();
    let y = e.clientY, to = from, raf = 0;
    el.classList.add("checklist-dragging");
    list.classList.add("checklist-sorting");
    grip.setPointerCapture(e.pointerId);
    const place = () => {
      const dy = Math.max(-from * step, Math.min((rows.length - 1 - from) * step, y - listTop() - start));
      el.style.transform = `translateY(${dy}px)`;
      to = Math.max(0, Math.min(rows.length - 1, from + Math.round(dy / step)));
      rows.forEach((r, i) => {
        if (r === el) return;
        const shift = from < to && i > from && i <= to ? -step : from > to && i < from && i >= to ? step : 0;
        r.style.transform = shift ? `translateY(${shift}px)` : "";
      });
    };
    // near the top or bottom of the editor, scroll it so a row can travel past what's on screen
    const edge = () => {
      if (!scroller) return;
      const box = scroller.getBoundingClientRect();
      const by = y < box.top + 48 ? -12 : y > box.bottom - 48 ? 12 : 0;
      if (by) { scroller.scrollTop += by; place(); }
      raf = requestAnimationFrame(edge);
    };
    raf = requestAnimationFrame(edge);
    const moveTo = (ev) => { y = ev.clientY; place(); };
    const end = (ev) => {
      cancelAnimationFrame(raf);
      grip.removeEventListener("pointermove", moveTo);
      grip.removeEventListener("pointerup", end);
      grip.removeEventListener("pointercancel", end);
      list.classList.remove("checklist-sorting");
      rows.forEach((r) => { r.style.transform = ""; });
      el.classList.remove("checklist-dragging");
      if (ev.type === "pointerup") reorder(from, to, true);
    };
    grip.addEventListener("pointermove", moveTo);
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
  }

  // while searching, the neighbouring rows may be hidden: moving would jump past what you can see, so it's not offered
  const grip = (it, i, searching) => {
    const b = h("button", {
      type: "button", class: `ghost checklist-grip${searching ? " checklist-still" : ""}`, disabled: searching || items.length < 2,
      title: "drag to move", "aria-label": `move ${it.name || "milestone"}: drag, or press the up and down arrow keys`,
    }, h("span", { "aria-hidden": "true" }));
    b.addEventListener("pointerdown", (e) => drag(e, b));
    b.addEventListener("keydown", (e) => {
      const by = { ArrowUp: -1, ArrowDown: 1 }[e.key];
      if (!by) return;
      e.preventDefault();
      reorder(i, i + by, true);
    });
    return b;
  };

  const row = (it, i, searching) => {
    const name = h("input", { type: "text", value: it.name, "aria-label": `milestone ${i + 1}` });
    name.addEventListener("input", () => { it.name = name.value; set(items); });
    // Enter would submit the editor and close it: here it confirms the name and moves to "+ add milestone", so Enter again adds the next
    name.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); add.focus(); } });
    const done = h("input", { type: "checkbox", "aria-label": `done: ${it.name}` });
    done.checked = Boolean(it.done);
    done.addEventListener("change", () => { it.done = done.checked; set(items); counts(); });
    return h("div", { class: "check" },
      grip(it, i, searching), done, name,
      h("button", { type: "button", class: "ghost", title: "remove", "aria-label": `remove ${it.name || "milestone"}`, onclick: () => { items.splice(i, 1); set(items); draw(); } }, "×"),
    );
  };

  const add = h("button", { type: "button", class: "ghost", onclick: () => {
    items.push({ name: "", done: false });
    set(items);
    // the new row is at the end: show the whole list, without the search
    open = true; query = ""; find.value = ""; shown = Math.max(LIST_PAGE, items.length);
    draw();
    list.querySelectorAll('input[type="text"]').item(list.querySelectorAll('input[type="text"]').length - 1)?.focus();
  } }, "+ add milestone");
  const tally = h("span", { class: "handle" });
  const foot = h("div", { class: "check" }, add, tally);

  /** The done counts, without redrawing the rows (so ticking keeps your place). */
  function counts() {
    const done = items.filter((x) => x.done).length;
    // the short list's tally, when the head (which has its own) isn't showing
    tally.textContent = items.length && !long() && !query ? `${done} / ${items.length} done` : "";
    summary.textContent = `${done.toLocaleString()} of ${items.length.toLocaleString()} done${found === null ? "" : ` · ${found.toLocaleString()} found`}`;
    bar.firstChild.style.width = `${items.length ? (done / items.length) * 100 : 0}%`;
  }
  const long = () => items.length > LONG_LIST;

  // built once: putting the search box back on every redraw would take the cursor out of it after each letter
  wrap.append(head, list, foot);

  function draw() {
    // a list that's no longer long (a row removed) opens, so nothing stays folded away with no way to show it
    if (!long()) open = true;
    const searching = Boolean(query);
    const matches = items.map((it, i) => [it, i]).filter(([it]) => !searching || it.name.toLowerCase().includes(query));
    const visible = open || searching ? matches.slice(0, shown) : [];
    const rest = (open || searching ? matches.length : 0) - visible.length;
    fill(list,
      ...visible.map(([it, i]) => row(it, i, searching)),
      searching && !matches.length ? h("p", { class: "checklist-none" }, `no milestone matches “${find.value.trim()}”`) : null,
      rest > 0 ? h("button", { type: "button", class: "link-btn checklist-more", onclick: () => { shown += LIST_PAGE; draw(); } },
        rest > LIST_PAGE ? `show ${LIST_PAGE} more (${rest.toLocaleString()} left)` : `show the last ${rest.toLocaleString()}`) : null);
    showAll.textContent = `show all ${items.length.toLocaleString()}`;
    showAll.style.visibility = open ? "hidden" : "";
    hide.style.visibility = open ? "" : "hidden";
    toggle.setAttribute("aria-expanded", String(open));
    toggle.style.visibility = searching ? "hidden" : ""; // keeps its space, so the bar doesn't stretch while searching
    found = searching ? matches.length : null;
    counts();
    head.hidden = !long() && !searching; // kept while searching, so the search can still be cleared
  }
  draw();
  return wrap;
}

function renderNotes() {
  const c = state.collection;
  const box = $("editor-notes");
  if (!c.body) return box.replaceChildren();
  const e = state.edit;
  const ta = h("textarea", { id: "notes", placeholder: "write in markdown: *italic*, **bold**, [links](https://…), - lists" });
  ta.value = e.body;
  ta.addEventListener("input", () => { e.body = ta.value; touch(); });
  const preview = h("div", { class: "preview", hidden: true });
  const write = h("button", { type: "button", "aria-pressed": "true" }, "write");
  const read = h("button", { type: "button", "aria-pressed": "false" }, "preview");
  const show = (previewing) => {
    if (previewing) preview.innerHTML = markdown(e.body) || '<p class="nothing">nothing written yet</p>';
    ta.hidden = previewing;
    preview.hidden = !previewing;
    write.setAttribute("aria-pressed", String(!previewing));
    read.setAttribute("aria-pressed", String(previewing));
  };
  write.addEventListener("click", () => { show(false); ta.focus(); });
  read.addEventListener("click", () => show(true));
  box.replaceChildren(
    h("div", { class: "notes-head" }, h("label", { class: "label", for: "notes" }, c.body), h("div", { class: "toggle" }, write, read)),
    ta, preview,
  );
}

/**
 * What an edit changed, and what those fields held when it was opened
 * (`base`), so the server can tell if the file has changed since.
 */
function changes(c, e) {
  const same = (a, b) => JSON.stringify(a ?? "") === JSON.stringify(b ?? "");
  const { loaded } = e;
  const values = {};
  const base = { values: {} };
  for (const f of c.fields) {
    const swapped = f.name === c.imageField && e.image; // the server fills in the new cover's address
    if (!swapped && same(e.values[f.name], loaded.values[f.name])) continue;
    if (!swapped) values[f.name] = e.values[f.name] ?? "";
    base.values[f.name] = loaded.values[f.name] ?? null;
  }
  const out = { values, image: e.image, expect: e.expect, base };
  if (c.body && e.body !== loaded.body) Object.assign(out, { body: e.body, base: { ...base, body: loaded.body } });
  return out;
}

async function save(ev) {
  ev?.preventDefault();
  const c = state.collection;
  const e = state.edit;
  if (e.saving) return; // ⌘S twice would add it twice
  if (!String(e.values[c.titleField] ?? "").trim()) return status(`${c.titleField} is required`, true);
  e.saving = true;
  $("save").disabled = true;
  status(e.image ? "saving (fetching image)…" : "saving…");
  const payload = e.isNew ? { values: e.values, image: e.image, ...(c.body && { body: e.body }) } : changes(c, e);
  try {
    if (e.isNew) await api("POST", `${c.id}/items`, payload);
    else await api("PUT", `${c.id}/items/${encodeURIComponent(e.id)}`, payload);
    e.dirty = false;
    if (state.edit === e) $("edit-dialog").close(); // unless it was closed, and another opened, meanwhile
    if (state.collection === c) await loadItems();
  } catch (err) {
    if (state.edit === e) status(err.message, true);
    // the file may have changed since this page read it: opening the item again shows it as it is now
    if (!e.isNew && state.collection === c) loadItems();
  } finally {
    e.saving = false;
    if (state.edit === e) $("save").disabled = false;
  }
}

// Delete asks twice in place: the first click arms the button for a few
// seconds ("delete for good?"), the second deletes.
let deleteTimer = null;

function disarmDelete() {
  clearTimeout(deleteTimer);
  deleteTimer = null;
  $("delete").textContent = "delete";
  $("delete").classList.remove("armed");
}

async function remove() {
  const c = state.collection;
  const e = state.edit;
  if (!deleteTimer) {
    $("delete").textContent = "delete for good?";
    $("delete").classList.add("armed");
    deleteTimer = setTimeout(disarmDelete, 4000);
    return;
  }
  disarmDelete();
  try {
    await api("DELETE", `${c.id}/items/${encodeURIComponent(e.id)}?expect=${encodeURIComponent(e.expect ?? "")}`);
    e.dirty = false;
    $("edit-dialog").close();
    await loadItems();
  } catch (err) {
    status(err.message, true);
  }
}

function status(text, error = false) {
  $("status").textContent = text;
  $("status").className = `status${error ? " error" : ""}`;
}

async function closeEditor() {
  if (state.edit?.dirty) {
    const sure = await ask({ text: "discard your changes?", note: "what you've changed here won't be saved.", ok: "discard", cancel: "keep editing", danger: true });
    if (!sure) return;
  }
  state.edit.dirty = false;
  $("edit-dialog").close();
}

/**
 * A small in-app dialog, in place of the browser's confirm() and prompt().
 * Resolves true (or the typed text, with `input`) when confirmed, and null
 * when cancelled, by button, esc or a click outside.
 */
function ask({ text, note = "", input = null, value = "", ok = "ok", cancel = "cancel", danger = false }) {
  const d = $("ask-dialog");
  $("ask-text").textContent = text;
  $("ask-note").textContent = note;
  $("ask-note").hidden = !note;
  $("ask-input").hidden = input === null;
  $("ask-input").placeholder = input ?? "";
  $("ask-input").value = value;
  $("ask-ok").textContent = ok;
  $("ask-ok").className = danger ? "primary danger-fill" : "primary";
  $("ask-cancel").textContent = cancel;
  return new Promise((resolve) => {
    const done = (answer) => {
      $("ask-form").onsubmit = $("ask-cancel").onclick = d.oncancel = d.onclick = null;
      d.close();
      resolve(answer);
    };
    $("ask-form").onsubmit = (ev) => {
      ev.preventDefault();
      if (input === null) return done(true);
      const typed = $("ask-input").value.trim();
      if (typed) done(typed);
      else $("ask-input").focus();
    };
    $("ask-cancel").onclick = () => done(null);
    d.oncancel = (ev) => { ev.preventDefault(); done(null); }; // esc
    d.onclick = (ev) => { if (ev.target === d) done(null); }; // outside
    d.showModal();
    // a destructive choice starts on the safe button, so enter doesn't throw anything away
    (input !== null ? $("ask-input") : danger ? $("ask-cancel") : $("ask-ok")).focus();
  });
}

// ---------- inbox: what an import found, to keep or skip ----------

const LINE = 0.5; // a score at or above this is suggested, and starts ticked
const CHUNK = 150; // rows rendered at a time, so a 5,000-entry inbox doesn't freeze

function emptyInbox() {
  // picks: key -> { field: value } for statuses that don't fit; errors: key -> message
  // group: the category shown ({ source, name }, SKIPPED), or null for everything
  // action: a button next to the message ({ label, run }), like undo
  // defaults: key -> the picks we filled in, so a reload can tell them from yours
  return { entries: [], selected: new Set(), picks: new Map(), defaults: new Map(), errors: new Map(), busy: false, message: "", error: false, action: null, group: null };
}

let inboxSeq = 0;

async function loadInbox() {
  const c = state.collection;
  const seq = ++inboxSeq;
  let entries;
  try {
    entries = await api("GET", `${c.id}/inbox`);
  } catch (err) {
    if (seq === inboxSeq && !state.loadError) inboxMessage(err.message, true);
    return;
  }
  if (seq !== inboxSeq || c !== state.collection) return;
  const ib = state.inbox;
  const known = new Set(ib.entries.map((e) => e.key));
  const now = new Set(entries.map((e) => e.key));
  for (const e of entries) {
    // only entries we haven't shown yet get the default tick
    if (!known.has(e.key) && e.state === "new" && e.score >= LINE && !e.blocked) ib.selected.add(e.key);
    if (!ib.picks.has(e.key) && e.picks?.length) {
      const fits = Object.fromEntries(e.picks.map((p) => [p.field, p.fit]));
      ib.picks.set(e.key, { ...fits });
      ib.defaults.set(e.key, fits);
    }
    // a field that no longer needs a pick (its shelf was just added) drops
    // the empty or default pick it had, so the book keeps its own shelf
    const chosen = ib.picks.get(e.key);
    if (!chosen) continue;
    const defaults = ib.defaults.get(e.key) ?? {};
    for (const [field, value] of Object.entries(chosen)) {
      if (e.picks?.some((p) => p.field === field)) continue;
      if (value === "" || value === defaults[field]) delete chosen[field];
    }
    if (!Object.keys(chosen).length) ib.picks.delete(e.key);
  }
  for (const k of ib.selected) if (!now.has(k)) ib.selected.delete(k);
  ib.entries = entries;
  renderViews();
  if (state.view === "inbox") renderInbox();
  else if (!state.items.length) renderGrid(); // its empty message points at the inbox
}

const fresh = () => state.inbox.entries.filter((e) => e.state === "new");
const skippedEntries = () => state.inbox.entries.filter((e) => e.state === "skipped");
const needsPick = (e) => (e.picks ?? []).some((p) => !state.inbox.picks.get(e.key)?.[p.field]);

const sourceOf = (e) => e.record.source ?? e.key.split(":")[0];
const SKIPPED = { skipped: true }; // the sidebar's "skipped" category
const NEEDS_PICK = { needsPick: true }; // the ticked rows that still need a shelf, from the note's "show them"
const viewingSkipped = () => state.inbox.group === SKIPPED;
const inGroup = (e, g) => (g === SKIPPED ? e.state === "skipped"
  : g === NEEDS_PICK ? e.state === "new" && state.inbox.selected.has(e.key) && needsPick(e)
  : e.state === "new" && (!g || (sourceOf(e) === g.source && (e.record.groups ?? []).includes(g.name))));

/** Entries shown: in the chosen category (or skipped), and matching the filter text. */
function filterMatch() {
  const q = $("filter").value.trim().toLowerCase();
  const g = state.inbox.group;
  const match = matcher(q);
  return (e) => inGroup(e, g) && match(e.record.title, e.record.creator);
}

/**
 * The categories sidebar: everything, then each source's categories. A
 * source's own (read, watchlist…) come first in its order, then the rest
 * (your shelves, your lists) by name.
 */
function renderGroups() {
  const ib = state.inbox;
  const waiting = fresh();
  const bySource = new Map();
  for (const e of waiting) {
    const id = sourceOf(e);
    if (!bySource.has(id)) bySource.set(id, new Map());
    const counts = bySource.get(id);
    for (const g of e.record.groups ?? []) counts.set(g, (counts.get(g) ?? 0) + 1);
  }
  const item = (label, n, group) => {
    const on = group === SKIPPED ? viewingSkipped() : group ? ib.group?.source === group.source && ib.group?.name === group.name : !ib.group;
    return h("button", {
      type: "button", class: "group", "aria-current": on ? "true" : null,
      onclick: () => { ib.group = group; renderInbox(); },
    }, h("span", { class: "name" }, label), h("span", { class: "n" }, n.toLocaleString()));
  };
  const sections = [...bySource].filter(([, counts]) => counts.size).map(([id, counts]) => {
    const src = state.config.sources.find((x) => x.id === id) ?? { label: id, groups: [], more: "" };
    const own = src.groups.filter((g) => counts.has(g));
    const rest = [...counts.keys()].filter((g) => !src.groups.includes(g)).sort((a, b) => a.localeCompare(b));
    return h("div", { class: "group-set" },
      h("span", { class: "group-head" }, `from ${src.label}`),
      own.map((g) => item(g, counts.get(g), { source: id, name: g })),
      rest.length && own.length && src.more ? h("span", { class: "group-sub" }, src.more) : null,
      rest.map((g) => item(g, counts.get(g), { source: id, name: g })));
  });
  const skipped = skippedEntries().length;
  // a category that emptied out (everything in it kept or skipped) falls back to everything
  const gone = viewingSkipped() ? !skipped
    : ib.group === NEEDS_PICK ? !fresh().some((e) => inGroup(e, NEEDS_PICK))
    : ib.group && !bySource.get(ib.group.source)?.has(ib.group.name);
  if (gone) ib.group = null;
  fill($("inbox-groups"), item("everything", waiting.length, null), sections,
    skipped ? h("div", { class: "group-set skipped-set" }, item("skipped", skipped, SKIPPED)) : null);
  $("inbox-groups").hidden = !sections.length && !skipped;
}

/** The library/inbox switch, with how many wait in the inbox. */
function renderViews() {
  const n = fresh().length;
  const inbox = state.view === "inbox";
  // always there, so the inbox (and how to fill it) is one click away even when it's empty
  $("views").hidden = false;
  $("inbox-count").textContent = n ? `(${n.toLocaleString()})` : "";
  for (const b of $("views").children) b.setAttribute("aria-pressed", String(b.dataset.view === state.view));
  $("grid").hidden = inbox;
  $("inbox-view").hidden = !inbox;
  // an empty inbox has nothing to filter or sort: renderInbox hides these again
  for (const id of ["filter-field", "sort-field"]) $(id).hidden = false;
  $("catalog-note").hidden = inbox || !state.collection.catalog?.note;
  $("filter").placeholder = inbox ? "filter the inbox…" : "filter by title…";
  $("filter").setAttribute("aria-label", inbox ? "filter the inbox" : "filter by title");
  renderSort();
}

function setView(view) {
  state.view = view === "inbox" ? "inbox" : "library";
  const hash = route(state.collection.id, state.view);
  if (location.hash !== hash) history.pushState(null, "", hash);
  $("filter").value = "";
  renderViews();
  if (state.view === "inbox") renderInbox();
  else renderGrid();
}

let rowObserver;

// ----- covers for rows, found as they scroll into view -----
// Exports like Goodreads' carry no covers, so the server asks the catalog
// (and remembers the answer). A few at a time, only for rows you can see.

const coverWanted = new Set();
const coverBrokenKeys = new Set(); // rows whose export cover didn't load: the server looks past it
let coverObserver = null;
let coverCrew = { for: null, workers: 0 }; // who's fetching, for which collection

function wantCover(el, key) {
  coverObserver ??= new IntersectionObserver((seen) => {
    for (const x of seen) {
      if (!x.isIntersecting) continue;
      coverObserver.unobserve(x.target);
      coverWanted.add(x.target.dataset.key);
    }
    loadCovers();
  }, { rootMargin: "300px" });
  el.dataset.key = key;
  coverObserver.observe(el);
}

/** An export's cover link that doesn't load (moved, or never there): find one in the catalog instead. */
function coverBroken(e) {
  if (e.imageBroken) return;
  e.imageBroken = true;
  e.cover = undefined;
  coverBrokenKeys.add(e.key);
  coverWanted.add(e.key);
  loadCovers();
}

function resetCovers() {
  coverObserver?.disconnect();
  coverObserver = null;
  coverWanted.clear();
}

// two small requests at a time, so covers appear as they're found
function loadCovers() {
  // another tab's requests still running don't hold this one's up
  if (coverCrew.for !== state.collection) coverCrew = { for: state.collection, workers: 0 };
  while (coverCrew.workers < 2 && coverWanted.size) coverWorker(coverCrew);
}

async function coverWorker(crew) {
  crew.workers++;
  const c = crew.for;
  try {
    while (coverWanted.size && c === state.collection) {
      const keys = [...coverWanted].slice(0, 4);
      for (const k of keys) coverWanted.delete(k);
      const broken = keys.filter((k) => coverBrokenKeys.has(k));
      for (const k of broken) coverBrokenKeys.delete(k);
      const got = await api("POST", `${c.id}/inbox/covers`, { keys, broken });
      if (c !== state.collection) break;
      for (const [key, thumb] of Object.entries(got)) {
        const e = state.inbox.entries.find((x) => x.key === key);
        if (e) e.cover = thumb ? { thumb } : null;
        const old = thumb && $("inbox-list").querySelector(`li[data-key="${CSS.escape(key)}"] .art`);
        if (old) old.replaceWith(art(thumb, ""));
      }
    }
  } catch {
    // no covers is fine; the blank tiles stay
  } finally {
    crew.workers--;
  }
}

function renderInbox() {
  const ib = state.inbox;
  resetCovers();
  renderGroups();
  const match = filterMatch();
  // rows in order, with a marker where the not-yet-watched (or read…) ones start
  const rows = [];
  const az = sortChoice() === "title";
  // A–Z has no "not watched yet" line: that marks a place in the suggested order
  let lined = viewingSkipped() || az;
  const matching = ib.entries.filter(match);
  const title = byTitle((e) => e.record.title);
  // suggested: best first, then newest, then A–Z, as the server orders it (covers warm in that order)
  const when = (r) => r.finished || r.watched || r.listened || r.started || "";
  matching.sort(az ? title : (a, b) => b.score - a.score || when(b.record).localeCompare(when(a.record)) || title(a, b));
  for (const e of matching) {
    if (!lined && e.score < LINE) {
      // "not listened to yet" only when it's true of every row below; low scores have other reasons too
      rows.push(matching.some((x) => x.score < LINE && begun(x.record)) ? "line-low" : "line");
      lined = true;
    }
    rows.push(e);
  }

  const list = $("inbox-list");
  rowObserver?.disconnect();
  // nothing waiting at all: no select or keep buttons, just the how-to
  const empty = !ib.entries.length && !$("filter").value.trim() && !ib.group;
  document.querySelector(".inbox-bar").hidden = empty;
  for (const id of ["filter-field", "sort-field"]) $(id).hidden = empty;
  if (!rows.length) {
    const c = state.collection.label.toLowerCase();
    fill(list, $("filter").value.trim() || ib.group
      ? h("li", { class: "empty" }, h("b", {}, "nothing matches"), ib.group ? "nothing else waiting in this category" : "try fewer letters")
      : h("li", { class: "empty" },
        h("b", {}, `the ${c} inbox is empty`),
        "pick where it's from. what it finds waits here, sorted into its shelves and lists, for you to keep or skip.",
        sourceTiles(state.collection)));
    updateInboxBar();
    return;
  }
  // render a chunk, and the next one when the end comes near
  const sentinel = h("li", { class: "more", "aria-hidden": "true" });
  list.replaceChildren(sentinel);
  let shown = 0;
  const more = () => {
    const part = rows.slice(shown, shown + CHUNK);
    shown += part.length;
    sentinel.before(...part.map(inboxRow));
    if (shown >= rows.length) {
      rowObserver.disconnect();
      sentinel.remove();
    }
  };
  rowObserver = new IntersectionObserver((seen) => { if (seen.some((x) => x.isIntersecting)) more(); }, { rootMargin: "800px" });
  more();
  if (sentinel.isConnected) rowObserver.observe(sentinel);
  updateInboxBar();
}

// what's under the line: no rating, review, like or finish, only a watchlist or a list
const NOT_YET = { books: "not read yet", films: "not watched yet", tv: "not watched yet", albums: "not listened to yet", podcasts: "not listened to yet", games: "not played yet" };
const notYet = () => NOT_YET[state.collection.kind] ?? "not finished yet";

/** Any sign you've read, watched, played or listened to it. (A start date alone isn't: Apple's is the date added.) */
const begun = (r) => {
  const s = r.signals ?? {};
  return Boolean(r.finished || r.watched || r.listened || r.rating || s.watched || s.liked || s.plays > 0 || s.minutes > 0 || s.scrobbles > 0 || s.playtimeHours > 0);
};

function inboxRow(e) {
  if (e === "line") return h("li", { class: "line", role: "separator" }, h("span", {}, notYet()));
  if (e === "line-low") return h("li", { class: "line", role: "separator" }, h("span", {}, "less likely to keep"));
  const ib = state.inbox;
  const r = e.record;
  const skipped = e.state === "skipped";
  const box = h("input", { type: "checkbox", "aria-label": `keep ${r.title}`, disabled: skipped || Boolean(e.blocked) });
  box.checked = !skipped && ib.selected.has(e.key);
  box.addEventListener("change", () => {
    if (box.checked) ib.selected.add(e.key);
    else ib.selected.delete(e.key);
    updateInboxBar();
  });
  const sub = [r.creator, r.year].filter(Boolean).join(" · ");
  const why = e.blocked ? `${e.blocked.reason}. ${e.blocked.hint}` : (e.reasons ?? []).join(" · ");
  const error = ib.errors.get(e.key);

  const chosen = ib.picks.get(e.key) ?? {};
  const picks = skipped || e.blocked ? [] : (e.picks ?? []).map((p) => {
    const sel = pickMenu(p, { "aria-label": `${p.field} for ${r.title}`, title: p.value ? `${optionName(p.value)} in the export` : `the export doesn't say` });
    sel.value = chosen[p.field] ?? "";
    sel.classList.toggle("unset", !sel.value);
    sel.addEventListener("change", async () => {
      const value = await pickValue(p, sel);
      if (value === null) { sel.value = chosen[p.field] ?? ""; return; } // cancelled: what was picked stands
      chosen[p.field] = value;
      ib.picks.set(e.key, chosen);
      sel.classList.toggle("unset", !sel.value);
      updateInboxBar();
    });
    return sel;
  });
  // the shelf it's going on, when it already fits one, so it can be changed
  if (!skipped && !e.blocked && e.shelf) {
    const p = { field: e.shelf.field, value: e.shelf.value, options: e.shelf.options };
    const sel = pickMenu(p, { class: "quiet", "aria-label": `${p.field} for ${r.title}` }, []);
    sel.firstChild.remove(); // no "choose a shelf…": it has one
    sel.value = chosen[p.field] ?? p.value;
    sel.addEventListener("change", async () => {
      const value = await pickValue(p, sel);
      if (value === null) { sel.value = chosen[p.field] ?? p.value; return; }
      chosen[p.field] = value;
      ib.picks.set(e.key, chosen);
    });
    picks.push(sel);
  }

  // achievements can fill the milestones checklist, when ticked (off by default)
  if (!skipped && e.milestones) {
    const { field, count } = e.milestones;
    const tick = h("input", { type: "checkbox", "aria-label": `add ${count} achievements as ${field} for ${r.title}` });
    tick.checked = chosen[field] === "achievements";
    tick.addEventListener("change", () => {
      if (tick.checked) chosen[field] = "achievements";
      else delete chosen[field];
      if (Object.keys(chosen).length) ib.picks.set(e.key, chosen);
      else ib.picks.delete(e.key);
    });
    picks.unshift(h("label", { class: "milestone-pick", title: `add its ${count} achievements as ${field}, ticked where you've earned them` },
      tick, `${count} achievements as ${field}`));
  }

  // the export's own cover, unless it failed to load once: then the catalog's
  const own = e.imageBroken ? "" : r.image;
  const thumb = art(own || e.cover?.thumb || "", "", own ? () => coverBroken(e) : undefined);
  if (!own && e.cover === undefined) wantCover(thumb, e.key);
  return h("li", { class: `entry${skipped ? " skipped" : ""}${e.blocked ? " blocked" : ""}`, "data-key": e.key },
    h("label", { class: "entry-main" },
      box,
      thumb,
      h("span", { class: "who" },
        h("span", { class: "t" }, r.title),
        sub ? h("span", { class: "s" }, sub) : null,
        why ? h("span", { class: "why" }, why) : null,
        error ? h("span", { class: "why error" }, error) : null,
      ),
    ),
    picks.length ? h("span", { class: "picks" }, picks) : null,
    skipped ? h("button", { type: "button", class: "ghost", onclick: () => setInboxState([e.key], "unskip") }, "unskip") : null,
  );
}

/** What skip would hide: everything shown that isn't ticked. */
const unselectedShown = () => fresh().filter(filterMatch()).filter((e) => !state.inbox.selected.has(e.key));

function updateInboxBar() {
  const ib = state.inbox;
  const skippedView = viewingSkipped();
  const chosen = fresh().filter((e) => ib.selected.has(e.key));
  const unpicked = chosen.filter(needsPick);
  const rest = unselectedShown().length;
  const n = (x) => x.toLocaleString();
  for (const id of ["select-all", "select-none", "skip-rest", "keep"]) $(id).hidden = skippedView;
  $("unskip-all").hidden = !skippedView;
  $("unskip-all").textContent = `unskip all (${n(ib.entries.filter(filterMatch()).length)})`;
  $("keep").textContent = `keep selected (${n(chosen.length)})`;
  $("keep").disabled = ib.busy || !chosen.length || unpicked.length > 0;
  $("skip-rest").textContent = `skip unselected (${n(rest)})`;
  $("skip-rest").disabled = ib.busy || !rest;
  // greyed out when pressing them would change nothing (an empty inbox, say)
  const shown = fresh().filter(filterMatch()).filter((e) => !e.blocked);
  $("select-all").disabled = ib.busy || shown.every((e) => ib.selected.has(e.key));
  $("select-none").disabled = ib.busy || !shown.some((e) => ib.selected.has(e.key));
  $("unskip-all").disabled = ib.busy || !ib.entries.some(filterMatch());

  // the note under the bar: a message (maybe with undo), or the one shelf picker for many
  const pick = !ib.busy && !skippedView && unpicked[0]?.picks.find((p) => !ib.picks.get(unpicked[0].key)?.[p.field]);
  const field = pick?.field;
  // the export's own shelves for them ("to-read"…) become "add" items in the menu
  const values = [...new Set(unpicked.flatMap((e) => e.picks.filter((p) => p.field === field).map((p) => p.value)))];
  const text = pick ? `${n(unpicked.length)} selected need${unpicked.length === 1 ? "s" : ""} a ${field}` : ib.message;
  $("inbox-status").textContent = text;
  $("inbox-status").className = `status${ib.error && !pick ? " error" : ""}`;
  const showing = ib.group === NEEDS_PICK;
  const action = pick
    ? { label: showing ? "show everything" : "show them", run: () => { ib.group = showing ? null : NEEDS_PICK; renderInbox(); } }
    : ib.action;
  fill($("inbox-action"),
    action ? h("button", { type: "button", class: "link-btn", onclick: action.run }, action.label) : null,
    !pick && text && !ib.busy ? h("button", { type: "button", class: "close-note", "aria-label": "close", onclick: () => inboxMessage("") }, "×") : null);
  $("inbox-note").hidden = !text;
  // one picker for all of them, so a whole category can go on one shelf
  fill($("bulk-pick"), pick ? (() => {
    // "no status" only when it's fine for every one of them
    const blankOk = unpicked.every((e) => e.picks.every((p) => p.field !== field || p.blankOk !== false));
    const sel = pickMenu({ ...pick, blankOk }, { class: "unset", "aria-label": `${field} for the ${unpicked.length} selected without one` }, values);
    sel.addEventListener("change", async () => {
      // adding the export's own shelf fixes just the books on it, when the inbox reloads
      const ownShelf = sel.value.startsWith(ADD_IT);
      const value = await pickValue(pick, sel);
      if (!value || ownShelf) return;
      for (const e of unpicked) {
        if (!e.picks.some((p) => p.field === field)) continue;
        ib.picks.set(e.key, { ...(ib.picks.get(e.key) ?? {}), [field]: value });
      }
      renderInbox();
    });
    return sel;
  })() : null);
}

const ADD_IT = "\u0001add", ADD_NEW = "\u0001new"; // menu items that add a shelf
const NO_VALUE = "\u0001none"; // the "no status" item: kept with the field left blank (sent as null)

/** shelf → shelves, status → statuses, list → lists */
const plural = (w) => (/f$/.test(w) ? w.slice(0, -1) + "ves" : /(s|x|ch|sh)$/.test(w) ? w + "es" : w + "s");

/** How an option reads in the admin: "want to read" for "to-read", spaces for dashes. */
const OPTION_NAMES = { "to-read": "want to read" };
function optionName(v) {
  if (OPTION_NAMES[v]) return OPTION_NAMES[v];
  for (const s of state.config.sources ?? []) if (s.names?.[v]) return s.names[v];
  return String(v).replace(/-/g, " ");
}

/**
 * A menu of the field's options, plus "new shelf: want to read" for each of
 * the export's own words, and "new shelf…", which add an option to the
 * collection.
 */
function pickMenu(p, attrs, values = [p.value]) {
  const options = state.collection.fields.find((f) => f.name === p.field)?.options ?? p.options;
  return h("select", attrs,
    h("option", { value: "" }, `choose a ${p.field}…`),
    options.map((o) => h("option", { value: o }, optionName(o))),
    // not for a watchlist record: with no status, the site would show it as seen
    p.blankOk === false ? null : h("option", { value: NO_VALUE }, `no ${p.field}`),
    h("hr"),
    values.filter((v) => v && !options.includes(v)).map((v) => h("option", { value: ADD_IT + v }, `new ${p.field}: ${optionName(v)}`)),
    h("option", { value: ADD_NEW }, `new ${p.field}, named…`));
}

/**
 * The value a pick menu chose. For the add items, adds the option to the
 * collection first (saved in ownshelf.config.json), so it's there from now
 * on. null when nothing was chosen.
 */
async function pickValue(p, sel) {
  if (!sel.value.startsWith(ADD_IT) && sel.value !== ADD_NEW) return sel.value;
  const own = sel.value.startsWith(ADD_IT) ? sel.value.slice(ADD_IT.length) : null;
  sel.value = "";
  const name = own ?? await ask({
    text: `new ${p.field}`,
    note: `it's added to your ${state.collection.label.toLowerCase()} for good, like the others.`,
    input: `name the ${p.field}`,
    ok: `add ${p.field}`,
  });
  if (!name) return null;
  const c = state.collection;
  try {
    const r = await api("POST", `${c.id}/fields/${encodeURIComponent(p.field)}/options`, { option: name });
    const field = c.fields.find((f) => f.name === p.field);
    if (field) field.options = r.options;
    inboxMessage(`added ${optionName(r.option)} to your ${plural(p.field)}`);
    // books whose export value is that shelf now fit as they are
    loadInbox();
    return r.option;
  } catch (err) {
    inboxMessage(err.message, true);
    return null;
  }
}

// Messages close with ×, and on their own after a while, unless they're
// errors or progress. One with undo stays longer.
let messageTimer = null;

function inboxMessage(text, error = false, action = null) {
  clearTimeout(messageTimer);
  state.inbox.message = text;
  state.inbox.error = error;
  state.inbox.action = action;
  if (text && !error && !state.inbox.busy) messageTimer = setTimeout(() => inboxMessage(""), action ? 12000 : 5000);
  updateInboxBar();
}

/** Tick (or untick) everything shown: the chosen category, filtered. */
function selectShown(on) {
  const ib = state.inbox;
  for (const e of fresh().filter(filterMatch())) {
    if (e.blocked) continue;
    if (on) ib.selected.add(e.key);
    else ib.selected.delete(e.key);
  }
  renderInbox();
}

/** Skip what's shown and not ticked. No confirm: the message offers undo, and "skipped" in the sidebar has them all. */
async function skipRest() {
  const rest = unselectedShown().map((e) => e.key);
  if (!rest.length) return;
  if (await setInboxState(rest, "skip")) {
    inboxMessage(`skipped ${rest.length.toLocaleString()}. they're under skipped. importing again won't bring them back.`, false,
      { label: "undo", run: () => setInboxState(rest, "unskip") });
  }
}

async function unskipAll() {
  const keys = state.inbox.entries.filter(filterMatch()).map((e) => e.key);
  if (keys.length) await setInboxState(keys, "unskip");
}

async function setInboxState(keys, action) {
  const c = state.collection;
  const ib = state.inbox;
  try {
    await api("POST", `${c.id}/inbox/${action}`, { keys });
  } catch (err) {
    inboxMessage(err.message, true);
    return false;
  }
  if (c !== state.collection) return false;
  const wanted = new Set(keys);
  for (const e of ib.entries) {
    if (!wanted.has(e.key)) continue;
    e.state = action === "skip" ? "skipped" : "new";
    ib.selected.delete(e.key);
  }
  // keep the server's order: new first, then by score
  ib.entries.sort((a, b) => (a.state === "new" ? 0 : 1) - (b.state === "new" ? 0 : 1) || b.score - a.score);
  inboxMessage(`${action === "skip" ? "skipped" : "brought back"} ${keys.length.toLocaleString()}`);
  renderViews();
  renderInbox();
  return true;
}

async function keepSelected() {
  const c = state.collection;
  const ib = state.inbox;
  const keys = fresh().filter((e) => ib.selected.has(e.key)).map((e) => e.key);
  if (!keys.length || ib.busy || $("keep").disabled) return;
  ib.busy = true;
  ib.errors.clear();
  let kept = 0;
  const STEP = 4; // small batches, so progress shows while covers download
  try {
    for (let i = 0; i < keys.length && ib === state.inbox; i += STEP) {
      inboxMessage(`keeping ${keys.length.toLocaleString()}… ${i ? `${i.toLocaleString()} done` : ""}`.trim());
      const part = keys.slice(i, i + STEP);
      const sent = (picks) => Object.fromEntries(Object.entries(picks).map(([f, v]) => [f, v === NO_VALUE ? null : v]));
      const overrides = Object.fromEntries(part.filter((k) => ib.picks.has(k)).map((k) => [k, sent(ib.picks.get(k))]));
      const results = await api("POST", `${c.id}/inbox/keep`, { keys: part, overrides });
      const ok = new Set(results.filter((r) => r.ok).map((r) => r.key));
      for (const r of results) if (!r.ok) ib.errors.set(r.key, r.error);
      kept += ok.size;
      ib.entries = ib.entries.filter((e) => !ok.has(e.key));
      for (const k of ok) ib.selected.delete(k);
      if (ib === state.inbox) renderInbox(); // kept rows leave as each batch lands
    }
    const failed = ib.errors.size;
    ib.busy = false;
    if (ib !== state.inbox) return; // another tab now: what's left is still in the inbox
    inboxMessage(failed ? `kept ${kept.toLocaleString()}; ${failed} couldn't be kept (see below)` : `kept ${kept.toLocaleString()}`, failed > 0);
  } catch (err) {
    ib.busy = false;
    if (ib !== state.inbox) return;
    inboxMessage(`kept ${kept.toLocaleString()}, then: ${err.message}`, true);
  }
  renderViews();
  renderInbox();
  await Promise.all([loadItems(), loadInbox()]);
}

/** j/k move between rows, x toggles, enter keeps. True when the key was ours. */
function inboxKey(ev) {
  const boxes = [...$("inbox-list").querySelectorAll('.entry-main input[type="checkbox"]:not(:disabled)')];
  const at = boxes.indexOf(document.activeElement);
  if (ev.key === "j" || ev.key === "k") {
    ev.preventDefault();
    // from anywhere in a row (its achievements tick), not only its own box
    const row = boxes.indexOf(document.activeElement.closest(".entry")?.querySelector('.entry-main input[type="checkbox"]'));
    const next = boxes[Math.max(0, Math.min(boxes.length - 1, row < 0 ? 0 : row + (ev.key === "j" ? 1 : -1)))];
    next?.focus();
    next?.closest("li").scrollIntoView({ block: "nearest" });
    return true;
  }
  if (ev.key === "x" && at >= 0) {
    ev.preventDefault();
    boxes[at].click();
    return true;
  }
  const onRowOrPage = at >= 0 || document.activeElement === document.body;
  if (ev.key === "Enter" && onRowOrPage) {
    ev.preventDefault();
    keepSelected();
    return true;
  }
  return false;
}

// ---------- a catalog that needs a key ----------

const KEY_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 8.7-8.7M16 6l3 3M14 8l2 2"/></svg>';
const OUT_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 5h5v5M19 5l-8 8M17 14v5H5V7h5"/></svg>';

/** A key's name that copies `NAME=` for .env when clicked. */
function keyChip(key) {
  return h("button", {
    type: "button", class: "key-chip", title: `copy ${key}=`,
    onclick: async (ev) => {
      const b = ev.currentTarget;
      try {
        await navigator.clipboard.writeText(`${key}=`);
        b.classList.add("copied");
        setTimeout(() => b.classList.remove("copied"), 1200);
      } catch {
        // no clipboard (not a secure page): the name is right there to type
      }
    },
  }, key);
}

/** What's missing for this collection's search, as a callout: what, which keys (click to copy), and where to get them. */
function renderCatalogNote() {
  const box = $("catalog-note");
  const { note, setup } = state.collection.catalog ?? {};
  if (!setup) {
    // a catalog without setup details still gets its sentence
    fill(box, note ? h("div", { class: "callout-text" }, h("p", {}, note)) : null);
    return;
  }
  const icon = h("span", { class: "callout-icon" });
  icon.innerHTML = KEY_ICON;
  const keys = setup.keys.flatMap((k, i) => (i ? [" and ", keyChip(k)] : [keyChip(k)]));
  const [before, after = ""] = setup.body.split("{keys}");
  const link = h("a", { class: "callout-action", href: setup.link.href, target: "_blank", rel: "noopener" }, setup.link.label);
  link.insertAdjacentHTML("beforeend", OUT_ICON);
  fill(box, icon,
    h("div", { class: "callout-text" },
      h("b", {}, setup.title),
      h("p", {}, before, ...(setup.body.includes("{keys}") ? keys : []), after)),
    link);
}

// ---------- import: drop an export, or fetch an account ----------

/**
 * What the admin can take: files, and accounts that need only keys (Steam).
 * Accounts that need a username (ListenBrainz) are command-line only: `ownshelf import <name> --user …`.
 */
const fileSources = () => state.config.sources.filter((s) => !s.account || s.admin);

/** "a, b or c" */
const orList = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} or ${xs.at(-1)}`);

/**
 * The line under a collection's name: what adding searches (or takes), and
 * the exports made for it. The catch-all CSV fits everything, so it's left out.
 */
function aboutLine(collection) {
  const from = [...new Set(fileSources().filter((s) => collection.kind && s.kinds.includes(collection.kind)).map((s) => s.short))];
  return [collection.catalog?.about, from.length && `import from ${orList(from)}`].filter(Boolean).join(" · ");
}

/** File sources that fit a collection: ones that yield its kind, and the catch-all CSV. All of them without one. */
const sourcesFor = (collection) => fileSources().filter((s) =>
  !collection || !collection.kind || !s.kinds.length || s.kinds.includes(collection.kind));

/**
 * Where an import can come from, as a grid of tiles that each open the file
 * picker. Only the sources that fit `collection`, with a link to show the rest.
 */
function sourceTiles(collection, { all = false } = {}) {
  const fits = sourcesFor(collection);
  const list = all ? fileSources() : fits;
  const wrap = h("div", { class: "sources" });
  const tile = (s) => s.account ? accountTile(s, collection) : h("button", {
    type: "button", class: "source-tile", title: `${s.label}: ${s.export}`,
    onclick: () => {
      // a plain CSV fits any collection, so it goes in this one
      pickInto = (!s.kinds.length && collection?.id) || ($("import-dialog").open ? $("import-into").value || undefined : undefined);
      $("pick-file").click();
    },
  }, h("b", {}, s.label), h("span", {}, s.export));
  wrap.append(h("div", { class: "source-grid" }, list.map(tile)));
  // Kindle has no export: a bookmarklet makes the file, on read.amazon.com
  const marked = list.find((s) => s.bookmarklet);
  if (marked) wrap.append(kindleHelp(marked.bookmarklet));
  const more = fileSources().length - fits.length;
  if (!all && more > 0) {
    wrap.append(h("button", { type: "button", class: "link-btn more-sources", onclick: () => wrap.replaceWith(sourceTiles(collection, { all: true })) },
      `show all sources (${more} more)`));
  }
  return wrap;
}

/** The Kindle bookmarklet, to drag to the bookmarks bar, and how to use it. */
function kindleHelp(link) {
  return h("div", { class: "kindle-help" },
    h("a", {
      class: "kindle-bookmarklet", href: link, draggable: "true",
      title: "drag this to your bookmarks bar",
      // here it would only say it runs on read.amazon.com
      onclick: (e) => {
        e.preventDefault();
        const how = "drag the Kindle link to your bookmarks bar, then click it on read.amazon.com";
        if ($("import-dialog").open) importStatus(how);
        else inboxMessage(how);
      },
    }, "ownshelf: Kindle"),
    h("p", {},
      "Kindle has no export. Drag this link to your bookmarks bar, then click it on ",
      h("span", { class: "kindle-url" }, "read.amazon.com/kindle-library"), " for your books or ",
      h("span", { class: "kindle-url" }, "read.amazon.com/notebook"), " for your highlights. Drop the file it saves here."));
}

/**
 * An account (Steam): a tile that fetches it, or, while .env lacks its keys,
 * one that says which (click to copy) and where to get them.
 */
function accountTile(s, collection) {
  // games go where games go: a collection of another kind (books, from "show all sources") is left for the server to pick
  const into = () => {
    const id = collection?.id || ($("import-dialog").open ? $("import-into").value || undefined : undefined);
    const c = state.config.collections.find((x) => x.id === id);
    return c && (!c.kind || !s.kinds.length || s.kinds.includes(c.kind)) ? id : undefined;
  };
  if (s.ready) {
    return h("button", { type: "button", class: "source-tile", title: `${s.label}: ${s.export}`, onclick: () => sendImport({ source: s.id, into: into() }) },
      h("b", {}, s.label), h("span", {}, `fetch ${s.export}`));
  }
  const keys = s.missing.flatMap((k, i) => (i ? [" and ", keyChip(k)] : [keyChip(k)]));
  const link = s.keysLink ? h("a", { href: s.keysLink.href, target: "_blank", rel: "noopener" }, s.keysLink.label) : null;
  return h("div", { class: "source-tile account-needs-keys" },
    h("b", {}, s.label),
    h("span", {}, s.export),
    h("span", { class: "account-keys" }, "add ", ...keys, " to .env", link ? ", then restart. " : ", then restart", link));
}

let pickInto; // the collection a tile's file goes in, if it chose one
// The server takes imports up to 400 MB; a file goes as base64, a third bigger.
// (A large Apple Music library or Spotify history runs to tens of MB.)
const MAX_UPLOAD = 300 * 2 ** 20;
const MAX_COVER = 15 * 2 ** 20; // as the server has it

let pendingImport = null; // a file that needs a collection picked before it can go in

function openImport() {
  const { collections } = state.config;
  pickInto = undefined; // from a tile whose file picker was cancelled
  const into = $("import-into");
  fill(into, h("option", { value: "" }, "whichever collection fits the file"),
    collections.map((c) => h("option", { value: c.id }, c.label.toLowerCase())));
  // the tiles follow "put it in": only what fits that collection
  const tiles = () => fill($("import-sources"), sourceTiles(collections.find((c) => c.id === into.value)));
  into.onchange = tiles;
  tiles();
  importStatus("");
  $("import-notice").hidden = true;
  $("import-dialog").showModal();
}

/** Progress ("importing…") in the dialog's footer; starting one clears the last result. */
function importStatus(text, error = false) {
  $("import-status").textContent = text;
  $("import-status").className = `status${error ? " error" : ""}`;
  if (text) $("import-notice").hidden = true;
}

/** A result to read, at the top of the dialog: nothing new, or a problem. */
function importNotice(title, text, error = false) {
  importStatus("");
  $("import-notice-title").textContent = title;
  $("import-notice-text").textContent = text;
  $("import-notice").classList.toggle("error", error);
  $("import-notice").hidden = false;
}

/** `chosen`: the collection a tile picked the file for; otherwise the dialog's "put it in". */
async function importFile(file, chosen) {
  if (!file) return;
  if (file.size > MAX_UPLOAD) {
    return importProblem(`${file.name} is ${Math.round(file.size / 2 ** 20)} MB, too big to send through the admin. import it from the terminal instead: ownshelf import "${file.name}"`);
  }
  pendingImport = null;
  let data;
  try {
    data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  } catch {
    return importProblem(`couldn't read ${file.name}`);
  }
  // dropped on the page: the dialog says what's happening, where the library has no place to
  if (!$("import-dialog").open && state.view !== "inbox") openImport();
  const into = chosen ?? ($("import-dialog").open ? $("import-into").value || undefined : undefined);
  await sendImport({ file: data, name: file.name, into });
}

/** Show a problem in the import dialog, opening it if it isn't. */
function importProblem(text) {
  if (!$("import-dialog").open) openImport();
  importNotice("couldn't import that", text, true);
}

async function sendImport(body) {
  if ($("import-dialog").open) importStatus(body.source ? "fetching…" : "importing…");
  else if (state.view === "inbox") inboxMessage(body.source ? "fetching…" : `importing ${body.name}…`);
  let r;
  try {
    r = await api("POST", "import", body);
  } catch (err) {
    // a plain CSV could be anything, so ask where it goes, and send it again once picked
    if (/--into/.test(err.message) && body.file) {
      pendingImport = body;
      if (!$("import-dialog").open) openImport();
      importNotice("where should it go?", `${body.name} could belong anywhere: pick a collection in "put it in", and it goes there.`);
      return $("import-into").focus();
    }
    return importProblem(err.message);
  }
  pendingImport = null;
  // an export can fill more than one collection (albums and podcasts); the biggest comes first
  const all = [r, ...(r.also ?? [])];
  const summary = [...all.map((x) => {
    const parts = [`${x.added.toLocaleString()} new in the ${x.label.toLowerCase()} inbox (${x.suggested.toLocaleString()} suggested)`];
    if (x.already) parts.push(`${x.already.toLocaleString()} already in your library`);
    if (x.skippedBefore) parts.push(`${x.skippedBefore.toLocaleString()} skipped before`);
    if (x.waiting) parts.push(`${x.waiting.toLocaleString()} already waiting`);
    return parts.join(", ");
  }), ...(r.notes ?? [])].join(". ");
  if (!all.some((x) => x.added || x.waiting)) {
    if (!$("import-dialog").open) openImport();
    // nothing went to the inbox, so say why, plainly, where it can't be missed
    const n = (x) => x.toLocaleString();
    const file = body.name ?? "it";
    const skipped = all.reduce((t, x) => t + (x.skippedBefore ?? 0), 0);
    const already = all.filter((x) => x.already).map((x) => `${n(x.already)} in your ${x.label.toLowerCase()}`);
    const lead = !already.length && !skipped ? `${file} had nothing to import.`
      : !skipped ? `everything in ${file} is already there: ${already.join(", ")}.`
      : `nothing in ${file} is new: ${[...already, `${n(skipped)} you skipped before (under "skipped" in the inbox)`].join(", ")}.`;
    const text = [lead, ...(r.notes ?? [])].join(" ");
    return importNotice("nothing new to add", text);
  }
  if ($("import-dialog").open) $("import-dialog").close();
  await select(r.collection, "inbox");
  inboxMessage(summary);
}

// ---------- light and dark ----------
// No choice saved follows the system; the button saves the other one.

const darkSystem = matchMedia("(prefers-color-scheme: dark)");
const currentTheme = () => document.documentElement.dataset.theme || (darkSystem.matches ? "dark" : "light");

function renderThemeButton() {
  const dark = currentTheme() === "dark";
  // sun in dark mode (go light), moon in light mode (go dark); markup, since h() makes HTML elements, not SVG
  $("theme").innerHTML = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${dark
    ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'
    : '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>'}</svg>`;
  const label = dark ? "switch to light mode" : "switch to dark mode";
  $("theme").setAttribute("aria-label", label);
  $("theme").title = label;
  // the browser's own bar follows the button too, not only the system
  const bar = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.content = bar;
}

/**
 * Switch every color at once. Buttons and inputs ease their colors, so
 * without this they'd trail the background and the page would change in
 * pieces; with view transitions, the whole page crossfades instead.
 */
function setTheme(next) {
  const root = document.documentElement;
  const apply = () => {
    root.classList.add("theme-switching");
    root.dataset.theme = next;
    renderThemeButton();
    void root.offsetHeight; // apply the new colors with transitions off
    requestAnimationFrame(() => root.classList.remove("theme-switching"));
  };
  try { localStorage.setItem("ownshelf-theme", next); } catch { /* not saved, still switched */ }
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (document.startViewTransition && !still) document.startViewTransition(apply);
  else apply();
}

$("theme").addEventListener("click", () => setTheme(currentTheme() === "dark" ? "light" : "dark"));
darkSystem.addEventListener("change", renderThemeButton);
renderThemeButton();

// ---------- wiring ----------

$("filter").addEventListener("input", () => (state.view === "inbox" ? renderInbox() : renderGrid()));
$("sort").addEventListener("change", () => {
  try { localStorage.setItem(sortKey(), $("sort").value); } catch { /* not remembered, still sorted */ }
  if (state.view === "inbox") renderInbox();
  else renderGrid();
});
$("add").addEventListener("click", openSearch);
$("import").addEventListener("click", openImport);
// only the file a tile asked for goes where that tile said; a cancelled
// picker forgets it, so a later drop goes where the page says
$("pick-file").addEventListener("change", (ev) => {
  const into = pickInto;
  pickInto = undefined;
  importFile(ev.target.files[0], into);
  ev.target.value = "";
});
$("pick-file").addEventListener("cancel", () => { pickInto = undefined; });
// closed without picking: the file that was waiting for an answer is let go
$("import-dialog").addEventListener("close", () => { pendingImport = null; });
$("import-into").addEventListener("change", () => { if (pendingImport && $("import-into").value) sendImport({ ...pendingImport, into: $("import-into").value }); });
for (const b of $("views").children) b.addEventListener("click", () => setView(b.dataset.view));
$("select-all").addEventListener("click", () => selectShown(true));
$("select-none").addEventListener("click", () => selectShown(false));
$("skip-rest").addEventListener("click", skipRest);
$("keep").addEventListener("click", keepSelected);
$("unskip-all").addEventListener("click", unskipAll);
$("import-file").addEventListener("change", (ev) => { importFile(ev.target.files[0]); ev.target.value = ""; });
// drop an export anywhere on the page, or on the dialog's drop zone
const dragging = (ev) => [...(ev.dataTransfer?.types ?? [])].includes("Files");
window.addEventListener("dragover", (ev) => {
  if (!dragging(ev)) return;
  ev.preventDefault(); // even over the editor, where the browser would open the file in place of this page
  if (!$("edit-dialog").open) $("drop").classList.add("over");
  else ev.dataTransfer.dropEffect = "none";
});
window.addEventListener("dragleave", (ev) => { if (!ev.relatedTarget) $("drop").classList.remove("over"); });
window.addEventListener("drop", (ev) => {
  if (!dragging(ev)) return;
  ev.preventDefault();
  if ($("edit-dialog").open) return;
  $("drop").classList.remove("over");
  importFile(ev.dataTransfer.files[0]);
});
$("search").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 300); });
$("search-dialog").addEventListener("keydown", searchKey);
$("manual").addEventListener("click", () => { $("search-dialog").close(); openEditor(null, null); });
$("edit-form").addEventListener("submit", save);
$("delete").addEventListener("click", remove);
for (const b of document.querySelectorAll("[data-close]")) b.addEventListener("click", closeEditor);
$("edit-dialog").addEventListener("cancel", (ev) => { ev.preventDefault(); closeEditor(); }); // esc

// The editor's header and footer lines show only while there's more to
// scroll to on that side, so content passing under them never meets a hard
// line, and at either end there's no line at all.
{
  const scroller = document.querySelector(".editor-scroll");
  const form = $("edit-form");
  const edges = () => {
    const { scrollTop, scrollHeight, clientHeight } = scroller;
    form.classList.toggle("more-above", scrollTop > 1);
    form.classList.toggle("more-below", scrollTop + clientHeight < scrollHeight - 1);
  };
  scroller.addEventListener("scroll", edges, { passive: true });
  new ResizeObserver(edges).observe(scroller);
  // the content changes size as fields and notes render
  new MutationObserver(() => requestAnimationFrame(edges)).observe(scroller, { childList: true, subtree: true });
}
/** Close on a backdrop click, but not when a drag (like selecting text) started inside and ended outside. */
function onBackdrop(dialog, close) {
  let downOnBackdrop = false;
  dialog.addEventListener("pointerdown", (ev) => { downOnBackdrop = ev.target === dialog; });
  dialog.addEventListener("click", (ev) => { if (downOnBackdrop && ev.target === dialog) close(); downOnBackdrop = false; });
}
onBackdrop($("edit-dialog"), closeEditor);
onBackdrop($("search-dialog"), () => $("search-dialog").close());
onBackdrop($("cover-dialog"), () => $("cover-dialog").close());
onBackdrop($("import-dialog"), () => $("import-dialog").close());

document.addEventListener("keydown", (ev) => {
  const active = document.activeElement;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(active?.tagName) && active.type !== "checkbox";
  if ((ev.metaKey || ev.ctrlKey) && ev.key === "s" && $("edit-dialog").open) {
    ev.preventDefault();
    // not from under a dialog on top of it (choosing a cover, "discard your changes?")
    if (!$("cover-dialog").open && !$("ask-dialog").open) save();
    return;
  }
  if (typing || document.querySelector("dialog[open]") || ev.metaKey || ev.ctrlKey || ev.altKey) return;
  if (state.view === "inbox" && inboxKey(ev)) return;
  if (ev.key === "/") { ev.preventDefault(); $("filter").focus(); }
  if (ev.key === "a" || ev.key === "n") { ev.preventDefault(); openSearch(); }
});
window.addEventListener("beforeunload", (ev) => { if (state.edit?.dirty) ev.preventDefault(); });
// tabs are links (#books, #films…), so the back button and ⌘-click work too
window.addEventListener("hashchange", () => {
  const [id, view = "library"] = location.hash.slice(1).split("/");
  if (!state.config?.collections.some((c) => c.id === id)) return;
  if (id === state.collection?.id && view === state.view) return;
  // back with the editor open closes the editor (asking first, if there are
  // changes) and stays on this tab: what's in it belongs here
  if ($("edit-dialog").open) {
    history.pushState(null, "", route(state.collection.id, state.view));
    if (!$("ask-dialog").open) closeEditor();
    return;
  }
  for (const d of document.querySelectorAll("dialog[open]")) d.close();
  if (id !== state.collection?.id) select(id, view);
  else if (view !== state.view) setView(view);
});

boot().catch((e) => {
  document.body.replaceChildren(h("main", {}, h("p", { class: "note" }, `ownshelf couldn't start: ${e.message}`)));
});
