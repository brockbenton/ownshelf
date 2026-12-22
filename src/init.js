// `shelfmark init`: writes a starter config for a Jekyll-style site.
import { readFile, writeFile, appendFile } from "node:fs/promises";
import path from "node:path";
import { CONFIG_FILE } from "./config.js";

export const STARTER = {
  collections: [
    {
      id: "books",
      label: "Books",
      catalog: "openlibrary",
      format: "markdown",
      dir: "_books",
      body: "notes",
      subtitleField: "author",
      images: { dir: "assets/img/library/books" },
      fields: [
        { name: "title", from: "title" },
        { name: "author", from: "creator" },
        { name: "shelf", type: "select", options: ["currently-reading", "read"], default: "currently-reading" },
        { name: "started", type: "date", default: "today" },
        { name: "finished", type: "date" },
        { name: "rating", type: "rating", max: 5 },
        { name: "pages", type: "number", from: "pages" },
        { name: "published", from: "year" },
        { name: "isbn", from: "isbn" },
        { name: "cover", type: "image", from: "image" },
      ],
    },
    {
      id: "films",
      label: "Films",
      catalog: "tmdb",
      format: "json",
      file: "_data/films.json",
      subtitleField: "year",
      images: { dir: "assets/img/library/films" },
      fields: [
        { name: "title", from: "title" },
        { name: "year", label: "released", from: "year" },
        { name: "watched", type: "date", default: "today" },
        { name: "poster", type: "image", from: "image" },
        { name: "tmdb_id", type: "hidden", from: "id" },
      ],
    },
    {
      id: "games",
      label: "Games",
      catalog: "igdb",
      format: "json",
      file: "_data/games.json",
      subtitleField: "status",
      images: { dir: "assets/img/library/games" },
      fields: [
        { name: "title", from: "title" },
        { name: "description", type: "textarea" },
        { name: "status", type: "select", options: ["playing", "finished", "dropped"], default: "playing" },
        { name: "started", type: "date", default: "today" },
        { name: "finished", type: "date" },
        { name: "cover", type: "image", from: "image" },
        { name: "milestones", type: "checklist" },
      ],
    },
  ],
};

export async function init(root) {
  const file = path.join(root, CONFIG_FILE);
  try {
    await readFile(file);
    return { created: false, file };
  } catch {
    // doesn't exist yet
  }
  await writeFile(file, JSON.stringify(STARTER, null, 2) + "\n");

  // Make sure API keys in .env never get committed.
  const ignore = path.join(root, ".gitignore");
  const current = await readFile(ignore, "utf8").catch(() => "");
  if (!current.split(/\r?\n/).some((l) => /^\/?\.env\s*$/.test(l.trim()))) {
    await appendFile(ignore, `${current && !current.endsWith("\n") ? "\n" : ""}.env\n`);
  }
  return { created: true, file };
}
