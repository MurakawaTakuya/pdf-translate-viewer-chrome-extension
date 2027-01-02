import { watchControlKey } from "../src/viewer/control-key.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import {
  createGeminiTranslator,
  createKeyedGeminiTranslator,
} from "../src/translation/gemini.js";
import { createDocumentTranslator } from "../src/translation/document-translator.js";
import { disableNativeZoom } from "../src/viewer/native-zoom.js";
import { createPdfLoadProgress } from "../src/viewer/pdf-load-progress.js";
import {
  horizontalZoomShift,
  verticalZoomShift,
} from "../src/viewer/zoom-anchor.js";
import {
  resolvePdfSource,
  viewerDestinationUrl,
} from "../src/viewer/pdf-source.js";
import { createPaperTitle } from "../src/viewer/paper-title.js";
import { streamFixture, until } from "./helpers/stream.mjs";
import { toRuns } from "../src/pdf/math.js";
import { keepTargetLanguage } from "../src/pdf/target-language.js";
import {
  createPlamoTranslator,
  plamoCacheKey,
} from "../src/translation/plamo.js";
import {
  PLAMO_MODELS,
  modelInfo,
  modelSize,
} from "../src/translation/browser-models.js";
import { keepsSource } from "../src/translation/kept-source.js";
import { createTranslationStore } from "../src/translation/translation-store.js";
import { memoryBackend } from "./helpers/memory-store.mjs";
import { createProtectedGeminiTranslator } from "../scripts/evaluation/formats/protected-translator.js";

const viewerSource = await readFile(
  new URL("../src/viewer/viewer.js", import.meta.url),
  "utf8"
);
const element = () => {
  const classes = new Set(),
    attributes = new Map();
  return {
    value: "",
    style: { setProperty() {} },
    children: [],
    classList: {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
      contains: (name) => classes.has(name),
    },
    setAttribute: (name, value) => attributes.set(name, value),
    getAttribute: (name) => attributes.get(name),
    removeAttribute: (name) => attributes.delete(name),
    prepend(child) {
      child.parent = this;
      this.children.unshift(child);
    },
    replaceWith(next) {
      const index = this.parent.children.indexOf(this);
      this.parent.children[index] = next;
      next.parent = this.parent;
    },
    querySelector() {
      return this.children.find((child) => child.tagName === "canvas") || null;
    },
    append() {},
    appendChild() {},
    replaceChildren(...children) {
      this.children = children;
    },
    remove() {},
    querySelectorAll: () => [],
  };
};
async function viewer(
  engine = "gemini",
  localTranslator = {},
  nextSettings = null,
  savedZoom = 1,
  sourceOverride = null,
  geminiFactory = createGeminiTranslator,
  translationStore = null,
  // The in-browser PLaMo engine. complete: what the model returns;
  // missing: models not kept in the browser yet; downloads: models fetched.
  plamo = {},
  // What the browser keeps between PDFs besides the zoom, such as fitMode.
  saved = new Map()
) {
  plamo.complete ??= async () => assert.fail("PLaMo must not run in this test");
  plamo.missing ??= new Set();
  plamo.downloads ??= [];
  const savedSettings = [];
  const elements = new Map();
  const createdElements = [];
  const popupCalls = [];
  const listeners = new Map(),
    resizeObservers = [];
  const pageFrames = new Map(),
    scrollCalls = [],
    zoomSaves = [];
  const savedFiles = [];
  const placedBlocks = [];
  const nativeZoomCalls = [];
  const sourceTextCalls = [];
  // The confirmation dialog: tests choose the answer and read what was asked.
  const confirmation = { answer: true, asked: [] };
  const exportedPdfs = [];
  const tabs = {
    getCurrent: async () => ({ id: 42 }),
    setZoomSettings: async (id, settings) => {
      nativeZoomCalls.push({ id, ...settings });
    },
    setZoom: () =>
      assert.fail("PDF zoom must not set Chrome zoom or open its popover"),
  };
  let nextFrame = 0;
  const rootStyles = new Map();
  const document = {
    body: { dataset: {} },
    documentElement: {
      scrollHeight: 1000,
      clientHeight: 900,
      clientWidth: 1200,
      style: {
        setProperty: (name, value) => rootStyles.set(name, value),
        getPropertyValue: (name) => rootStyles.get(name),
      },
    },
    querySelector: (name) => {
      if (!elements.has(name)) elements.set(name, element());
      return elements.get(name);
    },
    createElement: (tagName) => {
      const el = element();
      el.tagName = tagName;
      createdElements.push(el);
      if (tagName === "canvas") el.getContext = () => ({ drawImage() {} });
      return el;
    },
    createTextNode: (textContent) => ({ textContent }),
  };
  const window = {
    addEventListener: (event, callback) =>
      listeners.set(event, [...(listeners.get(event) || []), callback]),
  };
  window.top = window;
  const context = {
    document,
    window,
    createdElements,
    savedFiles,
    exportedPdfs,
    placedBlocks,
    self: {
      indexedDB: translationStore ? {} : undefined,
      chrome: {
        tabs,
        runtime: {
          onMessage: {
            addListener: (callback) =>
              listeners.set("runtimeMessage", callback),
          },
        },
      },
    },
    location: { search: "" },
    scrollCalls,
    dispatchResize: () =>
      listeners.get("resize")?.forEach((callback) => callback()),
    dispatchScroll: () =>
      listeners.get("scroll")?.forEach((callback) => callback()),
    dispatchKey: (event) =>
      listeners.get("keydown")?.forEach((callback) => callback(event)),
    dispatchKeyUp: (event) =>
      listeners.get("keyup")?.forEach((callback) => callback(event)),
    dispatchPointerMove: (event) =>
      listeners.get("pointermove")?.forEach((callback) => callback(event)),
    dispatchWheel: (event) =>
      listeners.get("wheel")?.forEach((callback) => callback(event)),
    dispatchRuntimeMessage: (...args) =>
      listeners.get("runtimeMessage")?.(...args),
    dispatchPageFrames: () => {
      const callbacks = [...pageFrames.values()];
      pageFrames.clear();
      callbacks.forEach((callback) => callback());
    },
    requestAnimationFrame: (callback) => {
      pageFrames.set(++nextFrame, callback);
      return nextFrame;
    },
    cancelAnimationFrame: (id) => pageFrames.delete(id),
    dispatchHeaderResize: () =>
      resizeObservers.forEach((callback) => callback()),
    getComputedStyle: (el) => el.computedStyle,
    ResizeObserver: class {
      constructor(callback) {
        resizeObservers.push(callback);
      }
      observe() {}
    },
    IntersectionObserver: class {
      observe() {}
    },
    localStorage: {
      getItem: (name) =>
        name === "zoom" ? String(savedZoom) : (saved.get(name) ?? null),
      setItem(name, value) {
        saved.set(name, String(value));
        if (name === "zoom") zoomSaves.push(value);
      },
    },
    matchMedia: () => ({ addEventListener() {} }),
    devicePixelRatio: 1,
    scrollY: 0,
    scrollTo(x, y) {
      scrollCalls.push([x, y]);
      context.scrollY = y;
      window.scrollX = x;
    },
    AbortController,
    URL,
    setTimeout,
    clearTimeout,
    console: { error() {} },
    pdfjsLib: { GlobalWorkerOptions: {} },
    createSourceTextLayer: (row) => {
      sourceTextCalls.push(["create", row]);
      return {
        render: async () => {
          sourceTextCalls.push(["render", row]);
        },
        release: () => {
          sourceTextCalls.push(["release", row]);
        },
      };
    },
    // Existing numeric-wire fixtures test shared orchestration; keyed tests inject the new codec below.
    createGeminiTranslator: geminiFactory,
    createPlamoTranslator: (options) =>
      createPlamoTranslator({ ...options, complete: plamo.complete }),
    plamoCacheKey,
    releaseBrowserModel: async () => {
      plamo.released = (plamo.released || 0) + 1;
    },
    PLAMO_MODELS,
    modelInfo,
    modelSize,
    modelStatus: async (model) => ({ ready: !plamo.missing.has(model) }),
    prepareModel: async (model, { signal, onProgress }) => {
      plamo.downloads.push(model);
      onProgress({ loaded: 286e6, total: 573e6 });
      await plamo.downloading?.(signal);
      signal.throwIfAborted();
      plamo.missing.delete(model);
    },
    saveSettings: async (settings) => {
      savedSettings.push(settings);
    },
    createDocumentTranslator,
    createTranslationStore: () => translationStore,
    documentKey: async () => "document-hash",
    resolvePdfSource: sourceOverride
      ? async () => sourceOverride
      : resolvePdfSource,
    viewerDestinationUrl,
    createPaperTitle,
    disableNativeZoom,
    createPdfLoadProgress,
    createReferenceLookup: () => ({}),
    createPopup: () => ({
      close: () => popupCalls.push("close"),
      stay: () => popupCalls.push("stay"),
      contains: () => false,
    }),
    createHover: () => ({ owns: () => false, moved() {}, isPassing: false }),
    createPlacePopup: () => ({}),
    watchControlKey,
    createReferencePopup: () => ({}),
    createReturnButton: () => ({ scrolled() {} }),
    horizontalZoomShift,
    verticalZoomShift,
    toRuns,
    keepTargetLanguage,
    keepsSource,
    createCitationDialog: () => ({ open() {}, position() {} }),
    confirmDialog: async (_dialog, options) => {
      confirmation.asked.push(options);
      return confirmation.answer;
    },
    loadSettings: async () => ({
      engine,
      geminiKey: "mock-key",
      geminiModel: "gemini-3.5-flash-lite",
      localEngine: engine === "plamo" ? "plamo-3-translate-0.8b" : "chrome",
    }),
    openSettings: async () => nextSettings,
    Translator: {
      availability: async () => "available",
      create: async () => ({
        translate: async (text) => "ローカル訳: " + text,
      }),
      ...localTranslator,
    },
  };
  context.self.Translator = context.Translator;
  context.chrome = context.self.chrome;
  // Run the actual viewer orchestration. Only PDF/canvas/DOM rendering is replaced.
  const source = viewerSource
    .replace(/^import\s[\s\S]*?;\r?\n/gm, "")
    .replaceAll(
      "import.meta.url",
      JSON.stringify(new URL("../src/viewer/viewer.js", import.meta.url).href)
    )
    .replace(
      /\nload\(\);\s*$/,
      `
    const rendering = { readPagePixels, pixelScale, makeCanvas, renderPage, releasePage, viewZoom, trackSourceHover, renderRuns,
      enable() { renderPage = rendering.renderPage; releasePage = rendering.releasePage; } };
    renderPage = async () => {};
    readPageBlocks = async (r) => r.blocks;
    releasePage = () => {};
    placeBlock = (r, b) => {
      const el = elementStub();
      el._b = b;
      el.parentNode = r.dstLayer;
      el._hot = on => el.classList.toggle('hot',on);
      el.classList.add('pending');
      el.remove = () => { el.removed = true; };
      placedBlocks.push({ row: r, block: b, el });
      return el;
    };
    fillBlock = (el, b, text) => { b.ja = text; el.textContent = text; el.classList.remove('pending'); };
    saveFile = (bytes, name) => { savedFiles.push({bytes, name}); };
    exportPdf = async (mode, original, rows) => {
      exportedPdfs.push({ mode, texts: rows.map((r) => r.blocks.map((b) => b.ja ?? null)) });
      return new Uint8Array([9, 9, 9]);
    };
    return { reloadSaved: () => (savedTranslations = loadSavedTranslations()), flushSavedTranslations, state, buildRows, autoTranslateOnOpen, start, enqueue, enqueueVisiblePages, translateAll, redoBlock, translateBlockWithGemini, cancelBlockGemini, showTools, blockGeminiButton:blockGeminiBtn, redoButton:redoBtn, toggleButton:toggleBtn, tools, createdElements, savedFiles, document, element: $, resize: dispatchResize, headerResize: dispatchHeaderResize, scroll: dispatchScroll, key: dispatchKey, keyUp: dispatchKeyUp, pointerMove: dispatchPointerMove, wheel: dispatchWheel, flushPageFrames: dispatchPageFrames, scrollCalls, scrollY: () => scrollY, goToPage, updatePageNavigation, status: () => $('#status').textContent, startButton: $('#startGemini'), localButton: $('#startLocal'), settingsButton: $('#openSettings'), beginTranslation, finishZoomGesture, rendering, window, viewSelect: viewSel };
  `
    );
  context.elementStub = element;
  const api = await vm.runInNewContext(
    "(async () => {" + source + "})()",
    context
  );
  api.placedBlocks = placedBlocks;
  api.confirmation = confirmation;
  api.savedSettings = savedSettings;
  api.exportedPdfs = exportedPdfs;
  api.nativeZoomCalls = nativeZoomCalls;
  api.sourceTextCalls = sourceTextCalls;
  api.zoomSaves = zoomSaves;
  api.popupCalls = popupCalls;
  api.chrome = context.chrome;
  api.pointerDown = (event) =>
    listeners.get("pointerdown")?.forEach((callback) => callback(event));
  api.runtimeMessage = context.dispatchRuntimeMessage;
  api.state.pdf = {};
  api.state.rows = [1, 2, 3].map((index) => ({
    index,
    visible: index === 1,
    srcLayer: element(),
    dstLayer: element(),
    blocks: [
      { text: `Paragraph on page ${index}`, translate: true, colors: {} },
    ],
  }));
  api.updatePageNavigation();
  api.element("#downloadMenu").hidden = true;
  api.element("#viewerMenu").hidden = true;
  api.element("#localMenu").hidden = true;
  api.element("#geminiMenu").hidden = true;
  return api;
}
async function idle(api) {
  // WebCrypto can outlive a fixed number of event-loop turns on a busy runner.
  await until(() => !api.state.working);
}

test("protected original fallback replaces an existing local overlay and is counted in completion status", async (t) => {
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const request = JSON.parse(init.body);
    return Response.json({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [
            {
              type: "text",
              text: JSON.stringify(
                Object.fromEntries(
                  request.response_format.schema.required.map((key) => [
                    key,
                    "段落の訳文",
                  ])
                )
              ),
            },
          ],
        },
      ],
    });
  });
  const api = await viewer(
    "gemini",
    {},
    null,
    1,
    null,
    createProtectedGeminiTranslator
  );
  const block = api.state.rows[0].blocks[0];
  block.mathUncertain = true;
  block.ja = "以前のローカル訳";
  await api.start("gemini");
  await idle(api);
  assert.equal(block.ja, null);
  const overlay = api.placedBlocks.find((p) => p.block === block).el;
  assert.ok(overlay.classList.contains("off"));
  assert.match(api.status(), /1ブロックは原文/);
});
function success(input) {
  return Response.json({
    status: "completed",
    steps: [
      {
        type: "model_output",
        content: [
          {
            type: "text",
            text: JSON.stringify({
              translations: input.pages.flatMap((p) =>
                p.blocks
                  .filter((b) => b.translate_id !== undefined)
                  .map((b) => ({
                    id: b.translate_id,
                    text: "訳文 " + b.translate_id,
                  }))
              ),
            }),
          },
        ],
      },
    ],
  });
}

test("viewer translates all pages on start and renders unseen pages for export without another request", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const input = JSON.parse(JSON.parse(init.body).input);
    requests.push(input);
    return success(input);
  });
  const api = await viewer();
  await api.start("gemini");
  await idle(api);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].pages.length, 3);
  assert.equal(requests[0].translate_count, 3);
  assert.equal(requests[0].targets, undefined); // Failed separated input is not the viewer default.
  assert.equal(api.state.rows[0].blocks[0].ja, "訳文 1");
  assert.ok(!api.state.rows[2].translated);
  await api.translateAll();
  assert.equal(requests.length, 1);
  assert.ok(api.state.rows.every((r) => r.translated));
  assert.equal(api.state.rows[2].blocks[0].ja, "訳文 3");
});

test("viewer preserves Chrome local per-page translation", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("must not use API")
  );
  const api = await viewer("chrome");
  await api.start("chrome");
  await idle(api);
  assert.equal(
    api.state.rows[0].blocks[0].ja,
    "ローカル訳: Paragraph on page 1"
  );
  assert.ok(api.state.rows[2].translated);
  await api.translateAll();
  assert.ok(api.state.rows.every((r) => r.translated));
});

test("Japanese pages are kept as they are while the other pages are translated", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("must not use API")
  );
  const api = await viewer("chrome");
  const [first, second] = api.state.rows;
  first.blocks = [
    { text: "Attention Is All You Need", translate: true, colors: {} },
    {
      text: "各トークンが他の全トークンを参照する仕組みを説明する",
      translate: true,
      colors: {},
    },
  ];
  await api.start("chrome");
  await idle(api);
  assert.ok(first.translated);
  assert.ok(first.blocks.every((b) => b.ja == null && !b.translate));
  assert.equal(
    api.createdElements.filter((el) => el.className === "page-msg").length,
    0
  );
  assert.equal(second.blocks[0].ja, "ローカル訳: Paragraph on page 2");
  assert.match(api.status(), /日本語のページは原文のまま表示/);
  // Translating from Japanese makes the same blocks targets again, and no
  // page is reported as kept, including pages that were not read again.
  api.state.rows[2].keptLanguage = true;
  api.state.rows[2].languagePair = "en:ja";
  api.element("#src").value = "ja";
  api.element("#dst").value = "en";
  await api.start("chrome");
  await idle(api);
  assert.ok(api.state.rows.every((r) => !r.keptLanguage));
  assert.doesNotMatch(api.status(), /原文のまま表示/);
  assert.equal(
    first.blocks[1].ja,
    "ローカル訳: 各トークンが他の全トークンを参照する仕組みを説明する"
  );
});

test("a PDF written in Japanese sends nothing to Gemini", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("must not use API")
  );
  const api = await viewer();
  for (const row of api.state.rows)
    row.blocks = [
      {
        text: `${row.index}枚目のスライドは日本語で書かれている`,
        translate: true,
        colors: {},
      },
    ];
  await api.start("gemini");
  await idle(api);
  assert.ok(api.state.rows.every((r) => r.blocks[0].ja == null));
  assert.equal(api.status(), "日本語のPDFなので、原文のまま表示しています");
});

