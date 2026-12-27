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

test("starter config: valid, with a channels collection for every generator", () => {
  const config = normalize(structuredClone(STARTER), "/tmp/site");
  const channels = config.collections.find((c) => c.id === "channels");
  assert.equal(channels.catalog, "youtube");
  assert.equal(channels.aspect, "1 / 1");
  assert.equal(channels.imageField, "avatar");
  assert.deepEqual(channels.fields.filter((f) => f.type === "hidden").map((f) => f.name), ["url", "channel_id"]);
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
