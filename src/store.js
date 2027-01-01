// Reads and writes collection items: one markdown file per item, or one JSON
// array per collection. Edits preserve keys ownshelf doesn't know about.
import { mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import YAML from "yaml";
import { NOTES_KEY } from "./config.js";
import { wrote } from "./written.js";

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export class NotFound extends Error {}
export class Conflict extends Error {}
/** A value the form shouldn't have sent (wrong type, not one of a select's options). */
export class Invalid extends Error {}

/** "Amélie" → "amelie". Other scripts keep their letters ("Идиот" → "идиот"), rather than all becoming "untitled". */
export function slugify(s) {
  return [...String(s ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .split(":")[0]
    .replace(/\(.*?\)/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, "-")
    .replace(/^-+|-+$/g, "")]
    .slice(0, 60).join("").replace(/-+$/, "") || "untitled";
}

/** A name not taken in a folder, whatever its case: to macOS and Windows, "Dune.md" and "dune.md" are one file. */
export function freeName(names, base, ext) {
  const taken = new Set(names.map((n) => n.normalize("NFC").toLowerCase()));
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    if (!taken.has(`${name}.${ext}`.toLowerCase())) return name;
  }
}

// ---------- markdown ----------

export function parseMarkdown(text) {
  const m = text.match(FRONT_MATTER);
  if (!m) return { data: {}, body: text };
  const data = YAML.parse(m[1]) ?? {};
  return { data: typeof data === "object" ? data : {}, body: m[2].replace(/^\r?\n/, "") };
}

export function stringifyMarkdown(data, body) {
  // Quote every string so YAML 1.1 readers (Jekyll) don't turn some dates
  // into Date objects and leave others as strings.
  const head = Object.keys(data).length
    ? YAML.stringify(data, { defaultStringType: "QUOTE_DOUBLE", defaultKeyType: "PLAIN", lineWidth: 0 })
    : "";
  const notes = (body ?? "").trim();
  return `---\n${head}---\n${notes ? "\n" + notes + "\n" : ""}`;
}

// ---------- values ----------

/** Turn form values into what gets stored, by field type. Empty means "remove". */
export function clean(field, value) {
  if (value === undefined || value === null) return undefined;
  if (field.type !== "checklist" && typeof value === "object") throw new Invalid(`${field.name} must be a single value`);
  switch (field.type) {
    case "number":
    case "rating": {
      if (value === "") return undefined;
      const n = Number(value);
      if (!Number.isFinite(n)) return undefined;
      return field.type === "rating" ? Math.max(0, Math.min(field.max ?? 5, Math.round(n))) || undefined : n;
    }
    case "checklist":
      if (!Array.isArray(value)) return undefined;
      return value
        .filter((x) => x && String(x.name ?? "").trim())
        // keys added by hand (a date, a note) stay with their item
        .map((x) => ({ ...x, name: String(x.name).trim(), done: Boolean(x.done) }));
    case "date": {
      const s = String(value).trim();
      return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : undefined;
    }
    default: {
      const s = String(value).trim();
      return s === "" ? undefined : s;
    }
  }
}

/** Merge form values into an existing record, keeping unknown keys and key order. */
export function merge(collection, existing, values) {
  const out = { ...existing };
  for (const field of collection.fields) {
    if (!Object.hasOwn(values, field.name)) continue;
    // the form sends every field back: one that wasn't touched stays exactly as
    // it was, even a value the form can't show ("finished: 2026-11", a list of authors)
    if (Object.hasOwn(existing, field.name) && isDeepStrictEqual(values[field.name], existing[field.name])) continue;
    const v = clean(field, values[field.name]);
    // a select only takes its options, or keeps whatever the file already had
    if (field.type === "select" && v !== undefined && !field.options.includes(v) && v !== existing[field.name]) {
      throw new Invalid(`${field.name} must be one of: ${field.options.join(", ")}`);
    }
    if (v === undefined) delete out[field.name];
    else out[field.name] = v;
  }
  return out;
}

export async function writeAtomic(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.ownshelf-${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, text);
    await rename(tmp, file);
    wrote(file);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
}

// Writes to one file or folder run one at a time, across every Store for it,
// so two saves can't read the same JSON array and drop each other's change.
const queues = new Map();
export function serially(key, fn) {
  const run = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => {});
  queues.set(key, tail);
  tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}

// ---------- the store ----------

export class Store {
  constructor(collection) {
    this.c = collection;
  }

  async list() {
    return this.c.format === "markdown" ? this.#listMarkdown() : this.#listJson();
  }

  async get(id) {
    const item = (await this.list()).find((x) => x.id === id);
    if (!item) throw new NotFound(`no ${this.c.id} item "${id}"`);
    return item;
  }