test("keyed Gemini viewer maps reordered properties to source blocks and shares the result with export", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls++;
    const request = JSON.parse(init.body),
      keys = Object.keys(request.response_format.schema.properties);
    const values = keys
      .map((key, i) => [key, "鍵付き訳文 " + (i + 1)])
      .reverse();
    return Response.json({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [
            { type: "text", text: JSON.stringify(Object.fromEntries(values)) },
          ],
        },
      ],
    });
  });
  const api = await viewer(
    "gemini",
    {},
    null,
    1,
    null,
    createKeyedGeminiTranslator
  );
  await api.start("gemini");
  await idle(api);
  assert.equal(api.state.rows[0].blocks[0].ja, "鍵付き訳文 1");
  await api.translateAll();
  assert.deepEqual(
    api.state.rows.map((r) => r.blocks[0].ja),
    ["鍵付き訳文 1", "鍵付き訳文 2", "鍵付き訳文 3"]
  );
  assert.equal(calls, 1);
});

test("keyed Gemini streams complete values without exposing partial strings", async (t) => {
  const f = streamFixture();
  let request;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    request = JSON.parse(init.body);
    return f.response;
  });
  const api = await viewer(
    "gemini",
    {},
    null,
    1,
    null,
    createKeyedGeminiTranslator
  );
  await api.start("gemini");
  await until(() => !!request);
  const keys = Object.keys(request.response_format.schema.properties);
  f.start();
  f.text(`{"${keys[0]}":"完成前`);
  await new Promise(setImmediate);
  assert.equal(api.placedBlocks.length, 0);
  f.text('の訳",');
  await until(() => api.state.rows[0].blocks[0].ja);
  assert.equal(api.state.rows[0].blocks[0].ja, "完成前の訳");
  assert.equal(api.state.translator.completed, false);
  f.text(
    keys
      .slice(1)
      .map((key) => JSON.stringify(key) + ':"次の訳"')
      .join(",") + "}"
  );
  f.complete();
  await idle(api);
  assert.equal(api.state.translator.completed, true);
});

test("a title that Gemini returns as written is accepted, replaces the local translation and allows export", async (t) => {
  let calls = 0;
  const api = await viewer(
    "chrome",
    {},
    null,
    1,
    null,
    createKeyedGeminiTranslator
  );
  const block = api.state.rows[0].blocks[0];
  block.text = "Learning from Images with a Predictive Architecture";
  block.kind = "heading";
  await api.start("chrome");
  await idle(api);
  const previous = block.ja;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls++;
    const request = JSON.parse(init.body),
      keys = Object.keys(request.response_format.schema.properties);
    const values = Object.fromEntries(
      keys.map((key, i) => [key, i === 0 ? block.text : "新しい訳"])
    );
    return Response.json({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [{ type: "text", text: JSON.stringify(values) }],
        },
      ],
    });
  });
  await api.start("gemini");
  await idle(api);
  // Keeping a title as written is the translator's choice, not a failure.
  assert.notEqual(previous, block.text);
  assert.equal(block.ja, block.text);
  assert.equal(api.state.translator.missingCount, 0);
  assert.equal(api.state.translator.completed, true);
  assert.equal(api.status(), "全文の翻訳が完了しました");
  assert.equal(
    api.createdElements.filter((el) => el.className === "page-msg err").length,
    0
  );
  api.element("#download").onclick();
  assert.equal(api.element("#downloadTranslated").disabled, false);
  assert.equal(calls, 1);
});

test("viewer replaces every validated member of a shared-sentence redo together", async () => {
  const api = await viewer(),
    row = api.state.rows[0],
    a = row.blocks[0],
    b = { text: "Continuation", ja: "古い続き" };
  row.blocks.push(b);
  a.ja = "古い先頭";
  const left = element(),
    right = element();
  left._b = a;
  right._b = b;
  row.blockEls = new Map([
    [a, left],
    [b, right],
  ]);
  api.state.translator = {
    retranslateBlocks: async () =>
      new Map([
        [a, "新しい先頭"],
        [b, "新しい続き"],
      ]),
  };
  await api.redoBlock(left);
  assert.equal(left.textContent, "新しい先頭");
  assert.equal(right.textContent, "新しい続き");
  assert.equal(a.ja, "新しい先頭");
  assert.equal(b.ja, "新しい続き");
});

function localPages(api, count) {
  api.state.rows = Array.from({ length: count }, (_, i) => ({
    index: i + 1,
    visible: i === 0,
    srcLayer: element(),
    dstLayer: element(),
    blocks: [{ text: `Page ${i + 1}`, translate: true, colors: {} }],
  }));
}

test("local AI translates fifteen pages ahead, advances on scrolling and reuses translated pages", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("local lookahead must not call Gemini")
  );
  const calls = [];
  const api = await viewer("chrome", {
    create: async () => ({
      translate: async (text) => {
        calls.push(text);
        return "訳 " + text;
      },
    }),
  });
  localPages(api, 30);
  await api.start("chrome");
  await idle(api);
  assert.deepEqual(
    calls,
    Array.from({ length: 16 }, (_, i) => `Page ${i + 1}`)
  );
  assert.equal(api.state.rows[15].translated, true);
  assert.ok(!api.state.rows[16].translated);
  for (const r of api.state.rows) r.visible = r.index === 10;
  api.enqueueVisiblePages();
  await idle(api);
  assert.deepEqual(
    calls.slice(16),
    Array.from({ length: 9 }, (_, i) => `Page ${i + 17}`)
  );
  assert.ok(!api.state.rows[25].translated);
  for (const r of api.state.rows) r.visible = r.index === 30;
  api.enqueueVisiblePages();
  await idle(api);
  assert.equal(calls.at(-1), "Page 30");
  assert.equal(calls.length, 26); // No read-ahead beyond the final page.
  for (const r of api.state.rows) r.visible = r.index === 1;
  api.enqueueVisiblePages();
  await idle(api);
  assert.equal(calls.length, 26);
});

test("newly visible local pages take priority over queued lookahead after a jump", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const calls = [];
  const api = await viewer("chrome", {
    create: async () => ({
      translate: async (text) => {
        calls.push(text);
        if (calls.length === 1) await gate;
        return "訳 " + text;
      },
    }),
  });
  localPages(api, 40);
  await api.start("chrome");
  for (let i = 0; i < 10 && !calls.length; i++) await new Promise(setImmediate);
  assert.deepEqual(calls, ["Page 1"]);
  for (const r of api.state.rows) r.visible = r.index === 20;
  api.enqueueVisiblePages();
  release();
  await idle(api);
  assert.equal(calls[1], "Page 20");
  assert.deepEqual(
    calls.slice(1, 17),
    Array.from({ length: 16 }, (_, i) => `Page ${i + 20}`)
  );
  assert.equal(new Set(calls).size, calls.length);
  assert.ok(!api.state.rows[35].translated);
});

test("separate buttons choose local or Gemini regardless of the legacy saved engine", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls++;
    return success(JSON.parse(JSON.parse(init.body).input));
  });
  const api = await viewer("gemini");
  await api.localButton.onclick();
  await idle(api);
  assert.equal(calls, 0);
  assert.equal(api.state.engine, "chrome");
  assert.equal(
    api.state.rows[0].blocks[0].ja,
    "ローカル訳: Paragraph on page 1"
  );
  await api.startButton.onclick();
  await idle(api);
  assert.equal(calls, 1);
  assert.equal(api.state.engine, "gemini");
  assert.equal(api.state.rows[0].blocks[0].ja, "訳文 1");
  await api.localButton.onclick();
  await idle(api);
  assert.equal(calls, 1);
  assert.equal(api.state.engine, "chrome");
  assert.equal(
    api.state.rows[0].blocks[0].ja,
    "ローカル訳: Paragraph on page 1"
  );
});

test("missing Gemini key does not prevent local translation or choose an engine automatically", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("must not use API")
  );
  const api = await viewer("gemini");
  api.state.settings.geminiKey = "";
  await api.start();
  assert.equal(api.state.engine, null);
  assert.match(api.status(), /翻訳ボタンを選んで/);
  await api.startButton.onclick();
  assert.match(api.status(), /APIキーを入力/);
  assert.equal(api.state.engine, null);
  await api.localButton.onclick();
  await idle(api);
  assert.equal(api.state.engine, "chrome");
  assert.equal(
    api.state.rows[0].blocks[0].ja,
    "ローカル訳: Paragraph on page 1"
  );
});

test("local preparation shows a stop action and keeps both engine buttons usable", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const api = await viewer("gemini", {
    availability: async () => {
      await gate;
      return "available";
    },
  });
  const pending = api.localButton.onclick();
  assert.equal(api.localButton.textContent, "中断");
  assert.equal(api.localButton.getAttribute("aria-busy"), "true");
  assert.ok(api.localButton.classList.contains("loading"));
  assert.equal(api.localButton.disabled, false);
  assert.equal(api.startButton.disabled, false);
  assert.equal(api.startButton.getAttribute("aria-busy"), "false");
  assert.ok(!api.startButton.classList.contains("loading"));
  release();
  await pending;
  await idle(api);
  assert.equal(api.localButton.textContent, "ローカルAI");
  assert.equal(api.localButton.disabled, false);
  assert.equal(api.startButton.disabled, false);
});

test("saving Gemini settings does not start a request or switch local translation", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("must not use API")
  );
  const api = await viewer(
    "chrome",
    {},
    { geminiKey: "new-mock-key", geminiModel: "another-model" }
  );
  await api.localButton.onclick();
  await idle(api);
  await api.settingsButton.onclick();
  assert.equal(api.state.engine, "chrome");
  assert.equal(api.state.settings.geminiModel, "another-model");
});

test("failed local switch preserves the existing Gemini result for unseen pages and export", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls++;
    return success(JSON.parse(JSON.parse(init.body).input));
  });
  const api = await viewer("gemini", {
    availability: async () => "unavailable",
  });
  await api.startButton.onclick();
  await idle(api);
  await api.localButton.onclick();
  assert.match(api.status(), /未対応/);
  assert.equal(api.state.engine, "gemini");
  assert.equal(api.state.translationAbort.signal.aborted, false);
  await api.translateAll();
  assert.ok(api.state.rows.every((r) => r.translated));
  assert.equal(calls, 1);
});

test("viewer rejects incomplete output and export without additional requests", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json({ status: "incomplete", steps: [] });
  });
  const api = await viewer();
  await api.start("gemini");
  await idle(api);
  assert.equal(calls, 1);
  assert.ok(api.state.rows[0].failed);
  assert.ok(api.state.rows.every((r) => !r.translated && !r.blocks[0].ja));
  await assert.rejects(api.translateAll());
  assert.equal(calls, 1);
  assert.match(api.status(), /失敗|エラー/);
  assert.equal(api.startButton.disabled, false);
  assert.equal(api.startButton.getAttribute("aria-busy"), "false");
  // A failure of the whole document is reported once in the status, with a
  // retry, and not on the pages.
  assert.equal(
    api.createdElements.filter((el) => el.className === "page-msg err").length,
    0
  );
  const retry = api.createdElements.find(
    (el) => el.textContent === "全文を再試行"
  );
  assert.ok(retry);
  await retry.onclick();
  await idle(api);
  assert.equal(calls, 2);
});

test("missing-only retry button repairs one paragraph and reuses the full result for export", async (t) => {
  let calls = 0,
    release,
    started;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const repairStarted = new Promise((resolve) => {
    started = resolve;
  });
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const input = JSON.parse(JSON.parse(init.body).input);
    calls++;
    if (calls === 2) {
      started();
      await gate;
    }
    const translations = input.pages.flatMap((p) =>
      p.blocks
        .filter(
          (b) =>
            b.translate_id !== undefined && (calls > 1 || b.translate_id !== 2)
        )
        .map((b) => ({
          id: b.translate_id,
          text: calls === 1 ? "初回訳 " + b.translate_id : "補完した訳文",
        }))
    );
    return Response.json({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [{ type: "text", text: JSON.stringify({ translations }) }],
        },
      ],
    });
  });
  const api = await viewer();
  await api.startButton.onclick();
  await idle(api);
  assert.equal(calls, 1);
  assert.equal(api.state.translator.missingCount, 1);
  assert.ok(api.state.rows.every((r) => !r.blocks[0].ja));
  await assert.rejects(api.translateAll());
  assert.equal(calls, 1);
  const retry = api.createdElements.find(
    (e) => e.textContent === "この1段落を再翻訳"
  );
  assert.ok(retry);
  const repairing = retry.onclick();
  await retry.onclick(); // A second click cannot start another request.
  await repairStarted;
  assert.equal(calls, 2);
  assert.equal(api.startButton.getAttribute("aria-busy"), "true");
  release();
  await repairing;
  await idle(api);
  await api.translateAll();
  assert.deepEqual(
    api.state.rows.map((r) => r.blocks[0].ja),
    ["初回訳 1", "補完した訳文", "初回訳 3"]
  );
  assert.equal(calls, 2);
  assert.equal(api.state.translator.missingCount, 0);
  assert.equal(api.startButton.disabled, false);
});

test("restart aborts the old request and only displays the new result", async (t) => {
  let calls = 0,
    started;
  const firstStarted = new Promise((resolve) => {
    started = resolve;
  });
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const input = JSON.parse(JSON.parse(init.body).input);
    calls++;
    if (calls === 1) {
      started();
      await new Promise((_, reject) =>
        init.signal.addEventListener(
          "abort",
          () => reject(init.signal.reason),
          { once: true }
        )
      );
    }
    return success(input);
  });
  const api = await viewer();
  await api.start("gemini");
  await firstStarted;
  await api.start("gemini");
  await idle(api);
  assert.equal(calls, 2);
  assert.equal(api.state.rows[0].blocks[0].ja, "訳文 1");
  assert.ok(!api.state.rows[0].failed);
  assert.equal(api.status(), "全文の翻訳が完了しました");
});

test("start button stays busy during the full request and returns to normal on completion", async (t) => {
  let release, started;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const requestStarted = new Promise((resolve) => {
    started = resolve;
  });
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    started();
    await gate;
    return success(JSON.parse(JSON.parse(init.body).input));
  });
  const api = await viewer();
  await api.start("gemini");
  await requestStarted;
  assert.equal(api.startButton.disabled, false);
  assert.equal(api.startButton.textContent, "中断");
  assert.ok(api.startButton.classList.contains("loading"));
  assert.equal(api.startButton.getAttribute("aria-busy"), "true");
  assert.equal(api.localButton.disabled, false);
  assert.equal(api.localButton.getAttribute("aria-busy"), "false");
  assert.ok(!api.localButton.classList.contains("loading"));
  release();
  await idle(api);
  assert.equal(api.startButton.disabled, false);
  assert.equal(api.startButton.textContent, "Gemini");
  assert.ok(!api.startButton.classList.contains("loading"));
  assert.equal(api.localButton.disabled, false);
});

test("failed local translator preparation releases the start button", async () => {
  const api = await viewer("chrome", {
    availability: async () => "unavailable",
  });
  await api.start("chrome");
  assert.match(api.status(), /未対応/);
  assert.equal(api.startButton.disabled, false);
  assert.equal(api.startButton.getAttribute("aria-busy"), "false");
});

test("completion of an older task cannot clear the current loading indicator", async () => {
  const api = await viewer();
  api.state.engine = "gemini";
  const finishOld = api.beginTranslation();
  api.state.translationVersion++;
  const finishNew = api.beginTranslation();
  finishOld();
  assert.equal(api.startButton.disabled, false);
  finishNew();
  assert.equal(api.startButton.disabled, false);
});

test("both PDF canvases render above display density and rerender after zooming", async () => {
  const api = await viewer();
  const renders = [];
  const r = {
    vp: { width: 800, height: 1100 },
    left: element(),
    right: element(),
    page: {
      render: (options) => {
        renders.push(options);
        return { promise: Promise.resolve() };
      },
    },
  };
  api.window.devicePixelRatio = 1;
  await api.rendering.renderPage(r);
  assert.equal(r.srcCanvas.width, 1200);
  assert.equal(r.srcCanvas.height, 1650);
  assert.equal(r.srcCanvas.style.width, "800px");
  assert.equal(r.left.children[0].width, r.right.children[0].width);
  assert.equal(r.left.children[0].height, r.right.children[0].height);
  assert.equal(renders[0].transform[0], 1.5);
  await api.rendering.renderPage(r);
  assert.equal(renders.length, 1);

  api.state.zoom = 1.25;
  await api.rendering.renderPage(r);
  assert.equal(renders.length, 2);
  assert.equal(r.srcCanvas.width, 1500);
  assert.equal(r.srcCanvas.height, 2062);
  assert.equal(r.srcCanvas.style.width, "800px");
  assert.equal(api.sourceTextCalls.filter(([op]) => op === "create").length, 1);
  assert.equal(api.sourceTextCalls.filter(([op]) => op === "render").length, 2);
  api.rendering.releasePage(r);
  assert.equal(api.sourceTextCalls.at(-1)[0], "release");
});

test("source text can receive pointer events while block hover follows zoomed page coordinates", async () => {
  const api = await viewer(),
    changes = [];
  const a = { x0: 10, x1: 100, top: 20, bottom: 80 };
  const b = { x0: 10, x1: 100, top: 100, bottom: 180 };
  const row = {
    left: element(),
    vp: { width: 500, height: 700 },
    blockEls: new Map([
      [a, { _hot: (on) => changes.push(["a", on]) }],
      [b, { _hot: (on) => changes.push(["b", on]) }],
    ]),
  };
  row.left.getBoundingClientRect = () => ({
    left: -40,
    top: 60,
    width: 1000,
    height: 1400,
  });
  api.rendering.trackSourceHover(row);
  const move = (x, y) =>
    row.left.onpointermove({
      clientX: -40 + x * 2,
      clientY: 60 + y * 2,
      preventDefault: () => assert.fail("must preserve native text selection"),
    });
  move(30, 40);
  move(30, 45);
  move(30, 140);
  row.left.onpointerleave();
  assert.deepEqual(changes, [
    ["a", true],
    ["a", false],
    ["b", true],
    ["b", false],
  ]);
});

