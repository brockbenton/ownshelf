// Publishing: commit what the admin saved and push it, so the site rebuilds
// without a trip to the terminal. Turned on per site with "publish" in
// ownshelf.config.json: "push" commits and pushes, "commit" only commits.
//
// Saves are gathered for a short while (`delay`) and go out as one commit, so
// adding three films in a row makes one commit and one deploy. Only the files
// ownshelf itself wrote are committed (see written.js), never anything else
// in the working tree, and only ownshelf's own commits are pushed: if the
// branch has unpushed commits of yours, ownshelf commits but leaves the push
// to you. The files waiting to go out are kept in .ownshelf/publish.json, so
// a restart picks them up.
import { execFile } from "node:child_process";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { takeWritten } from "./written.js";

export const PUBLISH_MODES = ["push", "commit"];
const DELAY = 20_000;
const GIT_TIMEOUT = 120_000;
// marks ownshelf's commits, so it pushes only its own
export const TRAILER = "Published-by: ownshelf";
const PENDING = path.join(".ownshelf", "publish.json");

/**
 * Run git in `cwd`. It runs detached from the terminal, so ssh or gpg can't
 * sit waiting for a passphrase there: they fail, and the admin says why. A
 * timeout covers anything else that hangs.
 */
export function git(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile("git", args, {
      cwd,
      detached: true,
      timeout: GIT_TIMEOUT,
      env: { ...process.env,GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", SSH_ASKPASS_REQUIRE: "never" },
      maxBuffer: 10 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      if (err) {
        err.output = `${stderr}\n${stdout}`;
        err.message = err.killed
          ? `git ${args[0]} took too long (it may be waiting for a password or passphrase)`
          : (String(stderr).trim() || String(stdout).trim() || err.message).split("\n").slice(-3).join("\n");
        reject(err);
      } else resolve(String(stdout));
    });
  });
}

// A file named "[draft].md" is that file, not a pattern that matches others. Said per path, not with
// GIT_LITERAL_PATHSPECS: the site's own git hooks would get that too, and their "*.md" would match nothing.
const literal = (paths) => paths.map((p) => `:(literal)${p}`);

/**
 * Returns { note(message), flush(), resume(), status(), enabled }. `note` is
 * called after each save; `flush` publishes now (used on shutdown).
 */
