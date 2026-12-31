// Game launchers without exports of their own:
//
// - Epic, through Legendary (an open-source Epic client):
//   `legendary list --csv > epic.csv` (or --tsv, or --json > epic.json).
//   Its CSV is "App name,App title,Version,Is DLC"; its JSON a list of games,
//   each { app_name, app_title, metadata (Epic's catalog entry), dlcs }.
//   It has no playtime, so every game ranks the same.
// - GOG Galaxy 2.0, through the community "GOG Galaxy Export Script", which
//   reads Galaxy's database and writes gameDB.csv: tab-separated by default,
//   one row per game with every platform connected in Galaxy in platformList,
//   gameMins (minutes played), lastPlayed, myRating and tags.
import { csvObjects } from "../import/csv.js";
import { isoDate, num } from "./util.js";
import { scoreGame } from "./score.js";

const DAY = 86400000;
// the same game, as far as matching titles goes
const norm = (s) => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const DONE_TAG = /^(finished|completed?|beaten|done|played through|100%)$/i;
/** The clock "played lately" counts from (tests set it). */
export const clock = { now: () => Date.now() };

const text = (buf) => buf.toString("utf8").replace(/^\uFEFF/, "");
const firstLine = (buf) => text(buf.subarray(0, 4096)).split(/\r?\n/, 1)[0];

// ---------- Legendary (Epic) ----------

const LEGENDARY_HEADER = /^"?App name"?([,\t])"?App title"?\1"?Version"?\1"?Is DLC"?\s*$/;

/** A tall cover from Epic's catalog entry, when it has one. */
function epicCover(meta) {
  const images = Array.isArray(meta?.keyImages) ? meta.keyImages : [];
  const pick = ["DieselGameBoxTall", "OfferImageTall", "DieselGameBox"].map((t) => images.find((i) => i?.type === t && i.url)).find(Boolean);
  return pick?.url ?? "";
}

const isDlc = (g) => Boolean(g?.metadata?.mainGameItem) || (g?.metadata?.categories ?? []).some((c) => /^addons/.test(c?.path ?? "") && c.path !== "addons/launchable");

function epicRecord(id, title, meta = {}) {
  return {
    kind: "games",
    source: "legendary",
    sourceId: String(id),
    title: String(title).replace(/[™®]/g, "").trim(),
    creator: String(meta.developer ?? "").trim(),
    year: "",
    status: "",
    // Legendary says nothing about play: triage asks
    askStatus: true,
    image: epicCover(meta),
    url: "",
    signals: {},
    extra: { platform: "Epic" },
    groups: [],
  };
}

export const legendary = {
  id: "legendary",
  label: "Epic Games (Legendary)",
  kinds: ["games"],
  export: "the list from Legendary: legendary list --csv > epic.csv",
  groups: [],
  more: "",

  detect(buf) {
    if (LEGENDARY_HEADER.test(firstLine(buf))) return true;
    const head = text(buf.subarray(0, 4096)).trimStart();
    return head.startsWith("[") && head.includes('"app_name"') && head.includes('"app_title"');
  },

  async read(buf) {
    const raw = text(buf);
    let records;
    let dlcs = 0;
    if (raw.trimStart().startsWith("[")) {
      const games = JSON.parse(raw);
      const own = games.filter((g) => g?.app_name && g.app_title);
      // DLC sits under each game (dlcs); a DLC listed on its own is left out too
      dlcs = own.filter(isDlc).length + own.reduce((n, g) => n + (Array.isArray(g.dlcs) ? g.dlcs.length : 0), 0);
      records = own.filter((g) => !isDlc(g)).map((g) => epicRecord(g.app_name, g.app_title, g.metadata));
    } else {
      const sep = LEGENDARY_HEADER.exec(firstLine(buf))[1];
      const rows = csvObjects(raw, () => 0, sep).filter((r) => r["App name"] && r["App title"]);
      const dlc = (r) => /^true$/i.test(r["Is DLC"]);
      dlcs = rows.filter(dlc).length;
      records = rows.filter((r) => !dlc(r)).map((r) => epicRecord(r["App name"], r["App title"]));
    }
    return { records: dedupe(records), notes: dlcs ? [`${dlcs} DLC left out`] : [] };
  },

  score: scoreGame,
};

// ---------- GOG Galaxy (the export script's gameDB.csv) ----------

const GOG_COLUMNS = ["platformList", "gameMins", "lastPlayed", "myRating", "originalTitle", "sortingTitle", "isHidden", "verticalCover"];

/** The header's separator: the script's default tab, or whatever -d chose. */
function gogSeparator(line) {
  for (const sep of ["\t", ",", ";", "|"]) {
    const cols = line.split(sep).map((c) => c.trim().replace(/^"|"$/g, ""));
    if (cols.includes("title") && GOG_COLUMNS.some((c) => cols.includes(c))) return sep;
  }
  return null;
}

