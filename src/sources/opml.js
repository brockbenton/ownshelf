// Podcast subscriptions as OPML: Overcast, Pocket Casts, Castro, AntennaPod,
// Podcast Addict, Castbox, Fountain and most other podcast apps export one.
//
// Each <outline type="rss" xmlUrl=…> is a show. Outlines around them are
// folders, which become the inbox's groups. Overcast's "All data" export
// also nests the episodes under each show, with played="1" on the ones
// you've finished, so those give a play count and dates.
import { isZip } from "./util.js";
import { attributes, tokens } from "./xml.js";

const isFeed = (a) => Boolean(a.xmlUrl || a.xmlurl) && !/episode/i.test(a.type ?? "");
const isEpisode = (a) => /^podcast-episode$/i.test(a.type ?? "");
// folders every export wraps its shows in, which say nothing
const PLAIN = /^(feeds|subscriptions|podcasts|playlists)$/i;
const day = (s) => (String(s ?? "").match(/^\d{4}-\d{2}-\d{2}/) ?? [""])[0];

/** Shows in the file, in order, each once. */
function shows(text) {
  const out = new Map(); // feed URL -> record
  const stack = []; // open outlines: { folder } | { show } | {}
  let overcast = false;
  for (const t of tokens(text)) {
    if (t.close) {
      if (/^outline$/i.test(t.close)) stack.pop();
      continue;
    }
    if (!t.open || !/^outline$/i.test(t.open)) continue;
    const a = attributes(t.attrs);
    let frame = {};
    if (isFeed(a)) {
      const feed = (a.xmlUrl || a.xmlurl).trim();
      if (a.overcastId !== undefined) overcast = true;
      const title = (a.title || a.text || "").trim();
      const folders = stack.map((f) => f.folder).filter(Boolean);
      if (!out.has(feed)) {
        out.set(feed, {
          kind: "podcasts", source: "opml", sourceId: feed,
          title, creator: "", year: "",
          url: (a.htmlUrl || a.htmlurl || "").trim(),
          signals: {}, extra: { feed },
          groups: folders,
          subscribed: a.subscribed,
          played: [],
        });
      } else {
        const known = out.get(feed);
        for (const f of folders) if (!known.groups.includes(f)) known.groups.push(f);
      }
      frame = { show: out.get(feed) };
    } else if (isEpisode(a)) {
      const show = stack.findLast((f) => f.show)?.show;
      if (show) {
        show.episodes = (show.episodes ?? 0) + 1;
        if (a.played === "1") show.played.push(day(a.userUpdatedDate) || day(a.pubDate));
      }
    } else {
      const name = (a.text || a.title || "").trim();
      if (name && !PLAIN.test(name)) frame = { folder: name };
    }
    if (!t.selfClosing) stack.push(frame);
  }

  return [...out.values()].filter((s) => s.title).map(({ played, subscribed, episodes, ...rec }) => {
    if (overcast) {
      const dates = played.filter(Boolean).sort();
      rec.signals.plays = played.length;
      if (episodes) rec.signals.episodes = episodes;
      rec.signals.subscribed = subscribed === "1";
      if (dates.length) {
        rec.started = dates[0];
        rec.listened = dates.at(-1);
      }
      rec.groups = [rec.signals.subscribed ? "subscribed" : "no longer subscribed", ...(played.length ? ["played"] : []), ...rec.groups];
    } else {
      rec.signals.subscribed = true;
    }
    return rec;
  });
}

export const opml = {
  id: "opml",
  label: "Podcast app (OPML)",
  short: "a podcast app",
  kinds: ["podcasts"],
  export: "your podcast app's settings → Export OPML (Overcast: Account → All data)",
  groups: ["subscribed", "played", "no longer subscribed"],
  more: "your folders",

  detect(buf) {
    if (isZip(buf)) return false;
    return /<opml[\s>]/i.test(buf.toString("utf8", 0, 2000));
  },

  read(buf) {
    return shows(buf.toString("utf8"));
  },

  score(r) {
    const s = r.signals ?? {};
    const plays = s.plays ?? 0;
    const episodes = `${plays} episode${plays === 1 ? "" : "s"} played`;
    if (plays > 10) return { score: 0.9, reasons: [episodes] };
    if (plays > 0) return { score: 0.6, reasons: [episodes] };
    // a subscription is already a choice you made
    if (s.subscribed) return { score: 0.5, reasons: ["subscribed"] };
    return { score: 0.3, reasons: ["no longer subscribed"] };
  },
};