export function createPublisher(config, { delay = DELAY, run = git, log = console } = {}) {
  const mode = config.publish;
  const enabled = PUBLISH_MODES.includes(mode);
  const root = config.root;
  let files = new Set(); // site-relative paths written and not yet committed
  let committing = null; // while a commit runs: files written again meanwhile, which stay pending
  let notes = [];
  let timer = null;
  let running = null;
  let again = false;
  let state = { state: enabled ? "idle" : "off", message: "", at: null, due: null };

  const set = (s) => { state = { ...state, ...s }; };

  /** Move freshly written files into the pending list, and save the list. */
  async function gather() {
    for (const f of takeWritten(root)) {
      if (f.startsWith(".ownshelf/")) continue;
      files.add(f);
      committing?.add(f);
    }
    await savePending();
  }

  async function savePending() {
    const file = path.join(root, PENDING);
    try {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify({ files: [...files], notes }, null, 2) + "\n");
    } catch {} // a convenience for restarts; publishing works without it
  }

  async function loadPending() {
    try {
      const saved = JSON.parse(await readFile(path.join(root, PENDING), "utf8"));
      for (const f of saved.files ?? []) if (typeof f === "string") files.add(f);
      notes = [...(saved.notes ?? []).filter((n) => typeof n === "string"), ...notes];
    } catch {}
  }

  function note(message) {
    if (!enabled) return;
    if (message) notes.push(message);
    gather();
    schedule();
  }

  function schedule(ms = delay) {
    clearTimeout(timer);
    set({ state: "waiting", due: Date.now() + ms });
    timer = setTimeout(() => { timer = null; flush(); }, ms);
    timer.unref?.();
  }

  async function flush() {
    if (!enabled) return state;
    clearTimeout(timer);
    timer = null;
    if (running) {
      again = true;
      return running;
    }
    running = publish().finally(() => { running = null; });
    const result = await running;
    if (again) {
      again = false;
      return flush();
    }
    return result;
  }

  async function publish() {
    set({ state: "publishing", due: null });
    try {
      await gather();
      await run(root, ["rev-parse", "--is-inside-work-tree"]).catch(() => {
        throw new Error(`${path.basename(root)} isn't a git repository`);
      });
      const committed = await commit();
      if (mode === "commit") {
        finish({ state: "published", message: committed ? "committed" : "nothing to commit" });
      } else {
        const pushed = await push(committed);
        finish({ state: "published", message: pushed ? "published" : "up to date" });
      }
    } catch (e) {
      finish({ state: "failed", message: e.message });
      log.warn?.(`ownshelf: couldn't publish: ${e.message}`);
    }
    return state;
  }

  // a save made while publishing is still waiting for its turn
  function finish(s) {
    set({ ...s, at: Date.now() });
    if (timer) set({ state: "waiting" });
  }

  /** Commit the pending files that changed. Returns whether it made a commit. */
  async function commit() {
    const taken = [...files];
    const takenNotes = [...notes]; // a copy: saves made meanwhile add to `notes`
    if (!taken.length) return false;
    committing = new Set();
    try {
      return await commitFiles(taken, takenNotes);
    } finally {
      committing = null;
    }
  }

  /** Those of `paths` git sees as changed, relative to the site: git names them from the top of the repository, which can be a folder above. */
  async function changedOf(paths) {
    const out = await run(root, ["status", "--porcelain", "-z", "--untracked-files=all", "--", ...literal(paths)]);
    const prefix = (await run(root, ["rev-parse", "--show-prefix"])).trim();
    return parseStatus(out).map((p) => (prefix && p.startsWith(prefix) ? p.slice(prefix.length) : p));
  }

  async function commitFiles(taken, takenNotes) {
    // which of them git sees as changed (ignored files don't show)
    const changed = await changedOf(taken);
    if (changed.length) {
      await run(root, ["add", "-A", "--", ...literal(changed)]);
      await run(root, ["commit", "-q", "-m", commitMessage(takenNotes, changed), "--", ...literal(changed)]);
    }
    // committed (or nothing to commit): these are done
    for (const f of taken) if (!committing.has(f)) files.delete(f);
    notes = notes.slice(takenNotes.length);
    await savePending();
    return changed.length > 0;
  }

  async function upstream() {
    const branch = (await run(root, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "")).trim();
    const remote = branch && branch !== "HEAD" && (await run(root, ["config", "--get", `branch.${branch}.remote`]).catch(() => "")).trim();
    const merge = remote && (await run(root, ["config", "--get", `branch.${branch}.merge`]).catch(() => "")).trim();
    return { branch, remote, merge };
  }

  /** The unpushed commits ownshelf didn't make. */
  async function othersAhead() {
    const log = await run(root, ["log", "--format=%B%x00", "@{u}..HEAD"]);
    return log.split("\0").map((m) => m.trim()).filter(Boolean).filter((m) => !m.split("\n").includes(TRAILER)).length;
  }

  /** Push ownshelf's commits to the branch's upstream. Returns false when there was nothing to push. */
  async function push(committed) {
    const { branch, remote, merge } = await upstream();
    if (!merge) {
      throw new Error(`${committed ? "committed, but " : ""}${branch && branch !== "HEAD" ? `the branch ${branch}` : "this checkout"} has no remote branch to push to`);
    }
    const ahead = Number((await run(root, ["rev-list", "--count", "@{u}..HEAD"])).trim());
    if (!ahead) return false;
    const others = await othersAhead();
    if (others) {
      throw new Error(`${committed ? "committed, but not pushed: " : ""}${branch} has ${others} unpushed commit${others === 1 ? "" : "s"} of your own. push ${others === 1 ? "it" : "them"} yourself and ownshelf's go with ${others === 1 ? "it" : "them"}`);
    }
    try {
      await run(root, ["push", "-q", remote, `HEAD:${merge}`]);
    } catch (e) {
      if (!/rejected|fetch first|non-fast-forward/i.test(e.output ?? e.message)) throw e;
      // someone (a PR merge, another machine) pushed first: put ours on top and retry
      try {
        await run(root, ["pull", "-q", "--rebase"]);
      } catch (e2) {
        await run(root, ["rebase", "--abort"]).catch(() => {});
        throw new Error(/uncommitted|unstaged|local changes/i.test(e2.output ?? e2.message)
          ? "the remote has new commits, and ownshelf can't put its own on top while you have other uncommitted changes. commit or stash them, then retry"
          : `the remote has changes that clash with ownshelf's; pull and push by hand (${e2.message})`);
      }
      await run(root, ["push", "-q", remote, `HEAD:${merge}`]);
    }
    return true;
  }

  return {
    enabled,
    mode,
    note,
    flush,
    /** Publish whatever a previous run left: saved files not yet committed, or ownshelf commits not yet pushed. */
    async resume() {
      if (!enabled) return;
      await loadPending();
      await gather();
      const dirty = files.size > 0 && (await changedOf([...files]).catch(() => [])).length > 0;
      let ahead = false;
      if (mode === "push") {
        const n = Number((await run(root, ["rev-list", "--count", "@{u}..HEAD"]).catch(() => "0")).trim());
        ahead = n > 0 && (await othersAhead().catch(() => 1)) === 0;
      }
      if (dirty || ahead) schedule(2_000);
    },
    status: () => ({ mode: enabled ? mode : null, ...state }),
  };
}

/** Paths from `git status --porcelain -z` (a rename's old path comes after its new one, and is skipped). */
function parseStatus(out) {
  const parts = out.split("\0");
  const paths = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.length < 4) continue;
    paths.push(p.slice(3));
    if (p[0] === "R" || p[0] === "C") i++;
  }
  return paths;
}

/** "Add Dune to books", or "Update library: 3 changes" with the list below, and ownshelf's trailer. */
export function commitMessage(notes, files) {
  const unique = [...new Set(notes)];
  const body = unique.length === 1 ? unique[0]
    : unique.length > 1 ? `Update library: ${unique.length} changes\n\n${unique.map((n) => `- ${n}`).join("\n")}`
    : `Update library\n\n${files.map((f) => `- ${f}`).join("\n")}`;
  return `${body}\n\n${TRAILER}`;
}
