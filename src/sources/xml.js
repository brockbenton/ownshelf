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

/**
 * An Apple property list (XML) as plain values: dict -> object, array ->
 * array, integer/real -> number, true/false -> boolean, string/date/data ->
 * string. Returns the root value.
 */
export function parsePlist(xml) {
  const list = [...tokens(xml)];
  let i = 0;
  const textUntil = (name) => {
    let s = "";
    while (i < list.length && list[i].close !== name) s += list[i++].text ?? "";
    i++;
    return s;
  };
  const value = () => {
    while (i < list.length && !list[i].open) i++; // whitespace between elements
    const t = list[i++];
    if (!t) return undefined;
    const name = t.open;
    if (t.selfClosing) return name === "true" ? true : name === "false" ? false : name === "dict" ? {} : name === "array" ? [] : name === "string" ? "" : undefined;
    if (name === "dict") {
      const out = {};
      for (;;) {
        while (i < list.length && !list[i].open && list[i].close !== "dict") i++;
        if (i >= list.length || list[i].close === "dict") { i++; return out; }
        if (list[i].open !== "key") { value(); continue; } // tolerate a stray value
        i++;
        const k = textUntil("key");
        out[k] = value();
      }
    }
    if (name === "array") {
      const out = [];
      for (;;) {
        while (i < list.length && !list[i].open && list[i].close !== "array") i++;
        if (i >= list.length || list[i].close === "array") { i++; return out; }
        out.push(value());
      }
    }
    if (name === "plist") {
      const v = value();
      textUntil("plist");
      return v;
    }
    const text = textUntil(name);
    if (name === "integer" || name === "real") return Number(text.trim());
    if (name === "true" || name === "false") return name === "true";
    return name === "data" ? text.replace(/\s+/g, "") : text;
  };
  return value();
}