test("native viewer handoff replies before the receiving MIME frame can be destroyed", async () => {
  const order = [];
  let complete;
  const gate = new Promise((resolve) => {
    complete = resolve;
  });
  const api = await viewer("gemini", {}, null, 1, {
    originalUrl: "https://arxiv.org/pdf/2301.08243",
    tabId: 42,
    fallback: async () => {
      order.push("frame handoff");
      await gate;
    },
  });
  const result = api.runtimeMessage(
    { type: "openNativeViewer" },
    {},
    (reply) => {
      assert.equal(reply.ok, true);
      order.push("accepted");
    }
  );
  assert.equal(result, undefined); // No asynchronous message port to outlive the frame.
  assert.deepEqual(order, ["accepted"]);
  await until(() => order.length === 2);
  assert.deepEqual(order, ["accepted", "frame handoff"]);
  assert.deepEqual(api.nativeZoomCalls.at(-1), {
    id: 42,
    mode: "automatic",
    scope: "per-origin",
  });
  complete();
});

test("a rejected native handoff reports its error in the surviving viewer after acknowledgement", async () => {
  const api = await viewer("gemini", {}, null, 1, {
    originalUrl: "https://arxiv.org/pdf/2301.08243",
    tabId: 42,
    fallback: async () => {
      throw new Error("handoff failed");
    },
  });
  let acknowledged = false;
  api.runtimeMessage({ type: "openNativeViewer" }, {}, () => {
    acknowledged = true;
  });
  assert.equal(acknowledged, true);
  await until(() => (api.status() || "").includes("handoff failed"));
  assert.match(api.status(), /通常のビューアへの切り替えに失敗/);
});

test("high DPI and single-page display increase density while respecting the canvas budget", async () => {
  const api = await viewer();
  const r = { vp: { width: 800, height: 1100 } };
  api.window.devicePixelRatio = 2;
  assert.equal(api.rendering.pixelScale(r), 3);
  api.viewSelect.value = "orig";
  api.state.fit = 2;
  assert.equal(
    api.rendering.pixelScale({ vp: { width: 200, height: 300 } }),
    6
  );
  api.viewSelect.value = "both";
  api.state.zoom = 3;
  const scale = api.rendering.pixelScale(r);
  assert.ok(scale < 9);
  const canvas = api.rendering.makeCanvas(r.vp, scale);
  assert.ok(canvas.width * canvas.height <= 2 ** 24);
});

function fitFixture(api) {
  const pages = api.element("#pages"),
    header = api.element("header");
  pages.clientWidth = 1200;
  pages.getBoundingClientRect = () => ({
    left: -(api.window.scrollX || 0),
    top: 60 - api.scrollY(),
    width: 1200,
    height: 2200,
  });
  pages.computedStyle = {
    paddingLeft: "14px",
    paddingRight: "14px",
    paddingTop: "12px",
  };
  header.height = 60;
  header.getBoundingClientRect = () => ({
    top: 0,
    bottom: header.height,
    height: header.height,
  });
  api.element("#pageNumber").select = () => {};
  api.element("#pageNumber").blur = () => {
    api.document.activeElement = null;
    api.element("#pageNumber").onblur();
  };
  for (const [i, row] of api.state.rows.entries()) {
    row.vp = { width: 500, height: 700 };
    for (const [side, visible] of [
      ["left", "orig"],
      ["right", "ja"],
    ]) {
      row[side] = {
        getBoundingClientRect: () =>
          api.document.body.dataset.view ===
          (visible === "orig" ? "ja" : "orig")
            ? { top: 0, bottom: 0, height: 0 }
            : {
                top: 80 + i * 720 - api.scrollY(),
                bottom: 780 + i * 720 - api.scrollY(),
                height: 700,
              },
      };
    }
  }
}
const near = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test("width fit accounts for two pages and their gap, and follows single-side view changes", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("zoom must not call translation API")
  );
  const api = await viewer();
  fitFixture(api);
  api.element("#fitWidth").onclick();
  near(api.rendering.viewZoom() * (500 * 2 + 12), 1200 - 28);
  assert.equal(api.element("#fitWidth").getAttribute("aria-pressed"), "true");
  assert.equal(api.element("#fitHeight").getAttribute("aria-pressed"), "false");
  api.viewSelect.value = "orig";
  api.viewSelect.onchange();
  near(api.rendering.viewZoom() * 500, 1200 - 28);
  api.viewSelect.value = "ja"; // The left page was visible before this change.
  api.viewSelect.onchange();
  near(api.rendering.viewZoom() * 500, 1200 - 28);
  api.element("#pages").clientWidth = 1600;
  api.resize();
  near(api.rendering.viewZoom() * 500, 1600 - 28);
});

test("height fit uses the page at the viewport and subtracts toolbar and margins", async () => {
  const api = await viewer();
  fitFixture(api);
  api.state.rows[0].left.getBoundingClientRect = () => ({
    top: -800,
    bottom: -100,
  });
  api.state.rows[1].left.getBoundingClientRect = () => ({
    top: -90,
    bottom: 910,
  });
  api.state.rows[1].vp.height = 1000;
  api.element("#fitHeight").onclick();
  near(api.rendering.viewZoom() * 1000, 900 - 60 - 24);
  assert.equal(api.element("#fitHeight").getAttribute("aria-pressed"), "true");
  api.element("header").height = 120;
  api.headerResize();
  assert.equal(
    api.document.documentElement.style.getPropertyValue("--toolbar-height"),
    "120px"
  );
  near(api.rendering.viewZoom() * 1000, 900 - 120 - 24);
  api.document.documentElement.clientHeight = 600;
  api.resize();
  near(api.rendering.viewZoom() * 1000, 600 - 120 - 24);
});

test("manual zoom exits fit mode and steps to the nearest preset from a fractional fit", async () => {
  const api = await viewer();
  fitFixture(api);
  api.document.documentElement.clientHeight = 588; // (588 - 60 - 24) / 700 = 72%.
  api.element("#fitHeight").onclick();
  near(api.state.zoom, 0.72);
  api.element("#zoomIn").onclick();
  near(api.state.zoom, 0.75);
  assert.equal(api.state.fitMode, null);
  assert.equal(api.element("#fitHeight").getAttribute("aria-pressed"), "false");
  api.resize();
  near(api.state.zoom, 0.75);
  api.element("#fitHeight").onclick();
  api.element("#zoomOut").onclick();
  near(api.state.zoom, 0.67);
  api.element("#fitWidth").onclick();
  api.element("#zoomReset").onclick();
  assert.equal(api.state.zoom, 1);
  assert.equal(api.state.fitMode, null);
  assert.equal(api.element("#zoomLabel").textContent, "100%");
});

test("the fit chosen in one PDF is used for the next one until the zoom is changed by hand", async () => {
  const saved = new Map();
  const open = () =>
    viewer(
      "gemini",
      {},
      null,
      1,
      null,
      createGeminiTranslator,
      null,
      {},
      saved
    );
  const first = await open();
  assert.equal(first.state.fitMode, null);
  fitFixture(first);
  first.element("#fitHeight").onclick();
  assert.equal(saved.get("fitMode"), "height");
  const second = await open();
  assert.equal(second.state.fitMode, "height");
  assert.equal(
    second.element("#fitHeight").getAttribute("aria-pressed"),
    "true"
  );
  fitFixture(second);
  second.element("#fitWidth").onclick();
  assert.equal((await open()).state.fitMode, "width");
  second.element("#zoomIn").onclick();
  assert.equal((await open()).state.fitMode, null);
  saved.set("fitMode", "diagonal"); // never trust a stored value
  assert.equal((await open()).state.fitMode, null);
});

test("scrolling with the Cmd or Ctrl key held never zooms, while a pinch does", async () => {
  const api = await viewer();
  fitFixture(api);
  const scrolled = [];
  api.window.scrollBy = (x, y) => scrolled.push([x, y]);
  let prevented = 0;
  const wheel = (changes) => {
    api.wheel({
      ctrlKey: false,
      metaKey: false,
      deltaX: 0,
      deltaY: -40,
      deltaMode: 0,
      preventDefault: () => prevented++,
      ...changes,
    });
    api.flushPageFrames();
    api.finishZoomGesture();
  };
  // The browser scrolls by itself, also with Cmd.
  wheel({ metaKey: true });
  wheel({});
  assert.equal(api.state.zoom, 1);
  assert.equal(prevented, 0);
  // A pinch comes as a wheel event with ctrlKey, but without the key.
  wheel({ ctrlKey: true });
  const pinched = api.state.zoom;
  assert.ok(pinched > 1);
  // With the key the browser would not scroll.
  api.key({ key: "Control", ctrlKey: true });
  wheel({ ctrlKey: true });
  wheel({ ctrlKey: true, deltaX: 3, deltaY: 2, deltaMode: 1 });
  assert.equal(api.state.zoom, pinched);
  assert.deepEqual(scrolled, [
    [0, -40],
    [48, 32],
  ]);
  api.keyUp({ key: "Control" });
  // The key went to another frame: the pointer tells that it is held.
  api.pointerMove({ ctrlKey: true });
  wheel({ ctrlKey: true });
  assert.equal(api.state.zoom, pinched);
  api.pointerMove({ ctrlKey: false });
  wheel({ ctrlKey: true });
  assert.ok(api.state.zoom > pinched);
});

test("Cmd and the plus key zoom in on English and Japanese keyboards", async () => {
  const api = await viewer();
  fitFixture(api);
  const press = (key, code, modifiers = { metaKey: true }) => {
    api.state.zoom = 1;
    let prevented = false;
    api.key({
      key,
      code,
      preventDefault: () => (prevented = true),
      ...modifiers,
    });
    return [api.state.zoom > 1, prevented];
  };
  assert.deepEqual(press("=", "Equal"), [true, true]);
  assert.deepEqual(press("+", "Equal"), [true, true]);
  assert.deepEqual(press("+", "Semicolon"), [true, true]);
  // The plus of a Japanese keyboard without Shift.
  assert.deepEqual(press(";", "Semicolon"), [true, true]);
  assert.deepEqual(press(";", "Semicolon", {}), [false, false]);
  assert.deepEqual(press(":", "Quote"), [false, false]);
});

test("a popup stays on the screen while the page under it is zoomed", async () => {
  const api = await viewer();
  fitFixture(api);
  api.popupCalls.length = 0;
  api.element("#zoomIn").onclick();
  api.wheel({ ctrlKey: true, deltaY: -40, deltaMode: 0, preventDefault() {} });
  api.flushPageFrames();
  api.finishZoomGesture();
  assert.deepEqual(api.popupCalls, ["stay", "stay"]);
});

test("only the translation offers to show the original of a block", async () => {
  const api = await viewer(),
    row = api.state.rows[0],
    b = row.blocks[0],
    el = element();
  Object.assign(el, { _b: b, _row: row, parentNode: row.dstLayer });
  row.srcLayer = element();
  b.ja = "訳文";
  api.state.settings.geminiKey = "mock-key";
  api.showTools(el);
  assert.equal(api.toggleButton.hidden, false);
  api.showTools(el, true); // over the original page
  assert.equal(api.toggleButton.hidden, true);
  assert.equal(api.blockGeminiButton.hidden, false);
  api.showTools(el);
  api.toggleButton.onclick();
  assert.equal(b.hidden, true);
  assert.equal(api.toggleButton.textContent, "訳を表示");
  assert.equal(api.toggleButton.hidden, false);
});

test("page arrows and page input move through the original PDF page numbers without translation requests", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("navigation must not call translation API")
  );
  const api = await viewer();
  fitFixture(api);
  const input = api.element("#pageNumber");
  assert.equal(input.value, "1");
  assert.equal(api.element("#pageTotal").textContent, "3");
  assert.equal(api.element("#prevPage").disabled, true);
  api.element("#nextPage").onclick();
  assert.equal(api.state.currentPage, 2);
  near(api.scrollCalls.at(-1)[1], 800 - 60 - 12);
  assert.equal(input.value, "2");
  api.element("#prevPage").onclick();
  assert.equal(api.state.currentPage, 1);
  api.document.activeElement = input;
  input.value = "3";
  input.onkeydown({ key: "Enter", preventDefault() {} });
  assert.equal(api.state.currentPage, 3);
  assert.equal(api.element("#nextPage").disabled, true);
  input.value = "999";
  input.onkeydown({ key: "Enter", preventDefault() {} });
  assert.equal(input.value, "3");
  const scrolls = api.scrollCalls.length;
  for (const value of ["", "abc", "1.5"]) {
    input.value = value;
    input.onkeydown({ key: "Enter", preventDefault() {} });
    assert.equal(input.value, "3");
  }
  input.value = "1";
  input.onkeydown({ key: "Escape", preventDefault() {} });
  assert.equal(input.value, "3");
  assert.equal(api.scrollCalls.length, scrolls);
  api.viewSelect.value = "ja";
  api.viewSelect.onchange();
  api.goToPage(2); // The hidden original page must not be used for scrolling.
  near(api.scrollCalls.at(-1)[1], 800 - 60 - 12);
});

test("page counter follows the most visible page while preserving an input being edited", async () => {
  const api = await viewer();
  fitFixture(api);
  // Move page 1 behind the toolbar and show most of page 2.
  api.state.rows[0].left.getBoundingClientRect = () => ({
    top: -660,
    bottom: 40,
  });
  api.state.rows[1].left.getBoundingClientRect = () => ({
    top: 60,
    bottom: 760,
  });
  api.state.rows[2].left.getBoundingClientRect = () => ({
    top: 780,
    bottom: 1480,
  });
  api.scroll();
  api.scroll();
  api.flushPageFrames();
  assert.equal(api.state.currentPage, 2);
  assert.equal(api.element("#pageNumber").value, "2");
  const input = api.element("#pageNumber");
  api.document.activeElement = input;
  input.value = "1";
  api.state.rows[1].left.getBoundingClientRect = () => ({
    top: -660,
    bottom: 40,
  });
  api.state.rows[2].left.getBoundingClientRect = () => ({
    top: 60,
    bottom: 760,
  });
  api.scroll();
  api.flushPageFrames();
  assert.equal(api.state.currentPage, 3);
  assert.equal(input.value, "1");
  input.blur();
  assert.equal(input.value, "3");
});

test("page navigation keeps height fit when the destination page has a different size", async () => {
  const api = await viewer();
  fitFixture(api);
  api.state.rows[1].vp.height = 1000;
  api.element("#fitHeight").onclick();
  api.element("#nextPage").onclick();
  assert.equal(api.state.currentPage, 2);
  assert.equal(api.state.fitMode, "height");
  near(api.rendering.viewZoom() * 1000, 900 - 60 - 24);
  api.state.pdf = null;
  api.state.rows = [];
  api.updatePageNavigation();
  assert.equal(api.element("#pageNumber").disabled, true);
  assert.equal(api.element("#prevPage").disabled, true);
  assert.equal(api.element("#nextPage").disabled, true);
  assert.equal(api.goToPage(1), false);
});

test("download menu offers the original only before translation and saves its exact bytes", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("saving must not start translation")
  );
  const api = await viewer();
  const bytes = new Uint8Array([37, 80, 68, 70]);
  api.state.pdf.getData = async () => bytes;
  api.state.name = "paper.pdf";
  api.element("#download").onclick();
  assert.equal(api.element("#downloadMenu").hidden, false);
  assert.equal(api.element("#downloadOriginal").disabled, false);
  assert.equal(api.element("#downloadTranslated").disabled, true);
  assert.equal(api.element("#downloadBoth").disabled, true);
  await api.element("#downloadTranslated").onclick();
  assert.equal(api.savedFiles.length, 0);
  await api.element("#downloadBoth").onclick();
  assert.equal(api.savedFiles.length, 0);
  await api.element("#downloadOriginal").onclick();
  assert.equal(api.savedFiles.length, 1);
  assert.equal(api.savedFiles[0].bytes, bytes);
  assert.equal(api.savedFiles[0].name, "paper.pdf");
  assert.equal(api.element("#downloadMenu").hidden, true);
  assert.equal(api.state.enabled, false);
});

test("a translation with paragraphs left untranslated is saved as shown after a confirmation", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls++;
    const request = JSON.parse(init.body),
      keys = Object.keys(request.response_format.schema.properties);
    // The second paragraph never arrives.
    return Response.json({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [
            {
              type: "text",
              text: JSON.stringify({ [keys[0]]: "訳 1", [keys[2]]: "訳 3" }),
            },
          ],
        },
      ],
    });
  });
  const api = await viewer(
    "gemini",
    {},
    null,
    1,
    null,
    createKeyedGeminiTranslator
  );
  api.state.pdf.getData = async () => new Uint8Array([37, 80, 68, 70]);
  api.state.name = "paper.pdf";
  await api.start("gemini");
  await idle(api);
  assert.equal(api.state.translator.missingCount, 1);
  api.element("#download").onclick();
  assert.equal(api.element("#downloadTranslated").disabled, false);
  assert.equal(api.element("#downloadBoth").disabled, false);
  // Declining keeps everything as it is.
  api.confirmation.answer = false;
  await api.element("#downloadTranslated").onclick();
  assert.equal(api.confirmation.asked.length, 1);
  assert.match(api.confirmation.asked[0].message, /1段落が翻訳できていません/);
  assert.equal(api.exportedPdfs.length, 0);
  assert.equal(api.savedFiles.length, 0);
  assert.equal(api.state.exporting, false);
  // Agreeing saves what is shown: the missing paragraph stays the original.
  api.confirmation.answer = true;
  await api.element("#downloadTranslated").onclick();
  assert.equal(api.confirmation.asked.length, 2);
  // (Compared as JSON: the rows were collected inside the viewer's context.)
  assert.equal(
    JSON.stringify(api.exportedPdfs),
    JSON.stringify([{ mode: "ja", texts: [["訳 1"], [null], ["訳 3"]] }])
  );
  assert.equal(api.savedFiles.length, 1);
  assert.equal(api.savedFiles[0].name, "paper_ja.pdf");
  assert.equal(api.status(), "保存しました（1段落は翻訳できていないままです）");
  // Saving sends nothing and leaves the failure in place for a later repair.
  assert.equal(calls, 1);
  assert.equal(api.state.translator.missingCount, 1);
  assert.equal(api.state.exporting, false);
  // While the file is being written, the page's repair button sends nothing:
  // the translation must not change under the save.
  const retry = api.createdElements.find((el) =>
    /\d+段落(?:だけ|を)再翻訳$/.test(el.textContent || "")
  );
  assert.ok(retry);
  api.state.exporting = true;
  await retry.onclick();
  assert.equal(calls, 1);
  assert.match(api.status(), /保存が終わってから再翻訳/);
  api.state.exporting = false;
  await retry.onclick();
  await idle(api);
  assert.equal(calls, 2);
});

