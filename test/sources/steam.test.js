import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fetchAccountSource, scoreRecord } from "../../src/sources/index.js";
import { parseSteamId } from "../../src/sources/steam.js";
import { normalize } from "../../src/config.js";
import { STARTER } from "../../src/init.js";
import { runImport } from "../../src/import/index.js";
import { listInbox, keep } from "../../src/inbox.js";
import { Store } from "../../src/store.js";

const KEY = "ABCDEF0123456789ABCDEF0123456789";
const ME = "76561190000000001";
const NOW = Date.UTC(2026, 11, 27);
const fixture = async (name) => JSON.parse(await readFile(new URL(`../fixtures/steam/${name}.json`, import.meta.url), "utf8"));

/**
 * A stand-in for Steam's API, answering by route. `owned` is the
 * GetOwnedGames fixture's name; achievements come from GetPlayerAchievements-<appid>,
 * or Steam's "no stats" error (HTTP 400).
 */
function steamStub({ owned = "GetOwnedGames", vanity = "ResolveVanityURL", fail } = {}) {
  const calls = [];
  const http = async (url) => {
    calls.push(url);
    if (fail) throw fail;
    const u = new URL(url);
    if (u.pathname.includes("ResolveVanityURL")) return Response.json(await fixture(vanity));
    if (u.pathname.includes("GetOwnedGames")) return Response.json(await fixture(owned));
    if (u.pathname.includes("GetPlayerAchievements")) {
      const app = u.searchParams.get("appid");
      try {
        return Response.json(await fixture(`GetPlayerAchievements-${app}`));
      } catch {
        return Response.json(await fixture("GetPlayerAchievements-none"), { status: 400 });
      }
    }
    return new Response("not found", { status: 404 });
  };
  return { http, calls };
}

const env = (id = ME) => ({ STEAM_API_KEY: KEY, STEAM_ID: id });

test("steam: STEAM_ID as a SteamID64, a /profiles/ URL, a /id/ URL or a bare custom name", async () => {
  assert.deepEqual(parseSteamId(ME), { id: ME });
  assert.deepEqual(parseSteamId(`https://steamcommunity.com/profiles/${ME}/`), { id: ME });
  assert.deepEqual(parseSteamId("https://steamcommunity.com/id/lanternfan/"), { vanity: "lanternfan" });
  assert.deepEqual(parseSteamId("steamcommunity.com/id/lanternfan"), { vanity: "lanternfan" });
  assert.deepEqual(parseSteamId("lanternfan"), { vanity: "lanternfan" });
  // links copied from a page of the profile, not its front
  assert.deepEqual(parseSteamId(`https://steamcommunity.com/profiles/${ME}/games/?tab=all`), { id: ME });
  assert.deepEqual(parseSteamId(`https://steamcommunity.com/${ME}/inventory`), { id: ME });
  assert.deepEqual(parseSteamId("https://steamcommunity.com/id/lanternfan/badges/"), { vanity: "lanternfan" });
  assert.throws(() => parseSteamId("12345"), /STEAM_ID should be your SteamID64/);

  // a custom URL is resolved first, then used
  const { http, calls } = steamStub();
  await fetchAccountSource("steam", env("https://steamcommunity.com/id/lanternfan/"), { http, now: NOW });
  const first = new URL(calls[0]);
  assert.equal(first.pathname, "/ISteamUser/ResolveVanityURL/v1/");
  assert.equal(first.searchParams.get("vanityurl"), "lanternfan");
  assert.equal(new URL(calls[1]).searchParams.get("steamid"), ME);

  // a SteamID64 skips that
  const direct = steamStub();
  await fetchAccountSource("steam", env(`https://steamcommunity.com/profiles/${ME}`), { http: direct.http, now: NOW });
  assert.ok(!direct.calls.some((u) => u.includes("ResolveVanityURL")));

  await assert.rejects(fetchAccountSource("steam", env("nobodyhere"), { http: steamStub({ vanity: "ResolveVanityURL-nomatch" }).http }),
    /Steam has no profile at steamcommunity\.com\/id\/nobodyhere/);
});

test("steam: missing keys are named, and a private profile says how to fix it", async () => {
  await assert.rejects(fetchAccountSource("steam", {}), /Steam needs STEAM_API_KEY and STEAM_ID in \.env/);
  await assert.rejects(fetchAccountSource("steam", { STEAM_API_KEY: KEY }), /Steam needs STEAM_ID in \.env/);
  await assert.rejects(fetchAccountSource("steam", env(), { http: steamStub({ owned: "GetOwnedGames-private" }).http }),
    { message: "Steam returned no games: set Profile → Privacy → Game details to Public" });
});

