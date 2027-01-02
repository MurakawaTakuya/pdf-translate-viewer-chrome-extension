// Live check of the citation panel's BibTeX against hand-written ground truth.
// Without --run it only lists the cases; with --run it downloads each PDF and
// queries the same public services as the extension. No API key is used.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  createCitationService,
  detectCitationIdentifier,
  titlesAgree,
} from "../../src/citations/citations.js";
import { bibtexRecord } from "../../src/citations/local-citations.js";
import { CVF_ADVICE, cvfRefusal, onCvf } from "./cvf-access.mjs";

const root = new URL("../../", import.meta.url);
const golden = JSON.parse(
  await readFile(new URL("bibliography-golden.json", import.meta.url), "utf8")
);
const args = process.argv.slice(2);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : "";
const cases = golden.filter((c) => !only || c.name.includes(only));

if (!args.includes("--run")) {
  console.log(`${cases.length} cases (add --run to query the live services):`);
  for (const c of cases) console.log(`- ${c.name}: ${c.pdf}`);
  process.exit(0);
}

const pdfjs = await import(new URL("src/lib/pdf.min.mjs", root));
pdfjs.GlobalWorkerOptions.workerSrc = fileURLToPath(
  new URL("src/lib/pdf.worker.min.mjs", root)
);
const norm = (s) =>
  String(s || "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

async function check(c, { source = true } = {}) {
  const response = await fetch(c.pdf, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`PDF HTTP ${response.status}`);
  const data = new Uint8Array(await response.arrayBuffer());
  const pdf = await pdfjs.getDocument({ data, verbosity: 0 }).promise;
  const id = await detectCitationIdentifier(c.pdf, pdf);
  if (!id) throw new Error("no identifier or title detected");
  const service = createCitationService();
  const result = await service.resolve(id);
  const bibtex = await service.exported(result, "bibtex");
  const record = bibtexRecord(bibtex);
  if (!record) throw new Error("BibTeX could not be parsed");
  const e = c.expect,
    problems = [];
  const first = record.authors[0];
  if (source && e.source && !result.version.includes(e.source))
    problems.push(`source "${result.version}"`);
  if (norm(record.title) !== norm(e.title))
    problems.push(`title "${record.title}"`);
  if (norm(first?.family || first?.literal) !== norm(e.firstAuthor))
    problems.push(`first author "${first?.family || first?.literal}"`);
  if (record.year !== e.year) problems.push(`year "${record.year}"`);
  if (e.venue && !norm(record.container).includes(norm(e.venue)))
    problems.push(`venue "${record.container}"`);
  if (e.doi && norm(record.doi || result.doi) !== norm(e.doi))
    problems.push(`doi "${record.doi || result.doi || ""}"`);
  if (!titlesAgree(result.title, id.pdfTitles))
    problems.push("PDF-title warning shown");
  return { result, problems };
}

let failed = 0,
  skipped = 0,
  refusedByCvf = false;
for (const c of cases) {
  const refusal = c.expect.source === "CVF公式" ? await cvfRefusal() : "";
  if (refusal) refusedByCvf = true;
  if (refusal && onCvf(c.pdf)) {
    skipped++;
    console.log(`SKIP  ${c.name}\n    PDF ${refusal}`);
    continue;
  }
  try {
    const { result, problems } = await check(c, { source: !refusal });
    if (refusal && !problems.length) {
      // The extension falls back to another record of the same paper.
      skipped++;
      console.log(
        `SKIP  ${c.name}  [${result.version}]\n    all but the source match; CVF ${refusal}`
      );
      continue;
    }
    if (problems.length) failed++;
    console.log(
      `${problems.length ? "NG" : "OK"}  ${c.name}  [${result.version}]${
        problems.length ? "\n    " + problems.join("\n    ") : ""
      }`
    );
  } catch (error) {
    // A site that blocks scripts (but not browsers) is reported, not failed.
    if (c.optional) {
      skipped++;
      console.log(`SKIP  ${c.name}\n    ${error.message} (${c.optional})`);
      continue;
    }
    failed++;
    console.log(`NG  ${c.name}\n    ${error.message}`);
  }
  await new Promise((r) => setTimeout(r, 1000)); // be gentle with the services
}
console.log(
  `\n${cases.length - failed - skipped}/${cases.length - skipped} matched the ground truth` +
    (skipped ? ` (${skipped} skipped)` : "")
);
if (refusedByCvf) console.log(CVF_ADVICE);
process.exitCode = failed ? 1 : 0;
