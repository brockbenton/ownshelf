// The local admin server: a small JSON API plus the UI in ../ui.
import { createServer } from "node:http";
import { connect } from "node:net";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Store, NotFound, Conflict, Invalid } from "./store.js";
import { addOption, ConfigError } from "./config.js";
import { saveImage, ImageError } from "./images.js";
import { pick, search, CatalogError } from "./catalogs/index.js";
import { findCovers } from "./catalogs/covers.js";
import { runImport, ImportError, kindOfCollection } from "./import/index.js";
import { listInbox, keep, setState, coversFor, warmCovers } from "./inbox.js";
import { SOURCES } from "./sources/index.js";
import { bookmarklet } from "./bookmarklet.js";

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "ui");
// for the admin's footer
const { version } = JSON.parse(await readFile(path.join(UI, "..", "package.json"), "utf8"));
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
  ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif", ".woff2": "font/woff2",
};
const MAX_BODY = 25 * 1024 * 1024; // uploads arrive as data: URLs
// An export can be much bigger than a cover (a large Apple Music library or a
// Spotify history runs to tens of MB, a third more as base64). The admin is
// local and single-user, so the room costs nothing.
const MAX_IMPORT = 400 * 1024 * 1024;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function startServer({ config, env, port, host = "127.0.0.1", warm = warmCovers, publisher = null }) {
  const published = (message) => publisher?.note(message);
  const token = randomBytes(18).toString("base64url");
  // Site images are loaded by <img>, which can't send the token header, so
  // they check a SameSite=Strict cookie instead: other sites can't probe them.
  let cookieName = "ownshelf";
  const stores = new Map(config.collections.map((c) => [c.id, new Store(c)]));
  const byId = new Map(config.collections.map((c) => [c.id, c]));

  async function route(req, res) {
    // Only answer requests addressed to us, so a web page can't reach this
    // server through DNS rebinding.
    const hostHeader = (req.headers.host || "").replace(/:\d+$/, "");
    if (!["127.0.0.1", "localhost"].includes(hostHeader)) throw new HttpError(403, "bad host");

    const url = new URL(req.url, "http://localhost");
    let parts;
    try {
      parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    } catch {
      throw new HttpError(400, "bad URL");
    }

    if (req.method === "GET" && parts.length === 0) return sendIndex(res, token, cookieName);
    if (req.method === "GET" && parts[0] === "ui") return sendFile(res, UI, parts.slice(1));
    if (req.method === "GET" && parts[0] === "site") {
      if (readCookie(req, cookieName) !== token) throw new HttpError(403, "bad token");
      return sendSiteImage(res, config, parts.slice(1));
    }
    if (parts[0] !== "api") throw new HttpError(404, "not found");

    // A custom header can't be sent cross-site without a CORS preflight,
    // which this server never approves.
    if (req.headers["x-ownshelf-token"] !== token) throw new HttpError(403, "bad token");

    if (req.method === "GET" && parts[1] === "config") return send(res, 200, await publicConfig(config, env));
    if (parts[1] === "publish" && parts.length === 2) {
      if (req.method === "GET") return send(res, 200, publisher?.status() ?? { mode: null, state: "off" });
      if (req.method === "POST") return send(res, 200, publisher ? await publisher.flush() : { mode: null, state: "off" });
      throw new HttpError(405, "method not allowed");
    }
    if (req.method === "POST" && parts[1] === "import" && parts.length === 2) {
      return send(res, 200, await runImport({ config, env, ...importPayload(await readJson(req, MAX_IMPORT)) }));
    }

    const collection = byId.get(parts[1]);
    if (!collection) throw new HttpError(404, `no collection "${parts[1]}"`);
    const store = stores.get(collection.id);

    if (parts[2] === "search" && req.method === "GET") {
      return send(res, 200, await search(collection.catalog, url.searchParams.get("q"), env, { language: config.language }));
    }
    if (parts[2] === "covers" && req.method === "GET") {
      const q = Object.fromEntries(["title", "creator", "year", "id", "url"].map((k) => [k, (url.searchParams.get(k) || "").slice(0, k === "url" ? 500 : 200)]));
      return send(res, 200, await findCovers(collection.catalog, q, env));
    }
    // a new option for a select field, e.g. a "to-read" shelf: POST /api/books/fields/shelf/options { option }
    if (parts[2] === "fields" && parts[4] === "options" && parts.length === 5) {
      if (req.method !== "POST") throw new HttpError(405, "method not allowed");
      const json = await readJson(req);
      if (!isObject(json) || typeof json.option !== "string") throw new HttpError(400, "send { option }");
      const added = await addOption(config, collection.id, parts[3], json.option);
      published(`Add "${added.option}" to ${collection.label.toLowerCase()} ${parts[3]} options`);
      return send(res, 200, added);
    }
    if (parts[2] === "inbox") {
      if (req.method === "GET" && parts.length === 3) {
        warm?.({ config, env, collection });
        return send(res, 200, await listInbox(config, collection));
      }
      if (req.method !== "POST" || parts.length !== 4) throw new HttpError(405, "method not allowed");
      const { keys, overrides, covers, broken } = inboxPayload(await readJson(req));
      if (parts[3] === "covers") return send(res, 200, await coversFor({ config, env, collection, keys: keys.slice(0, 24), broken }));
      if (parts[3] === "keep") {
        const kept = await keep({ config, env, collection, keys, overrides, covers });
        if (kept.some((x) => x?.ok)) published(describeKept(collection, kept));
        return send(res, 200, kept);
      }
      if (parts[3] === "skip") return send(res, 200, { changed: await setState(config, collection, keys, "skipped") });
      if (parts[3] === "unskip") return send(res, 200, { changed: await setState(config, collection, keys, "new") });
      throw new HttpError(404, "not found");
    }
    if (parts[2] !== "items") throw new HttpError(404, "not found");
    const id = parts[3];

    if (req.method === "GET" && !id) return send(res, 200, await store.list());
    if (req.method === "GET") return send(res, 200, await store.get(id));

    if (req.method === "POST" && !id) {
      const { values, body, image } = itemPayload(await readJson(req));
      await store.check(values); // before the cover is saved, so a refused save leaves no file behind
      await attachImage(collection, values, image);
      const made = await store.create(values, body);
      published(`Add ${made.data[collection.titleField]} to ${collection.label.toLowerCase()}`);
      return send(res, 201, made);
    }
    if (req.method === "PUT" && id) {
      const { values, body, image, expect, base } = itemPayload(await readJson(req));
      await store.check(values, id, expect, body, base);
      await attachImage(collection, values, image, expect);
      const saved = await store.update(id, values, body, expect, base);
      published(`Update ${saved.data[collection.titleField]} in ${collection.label.toLowerCase()}`);
      return send(res, 200, saved);
    }
    if (req.method === "DELETE" && id) {
      const title = (await store.get(id).catch(() => null))?.data[collection.titleField];
      await store.remove(id, url.searchParams.get("expect") ?? undefined);
      published(`Remove ${title ?? "an item"} from ${collection.label.toLowerCase()}`);
      return send(res, 200, { ok: true });
    }
    throw new HttpError(405, "method not allowed");
  }

  const server = createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      await route(req, res);
    } catch (e) {
      const status = e instanceof HttpError ? e.status
        : e instanceof NotFound ? 404
        : e instanceof Conflict ? 409
        : e instanceof ImageError || e instanceof CatalogError || e instanceof Invalid || e instanceof ImportError || e instanceof ConfigError ? 422
        : 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) send(res, status, { error: e.message });
      else res.end();
    }
  });

  if (port && await answersOnIPv6(port)) throw Object.assign(new Error(`port ${port} is taken`), { code: "EADDRINUSE" });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      cookieName = `ownshelf-${server.address().port}`; // one per running admin
      resolve({ server, url: `http://localhost:${server.address().port}/` });
    });
  });
}

