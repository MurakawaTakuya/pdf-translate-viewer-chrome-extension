// The places inside a PDF that its text refers to ("Fig. 3", "Sec. 4.2"): where
// they are printed on a page, and where they lead.
import { boundingBox, segmentBox } from "./text-lines.js";

const LABEL = "(?:[A-Z]{1,2}\\.?)?\\d+(?:\\.\\d+)*|[IVX]+(?![a-z])|[A-Z]";
const PART = "(?:(?<=\\d)[a-z])?"; // the b of "Fig. 3b"
const NAMES = {
  figure: "Fig(?:ure|s)?s?\\.?",
  table: "Tab(?:le)?s?\\.?",
  algorithm: "Alg(?:orithm|o)?s?\\.?",
  equation: "Eq(?:uation|n)?s?\\.?",
  section: "Sec(?:tion|t)?s?\\.?|§+|App(?:endix|endices|x)?\\.?",
  theorem:
    "(?:Theorem|Lemma|Corollary|Proposition|Definition|Assumption|Remark|Claim|Conjecture|Example)s?|Thm\\.?|Prop\\.?|Def\\.?",
};
const KINDS = Object.keys(NAMES);
const named = (names) =>
  KINDS.map((kind) => `(?<${kind}>${names[kind]})`).join("|");
// The number of an equation is often in brackets, which are then a part of it.
const MENTION = new RegExp(
  `(?<![\\p{L}\\d])(?:${named(NAMES)})[\\s~]*(?:\\((?<inner>${LABEL})\\)|(?<label>${LABEL})${PART}(?![\\p{L}\\d]))`,
  "giu"
);
const kindOf = (groups) => KINDS.find((kind) => groups[kind]);

// Theorems and lemmas can have numbers of their own, so that a translation has
// to name the same one.
const THEOREMS = [
  /^(?:Theorem|Thm|定理)/i,
  /^(?:Lemma|補題)/i,
  /^(?:Corollary|系)/i,
  /^(?:Prop|命題)/i,
  /^(?:Def|定義)/i,
  /^(?:Assumption|仮定)/i,
  /^(?:Remark|注意)/i,
  /^(?:Claim|主張)/i,
  /^(?:Conjecture|予想)/i,
  /^(?:Example|例)/i,
];
// The place that a kind and a number mean in a translation, or null.
function keyOf(kind, label, text) {
  if (!kind || !label) return null;
  const name =
    kind === "theorem" ? THEOREMS.findIndex((re) => re.test(text)) : 0;
  return name < 0 ? null : `${kind} ${name} ${label}`.toLowerCase();
}

// What a translation calls them. 図, 表 and 式 are also parts of other words
// (方式1), and 第2 alone is no section (第2段階).
const TRANSLATED = {
  figure: `(?<!\\p{Script=Han})図|${NAMES.figure}`,
  table: `(?<!\\p{Script=Han})表|テーブル|${NAMES.table}`,
  algorithm: `アルゴリズム|${NAMES.algorithm}`,
  equation: `(?<!\\p{Script=Han})(?:方程|等|数|上|次)?式|${NAMES.equation}`,
  section: `セクション|付録|${NAMES.section}`,
  theorem: `定理|補題|命題|定義|仮定|注意|主張|予想|(?<!\\p{Script=Han})(?:例|系)|${NAMES.theorem}`,
};
const TRANSLATED_MENTION = new RegExp(
  `(?<![A-Za-z\\d])(?:${named(TRANSLATED)})\\s*(?:[(（]\\s*(?<inner>${LABEL})\\s*[)）]|(?<label>${LABEL})${PART}(?![A-Z\\d]|\\.\\d)(?:\\s*[節章])?)` +
    `|(?<![A-Za-z\\d.])(?:第\\s*)?(?<number>\\d+(?:\\.\\d+)*)\\s*[節章]`,
  "giu"
);

// hyperref names a destination after what it numbers: "figure.caption.3".
const DESTINATIONS = [
  ["figure", /^(?:sub)?figure/],
  ["table", /^(?:sub)?table/],
  ["algorithm", /^algo(?:rithm|cf)/],
  ["equation", /^(?:equation|AMS|align)/],
  ["section", /^(?:(?:sub)*section|(?:sub)?paragraph|chapter|part|appendix)/],
  [
    "theorem",
    /^(?:theorem|thm|lemma|lem|corollary|cor|proposition|prop|definition|def|assumption|remark|claim|conjecture|example)/,
  ],
];
// Citations have a popup of their own. Footnotes are mostly on the same page,
// and page.3 is how a bibliography leads back to the pages that cite an entry.
const ELSEWHERE = /^(?:cite|page|H?footnote|Hfn|mpfootnote)[.:*]|^Doc-Start/i;

