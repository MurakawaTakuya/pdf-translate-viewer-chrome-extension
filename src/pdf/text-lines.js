// The lines of a page, made from the text items of PDF.js, and where they are.

// How far `to` starts from the end of `from`: along its baseline, and below it.
export function offset(from, to) {
  const [a, b, c, d, x, y] = from.transform;
  const dx = to.transform[4] - x,
    dy = to.transform[5] - y;
  return {
    along: (dx * a + dy * b) / (Math.hypot(a, b) || 1) - from.width,
    below: -(dx * c + dy * d) / (Math.hypot(c, d) || 1),
  };
}

// Lines as { text, parts: [{ item, start }] }, in the order of the PDF.
export function textLines(items) {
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

// The box around points of the PDF, in the coordinates of the viewport.
export function boundingBox(points, viewport) {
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

// The box of line.text[start, end).
export function segmentBox(line, start, end, viewport, measure) {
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
