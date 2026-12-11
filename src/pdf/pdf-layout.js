import * as pdfjsLib from "../lib/pdf.min.mjs";
import { sourceMathSpans } from "./math-spans.js";
import { footnoteMarks } from "./footnote-marks.js";
import { isReferenceHeading } from "./translation-scope.js";
import { drawingGeometry, excludeFigureText } from "./figure-regions.js";

const allCaps = (text) => text === text.toUpperCase() && /[A-Z]/.test(text);
const capsSection = (text) =>
  allCaps(text) &&
  /^(?:[A-Z](?:\.\d+)*[.]?|\d+(?:\.\d+)*[.)]?)\s+[A-Z]/.test(text);

function fontInfo(page, styles, fontName) {
  let f = null;
  try {
    if (page.commonObjs.has(fontName)) f = page.commonObjs.get(fontName);
  } catch {
    /* Optional metadata/parsing can be unavailable; keep the existing fallback. */
  }
  const name = f?.name || "";
  const family = styles[fontName]?.fontFamily || "";
  const clamp = (v, lo, hi, d) =>
    Number.isFinite(v) && v >= lo && v <= hi ? v : d;
  return {
    bold:
      !!(f?.bold || f?.black) ||
      /bold|black|heavy|semibold|demi|medi|CMBX|CMMIB|-B$/i.test(name),
    sans:
      family === "sans-serif" ||
      /sans|helvet|arial|gothic|verdana|calibri/i.test(name),
    math: /CMMI|CMSY|CMEX|MSAM|MSBM|STIX.*Math|MathItalic|MathSymbols/i.test(
      name
    ),
    mathRoman: /CMR\d|CMSS\d|CMBX\d/i.test(name),
    ascent: clamp(f?.ascent, 0.6, 1.1, 0.85),
    descent: clamp(-(f?.descent ?? NaN), 0.1, 0.4, 0.25),
  };
}

export async function extractBlocks(r, operators) {
  const tc = await r.page.getTextContent();
  const fonts = {};
  const font = (n) => (fonts[n] ??= fontInfo(r.page, tc.styles, n));

  // 1) テキスト片を画面座標に変換（回転した文字＝arXivの縦書きIDなどは除外）
  const items = [];
  for (const it of tc.items) {
    if (typeof it.str !== "string" || !it.str.trim()) continue;
    const [a, b, c, d, e, f] = pdfjsLib.Util.transform(
      r.vp.transform,
      it.transform
    );
    const h = Math.abs(d);
    if (h < 1 || a <= 0 || Math.abs(b) + Math.abs(c) > h * 0.05) continue;
    if (tc.styles[it.fontName]?.vertical) continue;
    const fi = font(it.fontName);
    items.push({
      x0: e,
      x1: e + it.width * r.vp.scale,
      base: f,
      h,
      str: it.str,
      fi,
      top: f - h * fi.ascent,
      bottom: f + h * fi.descent,
    });
  }

  // 2) PDF内部の描画順に依存せず、座標から行と読み順を組み立てる。
  const gutters = columnGutters(items);
  const lines = orderLines(makeLines(items, gutters), gutters);

  // 3) 行を段落ブロックにまとめる
  const blocks = [];
  let bk = null;
  for (const [index, l] of lines.entries()) {
    if (bk && canJoin(bk, l, lines[index + 1])) {
      const prev = bk.lines.at(-1);
      bk.pitch ??= l.base - prev.base;
      bk.lines.push(l);
      bk.x0 = Math.min(bk.x0, l.x0);
      bk.x1 = Math.max(bk.x1, l.x1);
      bk.top = Math.min(bk.top, l.top);
      bk.bottom = Math.max(bk.bottom, l.bottom);
    } else {
      bk = {
        lines: [l],
        h: l.h,
        pitch: null,
        x0: l.x0,
        x1: l.x1,
        top: l.top,
        bottom: l.bottom,
      };
      blocks.push(bk);
    }
  }

  const body = bodyFontSize(blocks);
  for (const [index, b] of blocks.entries()) {
    let text = "";
    b.parts = [];
    let chars = 0,
      boldChars = 0,
      sansChars = 0;
    for (const l of b.lines) {
      const separator =
        !text || (/[a-z]-$/.test(text) && /^[a-z]/.test(l.text)) ? "" : " ";
      const offset = text.length + separator.length;
      text += separator + l.text;
      b.parts.push(
        ...l.parts.map((part) => ({
          ...part,
          lineBase: l.base,
          start: offset + part.start,
          end: offset + part.end,
        }))
      );
      chars += l.chars;
      boldChars += l.boldChars;
      sansChars += l.sansChars;
    }
    b.text = text;
    b.bold = boldChars > chars / 2;
    b.sans = sansChars > chars / 2;
    b.align = alignOf(b, r.vp.width);
    b.translate = shouldTranslate(b, body);
    b.kind = blockKind(b, body, blocks[index + 1]);
    if (b.kind === "caption" || capsSection(b.text)) b.translate = true;
    const math = sourceMathSpans(b);
    b.mathSpans = math.spans;
    b.mathUncertain = math.uncertain;
    const marks = footnoteMarks(b);
    if (marks.length) b.footnoteMarks = marks;
  }
  operators ??= await r.page.getOperatorList?.();
  if (operators)
    excludeFigureText(
      blocks,
      drawingGeometry(operators, r.vp),
      body,
      r.vp.height
    );
  return blocks;
}