  /**
   * values: field values from the form; body: notes in markdown, kept in the
   * file body (markdown collections) or a `notes` key (json collections).
   */
  create(values, body = "") {
    return serially(this.#key, () => this.#create(values, body));
  }

  update(id, values, body, expect) {
    return serially(this.#key, () => this.#update(id, values, body, expect));
  }

  remove(id, expect) {
    return serially(this.#key, () => this.#remove(id, expect));
  }

  get #key() {
    return this.c.format === "markdown" ? this.c.dir : this.c.file;
  }

  async #create(values, body = "") {
    const data = merge(this.c, {}, values);
    if (!data[this.c.titleField]) throw new Conflict(`${this.c.titleField} is required`);
    if (this.c.format === "markdown") {
      const id = await this.#freeSlug(slugify(data[this.c.titleField]));
      await writeAtomic(this.#mdPath(id), stringifyMarkdown(data, body));
      return this.get(id);
    }
    this.#setNotes(data, body);
    const items = await this.#readJson();
    if (this.c.insert === "end") items.push(data);
    else items.unshift(data);
    await this.#writeJson(items);
    return this.#jsonItem(this.c.insert === "end" ? items.length - 1 : 0, data);
  }

  /**
   * `expect` is the title the editor loaded. JSON items are addressed by
   * position, so if the file changed underneath us we refuse rather than
   * overwrite the wrong item.
   */
  async #update(id, values, body, expect) {
    if (this.c.format === "markdown") {
      const file = this.#mdPath(id);
      const current = this.#parse(path.basename(file), await this.#read(file, id));
      const data = merge(this.c, current.data, values);
      if (!data[this.c.titleField]) throw new Conflict(`${this.c.titleField} is required`);
      await writeAtomic(file, stringifyMarkdown(data, body ?? current.body));
      return { id, data, body: body ?? current.body };
    }
    const items = await this.#readJson();
    const i = this.#index(items, id, expect);
    items[i] = merge(this.c, items[i], values);
    if (!items[i][this.c.titleField]) throw new Conflict(`${this.c.titleField} is required`);
    this.#setNotes(items[i], body);
    await this.#writeJson(items);
    return this.#jsonItem(i, items[i]);
  }

  async #remove(id, expect) {
    if (this.c.format === "markdown") {
      const file = this.#mdPath(id);
      await this.#read(file, id);
      await unlink(file);
      wrote(file);
      return;
    }
    const items = await this.#readJson();
    items.splice(this.#index(items, id, expect), 1);
    await this.#writeJson(items);
  }

  // ----- markdown internals -----

  // An id is the file's name without .md, so hand-named files ("My Book.md")
  // work too. It just can't leave the folder or name a hidden/section file.
  #mdPath(id) {
    const s = String(id ?? "");
    if (!s || /[\/\\\0]/.test(s) || s.startsWith(".") || s.startsWith("_")) throw new NotFound(`bad id "${s}"`);
    const file = path.join(this.c.dir, `${s}.md`);
    if (path.dirname(file) !== this.c.dir) throw new NotFound(`bad id "${s}"`);
    return file;
  }

  /** A file's front matter and notes; one that can't be read says which file it is. */
  #parse(name, text) {
    try {
      return parseMarkdown(text);
    } catch (e) {
      throw new Invalid(`${path.basename(this.c.dir)}/${name} has front matter that isn't valid YAML (${e.message.split("\n")[0].replace(/:$/, "")})`);
    }
  }

  async #read(file, id) {
    try {
      return await readFile(file, "utf8");
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      throw new NotFound(`no ${this.c.id} item "${id}"`);
    }
  }

  // (files starting with "_" are section pages, like Hugo's _index.md)
  async #listMarkdown() {
    let names;
    try {
      names = (await readdir(this.c.dir)).filter((n) => n.endsWith(".md") && !n.startsWith(".") && !n.startsWith("_"));
    } catch {
      return [];
    }
    const items = await Promise.all(
      names.map(async (n) => {
        return { id: n.slice(0, -3), ...this.#parse(n, await readFile(path.join(this.c.dir, n), "utf8")) };
      }),
    );
    return items.sort((a, b) => String(a.data[this.c.titleField] ?? a.id).localeCompare(String(b.data[this.c.titleField] ?? b.id)));
  }

  async #freeSlug(base) {
    return freeName(await readdir(this.c.dir).catch(() => []), base, "md");
  }

  // ----- json internals -----

  async #readJson() {
    let text;
    try {
      text = await readFile(this.c.file, "utf8");
    } catch (e) {
      // only a missing file is an empty collection: one that's there but
      // can't be read must not be replaced by the next save
      if (e.code !== "ENOENT") throw e;
      return [];
    }
    if (!text.trim()) return [];
    let items;
    try {
      items = JSON.parse(text);
    } catch (e) {
      throw new Invalid(`${path.basename(this.c.file)} isn't valid JSON (${e.message})`);
    }
    if (!Array.isArray(items)) throw new Conflict(`${path.basename(this.c.file)} must contain a JSON array`);
    return items;
  }

  async #listJson() {
    return (await this.#readJson()).map((data, i) => this.#jsonItem(i, data));
  }

  #jsonItem(i, data) {
    const item = { id: String(i), data };
    if (this.c.body) item.body = typeof data[NOTES_KEY] === "string" ? data[NOTES_KEY] : "";
    return item;
  }

  /** Put notes in the item's `notes` key, or remove it when they're empty. undefined leaves it alone. */
  #setNotes(data, body) {
    if (!this.c.body || body === undefined || body === null) return;
    const notes = String(body).trim();
    if (notes) data[NOTES_KEY] = notes;
    else delete data[NOTES_KEY];
  }

  async #writeJson(items) {
    await writeAtomic(this.c.file, JSON.stringify(items, null, 2) + "\n");
  }

  #index(items, id, expect) {
    const i = Number(id);
    if (!Number.isInteger(i) || i < 0 || i >= items.length) throw new NotFound(`no ${this.c.id} item "${id}"`);
    if (expect !== undefined && String(items[i][this.c.titleField] ?? "") !== expect) {
      throw new Conflict(`${path.basename(this.c.file)} changed since you opened this item; reload and try again`);
    }
    return i;
  }
}
