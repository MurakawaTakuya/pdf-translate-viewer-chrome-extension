import test from "node:test";
import assert from "node:assert/strict";
import { textLines } from "../src/pdf/text-lines.js";
import {
  createReferences,
  destinationTarget,
  joinAccents,
} from "../src/pdf/reference-list.js";
import {
  citationGroups,
  citedText,
  entryName,
} from "../src/pdf/citation-marks.js";

const viewport = { convertToViewportPoint: (x, y) => [x, 800 - y] };
const item = (str, x, y, size = 9) => ({
  str,
  transform: [size, 0, 0, size, x, y],
  width: str.length * 5,
  height: size,
  hasEOL: true,
});
const page = (...items) => textLines(items.map((i) => item(...i)));
const link = (dest, x, y, width = 10) => ({
  subtype: "Link",
  dest,
  rect: [x, y, x + width, y + 9],
});

// Two columns, as in CVPR papers: 11 between lines, 12.5 between entries.
const numbered = () => [
  page(
    ["Methods [1, 3] map to [0, 1] and", 50, 700],
    ["[2–", 50, 689],
    ["4] as well", 50, 678]
  ),
  page(
    ["References", 50, 700, 12],
    ["[1] Omer Bar-Tal and Tali Dekel. Multi-", 54, 680],
    ["scale fusion of dif-", 70, 669],
    ["fusion paths. In ICML, 2023. 2,", 70, 658],
    ["5", 70, 647],
    ["[2] G¨ul Varol and Cordelia Schmid. Frozen in time. In", 54, 634.5],
    ["ICCV, 2021. 1", 70, 623.5],
    ["[3] Jonathan Ho, Ajay Jain, and Pieter Abbeel. Denoising", 308, 700],
    ["1184", 290, 30] // the page number, between two lines of an entry
  ),
  page(
    ["diffusion models. In NeurIPS, 2020.", 70, 700],
    ["[4] Ruslan Zhao. Motion. arXiv:2310.08465, 2023. 3", 54, 687],
    ["This appendix gives more details of the method.", 54, 640]
  ),
];

test("the entries of a bibliography are read over lines, columns and pages", () => {
  const { lists } = createReferences(numbered());
  assert.equal(lists.length, 1);
  assert.deepEqual(
    lists[0].entries.map((e) => [e.label, e.text]),
    [
      [
        "1",
        "Omer Bar-Tal and Tali Dekel. Multi-scale fusion of diffusion paths. In ICML, 2023.",
      ],
      ["2", "Gül Varol and Cordelia Schmid. Frozen in time. In ICCV, 2021."],
      [
        "3",
        "Jonathan Ho, Ajay Jain, and Pieter Abbeel. Denoising diffusion models. In NeurIPS, 2020.",
      ],
      ["4", "Ruslan Zhao. Motion. arXiv:2310.08465, 2023."], // not the appendix
    ]
  );
});

test("a destination leads to its entry, not to the line before it", () => {
  const references = createReferences(numbered());
  // hyperref points about one line above the entry: 634.5 + 11.
  assert.equal(references.at({ page: 1, x: 54, y: 645.5 }).label, "2");
  assert.equal(references.at({ page: 1, x: 308, y: 711 }).label, "3");
  assert.equal(references.at({ page: 1, x: null, y: 645.5 }).label, "2");
  assert.equal(references.at({ page: 0, x: 50, y: 711 }), null);
  assert.equal(references.at({ page: 9, x: 50, y: 711 }), null);
});

test("destinations of PDF.js give a page and a place", () => {
  const pageOf = (ref) => (ref.num === 7 ? 3 : undefined);
  const at = (...dest) => destinationTarget(dest, pageOf);
  assert.deepEqual(at({ num: 7 }, { name: "XYZ" }, 50, 600, null), {
    page: 3,
    x: 50,
    y: 600,
  });
  assert.deepEqual(at({ num: 7 }, { name: "FitH" }, 600), {
    page: 3,
    x: null,
    y: 600,
  });
  assert.equal(at({ num: 8 }, { name: "XYZ" }, 50, 600), null);
  assert.equal(at({ num: 7 }, { name: "Fit" }), null);
  assert.equal(destinationTarget(null, pageOf), null);
});

