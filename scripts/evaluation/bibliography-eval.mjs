// Field-level accuracy of the citation panel's BibTeX on a frozen random sample
// (see bibliography-sample.mjs). Each paper is opened three ways:
//   A  from the venue's PDF URL
//   B  from its arXiv PDF URL (when it has an arXiv version)
//   C  as a local PDF with no URL (title lookup)
// and the exported BibTeX is compared with the venue's official BibTeX.
//
//   node scripts/evaluation/bibliography-eval.mjs --sample S.json --output DIR [--run]
//
// Without --run it prints the plan. Results are appended to DIR/results.jsonl,
// so an interrupted run resumes; DIR/report.md is rewritten after every paper.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, appendFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  createCitationService,
  detectCitationIdentifier,
  titlesAgree,
} from "../../src/citations/citations.js";
import { bibtexRecord } from "../../src/citations/local-citations.js";
import { CVF_ADVICE, cvfRefusal, onCvf } from "./cvf-access.mjs";

const args = process.argv.slice(2);
const opt = (name) =>
  args.includes(name) ? args[args.indexOf(name) + 1] : null;
const samplePath = opt("--sample"),
  outDir = opt("--output");
if (!samplePath || !outDir) {
  console.error(
    "usage: bibliography-eval.mjs --sample S.json --output DIR [--run] [--only TEXT]"
  );
  process.exit(2);
}
const { papers, seed } = JSON.parse(await readFile(samplePath, "utf8"));
const only = opt("--only");
const selected = papers.filter((p) => !only || p.id.includes(only));
const SCENARIOS = {
  A: "会議のPDFのURL",
  B: "arXivのPDFのURL",
  C: "URLなしの手元のPDF",
};
const runs = selected.flatMap((p) =>
  Object.keys(SCENARIOS)
    .filter((s) => s !== "B" || p.arxiv)
    .map((s) => ({ paper: p, scenario: s }))
);
if (!args.includes("--run")) {
  console.log(
    `${selected.length} papers, ${runs.length} runs (seed ${seed}). Add --run to query the live services.`
  );
  process.exit(0);
}

const root = new URL("../../", import.meta.url);
const pdfjs = await import(new URL("src/lib/pdf.min.mjs", root));
pdfjs.GlobalWorkerOptions.workerSrc = fileURLToPath(
  new URL("src/lib/pdf.worker.min.mjs", root)
);
await mkdir(`${outDir}/pdfs`, { recursive: true });
const resultsPath = `${outDir}/results.jsonl`;
const done = new Map();
if (existsSync(resultsPath))
  for (const line of (await readFile(resultsPath, "utf8"))
    .split("\n")
    .filter(Boolean)) {
    const r = JSON.parse(line);
    done.set(`${r.id}|${r.scenario}`, r);
  }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) =>
  String(s || "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
const pagesKey = (s) =>
  String(s || "")
    .replace(/[^\d]+/g, "-")
    .replace(/^-|-$/g, "");

async function pdfBytes(url) {
  const file = `${outDir}/pdfs/${createHash("sha256").update(url).digest("hex").slice(0, 20)}.pdf`;
  if (existsSync(file)) return new Uint8Array(await readFile(file));
  const res = await fetch(url, { signal: AbortSignal.timeout(90000) });
  if (!res.ok) throw new Error(`PDF HTTP ${res.status}`);
  const data = new Uint8Array(await res.arrayBuffer());
  if (String.fromCharCode(...data.slice(0, 5)) !== "%PDF-")
    throw new Error("not a PDF");
  await writeFile(file, data);
  return data;
}

function versionClass(result, record, keywords) {
  if (/公式/.test(result.version)) return "official";
  if (/OpenAlex/.test(result.version)) return "openalex";
  if (
    /arXiv版/.test(result.version) ||
    /arxiv/i.test(`${record.container} ${record.publisher}`)
  )
    return "arxiv";
  return keywords.every((k) => norm(record.container).includes(norm(k)))
    ? "same-venue"
    : "other";
}

function compare(truth, got, keywords) {
  const fam = (r) => r.authors.map((a) => norm(a.family || a.literal));
  const t = fam(truth),
    g = fam(got);
  const fields = {
    title: norm(truth.title) === norm(got.title),
    firstAuthor: t[0] === g[0],
    authorCount: t.length === g.length && truth.etAl === got.etAl,
    authorsAll: t.length === g.length && t.every((x, i) => x === g[i]),
    year: truth.year === got.year,
    venue:
      norm(truth.container) === norm(got.container) ||
      keywords.every((k) => norm(got.container).includes(norm(k))),
    type: truth.kind === got.kind,
  };
  if (truth.pages) fields.pages = pagesKey(truth.pages) === pagesKey(got.pages);
  if (truth.volume) fields.volume = norm(truth.volume) === norm(got.volume);
  if (truth.doi) fields.doi = norm(truth.doi) === norm(got.doi);
  return fields;
}

// Samples frozen before the sampler decoded numeric HTML entities keep
// "&#x27;" in BibTeX read from the PMLR and CVF pages. Decode it here; a .bib
// file (NeurIPS, ACL, JMLR) is used exactly as the venue published it.
const fromHtml = (paper) =>
  /proceedings\.mlr\.press|openaccess\.thecvf\.com/.test(paper.truthUrl);
const decodeHtml = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+);/gi, (all, k) => {
    const n =
      k[1].toLowerCase() === "x"
        ? parseInt(k.slice(2), 16)
        : Number(k.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
  });

