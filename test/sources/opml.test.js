import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { detectSource, getSource, readFileSource, scoreRecord } from "../../src/sources/index.js";
import { decodeEntities, attributes } from "../../src/sources/xml.js";

const fixture = (name) => readFile(new URL(`../fixtures/opml/${name}`, import.meta.url));

test("opml: detected by its <opml> root, before the catch-all CSV", async () => {
  for (const name of ["flat.opml", "folders.opml", "overcast.opml"]) {
    assert.equal(detectSource(await fixture(name), name).id, "opml", name);
  }
  assert.equal(detectSource(Buffer.from("Title,Author\nx,y\n")).id, "csv");
});

test("opml: a flat file gives one show per rss outline, with entities decoded", async () => {
  const { kind, records } = await readFileSource(await fixture("flat.opml"));
  assert.equal(kind, "podcasts");
  assert.deepEqual(records.map((r) => r.title), ["Quiet Harbor", "Field Notes & Fables", 'The "Lantern" Hour']);
  const [first, second] = records;
  assert.equal(first.source, "opml");
  assert.equal(first.sourceId, "https://feeds.example.com/quiet-harbor.xml");
  assert.equal(first.extra.feed, first.sourceId);
  assert.equal(first.url, "https://quietharbor.example.com/");
  assert.equal(second.sourceId, "https://feeds.example.com/field-notes?format=rss&v=2");
  assert.equal(second.url, "");
  assert.deepEqual(first.groups, []);
  assert.deepEqual(scoreRecord(getSource("opml"), first), { score: 0.5, reasons: ["subscribed"] });
});

test("opml: folders are walked, become groups, and a show listed twice comes in once", async () => {
  const { source, records } = await readFileSource(await fixture("folders.opml"));
  assert.deepEqual(records.map((r) => [r.title, r.groups]), [
    ["Tidepool Radio", ["Science"]],
    ["Small Engines", ["Science"]],
    ["Night Market Tales — Weekly", ["Stories"]],
  ]);
  // the commented-out outline isn't a show
  assert.ok(!records.some((r) => r.title === "Commented Out"));
  assert.ok(records.every((r) => scoreRecord(source, r).score === 0.5));
});

test("opml: Overcast's all-data export counts played episodes and dates them", async () => {
  const { source, records } = await readFileSource(await fixture("overcast.opml"));
  const by = Object.fromEntries(records.map((r) => [r.title, r]));
  assert.deepEqual(Object.keys(by), ["Copper Kettle Talks", "Long Way Round", "Unheard Signals", "Old Flame FM"]);

  const ck = by["Copper Kettle Talks"];
  assert.equal(ck.signals.plays, 2); // in progress and unplayed don't count
  assert.equal(ck.signals.episodes, 4);
  assert.equal(ck.started, "2021-04-03");
  assert.equal(ck.listened, "2021-05-02");
  assert.deepEqual(ck.groups, ["subscribed", "played"]);
  assert.deepEqual(scoreRecord(source, ck), { score: 0.6, reasons: ["2 episodes played"] });

  const lwr = by["Long Way Round"];
  assert.equal(lwr.signals.plays, 11);
  assert.equal(lwr.started, "2020-01-07");
  assert.deepEqual(scoreRecord(source, lwr), { score: 0.9, reasons: ["11 episodes played"] });

  assert.deepEqual(scoreRecord(source, by["Unheard Signals"]), { score: 0.5, reasons: ["subscribed"] });
  assert.equal(by["Unheard Signals"].started, undefined);

  const old = by["Old Flame FM"];
  assert.deepEqual(old.groups, ["no longer subscribed", "played"]);
  assert.deepEqual(scoreRecord(source, old), { score: 0.6, reasons: ["1 episode played"] });
  assert.deepEqual(scoreRecord(source, { ...old, signals: { plays: 0, subscribed: false } }), { score: 0.3, reasons: ["no longer subscribed"] });
  // the playlist's episode reference isn't a show and isn't counted twice
  assert.equal(records.length, 4);
});

test("xml: entities and attributes", () => {
  assert.equal(decodeEntities("a &amp; b &#8212; &#x2014; &lt;&gt; &bogus;"), "a & b — — <> &bogus;");
  assert.deepEqual(attributes(` a="1" b='x &amp; y' c=bare d`), { a: "1", b: "x & y", c: "bare", d: "" });
});
