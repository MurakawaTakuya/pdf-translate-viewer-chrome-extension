// Clickable URLs over the page images: the PDF's own link annotations, plus URLs
// that are only printed as text (publishers such as CVF strip the annotations).

import {
  boundingBox,
  offset,
  segmentBox,
  textLines,
} from "../pdf/text-lines.js";

// ∼ and ˜ are how LaTeX often prints the ~ of a URL.
const URL_CHARS = "[A-Za-z0-9\\-._~:/?#@!$&'()*+,;=%\\u223c\\u02dc]";
// Sites that papers often name without the https://.
const SITES =
  "(?:github|gitlab)\\.com/|huggingface\\.co/|[a-z0-9-]+\\.github\\.io";
const PRINTED_URL = new RegExp(
  `(?:https?://|www\\.)${URL_CHARS}+|(?<![\\w.@/-])(?:${SITES})${URL_CHARS}*`,
  "gi"
);
// What a bibliography prints for a paper: "arXiv:2310.08465", "abs/2310.08465"
// of CoRR, "doi:10.1109/…". A number can be broken at the end of a line.
const ARXIV_ID =
  /(?:arXiv\s*:\s*|(?<=[\s,(])abs\/)(?:(\d\d(?:0[1-9]|1[0-2]))\.\s?(\d(?:\n?\d){3,4})(?!\d)|([a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?!\d))/gi;
const DOI = /(?<![\w/.])10\.\d{4,9}\/[^\s,;"<>]+/g;
// In a translation, a bare domain counts only if the page has a link to it.
const TRANSLATED_URL = new RegExp(
  `(?:https?://|(?:[a-z0-9-]+\\.)+[a-z]{2,})${URL_CHARS}*`,
  "gi"
);
const FIRST_TOKEN = new RegExp(`^\\s*(${URL_CHARS}+)`);
const FILE_NAME =
  /^[^/]+\.(?:pdf|html?|e?ps|docx?|pptx?|xlsx?|zip|png|jpe?g)$/i;

// Only addresses that are safe and meaningful to open in a new tab.
export function safeUrl(value) {
  let text = String(value ?? "").trim();
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) {
    if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#]|$)/i.test(text)) return null;
    if (FILE_NAME.test(text)) return null; // a link to a file beside the PDF
    text = "https://" + text;
  }
  try {
    const url = new URL(text);
    if (url.protocol === "mailto:") return url.href;
    if (!["http:", "https:"].includes(url.protocol)) return null;
    return /[^.]\.[^.]/.test(url.hostname) ? url.href : null;
  } catch {
    return null;
  }
}

// Punctuation that ends the sentence, not the URL.
function trimUrl(text) {
  for (;;) {
    const last = text.at(-1);
    const unopened =
      last === ")" && text.split(")").length > text.split("(").length;
    if (!unopened && !/[.,;:!?'(]/.test(last || " ")) return text;
    text = text.slice(0, -1);
  }
}

const printed = (text) => text.replace(/[\u223c\u02dc]/g, "~");

// Whether a box continues the line of another one, or is on the line after it.
function follows(before, box) {
  const down = box.top + box.height / 2 - (before.top + before.height / 2);
  return Math.abs(down) < Math.max(before.height, box.height) * 2;
}

// Links as { url, boxes }, with one box per line of the page.
export function annotationLinks(annotations, viewport) {
  const links = [];
  for (const a of annotations) {
    if (a.subtype !== "Link") continue;
    const url = safeUrl(a.url || a.unsafeUrl);
    if (!url) continue;
    // One link over several lines has a quadrilateral per line.
    const quads = [];
    for (let i = 0; i + 8 <= (a.quadPoints?.length || 0); i += 8)
      quads.push(
        [0, 2, 4, 6].map((j) => [a.quadPoints[i + j], a.quadPoints[i + j + 1]])
      );
    if (!quads.length) {
      const [x0, y0, x1, y1] = a.rect;
      quads.push([
        [x0, y0],
        [x1, y1],
      ]);
    }
    const boxes = quads.map((quad) => boundingBox(quad, viewport));
    // LaTeX writes a separate annotation for every line of a broken URL.
    const before = links.at(-1);
    if (before?.url === url && follows(before.boxes.at(-1), boxes[0]))
      before.boxes.push(...boxes);
    else links.push({ url, boxes });
  }
  return links;
}

// The rest of a URL broken at the end of a line, or null if the next line is
// more likely to be the following words.
function continuation(raw, line, next) {
  const token = next?.text.match(FIRST_TOKEN);
  if (!/[/\-_=&?%#~.]$/.test(printed(raw)) || !token) return null;
  const from = line.parts.at(-1).item,
    to = next.parts[0].item;
  const { below } = offset(from, to);
  if (below <= 0 || below > from.height * 2.5) return null;
  const text = printed(trimUrl(token[1]));
  if (!text || /^(?:https?:|www\.)/i.test(text)) return null;
  const clear = raw.endsWith(".")
    ? text.includes("/")
    : /[/_=&?%#~]|[a-z\d]\.[a-z\d]/i.test(text);
  const alone =
    !raw.endsWith(".") &&
    !/^\d+$/.test(text) &&
    token[0].trim() === next.text.trim() &&
    from.fontName === to.fontName;
  if (!clear && !alone) return null;
  return {
    text: token[1],
    start: token[0].length - token[1].length,
  };
}

// Links for the URLs that are printed on the page.
export function printedLinks(items, viewport, measure = (s) => s.length) {
  const links = [];
  const lines = textLines(items);
  lines.forEach((first, index) => {
    for (const match of first.text.matchAll(PRINTED_URL)) {
      // "video-" on the line before is a part of the name of the site.
      if (
        !/^(?:https?:|www\.)/i.test(match[0]) &&
        !first.text.slice(0, match.index).trim() &&
        /[-/.]\s*$/.test(lines[index - 1]?.text ?? "")
      )
        continue;
      const pieces = [{ line: first, start: match.index, text: match[0] }];
      for (let i = index; i < lines.length - 1; i++) {
        const { line, start, text } = pieces.at(-1);
        if (line.text.slice(start + text.length).trim()) break;
        const rest = continuation(text, line, lines[i + 1]);
        if (!rest) break;
        pieces.push({ line: lines[i + 1], ...rest });
      }
      const last = pieces.at(-1);
      last.text = trimUrl(last.text);
      const url = safeUrl(printed(pieces.map((p) => p.text).join("")));
      if (!url) continue;
      links.push({
        url,
        boxes: pieces.map(({ line, start, text }) =>
          segmentBox(line, start, start + text.length, viewport, measure)
        ),
      });
    }
  });
  return links;
}

// The page of an arXiv number, or null for one that cannot exist: numbers have
// five digits since 2015.
function arxivPage(month, number, old) {
  if (old) return `https://arxiv.org/abs/${old}`;
  const digits = number.replace(/\D/g, "");
  if (digits.length !== (Number(month) >= 1501 ? 5 : 4)) return null;
  return `https://arxiv.org/abs/${month}.${digits}`;
}

// Links for the papers that are named by a number.
export function paperLinks(items, viewport, measure = (s) => s.length) {
  const lines = textLines(items);
  const starts = [];
  let text = "";
  for (const line of lines) {
    starts.push(text.length);
    text += line.text + "\n";
  }
  const links = [];
  const add = (url, from, to) => {
    const boxes = [];
    for (
      let i = starts.findLastIndex((start) => start <= from);
      i < lines.length && starts[i] < to;
      i++
    ) {
      const a = Math.max(0, from - starts[i]),
        b = Math.min(lines[i].text.length, to - starts[i]);
      if (lines[i].text.slice(a, b).trim())
        boxes.push(segmentBox(lines[i], a, b, viewport, measure));
    }
    links.push({ url, boxes, marked: true });
  };
  for (const match of text.matchAll(ARXIV_ID)) {
    const [whole, month, number = "", old] = match;
    const end = match.index + whole.length;
    const url = arxivPage(month, number, old);
    if (url) add(url, match.index, end);
    else {
      // The number of the next entry is at the start of the next line.
      const [line, next] = number.split("\n");
      const short = next ? arxivPage(month, line) : null;
      if (short) add(short, match.index, end - next.length - 1);
    }
  }
  for (const match of text.matchAll(DOI)) {
    const doi = trimUrl(match[0]);
    const end = match.index + match[0].length;
    // A space inside a DOI, unless what follows is clearly something else: a
    // URL, or the pages that cite the entry ("2, 5").
    if (
      match[0].endsWith(".") &&
      /^ \w/.test(text.slice(end, end + 2)) &&
      !/^ (?:URL\b|https?:|\d{1,3}(?:, \d{1,3})+\n)/.test(
        text.slice(end, end + 60)
      )
    )
      continue;
    // At the end of a line it may go on in the next one, and half a DOI leads
    // nowhere. Only a new entry shows that it does not.
    if (
      text[end] === "\n" &&
      !/^\s*(?:\[?\d{1,4}[\].]|$)/.test(text.slice(end + 1))
    )
      continue;
    add(`https://doi.org/${doi}`, match.index, match.index + doi.length);
  }
  return links;
}

// The PDF's own links win; what is printed fills in where it has none.
export function pageLinks(annotations, items, viewport, measure) {
  const links = annotationLinks(annotations, viewport);
  const covered = (box) => {
    const x = box.left + box.width / 2,
      y = box.top + box.height / 2;
    return links.some((link) =>
      link.boxes.some(
        (o) =>
          x >= o.left &&
          x <= o.left + o.width &&
          y >= o.top &&
          y <= o.top + o.height
      )
    );
  };
  for (const printed of [printedLinks, paperLinks])
    links.push(
      ...printed(items, viewport, measure).filter(
        (link) => !link.boxes.some(covered)
      )
    );
  return links;
}

const comparable = (url) =>
  url
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/$/, "");

// Splits translated text into plain and linked parts: [{ text, url? }]
export function linkedText(text, links = []) {
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(TRANSLATED_URL)) {
    const shown = trimUrl(match[0]);
    const key = comparable(printed(shown));
    const known = [...new Set(links.map((l) => l.url))];
    let url = known.find((u) => comparable(u) === key);
    if (!url && key && /^(?:https?:\/\/|www\.)/i.test(shown)) {
      // A URL broken over lines in the PDF reaches the translation in pieces.
      const longer = known.filter((u) => comparable(u).startsWith(key));
      url = longer.length === 1 ? longer[0] : safeUrl(printed(shown));
    }
    if (!url) continue;
    if (match.index > last) parts.push({ text: text.slice(last, match.index) });
    parts.push({ text: shown, url });
    last = match.index + shown.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

export function createLink(document, url, text = "") {
  const a = document.createElement("a");
  a.href = url;
  // Opening in this tab would throw away the viewer and its translations.
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.title = url;
  if (text) a.textContent = text;
  else a.setAttribute("aria-label", url);
  return a;
}

// An element over the page for every box, all in one link or button, so that
// hovering one line highlights the others.
function overBoxes(document, target, boxes) {
  for (const box of boxes) {
    const line = document.createElement("span");
    for (const side of ["left", "top", "width", "height"])
      line.style[side] = box[side] + "px";
    target.append(line);
  }
  return target;
}

export function createLinkLayer(document, links = []) {
  const layer = document.createElement("div");
  layer.className = "link-layer";
  for (const link of links) {
    const a = overBoxes(document, createLink(document, link.url), link.boxes);
    // A number does not look like a link by itself.
    if (link.marked) a.className = "paper-number";
    layer.append(a);
  }
  return layer;
}

// A citation that opens its papers: open(group, index, element).
export function createCitation(document, { group, index, text, boxes }, open) {
  const a = document.createElement("a");
  a.className = "citation-mark";
  a.tabIndex = 0;
  a.setAttribute("role", "button");
  a.setAttribute("aria-haspopup", "dialog");
  if (text) a.textContent = text;
  else {
    const { label } = group.entries[index];
    a.setAttribute("aria-label", label ? `引用文献 [${label}]` : "引用文献");
    overBoxes(document, a, boxes);
  }
  return pressable(a, () => open(group, index, a));
}

function pressable(a, run) {
  a.onclick = run;
  a.onkeydown = (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    run();
  };
  return a;
}

// "Fig. 3" or "Sec. 4.2", which leads to the place. on.press(place, element),
// and for what opens under the mouse on.enter(place, element, event), on.leave().
export function createPlaceLink(document, { place, text, name }, on) {
  const a = document.createElement("a");
  a.className = "citation-mark";
  a.tabIndex = 0;
  a.setAttribute("role", "button");
  if (text) a.textContent = text;
  else {
    a.setAttribute("aria-label", name);
    overBoxes(document, a, place.boxes);
  }
  if (on.enter) {
    a.onpointerenter = (event) => on.enter(place, a, event);
    a.onpointerleave = () => on.leave();
  }
  return pressable(a, () => on.press(place, a));
}
