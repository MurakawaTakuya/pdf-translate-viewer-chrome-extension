import test from "node:test";
import assert from "node:assert/strict";
import { textLines } from "../src/pdf/text-lines.js";
import {
  findCaptions,
  pagePlaces,
  placedText,
  placeMark,
} from "../src/pdf/places.js";
import { placeRegion } from "../src/pdf/place-region.js";

const viewport = {
  width: 600,
  height: 800,
  scale: 1,
  convertToViewportPoint: (x, y) => [x, 800 - y],
};
// Every character is 5 wide, as in the measure that the places use.
const item = (str, x, y, size = 10) => ({
  str,
  transform: [size, 0, 0, size, x, y],
  width: str.length * 5,
  height: size,
  hasEOL: true,
});
const page = (...items) => textLines(items.map((i) => item(...i)));
const link = (dest, x, y, width = 5) => ({
  subtype: "Link",
  dest,
  rect: [x, y - 2, x + width, y + 8],
});
const PROSE = "the model is trained on many long videos here";
const prose = (x, y, lines) =>
  Array.from({ length: lines }, (_, i) => [PROSE, x, y - i * 12]);

const paper = () => [
  page(
    ["As Figure 2 and Fig. 1 show, see Sec. 3.1, Eq. (4) and", 50, 700],
    ["Table 2 shows that (see Theorem 2.4) Figs. 1, 2 differ", 50, 688],
    ["Figure 9 of another paper", 50, 676],
    ["and Figure 1b, but not Figure 12", 50, 664]
  ),
  page(
    ["Figure 1: The first of two", 50, 600, 9],
    ["Figure 2: The second one", 320, 600, 9],
    ["3.1 Training", 50, 560],
    ["Table 2. Results on all", 50, 400, 9],
    ["Theorem 2.3 Something.", 50, 300]
  ),
  page(["Theorem 2.4 (Main) Let it be.", 50, 760], ["Proof.", 50, 700]),
];
const DESTINATIONS = {
  "figure.caption.1": { page: 1, x: 50, y: 750 },
  "figure.caption.2": { page: 1, x: 50, y: 750 },
  "subsection.3.1": { page: 1, x: 50, y: 575 },
  "equation.4": { page: 1, x: 100, y: 500 },
  "theorem.2.4": { page: 1, x: 50, y: 80 },
  "cite.hu": { page: 2, x: 50, y: 300 },
  "page.2": { page: 1, x: 50, y: 800 },
  "Hfootnote.1": { page: 0, x: 50, y: 60 },
};
const places = (annotations, pages = paper(), index = 0) =>
  pagePlaces({
    pages,
    annotations,
    captions: findCaptions(pages),
    targetOf: (dest) => (typeof dest === "string" ? DESTINATIONS[dest] : dest),
    page: index,
    viewport,
  });

test("captions are told from sentences that start a line with a figure", () => {
  const pages = [
    page(
      ["Figure 1: Overview", 50, 700],
      ["as we can see in", 50, 600],
      ["Table 3 shows the results of", 50, 588],
      ["Table 3 The results follow", 50, 576],
      ["Table 3 Results on ImageNet", 50, 400],
      ["TABLE IV", 50, 300],
      ["Algorithm A 12.1 4.5", 50, 200]
    ),
  ];
  assert.deepEqual(
    findCaptions(pages).map((c) => [c.kind, c.label, c.line.text.slice(-8)]),
    [
      ["figure", "1", "Overview"],
      ["table", "3", "ImageNet"],
      ["table", "IV", "TABLE IV"],
    ]
  );
});

test("links lead to what their printed number says, also for figures side by side", () => {
  const found = places([
    link("figure.caption.1", 100, 700), // the 2 of Figure 2
    link("subsection.3.1", 245, 700, 15),
    link("equation.4", 285, 700),
  ]);
  const of = (kind) => found.find((p) => p.kind === kind && p.target);
  assert.equal(of("figure").label, "2");
  assert.equal(of("figure").caption.line.text, "Figure 2: The second one");
  assert.equal(of("figure").target.top, true);
  // The word is a part of the link, not only its number.
  assert.deepEqual(of("figure").boxes[0].left, 65);
  assert.equal(of("section").label, "3.1");
  assert.equal(of("equation").label, "4");
});

test("figures and tables that the PDF does not link are found by their number", () => {
  const found = places([]);
  assert.deepEqual(
    found.map((p) => [p.text, p.caption.page]),
    [
      ["Figure 2", 1],
      ["Fig. 1", 1],
      ["Table 2", 1],
      ["Figs. 1", 1],
      ["Figure 1b", 1],
    ]
  );
  assert.deepEqual(places([], paper(), 1), []); // no caption leads to itself
});

