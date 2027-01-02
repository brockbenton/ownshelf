// The notes preview: enough markdown for reading notes, read line by line as
// the site's generator would. Everything is escaped first, links only keep web
// and mail addresses, and images only https ones or the site's own, so notes
// can't inject markup.

/** Site paths (/assets/...) are served by ownshelf under /site. */
export function imgSrc(value) {
  if (!value) return "";
  if (/^(https?:|data:)/.test(value)) return value;
  return "/site/" + String(value).replace(/^\/+/, "");
}

const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function inline(text) {
  const codes = [];
  const keep = (html) => `\u0000${codes.push(html) - 1}\u0000`;
  let t = esc(text).replace(/`([^`]+)`/g, (_, code) => keep(`<code>${code}</code>`));
  t = t
    // before links, which an image is but for its "!"; a title after the address is dropped
    .replace(/!\[([^\]\u0000]*)\]\(((?:https:\/\/|\/)(?:[^\s()]|\([^\s()]*\))+)(?:\s+&quot;[^)]*&quot;)?\)/g, (_, alt, src) => keep(`<img src="${imgSrc(src)}" alt="${alt}">`))
    // the tag is set aside, so a _ or * in the address isn't read as emphasis; (…) in one is part of it
    .replace(/\[([^\]]+)\]\(((?:https?:\/\/|mailto:)(?:[^\s()]|\([^\s()]*\))+)\)/g, (_, words, href) => `${keep(`<a href="${href}" target="_blank" rel="noreferrer">`)}${words}</a>`)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*\w])\*(?!\s)(.+?)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_(?!\s)(.+?)_(?!\w)/g, "$1<em>$2</em>");
  return t.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[i]);
}

const FENCE = /^```/;
const HEADING = /^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const QUOTE = /^>\s?/;
const LISTS = [["ul", /^\s*[-*+]\s+/], ["ol", /^\s*\d+[.)]\s+/]];
const listOf = (line) => LISTS.find(([, mark]) => mark.test(line));
// what ends a paragraph without a blank line; "1984. A year" inside one doesn't
const starts = (line) => FENCE.test(line) || HEADING.test(line) || QUOTE.test(line) || /^\s*([-*+]|1[.)])\s+/.test(line);

export function markdown(src) {
  const lines = String(src ?? "").replace(/\r\n?/g, "\n").trim().split("\n");
  const out = [];
  const blank = (at) => !lines[at]?.trim();
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (blank(i)) { i++; continue; }
    if (FENCE.test(line)) {
      const code = [];
      for (i++; i < lines.length && !/^```\s*$/.test(lines[i]); i++) code.push(lines[i]);
      i++; // the closing fence
      out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min(heading[1].length + 2, 4);
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const quoted = [];
      for (; i < lines.length && QUOTE.test(lines[i]); i++) quoted.push(lines[i].replace(QUOTE, ""));
      out.push(`<blockquote>${markdown(quoted.join("\n"))}</blockquote>`);
      continue;
    }
    const list = listOf(line);
    if (list) {
      const [tag, mark] = list;
      const items = [];
      while (i < lines.length) {
        if (mark.test(lines[i])) items.push(lines[i].replace(mark, ""));
        // an indented line carries on the item above; a blank one between items doesn't end the list
        else if (!blank(i) && /^\s{2,}/.test(lines[i]) && !listOf(lines[i])) items.push(`${items.pop()} ${lines[i].trim()}`);
        else if (!(blank(i) && mark.test(lines[i + 1] ?? ""))) break;
        i++;
      }
      const from = tag === "ol" ? parseInt(line, 10) : 1;
      out.push(`<${tag}${from === 1 ? "" : ` start="${from}"`}>${items.map((x) => `<li>${inline(x)}</li>`).join("")}</${tag}>`);
      continue;
    }
    const words = [line];
    for (i++; i < lines.length && !blank(i) && !starts(lines[i]); i++) words.push(lines[i]);
    out.push(`<p>${words.map(inline).join("<br>")}</p>`);
  }
  return out.join("\n");
}