function canJoin(bk, l, next) {
  const prev = bk.lines.at(-1);
  if (capsSection(l.text) || capsSection(bk.lines[0].text)) return false;
  if (
    (isReferenceHeading(l.text) &&
      (l.bold || allCaps(l.text) || /^\[\d+\]/.test(next?.text || ""))) ||
    (isReferenceHeading(bk.lines[0].text) &&
      (bk.lines[0].bold ||
        allCaps(bk.lines[0].text) ||
        /^\[\d+\]/.test(l.text)))
  )
    return false;
  if (Math.abs(l.h - bk.h) > bk.h * 0.2) return false; // 文字サイズが違う
  // 太字タイトルと通常書体の本文が同じキャプション内に混在する。
  // 書体が変わっても、キャプションの続きか混在行なら幾何条件で判断する。
  const caption = /^(?:Fig(?:ure)?\.?|Table)\s*\d+[.:]/i.test(bk.lines[0].text);
  const mixed = prev.boldChars > 0 && prev.boldChars < prev.chars;
  if (l.bold !== prev.bold && !caption && !mixed) return false;
  if (/^(?:Fig(?:ure)?\.?|Table)\s*\d+[.:]/i.test(l.text)) return false;
  if (Math.min(l.x1, bk.x1) <= Math.max(l.x0, bk.x0)) return false; // 横に重ならない（別の段）
  const pitch = l.base - prev.base;
  if (
    bk.pitch == null
      ? pitch < bk.h * 0.9 || pitch > bk.h * 2.0
      : Math.abs(pitch - bk.pitch) > bk.h * 0.3
  )
    return false; // 行送りが違う
  // 中央揃えのタイトルなどは行の長さが違っても続けてよい
  if (isCentered([prev, l], bk.h)) return true;
  // 文が終わった行が「短い」か、次の行が字下げされている → 新しい段落
  const right = Math.max(bk.x1, l.x1);
  const prevShort = prev.x1 < right - bk.h * 1.5;
  const indented = l.x0 > bk.x0 + bk.h * 0.8;
  if (/[.!?:。．！？：]['")\]]*$/.test(prev.text) && (prevShort || indented))
    return false;
  // 1行だけの短い行（見出しなど）の後に長い行が来た
  if (bk.lines.length === 1 && prev.x1 - prev.x0 < (l.x1 - l.x0) * 0.6)
    return false;
  return true;
}

// どの行も左右の余白が同じ（＝中央揃え）
function isCentered(lines, h) {
  const L = Math.min(...lines.map((l) => l.x0));
  const R = Math.max(...lines.map((l) => l.x1));
  return (
    lines.some((l) => l.x0 - L > h) &&
    lines.every((l) => Math.abs(l.x0 - L - (R - l.x1)) < h)
  );
}

function alignOf(b, pageWidth) {
  // 1行だけでページ中央にある（タイトル・著者名など）
  if (b.lines.length < 2)
    return Math.abs((b.x0 + b.x1) / 2 - pageWidth / 2) < b.h * 2
      ? "center"
      : "left";
  const w = b.x1 - b.x0;
  if (isCentered(b.lines, b.h)) return "center";
  const full = b.lines.slice(0, -1).filter((l) => l.x1 - l.x0 > w * 0.9).length;
  return full >= (b.lines.length - 1) / 2 ? "justify" : "left";
}

// ページ内で一番多く使われている文字サイズ＝本文サイズ
function bodyFontSize(blocks) {
  const hist = new Map();
  for (const b of blocks)
    for (const l of b.lines) {
      const k = Math.round(l.h * 2) / 2;
      hist.set(k, (hist.get(k) || 0) + l.chars);
    }
  let best = 10,
    max = -1;
  for (const [k, v] of hist)
    if (v > max) {
      max = v;
      best = k;
    }
  return best;
}

// 図中のラベル・数式・表のセルなどは訳さず原文のまま残す
function shouldTranslate(b, body) {
  const t = b.text;
  const nonSpace = t.replace(/\s/g, "").length;
  const letters = (t.match(/\p{L}/gu) || []).length;
  if (letters < 2 || letters / nonSpace < 0.55) return false;
  const words = (t.match(/\p{L}{2,}/gu) || []).length;
  if (b.lines.length > 1 && words / b.lines.length < 2.5) return false; // 表の列など
  if (b.h < body * 0.7 && words < 6) return false; // 図の中の小さい文字
  return words >= 3 || ((b.bold || b.h > body * 1.15) && words >= 1);
}

// 座標を使った行再構成。PDF内部で列や書体の描画順が変わっても行を壊さない。
function makeLines(items, gutters = []) {
  // A detached accent must follow its base glyph's band, even when a nearby
  // caption in the other column is closer to the accent's painted baseline.
  // Keep all painted coordinates intact for cropping; this changes grouping only.
  const bandBase = new Map();
  for (const accent of items.filter(
    (it) => it.fi.mathRoman && /^[ˆˇ˘˙˚˜¯]$/.test(it.str.trim())
  )) {
    const bases = items.filter(
      (base) =>
        base !== accent &&
        base.fi.math &&
        [...base.str.trim()].length === 1 &&
        accent.h / base.h >= 0.7 &&
        accent.h / base.h <= 1.3 &&
        accent.base <= base.base + base.h * 0.15 &&
        accent.base >= base.base - base.h * 0.5 &&
        Math.min(accent.x1, base.x1) - Math.max(accent.x0, base.x0) >=
          Math.min(accent.x1 - accent.x0, base.x1 - base.x0) * 0.5
    );
    if (bases.length === 1) bandBase.set(accent, bases[0].base);
  }
  const groupingBase = (it) => bandBase.get(it) ?? it.base;
  // 段の切れ目をまたいで、左の段の行末と右の段の行頭をつながない
  const acrossGutter = (ln, it) =>
    it.x0 - ln.x1 >= Math.max(ln.h, it.h) * 0.8 &&
    gutters.some(
      (g) =>
        ln.x1 <= g.middle &&
        it.x0 >= g.middle &&
        // 段の上の題や著者名の行は、切れ目の位置で割らない
        it.top < g.bottom &&
        it.bottom > g.top
    );
  const bands = [];
  for (const it of [...items].sort(
    (a, b) => groupingBase(a) - groupingBase(b) || a.x0 - b.x0
  )) {
    let band = bands.at(-1);
    if (
      !band ||
      Math.abs(groupingBase(it) - band.base) >= Math.max(it.h, band.h) * 0.5
    ) {
      band = {
        base: groupingBase(it),
        h: it.h,
        main: it.str.length,
        items: [],
      };
      bands.push(band);
    }
    band.items.push(it);
    if (it.str.length > band.main) {
      band.base = groupingBase(it);
      band.h = it.h;
      band.main = it.str.length;
    }
  }
  const lines = [];
  for (const band of bands) {
    let ln = null;
    for (const it of band.items.sort((a, b) => a.x0 - b.x0)) {
      // TeX paints a hat and its base glyph on top of one another. That narrow
      // overlap is one mathematical atom, not a second column or text line.
      const accent =
        ln &&
        Math.abs(it.base - ln.base) < Math.max(ln.h, it.h) * 0.3 &&
        it.x0 >= ln.x1 - ln.h &&
        it.x0 <= ln.x1 &&
        ((/[ˆˇ˘˙˚˜¯]\s*$/.test(ln.text) &&
          it.fi.math &&
          [...it.str.trim()].length === 1 &&
          it.x1 - it.x0 <= it.h * 1.5) ||
          (/^[ˆˇ˘˙˚˜¯]$/.test(it.str.trim()) &&
            ln.parts.at(-1)?.fi.math &&
            [...ln.parts.at(-1).str.trim()].length === 1));
      const same =
        ln &&
        (it.x0 >= ln.x1 - ln.h * 0.5 || accent) &&
        it.x0 - ln.x1 < Math.max(ln.h, it.h) * 1.5 &&
        !acrossGutter(ln, it);
      if (!same) {
        if (ln) lines.push(ln);
        ln = {
          ...it,
          text: it.str,
          parts: [{ ...it, start: 0, end: it.str.length }],
          main: it.str.length,
          chars: 0,
          boldChars: 0,
          sansChars: 0,
        };
      } else {
        const space =
          it.x0 - ln.x1 > ln.h * 0.12 &&
          !/\s$/.test(ln.text) &&
          !/^\s/.test(it.str);
        const start = ln.text.length + (space ? 1 : 0);
        ln.text += (space ? " " : "") + it.str;
        ln.parts.push({ ...it, start, end: ln.text.length });
        ln.x1 = Math.max(ln.x1, it.x1);
        ln.top = Math.min(ln.top, it.top);
        ln.bottom = Math.max(ln.bottom, it.bottom);
        if (it.str.length > ln.main) {
          ln.main = it.str.length;
          ln.h = it.h;
          ln.base = it.base;
        }
      }
      const n = it.str.replace(/\s/g, "").length;
      ln.chars += n;
      if (it.fi.bold) ln.boldChars += n;
      if (it.fi.sans) ln.sansChars += n;
    }
    if (ln) lines.push(ln);
  }
  for (const l of lines) {
    const leading = l.text.length - l.text.trimStart().length;
    l.text = l.text.trim();
    l.parts = l.parts.map((part) => ({
      ...part,
      sourceStart: Math.max(0, leading - part.start),
      sourceEnd:
        part.str.length - Math.max(0, part.end - leading - l.text.length),
      start: Math.max(0, part.start - leading),
      end: Math.min(l.text.length, part.end - leading),
    }));
    l.bold = l.boldChars > l.chars / 2;
  }
  return lines;
}

// 2段組の段の切れ目（縦の隙間）を、文字片の座標から探す。
// 段の間が狭い（文字の高さの1.5倍未満）と、左右の段の行が1行につながってしまうため。
// 右の段の行頭がそろう位置（L）と、その左で終わる左の段の行末（R）の間を切れ目とする。
// 題・著者の欄や全幅の図表が段の上下にあっても邪魔されないよう、隙間を横切る文字片は
// 2つの段が並んでいる高さの範囲の中だけで数え、段の端に並ぶ文字片より十分に少ないときだけ認める。
function columnGutters(items) {
  if (items.length < 10) return [];
  const h = [...items].sort((a, b) => a.h - b.h)[Math.floor(items.length / 2)]
    .h;
  const left = Math.min(...items.map((it) => it.x0)),
    right = Math.max(...items.map((it) => it.x1)),
    width = right - left;
  const starts = new Map();
  for (const it of items) {
    if (it.x0 < left + width * 0.3 || it.x0 > left + width * 0.7) continue;
    const key = Math.round(it.x0);
    starts.set(key, (starts.get(key) || 0) + 1);
  }
  const gutters = [];
  for (const [key, count] of [...starts].sort((a, b) => b[1] - a[1])) {
    if (count < 5) break;
    const rightStarts = items.filter((it) => Math.abs(it.x0 - key) <= 1);
    const L = Math.min(...rightStarts.map((it) => it.x0));
    const leftEnds = items.filter(
      (it) => it.x1 <= L - h * 0.4 && it.x1 >= L - h * 3 && it.x0 < L - h * 3
    );
    if (leftEnds.length < 5) continue;
    // 行末の中央値。段の間に置かれたページ番号などの外れ値に引きずられない
    const ends = leftEnds.map((it) => it.x1).sort((a, b) => a - b);
    const R = ends[Math.floor(ends.length / 2)];
    const middle = (R + L) / 2;
    if (gutters.some((g) => Math.abs(g.middle - middle) < h)) continue;
    const column = [...leftEnds, ...rightStarts];
    const top = Math.min(...column.map((it) => it.top)),
      bottom = Math.max(...column.map((it) => it.bottom));
    const crossing = items.filter(
      (it) =>
        it.x0 < middle && it.x1 > middle && it.top < bottom && it.bottom > top
    ).length;
    if (crossing * 2 < Math.min(leftEnds.length, rightStarts.length))
      gutters.push({ x0: R, x1: L, middle, top, bottom });
  }
  return gutters;
}

// 再帰的な空白分割。列間の空白なら左列→右列、全幅の見出しや図表の
// 上下の空白なら上→下に分ける。通常の行間では分割しない。
function orderLines(lines, gutters = [], depth = 0) {
  if (lines.length < 2 || depth > 32)
    return [...lines].sort((a, b) => a.base - b.base || a.x0 - b.x0);
  const h = [...lines].sort((a, b) => a.h - b.h)[Math.floor(lines.length / 2)]
    .h;
  const gaps = (lo, hi) => {
    const sorted = [...lines].sort((a, b) => a[lo] - b[lo]);
    let edge = sorted[0][hi];
    const result = [];
    for (const l of sorted.slice(1)) {
      if (l[lo] > edge)
        result.push({ middle: (edge + l[lo]) / 2, size: l[lo] - edge });
      edge = Math.max(edge, l[hi]);
    }
    return result;
  };
  const left = Math.min(...lines.map((l) => l.x0)),
    right = Math.max(...lines.map((l) => l.x1));
  const vertical = gaps("x0", "x1")
    .filter(
      (g) =>
        // 文字片から見つけた段の切れ目なら、狭くても段の間とみなす
        (g.size >= Math.max(12, h * 1.4) ||
          (g.size >= h * 0.8 &&
            gutters.some(
              (gutter) =>
                g.middle >= gutter.x0 - 1 &&
                g.middle <= gutter.x1 + 1 &&
                // 段の間に置かれたページ番号などで半分に割れた隙間は使わない
                g.size >= (gutter.x1 - gutter.x0) * 0.6
            ) &&
            // ページ番号のような1行だけを、段として切り出さない
            lines.filter((l) => l.x1 < g.middle).length >= 3 &&
            lines.filter((l) => l.x0 > g.middle).length >= 3)) &&
        g.middle - left > (right - left) * 0.2 &&
        right - g.middle > (right - left) * 0.2
    )
    .sort((a, b) => b.size - a.size)[0];
  if (vertical) {
    return [
      ...orderLines(
        lines.filter((l) => l.x1 < vertical.middle),
        gutters,
        depth + 1
      ),
      ...orderLines(
        lines.filter((l) => l.x0 > vertical.middle),
        gutters,
        depth + 1
      ),
    ];
  }
  const horizontal = gaps("top", "bottom")
    .filter((g) => g.size > h * 0.7)
    .sort((a, b) => b.size - a.size)[0];
  if (horizontal) {
    return [
      ...orderLines(
        lines.filter((l) => l.bottom < horizontal.middle),
        gutters,
        depth + 1
      ),
      ...orderLines(
        lines.filter((l) => l.top > horizontal.middle),
        gutters,
        depth + 1
      ),
    ];
  }
  return [...lines].sort((a, b) => a.base - b.base || a.x0 - b.x0);
}

function blockKind(b, body, next) {
  if (capsSection(b.text) && b.lines.length <= 2 && b.text.length < 160)
    return "heading";
  if (
    isReferenceHeading(b.text) &&
    (b.bold ||
      allCaps(b.text) ||
      b.align === "center" ||
      b.h > body * 1.05 ||
      /^\[\d+\]/.test(next?.lines[0].text || ""))
  )
    return "heading";
  if (/^(?:Fig(?:ure)?\.?|Table)\s*\d+[.:]/i.test(b.text)) return "caption";
  if (b.h > body * 1.3 && b.align === "center") return "title";
  if (b.lines.length <= 2 && b.bold && b.text.length < 160) return "heading";
  if (b.h < body * 0.8 && b.lines.length > 1) return "footnote";
  return b.translate ? "paragraph" : "other";
}
