// The site templates can't be built here (no Jekyll, Hugo, Astro or
// Eleventy), so these check each generator's pages hold the sections the
// starter collections fill, reading the fields those collections write.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { normalize } from "../src/config.js";
import { STARTER, starter, GENERATORS } from "../src/init.js";

const T = (p) => readFile(new URL(`../templates/${p}`, import.meta.url), "utf8");
const WATCHING = {
  jekyll: "jekyll/library/watching.html",
  hugo: "hugo/layouts/library/watching.html",
  astro: "astro/src/pages/library/watching.astro",
  eleventy: "eleventy/library/watching.njk",
};
// where each generator's channel markup lives, beside the page
const CHANNEL_PARTS = { astro: "astro/src/components/ownshelf/Channel.astro", eleventy: "eleventy/_includes/ownshelf/macros.njk" };
const LISTENING = {
  jekyll: "jekyll/library/listening.html",
  hugo: "hugo/layouts/library/listening.html",
  astro: "astro/src/pages/library/listening.astro",
  eleventy: "eleventy/library/listening.njk",
};
const FEATURED = {
  jekyll: "jekyll/_includes/ownshelf/featured.html",
  hugo: "hugo/layouts/partials/ownshelf/featured.html",
  astro: "astro/src/components/ownshelf/Featured.astro",
  eleventy: "eleventy/_includes/ownshelf/macros.njk",
};

test("starter config: valid, with a channels collection for every generator", () => {
  const config = normalize(structuredClone(STARTER), "/tmp/site");
  const channels = config.collections.find((c) => c.id === "channels");
  assert.equal(channels.catalog, "channels");
  assert.equal(channels.aspect, "1 / 1");
  assert.equal(channels.imageField, "avatar");
  assert.equal(channels.label, "Channels");
  assert.equal(channels.subtitleField, "site");
  // the link shows in the editor; the channel id stays out of sight; no rating
  assert.deepEqual(channels.fields.filter((f) => f.type === "url").map((f) => [f.name, f.label]), [["url", "link"]]);
  assert.deepEqual(channels.fields.filter((f) => f.type === "hidden").map((f) => f.name), ["channel_id"]);
  assert.ok(!channels.fields.some((f) => f.type === "rating"));
  for (const gen of GENERATORS) {
    const c = normalize(starter(gen), "/tmp/site").collections.find((x) => x.id === "channels");
    assert.match(c.file, /channels\.json$/, gen);
  }
});

test("templates: every generator's watching room has a channels section of linked round avatars", async () => {
  for (const gen of GENERATORS) {
    const page = await T(WATCHING[gen]);
    const part = CHANNEL_PARTS[gen] ? await T(CHANNEL_PARTS[gen]) : page;
    assert.match(page, />channels </, gen);
    assert.match(page, /os-avatars/, gen);
    assert.match(page, /channels/, gen);
    for (const field of ["avatar", "url", "title"]) assert.match(page + part, new RegExp(`\\.${field}\\b`), `${gen}: ${field}`);
    assert.match(part, /class="os-channel"/, gen);
    // hidden when empty, and the empty room mentions channels
    assert.match(page, /a film, a show or a channel/, gen);
  }
  const lib = await T("astro/src/components/ownshelf/lib.ts");
  assert.match(lib, /channels/);
  const css = await T("ownshelf.css");
  assert.match(css, /\.os-channel \.os-poster \{[^}]*border-radius: 50%/);
});

test("starter config: a Featured links collection of rated 16:9 links, notes kept as the item's notes", () => {
  const config = normalize(structuredClone(STARTER), "/tmp/site");
  const videos = config.collections.find((c) => c.id === "videos");
  assert.equal(videos.label, "Featured links");
  assert.equal(videos.catalog, "oembed");
  assert.equal(videos.aspect, "16 / 9");
  assert.equal(videos.body, "notes");
  assert.equal(videos.imageField, "thumbnail");
  assert.deepEqual(videos.fields.map((f) => [f.name, f.type, f.from ?? ""]), [
    ["title", "text", "title"], ["creator", "text", "creator"], ["url", "url", "url"],
    ["provider", "hidden", "provider"], ["added", "date", ""], ["rating", "rating", ""], ["thumbnail", "image", "image"],
  ]);
});

test("templates: a featured section of linked 16:9 thumbnails, in watching", async () => {
  for (const gen of GENERATORS) {
    const part = await T(FEATURED[gen]);
    assert.match(part, />featured </, gen);
    assert.match(part, /class="os-featured"/, gen);
    // a link, never an embedded player
    assert.match(part, /class="os-feature-link" href=/, gen);
    assert.doesNotMatch(part, /<iframe/, gen);
    for (const field of ["thumbnail", "url", "title", "creator", "notes"]) assert.match(part, new RegExp(`\\.${field}\\b`), `${gen}: ${field}`);
    const watching = await T(WATCHING[gen]);
    const listening = await T(LISTENING[gen]);
    assert.match(watching, /featured/i, gen);
    // every featured link is a video, so none go to listening
    assert.doesNotMatch(listening, /featured|videos/i, `${gen}: listening has no featured links`);
    assert.doesNotMatch(watching, /soundcloud/i, gen);
  }
  const css = await T("ownshelf.css");
  assert.match(css, /\.os-feature-art \{[^}]*aspect-ratio: 16 \/ 9/);
});

test("templates: a watchlist stays off every generator's watching page", async () => {
  for (const g of Object.keys(WATCHING)) {
    const text = await T(g === "astro" ? "astro/src/components/ownshelf/lib.ts" : WATCHING[g]);
    assert.ok((text.match(/["']watchlist["']/g) ?? []).length >= 2, `${g}: films and shows both leave it out`);
  }
});

test("templates: dates go through each generator's date helper, which takes unquoted and partial ones", async () => {
  // YAML reads an unquoted date as a Date: string methods on one broke Astro's build and Eleventy's years
  for (const room of ["watching", "listening", "playing"]) {
    assert.doesNotMatch(await T(`jekyll/library/${room}.html`), /\| date:/, room);
    assert.doesNotMatch(await T(`hugo/layouts/library/${room}.html`), /time\.Format/, room);
  }
  assert.match(await T("hugo/layouts/partials/ownshelf/date.html"), /findRE/);
  assert.match(await T("jekyll/_includes/ownshelf/date.html"), /os_date\.size == 10/);
  assert.match(await T("astro/src/components/ownshelf/lib.ts"), /instanceof Date/);
  assert.doesNotMatch(await T("astro/src/pages/library/index.astro"), /finished\.(localeCompare|slice)/);
  for (const f of ["_includes/ownshelf/macros.njk", "library/index.njk"]) assert.match(await T(`eleventy/${f}`), /toISOString/, f);
  // Hugo's "not in" drops shows that have no status
  assert.doesNotMatch(await T("hugo/layouts/library/watching.html"), /\(where [^)]*"not in"/);
});
