// Small helpers the source readers share.

/** "2026/03/14", "2026-03-14", "3/14/2026" -> "2026-03-14" (or "") */
export function isoDate(s) {
  s = String(s ?? "").trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  return "";
}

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
