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