async function evaluate({ paper, scenario }) {
  const truth = bibtexRecord(
    fromHtml(paper) ? decodeHtml(paper.truthBibtex) : paper.truthBibtex
  );
  const base = {
    id: paper.id,
    venue: paper.venue,
    label: paper.label,
    scenario,
  };
  try {
    const url =
      scenario === "B" ? `https://arxiv.org/pdf/${paper.arxiv}` : paper.pdf;
    const data = await pdfBytes(url);
    const pdf = await pdfjs.getDocument({ data, verbosity: 0 }).promise;
    const id = await detectCitationIdentifier(scenario === "C" ? "" : url, pdf);
    if (!id)
      return { ...base, status: "notfound", reason: "no identifier or title" };
    const service = createCitationService();
    let result;
    try {
      result = await service.resolve(id);
    } catch (error) {
      return {
        ...base,
        status: "notfound",
        reason: error.message,
        detected: id.type,
      };
    }
    const record = bibtexRecord(await service.exported(result, "bibtex"));
    if (!record)
      return { ...base, status: "error", reason: "unparsable BibTeX" };
    const fields = compare(truth, record, paper.keywords);
    return {
      ...base,
      status: "found",
      version: result.version,
      versionClass: versionClass(result, record, paper.keywords),
      warning: !titlesAgree(result.title, id.pdfTitles),
      fields,
      correct: fields.title && fields.authorsAll && fields.year && fields.venue,
      got: {
        title: record.title,
        container: record.container,
        year: record.year,
        authors: record.authors.length,
        doi: record.doi,
      },
      expected: {
        title: truth.title,
        container: truth.container,
        year: truth.year,
        authors: truth.authors.length,
        doi: truth.doi,
      },
    };
  } catch (error) {
    return { ...base, status: "error", reason: error.message };
  }
}

const pct = (n, d) => (d ? `${((100 * n) / d).toFixed(0)}% (${n}/${d})` : "—");
// Papers of CVF are left out while it refuses scripts: even the arXiv and the
// local PDF would be cited from another record than the one they are scored by.
const unchecked = selected.some((p) => onCvf(p.pdf)) ? await cvfRefusal() : "";
// Nor are failures of an earlier run with the same output, before it was known.
if (unchecked)
  for (const p of papers.filter((p) => onCvf(p.pdf)))
    for (const scenario of Object.keys(SCENARIOS))
      if (done.get(`${p.id}|${scenario}`)?.status === "error")
        done.delete(`${p.id}|${scenario}`);
