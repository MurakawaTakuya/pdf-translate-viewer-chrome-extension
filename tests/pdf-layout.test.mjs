import test from "node:test";
import assert from "node:assert/strict";
import { extractBlocks } from "../src/pdf/pdf-layout.js";
import { excludeReferences } from "../src/pdf/translation-scope.js";

const item = (
  str,
  x,
  y,
  width = str.length * 4,
  font = "regular",
  size = 10
) => ({
  str,
  width,
  fontName: font,
  transform: [size, 0, 0, size, x, y],
});
async function extract(items) {
  return extractBlocks({
    vp: { width: 600, scale: 1, transform: [1, 0, 0, 1, 0, 0] },
    page: {
      getTextContent: async () => ({
        items,
        styles: { regular: {}, bold: {} },
      }),
      commonObjs: {
        has: () => true,
        get: (name) => ({
          name:
            {
              bold: "Times-Bold",
              math: "CMMI10",
              roman: "CMR10",
              boldmath: "CMMIB10",
            }[name] || "Times-Roman",
          ascent: 0.8,
          descent: -0.2,
        }),
      },
    },
  });
}

test("a regular body line saying References does not suppress the rest of the document", async () => {
  const blocks = await extract([
    item("References", 50, 100, 50),
    item(
      "are stored in an indexed collection for this experiment.",
      50,
      112,
      280
    ),
  ]);
  assert.equal(excludeReferences(blocks), false);
  assert.ok(
    blocks.find((b) => b.text.includes("indexed collection")).translate
  );
});

test("a regular bibliography heading followed by a numbered entry is recognized", async () => {
  for (const preceding of [
    [],
    [item("We present the experimental results.", 50, 88, 280)],
  ]) {
    const blocks = await extract([
      ...preceding,
      item("References", 50, 100, 50),
      item("[1] An original publication title and its authors.", 50, 124, 240),
    ]);
    const heading = blocks.find((b) => b.text === "References");
    assert.equal(heading?.kind, "heading");
    assert.equal(excludeReferences(blocks), true);
    assert.ok(
      blocks
        .filter((b) => b !== blocks[0] || !preceding.length)
        .every((b) => b.translate === false)
    );
    if (preceding.length) assert.equal(blocks[0].translate, true);
  }
});

test("all-capitals REFERENCES marks an unnumbered bibliography even in a regular font", async () => {
  const blocks = await extract([
    item("We present the final results.", 50, 88, 280),
    item("REFERENCES", 50, 100, 65),
    item("Author, Firstname. An original publication title.", 50, 124, 240),
    item("A DATASET DETAILS", 50, 160, 120),
    item("We describe the dataset in this appendix.", 50, 184, 250),
  ]);
  assert.equal(blocks.find((b) => b.text === "REFERENCES")?.kind, "heading");
  assert.equal(excludeReferences(blocks), false);
  assert.equal(blocks[0].translate, true);
  assert.ok(blocks.slice(1, 3).every((b) => !b.translate));
  assert.ok(blocks.slice(3).every((b) => b.translate));
});

test("mixed bold caption lead-in joins its continuation and keeps the full display rectangle", async () => {
  const blocks = await extract([
    item("Table 3. Transfer performance.", 50, 100, 160, "bold"),
    item("Linear-", 214, 100, 32),
    item("evaluation of the learned representations.", 50, 112, 210),
    item("Results on several downstream tasks.", 50, 124, 180),
  ]);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].kind, "caption");
  assert.match(blocks[0].text, /Linear-evaluation/);
  assert.match(blocks[0].text, /downstream tasks/);
  assert.equal(blocks[0].bottom - blocks[0].top, 34);
});

test("pure bold heading stays separate from the regular paragraph", async () => {
  const blocks = await extract([
    item("2. Background", 50, 100, 100, "bold"),
    item("Self-supervised learning studies representations.", 50, 112, 220),
    item("Its objective uses an unlabeled collection.", 50, 124, 210),
  ]);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].kind, "heading");
  assert.equal(blocks[1].lines.length, 2);
});

test("reading order ignores shuffled PDF drawing order and reads each column to the end", async () => {
  const fragments = [
    item("Left first line with words", 50, 100, 200),
    item("Left second line with words", 50, 112, 200),
    item("Right first line with words", 320, 100, 200),
    item("Right second line with words", 320, 112, 200),
  ];
  const blocks = await extract([
    fragments[3],
    fragments[0],
    fragments[2],
    fragments[1],
  ]);
  assert.equal(blocks.length, 2);
  assert.match(blocks[0].text, /^Left first.*Left second/);
  assert.match(blocks[1].text, /^Right first.*Right second/);
  assert.ok(blocks[0].x1 < blocks[1].x0);
});

test("full-width caption is read before the two columns below it", async () => {
  const blocks = await extract(
    [
      item(
        "Figure 2. This caption spans both columns of the paper.",
        50,
        80,
        470
      ),
      item("Left first line with words", 50, 120, 200),
      item("Right first line with words", 320, 120, 200),
      item("Left second line with words", 50, 132, 200),
      item("Right second line with words", 320, 132, 200),
    ].reverse()
  );
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].kind, "caption");
  assert.match(blocks[1].text, /^Left first.*Left second/);
  assert.match(blocks[2].text, /^Right first.*Right second/);
});

