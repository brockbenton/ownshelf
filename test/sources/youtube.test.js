import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp, mkdir, copyFile, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectSource, getSource, readFileSource, scoreRecord } from "../../src/sources/index.js";
import { countWatched } from "../../src/sources/youtube.js";
import { normalize } from "../../src/config.js";
import { STARTER } from "../../src/init.js";
import { runImport } from "../../src/import/index.js";
import { listInbox, keep, coversFor } from "../../src/inbox.js";
import { Store } from "../../src/store.js";

const DIR = fileURLToPath(new URL("../fixtures/youtube/", import.meta.url));
const fixture = (name) => readFile(path.join(DIR, name));
const youtube = getSource("youtube");
const A = "UCAa1Aa1Aa1Aa1Aa1Aa1Aa1x";
const B = "UCBb2Bb2Bb2Bb2Bb2Bb2Bb2y";
const C = "UCCc3Cc3Cc3Cc3Cc3Cc3Cc3z";

/** A Takeout zip, laid out the way Google lays it out, with the given files from the fixtures. */
async function takeout(root, files, folder = "YouTube and YouTube Music") {
  const where = { "subscriptions.csv": "subscriptions", "watch-history.json": "history" };
  for (const f of files) {
    const dir = path.join(root, "Takeout", folder, where[f]);
    await mkdir(dir, { recursive: true });
    await copyFile(path.join(DIR, f), path.join(dir, f));
  }
  const out = path.join(root, "takeout-20260101T000000Z-001.zip");
  execFileSync("zip", ["-qr", out, "Takeout"], { cwd: root });
  return out;
}

