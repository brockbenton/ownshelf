import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fetchAccountSource, getSource, scoreRecord } from "../../src/sources/index.js";
import { paging } from "../../src/sources/listenbrainz.js";
import { normalize } from "../../src/config.js";
import { STARTER } from "../../src/init.js";
import { runImport } from "../../src/import/index.js";
import { listInbox } from "../../src/inbox.js";

paging.size = 4;
const fixture = async (name) => JSON.parse(await readFile(new URL(`../fixtures/${name}`, import.meta.url), "utf8"));
const KEY = "0123456789abcdef0123456789abcdef";

/** A stand-in for fetch that answers each request with the next response, and records the URLs. */
function stub(responses) {
  const calls = [];
  const http = async (url, init = {}) => {
    calls.push({ url, headers: init.headers ?? {} });
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return r instanceof Response ? r : Response.json(r);
  };
  return { http, calls };
}

const lbPages = async () => [await fixture("listenbrainz/release-groups-0.json"), await fixture("listenbrainz/release-groups-1.json")];
const fmPages = async () => [await fixture("lastfm/topalbums-1.json"), await fixture("lastfm/topalbums-2.json")];

test("listenbrainz: pages by offset until plays run below 5, and maps release groups", async () => {
  const { http, calls } = stub(await lbPages());
  const { kind, records } = await fetchAccountSource("listenbrainz", {}, { user: "tidylistener", http });
  assert.equal(kind, "albums");
  assert.deepEqual(calls.map((c) => c.url), [
    "https://api.listenbrainz.org/1/stats/user/tidylistener/release-groups?range=all_time&count=4&offset=0",
    "https://api.listenbrainz.org/1/stats/user/tidylistener/release-groups?range=all_time&count=4&offset=4",
  ]);
  assert.equal(calls[0].headers.Authorization, undefined);
  // "Passing Through" has 3 plays: left out
  assert.deepEqual(records.map((r) => [r.title, r.creator, r.signals.plays]), [
    ["Harbor Lights", "The Paper Wolves", 412],
    ["Glass Season", "Mira Solano", 120],
    ["Stations", "Unknown Collective", 60],
    ["Northbound (Deluxe Edition)", "Halcyon Drift", 33],
    ["Lantern Season", "The Paper Wolves", 12],
    ["Copper Kettle", "Quill & Ember", 9],
  ]);
  const [harbor, , stations] = records;
  assert.equal(harbor.sourceId, "00000000-0000-4000-8000-0000000b0001");
  assert.deepEqual(harbor.extra, { musicbrainz_id: "00000000-0000-4000-8000-0000000b0001" });
  assert.equal(harbor.image, "https://coverartarchive.org/release-group/00000000-0000-4000-8000-0000000b0001/front-500");
  assert.equal(harbor.url, "https://musicbrainz.org/release-group/00000000-0000-4000-8000-0000000b0001");
  // no MusicBrainz id: keyed by name, no art
  assert.equal(stations.sourceId, "name:unknown collective|stations");
  assert.equal(stations.image, "");
  assert.deepEqual(stations.extra, {});
});

test("listenbrainz: scores plays within your own spread", async () => {
  const { http } = stub(await lbPages());
  const { source, records } = await fetchAccountSource("listenbrainz", { LISTENBRAINZ_USER: "tidylistener" }, { http });
  const s = Object.fromEntries(records.map((r) => [r.title, scoreRecord(source, r)]));
  assert.deepEqual(s["Harbor Lights"], { score: 0.95, reasons: ["among your most played", "412 plays"] });
  assert.deepEqual(s["Glass Season"], { score: 0.8, reasons: ["120 plays"] });
  assert.deepEqual(s.Stations, { score: 0.5, reasons: ["60 plays"] });
  assert.deepEqual(s["Copper Kettle"], { score: 0.3, reasons: ["9 plays"] });
  assert.deepEqual(records[0].groups, ["most played"]);
});