// "Figure 3: …" at the start of a line. A sentence can start a line in the same
// way ("Table 2 shows"), so what follows the number matters.
const CAPTION = new RegExp(
  `^\\s*(?<kind>Fig(?:ure)?|FIG(?:URE)?|Tab(?:le)?|TAB(?:LE)?|Algorithm|ALGORITHM)\\.?\\s*(?<label>${LABEL})(?:\\s*(?<end>[.:|]|[—–-]\\s)|$|(?=\\s+[A-Z(“]))`
);

const WITH_CAPTION = new Set(["figure", "table", "algorithm"]);

const first = (line) => line.parts[0].item;
const startOf = (line) => {
  const { transform, height } = first(line);
  return { x: transform[4], y: transform[5], height };
};
const endOf = (line) => {
  const { item } = line.parts.at(-1);
  return item.transform[4] + item.width;
};
export const isHorizontal = (line) =>
  Math.abs(first(line).transform[1]) < Math.abs(first(line).transform[0]) / 20;

// The space above a line in its column, in heights of the line.
function spaceAbove(line, lines) {
  const at = startOf(line);
  let space = Infinity;
  for (const other of lines) {
    const above = startOf(other);
    if (other === line || above.y <= at.y + at.height * 0.3) continue;
    if (above.x > endOf(line) || endOf(other) < at.x) continue;
    space = Math.min(space, (above.y - at.y) / at.height);
  }
  return space;
}

// The captions of all pages: [{ kind, label, page, line }].
export function findCaptions(pages) {
  const found = new Map();
  pages.forEach((lines, page) => {
    for (const line of lines) {
      const match = CAPTION.exec(line.text);
      if (!match || !isHorizontal(line)) continue;
      const letter = match.groups.kind[0].toLowerCase();
      const kind = { f: "figure", t: "table", a: "algorithm" }[letter];
      const { label, end } = match.groups;
      if (!/\d|^[IVX]+$/.test(label)) continue; // "Algorithm A" in a table
      const score = (end ? 1 : 0) + (spaceAbove(line, lines) > 1.5 ? 1 : 0);
      const key = `${kind} ${label}`;
      const caption = { kind, label, page, line, score };
      found.set(key, [...(found.get(key) || []), caption]);
    }
  });
  return [...found.values()].flatMap((same) => {
    const best = Math.max(...same.map((c) => c.score));
    return same.filter((c) => c.score === best);
  });
}

// The caption of the float that a destination leads to. The destination is at
// the top of the float or, without the caption package, just above the caption.
// Of floats beside each other, the printed number tells which one it is.
function captionAt(target, kind, label, captions) {
  const numbered = captions.find(
    (c) => c.page === target.page && c.kind === kind && c.label === label
  );
  if (numbered) return numbered;
  let best = null;
  for (const caption of captions) {
    if (caption.page !== target.page) continue;
    if (caption.kind !== kind) continue;
    const { x, y, height } = startOf(caption.line);
    const down = target.y - y;
    if (down < -height) continue;
    // Another column does not count, but a caption can be centred.
    const aside =
      target.x === null
        ? 0
        : Math.max(0, x - target.x - 200, target.x - endOf(caption.line) - 20);
    const distance = down + aside * 4;
    if (!best || distance < best.distance) best = { caption, distance };
  }
  return best?.caption ?? null;
}

// What starts with the number of a section or a theorem.
function startsWith(kind, label) {
  const number = label.replace(/\./g, "\\.");
  return new RegExp(
    kind === "section"
      ? `^\\s*(?:Appendix\\s+)?${number}[.:]?(?=\\s|$)`
      : `^\\s*(?:${NAMES.theorem})\\s*${number}(?![\\d.]\\d)`,
    "i"
  );
}

// A destination at the end of a page or column can belong to what starts on the
// next one. Returns where the heading with the number is.
function headingAt(target, kind, label, pages) {
  const heading = startsWith(kind, label);
  for (const page of [target.page, target.page + 1]) {
    const found = (pages[page] || []).filter((line) => heading.test(line.text));
    const at = found.map(startOf);
    if (page === target.page) {
      const near = ({ x, y }) =>
        y < target.y + 4 &&
        y > target.y - 62 &&
        (target.x === null || Math.abs(x - target.x) < 330);
      if (at.some(near)) return target;
    }
    // Only a heading in another column, or at the top of the next page.
    const other = at.find(({ x, y }) =>
      page === target.page
        ? target.x !== null && x > target.x + 150 && y > target.y
        : spaceAbove(found[at.findIndex((a) => a.y === y)], pages[page]) > 2
    );
    if (other) return { page, x: other.x, y: other.y + other.height * 1.5 };
  }
  return target;
}

