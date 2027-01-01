// A small RFC 4180 CSV reader: quoted fields, doubled quotes, newlines in quotes.

/** Returns an array of rows, each an array of strings. `sep` is the delimiter (";" in some locales' CSVs). */
export function parseCsv(text, sep = ",") {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  text = text.replace(/^﻿/, "");
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"' && field === "") {
      quoted = true; // a quote only opens a field at its start: in 7" single it's just a character
    } else if (ch === sep) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/**
 * Rows as objects keyed by header. `headerAt` picks which row is the header
 * (Letterboxd list exports put a few lines of list info first).
 */
export function csvObjects(text, headerAt = (rows) => 0, sep = ",") {
  const rows = parseCsv(text, sep);
  const h = headerAt(rows);
  if (h < 0 || !rows[h]) return [];
  const header = rows[h].map((x) => x.trim());
  return rows
    .slice(h + 1)
    .filter((r) => r.some((x) => x.trim() !== ""))
    .map((r) => Object.fromEntries(header.map((k, i) => [k, (r[i] ?? "").trim()])));
}
