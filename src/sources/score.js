// Plain, explainable ranking for the inbox: weighted rules, no learning.
// A score of 0.5 or more means "suggest keep".

const BACKLOG = /^(backlog|to-?read|want-?to-?read|watchlist|to-?watch|wishlist|want-?to-?play|plan-?to-?play|unplayed)$/i;
const DONE = /^(finished|read|completed?|watched|beaten|played|done|listened)$/i;
const NOW = /^(playing|reading|currently-?reading|watching|listening|in-?progress)$/i;
const word = (s) => String(s ?? "").trim().replace(/\s+/g, "-");

export const NEUTRAL = Object.freeze({ score: 0.5, reasons: [] });

/** Whether a status word means "not started, but wanted". */
export const isBacklog = (status) => BACKLOG.test(word(status));

/**
 * Books, films, shows and the like. `words` names things per kind:
 * { done: "read", backlog: "want to read", now: "reading now" }.
 */
export function scoreMedia(r, words = {}) {
  const s = r.signals ?? {};
  const status = word(r.status || r.shelf);
  const rules = [];
  if (r.notes) rules.push([0.95, "reviewed"]);
  if (s.liked) rules.push([0.9, "liked"]);
  if (r.rating) rules.push([0.8, `rated ${Math.round(r.rating * 2) / 2}★`]);
  if (r.finished || r.watched || r.listened || s.watched || DONE.test(status)) rules.push([0.7, words.done ?? "finished"]);
  if (NOW.test(status)) rules.push([0.6, words.now ?? "in progress"]);
  if (!rules.length && BACKLOG.test(status)) rules.push([0.3, words.backlog ?? "on your backlog"]);
  if (!rules.length) return { ...NEUTRAL };
  return { score: Math.max(...rules.map(([n]) => n)), reasons: rules.map(([, why]) => why) };
}

/**
 * Where a value sits among the user's own: 0 for the least, 1 for the most,
 * evenly between. Zero and missing values have no place (undefined).
 */
export function spread(values) {
  const sorted = values.filter((v) => v > 0).sort((a, b) => a - b);
  return (v) => {
    if (!(v > 0)) return undefined;
    if (sorted.length < 2) return 1;
    return Math.round((sorted.findIndex((x) => x >= v) / (sorted.length - 1)) * 100) / 100;
  };
}

// albums you've played fewer times than this are passing listens, not yours
export const MIN_PLAYS = 5;

/**
 * Plays within the user's own spread: top 10% → 0.95, top quarter → 0.8,
 * more than 10 plays → 0.5. `where` names the service, for the reasons.
 */
export function playsScore(plays, rank, where = "") {
  const said = `${plays.toLocaleString("en-US")} play${plays === 1 ? "" : "s"}${where ? ` on ${where}` : ""}`;
  if (rank >= 0.9) return { score: 0.95, reasons: ["among your most played", said] };
  if (rank >= 0.75) return { score: 0.8, reasons: [said] };
  if (plays > 10) return { score: 0.5, reasons: [said] };
  return { score: 0.3, reasons: [said] };
}

/** Ranks each record's plays among all of them, in place. */
export function rankPlays(records) {
  const at = spread(records.map((r) => r.signals.plays));
  for (const r of records) r.signals.rank = at(r.signals.plays) ?? 0;
  return records;
}


const hours = (h) => (h >= 10 ? `${Math.round(h).toLocaleString("en-US")} h played` : `${Math.round(h * 10) / 10} h played`);

/**
 * Games: finished, or over half the achievements → 0.9; over 10 hours → 0.7;
 * 1–10 hours → 0.5; under an hour → 0.3; never played → 0.1. A launcher that
 * doesn't count time (Legendary) is neutral.
 */
export function scoreGame(r) {
  const s = r.signals ?? {};
  const h = s.playtimeHours;
  const a = s.achievements;
  const rules = [];
  if (DONE.test(word(r.status))) rules.push([0.9, "finished"]);
  if (a?.total > 0 && a.done / a.total > 0.5) rules.push([0.9, `${Math.round((a.done / a.total) * 100)}% of achievements`]);
  if (typeof h === "number") {
    if (h > 10) rules.push([0.7, hours(h)]);
    else if (h >= 1) rules.push([0.5, hours(h)]);
    else if (h > 0) rules.push([0.3, "under an hour played"]);
    else rules.push([0.1, "never played"]);
  }
  if (r.rating) rules.push([0.8, `rated ${Math.round(r.rating * 2) / 2}★`]);
  if (!rules.length) return { ...NEUTRAL };
  return { score: Math.max(...rules.map(([n]) => n)), reasons: rules.map(([, why]) => why) };
}
