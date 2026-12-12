import test from "node:test";
import assert from "node:assert/strict";
import { modelInfo } from "../src/translation/browser-models.js";

const elements = new Map();
function element(selector) {
  if (!elements.has(selector))
    elements.set(selector, {
      value: "",
      hidden: false,
      checked: false,
      textContent: "",
      options: [],
      addEventListener() {},
      querySelector: element,
      showModal() {
        this.open = true;
      },
      close() {
        this.open = false;
        this.onclose?.();
      },
    });
  return elements.get(selector);
}
let saved = {};
globalThis.self = globalThis;
globalThis.chrome = {
  storage: {
    local: {
      async get(defaults) {
        return { ...defaults, ...saved };
      },
      async set(value) {
        saved = { ...saved, ...value };
      },
    },
  },
};
// The models kept in the browser: file names that were removed are gone.
const removed = new Set();
const dir = {
  async getDirectoryHandle() {
    return dir;
  },
  async removeEntry(name) {
    removed.add(name);
  },
  async getFileHandle(name) {
    if (removed.has(name)) throw new Error("NotFoundError");
    const model = name.startsWith("plamo-3-translate-2b")
      ? "plamo-3-translate-2b"
      : "plamo-3-translate-0.8b";
    const info = modelInfo(model);
    return {
      async getFile() {
        return name.endsWith(".json")
          ? {
              async text() {
                return JSON.stringify({ sha256: info.sha256 });
              },
            }
          : { size: info.bytes };
      },
    };
  },
};
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    storage: {
      async getDirectory() {
        return dir;
      },
    },
    locks: {
      // request(name, callback) or request(name, options, callback)
      async request(_key, ...rest) {
        return rest.at(-1)();
      },
    },
  },
});
globalThis.document = { querySelector: element };
const { loadSettings, openSettings } =
  await import("../src/viewer/settings.js");
element("#modelPreset").options = [
  { value: "gemini-3.5-flash-lite" },
  { value: "custom" },
];
const submit = () =>
  element("form").onsubmit({
    submitter: { value: "save" },
    preventDefault() {},
  });

test("the built-in translator stays the default engine and PLaMo needs no endpoint", async () => {
  saved = {};
  const current = await loadSettings();
  assert.equal(current.localEngine, "chrome");
  assert.equal(current.plamoEndpoint, undefined);
});

// The model list is filled after several storage reads.
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

test("the default local AI is chosen among the built-in translator and the two models", async () => {
  saved = {
    geminiKey: "test-key",
    geminiModel: "gemini-3.5-flash-lite",
    plamoEndpoint: "http://localhost:8000",
  };
  const current = await loadSettings(),
    result = openSettings(current);
  element("#localEngine").value = "plamo-3-translate-2b";
  await submit();
  const next = await result;
  assert.equal(next.geminiKey, "test-key");
  assert.equal(next.geminiModel, current.geminiModel);
  assert.equal(next.localEngine, "plamo-3-translate-2b");
  assert.equal(next.plamoEndpoint, undefined);
  assert.equal(element("#settings").open, false);
});

test("a stored default that is not offered falls back to the built-in translator", async () => {
  saved = { localEngine: "unknown" };
  assert.equal((await loadSettings()).localEngine, "chrome");
});

test("cancel preserves Gemini and PLaMo settings", async () => {
  const before = { ...saved },
    result = openSettings(await loadSettings());
  element("#apiKey").value = "do-not-save";
  element("#settings").close();
  assert.equal(await result, null);
  assert.deepEqual(saved, before);
});

test("the dialog lists the kept models and removes one on request", async () => {
  removed.clear();
  const result = openSettings(await loadSettings());
  const state = (id) => element(`[id="plamoState-${id}"]`),
    remove = (id) => element(`[id="plamoRemove-${id}"]`);
  await tick();
  for (const id of ["plamo-3-translate-0.8b", "plamo-3-translate-2b"]) {
    assert.equal(state(id).textContent, "ダウンロード済み");
    assert.equal(remove(id).hidden, false);
  }
  await remove("plamo-3-translate-2b").onclick();
  await tick();
  assert.equal(state("plamo-3-translate-2b").textContent, "未ダウンロード");
  assert.equal(remove("plamo-3-translate-2b").hidden, true);
  assert.equal(state("plamo-3-translate-0.8b").textContent, "ダウンロード済み");
  assert.match(element("#plamoResult").textContent, /2Bを削除しました/);
  element("#settings").close();
  assert.equal(await result, null);
  removed.clear();
});

test("a GGUF file is matched to its model by size and anything else is refused", async () => {
  const result = openSettings(await loadSettings()),
    originalFetch = globalThis.fetch;
  globalThis.fetch = () => assert.fail("importing a file must not download");
  try {
    const file = element("#plamoFile");
    file.files = [{ size: 123 }];
    await file.onchange();
    await tick();
    assert.match(element("#plamoResult").textContent, /大きさが一致しません/);
    // The 2B file is recognised without choosing a model first; it is
    // already kept here, so nothing is read or downloaded.
    file.files = [{ size: modelInfo("plamo-3-translate-2b").bytes }];
    await file.onchange();
    await tick();
    assert.match(element("#plamoResult").textContent, /2Bを取り込みました/);
  } finally {
    globalThis.fetch = originalFetch;
    element("#settings").close();
  }
  assert.equal(await result, null);
});
