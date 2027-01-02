// The citations in the text of a page ([8, 29, 35] or "Ravi et al., 2024") and
// the entries of the bibliography they mean.
import { boundingBox, segmentBox } from "./text-lines.js";

const NUMBERS = /\[\s*\d{1,4}(?:\s*[,;–—-]\s*\d{1,4})*\s*\]/g;
// A translation may separate them as its language does: "[8、29、35]".
const TRANSLATED_NUMBERS = /\[\s*\d{1,4}(?:\s*[,;、，；–—-]\s*\d{1,4})*\s*\]/g;
const MAX_RANGE = 50;

// "[3, 5–7]" -> [{ label: "3", start, end }, …], with the numbers inside a
// range at its dash, or null when it cannot be a citation.
function numbersIn(text) {
  const tokens = [...text.matchAll(/\d+|[–—-]/g)];
  const found = [];
  for (const [i, token] of tokens.entries()) {
    const at = { start: token.index, end: token.index + token[0].length };
    if (/\d/.test(token[0])) {
      found.push({ label: String(Number(token[0])), ...at });
      continue;
    }
    const from = Number(tokens[i - 1]?.[0]),
      to = Number(tokens[i + 1]?.[0]);
    if (!(from < to) || to - from > MAX_RANGE) return null;
    for (let n = from + 1; n < to; n++) found.push({ label: String(n), ...at });
  }
  return found;
}

const centre = (box) => [box.left + box.width / 2, box.top + box.height / 2];
const near = (box, other) => {
  const [x, y] = centre(other);
  return (
    Math.abs(x - centre(box)[0]) <= box.width / 2 + box.height &&
    Math.abs(y - centre(box)[1]) <= box.height / 2
  );
};

// The links of the PDF that lead to an entry: [{ entry, box }].
function linkedEntries(annotations, entryOf, viewport) {
  const links = [];
  for (const a of annotations) {
    const entry = a.subtype === "Link" && a.dest && entryOf(a.dest);
    if (!entry) continue;
    const [x0, y0, x1, y1] = a.rect;
    const corners = [
      [x0, y0],
      [x1, y1],
    ];
    links.push({ entry, box: boundingBox(corners, viewport) });
  }
  return links;
}

// The first author of an entry as it is printed: "J. Edward Hu", "Alain".
// The period of an initial does not end the name.
export const firstAuthor = (text) =>
  text.split(/,| and |(?<!(?:^|[\s.-])\p{Lu})\.(?= )/u)[0].trim();

