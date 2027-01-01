#!/usr/bin/env node
import { parseArgs } from "node:util";
import { spawn } from "node:child_process";
import path from "node:path";
import { loadConfig, ConfigError, CONFIG_FILE as CONFIG } from "../src/config.js";
import { loadEnv, envNotIgnored, ownshelfNotIgnored } from "../src/env.js";
import { startServer } from "../src/server.js";
import { createPublisher } from "../src/publish.js";
import { createInterface } from "node:readline/promises";
import { init, detectGenerator, GENERATORS, JEKYLL_CONFIG, ASTRO_CONFIG, eleventyConfig } from "../src/init.js";
import { pick } from "../src/catalogs/index.js";
import { runImport, ImportError } from "../src/import/index.js";
import { SOURCES } from "../src/sources/index.js";
import { existsSync, readFileSync, statSync } from "node:fs";

const HELP = `ownshelf: a local admin for the books, films and games on your site

usage
  ownshelf [--dir <site>] [--port <n>] [--no-open]   open the admin
  ownshelf init [--dir <site>] [--templates jekyll|hugo|astro|eleventy|none]
                                                     set up a site: config, .gitignore, library pages
  ownshelf import <file | source> [--into <collection>] [--from <source>] [--user <name>]
                [--boost] [--direct] [--dry-run] [--no-covers]
                                                     bring in an export (Goodreads, Letterboxd, a podcast OPML,
                                                     Spotify, Apple Music, Audible via Libation, a Kindle
                                                     file from the admin's bookmarklet, a YouTube Takeout,
                                                     any CSV) or an account (listenbrainz --user <name>,
                                                     steam); it lands in the admin's inbox to keep or skip.
                                                     listenbrainz --boost adds play counts to albums already
                                                     in the inbox
                                                     --direct writes straight to the collection instead

options
  --dir     the site folder (default: current folder)
  --port    port to listen on (default: 4321, or the next free one)
  --no-open don't open a browser
  --version print the version
  --watch   restart the admin when ownshelf's own code changes (for working on ownshelf)

API keys go in <site>/.env:
  TMDB_TOKEN=...            films and TV   (themoviedb.org → settings → API)
  IGDB_CLIENT_ID=...        games   (dev.twitch.tv/console/apps; Steam is used without these)
  IGDB_CLIENT_SECRET=...
  LISTENBRAINZ_USER=...     import listenbrainz   (or --user)
  STEAM_API_KEY=...         import steam   (steamcommunity.com/dev/apikey)
  STEAM_ID=...              your SteamID64 or profile URL; game details must be public
`;

