// Saves covers and posters into the site, from a catalog URL or an upload.
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { wrote } from "./written.js";
import path from "node:path";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { slugify, freeName, serially } from "./store.js";

const TYPES = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif" };
const MAX_BYTES = 15 * 1024 * 1024;
const MAX_REDIRECTS = 5;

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
  if (!ext) throw new ImageError(`covers can be JPEG, PNG, WebP, GIF or AVIF, not ${type || "a file of unknown type"}`);
  if (bytes.length > MAX_BYTES) throw new ImageError("image is over 15 MB");
  if (bytes.length < 200) throw new ImageError("image is empty");

  await mkdir(collection.images.dir, { recursive: true });
  // one at a time: an import saves several at once, and two films called "Dune" need two names
  return serially(collection.images.dir, async () => {
    const file = `${freeName(await readdir(collection.images.dir), slugify(name), ext)}.${ext}`;
    await writeFile(path.join(collection.images.dir, file), bytes);
    wrote(path.join(collection.images.dir, file));
    return `${collection.images.url}/${file}`;
  });
}

function fromDataUrl(url) {
  const m = url.match(/^data:([\w/+.-]+);base64,(.*)$/s);
  if (!m) throw new ImageError("bad upload");
  return { type: m[1], bytes: Buffer.from(m[2], "base64") };
}

/**
 * Download an image from the public internet. Redirects are followed by hand
 * so every hop is checked: covers never come from this machine or your LAN.
 */
async function fromUrl(url, { allowPrivate = false } = {}) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new ImageError("not a valid URL");
  }
  const signal = AbortSignal.timeout(20000);
  for (let hop = 0; ; hop++) {
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new ImageError("only http(s) image URLs work");
    if (!allowPrivate) await assertPublic(u.hostname);
    let res;
    try {
      res = await fetch(u, { headers: { "User-Agent": "ownshelf" }, redirect: "manual", signal });
    } catch {
      throw new ImageError(`couldn't download the cover: ${u.hostname} ${signal.aborted ? "took too long" : "didn't answer"}`);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      await res.body?.cancel();
      if (hop >= MAX_REDIRECTS) throw new ImageError("too many redirects");
      u = new URL(res.headers.get("location"), u);
      continue;
    }
    if (!res.ok) throw new ImageError(`couldn't download image (HTTP ${res.status})`);
    const type = (res.headers.get("content-type") || "").split(";")[0].trim();
    if (Number(res.headers.get("content-length")) > MAX_BYTES) {
      await res.body?.cancel();
      throw new ImageError("image is over 15 MB");
    }
    return { type, bytes: await readCapped(res) };
  }
}

/** Read a response body, giving up as soon as it passes MAX_BYTES. */
async function readCapped(res) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > MAX_BYTES) {
      await res.body.cancel().catch(() => {});
      throw new ImageError("image is over 15 MB");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function assertPublic(hostname) {
  const host = hostname.replace(/^\[|\]$/g, "");
  let addresses;
  try {
    addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new ImageError(`couldn't find ${host}`);
  }
  if (!addresses.length || addresses.some(({ address }) => isPrivate(address))) {
    throw new ImageError("image URLs must point to the public internet");
  }
}

/** Loopback, private, link-local, CGNAT, unspecified or multicast addresses. */
export function isPrivate(ip) {
  const v4 = ip.match(/^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/i);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const v6 = ip.toLowerCase();
  return v6 === "::" || v6 === "::1" || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || v6.startsWith("ff")
    || /^::ffff:[0-9a-f]+:[0-9a-f]+$/.test(v6); // IPv4-mapped in hex form: refuse rather than decode
}