/** A list cell: joined by the separator, or a Python list with --py-lists ("['GOG', 'Steam']"). */
function listCell(cell, sep) {
  const s = String(cell ?? "").trim();
  if (!s) return [];
  const py = s.match(/^\[(.*)\]$/s);
  if (py) return [...py[1].matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g)].map((m) => (m[1] ?? m[2]).replace(/\\(.)/g, "$1").trim()).filter(Boolean);
  return s.split(sep).map((x) => x.trim()).filter(Boolean);
}

/** Galaxy's own rating, onto 1–5 stars. */
function stars(cell) {
  const n = num(cell);
  if (!n) return undefined;
  if (n <= 5) return n;
  if (n <= 10) return Math.round(n) / 2;
  return Math.round(n / 20);
}

/** A date cell: "2026-03-14 20:15:00", "2026-03-14T…", or a Unix time in seconds. */
function dateCell(cell) {
  const s = String(cell ?? "").trim();
  if (/^\d{9,10}$/.test(s)) return new Date(Number(s) * 1000).toISOString().slice(0, 10);
  return isoDate(s);
}

function gogRecord(row, sep) {
  const platforms = listCell(row.platformList, sep);
  const tags = listCell(row.tags, sep);
  const minutes = row.gameMins !== undefined && row.gameMins !== "" ? Number(row.gameMins) || 0 : undefined;
  const lastPlayed = dateCell(row.lastPlayed);
  const cover = String(row.verticalCover ?? "").trim();
  return {
    kind: "games",
    source: "gog-galaxy",
    sourceId: norm(row.title),
    title: row.title.replace(/[™®]/g, "").trim(),
    creator: listCell(row.developers, sep).join(", "),
    year: dateCell(row.releaseDate).slice(0, 4),
    rating: stars(row.myRating),
    status: tags.some((t) => DONE_TAG.test(t)) ? "finished" : "",
    image: /^https?:\/\//.test(cover) ? cover : "",
    url: "",
    signals: {
      ...(minutes !== undefined && { playtimeHours: Math.round((minutes / 60) * 10) / 10, minutes }),
      ...(lastPlayed && { lastPlayed }),
    },
    extra: { platform: platforms.join(", ") },
    groups: [...platforms, ...(/^true$/i.test(row.isHidden ?? "") ? ["hidden in Galaxy"] : [])],
    platforms,
  };
}

export const gogGalaxy = {
  id: "gog-galaxy",
  label: "GOG Galaxy",
  kinds: ["games"],
  export: "gameDB.csv from the GOG Galaxy Export Script: every platform connected in Galaxy",
  groups: ["GOG", "Steam", "Epic Games Store", "hidden in Galaxy"],
  more: "other platforms",

  detect: (buf) => gogSeparator(firstLine(buf)) !== null,

  async read(buf) {
    const sep = gogSeparator(firstLine(buf));
    const rows = csvObjects(text(buf), () => 0, sep).filter((r) => r.title);
    const records = dedupe(rows.map((r) => gogRecord(r, sep)));
    const now = clock.now();
    for (const r of records) {
      delete r.platforms;
      if (r.status) continue;
      const last = r.signals.lastPlayed ? Date.parse(r.signals.lastPlayed) : 0;
      if (last && now - last <= 60 * DAY) r.status = "playing";
      else if (r.signals.minutes === 0) r.status = "backlog"; // owned, never started
      else r.askStatus = true;
    }
    return records;
  },

  score: scoreGame,
};

/**
 * One record per game: the same title on two platforms (or listed twice)
 * becomes one, with its platforms joined, minutes added up, and the latest
 * play, best rating and any "finished" kept.
 */
function dedupe(records) {
  const byKey = new Map();
  for (const r of records) {
    if (!r.title) continue;
    const key = norm(r.title);
    const known = byKey.get(key);
    if (!known) {
      byKey.set(key, { ...r, sourceId: r.source === "gog-galaxy" ? key : r.sourceId });
      continue;
    }
    const platforms = [...new Set([...known.extra.platform.split(", "), ...r.extra.platform.split(", ")].filter(Boolean))];
    known.extra = { ...known.extra, platform: platforms.join(", ") };
    known.groups = [...new Set([...known.groups, ...r.groups])];
    const ks = known.signals;
    const rs = r.signals;
    if (rs.minutes !== undefined) {
      ks.minutes = (ks.minutes ?? 0) + rs.minutes;
      ks.playtimeHours = Math.round((ks.minutes / 60) * 10) / 10;
    }
    if ((rs.lastPlayed ?? "") > (ks.lastPlayed ?? "")) ks.lastPlayed = rs.lastPlayed;
    known.rating = Math.max(known.rating ?? 0, r.rating ?? 0) || undefined;
    known.status ||= r.status;
    known.creator ||= r.creator;
    known.year ||= r.year;
    known.image ||= r.image;
  }
  return [...byKey.values()];
}