test("citations, footnotes and the way back from the bibliography are left out", () => {
  const all = ["cite.hu", "page.2", "Hfootnote.1"];
  const before = places([]).length;
  assert.equal(places(all.map((d) => link(d, 400, 676))).length, before);
  // A link without a name needs a number that has a caption on its page.
  const unnamed = { page: 1, x: 50, y: 750 };
  assert.equal(places([link(unnamed, 400, 676)]).length, before);
});

test("a destination at the end of a page belongs to what starts on the next one", () => {
  const [place] = places([link("theorem.2.4", 200, 688, 15)]).filter(
    (p) => p.kind === "theorem"
  );
  assert.equal(place.label, "2.4");
  assert.equal(place.target.page, 2);
});

test("a translation is linked by kind and number", () => {
  const known = [
    { kind: "figure", label: "3" },
    { kind: "table", label: "2" },
    { kind: "equation", label: "4" },
    { kind: "section", label: "3.2" },
    { kind: "section", label: "A" },
    { kind: "theorem", label: "2.4", text: "Theorem 2.4" },
  ];
  const linked = (text, options) =>
    placedText(text, known, options)
      .filter((p) => p.place)
      .map((p) => p.text);
  assert.deepEqual(
    linked(
      "図3と表 2、（図3）、式(4)、第3.2節、3.2節、付録A、定理2.4、Fig. 3a"
    ),
    [
      "図3",
      "表 2",
      "図3",
      "式(4)",
      "第3.2節",
      "3.2節",
      "付録A",
      "定理2.4",
      "Fig. 3a",
    ]
  );
  assert.deepEqual(linked("図30、代表2、図3.1、表5、3.2倍"), []);
  assert.deepEqual(linked("図3. 全体像。図3は…", { caption: true }), ["図3"]);
  // Words that only look like a reference.
  const first = [
    { kind: "section", label: "1" },
    { kind: "section", label: "2" },
    { kind: "equation", label: "1" },
  ];
  const marked = (text) =>
    placedText(text, first)
      .filter((p) => p.place)
      .map((p) => p.text);
  assert.deepEqual(
    marked(
      "第2段階では、第1に、第2著者が、第1四半期に、第2項の提案方式1、形式 1、公式1を"
    ),
    []
  );
  assert.deepEqual(marked("第2節、第 1 章、2節、数式1、上式(1)、式1"), [
    "第2節",
    "第 1 章",
    "2節",
    "数式1",
    "上式(1)",
    "式1",
  ]);
  const text = "結果は図3のとおり";
  assert.equal(
    placedText(text, known)
      .map((p) => p.text)
      .join(""),
    text
  );
});

const region = (pages, place, geometry) => {
  const r = placeRegion(place, { pages, page: 0, viewport, geometry });
  return { top: r.top, bottom: r.top + r.height, left: r.left, width: r.width };
};
const drawing = (x0, top, x1, bottom) => ({ x0, top, x1, bottom });

test("a figure is shown from its drawing to the end of its caption, without the text around", () => {
  const pages = [
    page(
      ...prose(50, 760, 9),
      ["Figure 1: What the method does in", 50, 440, 9],
      ["two steps.", 50, 430, 9],
      ...prose(50, 400, 10),
      ...prose(320, 760, 30)
    ),
  ];
  const [caption] = findCaptions(pages);
  const whole = drawing(0, 0, 600, 800); // a mark over the page
  const r = region(
    pages,
    { kind: "figure", label: "1", caption },
    { graphics: [whole, drawing(60, 150, 260, 340)], rules: [] }
  );
  assert.ok(r.top > 136 && r.top < 150, `top ${r.top}`);
  assert.ok(r.bottom > 370 && r.bottom < 392, `bottom ${r.bottom}`);
  assert.ok(r.left + r.width < 320, "only its column");
  // Both lines of the caption are marked after a jump, and nothing else.
  const { caption: marked } = placeRegion(
    { kind: "figure", label: "1", caption },
    { pages, page: 0, viewport, geometry: { graphics: [], rules: [] } }
  );
  assert.ok(marked.top > 345 && marked.top < 356, `marked ${marked.top}`);
  const end = marked.top + marked.height;
  assert.ok(end > 370 && end < 385, `marked to ${end}`);
});

