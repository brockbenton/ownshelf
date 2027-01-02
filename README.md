<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg">
    <img src="docs/logo.svg" width="64" height="64" alt="">
  </picture>
  <br>ownshelf
</h1>

<p align="center">
  <b>Your books, films, shows, music, and games, on your own site.</b><br>
  Search a catalog, click add, and ownshelf writes plain markdown and JSON into your repo, with the cover.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/ownshelf"><img src="https://img.shields.io/npm/v/ownshelf?color=1f4d3a&label=npm" alt="npm version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1f4d3a" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A522-1f4d3a" alt="Node 22 or newer">
</p>

<p align="center">
  <img src="docs/demo.gif" width="800" alt="Adding Siddhartha in ownshelf: search, mark it read, rate it five stars, write a markdown note, save, then refresh the site’s library and it’s there.">
</p>

## Why

Goodreads and Letterboxd hold your reading and watching history on their terms, and the notes you write there live inside their walls. If you already have a personal site, that history can live there instead, as files you own.

ownshelf is the missing editor for that. It runs on your machine, searches public catalogs so you don't type metadata by hand, downloads covers into your site, and writes files your static site generator already knows how to render. There's no database, no account and no server to keep running.

## Quick start

```sh
cd your-site
npx ownshelf init   # asks which collections and library pages you want, then writes them
npx ownshelf import goodreads_library_export.csv   # optional: bring your history with you
npx ownshelf        # opens the admin at http://localhost:4321
```

`init` lists eight collections (books, films, TV, albums, podcasts, games, channels and featured links) and lets you leave some out. To choose without being asked, name them: `npx ownshelf init --collections books,films`.

Add a few things, then commit and push like any other change. Your library is at `/library/`.

To skip that step, add `"publish": "push"` to `ownshelf.config.json`. The admin then commits and pushes what you save, about 20 seconds after your last change. It only commits files it wrote, and never pushes your own unpushed commits. `"publish": "commit"` commits without pushing.

## What you get

**An admin** for each collection: a cover grid, catalog search that forgives typos, a form for the parts only you know (dates, rating, milestones), a markdown notes editor, and a cover picker.

**Pages for your site.** `ownshelf init` adds four rooms under `/library/`:

- **reading:** a timeline where covers grow with how much you've written, plus a page for every book
- **watching:** shows, films by year, the channels you follow and the videos you've featured
- **listening:** podcasts, and albums by year
- **playing:** games in progress with their milestones, and finished games

They're plain templates and one stylesheet, yours to restyle.

<a id="updating-your-library-pages"></a>
ownshelf never changes pages it has already made. To get a newer version of one, delete it along with the `ownshelf` folder of parts beside your templates (`_includes/ownshelf`, `layouts/partials/ownshelf` or `src/components/ownshelf`), then run `npx ownshelf init --templates <your generator>`, which adds back what's missing. If you've restyled them, keep a copy first.

| site | detected by | books | everything else | covers |
|---|---|---|---|---|
| Jekyll | `_config.yml` or `_config.yaml` | `_books/` | `_data/*.json` | `assets/img/library/` |
| Hugo 0.156+ | `hugo.toml`, `hugo.yaml`, `hugo.json` or `config.toml` | `content/library/reading/` | `data/*.json` | `static/img/library/` |
| Astro 5+ | `astro.config.*` | `src/content/books/` | `src/data/*.json` | `public/img/library/` |
| Eleventy 3 | `eleventy.config.*`, `.eleventy.js` | `library/reading/` | `_data/*.json` | `img/library/` |