/**
 * Whether something else has this port on ::1. Astro's dev server does, on the
 * same 4321: ours would still start on 127.0.0.1, and localhost would open theirs.
 */
function answersOnIPv6(port) {
  return new Promise((resolve) => {
    const socket = connect({ port, host: "::1" });
    const done = (taken) => { socket.destroy(); resolve(taken); };
    socket.setTimeout(500, () => done(false));
    socket.once("connect", () => done(true)).once("error", () => done(false));
  });
}

/** A commit line for items kept from the inbox. */
function describeKept(collection, kept) {
  const titles = (Array.isArray(kept) ? kept : []).filter((x) => x?.ok).map((x) => x.title).filter(Boolean);
  const label = collection.label.toLowerCase();
  if (titles.length === 1) return `Add ${titles[0]} to ${label}`;
  if (titles.length) return `Add ${titles.length} ${label} from an import: ${titles.slice(0, 5).join(", ")}${titles.length > 5 ? ", …" : ""}`;
  return `Update ${label} from an import`;
}

const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

/** Check the shape of an item save before anything touches the disk. */
function itemPayload(json) {
  if (!isObject(json)) throw new HttpError(400, "expected a JSON object");
  const { values = {}, body, image, expect, base } = json;
  if (!isObject(values)) throw new HttpError(400, "values must be an object");
  if (body !== undefined && body !== null && typeof body !== "string") throw new HttpError(400, "body must be text");
  if (image !== undefined && image !== null && !(isObject(image) && typeof image.source === "string")) {
    throw new HttpError(400, "image must be { source }");
  }
  if (image?.suffix !== undefined && typeof image.suffix !== "string") throw new HttpError(400, "image.suffix must be text");
  if (expect !== undefined && expect !== null && typeof expect !== "string") throw new HttpError(400, "expect must be text");
  if (base !== undefined && base !== null && !(isObject(base) && isObject(base.values ?? {}) && ["undefined", "string"].includes(typeof base.body))) {
    throw new HttpError(400, "base must be { values, body }");
  }
  return { values, body: body ?? undefined, image: image ?? null, expect: expect ?? undefined, base: base ?? undefined };
}

