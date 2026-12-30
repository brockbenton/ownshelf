import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { normalize, ConfigError } from "../src/config.js";
import { createPublisher, managedPaths, commitMessage, git } from "../src/publish.js";
import { startServer } from "../src/server.js";

const FILMS = {
  collections: [{
    id: "films", label: "Films", format: "json", file: "_data/films.json",
    images: { dir: "assets/films" },
    fields: [{ name: "title" }, { name: "year" }, { name: "poster", type: "image" }],
  }],
};

const quiet = { warn() {} };

/** A site repo with a bare "origin" it tracks, like a clone of a GitHub repo. */
async function site(publish = "push") {
  const dir = await mkdtemp(path.join(tmpdir(), "ownshelf-publish-"));
  const remote = path.join(dir, "origin.git");
  const root = path.join(dir, "site");
  await git(dir, ["init", "-q", "--bare", "-b", "main", remote]);
  await git(dir, ["clone", "-q", remote, root]);
  for (const [k, v] of [["user.name", "Test"], ["user.email", "test@example.com"], ["commit.gpgsign", "false"]]) {
    await git(root, ["config", k, v]);
  }
  await git(root, ["checkout", "-q", "-b", "main"]);
  await mkdir(path.join(root, "_data"));
  await writeFile(path.join(root, "_data/films.json"), "[]\n");
  await writeFile(path.join(root, "ownshelf.config.json"), JSON.stringify({ ...FILMS, publish }, null, 2));
  await writeFile(path.join(root, "notes.txt"), "mine\n");
  await git(root, ["add", "-A"]);
  await git(root, ["commit", "-q", "-m", "start"]);
  await git(root, ["push", "-q", "-u", "origin", "main"]);
  const config = normalize({ ...FILMS, publish }, root);
  return { dir, root, remote, config };
}

const log = (repo, ref = "HEAD") => git(repo, ["log", "--format=%B%x00", ref]).then((s) => s.split("\0").map((x) => x.trim()).filter(Boolean));

test("publish: config takes push, commit or nothing", () => {
  assert.equal(normalize(FILMS, "/site").publish, null);
  assert.equal(normalize({ ...FILMS, publish: "push" }, "/site").publish, "push");
  assert.equal(normalize({ ...FILMS, publish: false }, "/site").publish, null);
  assert.throws(() => normalize({ ...FILMS, publish: "yes" }, "/site"), ConfigError);
});

test("publish: the paths it commits are the ones ownshelf writes", () => {
  const config = normalize(FILMS, "/site");
  assert.deepEqual(managedPaths(config).sort(), ["_data/films.json", "assets/films", "ownshelf.config.json"]);
});

test("publish: commit messages name the change, or list several", () => {
  assert.equal(commitMessage(["Add Dune to films"], []), "Add Dune to films");
  assert.equal(commitMessage(["Add A to films", "Add B to films", "Add A to films"], []),
    "Update library: 2 changes\n\n- Add A to films\n- Add B to films");
  assert.equal(commitMessage([], ["_data/films.json"]), "Update library\n\n- _data/films.json");
});

test("publish: off unless the config asks for it", async () => {
  const { root } = await site();
  const p = createPublisher(normalize(FILMS, root), { log: quiet });
  assert.equal(p.enabled, false);
  p.note("Add X to films");
  assert.equal((await p.flush()).state, "off");
  assert.equal(p.status().mode, null);
});

test("publish: saves made close together go out as one commit, pushed, leaving other files alone", async () => {
  const { root, remote, config } = await site();
  const p = createPublisher(config, { delay: 60_000, log: quiet });
  await writeFile(path.join(root, "_data/films.json"), JSON.stringify([{ title: "Dune" }, { title: "Heat" }]));
  await mkdir(path.join(root, "assets/films"), { recursive: true });
  await writeFile(path.join(root, "assets/films/dune.jpg"), "jpg");
  await writeFile(path.join(root, "notes.txt"), "mine, changed\n");
  await writeFile(path.join(root, "draft.md"), "not ownshelf's\n");
  p.note("Add Dune to films");
  p.note("Add Heat to films");
  assert.equal(p.status().state, "waiting");

  const s = await p.flush();
  assert.equal(s.state, "published", s.message);
  assert.equal(s.message, "published");
  const [last] = await log(remote, "main");
  assert.equal(last, "Update library: 2 changes\n\n- Add Dune to films\n- Add Heat to films");
  const files = (await git(remote, ["show", "--name-only", "--format=", "main"])).trim().split("\n").sort();
  assert.deepEqual(files, ["_data/films.json", "assets/films/dune.jpg"]);
  // the user's own edits stay uncommitted
  const left = await git(root, ["status", "--porcelain"]);
  assert.match(left, /notes\.txt/);
  assert.match(left, /draft\.md/);
});

