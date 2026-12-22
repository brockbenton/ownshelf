// Saves covers and posters into the site, from a catalog URL or an upload.
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { slugify } from "./store.js";

const TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif" };
const MAX_BYTES = 15 * 1024 * 1024;

export class ImageError extends Error {}

/**
 * source: an http(s) URL, or a data: URL from a file the user picked.
 * name: what to call the file (usually the item's title).
 * Returns the site URL to store in the item, e.g. /assets/img/library/books/dune.jpg
 */
export async function saveImage(collection, source, name) {
  if (!collection.images) throw new ImageError(`${collection.id} has no images folder configured`);
  const { bytes, type } = source.startsWith("data:") ? fromDataUrl(source) : await fromUrl(source);
  const ext = TYPES[type];
  if (!ext) throw new ImageError(`not an image (${type || "unknown type"})`);
  if (bytes.length > MAX_BYTES) throw new ImageError("image is over 15 MB");
  if (bytes.length < 200) throw new ImageError("image is empty");

  await mkdir(collection.images.dir, { recursive: true });
  const file = await freeName(collection.images.dir, slugify(name), ext);
  await writeFile(path.join(collection.images.dir, file), bytes);
  return `${collection.images.url}/${file}`;
}

function fromDataUrl(url) {
  const m = url.match(/^data:([\w/+.-]+);base64,(.*)$/s);
  if (!m) throw new ImageError("bad upload");
  return { type: m[1], bytes: Buffer.from(m[2], "base64") };
}

async function fromUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new ImageError("not a valid URL");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new ImageError("only http(s) image URLs work");
  const res = await fetch(u, { headers: { "User-Agent": "shelfmark" }, redirect: "follow", signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new ImageError(`couldn't download image (HTTP ${res.status})`);
  const type = (res.headers.get("content-type") || "").split(";")[0].trim();
  return { type, bytes: Buffer.from(await res.arrayBuffer()) };
}

async function freeName(dir, base, ext) {
  const taken = new Set(await readdir(dir).catch(() => []));
  if (!taken.has(`${base}.${ext}`)) return `${base}.${ext}`;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}.${ext}`)) return `${base}-${n}.${ext}`;
}