// The first author and the year of an entry, as author-year citations name it.
export function entryName(entry) {
  const words = firstAuthor(entry.text).match(/[\p{L}'’-]+/gu) || [];
  // "Xu J" has the initial behind the name.
  const name = words.findLast((word) => word.length > 1) || words.at(-1) || "";
  const years = entry.text.match(/\b(?:19|20)\d{2}[a-z]?\b(?!\.\d)/g) || [];
  return {
    name,
    year: years.find((y) => /[a-z]/.test(y)) || years.at(-1) || "",
  };
}

// Groups of citations, in the order of the page. A group is what one popup
// steps through: { entries, marks: [{ index, boxes }] }, where index is the
// entry that the mark means.
export function citationGroups({
  lines,
  annotations,
  references,
  entryOf,
  page,
  viewport,
  measure = (s) => s.length,
}) {
  const links = linkedEntries(annotations, entryOf, viewport);
  const used = new Set();
  const groups = [];

  // Numbers in brackets, which may continue on the next line.
  const body = lines.filter((line) => !references.isEntryLine(line));
  const starts = [];
  let text = "";
  for (const line of body) {
    starts.push(text.length);
    text += line.text + "\n";
  }
  for (const match of text.matchAll(NUMBERS)) {
    const numbers = numbersIn(match[0]);
    const entries = numbers?.map((n) => references.numbered(n.label, page));
    if (!entries?.length || entries.includes(null)) continue;
    const marks = [];
    let end = -1;
    numbers.forEach((number, index) => {
      if (number.start < end) return; // the numbers of a range share its dash
      end = number.end;
      const at = match.index + number.start;
      const i = starts.findLastIndex((start) => start <= at);
      const from = at - starts[i],
        to = from + number.end - number.start;
      const box = segmentBox(body[i], from, to, viewport, measure);
      // The link of the PDF is exactly at the number; the text is an estimate.
      const link = links.find(
        (l) => !used.has(l) && l.entry === entries[index] && near(box, l.box)
      );
      if (link) used.add(link);
      marks.push({ index, boxes: [link?.box ?? box], linked: !!link });
    });
    // Where the PDF links its citations, brackets without a link are
    // something else, such as an interval.
    if (links.length && !marks.some((mark) => mark.linked)) continue;
    groups.push({
      entries,
      marks: marks.map(({ index, boxes }) => ({ index, boxes })),
    });
  }

  // The other links: names and years, superscripts.
  let group = null,
    before = null;
  for (const link of links) {
    if (used.has(link)) continue;
    const { box, entry } = link;
    const gap = before && box.left - (before.left + before.width);
    const sameLine =
      before && Math.abs(centre(box)[1] - centre(before)[1]) < box.height * 0.5;
    const nextLine =
      before &&
      box.left < before.left &&
      box.top > before.top &&
      box.top - before.top < box.height * 2.2;
    if (!group || !((sameLine && gap > -2 && gap < box.height) || nextLine))
      groups.push((group = { entries: [], marks: [] }));
    before = box;
    let index = group.entries.indexOf(entry);
    if (index < 0) index = group.entries.push(entry) - 1;
    // The name and the year of one citation are separate links.
    const same = group.marks.at(-1);
    if (same?.index === index) same.boxes.push(box);
    else group.marks.push({ index, boxes: [box] });
  }
  return groups;
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// An author-year citation as a pattern for the translation, which has
// "Ravi et al. (2024)" as it is or as "Raviら（2024）".
function namePattern(entry) {
  const { name, year } = entryName(entry);
  if (!name || !year) return null;
  return new RegExp(
    `(?<!\\p{Script=Latin})${escape(name)}(?!\\p{Script=Latin})[^()（）;；\\d]{0,40}\\s*[(（]?\\s*${year}(?![\\da-z])`,
    "gu"
  );
}

// Splits translated text at the citations of its page:
// [{ text, group?, index? }], where group is one of the groups of the page.
export function citedText(text, groups = []) {
  const found = [];
  const numbered = new Map();
  for (const group of groups)
    for (const entry of group.entries)
      if (entry.label) numbered.set(entry.label, entry);
  if (numbered.size)
    for (const match of text.matchAll(TRANSLATED_NUMBERS)) {
      const numbers = numbersIn(match[0]);
      const entries = numbers?.map((n) => numbered.get(n.label));
      if (!entries?.length || entries.includes(undefined)) continue;
      const group = { entries, marks: [] };
      let end = -1;
      numbers.forEach((n, index) => {
        if (n.start < end) return; // the numbers inside a range share its dash
        end = n.end;
        found.push({
          start: match.index + n.start,
          end: match.index + n.end,
          group,
          index,
        });
      });
    }
  for (const group of groups)
    for (const mark of group.marks) {
      if (group.entries[mark.index].label) continue;
      const pattern = namePattern(group.entries[mark.index]);
      for (const match of pattern ? text.matchAll(pattern) : [])
        found.push({
          start: match.index,
          end: match.index + match[0].length,
          group,
          index: mark.index,
        });
    }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const parts = [];
  let last = 0;
  for (const { start, end, group, index } of found) {
    if (start < last) continue;
    if (start > last) parts.push({ text: text.slice(last, start) });
    parts.push({ text: text.slice(start, end), group, index });
    last = end;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}