const inside = (box, x, y) =>
  x >= box.left - 1 &&
  x <= box.left + box.width + 1 &&
  y >= box.top - 1 &&
  y <= box.top + box.height + 1;
const covers = (box, other) =>
  inside(box, other.left + other.width / 2, other.top + other.height / 2);

// The places that a page refers to: [{ kind, label, target, caption, boxes }].
// target is a destination of the PDF as { page, x, y }; kind is null for a link
// to somewhere else in the PDF.
export function pagePlaces({
  pages,
  annotations,
  captions,
  isEntryLine = () => false,
  entryOf = () => null,
  targetOf,
  page,
  viewport,
  measure = (s) => s.length,
}) {
  const lines = pages[page];
  const own = new Set(captions.map((caption) => caption.line));
  const body = lines.filter((line) => !isEntryLine(line));
  const starts = [];
  let text = "";
  for (const line of body) {
    starts.push(text.length);
    text += line.text + "\n";
  }
  // A mention can go on in the next line; its marks are then on both.
  const mentions = [];
  for (const match of text.matchAll(MENTION)) {
    const end = match.index + match[0].length;
    const boxes = [];
    let i = starts.findLastIndex((start) => start <= match.index);
    if (own.has(body[i]) && !text.slice(starts[i], match.index).trim())
      continue; // the caption itself
    for (; i < body.length && starts[i] < end; i++) {
      const from = Math.max(0, match.index - starts[i]),
        to = Math.min(body[i].text.length, end - starts[i]);
      if (body[i].text.slice(from, to).trim())
        boxes.push(segmentBox(body[i], from, to, viewport, measure));
    }
    const label = match.groups.label ?? match.groups.inner;
    if (!/^[A-Z\d]/.test(label)) continue; // "the table a"
    const words = match[0].replace(/\s+/g, " ").trim();
    const kind = kindOf(match.groups);
    mentions.push({ kind, label, boxes, text: words });
  }

  const places = [];
  const used = new Map();
  const entryBoxes = lines
    .filter(isEntryLine)
    .map((line) => segmentBox(line, 0, line.text.length, viewport, measure));
  for (const a of annotations) {
    if (a.subtype !== "Link" || !a.dest) continue;
    const name = typeof a.dest === "string" ? a.dest : "";
    if (ELSEWHERE.test(name) || entryOf(a.dest)) continue;
    const target = targetOf(a.dest);
    if (!target) continue;
    const [x0, y0, x1, y1] = a.rect;
    const corners = [
      [x0, y0],
      [x1, y1],
    ];
    const box = boundingBox(corners, viewport);
    if (entryBoxes.some((entry) => covers(entry, box))) continue;
    const mention = mentions.find((m) => m.boxes.some((b) => covers(b, box)));
    // One mention can have a link for its word and another for its number.
    if (mention && used.has(mention)) continue;
    const number = mention?.label ?? printedIn(box) ?? "";
    let kind =
      DESTINATIONS.find(([, re]) => re.test(name))?.[0] ?? mention?.kind;
    // Some programs leave out the names: then the number has to be of a caption.
    if (!kind && !name)
      kind = captions.find(
        (c) => c.page === target.page && c.label === number
      )?.kind;
    if (!kind && !name) continue;
    const caption = WITH_CAPTION.has(kind)
      ? captionAt(target, kind, number, captions)
      : null;
    const place = {
      kind: kind ?? null,
      label: caption?.label || number,
      text: mention?.text ?? "",
      target: {
        ...(number && ["section", "theorem"].includes(kind)
          ? headingAt(target, kind, number, pages)
          : target),
        top: /\.caption\./.test(name),
      },
      caption,
      boxes: mention?.boxes ?? [box],
    };
    if (mention) used.set(mention, place);
    places.push(place);
  }

  // The number that is printed where a link is: "(5)" or the 4 of "Figs. 3, 4".
  function printedIn(box) {
    for (const line of body)
      for (const match of line.text.matchAll(new RegExp(LABEL, "g"))) {
        const end = match.index + match[0].length;
        const at = segmentBox(line, match.index, end, viewport, measure);
        if (covers(box, at)) return match[0];
      }
    return null;
  }

  // What the PDF does not link, as in the papers that CVF publishes. Only the
  // things with a caption can be found by their number.
  for (const mention of mentions) {
    if (used.has(mention)) continue;
    const same = captions.filter(
      (c) => c.kind === mention.kind && c.label === mention.label
    );
    // A paper and its supplement can both have a Figure 1.
    const caption = same.findLast((c) => c.page <= page) ?? same[0];
    if (caption) places.push({ ...mention, target: null, caption });
  }
  return places;
}

