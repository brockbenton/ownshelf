// ownshelf admin UI. No framework: state lives here, the DOM is rebuilt from it.
const TOKEN = document.querySelector('meta[name="ownshelf-token"]').content;
const $ = (id) => document.getElementById(id);

const state = {
  config: null,
  collection: null, // current collection config
  items: [],
  edit: null, // { id, expect, values, body, image, isNew, dirty }
};

// ---------- helpers ----------

async function api(method, path, body) {
  const res = await fetch(`/api/${path}`, {
    method,
    headers: { "X-Ownshelf-Token": TOKEN, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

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

/** Site paths (/assets/...) are served by ownshelf under /site. */
function imgSrc(value) {
  if (!value) return "";
  if (/^(https?:|data:)/.test(value)) return value;
  return "/site/" + String(value).replace(/^\/+/, "");
}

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
  return fields.filter((f) => f.type === "date").map((f) => data[f.name] || "").sort().at(-1) || "";
}

// ---------- collections + grid ----------

async function boot() {
  state.config = await api("GET", "config");
  $("site").textContent = state.config.site;
  const tabs = $("tabs");
  for (const c of state.config.collections) {
    tabs.append(h("button", { type: "button", "data-id": c.id, onclick: () => select(c.id) }, c.label.toLowerCase()));
  }
  const wanted = location.hash.slice(1);
  select(state.config.collections.some((c) => c.id === wanted) ? wanted : state.config.collections[0].id);
}

async function select(id) {
  state.collection = state.config.collections.find((c) => c.id === id);
  history.replaceState(null, "", `#${id}`);
  for (const b of $("tabs").children) b.toggleAttribute("aria-current", b.dataset.id === id);
  $("filter").value = "";
  document.documentElement.style.setProperty("--art", state.collection.aspect || "2 / 3");
  const note = state.collection.catalog?.note;
  $("catalog-note").hidden = !note;
  $("catalog-note").textContent = note || "";
  await loadItems();
}

let loadSeq = 0;

async function loadItems() {
  const c = state.collection;
  const seq = ++loadSeq;
  const items = await api("GET", `${c.id}/items`);
  if (seq !== loadSeq) return; // the user switched tabs meanwhile
  state.items = items;
  // newest activity first, so what you just touched is at the top
  state.items.sort((a, b) => latestDate(b.data, c.fields).localeCompare(latestDate(a.data, c.fields)));
  renderGrid();
}

function renderGrid() {
  const c = state.collection;
  const q = $("filter").value.trim().toLowerCase();
  const shown = state.items.filter((it) =>
    !q || [it.data[c.titleField], c.subtitleField && it.data[c.subtitleField]].join(" ").toLowerCase().includes(q));
  $("count").textContent = q ? `${shown.length} of ${state.items.length}` : `${state.items.length}`;
  fill($("grid"),
    ...(shown.length ? shown.map((it) => h("li", {},
      h("button", { class: "card", type: "button", onclick: () => openEditor(it) },
        art(imgSrc(c.imageField && it.data[c.imageField]), it.data[c.titleField]),
        h("span", { class: "t" }, it.data[c.titleField] ?? it.id),
        c.subtitleField && it.data[c.subtitleField] ? h("span", { class: "s" }, it.data[c.subtitleField]) : null,
      ))) : [h("li", { class: "empty" }, q ? "nothing matches." : "nothing here yet. click add.")]),
  );
}

// ---------- add: catalog search ----------

let searchTimer, searchSeq = 0;

function openSearch() {
  const c = state.collection;
  $("search-title").textContent = `add to ${c.label.toLowerCase()}`;
  $("search").value = "";
  $("results").replaceChildren();
  $("source").textContent = c.catalog ? `searching ${c.catalog.name}` : "";
  $("search").disabled = !c.catalog;
  $("search-dialog").showModal();
  if (c.catalog) $("search").focus();
  else $("manual").focus();
}

async function runSearch() {
  const c = state.collection;
  const q = $("search").value.trim();
  const seq = ++searchSeq;
  if (!q) return $("results").replaceChildren();
  $("source").textContent = `searching ${c.catalog.name}…`;
  try {
    const { source, results } = await api("GET", `${c.id}/search?q=${encodeURIComponent(q)}`);
    if (seq !== searchSeq) return; // a newer search is on its way
    $("source").textContent = `${results.length} from ${source}`;
    $("results").replaceChildren(...results.map((r) => h("li", {},
      h("button", { class: "result", type: "button", onclick: () => { $("search-dialog").close(); openEditor(null, r); } },
        h("span", { class: "thumb" }, r.image || r.thumb ? (() => {
          const img = h("img", { src: r.image || r.thumb, alt: "", loading: "lazy" });
          img.addEventListener("error", () => { if (r.thumb && img.src !== r.thumb) img.src = r.thumb; else img.remove(); }, { once: false });
          return img;
        })() : null),
        h("span", {},
          h("div", { class: "t" }, r.title),
          h("div", { class: "s" }, [r.creator, r.year].filter(Boolean).join(" · ")),
        ),
      ))));
    if (!results.length) $("results").append(h("li", { class: "empty" }, "no results. try different words, or add by hand."));
  } catch (e) {
    if (seq === searchSeq) $("source").textContent = e.message;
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
  // a catalog cover is downloaded into the site when you save
  const fromImage = result && c.fields.find((f) => f.type === "image" && f.from);
  state.edit = {
    id: item?.id,
    expect: item?.data[c.titleField],
    values,
    body: item?.body ?? "",
    image: fromImage && result[fromImage.from] ? { source: result[fromImage.from] } : null,
    isNew,
    dirty: false,
    catalogId: result?.id,
  };
  $("edit-title").textContent = isNew ? `new ${singular(c.label)}` : item.data[c.titleField];
  $("delete").hidden = isNew;
  $("status").textContent = "";
  $("status").className = "status";
  renderImage();
  renderFields();
  renderNotes();
  $("edit-dialog").showModal();
  $("editor-fields").querySelector("input, select, textarea")?.focus();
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
  const byFrom = (from) => e.values[c.fields.find((f) => f.from === from)?.name] ?? "";
  const params = new URLSearchParams({
    title: e.values[c.titleField] ?? "",
    creator: byFrom("creator"),
    year: byFrom("year"),
    id: e.catalogId ?? byFrom("id") ?? "",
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

const singular = (label) => label.toLowerCase().replace(/s$/, "");
const touch = () => { if (state.edit) state.edit.dirty = true; };

function renderImage() {
  const c = state.collection;
  const box = $("editor-image");
  if (!c.imageField) return box.replaceChildren();
  const e = state.edit;
  const src = e.image?.source ?? imgSrc(e.values[c.imageField]);
  const file = h("input", { type: "file", accept: "image/*", hidden: true });
  file.addEventListener("change", () => {
    const f = file.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => { e.image = { source: reader.result }; e.pickedCover = true; e.coverNote = "uploaded"; touch(); renderImage(); };
    reader.readAsDataURL(f);
  });
  const urlInput = h("input", { type: "url", placeholder: "paste image url", hidden: true });
  urlInput.addEventListener("change", () => {
    if (urlInput.value.trim()) { e.image = { source: urlInput.value.trim() }; e.pickedCover = true; e.coverNote = ""; touch(); renderImage(); }
  });
  fill(box,
    art(src, e.values[c.titleField], () => {
      // the catalog had no usable image; don't try to download it on save
      if (e.image && !e.image.source.startsWith("data:")) e.image = null;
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
  const set = (name) => (v) => { e.values[name] = v; touch(); };
  $("editor-fields").replaceChildren(...c.fields
    .filter((f) => f.type !== "image" && f.type !== "hidden")
    .map((f) => {
      const full = ["textarea", "checklist"].includes(f.type) || f.name === c.titleField;
      return h("label", { class: `field${full ? " full" : ""}` }, h("span", {}, f.label), input(f, e.values[f.name], set(f.name)));
    }));
}

function input(f, value, set) {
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
      const el = h("select", {}, h("option", { value: "" }, "—"), ...[...f.options, ...extra].map((o) => h("option", { value: o }, o)));
      el.value = value ?? "";
      el.addEventListener("change", () => set(el.value));
      return el;
    }
    case "rating": return stars(f.max ?? 5, Number(value) || 0, set);
    case "checklist": return checklist(Array.isArray(value) ? value.map((x) => ({ ...x })) : [], set);
    case "date": {
      // a native date input is fiddly to empty, so give it a clear link like the stars
      const el = h("input", { type: "date" });
      el.value = value ?? "";
      const clear = h("button", { type: "button", class: "clear", onclick: () => { el.value = ""; set(""); clear.hidden = true; } }, "clear");
      clear.hidden = !el.value;
      el.addEventListener("input", () => { set(el.value); clear.hidden = !el.value; });
      return h("div", { class: "date" }, el, clear);
    }
    default: {
      const el = h("input", { type: f.type === "number" ? "number" : "text" });
      el.value = value ?? "";
      el.addEventListener("input", () => set(el.value));
      return el;
    }
  }
}

function stars(max, value, set) {
  const wrap = h("div", { class: "stars", role: "radiogroup" });
  const draw = () => fill(wrap,
    ...Array.from({ length: max }, (_, i) => h("button", {
      type: "button", class: i < value ? "on" : "", "aria-label": `${i + 1} of ${max}`,
      onclick: () => { value = i + 1; set(value); draw(); },
    }, "★")),
    value ? h("button", { type: "button", class: "clear", onclick: () => { value = 0; set(""); draw(); } }, "clear") : null,
  );
  draw();
  return wrap;
}

function checklist(items, set) {
  const wrap = h("div", { class: "checklist" });
  const draw = () => {
    const rows = items.map((it, i) => {
      const name = h("input", { type: "text", value: it.name });
      name.addEventListener("input", () => { it.name = name.value; set(items); });
      const done = h("input", { type: "checkbox", "aria-label": `done: ${it.name}` });
      done.checked = Boolean(it.done);
      done.addEventListener("change", () => { it.done = done.checked; set(items); });
      return h("div", { class: "check" },
        done, name,
        h("button", { type: "button", class: "ghost", title: "move up", disabled: i === 0, onclick: () => { [items[i - 1], items[i]] = [items[i], items[i - 1]]; set(items); draw(); } }, "↑"),
        h("button", { type: "button", class: "ghost", title: "remove", onclick: () => { items.splice(i, 1); set(items); draw(); } }, "×"),
      );
    });
    const add = h("button", { type: "button", class: "ghost", onclick: () => {
      items.push({ name: "", done: false });
      set(items);
      draw();
      wrap.querySelectorAll('input[type="text"]').item(items.length - 1)?.focus();
    } }, "+ add milestone");
    const done = items.filter((x) => x.done).length;
    fill(wrap, ...rows, h("div", { class: "check" }, add, items.length ? h("span", { class: "handle" }, `${done} / ${items.length} done`) : null));
  };
  draw();
  return wrap;
}

function renderNotes() {
  const c = state.collection;
  const box = $("editor-notes");
  if (!c.body) return box.replaceChildren();
  const ta = h("textarea", { placeholder: "markdown" });
  ta.value = state.edit.body;
  ta.addEventListener("input", () => { state.edit.body = ta.value; touch(); });
  box.replaceChildren(h("label", { class: "field" }, h("span", {}, c.body), ta));
}

async function save(ev) {
  ev?.preventDefault();
  const c = state.collection;
  const e = state.edit;
  if (!String(e.values[c.titleField] ?? "").trim()) return status(`${c.titleField} is required`, true);
  $("save").disabled = true;
  status(e.image ? "saving (fetching image)…" : "saving…");
  const payload = { values: e.values, image: e.image, expect: e.expect };
  if (c.body) payload.body = e.body;
  try {
    if (e.isNew) await api("POST", `${c.id}/items`, payload);
    else await api("PUT", `${c.id}/items/${encodeURIComponent(e.id)}`, payload);
    e.dirty = false;
    $("edit-dialog").close();
    await loadItems();
  } catch (err) {
    status(err.message, true);
  } finally {
    $("save").disabled = false;
  }
}

async function remove() {
  const c = state.collection;
  const e = state.edit;
  if (!confirm(`Delete "${e.expect}"? This removes it from your site's files.`)) return;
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

function closeEditor() {
  if (state.edit?.dirty && !confirm("Discard your changes?")) return;
  state.edit.dirty = false;
  $("edit-dialog").close();
}

// ---------- wiring ----------

$("filter").addEventListener("input", renderGrid);
$("add").addEventListener("click", openSearch);
$("search").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 300); });
$("manual").addEventListener("click", () => { $("search-dialog").close(); openEditor(null, null); });
$("edit-form").addEventListener("submit", save);
$("delete").addEventListener("click", remove);
for (const b of document.querySelectorAll("[data-close]")) b.addEventListener("click", closeEditor);
$("edit-dialog").addEventListener("cancel", (ev) => { ev.preventDefault(); closeEditor(); }); // esc
/** Close on a backdrop click, but not when a drag (like selecting text) started inside and ended outside. */
function onBackdrop(dialog, close) {
  let downOnBackdrop = false;
  dialog.addEventListener("pointerdown", (ev) => { downOnBackdrop = ev.target === dialog; });
  dialog.addEventListener("click", (ev) => { if (downOnBackdrop && ev.target === dialog) close(); downOnBackdrop = false; });
}
onBackdrop($("edit-dialog"), closeEditor);
onBackdrop($("search-dialog"), () => $("search-dialog").close());
onBackdrop($("cover-dialog"), () => $("cover-dialog").close());

document.addEventListener("keydown", (ev) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  if ((ev.metaKey || ev.ctrlKey) && ev.key === "s" && $("edit-dialog").open) { ev.preventDefault(); save(); return; }
  if (typing || document.querySelector("dialog[open]")) return;
  if (ev.key === "/") { ev.preventDefault(); $("filter").focus(); }
  if (ev.key === "a" || ev.key === "n") { ev.preventDefault(); openSearch(); }
});
window.addEventListener("beforeunload", (ev) => { if (state.edit?.dirty) ev.preventDefault(); });

boot().catch((e) => {
  document.body.replaceChildren(h("main", {}, h("p", { class: "note" }, `ownshelf couldn't start: ${e.message}`)));
});