test("translated download choices become available after local translation", async () => {
  const api = await viewer();
  await api.localButton.onclick();
  await idle(api);
  api.element("#download").onclick();
  assert.equal(api.element("#downloadOriginal").disabled, false);
  assert.equal(api.element("#downloadTranslated").disabled, false);
  assert.equal(api.element("#downloadBoth").disabled, false);
});

test("missing Gemini output does not enable translated downloads or resend on save", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [
            { type: "text", text: '{"translations":[{"id":1,"text":"訳文"}]}' },
          ],
        },
      ],
    });
  });
  const api = await viewer();
  await api.startButton.onclick();
  await idle(api);
  api.element("#download").onclick();
  assert.equal(api.element("#downloadTranslated").disabled, true);
  assert.equal(api.element("#downloadBoth").disabled, true);
  await api.element("#downloadBoth").onclick();
  assert.equal(calls, 1);
  assert.equal(api.savedFiles.length, 0);
});

test("keyboard shortcuts and pinch adjust PDF zoom while leaving the toolbar size unchanged", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("zoom must not call translation API")
  );
  const api = await viewer();
  fitFixture(api);
  let prevented = 0;
  const event = (key, modifiers = {}) => ({
    key,
    ctrlKey: true,
    preventDefault: () => {
      prevented++;
    },
    ...modifiers,
  });
  api.key(event("+"));
  near(api.state.zoom, 1.1);
  assert.equal(api.element("#zoomLabel").textContent, "110%");
  api.key(event("-", { ctrlKey: false, metaKey: true }));
  near(api.state.zoom, 1);
  api.wheel({
    ctrlKey: true,
    deltaY: -100,
    deltaMode: 0,
    preventDefault: () => {
      prevented++;
    },
  });
  api.flushPageFrames();
  near(api.state.zoom, Math.exp(0.7));
  assert.equal(api.element("#zoomLabel").textContent, "201%");
  api.key(event("0"));
  assert.equal(api.state.zoom, 1);
  assert.equal(api.element("header").height, 60);
  api.key(event("+", { target: { closest: () => true } }));
  assert.equal(api.state.zoom, 1);
  assert.equal(prevented, 5);
  api.element("#zoomIn").onclick();
  api.element("#zoomOut").onclick();
  api.element("#zoomReset").onclick();
  assert.deepEqual(api.nativeZoomCalls, [
    { id: 42, mode: "disabled", scope: "per-tab" },
  ]);
});

test("pinching only transforms the existing page until idle, then renders once and preserves the pointer anchor", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("pinch must not call translation API")
  );
  const api = await viewer();
  fitFixture(api);
  api.document.documentElement.clientWidth = 450;
  api.viewSelect.value = "orig";
  api.document.body.dataset.view = "orig";
  api.state.fit = 1;
  api.rendering.enable();
  let renders = 0,
    geometryReads = 0;
  const left = element(),
    right = element();
  left.getBoundingClientRect = () => {
    geometryReads++;
    const scale = Number(
      api.document.documentElement.style.getPropertyValue("--zoom")
    );
    return {
      left: 14 - (api.window.scrollX || 0),
      top: 72 - api.scrollY(),
      width: 500 * scale,
      height: 700 * scale,
    };
  };
  const row = {
    index: 1,
    visible: true,
    left,
    right,
    vp: { width: 500, height: 700 },
    page: {
      render: () => {
        renders++;
        return { promise: Promise.resolve() };
      },
    },
  };
  api.state.rows = [row];
  await api.rendering.renderPage(row);
  api.flushPageFrames();
  const saves = api.zoomSaves.length,
    scrolls = api.scrollCalls.length;
  const before = left.getBoundingClientRect(),
    clientX = 250,
    clientY = 300;
  const anchorX = (clientX - before.left) / before.width,
    anchorY = (clientY - before.top) / before.height;
  const target = {
    closest: (selector) => (selector === ".page" ? left : null),
  };
  api.wheel({
    ctrlKey: true,
    deltaY: -10,
    deltaMode: 0,
    clientX,
    clientY,
    target,
    preventDefault() {},
  });
  api.flushPageFrames();
  const reads = geometryReads;
  for (let i = 0; i < 20; i++) {
    api.wheel({
      ctrlKey: true,
      deltaY: -2,
      deltaMode: 0,
      clientX,
      clientY,
      target,
      preventDefault() {},
    });
    api.flushPageFrames();
  }
  assert.equal(renders, 1); // No PDF rendering during the gesture.
  assert.equal(geometryReads, reads); // No per-frame page geometry reads.
  assert.equal(api.zoomSaves.length, saves);
  assert.equal(api.scrollCalls.length, scrolls);
  assert.match(
    api.element("#pages").style.transform,
    /^translate\(.+px, .+px\) scale\(/
  );
  assert.equal(api.element("#pages").classList.contains("zoom-preview"), true);
  assert.equal(
    api.document.documentElement.style.getPropertyValue("--zoom"),
    1
  );
  near(api.state.zoom, Math.exp(0.35));
  await new Promise((resolve) => setTimeout(resolve, 190)); // Verify automatic idle completion.
  assert.equal(renders, 2);
  assert.equal(api.element("#pages").style.transform, "");
  assert.equal(api.element("#pages").classList.contains("zoom-preview"), false);
  assert.equal(api.zoomSaves.length, saves + 1);
  assert.equal(api.scrollCalls.length, scrolls + 1);
  const after = left.getBoundingClientRect();
  near(after.left + after.width * anchorX, clientX);
  near(after.top + after.height * anchorY, clientY);
  assert.ok(row.srcCanvas.width > 750);
});

test("superseded PDF renders are cancelled and old waiters receive the latest canvas", async () => {
  const api = await viewer(),
    tasks = [];
  const row = {
    visible: true,
    vp: { width: 500, height: 700 },
    left: element(),
    right: element(),
    page: {
      render: () => {
        let resolve, reject;
        const promise = new Promise((yes, no) => {
          resolve = yes;
          reject = no;
        });
        const task = {
          promise,
          resolve,
          cancelled: false,
          cancel() {
            this.cancelled = true;
            const error = new Error("cancelled");
            error.name = "RenderingCancelledException";
            reject(error);
          },
        };
        tasks.push(task);
        return task;
      },
    },
  };
  const first = api.rendering.renderPage(row);
  api.state.zoom = 2;
  const latest = api.rendering.renderPage(row);
  assert.equal(tasks[0].cancelled, true);
  tasks[1].resolve();
  await Promise.all([first, latest]);
  assert.equal(row.srcCanvas.width, 1500);
  assert.equal(row.left.children.length, 1);
  assert.equal(
    api.createdElements.filter((el) => el.tagName === "canvas")[0].width,
    0
  );
});

test("a render interrupted by pinching waits for gesture completion instead of failing translation", async () => {
  const api = await viewer(),
    tasks = [];
  fitFixture(api);
  api.rendering.enable();
  const row = {
    index: 1,
    visible: true,
    busy: true,
    vp: { width: 500, height: 700 },
    left: element(),
    right: element(),
    page: {
      render: () => {
        let resolve, reject;
        const promise = new Promise((yes, no) => {
          resolve = yes;
          reject = no;
        });
        const task = {
          promise,
          resolve,
          cancel() {
            const e = new Error("cancelled");
            e.name = "RenderingCancelledException";
            reject(e);
          },
        };
        tasks.push(task);
        return task;
      },
    },
  };
  row.left.getBoundingClientRect = () => ({
    left: 14,
    top: 72,
    width: 500,
    height: 700,
    bottom: 772,
  });
  row.right.getBoundingClientRect = () => ({
    left: 526,
    top: 72,
    width: 500,
    height: 700,
    bottom: 772,
  });
  api.state.rows = [row];
  const pending = api.rendering.renderPage(row);
  api.wheel({ ctrlKey: true, deltaY: -50, deltaMode: 0, preventDefault() {} });
  api.flushPageFrames();
  await new Promise(setImmediate);
  assert.equal(tasks.length, 1);
  api.finishZoomGesture();
  await until(() => tasks.length === 2);
  tasks[1].resolve();
  await pending;
  assert.ok(row.srcCanvas.width > 750);
});

test("Gemini streams completed paragraphs while unfinished paragraphs stay English and export stays disabled", async (t) => {
  const f = streamFixture();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls++;
    const request = JSON.parse(init.body);
    assert.equal(request.stream, true);
    assert.equal(JSON.parse(request.input).pages.length, 3);
    return f.response;
  });
  const api = await viewer();
  api.state.rows[0].blocks.push({
    text: "Another paragraph",
    translate: true,
    colors: {},
  });
  await api.startButton.onclick();
  await until(() => calls === 1);
  f.start();
  f.text('{"translations":[{"id":1,"text":"未完');
  await new Promise(setImmediate);
  assert.equal(api.placedBlocks.length, 0); // No overlay: the original PDF remains visible.
  assert.equal(api.state.rows[0].blocks[0].ja, null);
  f.text('成ではなく完成した訳"},');
  await until(() => api.state.rows[0].blocks[0].ja);
  assert.equal(api.placedBlocks.length, 1);
  assert.equal(api.state.rows[0].blocks[1].ja, null);
  assert.equal(api.state.rows[0].translated, false);
  assert.equal(api.startButton.getAttribute("aria-busy"), "true");
  api.element("#download").onclick();
  assert.equal(api.element("#downloadOriginal").disabled, false);
  assert.equal(api.element("#downloadTranslated").disabled, true);
  assert.equal(api.element("#downloadBoth").disabled, true);
  await api.element("#downloadTranslated").onclick();
  assert.equal(api.savedFiles.length, 0);
  assert.equal(calls, 1);
  // Scroll to another page before the full request completes.
  for (const row of api.state.rows) row.visible = row.index === 2;
  api.enqueueVisiblePages();
  f.text('{"id":3,"text":"移動先の訳"},');
  await until(() => api.state.rows[1].blocks[0].ja === "移動先の訳");
  assert.equal(api.state.rows[1].translated, false);
  f.text('{"id":2,"text":"次の段落"},{"id":4,"text":"最終ページ"}]}');
  await new Promise(setImmediate);
  assert.equal(api.state.translator.completed, false);
  assert.equal(api.startButton.getAttribute("aria-busy"), "true");
  f.complete();
  await idle(api);
  await api.translateAll();
  assert.equal(api.state.translator.completed, true);
  assert.ok(api.state.rows.every((row) => row.translated));
  assert.equal(api.state.rows[0].blocks[1].ja, "次の段落");
  assert.equal(api.state.rows[2].blocks[0].ja, "最終ページ");
  assert.equal(api.startButton.getAttribute("aria-busy"), "false");
  api.element("#download").onclick();
  assert.equal(api.element("#downloadTranslated").disabled, false);
  assert.equal(calls, 1);
});

test("invalid final Gemini stream removes provisional overlays and cannot enable translated export or resend", async (t) => {
  const f = streamFixture();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return f.response;
  });
  const api = await viewer();
  await api.startButton.onclick();
  f.start();
  f.text('{"translations":[{"id":1,"text":"暫定訳"},');
  await until(() => api.state.rows[0].blocks[0].ja === "暫定訳");
  const provisional = api.placedBlocks[0].el;
  f.text('{"id":1,"text":"重複した訳"}]}');
  f.complete();
  await idle(api);
  assert.equal(api.state.translator.completed, false);
  assert.equal(api.state.rows[0].blocks[0].ja, null);
  assert.equal(provisional.removed, true);
  assert.ok(api.state.rows.every((r) => !r.translated));
  assert.match(api.status(), /重複/);
  api.element("#download").onclick();
  assert.equal(api.element("#downloadTranslated").disabled, true);
  await api.element("#downloadTranslated").onclick();
  assert.equal(api.savedFiles.length, 0);
  assert.equal(calls, 1);
});

test("restarting streamed translation cancels its reader and clears old provisional translations", async (t) => {
  const old = streamFixture(),
    next = streamFixture();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () =>
    ++calls === 1 ? old.response : next.response
  );
  const api = await viewer();
  await api.start("gemini");
  old.start();
  old.text('{"translations":[{"id":1,"text":"古い暫定訳"},');
  await until(() => api.state.rows[0].blocks[0].ja === "古い暫定訳");
  await api.start("gemini");
  await until(() => old.cancelled);
  assert.equal(api.state.rows[0].blocks[0].ja, null);
  next.start();
  next.text(
    '{"translations":[{"id":1,"text":"新しい訳"},{"id":2,"text":"新しい訳2"},{"id":3,"text":"新しい訳3"}]}'
  );
  next.complete();
  await idle(api);
  assert.equal(api.state.rows[0].blocks[0].ja, "新しい訳");
  assert.equal(api.state.translator.completed, true);
  assert.equal(calls, 2);
  assert.equal(api.startButton.getAttribute("aria-busy"), "false");
});

test("centered and pointer-based zoom previews match the final layout without a horizontal snap", async (t) => {
  for (const scenario of [
    { name: "margins remain", initial: 1, target: 1.25, scroll: 0 },
    { name: "cross into overflow", initial: 1, target: 1.9, scroll: 0 },
    { name: "shrink back into margins", initial: 2, target: 1.2, scroll: 200 },
    { name: "already overflowing", initial: 2, target: 2.5, scroll: 200 },
    {
      name: "pointer in the side margin",
      initial: 1,
      target: 1.9,
      scroll: 0,
      pointer: 980,
    },
  ])
    await t.test(scenario.name, async () => {
      const api = await viewer();
      fitFixture(api);
      api.document.documentElement.clientWidth = 1000;
      const pages = api.element("#pages");
      pages.clientWidth = 1000;
      pages.getBoundingClientRect = () => ({
        left: -(api.window.scrollX || 0),
        top: 60 - api.scrollY(),
        width: 1000,
        height: 2200,
      });
      api.viewSelect.value = "orig";
      api.document.body.dataset.view = "orig";
      api.state.fit = 1;
      api.state.zoom = scenario.initial;
      api.document.documentElement.style.setProperty(
        "--zoom",
        scenario.initial
      );
      api.window.scrollX = scenario.scroll;
      const left = element(),
        right = element(),
        rowElement = element();
      left.getBoundingClientRect = () => {
        const scale = Number(
          api.document.documentElement.style.getPropertyValue("--zoom")
        );
        const width = 600 * scale,
          height = 800 * scale,
          top = 72 - api.scrollY();
        return {
          left:
            14 +
            (parseFloat(rowElement.style.width) * scale - width) / 2 -
            (api.window.scrollX || 0),
          top,
          width,
          height,
          bottom: top + height,
        };
      };
      api.state.rows = [
        {
          index: 1,
          element: rowElement,
          visible: true,
          left,
          right,
          vp: { width: 600, height: 800 },
        },
      ];
      api.resize();
      const before = left.getBoundingClientRect(),
        clientX = scenario.pointer || 750,
        clientY = 350;
      const x = (clientX - before.left) / before.width,
        y = (clientY - before.top) / before.height;
      const target = {
        closest: (selector) =>
          selector === ".page" && !scenario.pointer ? left : null,
      };
      // Split across frames to exercise a continuous gesture and the width threshold.
      for (let i = 0; i < 2; i++) {
        api.wheel({
          ctrlKey: true,
          deltaMode: 0,
          deltaY: -Math.log(scenario.target / scenario.initial) / 2 / 0.007,
          clientX,
          clientY,
          target,
          preventDefault() {},
        });
        api.flushPageFrames();
      }
      const match = /^translate\((.+)px, (.+)px\) scale\((.+)\)$/.exec(
        pages.style.transform
      );
      const shift = Number(match[1]),
        shiftY = Number(match[2]),
        scale = Number(match[3]);
      const previewLeft = clientX + (before.left - clientX) * scale + shift;
      const previewTop = clientY + (before.top - clientY) * scale + shiftY;
      assert.ok(
        previewTop <= 72 + 1e-8,
        "shrinking must not create a blank area above the first PDF page"
      );
      if (600 * scenario.target <= 972)
        near(previewLeft + (600 * scenario.target) / 2, 500);
      else if (scenario.initial === 1)
        near(
          previewLeft,
          clientX + (14 - clientX) * ((600 * scenario.target) / 972)
        );
      api.finishZoomGesture();
      const after = left.getBoundingClientRect();
      near(after.left, previewLeft);
      near(after.top, previewTop);
      near(after.left + after.width * x, clientX + shift);
      near(after.top + after.height * y, clientY + shiftY);
      assert.ok(
        api.scrollY() >= -1e-8,
        "the final anchor must not require scrolling above the document"
      );
      if (600 * scenario.target <= 972) near(api.window.scrollX, 0);
      assert.equal(pages.style.transform, "");
    });
});

test("saved 70% startup centers the pair seam and both single-page views using explicit CSS pixel widths", async () => {
  const api = await viewer("gemini", {}, null, 0.7);
  fitFixture(api);
  api.document.documentElement.clientWidth = 2048;
  api.element("#pages").clientWidth = 2048;
  api.state.rows = [];
  api.state.pdf = {
    numPages: 1,
    getPage: async () => ({
      getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
    }),
  };
  await api.buildRows();
  const row = api.state.rows[0];
  const assertCentered = (view) => {
    const zoom = api.rendering.viewZoom();
    assert.match(row.element.style.width, /^[\d.]+px$/);
    const rowWidth = parseFloat(row.element.style.width) * zoom;
    const pageWidth = parseFloat(row.left.style.width) * zoom;
    const contentWidth =
      view === "both" ? pageWidth * 2 + 12 * zoom : pageWidth;
    near(rowWidth, 2048 - 28);
    const contentLeft = 14 + (rowWidth - contentWidth) / 2;
    const center =
      view === "both"
        ? contentLeft + pageWidth + 6 * zoom
        : contentLeft + pageWidth / 2;
    near(center, 1024);
    assert.ok(contentLeft > 14);
  };
  assertCentered("both");
  for (const view of ["orig", "ja", "both"]) {
    api.viewSelect.value = view;
    api.viewSelect.onchange();
    assertCentered(view);
  }
  api.document.documentElement.clientWidth = 1800;
  api.element("#pages").clientWidth = 1800;
  api.resize();
  near(
    parseFloat(row.element.style.width) * api.rendering.viewZoom(),
    1800 - 28
  );
});

