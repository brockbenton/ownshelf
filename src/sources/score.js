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