test("listenbrainz: stats not calculated yet, unknown users, and a token when there is one", async () => {
  await assert.rejects(fetchAccountSource("listenbrainz", {}, { user: "new", http: stub([new Response(null, { status: 204 })]).http }), /ListenBrainz hasn't calculated your stats yet; try again later/);
  await assert.rejects(fetchAccountSource("listenbrainz", {}, { user: "zz", http: stub([Response.json({ code: 404, error: "Cannot find user: zz" }, { status: 404 })]).http }), /no ListenBrainz user called "zz"/);
  await assert.rejects(fetchAccountSource("listenbrainz", {}), /needs LISTENBRAINZ_USER in \.env \(or --user <name>\)/);
  const { http, calls } = stub([{ payload: { release_groups: [], total_release_group_count: 0 } }]);
  await fetchAccountSource("listenbrainz", { LISTENBRAINZ_USER: "me", LISTENBRAINZ_TOKEN: "tok" }, { http });
  assert.equal(calls[0].headers.Authorization, "Token tok");
});

test("lastfm: pages user.getTopAlbums and maps albums, without the placeholder star", async () => {
  const { http, calls } = stub(await fmPages());
  const { records, source } = await fetchAccountSource("lastfm", { LASTFM_API_KEY: KEY, LASTFM_USER: "tidylistener" }, { http });
  assert.equal(calls.length, 2);
  const u = new URL(calls[1].url);
  assert.deepEqual([u.searchParams.get("method"), u.searchParams.get("period"), u.searchParams.get("page"), u.searchParams.get("user")], ["user.gettopalbums", "overall", "2", "tidylistener"]);
  assert.deepEqual(records.map((r) => [r.title, r.creator, r.signals.plays]), [
    ["Harbor Lights", "The Paper Wolves", 800],
    ["Glass Season", "Mira Solano", 210],
    ["Coastline Sessions", "Various Artists", 40],
    ["Copper Kettle", "Quill & Ember", 7],
  ]);
  const [harbor, glass, coast, copper] = records;
  assert.deepEqual(harbor.extra, { musicbrainz_id: "00000000-0000-4000-8000-0000000b0001" });
  assert.equal(harbor.image, "https://lastfm.freetls.fastly.net/i/u/1/extralarge.png");
  assert.equal(glass.sourceId, "name:mira solano|glass season");
  assert.equal(coast.image, "");
  assert.equal(copper.image, "");
  assert.deepEqual(scoreRecord(source, harbor), { score: 0.95, reasons: ["among your most played", "800 plays"] });
});

test("lastfm: a key Last.fm won't take says to use ListenBrainz, and the key never shows", async () => {
  const pro = await fixture("lastfm/error-pro.json");
  const env = { LASTFM_API_KEY: KEY, LASTFM_USER: "me" };
  await assert.rejects(fetchAccountSource("lastfm", env, { http: stub([pro]).http }), (e) => {
    assert.match(e.message, /Last\.fm now needs a Pro subscription for API keys; use ListenBrainz instead/);
    assert.ok(!e.message.includes(KEY));
    return true;
  });
  // even when Last.fm or the network repeats the URL, key and all
  const echo = { error: 8, message: `Operation failed for https://ws.audioscrobbler.com/2.0/?api_key=${KEY}` };
  await assert.rejects(fetchAccountSource("lastfm", env, { http: stub([echo]).http }), (e) => !e.message.includes(KEY) && /Operation failed/.test(e.message));
  await assert.rejects(fetchAccountSource("lastfm", env, { http: stub([new TypeError(`fetch failed for ?api_key=${KEY}`)]).http }), (e) => !e.message.includes(KEY) && /couldn't reach Last\.fm/.test(e.message));
  await assert.rejects(fetchAccountSource("lastfm", { LASTFM_USER: "me" }), /needs LASTFM_API_KEY in \.env/);
});

test("boost: play counts land on albums already in the inbox, by MusicBrainz id then by name, and nothing new comes in", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-boost-"));
  try {
    const config = normalize(structuredClone(STARTER), root);
    const albums = config.collections.find((c) => c.id === "albums");
    // what's waiting: a CSV of albums (no MusicBrainz ids), with one carrying an id as Bandcamp or Apple might
    const csv = path.join(root, "albums.csv");
    await writeFile(csv, "Title,Artist\nHarbor Lights,The Paper Wolves\nNorthbound,Halcyon Drift\nglass season,MIRA SOLANO\nNot Scrobbled,Nobody\n");
    await runImport({ config, file: csv, into: "albums" });
    const before = await listInbox(config, albums);
    assert.equal(before.length, 4);
    assert.ok(before.every((e) => e.score === 0.5));

    const dry = await runImport({ config, account: "listenbrainz", user: "tidylistener", boost: true, dryRun: true, http: stub(await lbPages()).http });
    assert.deepEqual([dry.boost, dry.matched, dry.raised, dry.collection], [true, 3, 2, "albums"]);
    assert.ok((await listInbox(config, albums)).every((e) => e.score === 0.5), "a dry run changes nothing");

    const r = await runImport({ config, account: "listenbrainz", user: "tidylistener", boost: true, http: stub(await lbPages()).http });
    // "Northbound" matches "Northbound (Deluxe Edition)"; case doesn't matter
    assert.deepEqual([r.matched, r.raised], [3, 2]);
    const after = Object.fromEntries((await listInbox(config, albums)).map((e) => [e.record.title, e]));
    assert.equal(Object.keys(after).length, 4);
    assert.deepEqual([after["Harbor Lights"].score, after["Harbor Lights"].reasons], [0.95, ["among your most played", "412 plays on ListenBrainz"]]);
    assert.equal(after["Harbor Lights"].record.extra.musicbrainz_id, "00000000-0000-4000-8000-0000000b0001");
    assert.deepEqual([after["glass season"].score, after["glass season"].reasons], [0.8, ["120 plays on ListenBrainz"]]);
    assert.equal(after.Northbound.record.signals.scrobbles, 33);
    assert.equal(after.Northbound.score, 0.5); // 33 plays isn't more than the CSV's neutral 0.5
    assert.equal(after["Not Scrobbled"].record.signals.scrobbles, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("listenbrainz: an album listed twice without an id comes in once with both counts, and a capped list says so", async () => {
  const row = (name, artist, plays, mbid = null) => ({ artist_name: artist, release_group_name: name, listen_count: plays, release_group_mbid: mbid });
  const full = [row("Blood Moon", "Tide Waits", 29), row("Blood Moon", "Tide Waits", 53), row("Low Hills", "Ode Marlow", 20, "00000000-0000-4000-8000-0000000b0099"), row("Pale Fire", "Ines Vale", 8)];
  // a full page, then nothing: the stats stop there although the user has more
  const { http } = stub([{ payload: { release_groups: full, total_release_group_count: 900 } }, { payload: { release_groups: [], total_release_group_count: 900 } }]);
  const { records, notes } = await fetchAccountSource("listenbrainz", {}, { user: "u", http });
  assert.deepEqual(records.map((r) => [r.title, r.signals.plays]), [["Blood Moon", 82], ["Low Hills", 20], ["Pale Fire", 8]]);
  assert.deepEqual(notes, ["ListenBrainz's stats cover your 4 most played albums of 900; the rest are left out"]);
});
