import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  annotationLinks,
  createLinkLayer,
  linkedText,
  pageLinks,
  paperLinks,
  printedLinks,
  safeUrl,
} from "../src/viewer/links.js";

// A page 800 high: PDF coordinates grow upwards, the viewer's downwards.
const viewport = { convertToViewportPoint: (x, y) => [x, 800 - y] };
const item = (str, x, y, { eol = false, font = "body", size = 10 } = {}) => ({
  str,
  transform: [size, 0, 0, size, x, y],
  width: str.length * 5,
  height: size,
  fontName: font,
  hasEOL: eol,
});
const printedUrls = (items) =>
  printedLinks(items, viewport).map((link) => link.url);

test("only web and mail addresses become links", () => {
  assert.equal(safeUrl("https://a.org/x"), "https://a.org/x");
  assert.equal(safeUrl("mailto:a@b.org"), "mailto:a@b.org");
  // Seen in an arXiv paper: an annotation without a scheme.
  assert.equal(safeUrl("ditflow.github.io"), "https://ditflow.github.io/");
  for (const bad of [
    "javascript:alert(1)",
    "file:///etc/passwd",
    "chrome://settings",
    "data:text/html,x",
    "supplement.pdf",
    "https://www",
    "../x",
    "",
    undefined,
  ])
    assert.equal(safeUrl(bad), null, String(bad));
});

test("annotations give one box per line and ignore links inside the document", () => {
  const links = annotationLinks(
    [
      { subtype: "Link", url: "https://a.org/", rect: [100, 700, 200, 710] },
      { subtype: "Link", dest: "cite.x", rect: [0, 0, 10, 10] },
      { subtype: "Text", url: "https://b.org/", rect: [0, 0, 10, 10] },
      {
        subtype: "Link",
        url: "https://c.org/",
        rect: [50, 600, 300, 622],
        quadPoints: [
          200, 622, 300, 622, 200, 612, 300, 612, 50, 610, 90, 610, 50, 600, 90,
          600,
        ],
      },
    ],
    viewport
  );
  assert.deepEqual(links, [
    {
      url: "https://a.org/",
      boxes: [{ left: 100, top: 90, width: 100, height: 10 }],
    },
    {
      url: "https://c.org/",
      boxes: [
        { left: 200, top: 178, width: 100, height: 10 },
        { left: 50, top: 190, width: 40, height: 10 },
      ],
    },
  ]);
});

test("the annotations of a URL broken over lines become one link", () => {
  const link = (url, rect) => ({ subtype: "Link", url, rect });
  const boxes = (...annotations) =>
    annotationLinks(annotations, viewport).map((l) => l.boxes.length);
  const first = link("https://a.org/b-c", [200, 700, 300, 710]);
  assert.deepEqual(
    boxes(first, link("https://a.org/b-c", [50, 688, 90, 698])),
    [2]
  );
  // Another URL on the next line, and the same URL elsewhere on the page.
  assert.deepEqual(
    boxes(first, link("https://a.org/d", [50, 688, 90, 698])),
    [1, 1]
  );
  assert.deepEqual(
    boxes(first, link("https://a.org/b-c", [50, 300, 90, 310])),
    [1, 1]
  );
});

test("a URL printed in a sentence is found without its punctuation, at its place", () => {
  const [link] = printedLinks(
    [item("Code (see https://a.org/b_(c)).", 100, 700)],
    viewport
  );
  assert.equal(link.url, "https://a.org/b_(c)");
  assert.equal(link.boxes.length, 1);
  assert.equal(link.boxes[0].left, 150);
  assert.equal(link.boxes[0].width, "https://a.org/b_(c)".length * 5);
  assert.deepEqual(printedUrls([item("www.robots.ox.ac.uk/∼vgg/.", 0, 700)]), [
    "https://www.robots.ox.ac.uk/~vgg/",
  ]);
});