test("steam: owned games become records, with achievements for games played over an hour", async () => {
  const { http, calls } = steamStub();
  const seen = [];
  const { kind, records, notes } = await fetchAccountSource("steam", env(), { http, now: NOW, progress: (n, total) => seen.push(`${n}/${total}`) });
  assert.equal(kind, "games");
  assert.deepEqual(notes, []);
  // the key goes only to Steam's API
  assert.ok(calls.every((u) => new URL(u).origin === "https://api.steampowered.com"));
  const owned = new URL(calls[0]);
  assert.equal(owned.pathname, "/IPlayerService/GetOwnedGames/v1/");
  assert.equal(owned.searchParams.get("include_appinfo"), "1");
  assert.equal(owned.searchParams.get("include_played_free_games"), "1");
  // over 60 minutes: three games asked for achievements, in English
  const asked = calls.filter((u) => u.includes("GetPlayerAchievements")).map((u) => new URL(u).searchParams);
  assert.deepEqual(asked.map((p) => p.get("appid")).sort(), ["900001", "900002", "900003"]);
  assert.ok(asked.every((p) => p.get("l") === "en"));
  assert.deepEqual(seen, ["1/3", "2/3", "3/3"]);

  const by = Object.fromEntries(records.map((r) => [r.title, r]));
  assert.deepEqual(Object.keys(by), ["Lantern Keep", "Orchard of Gears", "Tidewater Rally", "Paper Comet", "Quiet Harbor"]);
  const lantern = by["Lantern Keep"];
  assert.equal(lantern.sourceId, "900001");
  assert.deepEqual(lantern.extra, { steam_appid: "900001" });
  assert.equal(lantern.image, "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/900001/library_600x900.jpg");
  assert.equal(lantern.url, "https://store.steampowered.com/app/900001/");
  assert.deepEqual(lantern.signals, { playtimeHours: 45.2, lastPlayed: "2024-12-24", achievements: { done: 9, total: 10 } });
  assert.equal(lantern.achievements.length, 10);
  assert.deepEqual(lantern.achievements[9], { name: "Long Night", done: false });
  // 90% of achievements: finished; played in the past 60 days: playing; never played: backlog; otherwise triage asks
  assert.deepEqual(records.map((r) => [r.title, r.status, Boolean(r.askStatus)]), [
    ["Lantern Keep", "finished", false],
    ["Orchard of Gears", "playing", false],
    ["Tidewater Rally", "", true],
    ["Paper Comet", "", true],
    ["Quiet Harbor", "backlog", false],
  ]);
  // no achievements is "none", not an error
  assert.equal(by["Tidewater Rally"].signals.achievements, undefined);
  assert.equal(by["Tidewater Rally"].achievements, undefined);
  assert.equal(by["Quiet Harbor"].signals.lastPlayed, undefined);
  assert.deepEqual(by["Quiet Harbor"].groups, ["never played"]);
  assert.deepEqual(by["Orchard of Gears"].groups, ["played lately"]);
});

test("steam: scores finished, hours, a little and never played", async () => {
  const { source, records } = await fetchAccountSource("steam", env(), { http: steamStub().http, now: NOW });
  const s = Object.fromEntries(records.map((r) => [r.title, scoreRecord(source, r)]));
  assert.deepEqual(s["Lantern Keep"], { score: 0.9, reasons: ["finished", "90% of achievements", "45 h played"] });
  assert.deepEqual(s["Orchard of Gears"], { score: 0.7, reasons: ["24 h played"] });
  assert.deepEqual(s["Tidewater Rally"], { score: 0.5, reasons: ["5 h played"] });
  assert.deepEqual(s["Paper Comet"], { score: 0.3, reasons: ["under an hour played"] });
  assert.deepEqual(s["Quiet Harbor"], { score: 0.1, reasons: ["never played"] });
});