/** { keys: [...], overrides?: { [key]: { field: value } }, covers?: false } */
function inboxPayload(json) {
  if (!isObject(json)) throw new HttpError(400, "expected a JSON object");
  const { keys, overrides = {}, covers = true, broken = [] } = json;
  if (!Array.isArray(keys) || !keys.every((k) => typeof k === "string")) throw new HttpError(400, "keys must be a list of text");
  if (!Array.isArray(broken) || !broken.every((k) => typeof k === "string")) throw new HttpError(400, "broken must be a list of text");
  if (!isObject(overrides) || !Object.values(overrides).every(isObject)) throw new HttpError(400, "overrides must map keys to objects");
  return { keys, overrides, covers: covers !== false, broken };
}

/**
 * An upload, { file: "data:...;base64,...", name, from?, into? }, or an
 * account, { source: "steam", into? }. Always to the inbox.
 */
function importPayload(json) {
  if (!isObject(json)) throw new HttpError(400, "expected a JSON object");
  const { file, name, source, from, into } = json;
  for (const [k, v] of Object.entries({ name, source, from, into })) {
    if (v !== undefined && v !== null && typeof v !== "string") throw new HttpError(400, `${k} must be text`);
  }
  const opts = { from: from || undefined, into: into || undefined };
  if (source) return { ...opts, account: source };
  if (typeof file !== "string") throw new HttpError(400, "send a file or a source");
  const m = file.match(/^data:[^,]*?(;base64)?,(.*)$/s);
  if (!m) throw new HttpError(400, "file must be a data: URL");
  let buf;
  try {
    buf = m[1] ? Buffer.from(m[2], "base64") : Buffer.from(decodeURIComponent(m[2]));
  } catch {
    throw new HttpError(400, "file is a data: URL that can't be read");
  }
  return { ...opts, buf, name: String(name ?? "").slice(0, 200) };
}

