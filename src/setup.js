// The conversation around `ownshelf init`: which folders and why, which
// collections to include, and what an older config could gain. Everything is
// asked before anything is written, so stopping halfway leaves the site alone.
import path from "node:path";
import { CONFIG_FILE, ConfigError } from "./config.js";
import { init, inspect, starter, GENERATORS, JEKYLL_CONFIG, ASTRO_CONFIG, eleventyConfig } from "./init.js";

const NAMES = { jekyll: "Jekyll", hugo: "Hugo", astro: "Astro", eleventy: "Eleventy" };
const SEARCHES = {
  openlibrary: "searches Open Library",
  tmdb: "searches TMDB (free key: TMDB_TOKEN in .env)",
  "tmdb-tv": "searches TMDB (free key: TMDB_TOKEN in .env)",
  musicbrainz: "searches MusicBrainz",
  applepodcasts: "searches Apple Podcasts",
  igdb: "searches the Steam store, or IGDB with free Twitch keys",
  channels: "paste a channel's link",
  oembed: "paste a YouTube or Vimeo video's link",
};

// the library pages, and the collections each one shows
const ROOMS = {
  reading: ["books"],
  watching: ["films", "tv", "channels", "videos"],
  listening: ["albums", "podcasts"],
  playing: ["games"],
};

/**
 * templates: a generator, "none" or null (not said); collections: ids, or null;
 * addMissing, addFields: what to add to a config that exists, without asking;
 * ask(question) → the answer, or null when nobody's there to answer.
 */
export async function setup(root, { templates = null, collections = null, addMissing = false, addFields = false, ask = null, log = console.log } = {}) {
  const choices = [...GENERATORS, "none"];
  if (templates && !choices.includes(templates)) throw new ConfigError(`--templates must be one of ${choices.join(", ")}`);
  const yes = async (question, byDefault) => {
    const answer = (await ask(`${question} ${byDefault ? "[Y/n]" : "[y/N]"} `)).trim().toLowerCase();
    return answer ? answer.startsWith("y") : byDefault;
  };

  const pages = templates && templates !== "none" ? templates : null;
  const found = await inspect(root, pages);
  const { detected, marker, generator } = found;
  // with --add-fields, a collection of theirs can go by its own name
  const known = starter().collections.map((c) => c.id);
  const unknown = collections?.filter((id) => !known.includes(id) && !(addFields && found.gaps.some((g) => g.id === id))) ?? [];
  if (unknown.length || collections?.length === 0) {
    throw new ConfigError(`--collections takes ${known.join(", ")}${unknown.length ? `, not ${unknown.join(", ")}` : ""}`);
  }
  const folders = found.ownFolders ? "its own" : NAMES[generator];
  const flagged = collections !== null || addMissing || addFields;
  let include = collections, add = [], fill = [];

  if (!found.exists) {
    const why = pages ? `--templates ${pages}` : marker ? `found ${marker}` : "no site found here";
    log(`using ${NAMES[generator]} folders (${why})`);
    if (ask && !flagged) include = await choose(found.starter.collections, ask, log);
  } else {
    log(`${CONFIG_FILE} already exists. what's in it stays as it is (${folders} folders)`);
    for (const { id, as } of found.covered) if (collections?.includes(id)) log(`  ${id} is already there, as ${as}`);
    const twin = (c) => found.similar.find((s) => s.id === c.id)?.as;
    if (flagged) {
      if (collections) add = found.missing.filter((c) => collections.includes(c.id)).map((c) => c.id);
      else if (addMissing) add = found.missing.filter((c) => !twin(c)).map((c) => c.id);
      if (addFields) fill = found.gaps.filter((g) => !collections || collections.includes(g.id) || collections.includes(g.like)).map((g) => g.id);
    } else if (ask) {
      for (const c of found.missing) {
        const note = twin(c) ? `you have ${twin(c)}, which searches the same place` : SEARCHES[c.catalog];
        if (await yes(`add ${title(c)}? (${note})`, !twin(c))) add.push(c.id);
      }
      for (const g of found.gaps) if (await yes(`${g.label} has no ${lacks(g)}. add?`, false)) fill.push(g.id);
    }
  }

  let withPages = pages;
  if (!templates && detected) {
    if (ask && !flagged) {
      const name = NAMES[detected];
      if (await yes(`this looks like a${/^[AE]/.test(name) ? "n" : ""} ${name} site. add library pages (reading, watching, listening, playing)?`, true)) withPages = detected;
    } else {
      log(`tip: run \`npx ownshelf init --templates ${detected}\` to add library pages.`);
    }
  }

  const r = await init(root, { generator: withPages ?? generator, templates: withPages !== null, collections: include, add, fill });
  if (r.config.created) {
    log(`\nwrote ${CONFIG_FILE} with ${count(r.config.collections.length, "collection")}:`);
    list(r.config.collections, log);
    if (!pages && !detected) {
      log(`for another generator, delete ${CONFIG_FILE} and run \`npx ownshelf init --templates ${GENERATORS.filter((g) => g !== generator).join("|")}\``);
    }
  } else {
    report(found, r, log, ask !== null && !flagged);
    if (withPages && (found.ownFolders || withPages !== generator)) log(`note: the config uses ${folders} folders, so ${NAMES[withPages]} pages won't find your items until you change its paths`);
  }

  if (r.templates) {
    for (const f of r.templates.added) log(`  added   ${f}`);
    for (const f of r.templates.skipped) log(`  skipped ${f} (already exists)`);
    const empty = r.config.created ? Object.keys(ROOMS).filter((room) => !r.config.collections.some((c) => ROOMS[room].includes(c.id))) : [];
    if (empty.length) log(`note: nothing you chose fills the ${empty.join(", ")} page${empty.length > 1 ? "s" : ""}. delete what you don't want, and its link in the library nav`);
  }
  if (withPages === "jekyll") {
    if (r.siteConfig === "patched") log("added the books collection to _config.yml");
    if (r.siteConfig === "manual") {
      const how = r.siteFile ? `add this to ${r.siteFile} (merge it into any collections or defaults you have)` : "make a _config.yml with this in it";
      log(`\n${how}:\n${JEKYLL_CONFIG}`);
    }
  }
  if (withPages === "astro" && r.siteConfig === "manual") log(`\nadd this to src/content.config.ts:\n${ASTRO_CONFIG}`);
  if (withPages === "eleventy") {
    if (r.siteConfig === "patched") log("added passthrough copies for covers and the stylesheet to your Eleventy config");
    if (r.siteConfig === "manual") log(`\nadd this inside your Eleventy config function:\n${eleventyConfig(r.input)}`);
  }
  const changed = add.length || fill.length;
  log(`\nnext: run \`npx ownshelf\` here to start adding things${changed ? " (restart it if it's open)" : ""}${r.templates ? ", then see them at /library/" : ""}.`);
  return r;
}

