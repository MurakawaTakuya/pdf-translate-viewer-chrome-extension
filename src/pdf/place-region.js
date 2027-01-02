// The part of a page to show for a place: a figure with its caption, an equation
// with the lines around it. An estimate, since a PDF does not say where a
// figure ends; the popup lets the reader scroll over the rest of the page.
import { segmentBox } from "./text-lines.js";
import { isHorizontal } from "./places.js";

const MAX_HEIGHT = 0.85; // of the page
const CAPTION_START =
  /^(?:Fig(?:ure)?\.?|Tab(?:le)?\.?|Algorithm)\s*[A-Z]?\.?[\dIVX][\d.IVX]*\s*(?:[.:|]|(?=[A-Z]))/i;

const median = (values) =>
  values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const overlap = (a, b) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
const lowest = (list) => Math.max(...list.map((t) => t.bottom));
const highest = (list) => Math.min(...list.map((t) => t.top));
const middleOf = (t) => (t.top + t.bottom) / 2;
const sameSize = (a, b) => Math.abs(a.height - b.height) < a.height * 0.04;

function rowOf(line, viewport) {
  const whole = (s) => s.length;
  const box = segmentBox(line, 0, line.text.length, viewport, whole);
  return {
    line,
    text: line.text.trim(),
    // Symbols at the start of a line can have another size.
    height: line.parts.reduce((a, b) =>
      b.item.str.length > a.item.str.length ? b : a
    ).item.height,
    x0: box.left,
    x1: box.left + box.width,
    top: box.top,
    bottom: box.top + box.height,
  };
}
const rowsOf = (lines, viewport) =>
  lines.filter(isHorizontal).map((line) => rowOf(line, viewport));

// A row can run over the space between two captions beside each other. Keeps
// what is between two positions, or null.
function within(row, from, to, viewport) {
  if (row.x0 >= from && row.x1 <= to) return row;
  const parts = row.line.parts.filter(({ item }) => {
    const x = viewport.convertToViewportPoint(
      item.transform[4],
      item.transform[5]
    )[0];
    return item.str.trim() && x >= from && x < to;
  });
  if (!parts.length) return null;
  const { line } = row;
  const text = parts.map(({ item }) => item.str).join("");
  const box = rowOf(
    {
      text,
      parts: parts.map(({ item }, i) => ({
        item,
        start: parts.slice(0, i).reduce((n, p) => n + p.item.str.length, 0),
      })),
    },
    viewport
  );
  return { ...box, line, x1: Math.min(box.x1, to) };
}

// A caption with its following lines, which have the same size and spacing.
function captionBlock(head, rows, unit, rules) {
  const block = { ...head, lines: [head] };
  let pitch = 0;
  for (const row of [...rows].sort((a, b) => a.top - b.top)) {
    const step = row.top - block.lines.at(-1).top;
    if (step < unit * 0.3) continue;
    if (step > (pitch ? pitch * 1.12 : unit * 1.35)) break;
    const { top } = block.lines.at(-1);
    const between = (r) =>
      r.top > top + unit * 0.5 &&
      r.top < row.bottom - 2 &&
      overlap(r, block) > 0;
    if (rules.some(between)) break; // the table begins
    if (overlap(row, block) <= 0 || !sameSize(row, head)) continue;
    if (row.x0 < head.x0 - unit || row.x1 > block.x1 + unit * 2) continue;
    pitch ||= step;
    block.lines.push(row);
    block.x1 = Math.max(block.x1, row.x1);
    block.bottom = Math.max(block.bottom, row.bottom);
  }
  return block;
}