test("a table ends at its last rule, before a figure that follows", () => {
  const pages = [
    page(
      ...prose(50, 780, 9),
      ["Table 1. Results.", 50, 640, 9],
      ["A 1.0 2.0", 60, 610],
      ["B 3.0 4.0", 60, 598],
      ["Figure 2. Another thing.", 50, 300, 9],
      ...prose(320, 780, 30)
    ),
  ];
  const caption = findCaptions(pages).find((c) => c.kind === "table");
  const rules = [178, 192, 208].map((y) => drawing(50, y, 270, y));
  const r = region(
    pages,
    { kind: "table", label: "1", caption },
    { graphics: [drawing(50, 230, 270, 480)], rules }
  );
  assert.ok(r.top > 140 && r.top < 155, `top ${r.top}`);
  assert.ok(r.bottom >= 208 && r.bottom < 225, `bottom ${r.bottom}`);
});

test("an equation is shown with the lines around it in its column", () => {
  const pages = [
    page(
      ...prose(50, 760, 12),
      ["a = b + c (4)", 210, 590],
      ...prose(50, 560, 12),
      ...prose(320, 760, 30)
    ),
  ];
  const target = { page: 0, x: 120, y: 604 };
  const r = region(pages, { kind: "equation", label: "4", target });
  assert.ok(r.top < 200 && r.bottom > 215 && r.bottom < 290);
  assert.ok(r.left + r.width < 320);
});

test("a jump marks the heading, not the lines beside or above it", () => {
  const bold = (str, x, y, size = 12) => ({
    ...item(str, x, y, size),
    fontName: "bold",
  });
  const body = (str, x, y) => ({ ...item(str, x, y), fontName: "body" });
  const pages = [
    textLines([
      body("the end of the section before", 50, 712),
      bold("3.1. Training with a long", 50, 690),
      bold("title", 50, 676),
      body("We train the model on many videos", 50, 660),
      body("text of the other column at this height", 320, 704),
      bold("4", 320, 600),
      bold("Experiments", 345, 600),
      bold("4.1 Setup.", 320, 560, 10),
      body("x = y + z (5)", 320, 500),
      body("Theorem 2.4 (Main) Let it be so.", 320, 400),
    ]),
  ];
  // The body goes on in the line of this heading.
  const runIn = pages[0].find((line) => line.text.startsWith("4.1"));
  const rest = body(" The data has 100 videos of many things.", 370, 560);
  runIn.parts.push({ item: rest, start: runIn.text.length });
  runIn.text += rest.str;
  const marked = (kind, label, x, y) =>
    placeMark({ kind, label, target: { page: 0, x, y } }, pages).map(
      ({ line, from, to }) => line.text.slice(from, to)
    );
  assert.deepEqual(marked("section", "3.1", 50, 706), [
    "3.1. Training with a long",
    "title",
  ]);
  assert.deepEqual(marked("section", "4", 320, 616), ["4", "Experiments"]);
  assert.deepEqual(marked("section", "4.1", 320, 574), ["4.1 Setup."]);
  assert.deepEqual(marked("equation", "5", 400, 516), ["(5)"]);
  assert.deepEqual(marked("theorem", "2.4", 320, 414), ["Theorem 2.4"]);
  // Rather nothing than the wrong line.
  assert.deepEqual(marked("equation", "6", 400, 516), []);
  // A paragraph without a number.
  assert.deepEqual(marked("section", "", 50, 706), [
    "3.1. Training with a long",
  ]);
});

test("a lemma and a theorem with the same number are told apart in a translation", () => {
  const lemma = { kind: "theorem", label: "1", text: "Lemma 1" },
    theorem = { kind: "theorem", label: "1", text: "Thm. 1" };
  const places = (text) =>
    placedText(text, [lemma, theorem])
      .filter((p) => p.place)
      .map((p) => [p.text, p.place.text]);
  assert.deepEqual(places("補題1と定理1、Theorem 1、仮定1、例1、比例1"), [
    ["補題1", "Lemma 1"],
    ["定理1", "Thm. 1"],
    ["Theorem 1", "Thm. 1"],
  ]);
});

test("a figure whose caption cannot be read, or on a turned page, shows all of the page", () => {
  const pages = [
    page(["Figure 1: Overview", 50, 440, 9], ...prose(50, 400, 10)),
  ];
  const whole = { left: 0, top: 0, width: 600, height: 800 };
  const target = { page: 0, x: 50, y: 700 };
  const at = { pages, page: 0, geometry: { graphics: [], rules: [] } };
  const figure = { kind: "figure", label: "2", target };
  assert.deepEqual(placeRegion(figure, { ...at, viewport }), whole);
  assert.deepEqual(placeMark(figure, pages), []);
  const [caption] = findCaptions(pages);
  assert.deepEqual(
    placeRegion(
      { kind: "figure", label: "1", caption },
      { ...at, viewport: { ...viewport, rotation: 90 } }
    ),
    whole
  );
});