function report(results) {
  const left = unchecked
    ? selected.filter(
        (p) => onCvf(p.pdf) && !results.some((r) => r.id === p.id)
      )
    : [];
  const lines = [
    "# 引用（BibTeX）の正確さの評価",
    "",
    `標本: ${papers.length}本（乱数の種 ${seed}）。正解は各会議の公式BibTeX（PLOSはCrossrefの登録情報）。`,
    "「全体の正解」は、題名・著者全員（順番も）・年・会議名がすべて正解と一致したもの。見つからなかった・失敗したものは不正解として数える。",
    "",
    ...(left.length
      ? [
          `**確認できず**: CVFがスクリプトを断っている（${unchecked}）ため、${[...new Set(left.map((p) => p.venue))].join("・")}の${left.length}本は数えていない。`,
          "",
        ]
      : []),
  ];
  for (const [s, name] of Object.entries(SCENARIOS)) {
    const rs = results.filter((r) => r.scenario === s);
    if (!rs.length) continue;
    const found = rs.filter((r) => r.status === "found");
    const f = (k) => found.filter((r) => r.fields[k] === true).length;
    const has = (k) => found.filter((r) => k in r.fields).length;
    const by = (c) => found.filter((r) => r.versionClass === c).length;
    lines.push(
      `## 場面${s}: ${name}（${rs.length}件）`,
      "",
      "| 項目 | 正解率 |",
      "|---|---|",
      `| **全体の正解** | **${pct(rs.filter((r) => r.correct).length, rs.length)}** |`,
      `| 引用が見つかった | ${pct(found.length, rs.length)} |`,
      `| 題名 | ${pct(f("title"), rs.length)} |`,
      `| 第一著者 | ${pct(f("firstAuthor"), rs.length)} |`,
      `| 著者全員（順番も） | ${pct(f("authorsAll"), rs.length)} |`,
      `| 年 | ${pct(f("year"), rs.length)} |`,
      `| 会議名・雑誌名 | ${pct(f("venue"), rs.length)} |`,
      `| エントリーの種類 | ${pct(f("type"), rs.length)} |`,
      `| ページ（正解にあるもの） | ${pct(f("pages"), has("pages"))} |`,
      `| 巻（正解にあるもの） | ${pct(f("volume"), has("volume"))} |`,
      `| DOI（正解にあるもの） | ${pct(f("doi"), has("doi"))} |`,
      `| 題名の警告が出た | ${pct(found.filter((r) => r.warning).length, found.length)} |`,
      "",
      `引用した版: 公式 ${by("official")}、同じ会議の別の登録 ${by("same-venue")}、arXiv版 ${by("arxiv")}、OpenAlexから作成 ${by("openalex")}、別の会議・雑誌 ${by("other")}、見つからない ${rs.length - found.length}`,
      ""
    );
  }
  const venues = [...new Set(results.map((r) => r.venue))];
  lines.push(
    "## 会議ごとの全体の正解率",
    "",
    `| 会議 | ${Object.keys(SCENARIOS)
      .map((s) => `場面${s}`)
      .join(" | ")} |`,
    `|---|${Object.keys(SCENARIOS)
      .map(() => "---")
      .join("|")}|`
  );
  for (const v of venues)
    lines.push(
      `| ${v} | ${Object.keys(SCENARIOS)
        .map((s) => {
          const rs = results.filter((r) => r.venue === v && r.scenario === s);
          return pct(rs.filter((r) => r.correct).length, rs.length);
        })
        .join(" | ")} |`
    );
  lines.push("", "## 正解と一致しなかったもの", "");
  for (const r of results.filter((x) => !x.correct)) {
    if (r.status !== "found") {
      lines.push(
        `- ${r.id}・場面${r.scenario}: ${r.status === "notfound" ? "見つからない" : "失敗"}（${r.reason}）`
      );
      continue;
    }
    const wrong = Object.entries(r.fields)
      .filter(([, ok]) => !ok)
      .map(([k]) => k);
    lines.push(
      `- ${r.id}・場面${r.scenario}: [${r.version}] 違い: ${wrong.join(", ")}` +
        (wrong.includes("venue")
          ? `／会議名「${r.got.container}」（正解「${r.expected.container}」）`
          : "") +
        (wrong.includes("title") ? `／題名「${r.got.title}」` : "") +
        (wrong.includes("year")
          ? `／年 ${r.got.year}（正解 ${r.expected.year}）`
          : "") +
        (wrong.includes("authorsAll")
          ? `／著者 ${r.got.authors}人（正解 ${r.expected.authors}人）`
          : "")
    );
  }
  return lines.join("\n") + "\n";
}

for (const run of runs) {
  const key = `${run.paper.id}|${run.scenario}`;
  if (done.has(key) && done.get(key).status !== "error") continue;
  if (unchecked && onCvf(run.paper.pdf)) {
    console.log(`SKIP  ${key}  CVF ${unchecked}`);
    continue;
  }
  const result = await evaluate(run);
  done.set(key, result);
  await appendFile(resultsPath, JSON.stringify(result) + "\n");
  console.log(
    `${result.correct ? "OK" : result.status === "found" ? "NG" : result.status.toUpperCase()}  ${key}  ${result.version || result.reason || ""}`
  );
  await writeFile(`${outDir}/report.md`, report([...done.values()]));
  await sleep(run.scenario === "B" ? 3000 : 1500); // be gentle with the services
}
await writeFile(`${outDir}/report.md`, report([...done.values()]));
if (unchecked) console.log(CVF_ADVICE);
console.log(`report: ${outDir}/report.md`);
