// Just enough XML for exports (OPML, Apple's plist): tags with their
// attributes, text between them, and entities. Tolerant, not validating.

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };

/** "&amp;" "&#8212;" "&#x2014;" -> their characters. Unknown entities stay as they are. */
export function decodeEntities(s) {
  return String(s ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

/** `a="1" b='x &amp; y' c` -> { a: "1", b: "x & y", c: "" } */
export function attributes(s) {
  const out = {};
  for (const m of String(s).matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    out[m[1]] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

/**
 * The document as a flat list of tokens, comments, doctypes and processing
 * instructions left out:
 *   { open: name, attrs, selfClosing } | { close: name } | { text }
 * CDATA comes through as text.
 */
export function* tokens(xml) {
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[!?][^>]*>|<\/\s*([^\s>]+)\s*>|<([^\s/>!?]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g;
  for (const m of xml.matchAll(re)) {
    if (m[1] !== undefined) yield { text: m[1] };
    else if (m[2]) yield { close: m[2] };
    else if (m[3]) yield { open: m[3], attrs: m[4], selfClosing: m[5] === "/" };
    else if (m[6] !== undefined) yield { text: decodeEntities(m[6]) };
  }
}
