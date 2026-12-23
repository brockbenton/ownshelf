#!/usr/bin/env node
import { parseArgs } from "node:util";
import { spawn } from "node:child_process";
import path from "node:path";
import { loadConfig, ConfigError } from "../src/config.js";
import { loadEnv, envNotIgnored } from "../src/env.js";
import { startServer } from "../src/server.js";
import { createInterface } from "node:readline/promises";
import { init, detectGenerator, JEKYLL_CONFIG } from "../src/init.js";
import { pick } from "../src/catalogs/index.js";

const HELP = `ownshelf: a local admin for the books, films and games on your site

usage
  ownshelf [--dir <site>] [--port <n>] [--no-open]   open the admin
  ownshelf init [--dir <site>] [--templates jekyll|none]
                                                     set up a site: config, .gitignore, library pages

options
  --dir     the site folder (default: current folder)
  --port    port to listen on (default: 4321, or the next free one)
  --no-open don't open a browser

API keys go in <site>/.env:
  TMDB_TOKEN=...            films   (themoviedb.org → settings → API)
  IGDB_CLIENT_ID=...        games   (dev.twitch.tv/console/apps; Steam is used without these)
  IGDB_CLIENT_SECRET=...
`;

const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    dir: { type: "string", default: "." },
    port: { type: "string", default: "4321" },
    "no-open": { type: "boolean", default: false },
    templates: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
});

const root = path.resolve(opts.dir);
const command = positionals[0] ?? "serve";

if (opts.help || command === "help") {
  process.stdout.write(HELP);
  process.exit(0);
}

if (command === "init") {
  let templates = opts.templates ?? null;
  if (templates && !["jekyll", "none"].includes(templates)) {
    console.error(`ownshelf: --templates must be "jekyll" or "none"`);
    process.exit(1);
  }
  if (!templates && (await detectGenerator(root)) === "jekyll") {
    if (process.stdin.isTTY) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = (await rl.question("this looks like a Jekyll site. add library pages (reading, watching, playing)? [Y/n] ")).trim().toLowerCase();
      rl.close();
      templates = answer === "" || answer.startsWith("y") ? "jekyll" : "none";
    } else {
      console.log("tip: run `ownshelf init --templates jekyll` to add library pages.");
    }
  }

  const r = await init(root, { templates: templates === "jekyll" ? "jekyll" : null });
  console.log(r.config.created ? `wrote ${path.relative(root, r.config.file)}` : `${path.relative(root, r.config.file)} already exists, left it alone`);
  if (r.templates) {
    for (const f of r.templates.added) console.log(`  added   ${f}`);
    for (const f of r.templates.skipped) console.log(`  skipped ${f} (already exists)`);
  }
  if (r.jekyllConfig === "patched") console.log("added the books collection to _config.yml");
  if (r.jekyllConfig === "manual") console.log(`\nadd this to _config.yml (merge it into your existing collections/defaults):\n${JEKYLL_CONFIG}`);
  console.log(`\nnext: run \`ownshelf\` here to start adding things${r.templates ? ", then see them at /library/" : ""}.`);
  process.exit(0);
}

if (command !== "serve") {
  process.stderr.write(`unknown command "${command}"\n\n${HELP}`);
  process.exit(1);
}

let config;
try {
  config = await loadConfig(root);
} catch (e) {
  if (e instanceof ConfigError) {
    console.error(`ownshelf: ${e.message}`);
    process.exit(1);
  }
  throw e;
}

const env = await loadEnv(root);
if (await envNotIgnored(root)) {
  console.warn("warning: .env isn't in .gitignore, so your API keys could get committed. add a line `.env` to .gitignore.");
}

let started;
for (let port = Number(opts.port), tries = 0; tries < 20; port++, tries++) {
  try {
    started = await startServer({ config, env, port });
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

if (!opts["no-open"]) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", started.url] : [started.url];
  spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}