// The running text of a page: lines of the same width, one under the other.
function findProse(rows, unit, scale, graphics = []) {
  const wordy = rows.filter(
    (r) =>
      /\p{Ll}{2,}[ ,].*\p{Ll}{2,}/u.test(r.text) &&
      (r.text.match(/\p{L}/gu) || []).length > r.text.length * 0.6 &&
      // The cells of a table have more space between them.
      r.text.length * r.height * scale * 0.42 > (r.x1 - r.x0) * 0.7 &&
      r.x1 - r.x0 > unit * 14
  );
  const usual = median(wordy.map((r) => r.x1 - r.x0)) || 0;
  const long = wordy.filter((r) => r.x1 - r.x0 > usual * 0.85);
  const column = median(long.map((r) => r.x1 - r.x0)) || 0;
  const drawn = (r) =>
    graphics.some(
      (g) =>
        g.x0 <= r.x0 + unit &&
        g.x1 >= r.x1 - unit &&
        g.top <= r.top + unit &&
        g.bottom >= r.bottom - unit
    );
  const beside = (r, o) =>
    o !== r &&
    Math.abs(o.x0 - r.x0) < unit * 2 &&
    Math.abs(o.top - r.top) < unit * 1.6;
  const prose = new Set(
    long.filter((r) => !drawn(r) && long.some((o) => beside(r, o)))
  );
  // The last line of a paragraph is shorter.
  for (const r of rows)
    for (const o of [...prose])
      if (o.top < r.top && beside(r, o) && sameSize(r, o) && !drawn(r))
        prose.add(r);
  return { prose, column };
}

// Where the columns of text are, from this page or the nearest one with text.
function textArea(pages, page, viewport) {
  const near = pages
    .map((_, i) => i)
    .sort((a, b) => Math.abs(a - page) - Math.abs(b - page))
    .slice(0, 8);
  for (const i of near) {
    const rows = rowsOf(pages[i], viewport);
    const unit = median(rows.map((r) => r.bottom - r.top)) || 12;
    const { prose, column } = findProse(rows, unit, viewport.scale);
    if (prose.size < 8) continue;
    return {
      x0: Math.min(...[...prose].map((r) => r.x0)),
      x1: Math.max(...[...prose].map((r) => r.x1)),
      column,
    };
  }
  const { width } = viewport;
  return { x0: width * 0.1, x1: width * 0.9, column: width * 0.8 };
}