test("publish: when the remote moved on, its commit goes on top and is pushed", async () => {
  const { dir, root, remote, config } = await site();
  const other = path.join(dir, "other");
  await git(dir, ["clone", "-q", remote, other]);
  await git(other, ["config", "user.name", "Other"]);
  await git(other, ["config", "user.email", "o@example.com"]);
  await writeFile(path.join(other, "README.md"), "hi\n");
  await git(other, ["add", "-A"]);
  await git(other, ["commit", "-q", "-m", "elsewhere"]);
  await git(other, ["push", "-q"]);

  const p = createPublisher(config, { delay: 60_000, log: quiet });
  await writeFile(path.join(root, "_data/films.json"), JSON.stringify([{ title: "Dune" }]));
  p.note("Add Dune to films");
  const s = await p.flush();
  assert.equal(s.state, "published", s.message);
  const msgs = await log(remote, "main");
  assert.deepEqual(msgs.slice(0, 3), ["Add Dune to films", "elsewhere", "start"]);
});

test("publish: a branch with no remote commits, then says why it couldn't push", async () => {
  const { root, config } = await site();
  await git(root, ["checkout", "-q", "-b", "local-only"]);
  const p = createPublisher(config, { delay: 60_000, log: quiet });
  await writeFile(path.join(root, "_data/films.json"), JSON.stringify([{ title: "Dune" }]));
  p.note("Add Dune to films");
  const s = await p.flush();
  assert.equal(s.state, "failed");
  assert.match(s.message, /local-only has no remote branch/);
  assert.equal((await log(root))[0], "Add Dune to films");
});

test("publish: commit mode commits without pushing", async () => {
  const { root, remote } = await site("commit");
  const p = createPublisher(normalize({ ...FILMS, publish: "commit" }, root), { delay: 60_000, log: quiet });
  await writeFile(path.join(root, "_data/films.json"), JSON.stringify([{ title: "Dune" }]));
  p.note("Add Dune to films");
  assert.equal((await p.flush()).message, "committed");
  assert.equal((await log(root))[0], "Add Dune to films");
  assert.equal((await log(remote, "main"))[0], "start");
});

test("publish: picks up changes left from last time when the admin starts", async () => {
  const { root, remote, config } = await site();
  await writeFile(path.join(root, "_data/films.json"), JSON.stringify([{ title: "Dune" }]));
  const p = createPublisher(config, { delay: 60_000, log: quiet });
  await p.resume();
  assert.equal(p.status().state, "waiting");
  await p.flush();
  assert.equal((await log(remote, "main"))[0], "Update library\n\n- _data/films.json");
});

test("publish: the server notes each save and reports the state", async () => {
  const { root, remote, config } = await site();
  const p = createPublisher(config, { delay: 60_000, log: quiet });
  const { server, url } = await startServer({ config, env: {}, port: 0, warm: null, publisher: p });
  try {
    const token = (await (await fetch(url)).text()).match(/name="ownshelf-token" content="([^"]+)"/)[1];
    const api = (method, p, body) => fetch(url + "api/" + p, {
      method, headers: { "X-Ownshelf-Token": token, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    }).then((r) => r.json());
    assert.equal((await api("GET", "config")).publish, "push");
    await api("POST", "films/items", { values: { title: "Dune", year: "2021" } });
    await api("PUT", "films/items/0", { values: { year: "2021" }, expect: "Dune" });
    assert.equal((await api("GET", "publish")).state, "waiting");
    const s = await api("POST", "publish");
    assert.equal(s.state, "published", s.message);
    assert.equal((await log(remote, "main"))[0], "Update library: 2 changes\n\n- Add Dune to films\n- Update Dune in films");
    assert.deepEqual(JSON.parse(await readFile(path.join(root, "_data/films.json"), "utf8")), [{ title: "Dune", year: "2021" }]);
  } finally {
    server.close();
  }
});
