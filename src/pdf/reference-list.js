// The entries of a PDF's bibliography, and the entry a link inside the PDF leads to.
import { offset } from "./text-lines.js";
import { isReferenceHeading } from "./translation-scope.js";

const LABELS = [
  /^\s*\[(\d{1,4})\]/, // [12] Author …
  /^\s*(\d{1,4})\.(?=\s*\p{L}|\s*$)/u, // 12. Author …
];
const MAX_LINES = 40; // a few entries list dozens of authors

const first = (line) => line.parts[0].item;
const position = (line) => {
  const { transform, height } = first(line);
  return { x: transform[4], y: transform[5], height };
};

// PDF.js gives the accents of older LaTeX fonts as characters of their own.
const ACCENTS = {
  "´": "\u0301",
  "`": "\u0300",
  "¨": "\u0308",
  ˆ: "\u0302",
  "˜": "\u0303",
  ˇ: "\u030c",
};
export function joinAccents(text) {
  return text
    .replace(/(\p{L}) ?([´`¨ˆ˜ˇ])\s?(\p{Ll})/gu, (_, a, accent, b) =>
      (a + b + ACCENTS[accent]).normalize("NFC")
    )
    .replace(/([´`¨ˆ˜ˇ])\s?(\p{L})/gu, (_, accent, b) =>
      (b + ACCENTS[accent]).normalize("NFC")
    )
    .replace(/¸\s?([cCsS])|([cCsS])¸/g, (_, a, b) =>
      ((a || b) + "\u0327").normalize("NFC")
    );
}

// Hyphens at the end of a line are mostly breaks inside a word.
const KEEP_BEFORE =
  /(?:^|[\s-])(?:multi|self|non|cross|semi|pre|zero|few|one|two|high|low|long|short|real|large|end|to|state|of|text|image|video)-$/i;
const KEEP_AFTER =
  /^(?:based|free|shot|to|of|the|time|scale|level|driven|guided|aware|wise|like|specific|consistent|supervised|end|art|language|image|video|text)\b/;
function joinLines(texts) {
  let all = "";
  for (const raw of texts) {
    const text = raw.trim();
    if (!all) all = text;
    else if (/\p{L}-$/u.test(all) && /^\p{Ll}/u.test(text))
      all =
        KEEP_BEFORE.test(all) || KEEP_AFTER.test(text)
          ? all + text
          : all.slice(0, -1) + text;
    else if (/(?:[/-]|https?:\S*[.=_&?])$/.test(all)) all += text;
    else all += " " + text;
  }
  return joinAccents(all.replace(/\s+/g, " "));
}

// Running heads and page numbers would end up inside an entry that continues
// on the next page.
const pattern = (line) => line.text.replace(/\d+/g, "#").trim();
function pageFurniture(pages) {
  const seen = new Map();
  for (const lines of pages)
    for (const text of new Set(lines.map(pattern)))
      seen.set(text, (seen.get(text) || 0) + 1);
  return (line) =>
    /^\s*\d+\s*$/.test(line.text) ||
    (pages.length > 3 && seen.get(pattern(line)) > pages.length / 3);
}

function makeEntry(label, page, line) {
  return { label, page, ...position(line), lines: [{ page, line }] };
}

// The pages that cite the entry, which hyperref adds at its end: "2024. 2, 5".
// The list can go on in a line of its own, which looks like a page number.
const BACK_REFERENCES =
  /((?:\d{4}[a-z]?\)?\.?|[a-z)]\.))\s+\d{1,3}(?:, \d{1,3})*,?$/i;
const COMPLETE = /(?:19|20)\d{2}[a-z]?\)?\.?$/;

// Whether the line can be the next one of the entry: same size of text, and
// directly below the last one unless the column or the page ends there. After
// a year, which mostly ends an entry, text elsewhere is something else, such as
// the appendix behind the last entry.
function belongs(entry, page, line) {
  const last = entry.lines.at(-1);
  if (entry.lines.length >= MAX_LINES) return false;
  if (Math.abs(first(line).height - entry.height) > entry.height * 0.15)
    return false;
  const complete = COMPLETE.test(
    last.line.text.trim().replace(BACK_REFERENCES, "$1")
  );
  if (last.page !== page) return !complete && page === last.page + 1;
  const { below } = offset(first(last.line), first(line));
  return complete
    ? below > 0 && below < entry.height * 1.5
    : below < entry.height * 2.2;
}

function finish(entry) {
  const text = joinLines(entry.lines.map(({ line }) => line.text));
  const label = LABELS.find((re) => re.test(text));
  entry.text = (entry.label ? text.replace(label, "") : text)
    .trim()
    .replace(BACK_REFERENCES, "$1")
    .trim();
  return entry;
}

