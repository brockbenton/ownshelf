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

## Style

- CSS variables in `ui/style.css` drive both themes. Dark values live in two blocks (the `prefers-color-scheme` query and `[data-theme=dark]`), so change both.
- Green (`--accent`) is for small things: the logo, ticks, stars, the current tab, focus rings. Primary buttons use `--primary`.
- Give new components their own class names (check `grep` first); a shared generic name once leaked tile styles onto the search status line.
