// Translation benchmark: the same paragraphs, translated by each engine through
// the extension's own code. Records timings and outputs; no content leaves the
// machine except the Gemini requests themselves.
import * as pdfjsLib from "/src/lib/pdf.min.mjs";
import { extractBlocks } from "/src/pdf/pdf-layout.js";
import { loadTranslationBlocks } from "/src/pdf/translation-scope.js";
import { keepTargetLanguage } from "/src/pdf/target-language.js";
import { createDocumentTranslator } from "/src/translation/document-translator.js";
import { createGeminiTranslator } from "/src/translation/gemini.js";
import { createPlamoTranslator } from "/src/translation/plamo.js";
import {
  PLAMO_MODELS,
  modelInfo,
  modelStatus,
  prepareModel,
} from "/src/translation/browser-models.js";
import {
  browserCompletion,
  releaseBrowserModel,
} from "/src/translation/browser-runtime.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = "/src/lib/pdf.worker.min.mjs";
const SRC = "en",
  DST = "ja",
  GEMINI_MODEL = "gemini-3.5-flash-lite",
  COLUMN_WIDTH = 800;

const $ = (id) => document.getElementById(id);
const log = (message) => {
  const line = `[${new Date().toLocaleTimeString("ja-JP")}] ${message}`;
  $("log").textContent += line + "\n";
  $("log").scrollTop = $("log").scrollHeight;
  console.log(line);
};
let controller = null;
const papers = new Map();

// ---------- Gemini usage (token counts only, never content) ----------
let usage = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const response = await realFetch(input, init);
  const url = String(input?.url ?? input);
  if (url.includes("generativelanguage.googleapis.com"))
    response
      .clone()
      .text()
      .then((text) => {
        const found = [...text.matchAll(/"usage(?:_metadata|Metadata)?"\s*:/g)];
        if (!found.length) return;
        // Keep the last usage object of the stream.
        const start = text.indexOf("{", found.at(-1).index);
        let depth = 0;
        for (let i = start; i < text.length; i++) {
          if (text[i] === "{") depth++;
          else if (text[i] === "}" && --depth === 0) {
            usage.push(JSON.parse(text.slice(start, i + 1)));
            return;
          }
        }
      })
      .catch(() => {});
  return response;
};

// ---------- Paragraphs, read as the viewer reads them ----------
async function loadPaper({ id, pages }) {
  const cacheKey = `${id}:${pages}`;
  if (papers.has(cacheKey)) return papers.get(cacheKey);
  const pdf = await pdfjsLib.getDocument({ url: `/data/pdf/${id}.pdf` })
    .promise;
  const rows = [];
  for (let i = 1; i <= Math.min(pages, pdf.numPages); i++) {
    const page = await pdf.getPage(i);
    const base = page.getViewport({ scale: 1 });
    rows.push({
      index: i,
      page,
      vp: page.getViewport({ scale: COLUMN_WIDTH / base.width }),
    });
  }
  for (const r of rows) {
    const blocks = await loadTranslationBlocks(
      r,
      rows,
      (row) =>
        row.page
          .getOperatorList()
          .then((operators) => extractBlocks(row, operators)),
      (row) =>
        row.page
          .getTextContent()
          .then((content) => content.items.map((item) => item.str ?? ""))
    );
    keepTargetLanguage(blocks, { sourceLanguage: SRC, targetLanguage: DST });
  }
  const paper = { id, rows };
  papers.set(cacheKey, paper);
  return paper;
}

const blockId = (r, i) => `p${r.index}-b${i}`;
function targetsOf(paper) {
  return paper.rows.flatMap((r) =>
    r.blocks.flatMap((b, i) =>
      b.translate ? [{ id: blockId(r, i), page: r.index, block: b }] : []
    )
  );
}

async function extractAll(plan) {
  const out = {};
  for (const p of plan.papers) {
    const paper = await loadPaper(p);
    out[p.id] = paper.rows.map((r) => ({
      page: r.index,
      blocks: r.blocks.map((b, i) => ({
        id: blockId(r, i),
        text: b.text,
        kind: b.kind,
        translate: !!b.translate,
        ...(b.mathSpans?.length ? { mathSpans: b.mathSpans.length } : {}),
        ...(b.mathUncertain ? { mathUncertain: true } : {}),
      })),
    }));
    log(
      `${p.id}: ${targetsOf(paper).length}段落（${paper.rows.length}ページ）`
    );
  }
  await save("paragraphs.json", out);
  return out;
}

