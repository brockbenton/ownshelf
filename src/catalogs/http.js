// Shared fetch helper for the catalogs.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPrivate } from "../images.js";

/** fetch() with a timeout that throws on non-2xx. */
export async function getJson(url, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { "User-Agent": "ownshelf (+https://github.com/brockbenton/ownshelf)", ...init.headers },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const MAX_PAGE = 5 * 1024 * 1024;
const MAX_HOPS = 5;
const NOT_PUBLIC = "links must point to the public internet";

/** Refuse this machine and the local network, as cover downloads do. */
async function assertPublic(hostname) {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (/^localhost$|\.(localhost|local|internal|lan|home)$/i.test(host)) throw new Error(NOT_PUBLIC);
  if (!isIP(host) && !host.includes(".")) throw new Error(NOT_PUBLIC);
  // a name that doesn't resolve fails at fetch; one that resolves has to be public
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true, verbatim: true }).catch(() => []);
  if (addresses.some(({ address }) => isPrivate(address))) throw new Error(NOT_PUBLIC);
}

/** A response's text, giving up past MAX_PAGE. */
async function readText(res) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > MAX_PAGE) {
      await res.body.cancel().catch(() => {});
      throw new Error("that page is over 5 MB");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * A page's HTML, for catalogs that read a page's meta tags. Throws on
 * non-2xx. Returns { text, url }, `url` being where redirects ended up.
 * Redirects are followed by hand so every hop is checked: like covers,
 * pages never come from this machine or the local network. At most 5 MB is read.
 */
export async function getText(url, init = {}) {
  let u = new URL(url);
  const signal = AbortSignal.timeout(15000);
  for (let hop = 0; ; hop++) {
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("only http(s) links work");
    await assertPublic(u.hostname);
    const res = await fetch(u, {
      ...init,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; ownshelf; +https://github.com/brockbenton/ownshelf)", ...init.headers },
      redirect: "manual",
      signal,
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      await res.body?.cancel();
      if (hop >= MAX_HOPS) throw new Error("too many redirects");
      u = new URL(res.headers.get("location"), u);
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { text: await readText(res), url: String(u) };
  }
}
