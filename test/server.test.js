import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { request } from "node:http";
import { normalize } from "../src/config.js";
import { STARTER } from "../src/init.js";
import { startServer } from "../src/server.js";
import { saveImage, isPrivate } from "../src/images.js";

const root = await mkdtemp(path.join(tmpdir(), "ownshelf-server-"));
const config = normalize(structuredClone(STARTER), root);
const { server, url } = await startServer({ config, env: {}, port: 0 });
after(() => server.close());

const index = await fetch(url);
const token = (await index.text()).match(/name="ownshelf-token" content="([^"]+)"/)[1];
const cookie = index.headers.get("set-cookie").split(";")[0];

const api = (method, p, body, headers = {}) =>
  fetch(url + "api/" + p, {
    method,
    headers: { "X-Ownshelf-Token": token, "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

/** fetch() won't let us set Host, so use http.request for that one. */
const rawGet = (p, headers) =>
  new Promise((resolve, reject) => {
    request(url + p, { headers }, (res) => { res.resume(); resolve(res.statusCode); }).on("error", reject).end();
  });

test("server: refuses other Host headers and requests without the token", async () => {
  assert.equal(await rawGet("api/config", { Host: "evil.example", "X-Ownshelf-Token": token }), 403);
  assert.equal((await fetch(url + "api/config")).status, 403);
  assert.equal((await api("GET", "config")).status, 200);
});

test("server: static files can't escape their folders", async () => {
  assert.equal((await fetch(url + "ui/..%2f..%2fpackage.json")).status, 404);
  assert.equal((await fetch(url + "site/..%2f..%2fetc%2fpasswd.png", { headers: { cookie } })).status, 404);
});

test("server: site images need the admin's cookie", async () => {
  await mkdir(path.join(root, "img"), { recursive: true });
  await writeFile(path.join(root, "img", "x.png"), Buffer.alloc(300));
  assert.equal((await fetch(url + "site/img/x.png")).status, 403);
  assert.equal((await fetch(url + "site/img/x.png", { headers: { cookie } })).status, 200);
});

test("server: bad input is a 4xx, not a crash", async () => {
  assert.equal((await api("GET", "films/items/%E0%A4%A")).status, 400);
  assert.equal((await api("POST", "films/items", { values: null })).status, 400);
  assert.equal((await api("POST", "films/items", [])).status, 400);
  assert.equal((await api("POST", "books/items", { values: { title: "X" }, body: 5 })).status, 400);
  assert.equal((await api("POST", "books/items", { values: { title: { a: 1 } } })).status, 422);
  assert.equal((await api("POST", "books/items", { values: { title: "X" }, image: "nope" })).status, 400);
  const bad = await api("POST", "books/items", { values: { title: "Y", shelf: "<b>pwn</b>" } });
  assert.equal(bad.status, 422);
  assert.match((await bad.json()).error, /shelf must be one of/);
});

test("server: saves at the same moment don't lose each other", async () => {
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => api("POST", "films/items", { values: { title: `F${i}` } })));
  assert.ok(results.every((r) => r.status === 201));
  const films = JSON.parse(await readFile(path.join(root, "_data", "films.json"), "utf8"));
  assert.equal(films.filter((f) => /^F\d+$/.test(f.title)).length, 20);
});

test("server: hand-named markdown files can be edited and deleted", async () => {
  await mkdir(path.join(root, "_books"), { recursive: true });
  await writeFile(path.join(root, "_books", "My Book.md"), "---\ntitle: hand made\nshelf: someday\n---\n");
  // keeps a select value the file already had, even though it isn't an option
  const put = await api("PUT", `books/items/${encodeURIComponent("My Book")}`, { values: { title: "Renamed", shelf: "someday" } });
  assert.equal(put.status, 200);
  assert.match(await readFile(path.join(root, "_books", "My Book.md"), "utf8"), /title: "Renamed"/);
  assert.equal((await api("DELETE", `books/items/${encodeURIComponent("My Book")}`)).status, 200);
  assert.equal((await api("GET", `books/items/${encodeURIComponent("../x")}`)).status, 404);
  assert.equal((await api("GET", `books/items/_index`)).status, 404);
});

test("images: refuses to download from this machine or the LAN", async () => {
  const col = config.collections.find((c) => c.id === "films");
  for (const u of ["http://127.0.0.1:1/x.jpg", "http://localhost/x.jpg", "http://[::1]/x.jpg", "http://169.254.169.254/latest"]) {
    await assert.rejects(saveImage(col, u, "x"), /public internet/, u);
  }
  assert.equal(isPrivate("192.168.0.10"), true);
  assert.equal(isPrivate("::ffff:10.0.0.1"), true);
  assert.equal(isPrivate("8.8.8.8"), false);
});
