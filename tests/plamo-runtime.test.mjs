import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Load browser-runtime.js with its model store and wllama replaced by stubs.
// Each call gives a fresh module, so the GPU fallback state does not leak.
let loads = 0;
async function runtime({ loadModel, createCompletion, missing = false, exit }) {
  const calls = [];
  globalThis.__plamoDeps = {
    modelInfo: (model) => ({ label: model }),
    cachedModelFile: async () => {
      if (missing) throw new Error("PLaMoのモデルがありません");
      return { name: "model.gguf" };
    },
    wllama: {
      Wllama: class {
        async loadModel(_files, options) {
          calls.push(options.n_gpu_layers > 0 ? "gpu" : "cpu");
          await loadModel?.(options);
        }
        async createCompletion() {
          return (
            (await createCompletion?.(calls.at(-1))) ?? {
              choices: [{ text: "訳", finish_reason: "stop" }],
            }
          );
        }
        async exit() {
          await exit?.(calls);
        }
      },
    },
  };
  const source = (
    await readFile(
      new URL("../src/translation/browser-runtime.js", import.meta.url),
      "utf8"
    )
  )
    .replace(
      /import \{ cachedModelFile, modelInfo \} from "\.\/browser-models\.js";/,
      "const { cachedModelFile, modelInfo } = globalThis.__plamoDeps;"
    )
    .replace(
      'await import("../lib/wllama/index.js")',
      "globalThis.__plamoDeps.wllama"
    )
    .replaceAll("import.meta.url", '"file:///src/translation/"');
  assert.match(source, /__plamoDeps\.wllama/);
  const module = await import(
    "data:text/javascript," + encodeURIComponent(`${source}\n// ${loads++}`)
  );
  return { module, calls };
}

const gpuNavigator = { hardwareConcurrency: 10, gpu: {} };
function withGlobals(fn) {
  const navigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const suspending = WebAssembly.Suspending;
  Object.defineProperty(globalThis, "navigator", {
    value: gpuNavigator,
    configurable: true,
  });
  WebAssembly.Suspending ??= function () {};
  return fn().finally(() => {
    if (navigator) Object.defineProperty(globalThis, "navigator", navigator);
    WebAssembly.Suspending = suspending;
  });
}
const ask = (module) =>
  module.browserCompletion({ model: "plamo-3-translate-2b", prompt: "p" });

test("PLaMo uses the GPU when the browser has one, and up to 8 threads", () =>
  withGlobals(async () => {
    const { module, calls } = await runtime({});
    assert.deepEqual(module.defaultRuntimeOptions(), { threads: 8, gpu: true });
    assert.equal(module.threadCount(4), 4);
    assert.equal(module.threadCount(8), 6);
    assert.equal(module.threadCount(16), 8);
    await ask(module);
    assert.deepEqual(calls, ["gpu"]);
  }));

test("a model the GPU cannot load is loaded again on the CPU, and stays there", () =>
  withGlobals(async () => {
    const { module, calls } = await runtime({
      loadModel: (options) => {
        if (options.n_gpu_layers > 0) throw new Error("WebGPU device lost");
      },
    });
    const body = await ask(module);
    assert.equal(body.choices[0].text, "訳");
    await ask(module);
    assert.deepEqual(calls, ["gpu", "cpu"]);
    assert.equal(module.defaultRuntimeOptions().gpu, false);
  }));

test("a missing model is not blamed on the GPU", () =>
  withGlobals(async () => {
    const { module, calls } = await runtime({ missing: true });
    await assert.rejects(ask(module), /モデルがありません/);
    assert.deepEqual(calls, []);
    assert.equal(module.defaultRuntimeOptions().gpu, true);
  }));

test("when the GPU fails while translating, the same paragraph is translated again on the CPU", () =>
  withGlobals(async () => {
    const { module, calls } = await runtime({
      createCompletion: (device) => {
        if (device === "gpu") throw new Error("WebGPU device lost");
      },
    });
    const body = await ask(module);
    assert.equal(body.choices[0].text, "訳");
    await ask(module);
    assert.deepEqual(calls, ["gpu", "cpu"]);
    assert.equal(module.defaultRuntimeOptions().gpu, false);
  }));

test("if the CPU fails too, both reasons are reported and the GPU stays in use", () =>
  withGlobals(async () => {
    const { module, calls } = await runtime({
      loadModel: (options) => {
        throw new Error(options.n_gpu_layers > 0 ? "GPU OOM" : "CPU OOM");
      },
    });
    await assert.rejects(ask(module), /CPU OOM.*GPUでも失敗.*GPU OOM/);
    assert.deepEqual(calls, ["gpu", "cpu"]);
    assert.equal(module.defaultRuntimeOptions().gpu, true);
  }));

test("a model being released is fully closed before the next one loads", () =>
  withGlobals(async () => {
    const events = [];
    let finishExit;
    const { module, calls } = await runtime({
      exit: async () => {
        events.push("exit started");
        await new Promise((resolve) => (finishExit = resolve));
        events.push("exit finished");
      },
      loadModel: () => {
        events.push(`load ${calls.length}`);
      },
    });
    await ask(module);
    const release = module.releaseBrowserModel();
    const next = ask(module);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(events, ["load 1", "exit started"]);
    finishExit();
    await Promise.all([release, next]);
    assert.deepEqual(events, [
      "load 1",
      "exit started",
      "exit finished",
      "load 2",
    ]);
  }));