test("author-year entries are found through the destinations of the PDF", () => {
  const pages = [
    page(["as shown (Ravi et al., 2024; Ke et al.,", 50, 700]),
    page(
      ["References", 50, 700, 12],
      ["Lei Ke and Mingqiao Ye. Segment anything in high", 50, 680],
      ["quality. NeurIPS, 2023a.", 60, 669],
      ["Nikhila Ravi and Valentin Gabeur. Sam 2. 2024.", 50, 652]
    ),
  ];
  const targets = [
    { page: 1, x: 48, y: 691 },
    { page: 1, x: 48, y: 663 },
  ];
  const references = createReferences(pages, targets);
  assert.deepEqual(
    references.lists[0].entries.map((e) => e.text),
    [
      "Lei Ke and Mingqiao Ye. Segment anything in high quality. NeurIPS, 2023a.",
      "Nikhila Ravi and Valentin Gabeur. Sam 2. 2024.",
    ]
  );
  const [ke, ravi] = references.lists[0].entries;
  assert.deepEqual(entryName(ke), { name: "Ke", year: "2023a" });
  assert.deepEqual(entryName(ravi), { name: "Ravi", year: "2024" });
  for (const [text, name] of [
    ["J. Edward Hu, Yelong Shen. Lora. 2021.", "Hu"],
    ["Diederik P. Kingma and Jimmy Ba. Adam. 2015.", "Kingma"],
    ["Alain, G. and Bengio, Y. Probes. 2017.", "Alain"],
    ["H.-Y. Lee. A title. 2020.", "Lee"],
    ["Xu J, Li K. A title. 2020.", "Xu"],
    ["OpenAI. Gpt-4 technical report, 2023.", "OpenAI"],
  ])
    assert.equal(entryName({ text }).name, name);
  // The name and the year are links of their own; one citation follows another.
  const groups = citationGroups({
    lines: pages[0],
    annotations: [
      link("ravi", 100, 700, 55),
      link("ravi", 160, 700, 20),
      link("ke", 188, 700, 40),
      link("ke", 50, 689, 25),
      link("section", 50, 300),
    ],
    references,
    entryOf: (dest) => ({ ravi, ke })[dest] ?? null,
    page: 0,
    viewport,
  });
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].entries, [ravi, ke]);
  assert.deepEqual(
    groups[0].marks.map((m) => [m.index, m.boxes.length]),
    [
      [0, 2],
      [1, 2],
    ]
  );
  const parts = citedText(
    "Raviら（2024）とKe et al. (2023a)、Keyes 2023a",
    groups
  );
  assert.deepEqual(
    parts.map((p) => [p.text, p.index]),
    [
      ["Raviら（2024", 0],
      ["）と", undefined],
      ["Ke et al. (2023a", 1],
      [")、Keyes 2023a", undefined],
    ]
  );
});

test("numbers in brackets are citations, with ranges and over lines, but intervals are not", () => {
  const pages = numbered();
  const references = createReferences(pages);
  const groups = citationGroups({
    lines: pages[0],
    annotations: [],
    references,
    entryOf: () => null,
    page: 0,
    viewport,
  });
  assert.deepEqual(
    groups.map((g) => g.entries.map((e) => e.label).join()),
    ["1,3", "2,3,4"]
  );
  const [pair, range] = groups;
  assert.deepEqual(
    pair.marks.map((m) => [m.index, m.boxes[0].left]),
    [
      [0, 50 + 9 * 5],
      [1, 50 + 12 * 5],
    ]
  );
  // The dash stands for the numbers inside the range.
  assert.deepEqual(
    range.marks.map((m) => m.index),
    [0, 1, 2]
  );
});

test("where the PDF links its citations, brackets without a link are left alone", () => {
  const pages = [
    page(["Ours [3] is in [1, 2] for", 50, 700]),
    ...numbered().slice(1),
  ];
  const references = createReferences(pages);
  const entry = references.numbered("3", 0);
  const groups = citationGroups({
    lines: pages[0],
    annotations: [link("cite.ho", 81, 699, 6)],
    references,
    entryOf: () => entry,
    page: 0,
    viewport,
  });
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].entries, [entry]);
  // The box is the one of the link, not an estimate from the text.
  assert.deepEqual(groups[0].marks, [
    { index: 0, boxes: [{ left: 81, top: 92, width: 6, height: 9 }] },
  ]);
});

test("the labels inside the bibliography are not citations", () => {
  const pages = numbered();
  const references = createReferences(pages);
  const groups = citationGroups({
    lines: pages[1],
    annotations: [],
    references,
    entryOf: () => null,
    page: 1,
    viewport,
  });
  assert.deepEqual(groups, []);
});

test("a translation opens the numbers that its page cites", () => {
  const entries = ["8", "29", "30", "31"].map((label) => ({ label, text: "" }));
  const groups = [{ entries, marks: [] }];
  const parts = citedText("手法[8, 29–31]は[0, 1]と[5]を使う", groups);
  assert.deepEqual(
    parts.map((p) => p.text),
    ["手法[", "8", ", ", "29", "–", "31", "]は[0, 1]と[5]を使う"]
  );
  assert.deepEqual(
    parts.filter((p) => p.group).map((p) => p.group.entries[p.index].label),
    ["8", "29", "30", "31"]
  );
  assert.deepEqual(citedText("[8]", []), [{ text: "[8]" }]);
  // The browser's translator may turn the commas into Japanese ones.
  const japanese = citedText("編集方法[8、29、31]は、[0、1]", groups);
  assert.deepEqual(
    japanese.map((p) => p.text),
    ["編集方法[", "8", "、", "29", "、", "31", "]は、[0、1]"]
  );
  assert.equal(japanese[1].group.entries.length, 3); // one popup for all three
});

test("a paper and its supplement keep their own bibliographies", () => {
  const list = (word) =>
    page(
      ["References", 50, 700, 12],
      ...[1, 2, 3].map((n) => [
        `[${n}] A. ${word} ${n}. 2020.`,
        50,
        700 - n * 20,
      ])
    );
  const references = createReferences([
    page(["text [1]", 50, 700]),
    list("Main"),
    page(["more [1]", 50, 700]),
    list("Supplement"),
  ]);
  assert.match(references.numbered("1", 0).text, /Main/);
  assert.match(references.numbered("1", 2).text, /Supplement/);
  assert.equal(references.numbered("9", 0), null);
});

test("accents that older fonts print on their own are joined", () => {
  for (const [printed, name] of [
    ["Zal´an", "Zalán"],
    ["Manuel L ´opez", "Manuel López"],
    ["Rota Bul `o", "Rota Bulò"],
    ["G¨ul", "Gül"],
    ["´Etienne", "Étienne"],
    ["i¸cek", "içek"],
    ["Franc¸ois", "François"],
  ])
    assert.equal(joinAccents(printed), name);
});
