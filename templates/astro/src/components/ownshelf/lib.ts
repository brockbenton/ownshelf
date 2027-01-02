// Helpers shared by the library pages.
import { getCollection } from "astro:content";

/** A site path, under the site's base. A link to another site stays as it is. */
export const url = (p: string) => (/^(https?:)?\/\//.test(p) ? p : import.meta.env.BASE_URL.replace(/\/$/, "") + p);

/** A date as "2026-11-20" text. YAML reads an unquoted date as a Date, and a bare year as a number. */
export const iso = (d: unknown): string => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d ?? ""));

// Films, shows, albums, podcasts, games, channels and featured links live in src/data; any file may not exist yet.
const data = import.meta.glob<any[]>("/src/data/{films,tv,albums,podcasts,games,channels,videos}.json", { eager: true, import: "default" });
const file = (name: string): any[] => data[`/src/data/${name}.json`] ?? [];

/** Newest first by a date, anything undated last. */
export function newest<T>(items: T[], date: (x: T) => unknown): T[] {
  return [...items].sort((a, b) => iso(date(b)).localeCompare(iso(date(a))));
}

// a watchlist isn't something you've watched: it stays off the page
export const films = newest(file("films").filter((f) => f.status !== "watchlist"), (f) => f.watched);
// shows you're watching first, then the rest by when you finished them
export const shows = [
  ...newest(file("tv").filter((s) => s.status === "watching"), (s) => s.started),
  ...newest(file("tv").filter((s) => s.status !== "watching" && s.status !== "watchlist"), (s) => s.finished),
];
export const albums = newest(file("albums"), (a) => a.listened);
export const podcasts = newest(file("podcasts"), (p) => p.started);
export const games = file("games");
export const channels = newest(file("channels"), (c) => c.followed);
// featured links, in watching
export const featuredVideos = newest(file("videos"), (v) => v.added);

/** Markdown as a short plain line: links keep their words, marks go. */
export function plain(md: string, max = 240): string {
  const text = String(md ?? "").replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`#>~]+/g, "").replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1).replace(/\s+\S*$/, "") + "…" : text;
}

export const books = () => getCollection("books");

export const words = (text?: string) => (text ?? "").trim().split(/\s+/).filter(Boolean).length;

/** A date for reading. One that isn't a whole date ("2026-11", or just a year) shows as it's written. */
export const fmt = (date: unknown, opts: Intl.DateTimeFormatOptions) =>
  /^\d{4}-\d{2}-\d{2}$/.test(iso(date)) ? new Date(iso(date) + "T00:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", ...opts }) : iso(date);

/** Keep order, group by a key: [[key, items], ...] */
export function groupBy<T>(items: T[], key: (x: T) => string): [string, T[]][] {
  const out = new Map<string, T[]>();
  for (const x of items) {
    const k = key(x);
    if (!out.has(k)) out.set(k, []);
    out.get(k)!.push(x);
  }
  return [...out];
}
