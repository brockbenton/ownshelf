// Shared fetch helper for the catalogs.
/** fetch() with a timeout that throws on non-2xx. */
export async function getJson(url, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { "User-Agent": "shelfmark (+https://github.com/brockbenton/shelfmark)", ...init.headers },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
