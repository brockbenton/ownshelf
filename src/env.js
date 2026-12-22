// Reads API keys from <site>/.env, then lets real environment variables win.
import { readFile } from "node:fs/promises";
import path from "node:path";

export const KEYS = ["TMDB_TOKEN", "TMDB_API_KEY", "IGDB_CLIENT_ID", "IGDB_CLIENT_SECRET"];

export async function loadEnv(root) {
  const env = {};
  try {
    const text = await readFile(path.join(root, ".env"), "utf8");
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (!m) continue;
      env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  } catch {
    // no .env is fine
  }
  for (const k of KEYS) if (process.env[k]) env[k] = process.env[k];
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
    return !ignore.split(/\r?\n/).some((l) => /^\/?\.env\s*$/.test(l.trim()));
  } catch {
    return true;
  }
}