const mainPart = (line) =>
  line.parts.reduce((a, b) => (b.item.str.length > a.item.str.length ? b : a))
    .item;

// "3.2.1 Mask strategy. In order to …": how far the heading goes in a line that
// the text begins in, or 0.
function runInHeading(line) {
  if (first(line).fontName === mainPart(line).fontName) return 0;
  return (
    /^\s*\S+\s+[^.]{2,80}\.(?=\s+\S.{15})/.exec(line.text)?.[0].length ?? 0
  );
}

// A heading with the title that is printed apart from its number or goes on in
// the next line, in the same font.
function wholeHeading(heading, lines) {
  const found = [heading];
  for (const line of lines) {
    const last = found.at(-1);
    const from = startOf(last),
      at = startOf(line);
    if (line === last || Math.abs(at.height - from.height) > 0.5) continue;
    const down = (from.y - at.y) / from.height;
    const beside =
      Math.abs(down) < 0.3 &&
      at.x >= endOf(last) &&
      at.x - endOf(last) < from.height * 4;
    const below =
      mainPart(line).fontName === mainPart(heading).fontName &&
      down > 0.5 &&
      down < 1.6 &&
      at.x >= from.x - from.height &&
      at.x < endOf(last);
    if (beside || below) found.push(line);
  }
  return found;
}

// What to mark after a jump to a place without a caption: the heading of a
// section, the name of a theorem, the number of an equation. As
// [{ page, line, from, to }], empty when it is not found.
export function placeMark({ kind, label, target }, pages) {
  const { page, x, y } = target;
  const lines = (pages[page] || []).filter(isHorizontal);
  const whole = (line) => ({ page, line, from: 0, to: line.text.length });
  const nearest = (found) =>
    found
      .map((line) => ({ line, at: startOf(line) }))
      .filter(
        ({ at }) =>
          at.y < y + 8 &&
          at.y > y - 140 &&
          (x === null || Math.abs(at.x - x) < 330)
      )
      .sort((a, b) => Math.abs(a.at.y - y) - Math.abs(b.at.y - y))[0]?.line;
  if (kind === "equation") {
    const number = `(${label})`;
    const line = nearest(
      lines.filter((l) => l.text.trimEnd().endsWith(number))
    );
    if (!label || !line) return [];
    const from = line.text.lastIndexOf(number);
    return [{ page, line, from, to: from + number.length }];
  }
  if (label && (kind === "section" || kind === "theorem")) {
    const start = startsWith(kind, label);
    const line = nearest(lines.filter((l) => start.test(l.text)));
    if (line && kind === "theorem")
      return [{ page, line, from: 0, to: start.exec(line.text)[0].length }];
    const runIn = line && runInHeading(line);
    if (runIn) return [{ page, line, from: 0, to: runIn }];
    if (line) return wholeHeading(line, lines).map(whole);
  }
  if (kind && kind !== "section") return [];
  // Without a number: the first line under the place, in its column.
  const [first] = lines
    .map((line) => ({ line, at: startOf(line) }))
    .filter(
      ({ at }) =>
        at.y < y - at.height * 0.8 &&
        at.y > y - 60 &&
        (x === null || (at.x > x - 15 && at.x < x + 80))
    )
    .sort((a, b) => b.at.y - a.at.y);
  return first ? [whole(first.line)] : [];
}

// Splits translated text at the places that its page refers to:
// [{ text, place? }]. A caption does not lead to itself.
export function placedText(text, places = [], { caption = false } = {}) {
  const known = new Map();
  for (const place of places) {
    const key = keyOf(place.kind, place.label, place.text ?? "");
    if (key && !known.has(key)) known.set(key, place);
  }
  const parts = [];
  let last = 0;
  if (known.size)
    for (const match of text.matchAll(TRANSLATED_MENTION)) {
      const { label, inner, number } = match.groups;
      const kind = number ? "section" : kindOf(match.groups);
      const place = known.get(keyOf(kind, label ?? inner ?? number, match[0]));
      if (!place) continue;
      if (caption && !text.slice(0, match.index).trim()) continue;
      if (match.index > last)
        parts.push({ text: text.slice(last, match.index) });
      parts.push({ text: match[0], place });
      last = match.index + match[0].length;
    }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}
