import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fetchAccountSource, getSource, scoreRecord } from "../../src/sources/index.js";
import { pageBlob, collectionItems, timing } from "../../src/sources/bandcamp.js";

timing.gap = 0;
const fixture = (name) => readFile(new URL(`../fixtures/bandcamp/${name}`, import.meta.url), "utf8");
const bandcamp = getSource("bandcamp");

/** A stand-in for fetch: the fan's page, then API pages in turn. Records each request. */
async function stub({ pages, html, status = 200 } = {}) {
  pages ??= [JSON.parse(await fixture("collection_items.json"))];
  html ??= await fixture("collection.html");
  const calls = [];
  const http = async (url, init = {}) => {
    calls.push({ url, ...init, body: init.body && JSON.parse(init.body) });
    if (url.includes("/api/fancollection/1/collection_items")) {
      const p = pages.shift();
      return p === "html" ? new Response("<!DOCTYPE html><html></html>", { status: 200 }) : Response.json(p);
    }
    return new Response(html, { status });
  };
  return { http, calls };
}

test("bandcamp: reads the data blob from #pagedata, entities and all", async () => {
  const blob = pageBlob(await fixture("collection.html"));
  assert.equal(blob.fan_data.fan_id, 4242);
  assert.equal(blob.collection_data.item_count, 5);
  assert.deepEqual(blob.collection_data.sequence, ["a1001", "a1002", "p2003"]);
  assert.equal(pageBlob("<html>no blob</html>"), null);
});

test("bandcamp: pages through the rest of the collection with the page's token", async () => {
  const { http, calls } = await stub();
  const items = await collectionItems("tidyfan", http);
  assert.equal(items.length, 5);
  assert.equal(calls[0].url, "https://bandcamp.com/tidyfan");
  assert.equal(calls[1].method, "POST");
  assert.deepEqual(calls[1].body, { fan_id: 4242, older_than_token: "1735732800:2003:a::", count: 3 });
  assert.equal(calls.length, 2);
});

test("bandcamp: maps items to albums, a package to its album, once", async () => {
  const { http } = await stub();
  const { kind, records } = await fetchAccountSource("bandcamp", {}, { user: "tidyfan", http });
  assert.equal(kind, "albums");
  assert.deepEqual(records.map((r) => [r.sourceId, r.title, r.creator, r.listened]), [
    ["a1001", "Harbor Lights", "The Paper Wolves", "2025-08-02"],
    ["a1002", "Glass Season", "Mira Solano", "2025-03-14"],
    ["a1003", "Northbound", "Halcyon Drift", "2025-01-01"], // the cassette; the download of it comes in once
    ["t3004", "Only Song", "Someone Else", "2020-03-21"],
  ]);
  const [harbor, , north, song] = records;
  assert.equal(harbor.notes, "The record that got me through a long winter.");
  assert.equal(harbor.image, "https://f4.bcbits.com/img/a5001_10.jpg");
  assert.equal(harbor.url, "https://paperwolves.bandcamp.com/album/harbor-lights");
  assert.deepEqual(harbor.extra, { bandcamp_id: "1001" });
  assert.deepEqual(harbor.groups, ["albums", "with a why"]);
  assert.deepEqual(song.groups, ["tracks"]);

  assert.deepEqual(scoreRecord(bandcamp, harbor), { score: 0.95, reasons: ["you wrote why"] });
  assert.deepEqual(scoreRecord(bandcamp, records[1]), { score: 0.7, reasons: ["bought"] });
  assert.deepEqual(scoreRecord(bandcamp, north), { score: 0.7, reasons: ["bought a physical copy"] });
  assert.deepEqual(scoreRecord(bandcamp, song), { score: 0.4, reasons: ["bought", "a single track"] });
});

test("bandcamp: needs a user, by --user or BANDCAMP_USER", async () => {
  await assert.rejects(fetchAccountSource("bandcamp", {}), /needs BANDCAMP_USER in \.env/);
  const { http, calls } = await stub();
  await fetchAccountSource("bandcamp", { BANDCAMP_USER: "tidyfan" }, { http });
  assert.equal(calls[0].url, "https://bandcamp.com/tidyfan");
});

test("bandcamp: clear errors for an unknown fan, a private page, and a refused page", async () => {
  await assert.rejects(fetchAccountSource("bandcamp", {}, { user: "nobody", http: (await stub({ status: 404 })).http }), /no Bandcamp fan called "nobody"/);
  await assert.rejects(fetchAccountSource("bandcamp", {}, { user: "x", http: (await stub({ html: "<html></html>" })).http }), /couldn't read the collection/);
  await assert.rejects(fetchAccountSource("bandcamp", {}, { user: "x", http: (await stub({ pages: ["html"] })).http }), /turned down the request/);
});
