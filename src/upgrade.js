// Brings an older ownshelf.config.json up to date: what the starter config has
// that it doesn't, and adding that by inserting text, so everything already in
// the file stays as it was written, spacing included.

const catalogOf = (c) => c.catalog ?? "none";

/**
 * What `raw` (the parsed config) lacks next to `starter`:
 *   missing: starter collections it doesn't have;
 *   covered: ones it has under another name ({ id, as }), like films kept as "movies";
 *   gaps: collections without some starter fields or select options
 *         ({ id, label, fields: [field], options: [{ field, add: [option] }] }).
 */
export function compare(raw, starter) {
  const missing = [], covered = [], gaps = [];
  for (const s of starter.collections) {
    const mine = raw.collections.find((c) => c.id === s.id)
      ?? raw.collections.find((c) => catalogOf(c) === s.catalog)
      // two collections can't share a file or folder
      ?? raw.collections.find((c) => (s.file ? c.file === s.file : c.dir === s.dir));
    if (!mine) {
      missing.push(s);
      continue;
    }
    if (mine.id !== s.id) covered.push({ id: s.id, as: mine.id });
    // another catalog means it was made for something else
    if (catalogOf(mine) !== s.catalog) continue;
    const fields = s.fields.filter((f) => !fieldLike(mine, f) && (f.type !== "image" || mine.images?.dir));
    const options = s.fields.flatMap((f) => {
      const have = f.type === "select" && (mine.fields ?? []).find((x) => x.name === f.name)?.options;
      const add = Array.isArray(have) ? f.options.filter((o) => !have.includes(o)) : [];
      return add.length ? [{ field: f.name, add }] : [];
    });
    if (fields.length || options.length) gaps.push({ id: mine.id, label: mine.label ?? mine.id, fields, options });
  }
  return { missing, covered, gaps };
}

/** The field doing a starter field's job: the same name, or filled from the same catalog value. */
const fieldLike = (collection, f) => (collection.fields ?? []).find((x) => x.name === f.name || (f.from && x.from === f.from));

/** The config's text with `collections` added at the end. */
export function addCollections(text, collections) {
  for (const c of collections) text = insert(text, ["collections"], c);
  return text;
}

/** The config's text with a gap from compare() filled. Fields go where the starter has them. */
export function fillGap(text, gap, starterFields) {
  const at = JSON.parse(text).collections.findIndex((c) => c.id === gap.id);
  for (const f of gap.fields) {
    const c = JSON.parse(text).collections[at];
    // after the nearest starter field before this one that's there
    const before = starterFields.slice(0, starterFields.findIndex((x) => x.name === f.name)).reverse();
    const after = before.map((x) => c.fields.indexOf(fieldLike(c, x))).find((i) => i >= 0);
    text = insert(text, ["collections", at, "fields"], f, after);
  }
  for (const { field, add } of gap.options) {
    const i = JSON.parse(text).collections[at].fields.findIndex((f) => f.name === field);
    for (const option of add) text = insert(text, ["collections", at, "fields", i, "options"], option);
  }
  return text;
}

/** Put `value` in the array at `path`, after item `after` (default: the last), laid out like its neighbours. */
function insert(text, path, value, after) {
  let array = parse(text, 0);
  for (const key of path) array = array.items.get(key);
  const items = [...array.items.values()];
  const near = items[after ?? items.length - 1];
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const step = text.match(/^[ \t]+/m)?.[0] ?? "  ";
  if (!near) return text.slice(0, array.start) + `[${oneLine(value)}]` + text.slice(array.end);
  // what comes before the neighbour on its line: only spaces means one item a line
  const indent = text.slice(text.lastIndexOf("\n", near.start - 1) + 1, near.start);
  const ownLine = /^[ \t]*$/.test(indent);
  const spread = ownLine && (/\n/.test(text.slice(near.start, near.end)) || path.length === 1);
  const json = spread ? JSON.stringify(value, null, step).replaceAll("\n", eol + indent) : oneLine(value);
  return text.slice(0, near.end) + "," + (ownLine ? eol + indent : " ") + json + text.slice(near.end);
}

/** { "name": "title", "options": ["a", "b"] }, as people write it by hand. */
function oneLine(v) {
  if (Array.isArray(v)) return `[${v.map(oneLine).join(", ")}]`;
  if (v && typeof v === "object") return `{ ${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${oneLine(x)}`).join(", ")} }`;
  return JSON.stringify(v);
}

/** Where each value sits in JSON that's known to be valid: { start, end, items: Map(key or index → the same) }. */
function parse(text, from) {
  const skip = (i) => i + text.slice(i).match(/^[\s,:]*/)[0].length;
  const start = skip(from);
  const open = text[start];
  if (open !== "{" && open !== "[") {
    const end = start + text.slice(start).match(open === '"' ? /^"(?:[^"\\]|\\.)*"/ : /^[^\s,\]}]+/)[0].length;
    return { start, end };
  }
  const items = new Map();
  let i = skip(start + 1);
  while (text[i] !== "}" && text[i] !== "]") {
    let key = items.size;
    if (open === "{") {
      const k = parse(text, i);
      key = JSON.parse(text.slice(k.start, k.end));
      i = k.end;
    }
    const value = parse(text, i);
    items.set(key, value);
    i = skip(value.end);
  }
  return { start, end: i + 1, items };
}
