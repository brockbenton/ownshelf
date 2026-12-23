// Helpers shared by the library pages.
import { getCollection } from "astro:content";

export const url = (p: string) => import.meta.env.BASE_URL.replace(/\/$/, "") + p;

// Films, shows, albums, podcasts and games live in src/data; any file may not exist yet.
const data = import.meta.glob<any[]>("/src/data/{films,tv,albums,podcasts,games}.json", { eager: true, import: "default" });
const file = (name: string): any[] => data[`/src/data/${name}.json`] ?? [];
export const films = file("films");
export const shows = file("tv");
export const albums = file("albums");
export const podcasts = file("podcasts");
export const games = file("games");

export const books = () => getCollection("books");

export const words = (text?: string) => (text ?? "").trim().split(/\s+/).filter(Boolean).length;

export const fmt = (iso: string, opts: Intl.DateTimeFormatOptions) =>
  new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", ...opts });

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