const { values: opts, positionals } = parseArgsOrExit({
  allowPositionals: true,
  options: {
    dir: { type: "string", default: "." },
    port: { type: "string", default: "4321" },
    "no-open": { type: "boolean", default: false },
    watch: { type: "boolean", default: false },
    templates: { type: "string" },
    into: { type: "string" },
    from: { type: "string" },
    user: { type: "string" },
    "dry-run": { type: "boolean", default: false },
    direct: { type: "boolean", default: false },
    boost: { type: "boolean", default: false },
    "no-covers": { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
    version: { type: "boolean", short: "v", default: false },
  },
});

if (opts.version) {
  console.log(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
  process.exit(0);
}

const root = path.resolve(opts.dir);
const command = positionals[0] ?? "serve";

if (opts.help || command === "help") {
  process.stdout.write(HELP);
  process.exit(0);
}

if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) fail(`there's no folder at ${root}`);
if (!/^\d+$/.test(opts.port) || Number(opts.port) > 65535) fail(`--port must be a number up to 65535, not "${opts.port}"`);

// --watch: run the admin under node --watch, restarting it when ownshelf's
// code changes. This process stays as the parent: it opens the browser once,
// on the first start, so restarts don't open a new tab each time.
if (opts.watch && command === "serve") {
  const home = path.resolve(import.meta.dirname, "..");
  const args = process.argv.slice(2).filter((a) => a !== "--watch");
  const child = spawn(process.execPath, [
    `--watch-path=${path.join(home, "src")}`, `--watch-path=${path.join(home, "bin")}`,
    path.join(home, "bin/ownshelf.js"), ...args, "--no-open",
  ], { stdio: ["inherit", "pipe", "inherit"] });
  let opened = opts["no-open"];
  child.stdout.on("data", (d) => {
    process.stdout.write(d);
    const url = !opened && String(d).match(/→ (http\S+)/)?.[1];
    if (url) { opened = true; openBrowser(url); }
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  child.on("exit", (code) => process.exit(code ?? 0));
} else {
await main();
}

async function main() {
if (command === "init") {
  const choices = [...GENERATORS, "none"];
  let templates = opts.templates ?? null;
  if (templates && !choices.includes(templates)) {
    console.error(`ownshelf: --templates must be one of ${choices.join(", ")}`);
    process.exit(1);
  }
  const detected = await detectGenerator(root);
  if (!templates && detected) {
    const name = { jekyll: "Jekyll", hugo: "Hugo", astro: "Astro", eleventy: "Eleventy" }[detected];
    if (process.stdin.isTTY) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = (await rl.question(`this looks like a${/^[AE]/.test(name) ? "n" : ""} ${name} site. add library pages (reading, watching, listening, playing)? [Y/n] `)).trim().toLowerCase();
      rl.close();
      templates = answer === "" || answer.startsWith("y") ? detected : "none";
    } else {
      console.log(`tip: run \`ownshelf init --templates ${detected}\` to add library pages.`);
    }
  }
  const generator = templates && templates !== "none" ? templates : detected ?? "jekyll";

  const r = await init(root, { generator, templates: templates !== null && templates !== "none" });
  console.log(r.config.created ? `wrote ${path.relative(root, r.config.file)} (${generator} folders)` : `${path.relative(root, r.config.file)} already exists, left it alone`);
  if (r.templates) {
    for (const f of r.templates.added) console.log(`  added   ${f}`);
    for (const f of r.templates.skipped) console.log(`  skipped ${f} (already exists)`);
  }
  if (r.siteConfig === "patched" && generator === "jekyll") console.log("added the books collection to _config.yml");
  if (r.siteConfig === "manual" && generator === "jekyll") console.log(`\nadd this to _config.yml (merge it into your existing collections/defaults):\n${JEKYLL_CONFIG}`);
  if (r.siteConfig === "manual" && generator === "astro") console.log(`\nadd this to src/content.config.ts:\n${ASTRO_CONFIG}`);
  if (r.siteConfig === "patched" && generator === "eleventy") console.log("added passthrough copies for covers and the stylesheet to your Eleventy config");
  if (r.siteConfig === "manual" && generator === "eleventy") console.log(`\nadd this inside your Eleventy config function:\n${eleventyConfig(r.input)}`);
  console.log(`\nnext: run \`ownshelf\` here to start adding things${r.templates ? ", then see them at /library/" : ""}.`);
  process.exit(0);
}

if (command === "import") {
  const what = positionals[1];
  if (!what) {
    console.error("usage: ownshelf import <file | source> [--into <collection>] [--direct] [--dry-run] [--no-covers]");
    process.exit(1);
  }
  const config = await loadConfigOrExit(root);
  const env = await loadEnv(root);
  // a name like `steam` is an account source, unless there's a file by that name
  const account = SOURCES.some((s) => s.id === what && s.fetch) && !existsSync(what) ? what : undefined;
  let progress = false; // a "covers n/total" line is open on the terminal
  try {
    const r = await runImport({
      config, env, file: account ? undefined : path.resolve(what), account, from: opts.from, user: opts.user, into: opts.into,
      direct: opts.direct, boost: opts.boost, dryRun: opts["dry-run"], covers: !opts["no-covers"],
      onProgress: (n, total) => {
        if (process.stdout.isTTY) process.stdout.write(`\r  covers ${n}/${total}`);
        progress = process.stdout.isTTY;
      },
      // Steam's achievements, a request a game
      onFetch: (n, total) => {
        if (process.stdout.isTTY) process.stdout.write(`\r  achievements ${n}/${total}${n === total ? "\n" : ""}`);
        progress = process.stdout.isTTY && n < total;
      },
    });
    if (progress) process.stdout.write("\n");
    if (r.boost) {
      console.log(`${r.label}: play counts for ${r.matched} in the ${r.collectionLabel.toLowerCase()} inbox${r.raised ? ` (${r.raised} ranked higher)` : ""}`);
      process.exit(0);
    }
    // an export can fill more than one collection (albums and podcasts)
    const all = [r, ...(r.also ?? [])];
    if (r.inbox) {
      for (const x of all) {
        const parts = [`${x.added} new in the ${x.label.toLowerCase()} inbox (${x.suggested} suggested)`];
        if (x.already) parts.push(`${x.already} already in your library`);
        if (x.skippedBefore) parts.push(`${x.skippedBefore} skipped before`);
        if (x.waiting) parts.push(`${x.waiting} already waiting in the inbox`);
        console.log(`${opts["dry-run"] ? "would put " : ""}${parts.join(", ")}`);
      }
      for (const note of r.notes ?? []) console.log(`  ${note}`);
      if (!opts["dry-run"] && all.some((x) => x.added + x.waiting)) console.log("Open the admin to choose: npx ownshelf");
      process.exit(0);
    }
    const verb = opts["dry-run"] ? "would add" : "added";
    for (const x of all) {
      console.log(`${x.source} → ${x.collection}: ${verb} ${x.added.length}`);
      if (x.duplicates.length) console.log(`  ${x.duplicates.length} already there, left alone`);
      if (x.notesAdded?.length) console.log(`  ${opts["dry-run"] ? "would add" : "added"} highlights to the notes of ${x.notesAdded.length} you have: ${x.notesAdded.join("; ")}`);
      const reasons = new Map();
      for (const s of x.skipped) reasons.set(s.why, (reasons.get(s.why) ?? 0) + 1);
      for (const [why, n] of reasons) console.log(`  ${n} skipped: ${why} isn't one of your options`);
      if (x.missingCovers.length) console.log(`  no cover found for: ${x.missingCovers.join("; ")}`);
      if (opts["dry-run"]) for (const t of x.added) console.log(`    + ${t}`);
    }
    for (const note of r.notes ?? []) console.log(`  ${note}`);
    if (!opts["dry-run"] && all.some((x) => x.added.length)) console.log("\nreview them with `ownshelf`, then commit.");
  } catch (e) {
    if (progress) process.stdout.write("\n");
    if (!(e instanceof ImportError)) throw e;
    console.error(`ownshelf: ${e.message}`);
    process.exit(1);
  }
  process.exit(0);
}

if (command !== "serve") {
  process.stderr.write(`unknown command "${command}"\n\n${HELP}`);
  process.exit(1);
}

const config = await loadConfigOrExit(root);

const env = await loadEnv(root);
if (await envNotIgnored(root)) {
  console.warn("warning: .env isn't in .gitignore, so your API keys could get committed. add a line `.env` to .gitignore.");
}
if (await ownshelfNotIgnored(root)) {
  console.warn("warning: .ownshelf/ isn't in .gitignore, so your import inbox could get committed. add a line `.ownshelf/` to .gitignore.");
}

const publisher = createPublisher(config);
let started;
for (let port = Number(opts.port), tries = 0; tries < 20 && port <= 65535; port++, tries++) {
  try {
    started = await startServer({ config, env, port, publisher });
    break;
  } catch (e) {
    if (e.code !== "EADDRINUSE") throw e;
  }
}
if (!started) {
  console.error("ownshelf: couldn't find a free port");
  process.exit(1);
}

console.log(`ownshelf is editing ${root}`);
console.log(`→ ${started.url}  (ctrl+c to stop)`);
for (const c of config.collections) {
  const note = pick(c.catalog, env)?.note;
  if (note) console.log(`  ${c.label}: ${note}`);
}

if (publisher.enabled) {
  console.log(`  saves are ${publisher.mode === "push" ? "committed and pushed" : "committed"} automatically ("publish" in ${path.basename(CONFIG)})`);
  await publisher.resume();
  // ctrl+c: send what's waiting before stopping
  // (under --watch the same ctrl+c arrives twice, from the terminal and the
  // parent, so only a second press a moment later stops without waiting)
  let stopping = 0;
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, async () => {
    if (stopping) {
      if (Date.now() - stopping > 1000) process.exit(1);
      return;
    }
    stopping = Date.now();
    // waiting, or mid-push: let it finish (and send anything saved meanwhile)
    if (["waiting", "publishing"].includes(publisher.status().state)) {
      console.log("\npublishing your last changes…");
      const s = await Promise.race([publisher.flush(), new Promise((r) => setTimeout(() => r({ state: "failed", message: "timed out" }), 30_000))]);
      console.log(s.state === "failed" ? `couldn't publish: ${s.message}` : s.message);
    }
    process.exit(0);
  });
} else {
  console.log(`  tip: add "publish": "push" to ${path.basename(CONFIG)} to commit and push saves automatically`);
}

if (!opts["no-open"]) openBrowser(started.url);
}

function fail(message) {
  console.error(`ownshelf: ${message}`);
  process.exit(1);
}

/** parseArgs, with a mistyped option as one line instead of a stack trace. */
function parseArgsOrExit(config) {
  try {
    return parseArgs(config);
  } catch (e) {
    fail(`${e.message.split(". ")[0]}. see \`ownshelf --help\``);
  }
}

function openBrowser(url) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

async function loadConfigOrExit(dir) {
  try {
    return await loadConfig(dir);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    console.error(`ownshelf: ${e.message}`);
    process.exit(1);
  }
}
