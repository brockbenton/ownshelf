// Publishing: commit what the admin saved and push it, so the site rebuilds
// without a trip to the terminal. Turned on per site with "publish" in
// ownshelf.config.json: "push" commits and pushes, "commit" only commits.
//
// Saves are gathered for a short while (`delay`) and go out as one commit, so
// adding three films in a row makes one commit and one deploy. Only the files
// ownshelf manages are committed (collection files, image folders, the
// config), never anything else in the working tree.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { CONFIG_FILE } from "./config.js";

export const PUBLISH_MODES = ["push", "commit"];
const DELAY = 20_000;

/** Run git in `cwd`; never prompt for a password (it would hang the admin). */
export function git(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile("git", args, {
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "" },
      maxBuffer: 10 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      if (err) {
        err.output = `${stderr}\n${stdout}`;
        err.message = (String(stderr).trim() || String(stdout).trim() || err.message).split("\n").slice(-3).join("\n");
        reject(err);
      } else resolve(String(stdout));
    });
  });
}

/** The site-relative paths ownshelf writes to. */
export function managedPaths(config) {
  const rel = (p) => path.relative(config.root, p) || ".";
  const out = new Set([CONFIG_FILE]);
  for (const c of config.collections) {
    out.add(rel(c.format === "markdown" ? c.dir : c.file));
    if (c.images?.dir) out.add(rel(c.images.dir));
  }
  return [...out];
}

/**
 * Returns { note(message), flush(), status(), enabled }. `note` is called
 * after each save; `flush` publishes now (used on shutdown).
 */
export function createPublisher(config, { delay = DELAY, run = git, log = console } = {}) {
  const mode = config.publish;
  const enabled = PUBLISH_MODES.includes(mode);
  const root = config.root;
  const paths = managedPaths(config);
  let notes = [];
  let timer = null;
  let running = null;
  let again = false;
  let state = { state: enabled ? "idle" : "off", message: "", at: null, due: null };

  const set = (s) => { state = { ...state, ...s }; };

  function note(message) {
    if (!enabled) return;
    if (message) notes.push(message);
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
    const taken = notes;
    notes = [];
    try {
      await run(root, ["rev-parse", "--is-inside-work-tree"]).catch(() => {
        throw new Error(`${path.basename(root)} isn't a git repository`);
      });
      const present = paths.filter((p) => existsSync(path.join(root, p)));
      let committed = false;
      if (present.length) {
        await run(root, ["add", "-A", "--", ...present]);
        const staged = await run(root, ["diff", "--cached", "--name-only", "--", ...present]);
        if (staged.trim()) {
          await run(root, ["commit", "-q", "-m", commitMessage(taken, staged.trim().split("\n")), "--", ...present]);
          committed = true;
        }
      }
      if (mode === "commit") {
        set({ state: "published", message: committed ? "committed" : "nothing to commit", at: Date.now() });
        return state;
      }
      const pushed = await push(committed);
      set({ state: "published", message: pushed ? "published" : "up to date", at: Date.now() });
    } catch (e) {
      notes = [...taken, ...notes]; // try these again with the next save
      set({ state: "failed", message: e.message, at: Date.now() });
      log.warn?.(`ownshelf: couldn't publish: ${e.message}`);
    }
    return state;
  }

  /** Push the current branch to its upstream. Returns false when there was nothing to push. */
  async function push(committed) {
    const upstream = await run(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).catch(() => null);
    if (!upstream) {
      const branch = (await run(root, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "")).trim();
      throw new Error(`committed, but ${branch && branch !== "HEAD" ? `the branch ${branch}` : "this checkout"} has no remote branch to push to`);
    }
    const ahead = Number((await run(root, ["rev-list", "--count", "@{u}..HEAD"])).trim());
    if (!ahead && !committed) return false;
    try {
      await run(root, ["push", "-q"]);
    } catch (e) {
      if (!/rejected|fetch first|non-fast-forward/i.test(e.output ?? e.message)) throw e;
      // someone (a PR merge, another machine) pushed first: put ours on top and retry
      try {
        await run(root, ["pull", "-q", "--rebase", "--autostash"]);
      } catch (e2) {
        await run(root, ["rebase", "--abort"]).catch(() => {});
        throw new Error(`the remote has changes that clash with yours; pull and push by hand (${e2.message})`);
      }
      await run(root, ["push", "-q"]);
    }
    return true;
  }

  return {
    enabled,
    mode,
    note,
    flush,
    /** Publish whatever was left unpublished last time (say, the admin stopped before it pushed). */
    async resume() {
      if (!enabled) return;
      const present = paths.filter((p) => existsSync(path.join(root, p)));
      const dirty = present.length && (await run(root, ["status", "--porcelain", "--", ...present]).catch(() => "")).trim();
      const ahead = mode === "push" && Number((await run(root, ["rev-list", "--count", "@{u}..HEAD"]).catch(() => "0")).trim());
      if (dirty || ahead) schedule(2_000);
    },
    status: () => ({ mode: enabled ? mode : null, ...state }),
  };
}

/** "Add Dune to books", or "Update library: 3 changes" with the list below. */
export function commitMessage(notes, files) {
  const unique = [...new Set(notes)];
  if (unique.length === 1) return unique[0];
  if (unique.length > 1) return `Update library: ${unique.length} changes\n\n${unique.map((n) => `- ${n}`).join("\n")}`;
  return `Update library\n\n${files.map((f) => `- ${f}`).join("\n")}`;
}