async function save(name, value) {
  const res = await realFetch(`/results/${name}`, {
    method: "POST",
    body: JSON.stringify(value, null, 1),
  });
  if (!res.ok) throw new Error(`保存に失敗: ${name}`);
}

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(signal.reason);
    });
  });

// ---------- Engines ----------
async function runChrome(paper, signal, record) {
  const t0 = performance.now();
  const tr = await Translator.create({
    sourceLanguage: SRC,
    targetLanguage: DST,
    signal,
  });
  record.loadMs = performance.now() - t0;
  try {
    for (const target of targetsOf(paper)) {
      signal.throwIfAborted();
      const s = performance.now();
      let out = null,
        error;
      try {
        out = await tr.translate(target.block.text, { signal });
      } catch (e) {
        signal.throwIfAborted();
        error = e.message;
      }
      record.blocks.push({
        id: target.id,
        page: target.page,
        ms: performance.now() - s,
        doneAt: performance.now() - record.t0,
        out,
        ...(error ? { error } : {}),
      });
    }
  } finally {
    tr.destroy?.();
  }
}

async function runDocument(paper, signal, record, engine, model) {
  const ids = new Map();
  for (const r of paper.rows)
    r.blocks.forEach((b, i) => ids.set(b, blockId(r, i)));
  const done = new Map();
  const isPlamo = engine === "plamo";
  let loadedAt = null;
  const onWait = (message) => {
    if (/読み込みました/.test(message)) loadedAt = performance.now();
  };
  if (isPlamo) await releaseBrowserModel(); // モデルの読み込みも測る
  const doc = createDocumentTranslator({
    rows: paper.rows,
    engineLabel: isPlamo ? modelInfo(model).short : "Gemini",
    getBlocks: async (r) => r.blocks,
    onCommit: (entries) => {
      for (const { block } of entries)
        done.set(ids.get(block), performance.now() - record.t0);
    },
    signal,
    translator: isPlamo
      ? createPlamoTranslator({
          model,
          sourceLanguage: SRC,
          targetLanguage: DST,
          onWait,
          signal,
        })
      : createGeminiTranslator({
          apiKey: $("key").value.trim(),
          model,
          sourceLanguage: SRC,
          targetLanguage: DST,
          onWait,
          signal,
        }),
  });
  let result,
    issues = [];
  try {
    result = await doc.ready();
  } catch (error) {
    signal.throwIfAborted();
    if (!error.partialTranslations) throw error;
    result = error.partialTranslations;
    issues = error.issues || [];
    record.error = error.message;
  }
  if (loadedAt) record.loadMs = loadedAt - record.t0;
  const reasons = new Map(issues.map((i) => [i.id, i.reason]));
  for (const target of targetsOf(paper)) {
    const out = result.get(target.id);
    record.blocks.push({
      id: target.id,
      page: target.page,
      doneAt: done.get(target.id) ?? null,
      out: typeof out === "string" ? out : null,
      ...(out === null ? { kept: true } : {}),
      ...(reasons.has(target.id) ? { error: reasons.get(target.id) } : {}),
    });
  }
}

async function runOne(run, paperSpec, signal) {
  const paper = await loadPaper(paperSpec);
  const record = {
    engine: run.engine,
    model: run.model || null,
    round: run.round,
    paper: paper.id,
    pages: paper.rows.length,
    startedAt: new Date().toISOString(),
    t0: performance.now(),
    loadMs: null,
    blocks: [],
  };
  usage = [];
  log(`開始: ${run.engine} ${run.model || ""} ${paper.id}（${run.round}回目）`);
  try {
    if (run.engine === "chrome") await runChrome(paper, signal, record);
    else
      await runDocument(
        paper,
        signal,
        record,
        run.engine,
        run.engine === "gemini" ? GEMINI_MODEL : run.model
      );
  } catch (error) {
    signal.throwIfAborted();
    record.error = String(error.message || error);
    log(`失敗: ${record.error}`);
  }
  record.totalMs = performance.now() - record.t0;
  record.endedAt = new Date().toISOString();
  await sleep(1500); // 最後のusageを読み終えるのを待つ
  record.usage = usage;
  delete record.t0;
  const name = `run-${run.round}-${run.engine}${run.model ? "-" + run.model : ""}-${paper.id}.json`;
  await save(name, record);
  log(
    `終了: ${(record.totalMs / 1000).toFixed(1)}秒、${record.blocks.filter((b) => b.out).length}/${record.blocks.length}段落`
  );
}

