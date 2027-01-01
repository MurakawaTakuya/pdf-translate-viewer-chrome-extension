// Reads the text and the destinations of a whole PDF once, for its bibliography.
import { textLines } from "./text-lines.js";
import { createReferences, destinationTarget } from "./reference-list.js";

const MAX_PAGES = 500; // books: reading all the text would hold up the viewer
const BATCH = 8; // leaves the worker free for the pages on the screen

export async function loadDocumentReferences(pdf) {
  if (pdf.numPages > MAX_PAGES) return null;
  const lines = [],
    pageOfRef = new Map();
  for (let from = 1; from <= pdf.numPages; from += BATCH) {
    const numbers = Array.from(
      { length: Math.min(BATCH, pdf.numPages - from + 1) },
      (_, i) => from + i
    );
    const batch = await Promise.all(
      numbers.map(async (number) => {
        const page = await pdf.getPage(number);
        if (page.ref)
          pageOfRef.set(`${page.ref.num} ${page.ref.gen}`, number - 1);
        return textLines((await page.getTextContent()).items);
      })
    );
    lines.push(...batch);
  }
  const destinations = (await pdf.getDestinations()) || {};
  const pageOf = (ref) =>
    typeof ref === "number" ? ref : pageOfRef.get(`${ref?.num} ${ref?.gen}`);
  const targetOf = (dest) =>
    destinationTarget(
      typeof dest === "string" ? destinations[dest] : dest,
      pageOf
    );
  const cited = Object.keys(destinations)
    .filter((name) => /^cite[.:]/.test(name))
    .map(targetOf)
    .filter(Boolean);
  const references = createReferences(lines, cited);
  if (!references.lists.length) return null;
  return {
    references,
    lines,
    // The entry that the destination of a link inside the PDF means, or null.
    entryOf(dest) {
      const target = targetOf(dest);
      return target && references.at(target);
    },
  };
}