test("a URL broken over lines is joined and every line is clickable", () => {
  const [link] = printedLinks(
    [
      item("https://www.di.ens.fr/", 200, 700, { eol: true }),
      item("willow/research/howto100m/, 2019. 1, 8", 50, 689),
    ],
    viewport
  );
  assert.deepEqual(
    link.boxes.map((box) => [box.left, box.width]),
    [
      [200, 110],
      [50, 130],
    ]
  );
  assert.equal(link.url, "https://www.di.ens.fr/willow/research/howto100m/");
  // The last piece is a plain word, but alone on its line and in the URL's font.
  assert.deepEqual(
    printedUrls([
      item("https://a.org/", 50, 700, { eol: true, font: "tt" }),
      item("retrieval", 50, 690, { font: "tt" }),
    ]),
    ["https://a.org/retrieval"]
  );
});

test("the following words are not taken for the rest of the URL", () => {
  for (const next of ["and we use it", "2019. In CVPR", "https://b.org/"])
    assert.equal(
      printedUrls([
        item("https://a.org/", 50, 700, { eol: true }),
        item(next, 50, 690),
      ])[0],
      "https://a.org/",
      next
    );
  // A heading in another font, and text far below.
  assert.deepEqual(
    printedUrls([
      item("https://a.org/", 50, 700, { eol: true, font: "tt" }),
      item("Introduction", 50, 685, { font: "bold" }),
    ]),
    ["https://a.org/"]
  );
  assert.deepEqual(
    printedUrls([
      item("https://a.org/", 50, 700, { eol: true }),
      item("b/c", 50, 300),
    ]),
    ["https://a.org/"]
  );
});

test("text of a figure or another column is not glued to a URL without a line end", () => {
  // Follow-Your-Canvas and HowTo100M: PDF.js gives no hasEOL at these jumps.
  assert.deepEqual(
    printedUrls([
      item("https://a.github.io/", 163, 577),
      item("1152", 217, 211),
    ]),
    ["https://a.github.io/"]
  );
  assert.deepEqual(
    printedUrls([
      item("https://a.org/x", 50, 81),
      item("# of videos", 333, 595),
    ]),
    ["https://a.org/x"]
  );
});

test("a printed URL is added only where the PDF has no link of its own", () => {
  const items = [
    item("https://a.org/", 50, 700, { eol: true }),
    item("b/c", 50, 690, { eol: true }),
    item("https://d.org/", 50, 600),
  ];
  const own = {
    subtype: "Link",
    url: "https://a.org/b/c",
    rect: [50, 697, 120, 710],
  };
  assert.deepEqual(
    pageLinks([own], items, viewport).map((l) => l.url),
    ["https://a.org/b/c", "https://d.org/"]
  );
  // A link to a place in the PDF does not hide the URL printed there.
  assert.equal(
    pageLinks([{ ...own, url: undefined, dest: "x" }], items, viewport)[0].boxes
      .length,
    2
  );
});

test("URLs in a translation become links next to Japanese text", () => {
  assert.deepEqual(linkedText("コードはhttps://a.org/bで公開。"), [
    { text: "コードは" },
    { text: "https://a.org/b", url: "https://a.org/b" },
    { text: "で公開。" },
  ]);
  assert.deepEqual(linkedText("例えばe.g. 3.14やfoo.barは"), [
    { text: "例えばe.g. 3.14やfoo.barは" },
  ]);
  assert.deepEqual(linkedText(""), []);
});

test("a translation takes the full address from the links of the page", () => {
  const links = [
    { url: "https://ditflow.github.io/" },
    { url: "https://a.org/site/lsmdc-2016/retrieval" },
  ];
  const url = (text) => linkedText(text, links).find((p) => p.url)?.url;
  assert.equal(url("詳細はditflow.github.ioを参照"), links[0].url);
  assert.equal(url("https://a.org/site/ lsmdc-2016/retrieval"), links[1].url);
  assert.equal(url("https://a.org/other"), "https://a.org/other");
  assert.equal(url("https://"), undefined);
});

