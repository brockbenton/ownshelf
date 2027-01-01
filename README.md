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
npx ownshelf init   # config, .gitignore, and ready-made library pages for Jekyll, Hugo, Astro or Eleventy
npx ownshelf import goodreads_library_export.csv   # optional: bring your history with you
npx ownshelf        # opens the admin at http://localhost:4321
```

Add a few things, then commit and push like any other change. Your library is at `/library/`.

To skip that step, add `"publish": "push"` to `ownshelf.config.json`. The admin then commits what you save and pushes it about 20 seconds after your last change, so a few quick edits go out as one commit and one deploy. It commits only the files the admin itself wrote, never anything else you're working on, even in the same folders. It pushes only its own commits: if your branch has unpushed commits of yours, it commits and leaves the push to you. Saves a restart interrupts go out when the admin starts again. The header shows when a push is waiting, when it went through, or why it couldn't (click to retry), and ctrl+c sends anything still waiting before it stops. `"publish": "commit"` commits without pushing.

## What you get

**An admin** for each collection: a cover grid you can filter, catalog search that forgives typos, a form for the parts only you know (dates, rating, milestones for games), a markdown notes editor with preview on everything, and a cover picker that shows every edition it can find with its resolution.

**Pages for your site.** `ownshelf init` adds four rooms under `/library/`:

- **reading:** a timeline where covers grow with how much you've written, plus a page for every book with your notes
- **watching:** shows you're watching or finished, films by the year you saw them, the channels you follow on YouTube, Rumble, Twitch and the like, as round avatars linked to each channel, and the videos you've featured
- **listening:** podcasts you follow and albums by year, with square art. It only shows up in the nav once you've added one.
- **playing:** games in progress with milestone progress, and finished games

They're plain templates and one stylesheet, yours to restyle.

| site | detected by | books | everything else | covers |
|---|---|---|---|---|
| Jekyll | `_config.yml` or `_config.yaml` | `_books/` | `_data/*.json` | `assets/img/library/` |
| Hugo 0.156+ | `hugo.toml`, `hugo.yaml`, `hugo.json` or `config.toml` | `content/library/reading/` | `data/*.json` | `static/img/library/` |
| Astro 5+ | `astro.config.*` | `src/content/books/` | `src/data/*.json` | `public/img/library/` |
| Eleventy 3 | `eleventy.config.*`, `.eleventy.js` | `library/reading/` | `_data/*.json` | `img/library/` |

Hugo templates fill your theme's `main` block. Astro pages use a small `OwnshelfLayout.astro` and Eleventy pages a small `ownshelf/base.njk`; swap in your own layout when you're ready. Eleventy paths follow your `dir.input`, and `init` adds the two passthrough copies Eleventy needs to your config. On any other generator, `ownshelf init --templates none` writes just the config, and the files are easy to render yourself (see [Your files](#your-files)).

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

```sh
npx ownshelf import goodreads_library_export.csv     # Goodreads: My Books → Import and export → Export library
npx ownshelf import letterboxd-export.zip            # Letterboxd: Settings → Data → Export your data
npx ownshelf import overcast.opml                    # any podcast app: its settings → Export OPML (Overcast: Account → All data)
npx ownshelf import my_spotify_data.zip              # Spotify: Account → Privacy settings → Download your data
npx ownshelf import Library.xml                      # Apple Music on a Mac: File → Library → Export Library…
npx ownshelf import listenbrainz --user <name>       # your most played albums on ListenBrainz (or LISTENBRAINZ_USER)
npx ownshelf import libation-export.csv              # Audible, through Libation: Export library (or OpenAudible: File → Export to CSV)
npx ownshelf import ownshelf-kindle.json             # Kindle: the bookmarklet from the admin's import dialog, on read.amazon.com
npx ownshelf import games.csv --into games           # Backloggd, Backloggery, StoryGraph, a spreadsheet…
npx ownshelf import steam                            # the games you own on Steam (STEAM_API_KEY and STEAM_ID in .env)
npx ownshelf import takeout-20260101T000000Z-001.zip # YouTube: takeout.google.com → YouTube and YouTube Music → subscriptions (and history)
```

Or click **import** in the admin and pick the file, or drop it anywhere on the page.

ownshelf recognizes Goodreads and Letterboxd exports (the whole zip, or a single diary, watched, watchlist, ratings, reviews or list CSV), and podcast subscriptions as OPML from Overcast, Pocket Casts, Castro, AntennaPod, Podcast Addict and the rest. Overcast's **All data** export also says which episodes you've played, so shows you actually listen to rank first.

**Spotify** sends two zips: your account data within a few days, and your extended streaming history within 30 days. Import each when it arrives (or any JSON file from them). Saved albums go to your albums inbox and followed shows to your podcasts inbox, ranked by how much you played them. Albums you played through several times without saving come in too. Importing the second zip adds to what the first said. The account-data music history doesn't say which album a song is on, so it's left out, and the import says so: the extended history has albums.

**Apple Music** (or iTunes on Windows) exports your library as `Library.xml`. Songs are grouped into albums, ranked by how often you've played them, with your ratings counted too. An album with only one song in your library ranks low. Podcast episodes go to your podcasts inbox; films, TV, music videos and voice memos are left out. Without a Mac, you can request your Apple Media Services data at privacy.apple.com, but ownshelf doesn't read that yet.

**ListenBrainz** is a free, open record of what you listen to, run by MetaBrainz (the nonprofit behind MusicBrainz). Its stats are public, so `import listenbrainz --user <name>` needs no key. You get your most played albums of all time, ranked against each other: your top tenth ranks highest, and albums you've played fewer than 5 times are left out. ListenBrainz keeps stats for your top 1,000 albums, and it recalculates them now and then, so a new account may need to wait a day.

- **Bring your Last.fm history:** in ListenBrainz, open Settings → Import listens and import from Last.fm. It copies your whole scrobble history.
- **Keep it going:** in Settings → Connect services, connect Spotify, and ListenBrainz records what you play from then on.
- **Boost what's already in your inbox:** `import listenbrainz --boost` adds ListenBrainz's play counts to albums already waiting in your albums inbox, from Spotify, Apple Music or a CSV, and ranks them higher when you've played them a lot. It adds nothing new. Albums are matched by MusicBrainz id, then by artist and title ("(Deluxe Edition)" and the like don't stop a match).

**Audible** has no export of its own, but two desktop apps that download your library write one. [Libation](https://getlibation.com) (free, open source) exports a CSV that says which audiobooks you've finished and how you rated them: finished ones rank first, and ones you own but haven't started rank low, as do Audible Plus titles and podcasts. OpenAudible's CSV comes in too, though it doesn't say what you've finished. Narrators and an "audiobook" format are kept if your books collection has `narrator` or `format` fields.

**Kindle** has no export either, so the admin's import dialog hands out a bookmarklet: drag **ownshelf: Kindle** to your bookmarks bar, open [read.amazon.com/kindle-library](https://read.amazon.com/kindle-library) and click it. It reads your library in your own signed-in browser and saves `ownshelf-kindle.json`; drop that on the admin. Books you've read most of rank first; samples and Kindle Unlimited borrows you never opened rank lowest, and personal documents are left out. Click it on [read.amazon.com/notebook](https://read.amazon.com/notebook) instead and it saves your highlights from the Kindle apps as `ownshelf-kindle-highlights.json`. For a book already in your collection, the inbox offers to **add its highlights to your notes**: they go under a "## Highlights" heading, in reading order with your notes under them, and importing again later replaces that section. The rest of your notes stay as they were. The bookmarklet only runs on read.amazon.com, and it sends nothing anywhere: ownshelf never sees your Amazon sign-in.
**Steam** has an API instead of an export: put `STEAM_API_KEY` (free, from [steamcommunity.com/dev/apikey](https://steamcommunity.com/dev/apikey)) and `STEAM_ID` (your SteamID64, or your profile's URL, `steamcommunity.com/id/<name>` or `/profiles/<id>`) in `.env`, then run `import steam` or click the Steam tile in the import dialog. Your profile's **Game details** must be public (Profile → Edit Profile → Privacy Settings). Every game you own comes in, ranked by playtime and achievements: finished or over half the achievements ranks highest, then over 10 hours, then 1–10 hours; games you never started rank lowest. Games with 90% of their achievements are marked finished, games played in the past 60 days playing, and games you never started go on your backlog. The rest get a status picker in triage, since Steam can't tell a game you finished from one you put down. New sites have a `backlog` status for games; like want-to-read books, backlog games stay off the library pages. A game with achievements gets an **achievements as milestones** tick in triage: tick it, and keeping the game fills its milestones checklist with the achievement names, ticked where you've earned them.

**YouTube** channels you subscribe to come from [Google Takeout](https://takeout.google.com): deselect everything, select **YouTube and YouTube Music**, and under its content options pick **subscriptions**. Import the zip, or the `subscriptions.csv` inside it. Takeout says nothing about which channels you watch, so every channel starts at even odds and you decide. Pick **history** too and the channels you've watched more than 20 videos from rank first, while ones you never watch rank low. The history can be hundreds of MB; ownshelf counts it as it reads and keeps only the counts. Avatars are downloaded from each channel's page when you keep it, not while you browse the inbox.

Channels on other sites have no export, so add them in the **Channels** collection by pasting the channel's link into **add**: Rumble, Odysee, BitChute, Nebula, Twitch and Kick are known, and any other channel page that names itself in its meta tags (a PeerTube instance, say) works too.

New sites get a **channels** collection. To add one to an existing site, add this to `collections` in `ownshelf.config.json` (on Hugo, Astro or Eleventy, use the data and image folders your other collections use):

```json
{
  "id": "channels",
  "label": "Channels",
  "catalog": "channels",
  "format": "json",
  "file": "_data/channels.json",
  "subtitleField": "site",
  "images": { "dir": "assets/img/library/channels" },
  "fields": [
    { "name": "title", "from": "title" },
    { "name": "site", "from": "site" },
    { "name": "url", "label": "link", "type": "url", "from": "url" },
    { "name": "channel_id", "type": "hidden", "from": "channel_id" },
    { "name": "followed", "type": "date", "default": "today" },
    { "name": "avatar", "type": "image", "from": "image" }
  ]
}
```

Any other CSV is read by its column names: `title`/`name`, `author`/`director`/`developer`, `rating` (10- and 100-point scales are converted), `status`, `started`, `finished`, `review` and so on.

**Everything lands in an inbox first.** An export holds years of history, and not all of it belongs on your site. Import prints something like "42 new in the books inbox (18 suggested), 3 already in your library", and the collection gets an **inbox** tab in the admin:

- Down the side are the export's own categories, with counts: Goodreads' read, currently reading and want to read shelves plus your own shelves, or Letterboxd's watched, watchlist and liked films plus each of your lists. Click one to see just those, then **select all** to take the whole category.
- Rows are ranked by a simple score, and the reasons are shown under each title: reviewed, rated, finished, on your watchlist. Rows start ticked unless there's no sign you've finished them: those sit under a "not read yet" (or "not watched yet") line, like your watchlist or a film that's only on a list.
- **keep selected** writes the ticked rows into your collection, with covers. Kept rows leave the inbox.
- **skip unselected** hides what's shown and unticked. Skipped rows stay out when you import again. Undo right after, or bring them back any time from **skipped** in the sidebar.
- Every row shows the shelf it's going on, and you can change it before keeping: move a want-to-read book to read, say.
- A status your collection has no option for, like Goodreads' to-read shelf, gets a picker on its row instead of being dropped, plus one picker that sets it for everything selected. The picker can also add the export's own shelf (**new shelf: want to read**) or one you name, which is saved to `ownshelf.config.json`. New sites come with a `to-read` shelf (shown as "want to read"), so Goodreads' want-to-read books need no picker. The library pages only show `read` and `currently-reading` books, so to-read books stay off your reading timeline, and each one's own page says "want to read".
- In the inbox, `j`/`k` move between rows, `x` ticks, and `enter` keeps.

**Watchlists need a status field.** The starter films collection has no status, so a watchlist film kept there would look watched. Those rows say "no place for watchlist films in this collection" and can't be ticked. To keep them, add a status field with a `watchlist` option to the collection in `ownshelf.config.json`:

```json
{ "name": "status", "type": "select", "options": ["watched", "watchlist"], "default": "watched" }
```

The inbox lives in `.ownshelf/` in your site folder. It holds history you haven't chosen to publish, so `init` adds it to `.gitignore`, and the admin warns you if git would commit it.

- Anything already in the collection is left out, so importing twice is safe. Importing again refreshes what's waiting in the inbox.
- Status words are matched to your options: "Completed" fits a games collection's `finished`, and "read" fits a books collection's `read`.
- Reviews become your notes, for films as well as books.
- Your Letterboxd watchlist and Goodreads to-read shelf come in too, ranked low and unticked. Films that are only on one of your lists come in unticked too. Liked films rank high.
- Letterboxd list names and Goodreads custom shelves are kept in a field named `tags` or `lists`, if your collection has one.
- Covers show in the inbox as you scroll, found the same way as when you add a book by hand, and are downloaded into your site when you keep something.
- Goodreads' private notes are never imported.
- `--dry-run` shows what an import would do without writing anything.
- `--direct` skips the inbox and writes everything that fits straight into the collection, as earlier versions did. Rows that don't fit are skipped and counted, and `--no-covers` skips the cover downloads.

## Catalogs

| catalog | searches | key |
|---|---|---|
| `openlibrary` | books, from [Open Library](https://openlibrary.org/developers/api), with covers from Apple Books | none |
| `tmdb` | films, from [TMDB](https://www.themoviedb.org/settings/api) | `TMDB_TOKEN` (free) |
| `tmdb-tv` | TV shows, from TMDB | `TMDB_TOKEN` |
| `igdb` | games, from [IGDB](https://api-docs.igdb.com/#getting-started) | `IGDB_CLIENT_ID` and `IGDB_CLIENT_SECRET` from a free Twitch app |
| `igdb` without keys | games on the Steam store | none |
| `musicbrainz` | albums, from [MusicBrainz](https://musicbrainz.org/doc/MusicBrainz_API), with art from the Cover Art Archive and Apple Music | none |
| `applepodcasts` | podcasts, from the Apple Podcasts directory | none |
| `channels` | doesn't search: paste a channel's link (YouTube `@handle`, `/channel/UC…` or one of its videos; Rumble, Odysee, BitChute, Nebula, Twitch, Kick, or any page that names itself in its meta tags), and it reads the channel's name and avatar from its page | none |
| `oembed` | doesn't search: paste a YouTube or Vimeo link, and it reads the title, creator and thumbnail from the provider's oEmbed | none |

The starter config has books, films, TV, albums, podcasts, games, channels and featured links. Delete any you don't want from `ownshelf.config.json`. Album, podcast and channel art shows square; set `aspect` to change any collection's shape.

Keys go in `.env` in your site folder. `init` adds it to `.gitignore`, and ownshelf never sends it anywhere except the catalog it belongs to.

```sh
TMDB_TOKEN=your-tmdb-key
IGDB_CLIENT_ID=your-twitch-client-id
IGDB_CLIENT_SECRET=your-twitch-client-secret
# for `import steam`; the key is only sent to api.steampowered.com
STEAM_API_KEY=your-steam-web-api-key
STEAM_ID=your-steamid64-or-profile-url
```

**Featured links** are for the few videos you want to point people to: a video essay, a talk, a short film. In the **Featured links** collection, paste a link into **add**: any YouTube video link (`youtu.be`, `watch?v=`, `/shorts/`, `/live/`, with or without a start time) or a Vimeo video. ownshelf fills in the title, creator and thumbnail (YouTube's HD one when the video has it), and you add a short note. On your site, they show in the watching room as 16:9 thumbnails that link to the original. Nothing is embedded, so your pages don't load anyone's player. To add the collection to an existing site, copy the `videos` block from a new `ownshelf init`'s config.

TMDB's short "API Key" and long "Read Access Token" both work. Anything can also be added by hand, and any cover can be replaced by upload or URL.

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
        { "name": "shelf", "type": "select", "options": ["currently-reading", "read", "to-read"] },
        { "name": "started", "type": "date", "default": "today" },
        { "name": "rating", "type": "rating", "max": 5 },
        { "name": "cover", "type": "image", "from": "image" }
      ]
    }
  ]
}
```

To drop a field you don't show on your site, like `started` or `finished`, delete it from `fields`. The form and imports stop asking for it, and values already in your files are left alone.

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
| `aspect` | cover shape, like `"2/3"` (default) or `"1/1"` (default for music and podcasts) |

| field | |
|---|---|
| `name`, `label` | the key written to the file, and its label in the form |
| `type` | `text`, `textarea`, `number`, `date`, `select` (with `options`), `rating` (with `max`), `image`, `checklist`, `hidden` |
| `from` | prefill from the catalog: `title`, `creator`, `year`, `image`, `isbn`, `pages`, `description`, `id`, `url` |
| `default` | a value for new items, or `"today"` for dates |

Top level: `language` (default `en`) picks which edition's title and cover Open Library returns. `publish` is `"push"` (commit and push saves automatically), `"commit"` (commit only) or left out (you commit yourself).

</details>

## Commands

```text
ownshelf [--dir <site>] [--port <n>] [--no-open]   open the admin
ownshelf init [--dir <site>] [--templates jekyll|hugo|astro|eleventy|none]
ownshelf import <file | source> [--into <collection>] [--from goodreads|letterboxd|csv] [--direct] [--dry-run] [--no-covers]
```

In the admin: `a` or `n` add, `/` filter, `⌘S` save, `esc` close. The button at the top right switches between light and dark (it follows your system until you pick one).

## Privacy and safety

- **Local only.** The admin listens on `127.0.0.1`, answers only requests addressed to `localhost`, and requires a per-session token on every API call, so other sites open in your browser can't reach it.
- **Your folder only.** It never reads or writes outside your site folder.
- **Imports stay private until you keep them.** The import inbox lives in `.ownshelf/`, which `init` adds to `.gitignore`.
- **Few network requests.** Only the catalog searches and cover downloads you ask for, or that an import makes. The inbox looks up covers for its first rows when it opens and for the rest as you scroll, once each, and remembers them (YouTube avatars wait until you keep a channel). When a search finds nothing, its words go to Wikipedia's search once to check the spelling.
- **No referrer.** The admin's pages send no `Referer` with cover images, so image hosts don't see where they're shown.
- **Safe downloads.** Covers are capped at 15 MB and never fetched from loopback or private-network addresses, including through redirects.
- **Keys stay put.** API keys live in `.env`, which `init` adds to `.gitignore`, and each key is only sent to its own catalog.

## How it works

ownshelf is a Node CLI with one dependency (`yaml`).

- **`ownshelf`** starts a small local web server and opens the admin, a framework-free page that talks to it over a JSON API.
- **Catalog adapters** turn Open Library, TMDB, IGDB, Steam, MusicBrainz, Apple Podcasts, channel pages and oEmbed results into one shape, so a config's `from` fields work the same for every catalog.
- **The store** reads and writes markdown front matter and JSON arrays in place: atomic writes, one write at a time per file, and a check that a JSON item hasn't moved since you opened it.
- **`init`** detects your generator and copies its templates.
- **Sources** read an export file (with ownshelf's own CSV and zip readers) or an account, turn it into the same record shape, and rank each record for the inbox with a few plain rules.

## Contributing

Issues and pull requests are welcome. `npm test` runs the test suite; `node bin/ownshelf.js --dir path/to/a/site` runs a local checkout.

## License

[MIT](LICENSE). The admin bundles the Schibsted Grotesk font under the SIL Open Font License; see `ui/fonts/`.