test("two-page view lays single-language pages out in pairs at the two-column scale", async () => {
  const api = await viewer("gemini", {}, null, 0.7);
  fitFixture(api);
  api.document.documentElement.clientWidth = 2048;
  api.element("#pages").clientWidth = 2048;
  api.state.rows = [];
  api.state.pdf = {
    numPages: 3,
    getPage: async () => ({
      getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
    }),
  };
  await api.buildRows();
  for (const row of api.state.rows)
    row.left.getBoundingClientRect = row.right.getBoundingClientRect = () => ({
      top: 80,
      bottom: 880,
      height: 800,
    });
  const pages = api.element("#pages"),
    button = api.element("#spread"),
    row = api.state.rows[0];
  const pageWidth = parseFloat(row.left.style.width);
  // "Both" already uses two columns, so the button is unavailable there. It
  // is not a disabled element, so that hovering it shows the reason.
  assert.equal(button.getAttribute("aria-disabled"), "true");
  assert.match(
    button.getAttribute("data-tip"),
    /「原文のみ」「翻訳後のみ」で使えます/
  );
  assert.equal(button.title, ""); // The slow native tooltip is not used here.
  assert.ok(!button.disabled);
  button.onclick();
  assert.equal(api.document.body.dataset.spread, undefined);
  assert.equal(api.state.spread, false);
  api.viewSelect.value = "orig";
  api.viewSelect.onchange();
  assert.equal(button.getAttribute("aria-disabled"), "false");
  assert.equal(button.title, "2ページを横に並べて表示");
  assert.equal(button.getAttribute("data-tip"), undefined);
  assert.equal(button.getAttribute("aria-pressed"), "false");
  const single = api.rendering.viewZoom();
  button.onclick();
  assert.equal(api.document.body.dataset.spread, "on");
  assert.equal(button.getAttribute("aria-pressed"), "true");
  // Two pages share the width, as in "both": no single-page enlargement.
  near(api.rendering.viewZoom(), 0.7);
  assert.ok(single > api.rendering.viewZoom());
  for (const r of api.state.rows)
    near(parseFloat(r.element.style.width), pageWidth);
  assert.equal(pages.style.justifyContent, "center");
  // Fit to width uses the pair, not one page.
  api.element("#fitWidth").onclick();
  near((pageWidth * 2 + 12) * api.rendering.viewZoom(), 2048 - 28);
  // Once the pair is wider than the window, it stays reachable from the left.
  api.element("#zoomIn").onclick();
  assert.equal(pages.style.justifyContent, "start");
  api.element("#zoomReset").onclick();
  assert.equal(pages.style.justifyContent, "center");
  // The translated side pairs up the same way.
  api.viewSelect.value = "ja";
  api.document.body.dataset.view = "ja";
  api.state.enabled = true; // Showing translations must not start a request here.
  api.viewSelect.onchange();
  assert.equal(api.document.body.dataset.spread, "on");
  near(parseFloat(row.element.style.width), pageWidth);
  // "Both" returns to one page per row and keeps the choice for later.
  api.viewSelect.value = "both";
  api.viewSelect.onchange();
  assert.equal(api.document.body.dataset.spread, undefined);
  assert.equal(button.getAttribute("aria-disabled"), "true");
  assert.equal(pages.style.justifyContent, "");
  near(
    parseFloat(row.element.style.width) * api.rendering.viewZoom(),
    2048 - 28
  );
  api.viewSelect.value = "orig";
  api.viewSelect.onchange();
  assert.equal(api.document.body.dataset.spread, "on");
  button.onclick();
  assert.equal(api.document.body.dataset.spread, undefined);
  // The zoom was reset to 100% above: one page fills the width again.
  near(api.rendering.viewZoom(), single / 0.7);
});

test("two-page view moves one pair at a time and stops at the last pair", async () => {
  const api = await viewer();
  fitFixture(api);
  api.viewSelect.value = "orig";
  api.viewSelect.onchange();
  api.element("#spread").onclick();
  assert.equal(api.state.currentPage, 1);
  api.element("#nextPage").onclick();
  assert.equal(api.state.currentPage, 3);
  // Page 3 stands alone in the last pair of a three-page PDF.
  assert.equal(api.element("#nextPage").disabled, true);
  api.element("#prevPage").onclick();
  assert.equal(api.state.currentPage, 1);
  assert.equal(api.element("#prevPage").disabled, true);
  // With four pages, the last pair starts at page 3 as well.
  api.state.rows.push({ ...api.state.rows[2], index: 4 });
  api.state.pdf = { numPages: 4 };
  api.goToPage(3);
  assert.equal(api.element("#nextPage").disabled, true);
  api.goToPage(2);
  assert.equal(api.element("#nextPage").disabled, false);
  // One page at a time again once the two-page view is off.
  api.element("#spread").onclick();
  api.goToPage(1);
  api.element("#nextPage").onclick();
  assert.equal(api.state.currentPage, 2);
});

test("vertical zoom limit uses the document start rather than the currently pointed page", async () => {
  const api = await viewer();
  fitFixture(api);
  api.viewSelect.value = "orig";
  api.document.body.dataset.view = "orig";
  api.state.fit = 1;
  const first = element(),
    second = element();
  first.getBoundingClientRect = () => ({
    left: 350,
    top: -500,
    bottom: 200,
    width: 500,
    height: 700,
  });
  second.getBoundingClientRect = () => ({
    left: 350,
    top: 300,
    bottom: 1000,
    width: 500,
    height: 700,
  });
  api.state.rows = [
    { index: 1, left: first, right: first, vp: { width: 500, height: 700 } },
    { index: 2, left: second, right: second, vp: { width: 500, height: 700 } },
  ];
  api.wheel({
    ctrlKey: true,
    deltaMode: 0,
    deltaY: -Math.log(0.9) / 0.007,
    clientX: 600,
    clientY: 400,
    target: { closest: (selector) => (selector === ".page" ? second : null) },
    preventDefault() {},
  });
  api.flushPageFrames();
  const match = /^translate\((.+)px, (.+)px\) scale\((.+)\)$/.exec(
    api.element("#pages").style.transform
  );
  near(Number(match[2]), 0); // Page two must keep following the pointer while the document start is above the viewport.
  near(Number(match[3]), 0.9);
  api.finishZoomGesture();
});

test("opening a PDF automatically translates to Japanese locally exactly once without Gemini calls", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("automatic translation must stay local")
  );
  const options = [];
  const api = await viewer("gemini", {
    create: async (opts) => {
      options.push(opts);
      return { translate: async (text) => "自動訳 " + text };
    },
  });
  api.element("#dst").value = "ko"; // A remembered manual target must not change the automatic Japanese default.
  await api.autoTranslateOnOpen();
  await idle(api);
  assert.equal(api.state.engine, "chrome");
  assert.equal(options[0].sourceLanguage, "en");
  assert.equal(options[0].targetLanguage, "ja");
  assert.equal(api.state.rows[0].blocks[0].ja, "自動訳 Paragraph on page 1");
  await api.autoTranslateOnOpen();
  assert.equal(options.length, 1);
});
test("automatic translation respects opt-out, existing Japanese source, and an explicit engine choice", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("no implicit Gemini calls")
  );
  for (const mode of ["off", "Japanese source", "manual choice"]) {
    const api = await viewer();
    if (mode === "off") api.state.settings.autoTranslate = false;
    if (mode === "Japanese source") api.element("#src").value = "ja";
    if (mode === "manual choice") {
      api.state.settings.geminiKey = "";
      await api.startButton.onclick(); // Even an unsuccessful explicit choice takes precedence.
    }
    await api.autoTranslateOnOpen();
    await idle(api);
    assert.equal(api.state.engine, null);
    assert.equal(api.state.enabled, false);
  }
});
test("unavailable local AI leaves the PDF readable without an automatic Gemini fallback", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("no paid fallback")
  );
  const api = await viewer("gemini", {
    availability: async () => "unavailable",
  });
  await api.autoTranslateOnOpen();
  assert.equal(api.state.engine, null);
  assert.equal(api.state.enabled, false);
  assert.match(api.status(), /未対応/);
});

test("local to Gemini keeps current overlays and replaces only completed incoming blocks", async (t) => {
  const f = streamFixture();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return f.response;
  });
  const api = await viewer();
  api.state.rows[0].blocks.push({
    text: "Second paragraph",
    translate: true,
    colors: {},
  });
  await api.localButton.onclick();
  await idle(api);
  const old = api.state.rows.flatMap((r) => r.blocks.map((b) => b.ja));
  const overlays = api.placedBlocks.map((entry) => entry.el);
  await api.startButton.onclick();
  await until(() => calls === 1);
  assert.deepEqual(
    api.state.rows.flatMap((r) => r.blocks.map((b) => b.ja)),
    old
  );
  assert.equal(api.placedBlocks.length, 4);
  f.start();
  f.text('{"translations":[{"id":1,"text":"Geminiの新しい訳"},');
  await until(() => api.state.rows[0].blocks[0].ja === "Geminiの新しい訳");
  assert.equal(overlays[0].textContent, "Geminiの新しい訳");
  assert.equal(api.state.rows[0].blocks[1].ja, old[1]);
  assert.equal(api.state.rows[1].blocks[0].ja, old[2]);
  api.element("#download").onclick();
  assert.equal(api.element("#downloadTranslated").disabled, true);
  f.text(
    '{"id":2,"text":"新しい訳2"},{"id":3,"text":"新しい訳3"},{"id":4,"text":"新しい訳4"}]}'
  );
  f.complete();
  await idle(api);
  await api.translateAll();
  assert.deepEqual(
    api.state.rows.flatMap((r) => r.blocks.map((b) => b.ja)),
    ["Geminiの新しい訳", "新しい訳2", "新しい訳3", "新しい訳4"]
  );
  assert.equal(api.placedBlocks.length, 4);
  assert.ok(overlays.every((el) => !el.removed));
});

test("Gemini to local keeps the previous translation until each local result arrives", async (t) => {
  let first, second;
  const firstGate = new Promise((resolve) => {
      first = resolve;
    }),
    secondGate = new Promise((resolve) => {
      second = resolve;
    });
  t.mock.method(globalThis, "fetch", async (_url, init) =>
    success(JSON.parse(JSON.parse(init.body).input))
  );
  const api = await viewer("gemini", {
    create: async () => ({
      translate: async (text) => {
        if (text.endsWith("1")) await firstGate;
        if (text.endsWith("2")) await secondGate;
        return "切替後のローカル訳 " + text;
      },
    }),
  });
  await api.startButton.onclick();
  await idle(api);
  await api.translateAll();
  const old = api.state.rows.map((r) => r.blocks[0].ja),
    overlays = api.placedBlocks.map((entry) => entry.el);
  await api.localButton.onclick();
  assert.deepEqual(
    api.state.rows.map((r) => r.blocks[0].ja),
    old
  );
  first();
  await until(() => api.state.rows[0].blocks[0].ja.startsWith("切替後"));
  assert.equal(api.state.rows[1].blocks[0].ja, old[1]);
  second();
  await idle(api);
  assert.ok(api.state.rows.every((r) => r.blocks[0].ja.startsWith("切替後")));
  assert.equal(api.placedBlocks.length, 3);
  assert.ok(overlays.every((el) => !el.removed));
});

test("invalid Gemini replacement restores the previous local text without exposing English or enabling export", async (t) => {
  const f = streamFixture();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return f.response;
  });
  const api = await viewer();
  await api.localButton.onclick();
  await idle(api);
  const old = api.state.rows.map((r) => r.blocks[0].ja),
    overlays = api.placedBlocks.map((entry) => entry.el);
  await api.startButton.onclick();
  await until(() => calls === 1);
  f.start();
  f.text('{"translations":[{"id":1,"text":"暫定のGemini訳"},');
  await until(() => api.state.rows[0].blocks[0].ja === "暫定のGemini訳");
  f.text('{"id":1,"text":"重複した訳"}]}');
  f.complete();
  await idle(api);
  assert.deepEqual(
    api.state.rows.map((r) => r.blocks[0].ja),
    old
  );
  assert.deepEqual(
    overlays.map((el) => el.textContent),
    old
  );
  assert.ok(overlays.every((el) => !el.removed));
  api.element("#download").onclick();
  assert.equal(api.element("#downloadTranslated").disabled, true);
});

test("changing the language pair clears previous text rather than showing a translation in the wrong language", async (t) => {
  const f = streamFixture();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return f.response;
  });
  const api = await viewer();
  await api.localButton.onclick();
  await idle(api);
  api.element("#dst").value = "ko";
  await api.startButton.onclick();
  await until(() => calls === 1);
  assert.ok(api.state.rows.every((r) => r.blocks[0].ja === null));
  f.start();
  f.text(
    '{"translations":[{"id":1,"text":"첫째"},{"id":2,"text":"둘째"},{"id":3,"text":"셋째"}]}'
  );
  f.complete();
  await idle(api);
});

test("viewer button opts into Scholar on a fresh default PDF document and reports rejected switches", async () => {
  const url = "https://arxiv.org/pdf/2301.08243",
    messages = [];
  const api = await viewer("chrome", {}, null, 1, {
    originalUrl: url,
    tabId: 42,
    fallback: async () =>
      assert.fail("must reload for Scholar to recheck fragment"),
  });
  api.chrome.webNavigation = {
    getFrame: async () => ({ url: url + "#page=3&toolbar=0&gsr=0" }),
  };
  api.chrome.runtime.sendMessage = async (msg) => {
    messages.push(msg);
    return { ok: true };
  };
  await api.element("#openOriginal").onclick();
  assert.equal(messages[0].url, url + "#page=3");
  assert.equal(messages[0].reload, true);
  assert.equal(messages[0].handoff, false);
  let accepted;
  api.runtimeMessage({ type: "openDefaultViewer" }, {}, (reply) => {
    accepted = reply.ok;
  });
  assert.equal(accepted, true);
  await until(() => messages.length === 2);
  assert.equal(messages[1].url, url + "#page=3");
  assert.equal(messages[1].reload, true);
  assert.equal(messages[1].handoff, false);
  api.runtimeMessage({ type: "openChromeViewer" }, {}, () => {});
  await until(() => messages.length === 3);
  assert.equal(messages[2].url, url + "#page=3&toolbar=0&gsr=0");
  assert.equal(messages[2].reload, true);
  assert.equal(messages[2].handoff, false);
  api.chrome.runtime.sendMessage = async () => ({ ok: false, error: "failed" });
  await api.element("#openOriginal").onclick();
  assert.match(api.status(), /failed/);
});

test("Gemini validation details expose problem pages, original text and withheld output locally", async (t) => {
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const request = JSON.parse(init.body),
      keys = Object.keys(request.response_format.schema.properties);
    return Response.json({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [
            {
              type: "text",
              text: JSON.stringify(
                Object.fromEntries(
                  keys.map((key, i) => [
                    key,
                    ["引用が欠落", "番号が違う [9]", "問題のない訳"][i],
                  ])
                )
              ),
            },
          ],
        },
      ],
    });
  });
  const api = await viewer(
    "gemini",
    {},
    null,
    1,
    null,
    createKeyedGeminiTranslator
  );
  api.state.rows[0].blocks[0].text = "Prior work [4,5,18].";
  api.state.rows[1].blocks[0].text = "Later work [7].";
  await api.start("gemini");
  await idle(api);
  const issues = api.state.translator.issues;
  assert.equal(issues.length, 2);
  assert.deepEqual(
    issues.map(({ page, block, reason }) => [page, block, reason]),
    [
      [1, 1, "citation"],
      [2, 1, "citation"],
    ]
  );
  const shown = () =>
    api.createdElements.map((el) => el.textContent || "").join("\n");
  const banners = () =>
    api.createdElements.filter((el) => el.className === "page-msg err");
  // Only the visible first page was handled: it lists its own block alone.
  assert.equal(banners().length, 1);
  assert.match(shown(), /1: 引用番号（\[12\]など）が原文と合わない/);
  assert.match(shown(), /原文: Prior work \[4,5,18\]/);
  assert.match(shown(), /採用しなかった訳文: 引用が欠落/);
  assert.doesNotMatch(shown(), /原文: Later work/);
  const mark = (row) =>
    api.placedBlocks.find((p) => p.block === row.blocks[0])?.el;
  assert.ok(mark(api.state.rows[0]).classList.contains("issue"));
  assert.equal(mark(api.state.rows[0]).getAttribute("data-issue"), "1");
  assert.equal(
    mark(api.state.rows[0]).title,
    "引用番号（[12]など）が原文と合わない"
  );
  // The status offers the repair and the pages that have a problem.
  const statusButtons = api.createdElements
    .filter((el) => el.tagName === "button" && !el.className)
    .map((el) => el.textContent);
  assert.ok(statusButtons.includes("この2段落を再翻訳"));
  assert.ok(statusButtons.includes("2"));
  // The second page shows its own block once it is handled.
  api.enqueue(api.state.rows[1]);
  await idle(api);
  assert.equal(banners().length, 2);
  assert.match(shown(), /原文: Later work \[7\]/);
  assert.ok(mark(api.state.rows[1]).classList.contains("issue"));
  // A page without a problem gets neither a banner nor a mark.
  api.enqueue(api.state.rows[2]);
  await idle(api);
  assert.equal(banners().length, 2);
  assert.ok(api.state.rows[2].failed);
  assert.ok(!mark(api.state.rows[2])?.classList.contains("issue"));
  // The status is reported once: handling more pages does not bring a closed
  // status back.
  api.createdElements.find((el) => el.className === "status-close").onclick();
  assert.equal(api.status(), "");
  api.enqueue(api.state.rows[2]);
  await idle(api);
  assert.equal(api.status(), "");
  // A closed banner is not shown again for the same failure.
  const first = banners()[0];
  const close = api.createdElements.find(
    (el) => el.className === "page-msg-close"
  );
  close.onclick();
  api.enqueue(api.state.rows[0]);
  await idle(api);
  assert.equal(banners().length, 2);
  assert.ok(first);
  assert.ok(mark(api.state.rows[0]).classList.contains("issue"));
  issues[0].reason = "tampered";
  assert.equal(api.state.translator.issues[0].reason, "citation");
  assert.equal(api.state.translator.completed, false);
});

