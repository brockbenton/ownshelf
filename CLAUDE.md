# ownshelf

A local admin (`bin/ownshelf.js`, `src/`) that edits the books, films, music and games on a static site, plus importers that bring in exports. Node ≥22 ES modules, no build step, one dependency (yaml).

## Working on it

- `npm test` runs everything (`node --test`). Fixtures are synthetic: never commit anyone's real export.
- `node ~/ownshelf/bin/ownshelf.js --watch`, run in a site folder, restarts the admin when `src/` or `bin/` change (the browser opens once). The UI (`ui/`) is served no-cache, so a browser reload picks it up; server changes need the restart.
- Don't add dependencies without asking.

## Checking UI changes

Any change under `ui/` (or a server change the admin shows) isn't done until it's been looked at in a browser:

1. Screenshot the screens it touches in **light and dark**, at **desktop (1280×800) and laptop (1024×600)** sizes, including scrolled states (the editor scrolled to the bottom, long lists).
2. Look at every screenshot. Check for: text touching lines or edges, things that don't line up, empty strips or toolbars with nothing to act on, controls that look clickable but aren't (or the reverse), sideways scrolling, low contrast, and anything that changed on a screen the change wasn't meant to touch.
3. Fix what's wrong and screenshot again before reporting.

Say what was checked and how. If it couldn't be checked in a browser, say so plainly instead of calling it done.

## Pull requests

A PR's title and description are what a reviewer reads first, so write them for the whole branch, never copy one commit's message.

- **Title**: under 70 characters. Say what someone using ownshelf gets from the whole branch, not what its first or last commit did. "Import listening history from Spotify, Apple Music and podcasts", not "Import podcast subscriptions from OPML".
- **Description**, in this order:
  1. One or two sentences on what changes for the user and why.
  2. **What's in it**: grouped by area (importers, admin, catalogs, CLI), each item a line in plain words. Name new commands and flags exactly.
  3. **How to try it**: commands someone can paste, using the synthetic fixtures under `test/`.
  4. **Not in this PR**: what was left out on purpose, or what comes next.
  5. Tests: how many pass, and anything checked by hand (for UI, which screens were screenshotted).
- Read `git log main..HEAD` before writing, so nothing on the branch is missing. If the branch grows after the PR is open (review fixes, new features), say what the title and description should now read, so they can be updated.
- Show the title and description to the user before `/ship`, so the PR opens with them.

## Style

- CSS variables in `ui/style.css` drive both themes. Dark values live in two blocks (the `prefers-color-scheme` query and `[data-theme=dark]`), so change both.
- Green (`--accent`) is for small things: the logo, ticks, stars, the current tab, focus rings. Primary buttons use `--primary`.
- Give new components their own class names (check `grep` first); a shared generic name once leaked tile styles onto the search status line.