/** Which starter collections to make. Returns ids. */
async function choose(all, ask, log) {
  log("\ncollections:");
  list(all, log, true);
  for (;;) {
    const words = (await ask("enter for all, or the numbers to leave out (like 2 5): ")).split(/[\s,]+/).filter(Boolean);
    const out = words.map(Number);
    if (out.some((n) => !Number.isInteger(n) || n < 1 || n > all.length)) log(`numbers from 1 to ${all.length}, please`);
    else if (new Set(out).size === all.length) log("keep at least one");
    else return all.filter((_, i) => !out.includes(i + 1)).map((c) => c.id);
  }
}

/** What changed in a config that was already there, and what it could still gain (unless they were just asked). */
function report(found, r, log, asked) {
  const { added, filled, backup } = r.config;
  const left = found.missing.filter((c) => !added.some((a) => a.id === c.id));
  const similar = found.similar.filter((s) => left.some((c) => c.id === s.id));
  const missing = left.filter((c) => !similar.some((s) => s.id === c.id));
  const gaps = found.gaps.filter((g) => !filled.some((f) => f.id === g.id));
  if (added.length) {
    log(`\nadded ${count(added.length, "collection")}:`);
    list(added, log);
    log(`kept in ${added.map((c) => c.file ?? c.dir).join(", ")}`);
  }
  for (const g of filled) log(`added to ${g.label}: ${lacks(g)}`);
  if (backup) log(`the config as it was is in ${path.basename(backup)}`);
  if (missing.length && !asked) {
    log(`\n${added.length ? "still not in it" : "new since it was made, or left out"}:`);
    list(missing, log);
    log(missing.length === 1 ? "add it with `npx ownshelf init --add-missing`"
      : `add them all with \`npx ownshelf init --add-missing\`, or only some with \`npx ownshelf init --collections ${missing[0].id}\``);
  }
  if (!asked) for (const { id, as } of similar) log(`\n${id} isn't in it, but ${as} searches the same place. to have both: \`npx ownshelf init --collections ${id}\``);
  if (gaps.length && !asked) {
    log("\nthe starter config also has:");
    for (const g of gaps) log(`  ${g.label}: ${lacks(g)}`);
    log(`add them with \`npx ownshelf init --add-fields\`${gaps.length > 1 ? `, or for one collection with \`--add-fields --collections ${gaps[0].id}\`` : ""}`);
  }
  if (!found.missing.length && !found.gaps.length) log("it has everything the starter config has.");
}

const count = (n, what) => `${n} ${what}${n === 1 ? "" : "s"}`;
/** "Books", or "Featured links (videos)" when the id isn't the label. */
const title = (c) => (c.label.toLowerCase() === c.id ? c.label : `${c.label} (${c.id})`);

function list(collections, log, numbered = false) {
  const width = Math.max(...collections.map((c) => title(c).length));
  collections.forEach((c, i) => log(`  ${numbered ? `${i + 1}. ` : ""}${title(c).padEnd(width)}  ${SEARCHES[c.catalog]}`));
}

/** "developer field, backlog option for status" */
function lacks(g) {
  const parts = [];
  if (g.fields.length) parts.push(`${g.fields.map((f) => f.name).join(", ")} field${g.fields.length > 1 ? "s" : ""}`);
  for (const { field, add } of g.options) parts.push(`${add.join(", ")} option${add.length > 1 ? "s" : ""} for ${field}`);
  return parts.join("; ");
}
