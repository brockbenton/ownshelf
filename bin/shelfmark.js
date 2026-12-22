#!/usr/bin/env node
import { parseArgs } from "node:util";
import { spawn } from "node:child_process";
import path from "node:path";
import { loadConfig, ConfigError } from "../src/config.js";
import { loadEnv, envNotIgnored } from "../src/env.js";
import { startServer } from "../src/server.js";
import { init } from "../src/init.js";
import { pick } from "../src/catalogs/index.js";

const HELP = `shelfmark: a local admin for the books, films and games on your site

usage
  shelfmark [--dir <site>] [--port <n>] [--no-open]   open the admin
  shelfmark init [--dir <site>]                       write a starter shelfmark.config.json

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
  const { created, file } = await init(root);
  console.log(created ? `wrote ${file}\nedit it to match your site, then run \`shelfmark\`.` : `${file} already exists; leaving it alone.`);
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
    console.error(`shelfmark: ${e.message}`);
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
  console.error("shelfmark: couldn't find a free port");
  process.exit(1);
}

console.log(`shelfmark is editing ${root}`);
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
