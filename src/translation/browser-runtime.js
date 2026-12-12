import { cachedModelFile, modelInfo } from "./browser-models.js";

// How the model runs: CPU threads and whether to use WebGPU.
// Leave two cores to the page and the OS, and use at most 8 threads: on an
// M5 (10 cores), 8 threads were 10-20% faster than 4, and 10 were slower than 8.
export const threadCount = (cores = navigator.hardwareConcurrency || 1) =>
  Math.min(cores, 8, Math.max(4, cores - 2));
// WebGPU made the 2B model about 16% faster than 8 CPU threads on an M5. If the
// GPU cannot load or run the model but the CPU can, this page keeps to the CPU.
let gpuFailed = false;
export const defaultRuntimeOptions = () => ({
  threads: threadCount(),
  gpu: !gpuFailed && !!globalThis.navigator?.gpu,
});

let runtime = null,
  selected = null,
  exiting = null,
  queue = Promise.resolve();
function exclusive(task) {
  const job = queue.then(task, task);
  queue = job.catch(() => {});
  return job;
}

// 中断のときは終了を待たずに次へ進むことがあるので、終了の処理を覚えておき、
// 次の読み込みの前に待つ（2Bが2つ同時にメモリに載らないように）
async function dispose() {
  const previous = runtime;
  runtime = selected = null;
  if (previous) exiting = previous.exit().catch(() => {});
  await exiting;
}

async function withAbort(promise, signal, cancel) {
  if (!signal) return promise;
  signal.throwIfAborted();
  let abort;
  const interrupted = new Promise((_, reject) => {
    abort = () => {
      cancel?.();
      reject(signal.reason || new DOMException("中断しました", "AbortError"));
    };
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([promise, interrupted]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export function releaseBrowserModel() {
  return exclusive(dispose);
}

export function browserCompletion({
  model,
  prompt,
  signal,
  onWait = () => {},
  options = defaultRuntimeOptions(),
}) {
  return exclusive(async () => {
    signal?.throwIfAborted();
    modelInfo(model); // 0.8Bか2Bでなければ、ここで止める
    try {
      return await run(model, prompt, options, signal, onWait);
    } catch (error) {
      signal?.throwIfAborted();
      if (!options.gpu || error.notGpu) throw error;
      // GPUで読み込めない・動かないときは、CPUで読み込み直して同じ段落をもう一度訳す
      let result;
      try {
        result = await run(
          model,
          prompt,
          { ...options, gpu: false },
          signal,
          onWait
        );
      } catch (cpuError) {
        signal?.throwIfAborted();
        throw new Error(
          `${cpuError.message}（GPUでも失敗: ${error.message}）`,
          {
            cause: cpuError,
          }
        );
      }
      gpuFailed = true; // CPUでは動いたので、このタブでは以後CPUを使う
      return result;
    }
  });
}

async function run(model, prompt, options, signal, onWait) {
  const key = `${model}:${options.threads}:${options.gpu}`;
  if (selected !== key || !runtime)
    await load(model, options, key, signal, onWait);
  try {
    return await withAbort(
      runtime.createCompletion({
        prompt,
        temperature: 0,
        max_tokens: 2048,
        stream: false,
        stop: ["<|plamo:tag|>", "<|plamo:bos|>"],
        abortSignal: signal,
      }),
      signal,
      () => {
        void dispose();
      }
    );
  } catch (error) {
    await dispose();
    throw error;
  }
}

async function load(model, options, key, signal, onWait) {
  const info = modelInfo(model);
  await dispose();
  // モデルがない・JSPIがないなどは、GPUを使うかどうかと関係ない
  const notGpu = (error) => Object.assign(error, { notGpu: true });
  const file = await cachedModelFile(model).catch((error) => {
    throw notGpu(error);
  });
  signal?.throwIfAborted();
  onWait(`${info.label}をブラウザ内に読み込み中…`);
  const { Wllama } = await import("../lib/wllama/index.js");
  if (!WebAssembly.Suspending)
    throw notGpu(
      new Error(
        "この版はWebAssembly JSPI対応のChromeが必要です。Chromeを最新版に更新してください"
      )
    );
  const loadLog = [];
  let collecting = true;
  const log = (...args) => {
    if (collecting) {
      loadLog.push(args.join(" "));
      if (loadLog.length > 15) loadLog.shift();
    }
  };
  const engine = new Wllama(
    { default: new URL("../lib/wllama/wllama.wasm", import.meta.url).href },
    {
      logger: { debug: log, log, info: log, warn: log, error: log },
    }
  );
  runtime = engine;
  try {
    await withAbort(
      engine.loadModel([file], {
        n_ctx: 8192,
        n_parallel: 1,
        n_batch: 256,
        n_ubatch: 128,
        n_threads: options.threads,
        n_gpu_layers: options.gpu ? 99999 : 0,
        cache_ram_mib: 0,
        cache_idle_slots: false,
        warmup: false,
        jinja: false,
      }),
      signal,
      () => {
        void dispose();
      }
    );
    signal?.throwIfAborted();
    selected = key;
    collecting = false;
    onWait(`${info.label}を読み込みました。翻訳を始めます…`);
  } catch (error) {
    await dispose();
    signal?.throwIfAborted();
    throw new Error(
      `モデルを読み込めませんでした。${error.message} ${loadLog.slice(-4).join(" / ")}`,
      { cause: error }
    );
  }
}