test("steam: the key never shows in an error, whatever goes wrong", async () => {
  const leaky = new Error(`connect ECONNREFUSED https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?key=${KEY}`);
  const cases = [
    steamStub({ fail: leaky }).http,
    async () => new Response(`<html>Forbidden: key=${KEY}</html>`, { status: 403 }),
    async () => new Response(`oops ${KEY}`, { status: 500 }),
    async () => new Response(`not json ${KEY}`, { status: 200 }),
  ];
  const messages = [];
  for (const http of cases) {
    await assert.rejects(fetchAccountSource("steam", env(), { http }), (e) => {
      messages.push(e.message);
      return true;
    });
  }
  assert.ok(messages.every((m) => !m.includes(KEY)), messages.join("\n"));
  assert.match(messages[0], /^couldn't reach Steam/);
  assert.match(messages[1], /Steam turned down STEAM_API_KEY/);
});

test("steam: import to the inbox asks for a status Steam can't tell, and keeps achievements as milestones when ticked", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-steam-"));
  try {
    const config = normalize(structuredClone(STARTER), root);
    const games = config.collections.find((c) => c.id === "games");
    const r = await runImport({ config, env: env(), account: "steam", http: steamStub().http });
    assert.deepEqual([r.collection, r.added, r.suggested], ["games", 5, 3]);

    const inbox = Object.fromEntries((await listInbox(config, games)).map((e) => [e.record.title, e]));
    // no status from Steam: a pick with nothing chosen
    assert.deepEqual(inbox["Tidewater Rally"].picks, [{ field: "status", value: "", fit: "", options: ["playing", "finished", "backlog"], blankOk: true }]);
    assert.equal(inbox["Quiet Harbor"].shelf.value, "backlog");
    assert.equal(inbox["Tidewater Rally"].milestones, undefined);
    assert.deepEqual(inbox["Lantern Keep"].picks, []);
    assert.equal(inbox["Lantern Keep"].shelf.value, "finished");
    assert.deepEqual(inbox["Lantern Keep"].milestones, { field: "milestones", count: 10 });
    assert.deepEqual(inbox["Orchard of Gears"].milestones, { field: "milestones", count: 4 });

    const lantern = inbox["Lantern Keep"].key;
    const orchard = inbox["Orchard of Gears"].key;
    const tide = inbox["Tidewater Rally"].key;
    const out = await keep({
      config, collection: games, keys: [lantern, orchard, tide], covers: false,
      overrides: { [lantern]: { milestones: "achievements" }, [tide]: { status: "finished" } },
    });
    assert.ok(out.every((x) => x.ok), JSON.stringify(out));
    const kept = Object.fromEntries((await new Store(games).list()).map(({ data }) => [data.title, data]));
    assert.equal(kept["Lantern Keep"].status, "finished");
    assert.equal(kept["Lantern Keep"].milestones.length, 10);
    assert.deepEqual(kept["Lantern Keep"].milestones[0], { name: "First Light", done: true });
    assert.deepEqual(kept["Lantern Keep"].milestones[9], { name: "Long Night", done: false });
    // off unless ticked
    assert.equal(kept["Orchard of Gears"].milestones, undefined);
    assert.equal(kept["Tidewater Rally"].status, "finished");
    // the hidden id goes with it, so a re-import matches by app id, not only by title
    assert.equal(kept["Tidewater Rally"].steam_appid, "900003");

    // "no status": kept with the status left blank, not the default
    const comet = inbox["Paper Comet"].key;
    const [blank] = await keep({ config, collection: games, keys: [comet], overrides: { [comet]: { status: null } }, covers: false });
    assert.equal(blank.ok, true);
    assert.equal((await new Store(games).get(blank.id)).data.status, undefined);

    // importing again leaves what's kept alone
    const again = await runImport({ config, env: env(), account: "steam", http: steamStub().http });
    assert.deepEqual([again.added, again.already, again.waiting], [0, 4, 1]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("steam: achievements Steam doesn't answer for cost those games only, and say so", async () => {
  const { http: ok } = steamStub();
  let n = 0;
  const http = async (url, opts) => {
    if (!url.includes("GetPlayerAchievements")) return ok(url, opts);
    n++;
    if (n === 1) throw new Error("timed out");
    if (n === 2) return new Response("busy", { status: 429 });
    return ok(url, opts);
  };
  const { records, notes } = await fetchAccountSource("steam", env(), { http, now: NOW });
  assert.equal(records.length, 5); // the import went on
  assert.deepEqual(notes, ["no achievements for 2 games, because Steam didn't answer: import again later to fill them in"]);
  // a busy Steam isn't a private profile
  assert.ok(!notes.some((x) => /Privacy/.test(x)));
});

test("steam: --direct leaves a status Steam can't tell blank, not the default", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-steam-"));
  try {
    const config = normalize(structuredClone(STARTER), root);
    const games = config.collections.find((c) => c.id === "games");
    await runImport({ config, env: env(), account: "steam", http: steamStub().http, direct: true, covers: false });
    const kept = Object.fromEntries((await new Store(games).list()).map((x) => [x.data.title, x.data.status]));
    assert.equal(kept["Tidewater Rally"], undefined);
    assert.equal(kept["Lantern Keep"], "finished");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