test("a problem block on a page opened after the failure shows the translation it still has", async (t) => {
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const request = JSON.parse(init.body),
      keys = Object.keys(request.response_format.schema.properties);
    // The citations of pages 2 and 3 are dropped.
    return Response.json({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [
            {
              type: "text",
              text: JSON.stringify(
                Object.fromEntries(keys.map((key) => [key, "引用のない訳"]))
              ),
            },
          ],
        },
      ],
    });
  });
  const api = await viewer(
    "gemini",
    {},
    null,
    1,
    null,
    createKeyedGeminiTranslator
  );
  const [, second, third] = api.state.rows;
  for (const row of [second, third]) {
    row.blocks[0].text = `Prior work on page ${row.index} [4].`;
    row.blocks[0].ja = "前のローカル訳";
  }
  api.state.translationPair = "en:ja"; // The earlier translation is kept.
  second.srcCanvas = {}; // The image of page 2 is already there.
  await api.start("gemini");
  await idle(api);
  const mark = (row) =>
    api.placedBlocks.find((p) => p.block === row.blocks[0])?.el;
  assert.equal(mark(second), undefined);
  api.enqueue(second);
  api.enqueue(third);
  await idle(api);
  // The block shows what a save would write, with its mark.
  assert.equal(second.blocks[0].ja, "前のローカル訳");
  assert.equal(mark(second).textContent, "前のローカル訳");
  assert.ok(mark(second).classList.contains("issue"));
  assert.equal(mark(second).getAttribute("data-issue"), "1");
  assert.equal(mark(second)._unfilled, false);
  // Without the page image, it is drawn when the page is rendered.
  assert.equal(mark(third)._unfilled, true);
  assert.ok(mark(third).classList.contains("issue"));
});

test("automatic local work can switch to Gemini without waiting for an old local promise", async (t) => {
  let releaseLocal,
    releaseGemini,
    localSignal,
    requestSignal,
    destroyed = 0;
  const localGate = new Promise((resolve) => {
    releaseLocal = resolve;
  });
  const geminiGate = new Promise((resolve) => {
    releaseGemini = resolve;
  });
  const localCalls = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    requestSignal = init.signal;
    assert.equal(localSignal.aborted, true);
    await geminiGate;
    return success(JSON.parse(JSON.parse(init.body).input));
  });
  const api = await viewer("chrome", {
    create: async ({ signal }) => {
      localSignal = signal;
      return {
        destroy: () => destroyed++,
        translate: async (text, options) => {
          assert.equal(options.signal, signal);
          localCalls.push(text);
          if (text.endsWith("2")) await localGate; // Deliberately ignore abort to test stale work isolation.
          return "ローカル完了 " + text;
        },
      };
    },
  });
  await api.autoTranslateOnOpen();
  await until(() => localCalls.length === 2);
  const old = api.state.rows[0].blocks[0].ja;
  assert.equal(api.startButton.disabled, false);
  await api.startButton.onclick();
  await until(() => !!requestSignal);
  assert.equal(destroyed, 1);
  assert.equal(api.state.rows[0].blocks[0].ja, old);
  assert.equal(api.startButton.textContent, "中断");
  releaseLocal();
  await new Promise(setImmediate);
  assert.equal(api.startButton.getAttribute("aria-busy"), "true");
  assert.equal(localCalls.length, 2);
  releaseGemini();
  await idle(api);
  assert.equal(api.state.rows[0].blocks[0].ja, "訳文 1");
  assert.equal(api.state.engine, "gemini");
  assert.equal(api.status(), "全文の翻訳が完了しました");
});

test("pressing the active local button stops lookahead, preserves completed text and prevents scroll restart", async () => {
  let release,
    signal,
    destroyed = 0;
  const gate = new Promise((resolve) => {
      release = resolve;
    }),
    calls = [];
  const api = await viewer("chrome", {
    create: async (options) => {
      signal = options.signal;
      return {
        destroy: () => destroyed++,
        translate: async (text) => {
          calls.push(text);
          if (text.endsWith("2")) await gate;
          return "保持する訳 " + text;
        },
      };
    },
  });
  await api.localButton.onclick();
  await until(() => calls.length === 2);
  const old = api.state.rows[0].blocks[0].ja;
  let cancelledRender = 0;
  for (const row of api.state.rows) {
    row.left = element();
    row.right = element();
  }
  const ahead = api.state.rows[1];
  const canvas = { tagName: "canvas", width: 1200, height: 1600, remove() {} };
  ahead.left.children.push(canvas);
  ahead.srcCanvas = canvas;
  ahead.renderTask = { cancel: () => cancelledRender++ };
  api.rendering.enable();
  await api.localButton.onclick();
  assert.equal(signal.aborted, true);
  assert.equal(destroyed, 1);
  assert.equal(api.state.enabled, false);
  assert.equal(api.state.working, false);
  assert.equal(ahead.srcCanvas, null);
  assert.equal(canvas.width, 0);
  assert.equal(canvas.height, 0);
  assert.equal(cancelledRender, 1);
  assert.equal(api.localButton.textContent, "ローカルAI");
  assert.match(api.status(), /中断しました/);
  api.enqueueVisiblePages();
  release();
  await new Promise(setImmediate);
  assert.equal(calls.length, 2);
  assert.equal(api.state.rows[0].blocks[0].ja, old);
  assert.equal(api.state.rows[1].blocks[0].ja, null);
  assert.match(api.status(), /中断しました/);
  await assert.rejects(api.translateAll(), /中断/);
});

test("stopping local initialization aborts creation and destroys a late-created model", async () => {
  let release,
    options,
    destroyed = 0,
    calls = 0;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const api = await viewer("chrome", {
    create: async (next) => {
      options = next;
      await gate;
      return {
        destroy: () => destroyed++,
        translate: async () => {
          calls++;
          return "遅い訳";
        },
      };
    },
  });
  const pending = api.localButton.onclick();
  await until(() => !!options);
  await api.localButton.onclick();
  assert.equal(options.signal.aborted, true);
  release();
  await pending;
  assert.equal(destroyed, 1);
  assert.equal(calls, 0);
  assert.equal(api.state.translator, null);
  assert.equal(api.state.enabled, false);
  assert.equal(api.localButton.getAttribute("aria-busy"), "false");
  assert.match(api.status(), /中断しました/);
});

test("switching an active Gemini request to local aborts it and rejects its late response", async (t) => {
  let release, signal;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    signal = init.signal;
    await gate;
    return success(JSON.parse(JSON.parse(init.body).input));
  });
  const api = await viewer();
  await api.startButton.onclick();
  await until(() => !!signal);
  await api.localButton.onclick();
  await idle(api);
  const local = api.state.rows.map((row) => row.blocks[0].ja);
  assert.equal(signal.aborted, true);
  assert.equal(api.state.engine, "chrome");
  release();
  await new Promise(setImmediate);
  assert.deepEqual(
    api.state.rows.map((row) => row.blocks[0].ja),
    local
  );
  assert.equal(api.status(), "先読み範囲の翻訳が完了しました");
});

test("pressing the active Gemini button cancels streaming without starting another request", async (t) => {
  const f = streamFixture();
  let calls = 0,
    signal;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls++;
    signal = init.signal;
    return f.response;
  });
  const api = await viewer();
  await api.startButton.onclick();
  await until(() => !!signal);
  f.start();
  f.text('{"translations":[{"id":1,"text":"暫定の訳"},');
  await until(() => api.state.rows[0].blocks[0].ja === "暫定の訳");
  await api.startButton.onclick();
  await until(() => f.cancelled);
  assert.equal(signal.aborted, true);
  assert.equal(calls, 1);
  assert.equal(api.state.rows[0].blocks[0].ja, null);
  assert.equal(api.startButton.textContent, "Gemini");
  assert.equal(api.startButton.getAttribute("aria-busy"), "false");
  assert.match(api.status(), /中断しました/);
});

test("completed Gemini batches stay visible after cancel and same-model restart sends only uncached blocks", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const request = JSON.parse(init.body);
    requests.push(request);
    if (requests.length === 2)
      await new Promise((_resolve, reject) =>
        init.signal.addEventListener(
          "abort",
          () => reject(init.signal.reason),
          { once: true }
        )
      );
    const input = JSON.parse(request.input),
      output = Object.fromEntries(
        input.pages.flatMap((p) =>
          p.blocks
            .filter((b) => b.translate_id)
            .map((b) => [b.translate_id, "確定訳 " + b.text])
        )
      );
    return Response.json({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [{ type: "text", text: JSON.stringify(output) }],
        },
      ],
    });
  });
  const api = await viewer("gemini", {}, null, 1, null, (options) =>
    createKeyedGeminiTranslator({ ...options, batchLimits: { maxTargets: 1 } })
  );
  await api.localButton.onclick();
  await idle(api);
  const oldOverlay = api.state.rows[0].blockEls.get(
    api.state.rows[0].blocks[0]
  );
  assert.match(oldOverlay.textContent, /ローカル訳/);
  await api.startButton.onclick();
  await until(() => requests.length === 2);
  const first = api.state.rows[0].blocks[0],
    text = first.ja;
  assert.match(text, /確定訳/);
  await until(() => oldOverlay.textContent === text);
  await api.startButton.onclick();
  assert.equal(first.ja, text);
  assert.equal(first.geminiTranslation.text, text);
  assert.equal(oldOverlay.textContent, text);
  await api.startButton.onclick();
  await idle(api);
  assert.equal(requests.length, 4);
  assert.equal(first.ja, text);
  assert.equal(api.state.translator.completed, true);
  const later = requests
    .slice(2)
    .flatMap((r) =>
      JSON.parse(r.input).pages.flatMap((p) =>
        p.blocks.filter((b) => b.translate_id).map((b) => b.text)
      )
    );
  assert.ok(!later.includes(first.text));
  api.state.settings.geminiModel = "other-model-for-offline-test";
  await api.startButton.onclick();
  await idle(api);
  assert.equal(requests.length, 7);
});

test("PDF serialization keeps engine buttons disabled until saving has finished", async (t) => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("saving must not start Gemini")
  );
  const api = await viewer();
  await api.localButton.onclick();
  await idle(api);
  api.state.pdf = {
    getData: async () => {
      await gate;
      return new Uint8Array([1, 2, 3]);
    },
  };
  const saving = api.element("#downloadOriginal").onclick();
  assert.equal(api.localButton.disabled, true);
  assert.equal(api.startButton.disabled, true);
  await api.startButton.onclick();
  assert.equal(api.state.engine, "chrome");
  release();
  await saving;
  assert.equal(api.localButton.disabled, false);
  assert.equal(api.startButton.disabled, false);
  assert.equal(api.savedFiles.length, 1);
});

test("a canceled block redo cannot clear the pending flag of a new redo on the reused overlay", async () => {
  let releaseOld, releaseNew;
  const oldGate = new Promise((resolve) => {
    releaseOld = resolve;
  });
  const newGate = new Promise((resolve) => {
    releaseNew = resolve;
  });
  const api = await viewer();
  const block = api.state.rows[0].blocks[0],
    el = element();
  el._b = block;
  block.ja = "以前の確定訳";
  api.state.rows[0].blockEls = new Map([[block, el]]);
  api.state.engine = "gemini";
  api.state.translator = {
    retranslateBlock: async () => {
      await oldGate;
      return "破棄する旧訳";
    },
  };
  const oldRedo = api.redoBlock(el);
  assert.ok(el.classList.contains("pending"));
  await api.startButton.onclick(); // Active engine button cancels the old redo.
  api.state.translator = {
    retranslateBlock: async () => {
      await newGate;
      return "新しい確定訳";
    },
  };
  const newRedo = api.redoBlock(el);
  assert.ok(el.classList.contains("pending"));
  releaseOld();
  await oldRedo;
  assert.ok(el.classList.contains("pending"));
  assert.equal(block.ja, "以前の確定訳");
  releaseNew();
  await newRedo;
  assert.ok(!el.classList.contains("pending"));
  assert.equal(block.ja, "新しい確定訳");
});

test("a source-only block exposes Gemini when configured and translates that block without enabling whole-document translation", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const r = JSON.parse(init.body);
    requests.push(r);
    return Response.json({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                [r.response_format.schema.required[0]]: "単体の訳文",
              }),
            },
          ],
        },
      ],
    });
  });
  const api = await viewer(
      "chrome",
      {},
      null,
      1,
      null,
      createKeyedGeminiTranslator
    ),
    row = api.state.rows[0],
    b = row.blocks[0],
    el = element();
  el._b = b;
  el._row = row;
  el.parentNode = row.dstLayer;
  row.blockEls = new Map([[b, el]]);
  api.state.engine = null;
  api.showTools(el);
  assert.equal(api.blockGeminiButton.hidden, false);
  api.state.settings.geminiKey = "";
  api.showTools(el);
  assert.equal(api.blockGeminiButton.hidden, true);
  api.state.settings.geminiKey = "mock-key";
  api.showTools(el);
  await api.blockGeminiButton.onclick();
  assert.equal(requests.length, 1);
  assert.equal(b.ja, "単体の訳文");
  assert.equal(el.textContent, "単体の訳文");
  const input = JSON.parse(requests[0].input);
  assert.equal(input.pages.length, 2);
  assert.match(
    requests[0].system_instruction,
    /excerpts surrounding the target/
  );
  assert.equal(
    input.pages.flatMap((p) => p.blocks).filter((b) => b.translate_id).length,
    1
  );
  assert.equal(api.state.engine, null);
  assert.equal(api.state.translator, null);
  assert.equal(api.state.rows[1].blocks[0].ja, undefined);
  assert.equal(api.blockGeminiButton.textContent, "選択範囲をGeminiで翻訳");
});

test("the block action uses the requested label and nearby context before and after stopping Gemini", async (t) => {
  const api = await viewer(
      "gemini",
      {},
      null,
      1,
      null,
      createKeyedGeminiTranslator
    ),
    row = api.state.rows[0],
    b = row.blocks[0],
    el = element(),
    contexts = [];
  b.ja = "現在の訳";
  el._b = b;
  el._row = row;
  el.parentNode = row.dstLayer;
  row.blockEls = new Map([[b, el]]);
  api.state.engine = "gemini";
  api.state.translator = {
    completed: true,
    ready: async () => {},
    retranslateBlocks: async (block, options) => {
      contexts.push(options.context);
      return new Map([[block, "新しい訳"]]);
    },
  };
  api.showTools(el);
  assert.equal(api.blockGeminiButton.hidden, true);
  assert.equal(api.redoButton.hidden, false);
  assert.equal(api.redoButton.textContent, "選択範囲をGeminiで翻訳");
  await api.redoButton.onclick();
  assert.deepEqual(contexts, ["nearby"]);
  assert.equal(b.ja, "新しい訳");
  api.state.translator.completed = false;
  api.showTools(el);
  assert.equal(api.redoButton.hidden, true);
  api.state.translator = null; // Stopping whole-document Gemini keeps the engine choice.
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls++;
    const r = JSON.parse(init.body);
    assert.equal(JSON.parse(r.input).pages.length, 2);
    return Response.json({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                [r.response_format.schema.required[0]]: "中断後の段落訳",
              }),
            },
          ],
        },
      ],
    });
  });
  api.showTools(el);
  assert.equal(api.blockGeminiButton.hidden, false);
  api.state.exporting = true;
  api.showTools(el);
  assert.equal(api.blockGeminiButton.disabled, true);
  await api.blockGeminiButton.onclick();
  assert.equal(calls, 0);
  api.state.exporting = false;
  api.showTools(el);
  await api.blockGeminiButton.onclick();
  assert.equal(calls, 1);
  assert.equal(b.ja, "中断後の段落訳");
  assert.equal(api.state.translator, null);
});

test("an in-flight local translation cannot overwrite the selected Gemini result while other pages continue locally", async (t) => {
  let releaseLocal, releaseGemini;
  const localGate = new Promise((r) => (releaseLocal = r)),
    geminiGate = new Promise((r) => (releaseGemini = r)),
    requests = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const r = JSON.parse(init.body);
    requests.push(r);
    await geminiGate;
    return Response.json({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                [r.response_format.schema.required[0]]: "優先するGemini訳",
              }),
            },
          ],
        },
      ],
    });
  });
  const api = await viewer(
    "chrome",
    {
      create: async () => ({
        translate: async (text) => {
          if (text.endsWith("1")) await localGate;
          return "ローカル訳 " + text;
        },
      }),
    },
    null,
    1,
    null,
    createKeyedGeminiTranslator
  );
  await api.localButton.onclick();
  await until(() => api.state.rows[0].blockEls?.size === 1);
  const row = api.state.rows[0],
    b = row.blocks[0],
    el = row.blockEls.get(b),
    local = api.state.translator;
  const pending = api.translateBlockWithGemini(el);
  await until(() => requests.length === 1);
  releaseGemini();
  await pending;
  assert.equal(b.ja, "優先するGemini訳");
  releaseLocal();
  await idle(api);
  assert.equal(b.ja, "優先するGemini訳");
  assert.equal(el.textContent, "優先するGemini訳");
  assert.equal(api.state.translator, local);
  assert.equal(api.state.engine, "chrome");
  assert.match(api.state.rows[1].blocks[0].ja, /ローカル訳/);
});

