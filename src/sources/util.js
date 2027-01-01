// Small helpers the source readers share.

/** "2026/03/14", "2026-03-14", "3/14/2026" -> "2026-03-14" (or "") */
export function isoDate(s) {
  s = String(s ?? "").trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return "";
  // month first, unless that can't be: 14/03/2024 is 14 March
  const [month, day] = Number(m[1]) > 12 ? [m[2], m[1]] : [m[1], m[2]];
  return Number(month) > 12 ? "" : `${m[3]}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

/** The delimiter a CSV's header line uses most: some locales' spreadsheets save ";" or tabs. */
export const delimiter = (line) => [",", ";", "\t"].map((d) => [d, line.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
export const firstLine = (buf) => buf.toString("utf8", 0, 4000).replace(/^\uFEFF/, "").split(/\r?\n/)[0];

/** A positive number, or undefined. */
export const num = (s) => {
  const n = Number(String(s ?? "").trim());
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/** True when the bytes start like a zip archive. */
export const isZip = (buf) => buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50;

/** A stable id from a title and year, for sources without their own ids. */
export const titleKey = (title, year) => `${String(title ?? "").toLowerCase().trim()}${year ? ` (${year})` : ""}`;

/** fn over items, `size` at a time, results in order. */
export async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

/**
 * Text to compare titles by: lowercase, without accents or punctuation, in any
 * script. A title that's only punctuation (Ed Sheeran's "÷") is compared as it is.
 */
export const norm = (s) => {
  const text = String(s ?? "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").normalize("NFC");
  return text.replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim() || text.trim();
};
