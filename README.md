# shelfmark

shelfmark is a local admin for the books, films and games on your personal site. run it in your site's folder, search open library, tmdb and igdb, click add, and it pulls the cover and details for you. you fill in the parts only you know (dates, rating, notes) and it writes plain markdown and json into your repo, ready to commit. no database, no account, no platform. your library lives in your own files, and any static site (jekyll, astro, hugo) can render it.

## quick start

```sh
cd your-site
npx shelfmark init   # writes shelfmark.config.json and adds .env to .gitignore
npx shelfmark        # opens the admin at http://localhost:4321
```

Edit, then commit and push like any other change to your site.

## catalogs

| collection | catalog | key |
|---|---|---|
| books | [Open Library](https://openlibrary.org/developers/api) | none |
| films | [TMDB](https://www.themoviedb.org/settings/api) | `TMDB_TOKEN` (the API read access token) or `TMDB_API_KEY` |
| games | [IGDB](https://api-docs.igdb.com/#getting-started) | `IGDB_CLIENT_ID` and `IGDB_CLIENT_SECRET` from a Twitch app |
| games, without IGDB keys | Steam store search | none (Steam games only) |

Keys go in a `.env` file in your site folder, which never leaves your machine:

```sh
TMDB_TOKEN=eyJhbGciOi...
IGDB_CLIENT_ID=abc123
IGDB_CLIENT_SECRET=def456
```

You can always add something by hand, and every cover can be replaced by uploading a file or pasting an image URL.

## what it writes

Covers and posters are downloaded into your site, so nothing depends on someone else's image CDN.

A book, as `_books/the-road-to-serfdom.md`:

```markdown
---
title: "The Road to Serfdom"
author: "Friedrich A. Hayek"
shelf: "read"
started: "2026-12-01"
finished: "2026-12-19"
rating: 4
cover: "/assets/img/library/books/the-road-to-serfdom.jpg"
---

Your notes, in markdown.
```

A film, at the top of `_data/films.json`:

```json
{ "title": "Heat", "year": "1995", "watched": "2026-12-21", "poster": "/assets/img/library/films/heat.jpg", "tmdb_id": "949" }
```

Editing an item only touches the fields shelfmark knows about. Keys you added by hand, key order, and your notes are left alone.

## config

`shelfmark.config.json` lists your collections. Each one is either a folder of markdown files (`"format": "markdown"`, `"dir"`) or one JSON array (`"format": "json"`, `"file"`).

```json
{
  "language": "en",
  "collections": [
    {
      "id": "books",
      "label": "Books",
      "catalog": "openlibrary",
      "format": "markdown",
      "dir": "_books",
      "body": "notes",
      "subtitleField": "author",
      "images": { "dir": "assets/img/library/books" },
      "fields": [
        { "name": "title", "from": "title" },
        { "name": "author", "from": "creator" },
        { "name": "shelf", "type": "select", "options": ["currently-reading", "read"], "default": "currently-reading" },
        { "name": "started", "type": "date", "default": "today" },
        { "name": "rating", "type": "rating", "max": 5 },
        { "name": "cover", "type": "image", "from": "image" }
      ]
    }
  ]
}
```

| collection key | |
|---|---|
| `id`, `label` | url-safe id and display name |
| `catalog` | `openlibrary`, `tmdb`, `igdb` or `none` |
| `format` | `markdown` (one file per item, needs `dir`) or `json` (one array, needs `file`) |
| `body` | markdown only: label for the notes editor below the front matter |
| `insert` | json only: `start` (default, newest first) or `end` |
| `images.dir` / `images.url` | where covers are saved, and the url path your site serves them at (defaults to `/` + dir) |
| `titleField`, `subtitleField`, `imageField` | which fields to show in the grid |

| field key | |
|---|---|
| `name`, `label` | the key written to the file, and its label in the form |
| `type` | `text`, `textarea`, `number`, `date`, `select` (with `options`), `rating` (with `max`), `image`, `checklist`, `hidden` |
| `from` | fill from the catalog result: `title`, `creator`, `year`, `image`, `isbn`, `pages`, `description`, `id` |
| `default` | a value for new items, or `"today"` for dates |

`language` (default `en`) picks which edition's title and cover Open Library returns.

## safety

shelfmark only listens on `127.0.0.1`, only answers requests addressed to `localhost`, and requires a per-session token on every API call, so other sites open in your browser can't reach it. It refuses any path outside your site folder, and writes each file atomically.

## keyboard

`a` add · `/` filter · `⌘S` save · `esc` close

## roadmap

- importers: goodreads csv, letterboxd export, backloggd
- more catalogs: music (musicbrainz), tv (tmdb), podcasts
- optional hosted mode, to edit from your phone through the github api

## license

MIT