function readCookie(req, name) {
  for (const part of (req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** If the form picked a new cover, download/save it and point the field at it. `title`: the item's, when it isn't changing. */
async function attachImage(collection, values, image, title) {
  if (!image?.source || !collection.imageField) return;
  const name = [values[collection.titleField] ?? title, image.suffix].filter(Boolean).join(" ");
  values[collection.imageField] = await saveImage(collection, image.source, name || "image");
}

/** What the UI needs: collections and fields, without absolute paths. */
async function publicConfig(config, env) {
  // sources read from a file a bookmarklet makes (Kindle) hand the bookmarklet out
  const links = {};
  for (const s of SOURCES) if (s.bookmarklet && !(s.bookmarklet in links)) links[s.bookmarklet] = await bookmarklet(s.bookmarklet);
  return {
    site: path.basename(config.root),
    publish: config.publish,
    version,
    collections: config.collections.map((c) => {
      const chosen = pick(c.catalog, env);
      return {
        id: c.id,
        label: c.label,
        // which sources fit it (books, albums…), for the import dialog
        kind: kindOfCollection(c) ?? null,
        format: c.format,
        body: c.body,
        aspect: c.aspect,
        titleField: c.titleField,
        subtitleField: c.subtitleField,
        imageField: c.imageField,
        fields: c.fields,
        catalog: chosen && { name: chosen.name, label: chosen.catalog.label ?? chosen.name, note: chosen.note, setup: chosen.setup ?? null, hint: chosen.catalog.hint ?? null, about: chosen.catalog.about ?? null },
      };
    }),
    // what the import dialog offers: files to drop, and accounts to fetch
    sources: SOURCES.map((s) => ({
      id: s.id, label: s.label, short: s.short ?? s.label, kinds: s.kinds, export: s.export ?? "", groups: s.groups ?? [], more: s.more ?? "", names: s.names ?? {},
      account: Boolean(s.fetch), ready: !(s.needs ?? []).some((k) => !env[k]), needs: s.needs ?? [],
      ...(s.bookmarklet && { bookmarklet: links[s.bookmarklet] }),
      // accounts the dialog can fetch, and which of their keys .env lacks (names only)
      admin: Boolean(s.admin), missing: (s.needs ?? []).filter((k) => !env[k]), keysLink: s.keysLink ?? null,
    })),
  };
}

function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}

async function readJson(req, max = MAX_BODY) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new HttpError(413, "request too large");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new HttpError(400, "invalid JSON");
  }
}

async function sendIndex(res, token, cookieName) {
  const html = (await readFile(path.join(UI, "index.html"), "utf8")).replace("__OWNSHELF_TOKEN__", token);
  res.writeHead(200, {
    "Content-Type": MIME[".html"],
    "Cache-Control": "no-store",
    "Set-Cookie": `${cookieName}=${token}; Path=/site; HttpOnly; SameSite=Strict`,
    "Content-Security-Policy": "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
  });
  res.end(html);
}

async function sendFile(res, base, parts) {
  const file = path.resolve(base, ...parts);
  if (!file.startsWith(base + path.sep)) throw new HttpError(404, "not found");
  const type = MIME[path.extname(file).toLowerCase()];
  if (!type) throw new HttpError(404, "not found");
  let data;
  try {
    data = await readFile(file);
  } catch {
    throw new HttpError(404, "not found");
  }
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
  res.end(data);
}

/**
 * Where a site image's address could be on disk: a collection's `images.url`
 * is its `images.dir`, and what a generator serves from a folder of its own
 * (Hugo's static/, Astro's public/) is under that. Then the site folder itself.
 */
function siteImagePlaces(config, parts) {
  const places = [];
  for (const { images } of config.collections) {
    if (!images || /^(https?:)?\/\//.test(images.url)) continue;
    const at = images.url.split("/").filter(Boolean);
    if (at.every((p, i) => p === parts[i])) places.push([images.dir, parts.slice(at.length)]);
    const tail = path.sep + at.join(path.sep);
    const base = images.dir.slice(0, -tail.length);
    // never above the site, whose own folder can share a name with the address (~/assets, served at /assets/img)
    if (at.length && images.dir.endsWith(tail) && base.startsWith(config.root + path.sep)) places.push([base, parts]);
  }
  return [...places, [config.root, parts]];
}

/** Serve the site's own images (covers, posters) so the UI can preview them. */
async function sendSiteImage(res, config, parts) {
  const ext = path.extname(parts.at(-1) ?? "").toLowerCase();
  if (!MIME[ext]?.startsWith("image/")) throw new HttpError(404, "not found");
  // an SVG opened on its own can't run scripts here
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'");
  for (const [base, rest] of siteImagePlaces(config, parts)) {
    try {
      return await sendFile(res, base, rest);
    } catch (e) {
      if (!(e instanceof HttpError)) throw e; // not there: try the next
    }
  }
  throw new HttpError(404, "not found");
}
