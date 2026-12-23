<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg">
    <img src="docs/logo.svg" width="64" height="64" alt="">
  </picture>
  <br>ownshelf
</h1>

<p align="center">
  <b>Your books, films and games, on your own site.</b><br>
  Search a catalog, click add, and ownshelf writes plain markdown and JSON into your repo, with the cover.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/ownshelf"><img src="https://img.shields.io/npm/v/ownshelf?color=1f4d3a&label=npm" alt="npm version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1f4d3a" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A520-1f4d3a" alt="Node 20 or newer">
</p>

<p align="center">
  <img src="docs/demo.gif" width="800" alt="Adding a book in ownshelf: search, pick a result, rate it, write a note, save.">
</p>

## Why

Goodreads and Letterboxd hold your reading and watching history on their terms, and the notes you write there live inside their walls. If you already have a personal site, that history can live there instead, as files you own.

ownshelf is the missing editor for that. It runs on your machine, searches public catalogs so you don't type metadata by hand, downloads covers into your site, and writes files your static site generator already knows how to render. There's no database, no account and no server to keep running.

## Quick start

```sh
cd your-site
npx ownshelf init   # config, .gitignore, and (for Jekyll) ready-made library pages
npx ownshelf        # opens the admin at http://localhost:4321
```

Add a few things, then commit and push like any other change. Your library is at `/library/`.

## What you get

**An admin** for each collection: a cover grid you can filter, catalog search with covers, a form for the parts only you know (dates, rating, notes in markdown), milestone checklists for games, and a cover picker that shows every edition it can find with its resolution.

**Pages for your site.** On a Jekyll site, `ownshelf init` adds a reading timeline (covers grow with how much you've written), a page for every book with your notes, a poster grid for films, and a games page with progress bars. They're plain Liquid and CSS, yours to restyle.

<table>
  <tr>
    <td width="50%"><img src="docs/site-reading.png" alt="Reading timeline, grouped by year"></td>
    <td width="50%"><img src="docs/site-book.png" alt="A book page with cover, dates, rating and notes"></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/site-watching.png" alt="Film poster grid with watch dates"></td>
    <td width="50%"><img src="docs/site-playing-dark.png" alt="Games in progress with milestones, in dark mode"></td>
  </tr>
</table>

## Catalogs

| collection | searches | key |
|---|---|---|
| books | [Open Library](https://openlibrary.org/developers/api), with covers from Apple Books | none |
| films | [TMDB](https://www.themoviedb.org/settings/api) | `TMDB_TOKEN` (free) |
| games | [IGDB](https://api-docs.igdb.com/#getting-started) | `IGDB_CLIENT_ID` and `IGDB_CLIENT_SECRET` from a free Twitch app |
| games, without IGDB keys | Steam store | none (Steam games only) |

Keys go in `.env` in your site folder. `init` adds it to `.gitignore`, and ownshelf never sends it anywhere except the catalog it belongs to.

```sh
TMDB_TOKEN=your-tmdb-key
IGDB_CLIENT_ID=your-twitch-client-id
IGDB_CLIENT_SECRET=your-twitch-client-secret
```

TMDB's short "API Key" and long "Read Access Token" both work. Anything can also be added by hand, and any cover can be replaced by upload or URL.

## Your files

A book is one markdown file, `_books/dune.md`:

```markdown
---
title: "Dune"
author: "Frank Herbert"
shelf: "read"
finished: "2026-11-20"
rating: 5
cover: "/assets/img/library/books/dune.jpg"
---

Herbert builds a world where water is the currency of life...
```

Films and games are JSON arrays, newest first, in `_data/films.json` and `_data/games.json`. Covers are saved under `assets/img/library/`.

Editing only touches the fields ownshelf manages. Keys you've added by hand, key order and your notes are preserved, every write is atomic, and strings are always quoted so YAML parsers read dates consistently.

## Configuration

`ownshelf.config.json` describes each collection: where it lives, which catalog to search, and the form fields. `init` writes a starter you can edit.

```json
{
  "collections": [
    {
      "id": "books",
      "label": "Books",
      "catalog": "openlibrary",
      "format": "markdown",
      "dir": "_books",
      "body": "notes",
      "images": { "dir": "assets/img/library/books" },
      "fields": [
        { "name": "title", "from": "title" },
        { "name": "author", "from": "creator" },
        { "name": "shelf", "type": "select", "options": ["currently-reading", "read"] },
        { "name": "started", "type": "date", "default": "today" },
        { "name": "rating", "type": "rating", "max": 5 },
        { "name": "cover", "type": "image", "from": "image" }
      ]
    }
  ]
}
```

<details>
<summary><b>All options</b></summary>

| collection | |
|---|---|
| `id`, `label` | URL-safe id and display name |
| `catalog` | `openlibrary`, `tmdb`, `igdb` or `none` |
| `format` | `markdown` (one file per item, needs `dir`) or `json` (one array, needs `file`) |
| `body` | markdown only: label for the notes editor |
| `insert` | json only: `start` (default, newest first) or `end` |
| `images.dir`, `images.url` | where covers are saved, and the URL path your site serves them from (defaults to `/` + dir) |
| `titleField`, `subtitleField`, `imageField` | which fields the grid shows |

| field | |
|---|---|
| `name`, `label` | the key written to the file, and its label in the form |
| `type` | `text`, `textarea`, `number`, `date`, `select` (with `options`), `rating` (with `max`), `image`, `checklist`, `hidden` |
| `from` | prefill from the catalog: `title`, `creator`, `year`, `image`, `isbn`, `pages`, `description`, `id` |
| `default` | a value for new items, or `"today"` for dates |

Top level: `language` (default `en`) picks which edition's title and cover Open Library returns.

</details>

## Commands

```text
ownshelf [--dir <site>] [--port <n>] [--no-open]   open the admin
ownshelf init [--dir <site>] [--templates jekyll|none]
```

In the admin: `a` add, `/` filter, `⌘S` save, `esc` close.

## Privacy and safety

ownshelf only listens on `127.0.0.1`, only answers requests addressed to `localhost`, and requires a per-session token on every API call, so other sites open in your browser can't reach it. It never reads or writes outside your site folder. The only network requests it makes are catalog searches and cover downloads you ask for.

## Roadmap

- Importers for Goodreads, Letterboxd and Backloggd exports
- Templates for Astro and Hugo
- More collections: music (MusicBrainz), TV, podcasts
- An optional hosted mode for editing from your phone through the GitHub API

## Contributing

Issues and pull requests are welcome. `npm test` runs the test suite; `node bin/ownshelf.js --dir path/to/a/site` runs a local checkout.

## License

[MIT](LICENSE)
