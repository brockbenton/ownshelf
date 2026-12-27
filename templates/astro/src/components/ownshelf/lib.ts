// Helpers shared by the library pages.
import { getCollection } from "astro:content";

export const url = (p: string) => import.meta.env.BASE_URL.replace(/\/$/, "") + p;

// Films, shows, albums, podcasts, games, channels and featured links live in src/data; any file may not exist yet.
const data = import.meta.glob<any[]>("/src/data/{films,tv,albums,podcasts,games,channels,videos}.json", { eager: true, import: "default" });
const file = (name: string): any[] => data[`/src/data/${name}.json`] ?? [];

/** Newest first by a date, anything undated last. */
export function newest<T>(items: T[], date: (x: T) => string | undefined): T[] {
  return [...items].sort((a, b) => String(date(b) ?? "").localeCompare(String(date(a) ?? "")));
}

export const films = newest(file("films"), (f) => f.watched);
// shows you're watching first, then the rest by when you finished them
export const shows = [
  ...newest(file("tv").filter((s) => s.status === "watching"), (s) => s.started),
  ...newest(file("tv").filter((s) => s.status !== "watching"), (s) => s.finished),
];
export const albums = newest(file("albums"), (a) => a.listened);
export const podcasts = newest(file("podcasts"), (p) => p.started);
export const games = file("games");
export const channels = newest(file("channels"), (c) => c.followed);
// featured links: SoundCloud in listening, videos in watching
const videos = newest(file("videos"), (v) => v.added);
export const featuredVideos = videos.filter((v) => v.provider !== "soundcloud");
export const featuredAudio = videos.filter((v) => v.provider === "soundcloud");

/** Markdown as a short plain line: links keep their words, marks go. */
export function plain(md: string, max = 240): string {
  const text = String(md ?? "").replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`#>~]+/g, "").replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1).replace(/\s+\S*$/, "") + "…" : text;
}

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
