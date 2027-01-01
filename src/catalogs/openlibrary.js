// Books from Open Library. Free, no key. https://openlibrary.org/dev/docs/api/search
import { getJson } from "./http.js";

const FIELDS = [
  "key", "title", "subtitle", "author_name", "first_publish_year", "cover_i", "isbn", "number_of_pages_median",
  // the edition that best matches the language, so translated books show their translated title and cover
  "editions", "editions.title", "editions.cover_i", "editions.isbn", "editions.number_of_pages",
].join(",");

const norm = (t) => String(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

const LATIN = /^[\p{Script=Latin}\s.,'’\-()]+$/u;
// languages written in another script keep authors' names as catalogued
const NON_LATIN = new Set(["ru", "uk", "be", "bg", "sr", "mk", "el", "zh", "ja", "ko", "ar", "fa", "he", "hi", "bn", "th", "ka", "hy"]);

export const openlibrary = {
  ready: () => true,
  missing: null,
  // what adding searches, for the line under the collection's name
  label: "Open Library",
  about: "search Open Library",
  // Open Library turns down shorter searches (HTTP 422, "Query too short")
  minLength: 3,

  async search(q, env, { language = "en" } = {}) {
    const params = new URLSearchParams({ q, fields: FIELDS, limit: "20", lang: language });
    const data = await getJson(`https://openlibrary.org/search.json?${params}`);
    return (data.docs ?? []).map((d) => {
      const ed = d.editions?.docs?.[0] ?? {};
      const authors = d.author_name ?? [];
      // Prefer a romanized name ("Alexandr Solzhenitsyn") for Latin-script languages.
      const latin = !NON_LATIN.has(language) ? authors.filter((a) => LATIN.test(a)) : [];
      const named = latin.length ? latin : authors;
      const isbns = ed.isbn?.length ? ed.isbn : d.isbn ?? [];
      // the edition's cover only when it's a translation: one in the same words is often
      // another country's printing (a Czech or Spanish cover on an English search)
      const translated = ed.title && norm(ed.title) !== norm(d.title);
      const cover = (translated ? ed.cover_i : d.cover_i) ?? d.cover_i ?? ed.cover_i;
      return {
        id: d.key,
        title: ed.title ?? d.title,
        creator: named.join(", "),
        year: d.first_publish_year ? String(d.first_publish_year) : "",
        image: cover ? `https://covers.openlibrary.org/b/id/${cover}-L.jpg` : "",
        isbn: isbns.find((x) => x.length === 13) ?? isbns[0] ?? "",
        pages: ed.number_of_pages ?? d.number_of_pages_median ?? "",
        description: d.subtitle ?? "",
        url: `https://openlibrary.org${d.key}`,
      };
    });
  },
};