test("canceling selected Gemini rejects late output and keeps the previous local translation", async (t) => {
  let release, signal;
  const gate = new Promise((r) => (release = r));
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    signal = init.signal;
    const r = JSON.parse(init.body);
    await gate;
    return Response.json({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                [r.response_format.schema.required[0]]: "破棄する訳",
              }),
            },
          ],
        },
      ],
    });
  });
  const api = await viewer(
    "chrome",
    {},
    null,
    1,
    null,
    createKeyedGeminiTranslator
  );
  await api.localButton.onclick();
  await idle(api);
  const row = api.state.rows[0],
    b = row.blocks[0],
    el = row.blockEls.get(b),
    old = b.ja;
  api.showTools(el);
  const pending = api.blockGeminiButton.onclick();
  await until(() => !!signal);
  assert.equal(api.blockGeminiButton.getAttribute("aria-busy"), "true");
  api.blockGeminiButton.onclick();
  assert.equal(signal.aborted, true);
  release();
  await pending;
  assert.equal(b.ja, old);
  assert.equal(el.textContent, old);
  assert.equal(b.geminiTranslation, undefined);
});

test("selected Gemini completed during local model preparation survives local initialization", async (t) => {
  let releaseLocal;
  const localGate = new Promise((r) => (releaseLocal = r));
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const r = JSON.parse(init.body);
    return Response.json({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                [r.response_format.schema.required[0]]: "準備中のGemini訳",
              }),
            },
          ],
        },
      ],
    });
  });
  const api = await viewer(
    "chrome",
    {
      create: async () => {
        await localGate;
        return { translate: async (text) => "local " + text };
      },
    },
    null,
    1,
    null,
    createKeyedGeminiTranslator
  );
  const starting = api.localButton.onclick();
  await until(() => api.state.preparingAbort);
  const row = api.state.rows[0],
    b = row.blocks[0],
    el = element();
  el._b = b;
  el._row = row;
  el.parentNode = row.dstLayer;
  row.blockEls = new Map([[b, el]]);
  await api.translateBlockWithGemini(el);
  assert.equal(b.ja, "準備中のGemini訳");
  releaseLocal();
  await starting;
  await idle(api);
  assert.equal(b.ja, "準備中のGemini訳");
  assert.equal(row.blockEls.get(b).textContent, "準備中のGemini訳");
  assert.match(api.state.rows[1].blocks[0].ja, /local/);
});

for (const outcome of ["cancel", "failure"])
  test(`selected Gemini ${outcome} restores deferred local output even when it started during model preparation`, async (t) => {
    let releaseLocal, releaseGemini;
    const localGate = new Promise((r) => (releaseLocal = r)),
      geminiGate = new Promise((r) => (releaseGemini = r));
    let requested = false;
    t.mock.method(globalThis, "fetch", async (_url, init) => {
      requested = true;
      const r = JSON.parse(init.body);
      await geminiGate;
      if (outcome === "failure")
        return Response.json(
          { error: { message: "test failure" } },
          { status: 400 }
        );
      return Response.json({
        status: "completed",
        steps: [
          {
            type: "model_output",
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  [r.response_format.schema.required[0]]: "late",
                }),
              },
            ],
          },
        ],
      });
    });
    const api = await viewer(
      "chrome",
      {
        create: async () => {
          await localGate;
          return { translate: async (text) => "restored local " + text };
        },
      },
      null,
      1,
      null,
      createKeyedGeminiTranslator
    );
    const starting = api.localButton.onclick();
    await until(() => api.state.preparingAbort);
    const row = api.state.rows[0],
      b = row.blocks[0],
      el = element();
    el._b = b;
    el._row = row;
    el.parentNode = row.dstLayer;
    row.blockEls = new Map([[b, el]]);
    const selected = api.translateBlockWithGemini(el);
    await until(() => requested);
    releaseLocal();
    await starting;
    await idle(api);
    assert.notEqual(b.ja, "restored local " + b.text);
    if (outcome === "cancel") api.cancelBlockGemini();
    releaseGemini();
    await selected;
    await new Promise(setImmediate);
    assert.equal(b.ja, "restored local " + b.text);
    assert.equal(row.blockEls.get(b).textContent, b.ja);
    assert.equal(b.geminiTranslation, undefined);
  });

test("hovering an untranslated original exposes the block action on the original side without generating", async (t) => {
  t.mock.method(globalThis, "fetch", () =>
    assert.fail("hover must not call Gemini")
  );
  const api = await viewer(
      "chrome",
      {},
      null,
      1,
      null,
      createKeyedGeminiTranslator
    ),
    row = api.state.rows[0],
    b = row.blocks[0];
  row.left = element();
  row.right = element();
  row.vp = { width: 500, height: 700 };
  b.x0 = 10;
  b.x1 = 100;
  b.top = 20;
  b.bottom = 80;
  row.left.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 500,
    height: 700,
  });
  let anchor;
  row.srcLayer.appendChild = (child) => {
    anchor = child;
  };
  api.state.engine = null;
  api.rendering.trackSourceHover(row);
  row.left.onpointermove({ clientX: 30, clientY: 40 });
  assert.equal(anchor, api.tools);
  assert.equal(api.blockGeminiButton.hidden, false);
  assert.equal(b.ja, undefined);
  assert.ok(row.blockEls.get(b).classList.contains("untranslated"));
});

test("changing languages cancels selected translation before whole-document translation starts", async (t) => {
  let release, signal;
  const gate = new Promise((r) => (release = r));
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    signal = init.signal;
    const r = JSON.parse(init.body);
    await gate;
    return Response.json({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                [r.response_format.schema.required[0]]: "古い言語の訳",
              }),
            },
          ],
        },
      ],
    });
  });
  const api = await viewer(
      "chrome",
      {},
      null,
      1,
      null,
      createKeyedGeminiTranslator
    ),
    row = api.state.rows[0],
    b = row.blocks[0],
    el = element();
  el._b = b;
  el._row = row;
  el.parentNode = row.dstLayer;
  row.blockEls = new Map([[b, el]]);
  api.state.engine = null;
  const pending = api.translateBlockWithGemini(el);
  await until(() => signal);
  api.element("#dst").value = "fr";
  api.element("#dst").onchange();
  assert.equal(signal.aborted, true);
  release();
  await pending;
  assert.equal(b.ja, undefined);
  assert.equal(b.geminiTranslation, undefined);
});

test("changing languages during local preparation invalidates both the old model and selected Gemini override", async (t) => {
  let release;
  const gate = new Promise((r) => (release = r)),
    created = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const r = JSON.parse(init.body);
    return Response.json({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                [r.response_format.schema.required[0]]: "旧日本語訳",
              }),
            },
          ],
        },
      ],
    });
  });
  const api = await viewer(
    "chrome",
    {
      create: async ({ targetLanguage }) => {
        created.push(targetLanguage);
        if (targetLanguage === "ja") await gate;
        return { translate: async (text) => targetLanguage + " " + text };
      },
    },
    null,
    1,
    null,
    createKeyedGeminiTranslator
  );
  const old = api.localButton.onclick();
  await until(() => created.length === 1);
  const row = api.state.rows[0],
    b = row.blocks[0],
    el = element();
  el._b = b;
  el._row = row;
  el.parentNode = row.dstLayer;
  row.blockEls = new Map([[b, el]]);
  await api.translateBlockWithGemini(el);
  assert.equal(b.ja, "旧日本語訳");
  api.element("#dst").value = "ko";
  api.element("#dst").onchange();
  await until(() => api.state.translationPair === "en:ko");
  release();
  await old;
  await idle(api);
  assert.deepEqual(created, ["ja", "ko"]);
  assert.match(b.ja, /^ko /);
  assert.match(api.state.rows[1].blocks[0].ja, /^ko /);
});

test("pixel sampling reads a dedicated surface and releases it without changing the display canvas", async () => {
  const api = await viewer(),
    source = { width: 40, height: 50 },
    pixels = { data: new Uint8Array(4) },
    calls = [];
  const copy = {};
  api.document.createElement = () => copy;
  copy.getContext = (kind, options) => {
    assert.equal(kind, "2d");
    assert.equal(options.willReadFrequently, true);
    return {
      drawImage: (c) => assert.equal(c, source),
      getImageData: (...args) => {
        calls.push(args);
        return pixels;
      },
    };
  };
  assert.equal(api.rendering.readPagePixels({ srcCanvas: source }), pixels);
  assert.deepEqual(calls, [[0, 0, 40, 50]]);
  assert.equal(copy.width, 0);
  assert.equal(copy.height, 0);
  assert.equal(source.width, 40);
});

async function savingViewer(t, store) {
  const api = await viewer(
    "gemini",
    {},
    null,
    1,
    null,
    createKeyedGeminiTranslator,
    store
  );
  api.state.pdf.getData = async () => new Uint8Array([1, 2, 3]);
  api.reloadSaved();
  return api;
}

test("finished Gemini translations are saved and shown on reopening without a request", async (t) => {
  const store = createTranslationStore(memoryBackend());
  const requests = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const request = JSON.parse(init.body);
    requests.push(request);
    const keys = Object.keys(request.response_format.schema.properties);
    return Response.json({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [
            {
              type: "text",
              text: JSON.stringify(
                Object.fromEntries(keys.map((key, i) => [key, `訳文 ${i + 1}`]))
              ),
            },
          ],
        },
      ],
    });
  });
  const first = await savingViewer(t, store);
  await first.start("gemini");
  await idle(first);
  let record;
  for (let i = 0; i < 100 && !record?.complete; i++) {
    [record] = (await store.load("document-hash")).values();
    if (!record?.complete) await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(record.complete, true);
  assert.deepEqual(
    [...record.texts].sort(),
    [1, 2, 3].map((n) => [`Paragraph on page ${n}`, `訳文 ${n}`])
  );
  assert.equal(requests.length, 1);

  // Opening the same PDF again shows the saved translation with no request.
  const second = await savingViewer(t, store);
  await second.autoTranslateOnOpen();
  await idle(second);
  assert.equal(requests.length, 1);
  assert.equal(second.state.engine, "gemini");
  assert.equal(second.state.rows[0].blocks[0].ja, "訳文 1");
  assert.match(second.status(), /保存した翻訳を表示しました/);
});

test("a saved translation that misses some paragraphs sends nothing until a repair", async (t) => {
  const store = createTranslationStore(memoryBackend());
  const setting = JSON.stringify(["gemini-3.5-flash-lite", "en", "ja"]);
  await store.save(
    "document-hash",
    setting,
    [["Paragraph on page 1", "保存訳 1"]],
    { complete: true }
  );
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("no request without an explicit repair")
  );
  const api = await savingViewer(t, store);
  api.state.settings.geminiModel = "gemini-3.5-flash-lite";
  await api.autoTranslateOnOpen();
  await idle(api);
  assert.equal(api.state.rows[0].blocks[0].ja, "保存訳 1");
  assert.match(api.status(), /2段落は保存した訳がなく、原文のまま/);
  assert.equal(api.state.translator.missingCount, 2);
  // Nothing was sent, so the page does not say that translating failed.
  api.enqueue(api.state.rows[1]);
  await idle(api);
  const shown = api.createdElements.map((el) => el.textContent || "");
  assert.ok(shown.includes("文書全体の2段落をGeminiで翻訳"));
  assert.ok(!shown.some((text) => /再翻訳/.test(text)));
  assert.equal(
    api.placedBlocks.find((p) => p.block === api.state.rows[1].blocks[0]).el
      .title,
    "保存した訳がない（まだ送っていない）"
  );
});

test("an unfinished saved translation does not replace the automatic local translation", async (t) => {
  const store = createTranslationStore(memoryBackend());
  await store.save(
    "document-hash",
    JSON.stringify(["gemini-3.5-flash-lite", "en", "ja"]),
    [["Paragraph on page 1", "保存訳 1"]]
  );
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("automatic translation must stay local")
  );
  const api = await savingViewer(t, store);
  api.state.settings.geminiModel = "gemini-3.5-flash-lite";
  await api.autoTranslateOnOpen();
  await idle(api);
  assert.equal(api.state.engine, "chrome");
});

test("local AI translations are saved and reused without translating again", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("local translation must not call the API")
  );
  const store = createTranslationStore(memoryBackend());
  const translated = [];
  const local = {
    create: async () => ({
      translate: async (text) => {
        translated.push(text);
        return "ローカル訳: " + text;
      },
    }),
  };
  const open = async () => {
    const api = await viewer(
      "chrome",
      local,
      null,
      1,
      null,
      createKeyedGeminiTranslator,
      store
    );
    api.state.pdf.getData = async () => new Uint8Array([1, 2, 3]);
    api.reloadSaved();
    return api;
  };
  const first = await open();
  await first.start("chrome");
  await idle(first);
  await first.translateAll();
  first.flushSavedTranslations();
  const count = translated.length;
  assert.ok(count >= 3);
  let record;
  for (let i = 0; i < 100 && !record; i++) {
    [record] = (await store.load("document-hash")).values();
    if (!record) await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(
    record.texts.get("Paragraph on page 1"),
    "ローカル訳: Paragraph on page 1"
  );

  const second = await open();
  await second.start("chrome");
  await idle(second);
  await second.translateAll();
  assert.equal(translated.length, count);
  assert.equal(
    second.state.rows[2].blocks[0].ja,
    "ローカル訳: Paragraph on page 3"
  );
});

function keyedReply(request, label) {
  const keys = Object.keys(request.response_format.schema.properties);
  return Response.json({
    status: "completed",
    steps: [
      {
        type: "model_output",
        content: [
          {
            type: "text",
            text: JSON.stringify(
              Object.fromEntries(
                keys.map((key, i) => [key, `${label} ${i + 1}`])
              )
            ),
          },
        ],
      },
    ],
  });
}

test("pressing Gemini again after a finished translation translates the whole document again", async (t) => {
  const store = createTranslationStore(memoryBackend());
  const requests = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const request = JSON.parse(init.body);
    requests.push(Object.keys(request.response_format.schema.properties));
    return keyedReply(request, requests.length === 1 ? "初回" : "再訳");
  });
  const api = await savingViewer(t, store);
  await api.startButton.onclick();
  await idle(api);
  assert.equal(api.state.rows[0].blocks[0].ja, "初回 1");
  await api.startButton.onclick();
  await idle(api);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].length, 3);
  await api.translateAll();
  assert.deepEqual(
    api.state.rows.map((r) => r.blocks[0].ja),
    ["再訳 1", "再訳 2", "再訳 3"]
  );
  // The new translation replaces the saved one.
  api.flushSavedTranslations();
  let texts;
  for (
    let i = 0;
    i < 100 && texts?.get("Paragraph on page 1") !== "再訳 1";
    i++
  ) {
    [{ texts }] = (await store.load("document-hash")).values();
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(texts.get("Paragraph on page 1"), "再訳 1");
});

test("retrying a failed re-translation sends the document again instead of showing the old translation", async (t) => {
  const store = createTranslationStore(memoryBackend());
  const requests = [];
  let fail = false;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const request = JSON.parse(init.body);
    requests.push(Object.keys(request.response_format.schema.properties));
    if (fail) return Response.json({ status: "incomplete", steps: [] });
    return keyedReply(request, requests.length === 1 ? "初回" : "再訳");
  });
  const api = await savingViewer(t, store);
  await api.startButton.onclick();
  await idle(api);
  assert.equal(api.state.rows[0].blocks[0].ja, "初回 1");
  // Translating again fails as a whole.
  fail = true;
  await api.startButton.onclick();
  await idle(api);
  assert.equal(requests.length, 2);
  assert.match(api.status(), /失敗|エラー/);
  // The saved translation itself is untouched until a new one arrives.
  api.flushSavedTranslations();
  await new Promise((r) => setTimeout(r, 20));
  const [stored] = (await store.load("document-hash")).values();
  assert.equal(stored.texts.get("Paragraph on page 1"), "初回 1");
  assert.equal(stored.complete, true);
  // Both ways to retry send every paragraph again: the translation from
  // before the failed attempt must not fill them in.
  await api.start();
  await idle(api);
  assert.equal(requests.length, 3);
  assert.equal(requests[2].length, 3);
  fail = false;
  await api.startButton.onclick();
  await idle(api);
  assert.equal(requests.length, 4);
  assert.equal(requests[3].length, 3);
  await api.translateAll();
  assert.deepEqual(
    api.state.rows.map((r) => r.blocks[0].ja),
    ["再訳 1", "再訳 2", "再訳 3"]
  );
  assert.equal(api.status(), "全文の翻訳が完了しました");
});

// What the in-browser model returns for one paragraph.
const plamoReply = (text) => ({ choices: [{ text, finish_reason: "stop" }] });
// The newest element the viewer created with this text (status lines and buttons).
const created = (api, text) =>
  api.createdElements.findLast((el) => el.textContent === text);
async function plamoViewer(complete, store = null, plamo = {}) {
  plamo.complete = complete;
  const api = await viewer("plamo", {}, null, 1, null, undefined, store, plamo);
  api.plamo = plamo;
  if (store) {
    api.state.pdf.getData = async () => new Uint8Array([1, 2, 3]);
    api.reloadSaved();
  }
  return api;
}

test("a PLaMo engine failure is reported once with its cause and a retry translates only the rest", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("PLaMo must not call any API")
  );
  let calls = 0,
    broken = true;
  const api = await plamoViewer(async () => {
    calls++;
    if (broken && calls === 2)
      throw new Error("モデルを読み込めませんでした。out of memory");
    return plamoReply(`訳 ${calls}`);
  });
  await api.start("plamo");
  await idle(api);
  assert.equal(calls, 2);
  // The cause is shown, not a count of paragraphs with a generic reason,
  // and no page gets an error banner for it.
  assert.match(api.status(), /モデルを読み込めませんでした。out of memory/);
  assert.doesNotMatch(api.status(), /段落を翻訳できませんでした/);
  assert.equal(
    api.createdElements.filter((el) => el.className === "page-msg err").length,
    0
  );
  assert.equal(api.state.translator.missingCount, 0);
  assert.equal(api.state.rows[0].blocks[0].ja, "訳 1");
  // The retry keeps what was translated and runs the model for the rest.
  broken = false;
  await created(api, "全文を再試行").onclick();
  await idle(api);
  await api.translateAll();
  assert.equal(calls, 4);
  assert.deepEqual(
    api.state.rows.map((r) => r.blocks[0].ja),
    ["訳 1", "訳 3", "訳 4"]
  );
  assert.equal(api.status(), "全文の翻訳が完了しました");
});