const withTemp = async (fn) => {
  const root = await mkdtemp(path.join(tmpdir(), "ownshelf-yt-"));
  try {
    return await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("youtube: subscriptions.csv and a Takeout zip are detected before the catch-all CSV", async () => {
  assert.equal(detectSource(await fixture("subscriptions.csv"), "subscriptions.csv").id, "youtube");
  await withTemp(async (root) => {
    assert.equal(detectSource(await readFile(await takeout(root, ["subscriptions.csv"]))).id, "youtube");
  });
  // other CSVs still go where they went
  assert.equal(detectSource(Buffer.from("Title,Author\nx,y\n")).id, "csv");
});

test("youtube: the CSV gives one channel per row, linked over https, scored for you to decide", async () => {
  const { kind, records, notes } = await readFileSource(await fixture("subscriptions.csv"));
  assert.equal(kind, "channels");
  assert.deepEqual(notes, []);
  assert.deepEqual(records.map((r) => r.title), ["Lathe & Lumber", "Quiet Orbit Science", "Tiny Kitchen Diaries", "Pixel Ferns"]);
  const [first] = records;
  assert.equal(first.source, "youtube");
  assert.equal(first.sourceId, A);
  assert.equal(first.url, `https://www.youtube.com/channel/${A}`);
  assert.deepEqual(first.extra, { channel_id: A, url: first.url, site: "YouTube" });
  assert.deepEqual(scoreRecord(youtube, first), { score: 0.5, reasons: ["subscribed"] });
});

test("youtube: translated headers are read by position", async () => {
  const fr = Buffer.from(`ID de la chaîne,URL de la chaîne,Titre de la chaîne\n${C},http://www.youtube.com/channel/${C},Cuisine Minuscule\n`);
  assert.equal(detectSource(fr, "abonnements.csv").id, "youtube");
  const { records } = await readFileSource(fr);
  assert.deepEqual(records.map((r) => [r.sourceId, r.title]), [[C, "Cuisine Minuscule"]]);
  // no header row at all
  const bare = Buffer.from(`${B},,Quiet Orbit Science\n`);
  const { records: [only] } = await readFileSource(bare);
  assert.equal(only.url, `https://www.youtube.com/channel/${B}`);
});

test("youtube: a Takeout zip with the watch history ranks channels by videos watched", async () => {
  await withTemp(async (root) => {
    const { records, notes } = await readFileSource(await readFile(await takeout(root, ["subscriptions.csv", "watch-history.json"])));
    assert.deepEqual(notes, []);
    const by = Object.fromEntries(records.map((r) => [r.title, r]));
    assert.equal(by["Lathe & Lumber"].signals.videosWatched, 22);
    assert.deepEqual(scoreRecord(youtube, by["Lathe & Lumber"]), { score: 0.9, reasons: ["22 videos watched"] });
    assert.deepEqual(scoreRecord(youtube, by["Quiet Orbit Science"]), { score: 0.6, reasons: ["3 videos watched"] });
    assert.deepEqual(scoreRecord(youtube, by["Pixel Ferns"]), { score: 0.3, reasons: ["subscribed, none watched"] });
    assert.deepEqual(by["Pixel Ferns"].groups, ["not watched"]);
    assert.deepEqual(by["Lathe & Lumber"].groups, ["watched"]);
    // a channel you watched but don't follow isn't a subscription
    assert.equal(records.length, 4);
  });
});

test("youtube: Takeout folders in another language still work, and a zip without history says so", async () => {
  await withTemp(async (root) => {
    const { records, notes } = await readFileSource(await readFile(await takeout(root, ["subscriptions.csv"], "YouTube et YouTube Music")));
    assert.equal(records.length, 4);
    assert.match(notes[0], /no watch history/);
  });
});

test("youtube: your own channel.csv, listed first in the zip, isn't read as subscriptions", async () => {
  await withTemp(async (root) => {
    // Takeout's channels/channel.csv also starts with a UC… id; zip puts "channels" ahead of "subscriptions"
    const own = path.join(root, "Takeout", "YouTube and YouTube Music", "channels");
    await mkdir(own, { recursive: true });
    await writeFile(path.join(own, "channel.csv"), `Channel ID,Channel Title (Original),Channel Visibility\n${C},My Own Channel,Public\n`);
    const { records } = await readFileSource(await readFile(await takeout(root, ["subscriptions.csv"])));
    assert.equal(records.length, 4);
    assert.ok(!records.some((r) => r.sourceId === C && r.title === "Public"));
  });
});

test("youtube: a zip without subscriptions is a clear error", async () => {
  await withTemp(async (root) => {
    const dir = path.join(root, "Takeout", "YouTube and YouTube Music", "playlists");
    await mkdir(dir, { recursive: true });
    execFileSync("sh", ["-c", `printf 'Playlist Id,Title\\nPLx,Later\\n' > '${dir}/playlists.csv'`]);
    execFileSync("zip", ["-qr", "t.zip", "Takeout"], { cwd: root });
    await assert.rejects(readFileSource(await readFile(path.join(root, "t.zip"))), /no YouTube subscriptions\.csv/);
  });
});

test("youtube: the history is counted a piece at a time, links split across pieces counted once", async () => {
  const text = await fixture("watch-history.json");
  async function* pieces(size) {
    for (let i = 0; i < text.length; i += size) yield text.subarray(i, i + size);
  }
  for (const size of [7, 61, 4096]) {
    const counts = await countWatched(pieces(size));
    assert.equal(counts.get(A), 22, `pieces of ${size}`);
    assert.equal(counts.get(B), 3, `pieces of ${size}`);
  }
  // the HTML history links channels the same way, and JSON may escape slashes
  const html = `<a href="https://www.youtube.com/watch?v=x">V</a><br><a href="https://www.youtube.com/channel/${C}">C</a>`;
  const escaped = `{"url":"https:\\/\\/www.youtube.com\\/channel\\/${C}"}`;
  assert.equal((await countWatched([Buffer.from(html + escaped)])).get(C), 2);
});

test("youtube: imports land in the channels inbox, and keeping fills the link and channel id", async () => {
  await withTemp(async (root) => {
    const config = normalize(structuredClone(STARTER), root);
    const channels = config.collections.find((c) => c.id === "channels");
    const r = await runImport({ config, file: path.join(DIR, "subscriptions.csv") });
    assert.equal(r.collection, "channels");
    assert.equal(r.added, 4);
    const inbox = await listInbox(config, channels);
    assert.equal(inbox.length, 4);
    // avatars wait for keep: the inbox doesn't fetch a channel page per row
    const asked = [];
    const thumbs = await coversFor({ config, collection: channels, keys: inbox.map((e) => e.key), find: async () => asked.push(1) });
    assert.equal(asked.length, 0);
    assert.ok(Object.values(thumbs).every((t) => t === ""));

    const [kept] = await keep({ config, collection: channels, keys: [inbox.find((e) => e.record.sourceId === A).key], covers: false });
    assert.ok(kept.ok);
    const [item] = await new Store(channels).list();
    assert.equal(item.data.title, "Lathe & Lumber");
    assert.equal(item.data.channel_id, A);
    assert.equal(item.data.url, `https://www.youtube.com/channel/${A}`);
    // a re-import knows it's there by its channel id
    const again = await runImport({ config, file: path.join(DIR, "subscriptions.csv") });
    assert.equal(again.already, 1);

    // the same name on another site is another channel, not "already there"
    await new Store(channels).create({ title: "Quiet Orbit Science", site: "nebula.tv", url: "https://nebula.tv/quietorbit", channel_id: "" });
    const third = await runImport({ config, file: path.join(DIR, "subscriptions.csv") });
    assert.equal(third.already, 1);
  });
});