// starts(page, line, entries) -> the label of a new entry ("" without one), or null.
function collect(pages, from, skip, starts, stop = () => false) {
  const entries = [];
  let open = false;
  for (let page = from.page; page < pages.length; page++) {
    for (const line of pages[page].slice(page === from.page ? from.line : 0)) {
      if (stop(page, line)) return entries.map(finish);
      if (skip(line)) continue;
      const label = starts(page, line, entries);
      if (label !== null) {
        entries.push(makeEntry(label, page, line));
        open = true;
      } else if (open && belongs(entries.at(-1), page, line))
        entries.at(-1).lines.push({ page, line });
      else if (open && entries.at(-1).lines.at(-1).page < page - 1)
        return entries.map(finish); // the bibliography ended pages ago
      else if (open && entries.at(-1).lines.at(-1).page === page) open = false; // text of something else, until the next label
    }
  }
  return entries.map(finish);
}

// The line a destination points at. Its target is a little above the line, at
// about the height of the baseline before, which must not be taken for it.
function targetLine(lines, { x, y }) {
  let best = null;
  for (const line of lines) {
    const at = position(line);
    const down = y - at.y;
    if (down < at.height * 0.5 || down > at.height * 3) continue;
    if (x !== null && (at.x - x < -6 || at.x - x > 48)) continue;
    if (!best || down < best.down) best = { line, down };
  }
  return best?.line ?? null;
}

// pages: the textLines of every page. targets: the places that the named cite
// destinations of the PDF lead to, as { page, x, y }.
export function createReferences(pages, targets = []) {
  const skip = pageFurniture(pages);
  const headings = [];
  pages.forEach((lines, page) =>
    lines.forEach((line, index) => {
      if (isReferenceHeading(line.text)) headings.push({ page, line: index });
    })
  );
  const lists = [];
  for (const heading of headings) {
    const from = { page: heading.page, line: heading.line + 1 };
    const next = headings[headings.indexOf(heading) + 1];
    const stop = (page, line) =>
      !!next && page === next.page && line === pages[page][next.line];
    for (const re of LABELS) {
      const entries = collect(
        pages,
        from,
        skip,
        (_page, line, found) => {
          const number = Number(re.exec(line.text)?.[1] || 0);
          const last = Number(found.at(-1)?.label || 0);
          // Numbers go up one by one; allow for a label that was not read.
          const due = last
            ? number > last && number <= last + 3
            : number > 0 && number <= 3;
          return due ? String(number) : null;
        },
        stop
      );
      if (entries.length < 3) continue;
      lists.push({ page: heading.page, entries });
      break;
    }
  }
  // Author-year styles have no labels: the PDF's own destinations mark the entries.
  if (!lists.length && targets.length) {
    const starts = new Set();
    for (const target of targets) {
      const line = pages[target.page] && targetLine(pages[target.page], target);
      if (line) starts.add(line);
    }
    if (starts.size) {
      const page = pages.findIndex((lines) => lines.some((l) => starts.has(l)));
      const entries = collect(pages, { page, line: 0 }, skip, (_page, line) =>
        starts.has(line) ? "" : null
      );
      lists.push({ page, entries });
    }
  }
  const byLine = new Map(
    lists.flatMap((list) =>
      list.entries.map((entry) => [entry.lines[0].line, entry])
    )
  );
  const inEntries = new Set(
    lists.flatMap((list) =>
      list.entries.flatMap((entry) => entry.lines.map(({ line }) => line))
    )
  );
  return {
    lists,
    isEntryLine: (line) => inEntries.has(line),
    // The entry that a link of the PDF leads to.
    at(target) {
      const starts = pages[target.page]?.filter((line) => byLine.has(line));
      const line = starts && targetLine(starts, target);
      return line ? byLine.get(line) : null;
    },
    // The entry with this number that a citation on this page means. A paper
    // and its supplement can both have a bibliography of their own.
    numbered(label, page) {
      const list = lists.find((l) => l.page >= page) || lists.at(-1);
      return list?.entries.find((entry) => entry.label === label) || null;
    },
  };
}

// A destination of PDF.js as { page, x, y }; pageOf finds the page of a reference.
export function destinationTarget(destination, pageOf) {
  if (!Array.isArray(destination)) return null;
  const [ref, { name } = {}, a, b] = destination;
  const page = pageOf(ref);
  if (page === undefined || page === null || page < 0) return null;
  const y = name === "XYZ" ? b : name === "FitH" || name === "FitBH" ? a : null;
  if (typeof y !== "number") return null;
  return { page, x: name === "XYZ" && typeof a === "number" ? a : null, y };
}