test("a paragraph PLaMo could not finish is reported with its reason while the others are translated", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("PLaMo must not call any API")
  );
  let calls = 0,
    cut = true;
  const api = await plamoViewer(async () => {
    calls++;
    if (cut && calls === 2)
      return { choices: [{ text: "途中まで", finish_reason: "length" }] };
    return plamoReply(`訳 ${calls}`);
  });
  await api.start("plamo");
  await idle(api);
  // The paragraph after the failed one is still translated.
  assert.equal(calls, 3);
  assert.equal(api.state.rows[2].blocks[0].ja, "訳 3");
  assert.match(api.status(), /^1段落を翻訳できませんでした/);
  assert.ok(
    created(
      api,
      "ほかの段落の訳はそのまま読めます。理由: 訳文が長くなりすぎて途中で切れた 1件"
    )
  );
  // The repair runs in this browser: its description must not speak of sending to Gemini.
  assert.doesNotMatch(created(api, "この1段落を再翻訳").title, /Gemini/);
  assert.deepEqual(
    api.state.translator.issues.map((issue) => [
      issue.page,
      issue.reason,
      issue.translated,
    ]),
    [[2, "truncated", "途中まで"]]
  );
  // The explicit repair runs the model for that paragraph only.
  cut = false;
  await created(api, "この1段落を再翻訳").onclick();
  await idle(api);
  assert.equal(calls, 4);
  await api.translateAll();
  assert.equal(api.state.rows[1].blocks[0].ja, "訳 4");
  assert.equal(api.status(), "全文の翻訳が完了しました");
});

test("retrying a failed PLaMo re-translation runs the model again instead of showing the old translation", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("PLaMo must not call any API")
  );
  const store = createTranslationStore(memoryBackend());
  let calls = 0,
    broken = false;
  const api = await plamoViewer(async () => {
    calls++;
    if (broken) throw new Error("test model failure");
    return plamoReply(`訳 ${calls}`);
  }, store);
  await api.start("plamo");
  await idle(api);
  assert.equal(calls, 3);
  assert.equal(api.status(), "全文の翻訳が完了しました");
  // Translating again fails before anything is translated.
  broken = true;
  await api.element("#startLocal").onclick();
  await idle(api);
  assert.equal(calls, 4);
  assert.match(api.status(), /test model failure/);
  // The retry must not fill the paragraphs from before the failed attempt.
  broken = false;
  await api.start();
  await idle(api);
  await api.translateAll();
  assert.equal(calls, 7);
  assert.deepEqual(
    api.state.rows.map((r) => r.blocks[0].ja),
    ["訳 5", "訳 6", "訳 7"]
  );
  assert.equal(api.status(), "全文の翻訳が完了しました");
});

test("pressing PLaMo without its model asks first, downloads it and then translates", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("PLaMo must not call any API")
  );
  let calls = 0;
  const api = await plamoViewer(async () => plamoReply(`訳 ${++calls}`), null, {
    missing: new Set(["plamo-3-translate-0.8b"]),
  });
  // Declining downloads nothing and translates nothing.
  api.confirmation.answer = false;
  await api.element("#startLocal").onclick();
  await idle(api);
  assert.equal(api.confirmation.asked.length, 1);
  assert.equal(
    api.confirmation.asked[0].message,
    "PLaMo 3 Translate 0.8B（約573MB）をダウンロードしますか？"
  );
  assert.equal(api.confirmation.asked[0].action, "ダウンロードして翻訳");
  assert.deepEqual(api.plamo.downloads, []);
  assert.equal(calls, 0);
  // Agreeing downloads the model, shows the progress and goes on to translate.
  api.confirmation.answer = true;
  const statuses = [];
  api.plamo.downloading = async () => statuses.push(api.status());
  await api.element("#startLocal").onclick();
  await idle(api);
  await api.translateAll();
  assert.deepEqual(api.plamo.downloads, ["plamo-3-translate-0.8b"]);
  assert.deepEqual(statuses, [
    "PLaMo 3 Translate 0.8Bをダウンロード中… 286 / 573MB（49%）",
  ]);
  assert.equal(calls, 3);
  assert.equal(api.status(), "全文の翻訳が完了しました");
  // With the model kept, the next start does not ask again.
  await api.element("#startLocal").onclick();
  await idle(api);
  assert.equal(api.confirmation.asked.length, 2);
  assert.deepEqual(api.plamo.downloads, ["plamo-3-translate-0.8b"]);
});

test("a model download is stopped by the same button and nothing is translated", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("PLaMo must not call any API")
  );
  let calls = 0,
    release;
  const api = await plamoViewer(async () => plamoReply(`訳 ${++calls}`), null, {
    missing: new Set(["plamo-3-translate-0.8b"]),
  });
  api.plamo.downloading = () => new Promise((resolve) => (release = resolve));
  const started = api.element("#startLocal").onclick();
  await until(() => release);
  assert.equal(api.element("#startLocal").textContent, "中断");
  await api.element("#startLocal").onclick();
  release();
  await started;
  await idle(api);
  assert.equal(calls, 0);
  assert.equal(api.state.translator, null);
  assert.equal(api.element("#startLocal").textContent, "PLaMo 0.8B");
  assert.match(api.status(), /中断しました/);
});

test("opening a PDF never downloads a PLaMo model on its own", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("PLaMo must not call any API")
  );
  const api = await plamoViewer(
    async () => assert.fail("PLaMo must not run without its model"),
    null,
    { missing: new Set(["plamo-3-translate-0.8b"]) }
  );
  api.state.settings.autoTranslate = true;
  await api.autoTranslateOnOpen();
  await idle(api);
  assert.equal(api.confirmation.asked.length, 0);
  assert.deepEqual(api.plamo.downloads, []);
  assert.equal(
    api.status(),
    "PLaMo 3 Translate 0.8Bがまだありません。「PLaMo 0.8B」ボタンを押すと、ダウンロードして翻訳します"
  );
});

test("the local AI button chooses between the built-in translator and the PLaMo models for this tab only", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("PLaMo must not call any API")
  );
  let calls = 0;
  const api = await plamoViewer(async () => plamoReply(`訳 ${++calls}`), null, {
    missing: new Set(["plamo-3-translate-2b"]),
  });
  // The default in the settings is PLaMo 0.8B, so the button starts with it.
  assert.equal(api.element("#startLocal").textContent, "PLaMo 0.8B");
  await api.element("#startLocal").onclick();
  await idle(api);
  await api.translateAll();
  assert.equal(calls, 3);
  const translator = api.state.translator;
  // The list: the built-in translator and both models, the selected one
  // checked, the default marked, and which model is kept in the browser.
  await api.element("#localModels").onclick();
  const items = api.element("#localMenu").children;
  assert.equal(api.element("#localMenu").hidden, false);
  assert.deepEqual(
    items.map((item) => item.getAttribute("aria-checked")),
    ["false", "true", "false"]
  );
  assert.ok(created(api, "ブラウザ内蔵AI"));
  assert.ok(created(api, "PLaMo 3 Translate 0.8B（既定）"));
  assert.ok(created(api, "PLaMo 3 Translate 2B"));
  assert.ok(created(api, "約573MB・ダウンロード済み"));
  assert.ok(
    created(api, "約1.81GB・未ダウンロード（翻訳を始めるときにダウンロード）")
  );
  // Choosing 2B renames the button and saves nothing: the default stays.
  // Nothing is downloaded or translated, and the finished translation stays usable.
  await items[2].onclick();
  await idle(api);
  assert.equal(api.element("#localMenu").hidden, true);
  assert.deepEqual(api.savedSettings, []);
  assert.equal(api.state.settings.localEngine, "plamo-3-translate-0.8b");
  assert.equal(api.element("#startLocal").textContent, "PLaMo 2B");
  assert.deepEqual(api.plamo.downloads, []);
  assert.equal(calls, 3);
  assert.equal(api.state.translator, translator);
  assert.equal(api.state.rows[0].blocks[0].ja, "訳 1");
  // Pressing the button now is a first translation with 2B (it asks for the
  // download), not "translate again" with the model that was replaced.
  await api.element("#startLocal").onclick();
  await idle(api);
  await api.translateAll();
  assert.match(api.confirmation.asked.at(-1).message, /2B（約1.81GB）/);
  assert.deepEqual(api.plamo.downloads, ["plamo-3-translate-2b"]);
  assert.equal(calls, 6);
  // Choosing the built-in translator gives the button its usual name back.
  await api.element("#localModels").onclick();
  await api.element("#localMenu").children[0].onclick();
  assert.equal(api.element("#startLocal").textContent, "ローカルAI");
});

test("changing the default local AI in the settings also switches the button of this tab", async () => {
  const api = await viewer(
    "chrome",
    {},
    {
      autoTranslate: true,
      geminiKey: "mock-key",
      geminiModel: "gemini-3.5-flash-lite",
      localEngine: "plamo-3-translate-2b",
    }
  );
  assert.equal(api.element("#startLocal").textContent, "ローカルAI");
  await api.settingsButton.onclick();
  assert.equal(api.element("#startLocal").textContent, "PLaMo 2B");
  assert.equal(api.state.localEngine, "plamo-3-translate-2b");
});

test("choosing another local engine stops a translation that is running with the old one", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("PLaMo must not call any API")
  );
  let release;
  const api = await plamoViewer(
    () => new Promise((resolve) => (release = resolve))
  );
  api.start("plamo");
  await until(() => release);
  await api.element("#localModels").onclick();
  await api.element("#localMenu").children[2].onclick();
  release(plamoReply("訳"));
  await idle(api);
  assert.equal(api.state.translator, null);
  assert.equal(api.element("#startLocal").textContent, "PLaMo 2B");
  assert.match(api.status(), /中断しました/);
  // What the stopped run returns afterwards is not shown.
  assert.notEqual(api.state.rows[0].blocks[0].ja, "訳");
});

test("PLaMo translations are saved and reused on reopening without running the model", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("PLaMo must not call any API")
  );
  const store = createTranslationStore(memoryBackend());
  let calls = 0;
  const first = await plamoViewer(
    async () => plamoReply(`訳 ${++calls}`),
    store
  );
  await first.start("plamo");
  await idle(first);
  await first.translateAll();
  assert.equal(calls, 3);
  let record;
  for (let i = 0; i < 100 && !record?.complete; i++) {
    first.flushSavedTranslations();
    [record] = (await store.load("document-hash")).values();
    if (!record?.complete) await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(record.complete, true);
  // Reopening with PLaMo 0.8B as the default shows the saved translation.
  const second = await plamoViewer(
    async () => assert.fail("the saved translation must be reused"),
    store
  );
  second.state.settings.autoTranslate = true;
  await second.autoTranslateOnOpen();
  await idle(second);
  await second.translateAll();
  assert.deepEqual(
    second.state.rows.map((r) => r.blocks[0].ja),
    ["訳 1", "訳 2", "訳 3"]
  );
  assert.equal(second.status(), "全文の翻訳が完了しました");
});

test("a fully saved PLaMo translation is shown after its model was deleted, and the model is released when done", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("PLaMo must not call any API")
  );
  const store = createTranslationStore(memoryBackend());
  let calls = 0;
  const first = await plamoViewer(
    async () => plamoReply(`訳 ${++calls}`),
    store
  );
  await first.start("plamo");
  await idle(first);
  await first.translateAll();
  await until(() => first.plamo.released);
  let record;
  for (let i = 0; i < 100 && !record?.complete; i++) {
    first.flushSavedTranslations();
    [record] = (await store.load("document-hash")).values();
    if (!record?.complete) await new Promise((r) => setTimeout(r, 10));
  }
  // The model is deleted afterwards: reopening still shows the saved text
  // without asking to download it again.
  const second = await plamoViewer(
    async () => assert.fail("the saved translation must be reused"),
    store,
    { missing: new Set(["plamo-3-translate-0.8b"]), downloads: [] }
  );
  second.state.settings.autoTranslate = true;
  await second.autoTranslateOnOpen();
  await idle(second);
  await second.translateAll();
  assert.deepEqual(
    second.state.rows.map((r) => r.blocks[0].ja),
    ["訳 1", "訳 2", "訳 3"]
  );
  assert.deepEqual(second.plamo.downloads, []);
});

test("after choosing the built-in AI from the menu, a language change translates with it, not the last PLaMo model", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("PLaMo must not call any API")
  );
  let calls = 0;
  const api = await plamoViewer(async () => plamoReply(`訳 ${++calls}`));
  await api.start("plamo");
  await idle(api);
  await api.translateAll();
  const before = calls;
  await api.element("#localModels").onclick();
  await api.element("#localMenu").children[0].onclick();
  await api.element("#dst").onchange();
  await idle(api);
  assert.equal(api.state.engine, "chrome");
  assert.equal(calls, before);
});

test("the Gemini model is chosen from the list on its button and used by the next translation", async (t) => {
  const store = createTranslationStore(memoryBackend());
  const models = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const request = JSON.parse(init.body);
    models.push(request.model);
    return keyedReply(request, `${request.model}:`);
  });
  const api = await savingViewer(t, store);
  api.element("#modelPreset").options = [
    {
      value: "gemini-3.5-flash-lite",
      textContent:
        "\n  Gemini 3.5 Flash-Lite（標準） — 入力 $0.30 / 出力 $2.50\n",
    },
    {
      value: "gemini-4-neon",
      textContent: "Gemini 4 Neon — 入力 $3 / 出力 $15（無料枠なし）",
    },
    { value: "custom", textContent: "その他（モデルIDを入力）" },
  ];
  await api.startButton.onclick();
  await idle(api);
  await api.translateAll();
  assert.deepEqual(models, ["gemini-3.5-flash-lite"]);
  // The list: the presets with their prices, then the way to enter another ID.
  await api.element("#geminiModels").onclick();
  const items = api.element("#geminiMenu").children;
  assert.deepEqual(
    items.map((item) => [
      item.getAttribute("role"),
      item.getAttribute("aria-checked") ?? null,
    ]),
    [
      ["menuitemradio", "true"],
      ["menuitemradio", "false"],
      ["menuitem", null],
    ]
  );
  assert.ok(created(api, "Gemini 3.5 Flash-Lite（標準）"));
  assert.ok(created(api, "入力 $3 / 出力 $15（無料枠なし）"));
  // Choosing a model saves it and sends nothing.
  await items[1].onclick();
  await idle(api);
  assert.equal(api.savedSettings.at(-1).geminiModel, "gemini-4-neon");
  assert.equal(api.savedSettings.at(-1).geminiKey, "mock-key");
  assert.deepEqual(models, ["gemini-3.5-flash-lite"]);
  assert.match(api.startButton.title, /gemini-4-neon/);
  // The next press translates with the chosen model. It is that model's
  // first translation, and the one shown stays until it is replaced.
  await api.startButton.onclick();
  await idle(api);
  await api.translateAll();
  assert.deepEqual(models, ["gemini-3.5-flash-lite", "gemini-4-neon"]);
  assert.equal(api.state.rows[0].blocks[0].ja, "gemini-4-neon: 1");
});

test("pressing Gemini on an unfinished saved translation sends only the missing paragraphs", async (t) => {
  const store = createTranslationStore(memoryBackend());
  await store.save(
    "document-hash",
    JSON.stringify(["gemini-3.5-flash-lite", "en", "ja"]),
    [["Paragraph on page 1", "保存訳 1"]],
    { complete: true }
  );
  const requests = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const request = JSON.parse(init.body);
    requests.push(Object.keys(request.response_format.schema.properties));
    return keyedReply(request, "補完");
  });
  const api = await savingViewer(t, store);
  api.state.settings.geminiModel = "gemini-3.5-flash-lite";
  await api.autoTranslateOnOpen();
  await idle(api);
  assert.equal(requests.length, 0);
  await api.startButton.onclick();
  await idle(api);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].length, 2);
  assert.equal(api.state.rows[0].blocks[0].ja, "保存訳 1");
});

test("the built-in translator shows its progress in paragraphs like the other engines", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("local translation must not call the API")
  );
  const statuses = [];
  let api;
  api = await viewer("chrome", {
    create: async () => ({
      translate: async (text) => {
        statuses.push(api.status());
        return `訳: ${text}`;
      },
    }),
  });
  // Two paragraphs on the second page: the count is of paragraphs, not pages.
  api.state.rows[1].blocks.push({
    text: "Second paragraph on page 2",
    translate: true,
    colors: {},
  });
  await api.localButton.onclick();
  await idle(api);
  assert.deepEqual(statuses, [
    "ローカルAIで翻訳中… 0/4段落",
    "ローカルAIで翻訳中… 1/4段落",
    "ローカルAIで翻訳中… 2/4段落",
    "ローカルAIで翻訳中… 3/4段落",
  ]);
  assert.equal(api.status(), "先読み範囲の翻訳が完了しました");
});

test("PLaMo shows its progress in paragraphs with the name of the model", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("PLaMo must not call any API")
  );
  const statuses = [];
  let api;
  api = await plamoViewer(async () => {
    statuses.push(api.status());
    return plamoReply("訳");
  });
  await api.start("plamo");
  await idle(api);
  // No split number per paragraph, and nothing replaces the count.
  assert.deepEqual(statuses, [
    "全文をPLaMo 0.8Bで翻訳中…（3段落）",
    "PLaMo 0.8Bで翻訳中… 1/3段落",
    "PLaMo 0.8Bで翻訳中… 2/3段落",
  ]);
});

test("pressing the local AI again translates again instead of reusing the saved text", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    assert.fail("local translation must not call the API")
  );
  let round = 0;
  const api = await viewer(
    "chrome",
    {
      create: async () => {
        round++;
        const label = `ローカル${round}回目`;
        return { translate: async (text) => `${label}: ${text}` };
      },
    },
    null,
    1,
    null,
    createKeyedGeminiTranslator,
    createTranslationStore(memoryBackend())
  );
  api.state.pdf.getData = async () => new Uint8Array([1, 2, 3]);
  api.reloadSaved();
  await api.localButton.onclick();
  await idle(api);
  assert.equal(
    api.state.rows[0].blocks[0].ja,
    "ローカル1回目: Paragraph on page 1"
  );
  await api.localButton.onclick();
  await idle(api);
  assert.equal(
    api.state.rows[0].blocks[0].ja,
    "ローカル2回目: Paragraph on page 1"
  );
});