test("adjacent numbered captions are not merged and rotated marginal text is excluded", async () => {
  const rotated = {
    ...item("arXiv marginal text", 20, 100),
    transform: [0, 10, -10, 0, 20, 100],
  };
  const blocks = await extract([
    item("Figure 1. First caption with words.", 50, 100, 250),
    item("Figure 2. Second caption with words.", 50, 112, 250),
    rotated,
  ]);
  assert.equal(blocks.length, 2);
  assert.ok(blocks.every((b) => b.kind === "caption"));
});

test("inline bold lead-in stays with its paragraph, and a reference to a table is not a caption", async () => {
  const blocks = await extract([
    item("Transfer learning.", 50, 100, 80, "bold"),
    item("Table 3 shows our results on several tasks.", 142, 100, 190),
    item("We adapt the pretrained model with a linear probe.", 50, 112, 280),
  ]);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].kind, "paragraph");
  assert.match(blocks[0].text, /^Transfer learning. Table 3 shows/);
  assert.match(blocks[0].text, /linear probe/);
});

test("a TeX overprinted hat and base glyph remain one line and retain original glyph ranges", async () => {
  const blocks = await extract([
    item("The objective uses ", 50, 100, 240),
    item("h", 292, 100, 6, "math"),
    item("( ˆ", 300, 100, 10, "roman"),
    item("x", 304, 100, 7, "boldmath"),
    item(") and a complete sentence.", 312, 100, 190),
    item("The same paragraph continues on this line.", 50, 112, 450),
  ]);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].lines.length, 2);
  assert.match(blocks[0].text, /h ?\( ˆx\)/);
  for (const part of blocks[0].parts)
    assert.equal(blocks[0].text.slice(part.start, part.end), part.str);
  assert.equal(blocks[0].parts.find((part) => part.str === "x").fi.bold, true);
});

test("overlap without a mathematical accent is not merged into a single line", async () => {
  const blocks = await extract([
    item("Separate overlapping text", 50, 100, 200),
    item("Another text region", 100, 100, 200),
  ]);
  assert.equal(blocks.length, 2);
});

test("hat overlap stays narrow and keeps a separate column or differently aligned run out", async () => {
  for (const next of [
    item("ordinary prose", 304, 100, 80),
    item("manyvariables", 304, 100, 200, "math"),
    item("x", 304, 104, 7, "math"),
    item("x", 298, 100, 7, "math"),
  ]) {
    const blocks = await extract([
      item("Prefix ( ˆ", 50, 100, 260, "roman"),
      next,
    ]);
    assert.equal(blocks.length, 2);
  }
  const reversed = await extract([
    item("A math variable ", 50, 100, 240),
    item("x", 292, 100, 7, "math"),
    item("ˆ", 294, 100, 5, "roman"),
  ]);
  assert.equal(reversed.length, 1);
});

test("source offsets explicitly retain the trimmed glyph slice and ordinary line separators", async () => {
  const blocks = await extract([
    item("  Leading ", 50, 100, 100),
    item("word  ", 152, 100, 100),
    item("second line text  ", 50, 112, 200),
  ]);
  assert.equal(blocks.length, 1);
  for (const part of blocks[0].parts) {
    assert.equal(
      blocks[0].text.slice(part.start, part.end),
      part.str.slice(part.sourceStart, part.sourceEnd)
    );
    assert.ok(part.start >= 0 && part.end <= blocks[0].text.length);
  }
});

test("a detached overbar follows its mathematical base despite an intervening caption baseline in the other column", async () => {
  const blocks = await extract(
    [
      item("Parameters are learned through optimization,", 308, 250, 236),
      item("while the target encoder uses", 308, 262, 128),
      item(
        "Caption in the other column with words",
        50,
        268,
        236,
        "regular",
        9
      ),
      item("¯", 440.5, 272, 5, "roman"),
      item("parameters of the target encoder", 308, 274.6, 128),
      item("θ", 439.7, 274.6, 4.7, "math"),
      item("are updated by averaging.", 447, 274.6, 98),
    ].reverse()
  );
  const paragraph = blocks.find((b) => b.text.startsWith("Parameters"));
  assert.equal(paragraph.lines.length, 3);
  const formula = paragraph.mathSpans.find((span) => span.text.includes("θ"));
  assert.match(formula.text, /θ¯/);
  assert.ok(formula.top < 264.1);
  assert.ok(formula.x1 > 445.4);
  assert.equal(paragraph.parts.find((p) => p.str === "¯").base, 272);
  assert.equal(paragraph.mathUncertain, false);
  assert.equal(blocks.length, 2);
});

test("an accent with no unambiguous math base is kept and flagged instead of silently discarded", async () => {
  const blocks = await extract([
    item("A complete paragraph with an orphan ", 50, 100, 220),
    item("¯", 272, 100, 5, "roman"),
  ]);
  assert.equal(blocks.length, 1);
  assert.match(blocks[0].text, /¯/);
  assert.equal(blocks[0].mathUncertain, true);
});

