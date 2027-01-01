// Clickable URLs over the page images: the PDF's own link annotations, plus URLs
// that are only printed as text (publishers such as CVF strip the annotations).

// ∼ and ˜ are how LaTeX often prints the ~ of a URL.
const URL_CHARS = "[A-Za-z0-9\\-._~:/?#@!$&'()*+,;=%\\u223c\\u02dc]";
const PRINTED_URL = new RegExp(`(?:https?://|www\\.)${URL_CHARS}+`, "gi");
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

function boundingBox(points, viewport) {
  const mapped = points.map(([x, y]) => viewport.convertToViewportPoint(x, y));
  const xs = mapped.map((p) => p[0]),
    ys = mapped.map((p) => p[1]);
  const left = Math.min(...xs),
    top = Math.min(...ys);
  return {
    left,
    top,
    width: Math.max(...xs) - left,
    height: Math.max(...ys) - top,
  };
}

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

// How far `to` starts from the end of `from`: along its baseline, and below it.
function offset(from, to) {
  const [a, b, c, d, x, y] = from.transform;
  const dx = to.transform[4] - x,
    dy = to.transform[5] - y;
  return {
    along: (dx * a + dy * b) / (Math.hypot(a, b) || 1) - from.width,
    below: -(dx * c + dy * d) / (Math.hypot(c, d) || 1),
  };
}

function textLines(items) {
  const lines = [];
  let line = { text: "", parts: [] };
  const end = () => {
    if (line.text.trim()) lines.push(line);
    line = { text: "", parts: [] };
  };
  for (const item of items) {
    if (typeof item.str !== "string") continue; // marked content
    if (item.str) {
      // Jumps to another column or figure are not always marked with hasEOL.
      const before = line.parts.at(-1)?.item;
      if (before) {
        const { along, below } = offset(before, item);
        const size = Math.max(before.height, item.height);
        if (Math.abs(below) > size * 0.6 || Math.abs(along) > size * 1.5) end();
      }
      line.parts.push({ item, start: line.text.length });
      line.text += item.str;
    }
    if (item.hasEOL) end();
  }
  end();
  return lines;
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

// The boxes of line.text[start, end), one per text item, joined into one.
function segmentBox(line, start, end, viewport, measure) {
  const points = [];
  for (const { item, start: offset } of line.parts) {
    const from = Math.max(0, start - offset),
      to = Math.min(item.str.length, end - offset);
    if (from >= to) continue;
    const [a, b, c, d, x, y] = item.transform;
    const along = Math.hypot(a, b) || 1,
      up = Math.hypot(c, d) || 1;
    const total = measure(item.str) || 1;
    for (const index of [from, to]) {
      const s = (item.width * measure(item.str.slice(0, index))) / total;
      for (const t of [-0.25 * item.height, 0.95 * item.height])
        points.push([
          x + (a / along) * s + (c / up) * t,
          y + (b / along) * s + (d / up) * t,
        ]);
    }
  }
  return boundingBox(points, viewport);
}

// Links for the URLs that are printed on the page.
export function printedLinks(items, viewport, measure = (s) => s.length) {
  const links = [];
  const lines = textLines(items);
  lines.forEach((first, index) => {
    for (const match of first.text.matchAll(PRINTED_URL)) {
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

// The PDF's own links win; printed URLs fill in where it has none.
export function pageLinks(annotations, items, viewport, measure) {
  const own = annotationLinks(annotations, viewport);
  const ownBoxes = own.flatMap((link) => link.boxes);
  const covered = (box) => {
    const x = box.left + box.width / 2,
      y = box.top + box.height / 2;
    return ownBoxes.some(
      (o) =>
        x >= o.left &&
        x <= o.left + o.width &&
        y >= o.top &&
        y <= o.top + o.height
    );
  };
  return [
    ...own,
    ...printedLinks(items, viewport, measure).filter(
      (link) => !link.boxes.some(covered)
    ),
  ];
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

export function createLinkLayer(document, links) {
  const layer = document.createElement("div");
  layer.className = "link-layer";
  for (const link of links) {
    // One link holds all its lines, so that hovering one highlights them all.
    const a = createLink(document, link.url);
    for (const box of link.boxes) {
      const line = document.createElement("span");
      for (const side of ["left", "top", "width", "height"])
        line.style[side] = box[side] + "px";
      a.append(line);
    }
    layer.append(a);
  }
  return layer;
}
