// Reads API keys from <site>/.env, then lets real environment variables win.
import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";

export const KEYS = ["TMDB_TOKEN", "TMDB_API_KEY", "IGDB_CLIENT_ID", "IGDB_CLIENT_SECRET", "STEAM_API_KEY", "STEAM_ID", "LISTENBRAINZ_USER", "LISTENBRAINZ_TOKEN"];

export async function loadEnv(root) {
  const env = {};
  try {
    const text = await readFile(path.join(root, ".env"), "utf8");
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (!m) continue;
      const quoted = m[2].match(/^(['"])(.*?)\1\s*(?:#.*)?$/);
      env[m[1]] = quoted ? quoted[2] : m[2].replace(/(^|\s+)#.*$/, ""); // KEY=value # a note
    }
  } catch {
    // no .env is fine
  }
  for (const k of KEYS) if (process.env[k]) env[k] = process.env[k];
  return tidy(env);
}

/** Forgive the usual mix-ups so a key in the wrong slot still works. */
export function tidy(env) {
  for (const [k, v] of Object.entries(env)) {
    // unfilled template lines like "paste-your-key" or "<token>"
    if (!v || /^(paste[-_ ]|your[-_ ]|<|xxx+$|changeme$|todo$)/i.test(v)) delete env[k];
  }
  // TMDB's short v3 "API Key" pasted where the read access token goes
  if (env.TMDB_TOKEN && /^[0-9a-f]{32}$/i.test(env.TMDB_TOKEN) && !env.TMDB_API_KEY) {
    env.TMDB_API_KEY = env.TMDB_TOKEN;
    delete env.TMDB_TOKEN;
  }
  return env;
}

/** True if .env exists but git would commit it. */
export async function envNotIgnored(root) {
  try {
    await readFile(path.join(root, ".env"));
  } catch {
    return false;
  }
  try {
    const ignore = await readFile(path.join(root, ".gitignore"), "utf8");
    return !ignore.split(/\r?\n/).some((l) => /^\/?\.env\*?\s*$/.test(l.trim()));
  } catch {
    return true;
  }
}

/** True if the site is in a git repo that wouldn't ignore .ownshelf/ (the inbox's personal data). */
export function ownshelfNotIgnored(root) {
  return new Promise((resolve) => {
    // exit 0: ignored; 1: not ignored; anything else (no git, not a repo): nothing to warn about
    execFile("git", ["check-ignore", "-q", ".ownshelf/inbox/x.json"], { cwd: root }, (err) => resolve(err?.code === 1));
  });
}