// { left, top, width, height } in the coordinates of the viewport, or null. Of
// a figure or table also caption, the same for all lines of its caption.
// page is the one that the place is on, and geometry the drawings on it.
export function placeRegion(place, { pages, page, viewport, geometry }) {
  const rows = rowsOf(pages[page], viewport);
  const unit = median(rows.map((r) => r.bottom - r.top)) || 12;
  // Publishers put a whole page, or a mark over it, into one drawing.
  const graphics = (geometry?.graphics || []).filter(
    (g) =>
      g.x1 - g.x0 < viewport.width * 0.85 ||
      g.bottom - g.top < viewport.height * 0.85
  );
  const rules = geometry?.rules || [];
  const { prose } = findProse(rows, unit, viewport.scale, graphics);
  const area = textArea(pages, page, viewport);
  const middle = (area.x0 + area.x1) / 2;
  const twoColumns = area.column < (area.x1 - area.x0) * 0.6;
  const pad = unit * 0.6;

  let anchor = null;
  if (place.target?.page === page) {
    const { x, y } = place.target;
    const at = viewport.convertToViewportPoint(x ?? 0, y);
    anchor = { x: at[0], y: at[1] };
  }

  // The column of something, or the whole width when it crosses the middle.
  const spanOf = ({ x0, x1 }) => {
    const crosses = x0 < middle - unit && x1 > middle + unit;
    if (!crosses && twoColumns)
      return x0 + x1 < middle * 2
        ? { x0: area.x0 - pad, x1: area.x0 + area.column + pad }
        : { x0: area.x1 - area.column - pad, x1: area.x1 + pad };
    // Text can flow around a figure in a single column.
    if (!crosses && x1 - x0 > unit * 8) return { x0: x0 - pad, x1: x1 + pad };
    return { x0: area.x0 - pad, x1: area.x1 + pad };
  };
  const region = (span, top, bottom) => {
    const from = Math.max(0, top),
      to = Math.min(
        viewport.height,
        Math.max(bottom, from + unit * 4),
        from + viewport.height * MAX_HEIGHT
      );
    const x0 = Math.max(0, span.x0),
      x1 = Math.min(viewport.width, span.x1);
    return { left: x0, top: from, width: x1 - x0, height: to - from };
  };

  const start = place.caption
    ? rows.find((r) => r.line === place.caption.line)
    : null;
  const sideways = (viewport.rotation || 0) % 180 !== 0;
  if (start && !sideways) return floatRegion(start);
  // Text that is not horizontal is not read: better all of the page than a
  // wrong part of it.
  if (sideways || ["figure", "table", "algorithm"].includes(place.kind))
    return {
      left: 0,
      top: 0,
      width: viewport.width,
      height: viewport.height,
    };
  if (!anchor) return null;
  return place.kind === "equation" ? equationRegion() : textRegion();

  function floatRegion(first) {
    // Captions beside this one limit its width.
    const others = rows.filter(
      (r) => r !== first && CAPTION_START.test(r.text)
    );
    let from = 0,
      to = viewport.width;
    for (const other of others) {
      if (Math.abs(other.top - first.top) > unit * 5) continue;
      if (overlap(other, first) > 0) continue;
      if (other.x0 > first.x0) to = Math.min(to, other.x0 - 1);
      else from = Math.max(from, Math.min(other.x1 + 1, first.x0 - unit));
    }
    const own = rows.map((r) => within(r, from, to, viewport)).filter(Boolean);
    const head = own.find((r) => r.line === first.line);

    const caption =
      place.kind === "algorithm"
        ? { ...head, lines: [head] }
        : captionBlock(head, own, unit, rules);
    const lines = new Set(caption.lines);

    // A caption of several lines is as wide as its figure, also where the text
    // of a single column flows around it.
    const narrow =
      !twoColumns &&
      lines.size > 1 &&
      caption.x1 - caption.x0 < (area.x1 - area.x0) * 0.75;
    let span = narrow
      ? { x0: caption.x0 - pad, x1: caption.x1 + pad }
      : spanOf(caption);
    span = { x0: Math.max(span.x0, from), x1: Math.min(span.x1, to) };
    const inSpan = (t) =>
      overlap(t, span) > Math.min(t.x1 - t.x0, span.x1 - span.x0) * 0.5;
    // What ends the space above and below the caption.
    const ends = [
      ...prose,
      ...others.map((other) => captionBlock(other, rows, unit, rules)),
    ].filter((r) => !lines.has(r) && overlap(r, span) > unit);
    const above = Math.max(
      0,
      ...ends.filter((r) => r.top < head.top - unit * 0.5).map((r) => r.bottom)
    );
    const below = Math.min(
      viewport.height,
      ...ends
        .filter((r) => r.top > caption.bottom - unit * 0.5)
        .map((r) => r.top)
    );
    const around = {};
    for (const [name, list] of Object.entries({
      // Not what the caption is a part of.
      drawings: graphics.filter((g) => g.bottom < head.bottom + unit * 2),
      rules,
      rows: own.filter((r) => !lines.has(r)),
    })) {
      const near = list.filter(inSpan);
      around[name] = {
        over: near.filter((t) => middleOf(t) > above && middleOf(t) < head.top),
        under: near.filter(
          (t) => middleOf(t) < below && middleOf(t) > caption.bottom
        ),
      };
    }
    const { drawings, rules: ruled, rows: text } = around;
    const gap = unit * 0.5;
    // Wide tables and figures stick out of their column.
    const show = (top, bottom, things) => {
      const wide = things.filter((t) => !t.line && t.x0 >= from && t.x1 <= to);
      const left = Math.min(...caption.lines.map((r) => r.x0));
      return {
        ...region(
          {
            x0: Math.min(span.x0, ...wide.map((t) => t.x0 - pad)),
            x1: Math.max(span.x1, ...wide.map((t) => t.x1 + pad)),
          },
          top,
          bottom
        ),
        caption: {
          left,
          top: caption.top,
          width: caption.x1 - left,
          height: caption.bottom - caption.top,
        },
      };
    };

    if (place.kind === "algorithm") {
      // Rules above and below the title, and one at the end.
      const [title, ...others] = ruled.under.sort((a, b) => a.top - b.top);
      const last = others.find(
        (r) => r.x1 - r.x0 > (title.x1 - title.x0) * 0.95
      );
      const end = last?.bottom ?? head.top + viewport.height * 0.4;
      return show(head.top - gap, end + gap, []);
    }

    const up = [...drawings.over, ...ruled.over, ...text.over],
      down = [...drawings.under, ...ruled.under, ...text.under];
    // The PDF can say where the float starts.
    const top =
      anchor &&
      head.top - anchor.y > unit * 1.5 &&
      (anchor.y > above - unit * 3 ||
        (place.target.top &&
          !others.some((o) => o.top > anchor.y && o.top < head.top)))
        ? anchor.y
        : null;
    const startsWithCaption =
      place.target?.top && anchor && head.top - anchor.y <= unit * 1.5;
    let isBelow = !up.length || startsWithCaption;
    if (top === null && up.length && down.length && place.kind === "table") {
      // A table is on the side where its rules are closer to the caption.
      const nearest = {
        up: head.top - lowest(ruled.over),
        down: highest(ruled.under) - caption.bottom,
      };
      if (ruled.over.length || ruled.under.length)
        isBelow = nearest.down < nearest.up;
    }
    if (isBelow && down.length) {
      const things =
        place.kind === "table" && ruled.under.length
          ? beforeDrawing(ruled.under, drawings.under)
          : down;
      return show(head.top - gap, lowest(things) + gap, things);
    }
    if (top !== null) return show(top - gap, caption.bottom + gap, up);
    // Nothing is known about the figure, such as a video in the PDF.
    if (!up.length)
      return show(
        Math.max(above, head.top - viewport.height * 0.35),
        caption.bottom + gap,
        []
      );
    let things = up;
    if (place.kind === "table" && ruled.over.length)
      things = withoutHeaderRule(ruled.over, text.over);
    else if (drawings.over.length) things = drawings.over;
    // Labels above the drawing, line by line.
    const edge = Math.max(above, highest(things));
    let begin = edge;
    for (const row of text.over.sort((a, b) => b.top - a.top))
      if (row.bottom > begin - unit * 0.8 && row.top > edge - unit * 3)
        begin = Math.min(begin, row.top);
    return show(begin - gap, caption.bottom + gap, things);
  }

  // The line under the running head of a page has nothing between it and the
  // first rule of a table.
  function withoutHeaderRule(list, text) {
    const sorted = [...list].sort((a, b) => a.top - b.top);
    while (
      sorted.length > 2 &&
      sorted[1].top - sorted[0].bottom > unit * 1.2 &&
      !text.some(
        (r) => r.top > sorted[0].top - 1 && r.bottom < sorted[1].bottom + 1
      )
    )
      sorted.shift();
    return sorted;
  }

  // The rules of a table end before a figure that comes after it.
  function beforeDrawing(list, drawings) {
    const sorted = [...list].sort((a, b) => a.top - b.top);
    const next = drawings.filter(
      (d) => d.top > sorted[0].bottom && d.bottom - d.top > unit * 4
    );
    const end = next.length ? highest(next) : Infinity;
    return sorted.filter((r, i) => i < 2 || r.top < end);
  }

  function equationRegion() {
    // The anchor can be anywhere in the line; the number is at its right end.
    const number = rows
      .filter(
        (r) =>
          r.bottom > anchor.y - unit &&
          r.top < anchor.y + unit * 12 &&
          place.label &&
          r.text.endsWith(`(${place.label})`)
      )
      .sort((a, b) => a.top - b.top)[0];
    const x = number ? number.x1 - unit : anchor.x;
    return region(
      spanOf({ x0: x, x1: x + 1 }),
      anchor.y - unit * 2,
      Math.max((number?.bottom || 0) + unit * 2, anchor.y + unit * 6)
    );
  }

  // A theorem goes on to the next larger space.
  function textRegion() {
    const span = spanOf({ x0: anchor.x, x1: anchor.x + 1 });
    const text = rows
      .filter((r) => r.top > anchor.y - unit * 0.5 && overlap(r, span) > 0)
      .sort((a, b) => a.top - b.top);
    let bottom = text[0]?.bottom ?? anchor.y + unit * 6;
    for (const row of text) {
      if (row.top - bottom > unit * 0.7 || /^Proof\b/.test(row.text)) break;
      bottom = Math.max(bottom, row.bottom);
    }
    return region(
      span,
      anchor.y - unit * 0.5,
      Math.min(bottom + unit * 0.5, anchor.y + viewport.height * 0.4)
    );
  }
}