async function runPlan(plan) {
  controller?.abort();
  controller = new AbortController();
  const { signal } = controller;
  const timeline = [];
  try {
    for (const run of plan.runs) {
      const idleStart = new Date().toISOString();
      log(`待機 ${plan.idleSeconds}秒（何もしていないときの電力）`);
      await sleep(plan.idleSeconds * 1000, signal);
      timeline.push({
        kind: "idle",
        start: idleStart,
        end: new Date().toISOString(),
      });
      const start = new Date().toISOString();
      for (const id of run.papers)
        await runOne(
          run,
          plan.papers.find((p) => p.id === id),
          signal
        );
      timeline.push({
        kind: "run",
        engine: run.engine,
        model: run.model || null,
        round: run.round,
        papers: run.papers,
        start,
        end: new Date().toISOString(),
      });
      await save("timeline.json", timeline);
    }
    log("すべて終わりました");
  } catch (error) {
    log(`中断: ${error.message || error}`);
  } finally {
    await save("timeline.json", timeline).catch(() => {});
    await releaseBrowserModel();
  }
}

// ---------- UI ----------
async function showModels() {
  const box = $("models");
  box.textContent = "";
  for (const id of Object.keys(PLAMO_MODELS)) {
    const info = modelInfo(id);
    const row = document.createElement("div");
    const status = await modelStatus(id);
    const button = document.createElement("button");
    button.textContent = status.ready
      ? `${info.short}: 準備済み`
      : `${info.short}をダウンロード（約${Math.round(info.bytes / 1e6)}MB）`;
    button.disabled = status.ready;
    button.onclick = async () => {
      button.disabled = true;
      try {
        await prepareModel(id, {
          onProgress: ({ loaded, total }) => {
            button.textContent = `${info.short}: ${Math.floor((loaded / total) * 100)}%`;
          },
        });
      } catch (error) {
        log(`${info.short}の準備に失敗: ${error.message}`);
      }
      showModels();
    };
    row.append(button);
    box.append(row);
  }
}

const plan = await (await realFetch("/data/plan.json")).json();
$("extract").onclick = () => extractAll(plan).catch((e) => log(e.message));
$("run").onclick = () => runPlan(plan);
$("stop").onclick = () => controller?.abort(new Error("止めました"));
// ---------- PLaMo runtime settings (threads, WebGPU) ----------
// Uses paragraphs outside the comparison (pages 6-8 of the first paper), so the
// setting is not tuned on the paragraphs that are compared.
async function sweepRuntime(model, configs, count = 8) {
  const paper = await loadPaper({ id: plan.papers[0].id, pages: 8 });
  const texts = targetsOf(paper)
    .filter(
      (t) =>
        t.page >= 6 &&
        !t.block.mathUncertain &&
        !t.block.mathSpans?.length &&
        t.block.text.length >= 80
    )
    .slice(0, count)
    .map((t) => t.block.text);
  const results = [];
  for (const options of configs) {
    await releaseBrowserModel();
    const translator = createPlamoTranslator({
      model,
      sourceLanguage: SRC,
      targetLanguage: DST,
      complete: (args) => browserCompletion({ ...args, options }),
    });
    let t = performance.now();
    await translator.translateBatch(["Hello."]); // 読み込みと最初の1回
    const loadMs = performance.now() - t;
    const blocks = [];
    for (const text of texts) {
      t = performance.now();
      const [out] = await translator.translateBatch([text]);
      blocks.push({ ms: performance.now() - t, chars: text.length, out });
    }
    const totalMs = blocks.reduce((a, b) => a + b.ms, 0);
    results.push({ options, loadMs, totalMs, blocks });
    log(
      `${model} threads=${options.threads} gpu=${options.gpu}: 読み込み${(loadMs / 1000).toFixed(1)}秒、${texts.length}段落${(totalMs / 1000).toFixed(1)}秒`
    );
    await save(`sweep-${model}.json`, { texts, results });
  }
  await releaseBrowserModel();
  return results;
}

globalThis.bench = { plan, extractAll, runPlan, runOne, sweepRuntime, log };
log(
  `crossOriginIsolated=${crossOriginIsolated}、Translator=${"Translator" in globalThis}、コア数=${navigator.hardwareConcurrency}`
);
showModels();