test("links open in a new tab, above the original and below the translations", async () => {
  const document = {
    createElement: (tag) => ({
      tag,
      style: {},
      children: [],
      setAttribute(key, value) {
        this[key] = value;
      },
      append(child) {
        this.children.push(child);
      },
    }),
  };
  const layer = createLinkLayer(document, [
    {
      url: "https://a.org/",
      boxes: [
        { left: 1, top: 2, width: 3, height: 4 },
        { left: 5, top: 6, width: 7, height: 8 },
      ],
    },
  ]);
  assert.equal(layer.children.length, 1);
  const [a] = layer.children;
  assert.equal(a.href, "https://a.org/");
  assert.equal(a.target, "_blank");
  assert.equal(a.rel, "noopener noreferrer");
  assert.equal(a["aria-label"], "https://a.org/");
  assert.deepEqual(
    a.children.map((line) => line.style),
    [
      { left: "1px", top: "2px", width: "3px", height: "4px" },
      { left: "5px", top: "6px", width: "7px", height: "8px" },
    ]
  );
  // Blocks that show the original sit below the links; hidden text is not clickable.
  const css = await readFile(
    new URL("../src/viewer/viewer.css", import.meta.url),
    "utf8"
  );
  assert.match(
    css,
    /\.blk:is\(\.off, \.pending, \.untranslated\):not\(\.issue\) \{\s*z-index: -1;/
  );
  assert.match(css, /\.blk\.off a \{\s*visibility: hidden;/);
  // Hovering one line of a link highlights the others.
  assert.match(css, /\.link-layer a:hover span \{\s*background:/);
});

test("the sites that papers name without https:// become links", () => {
  const eol = { eol: true };
  assert.deepEqual(
    printedUrls([
      item(
        "Code: github.com/a/b. Page (x-y.github.io) and me@github.com/x",
        50,
        700,
        eol
      ),
      item("github.com alone, see video-motion-", 50, 688, eol),
      item("customization.github.io for more", 50, 676, eol), // half a name
    ]),
    ["https://github.com/a/b", "https://x-y.github.io/"]
  );
});

test("the numbers of papers lead to their pages, also when broken over lines", () => {
  const eol = { eol: true };
  const links = paperLinks(
    [
      item("[1] A. arXiv preprint arXiv:2310.08465v2, 2023.", 50, 700, eol),
      item("[2] B. CoRR, abs/1810.04805, 2018. arXiv:2301.", 50, 688, eol),
      item("08243. C. arXiv:hep-th/9901001, arXiv:0706.1234", 50, 676, eol),
      item("[3] D. doi:10.1109/CVPR.2016.90.", 50, 664, eol),
      item("[4] E. 10.18653/v1/2020.conll-1.", 50, 652, eol),
      item("29 and 10.48550/arXiv. 2301 arXiv:2313.08465", 50, 640, eol),
      item("arXiv:1706.0376 https://arxiv.org/abs/2301.08243", 50, 628, eol),
    ],
    viewport
  );
  assert.deepEqual(
    links.map((link) => link.url.replace("https://", "")),
    [
      "arxiv.org/abs/2310.08465",
      "arxiv.org/abs/1810.04805",
      "arxiv.org/abs/2301.08243",
      "arxiv.org/abs/hep-th/9901001",
      "arxiv.org/abs/0706.1234",
      "doi.org/10.1109/CVPR.2016.90",
    ]
  );
  assert.equal(links[2].boxes.length, 2);
  const urls = (...texts) =>
    paperLinks(
      texts.map((text, i) => item(text, 50, 700 - 12 * i, eol)),
      viewport
    ).map((link) => link.url.replace("https://", ""));
  assert.deepEqual(urls("doi: 10.1109/CVPR.2016.90. URL https://a.org"), [
    "doi.org/10.1109/CVPR.2016.90",
  ]);
  assert.deepEqual(urls("doi:10.1145/3292500.3330701. 2, 5"), [
    "doi.org/10.1145/3292500.3330701",
  ]);
  assert.deepEqual(urls("doi:10.1109/CVPR.2016. 90"), []); // broken by a space
  // The next entry is no fifth digit.
  assert.deepEqual(urls("[4] K. arXiv:1412.6980", "5. Smith"), [
    "arxiv.org/abs/1412.6980",
  ]);
  // A link that the PDF has at the same place wins.
  const own = {
    subtype: "Link",
    url: "https://a.org/",
    rect: [50, 698, 290, 710],
  };
  const items = [item("[1] A. arXiv preprint arXiv:2310.08465", 50, 700)];
  assert.deepEqual(
    pageLinks([own], items, viewport).map((link) => link.url),
    ["https://a.org/"]
  );
});
