// ownshelf: your books, one markdown file each in src/content/books.
import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";

const books = defineCollection({
  loader: glob({ pattern: "**/*.md", base: "./src/content/books" }),
});

export const collections = { books };