Hugo pages fill your theme's `main` block. Astro and Eleventy pages come with a small layout to swap for your own. In a folder with no site yet, `init` uses Jekyll's folders unless you name another generator, like `--templates hugo`. On any other generator, `npx ownshelf init --templates none` writes just the config, and [your files](#your-files) are easy to render yourself.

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

## Bring your history

Click **import** in the admin and pick a file, or drop one anywhere on the page. From the terminal, it's `npx ownshelf import <file>`.

| from | how to get it |
|---|---|
| Goodreads | My Books → Import and export → Export library |
| Letterboxd | Settings → Data → Export your data (the zip, or any one CSV from it) |
| Podcast apps | your app's settings → Export OPML (Overcast: Account → All data, which also says what you've played) |
| Spotify | Account → Privacy settings → Download your data |
| Apple Music | on a Mac: File → Library → Export Library… |
| ListenBrainz | `npx ownshelf import listenbrainz --user <name>` |
| Audible | [Libation](https://getlibation.com): Export library, or OpenAudible: File → Export to CSV |
| Kindle | the bookmarklet in the admin's import dialog |
| Steam | the Steam tile in the import dialog, or `npx ownshelf import steam` |
| YouTube | [Google Takeout](https://takeout.google.com) → YouTube and YouTube Music → subscriptions |
| Anything else | a CSV with a title column: `npx ownshelf import games.csv --into games` |

### The inbox

Everything lands in an inbox first, so you choose what goes on your site.

- Rows are ranked, with the reasons under each title. Ones you've finished, rated or reviewed start ticked; watchlists and unread books don't.
- The export's own shelves and lists are down the side. Click one to see just those.
- **keep selected** adds the ticked rows to your collection, with covers. **skip unselected** hides the rest, and they stay hidden when you import again. Bring them back from **skipped**.
- A status your collection doesn't have gets a menu, where you can pick one of yours or add a new one.
- Importing twice is safe: what you already have is left out.

The inbox lives in `.ownshelf/` in your site folder, which `init` adds to `.gitignore`.

To skip it, `--direct` writes everything that fits straight into the collection. `--dry-run` shows what an import would do without writing anything.

### Notes on each source

<details>
<summary><b>Goodreads and Letterboxd</b></summary>

- Reviews become your notes. Goodreads' private notes are never imported.
- Goodreads shelves and Letterboxd lists are kept if your collection has a field named `tags` or `lists`.
- The starter films collection has no status, so a watchlist film kept there would look watched, and the inbox won't let you keep it. To keep your watchlist, add this to the collection's `fields`. Watchlist films stay off your library pages.

  ```json
  { "name": "status", "type": "select", "options": ["watched", "watchlist"], "default": "watched" }
  ```

  Library pages made by ownshelf 0.4.0 or earlier show every film as watched: [update them](#updating-your-library-pages).

</details>

<details>
<summary><b>Spotify, Apple Music and ListenBrainz</b></summary>

- **Spotify** sends two zips, weeks apart. Import each as it arrives: the second adds to the first. Only the extended streaming history says which album a song is on.
- **Apple Music** songs are grouped into albums and ranked by plays. Films, TV, music videos and voice memos are left out.
- **ListenBrainz** stats are public, so there's no key. Albums with fewer than 5 plays are left out. It can import your Last.fm history (Settings → Import listens) and record Spotify from then on (Settings → Connect services).
- `import listenbrainz --boost` adds its play counts to albums already in your inbox, and nothing new.

</details>

<details>
<summary><b>Audible and Kindle</b></summary>

- **Audible**: only Libation says which books you've finished. Add `narrator` or `format` fields to your books collection to keep those.
- **Kindle** has no export. Drag **ownshelf: Kindle** from the import dialog to your bookmarks bar, then click it on [read.amazon.com/kindle-library](https://read.amazon.com/kindle-library) for your books, or [read.amazon.com/notebook](https://read.amazon.com/notebook) for your highlights. Drop the file it saves on the admin.
- Highlights go under a "## Highlights" heading in the book's notes. Importing again replaces that section and leaves the rest alone.
- The bookmarklet runs in your own browser and sends nothing anywhere. ownshelf never sees your Amazon sign-in.

</details>

<details>
<summary><b>Steam</b></summary>

- Put `STEAM_API_KEY` ([get one free](https://steamcommunity.com/dev/apikey)) and `STEAM_ID` (your SteamID64 or profile URL) in `.env`, and set your profile's **Game details** to public.
- Games with 90% of their achievements come in as finished, ones played in the past 60 days as playing, and ones never started as backlog. Steam can't tell for the rest, so the inbox asks.
- Tick **achievements as milestones** on a row to fill the game's milestones from its achievements.
- Backlog games stay off your library pages.

</details>

<details>
<summary><b>YouTube and other channels</b></summary>

- Pick **history** in Takeout too, and the channels you watch most rank first. Only the counts are kept.
- Other sites have no export. In **Channels**, click **add** and paste a link from Rumble, Odysee, BitChute, Nebula, Twitch, Kick or a PeerTube site.
- A site set up before channels existed can add them with `npx ownshelf init --collections channels`.

</details>

<details>
<summary><b>Any other CSV</b></summary>

Columns are read by name: `title` or `name`, `author`, `director` or `developer`, `rating`, `status`, `started`, `finished`, `review` and so on. 10- and 100-point ratings become whole stars out of 5 (7 of 10 is 4), and "Completed" fits a `finished` status.

</details>

## Catalogs

| catalog | searches | key |
|---|---|---|
| `openlibrary` | books, from [Open Library](https://openlibrary.org/developers/api) | none |
| `tmdb`, `tmdb-tv` | films and TV, from [TMDB](https://www.themoviedb.org/settings/api) | `TMDB_TOKEN` (free) |
| `igdb` | games, from [IGDB](https://api-docs.igdb.com/#getting-started), or the Steam store without keys | `IGDB_CLIENT_ID` and `IGDB_CLIENT_SECRET` from a free Twitch app |
| `musicbrainz` | albums, from [MusicBrainz](https://musicbrainz.org/doc/MusicBrainz_API) | none |
| `applepodcasts` | podcasts, from Apple Podcasts | none |
| `channels` | nothing: paste a channel's link | none |
| `oembed` | nothing: paste a YouTube or Vimeo video's link | none |

Keys go in `.env` in your site folder:

```sh
TMDB_TOKEN=your-tmdb-key
IGDB_CLIENT_ID=your-twitch-client-id
IGDB_CLIENT_SECRET=your-twitch-client-secret
STEAM_API_KEY=your-steam-web-api-key
STEAM_ID=your-steamid64-or-profile-url
```

The starter config has a collection for each. Leave out the ones you don't want when `init` asks, or delete them from `ownshelf.config.json` later. You can also add anything by hand, and replace any cover by upload or URL.

**Featured links** are videos you want to point people to. They show on your watching page as thumbnails that link to the original, so your pages don't load anyone's player.

## Your files

On Jekyll, a book is one markdown file, `_books/dune.md`:

```markdown
---
title: "Dune"
author: "Frank Herbert"
shelf: "read"
finished: "2026-11-20"
rating: 5
cover: "/assets/img/library/books/dune.jpg"
---

Herbert builds a world where water is the currency of life…
```

Films, TV, albums, podcasts and games are JSON arrays, newest first, in `_data/films.json`, `_data/tv.json` and so on, with your notes in each item's `notes` key. Covers are saved under `assets/img/library/`.

Editing only changes the fields you touch. Keys you've added by hand, their order, comments in front matter and your notes stay as they were.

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
        { "name": "shelf", "type": "select", "options": ["currently-reading", "read", "to-read"] },
        { "name": "started", "type": "date", "default": "today" },
        { "name": "rating", "type": "rating" },
        { "name": "cover", "type": "image", "from": "image" }
      ]
    }
  ]
}
```

To drop a field you don't show on your site, like `started` or `finished`, delete it from `fields`. The form and imports stop asking for it, and values already in your files are left alone.

Run `npx ownshelf init` again after updating ownshelf to see what the starter config has that yours doesn't. It offers each missing collection, and any fields or options your collections lack (like a `backlog` status for games). Your collections, folders and items stay as they are, and the old config is kept as `ownshelf.config.json.bak`. Without the questions:

```sh
npx ownshelf init --add-missing                     # every collection you don't have
npx ownshelf init --collections channels,videos     # only these
npx ownshelf init --add-fields --collections games  # the fields and options games lacks
```

<details>
<summary><b>All options</b></summary>

| collection | |
|---|---|
| `id`, `label` | URL-safe id and display name |
| `catalog` | `openlibrary`, `tmdb`, `tmdb-tv`, `igdb`, `musicbrainz`, `applepodcasts`, `channels`, `oembed` or `none` |
| `format` | `markdown` (one file per item, needs `dir`) or `json` (one array, needs `file`) |
| `body` | label for the notes editor (default `notes`), or `false` to hide it. Markdown keeps notes in the file body, json in each item's `notes` key |
| `insert` | json only: `start` (default, newest first) or `end` |
| `images.dir`, `images.url` | where covers are saved, and the URL path your site serves them from (defaults to `/` + dir) |
| `titleField`, `subtitleField`, `imageField` | which fields the grid shows |
| `aspect` | cover shape, like `"2/3"` (default) or `"1/1"` (default for music, podcasts and channels) |

| field | |
|---|---|
| `name`, `label` | the key written to the file, and its label in the form |
| `type` | `text`, `textarea`, `number`, `date`, `select` (with `options`), `rating` (whole stars out of 5), `image`, `checklist`, `url`, `hidden` |
| `from` | prefill from the catalog: `title`, `creator`, `year`, `image`, `isbn`, `pages`, `description`, `id`, `url`; channels also give `site` and `channel_id`, and featured links `provider` |
| `default` | a value for new items, or `"today"` for dates |

Top level: `language` (default `en`) picks which edition's title and cover Open Library returns. `publish` is `"push"` (commit and push saves automatically), `"commit"` (commit only) or left out (you commit yourself).

</details>

## Commands

```text
ownshelf [--dir <site>] [--port <n>] [--no-open]
ownshelf init [--dir <site>] [--templates jekyll|hugo|astro|eleventy|none]
              [--collections <a,b>] [--add-missing] [--add-fields]
ownshelf import <file | source> [--into <collection>] [--from <source>] [--user <name>]
                [--boost] [--direct] [--dry-run] [--no-covers]
```

`ownshelf --help` explains each one.

| key | in the admin |
|---|---|
| `a` or `n` | add |
| `/` | filter |
| `⌘S` or `ctrl+S` | save |
| `esc` | close |
| `j` `k`, `x`, `enter` | in the inbox: move, tick, keep |

## Privacy and safety

- **Local only.** The admin listens on `127.0.0.1`, answers only requests addressed to `localhost`, and requires a per-session token on every API call, so other sites open in your browser can't reach it.
- **Your folder only.** It never reads or writes outside your site folder.
- **Imports stay private until you keep them.** The import inbox lives in `.ownshelf/`, which `init` adds to `.gitignore`.
- **Few network requests.** Only catalog searches, covers and the accounts you import from. The inbox looks covers up as you scroll. A search that finds nothing is sent to Wikipedia once, to check the spelling.
- **Safe downloads.** Covers are capped at 15 MB and never fetched from loopback or private-network addresses, including through redirects.
- **Keys stay put.** API keys live in `.env`, which `init` adds to `.gitignore`, and each key is only sent to its own catalog.

## How it works

ownshelf is a Node CLI with one dependency (`yaml`). It starts a small local server, and the admin is a framework-free page that talks to it. Each catalog and import source is one file, in `src/catalogs/` and `src/sources/`, that turns what it reads into a common shape.

## Contributing

Issues and pull requests are welcome. `npm test` runs the test suite; `node bin/ownshelf.js --dir path/to/a/site` runs a local checkout.

## License

[MIT](LICENSE). The admin bundles the Schibsted Grotesk font under the SIL Open Font License; see `ui/fonts/`.