test("isolated superscript math crops retain the enclosing prose baseline", async () => {
  const blocks = await extract([
    item("A learning rate of 3e", 50, 100, 160),
    item("−5", 211, 96.5, 8, "math", 7),
    item("is used for optimization.", 221, 100, 150),
  ]);
  const span = blocks[0].mathSpans.find((s) => s.text === "−5");
  assert.equal(span.base, 100);
  assert.equal(blocks[0].parts.find((p) => p.str === "−5").base, 96.5);
  assert.ok(span.bottom < span.base);
});

test("narrow column gaps keep each column's lines apart and read the left column first", async () => {
  // 段の間は13（文字の高さ10の1.3倍）。行をつなぐ基準（1.5倍）より狭く、
  // 左右の段の行が同じ高さに並ぶので、以前は1行につながっていた。
  const left = [],
    right = [];
  for (let i = 0; i < 6; i++) {
    left.push(
      item(`Left column line ${i} keeps going here`, 50, 120 + i * 12, 230)
    );
    right.push(
      item(`Right column line ${i} continues on`, 293, 120 + i * 12, 230)
    );
  }
  const blocks = await extract([
    item("A Title That Spans Both Columns Of The Page", 120, 80, 330),
    ...right,
    ...left,
    item("7", 284, 220, 5),
  ]);
  const body = blocks.filter((b) => /column line/.test(b.text));
  assert.equal(body.length, 2);
  assert.match(body[0].text, /^Left column line 0.*Left column line 5/);
  assert.doesNotMatch(body[0].text, /Right/);
  assert.match(body[1].text, /^Right column line 0.*Right column line 5/);
  assert.ok(blocks.indexOf(body[0]) < blocks.indexOf(body[1]));
  assert.equal(blocks[0].text, "A Title That Spans Both Columns Of The Page");
});

// 2段組の本文（左の段: x=50〜280、右の段: x=293〜、段の間は13）
function columns(y, rows = 8, { protrude } = {}) {
  const out = [];
  for (let i = 0; i < rows; i++) {
    const width = i === protrude ? 236 : 230;
    out.push(
      item(`Left column line ${i} keeps going here`, 50, y + i * 12, width)
    );
    out.push(item(`Right column line ${i} continues on`, 293, y + i * 12, 230));
  }
  return out;
}
const columnBlocks = (blocks) =>
  blocks.filter((b) => /column line/.test(b.text));
function assertTwoColumns(blocks) {
  const body = columnBlocks(blocks);
  assert.equal(body.length, 2);
  assert.match(
    body[0].text,
    /^Left column line 0.*Left column line 7 keeps going here$/
  );
  assert.match(
    body[1].text,
    /^Right column line 0.*Right column line 7 continues on$/
  );
  assert.ok(blocks.indexOf(body[0]) < blocks.indexOf(body[1]));
}

test("an author line above narrow columns is not split where the columns part", async () => {
  // 著者名の1つがたまたま左の段の行末の位置で終わり、次の名前が右の段の行頭から始まる
  const blocks = await extract([
    item("Jacob Devlin", 90, 60, 80),
    item("Ming-Wei Chang", 180, 60, 100),
    item("Kenton Lee", 293, 60, 60),
    item("Kristina Toutanova", 365, 60, 100),
    ...columns(120),
  ]);
  assert.ok(blocks.some((b) => /Chang Kenton Lee/.test(b.text)));
  assertTwoColumns(blocks);
});

test("a full-width abstract and a stray author name do not hide narrow columns below", async () => {
  const abstract = [];
  for (let i = 0; i < 12; i++)
    abstract.push(
      item(
        `Abstract line ${i} runs across the full width of the page`,
        50,
        100 + i * 12,
        473
      )
    );
  const blocks = await extract([
    item("First Author", 180, 70, 100),
    item("Second Author", 293, 70, 100),
    ...abstract,
    ...columns(260),
  ]);
  assertTwoColumns(blocks);
});

test("a left-column line reaching into a narrow column gap stays in its column", async () => {
  // 3行目だけが段の間に6はみ出す（右の段まで7）
  assertTwoColumns(await extract(columns(120, 8, { protrude: 2 })));
});

test("a single-column list of terms and definitions keeps each pair on one line", async () => {
  // 用語の長さはばらばら。定義（x=270から）に近い用語だけが、定義と1行につながる
  const widths = [190, 202, 181, 198, 176, 195];
  const rows = widths.flatMap((w, i) => [
    item(`term number ${i}`, 60, 200 + i * 12, w),
    item(
      `definition of term ${i} written out in words`,
      270,
      200 + i * 12,
      250
    ),
  ]);
  const blocks = await extract([
    item(
      "A body paragraph that spans the whole text width above the list.",
      50,
      150,
      480
    ),
    ...rows,
  ]);
  for (const i of [1, 3])
    assert.ok(
      blocks.some((b) =>
        b.lines.some((l) =>
          l.text.includes(`term number ${i} definition of term ${i}`)
        )
      ),
      `row ${i}`
    );
});
