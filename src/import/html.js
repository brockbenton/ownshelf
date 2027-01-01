// Review text from exports comes as light HTML (Goodreads) or with <br>s
// (Letterboxd). Turn it into markdown.

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

function decode(s) {
  return s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** A markdown link for web and mail links; anything else (javascript:, data:) is just its text. */
function link(text, href) {
  if (!/^(https?:\/\/|mailto:)/i.test(href)) return text;
  return `[${text}](${href.replace(/[\s()<>]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"))})`;
}

/** Convert a tag pair to markdown only when it's closed; drop unpaired tags. */
function pairs(s, tags, mark) {
  const re = new RegExp(`<(${tags})\\b[^>]*>([\\s\\S]*?)</\\1>`, "gi");
  return s.replace(re, (_, __, inner) => {
    const t = inner.trim();
    return t ? `${mark}${t}${mark}` : "";
  });
}

export function htmlToMarkdown(html) {
  if (!html) return "";
  let s = String(html);
  s = s.replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>\s*<p[^>]*>/gi, "\n\n").replace(/<\/?p[^>]*>/gi, "\n");
  s = s.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, q) => "\n" + q.trim().split("\n").map((l) => `> ${l}`).join("\n") + "\n");
  s = s.replace(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, text) => link(text.trim(), decode(href).trim()));
  s = pairs(s, "b|strong", "**");
  s = pairs(s, "i|em", "*");
  s = s.replace(/<spoiler>([\s\S]*?)<\/spoiler>/gi, "$1");
  s = s.replace(/<[^>]+>/g, "");
  s = decode(s);
  // Decoding can bring back markup that was escaped in the export
  // ("&lt;script&gt;"); keep it as text so the site doesn't render it.
  // A "<" that can't start a tag ("a < b", "<3") is left alone.
  s = s.replace(/<(?=[a-z!?/])/gi, "&lt;");
  // and markdown links the reviewer typed can't run script
  s = s.replace(/\]\(\s*(?:javascript|vbscript|data):/gi, "](#");
  return s.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
