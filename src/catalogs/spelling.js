// "Did you mean": when a catalog finds nothing, Wikipedia's search usually
// knows the intended spelling ("heated rivelry" → "heated rivalry"). Its
// titles cover books, films, shows, albums, games and podcasts, so one
// corrector serves every catalog. Only searches that found nothing get here.
import { getJson } from "./http.js";

/** Edit distance, for "is this top hit just the query spelled right?" and mistyped options. */
export function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length];
}

const norm = (s) => s.toLowerCase().replace(/\s*\(.*?\)\s*/g, " ").replace(/\s+/g, " ").trim();

/** A respelled query, or null when there's nothing better to try. */
export async function suggest(query) {
  const q = norm(query);
  if (q.length < 3) return null;
  const params = new URLSearchParams({
    action: "query", list: "search", srsearch: q, srinfo: "suggestion",
    srlimit: "1", srprop: "", format: "json",
  });
  const data = await getJson(`https://en.wikipedia.org/w/api.php?${params}`);
  const suggestion = data?.query?.searchinfo?.suggestion;
  if (suggestion && norm(suggestion) !== q) return norm(suggestion);
  // no suggestion, but the top article may be the query spelled right ("severence" → "Severance")
  const top = norm(data?.query?.search?.[0]?.title ?? "");
  if (top && top !== q && distance(top, q) <= Math.max(1, Math.floor(q.length / 5))) return top;
  return null;
}
