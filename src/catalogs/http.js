// Shared fetch helper for the catalogs.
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

/**
 * A page's HTML, for catalogs that read a page's meta tags. Throws on
 * non-2xx. Returns { text, url }, `url` being where redirects ended up.
 */
export async function getText(url, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { "User-Agent": "Mozilla/5.0 (compatible; ownshelf; +https://github.com/brockbenton/ownshelf)", ...init.headers },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { text: await res.text(), url: res.url || String(url) };
}
