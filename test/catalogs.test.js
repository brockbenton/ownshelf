import { test } from "node:test";
import assert from "node:assert/strict";
import { musicbrainz, timing } from "../src/catalogs/musicbrainz.js";

timing.gap = 0;
timing.retryWaits = [0, 0];

const group = { id: "g1", title: "Third Eye", "primary-type": "Album", "artist-credit": [{ name: "Tool" }] };

/** Stand in for fetch with a list of statuses; records each URL asked for. */
function fakeFetch(t, statuses) {
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    asked.push(String(url));
    const status = statuses.shift() ?? 200;
    return new Response(JSON.stringify(status === 200 ? { "release-groups": [group] } : { error: "busy" }), { status });
  });
  return asked;
}

test("musicbrainz: retries through busy 503s", async (t) => {
  const asked = fakeFetch(t, [503, 503, 200]);
  const results = await musicbrainz.search("third eye");
  assert.equal(asked.length, 3);
  assert.deepEqual(results.map((r) => [r.title, r.creator]), [["Third Eye", "Tool"]]);
});

test("musicbrainz: gives up with a plain message when it stays busy", async (t) => {
  fakeFetch(t, [503, 503, 503]);
  await assert.rejects(musicbrainz.search("third eye"), /busy; try again in a moment/);
});

test("musicbrainz: a search typed past never reaches the network", async (t) => {
  const asked = fakeFetch(t, []);
  const [older, newer] = await Promise.all([musicbrainz.search("third"), musicbrainz.search("third eye")]);
  assert.deepEqual(older, []);
  assert.equal(newer.length, 1);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /query=third\+eye/);
});

