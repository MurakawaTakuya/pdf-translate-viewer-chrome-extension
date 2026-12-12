// Official GGUF weights are downloaded once into this extension's OPFS.
import { sha256 } from "../lib/hashes/sha2.js";

export const DEFAULT_PLAMO_MODEL = "plamo-3-translate-0.8b";
export const PLAMO_MODELS = Object.freeze({
  "plamo-3-translate-0.8b": {
    label: "PLaMo 3 Translate 0.8B",
    short: "PLaMo 0.8B",
    bytes: 573126848,
    revision: "437115d67f543bcf630eac1cdc0735f8cdee4b2e",
    sha256: "70891ec70dc7ab4205745a38307867c2881b99239f20327927633abfe4bc9ec6",
  },
  "plamo-3-translate-2b": {
    label: "PLaMo 3 Translate 2B",
    short: "PLaMo 2B",
    bytes: 1807203040,
    revision: "784723518cc5a92bdca184a79b4b9934c9543b2d",
    sha256: "1ffd9073afcc70e35ccc942428aa2b73d7aa2b9ea779bf504b775369e0276c13",
  },
});

// 画面に出す大きさ（約573MB、約1.81GB）
export const modelSize = (model) => {
  const { bytes } = modelInfo(model);
  return bytes >= 1e9
    ? `約${(bytes / 1e9).toFixed(2)}GB`
    : `約${Math.round(bytes / 1e6)}MB`;
};

// 手持ちのGGUFファイルがどのモデルか。公式ファイルは大きさが違うので、大きさで見分ける
// （中身はこのあとSHA-256で確かめる）
export const modelForSize = (bytes) =>
  Object.keys(PLAMO_MODELS).find((id) => PLAMO_MODELS[id].bytes === bytes) ||
  null;

export function modelInfo(model) {
  const info = PLAMO_MODELS[model];
  if (!info) throw new Error("PLaMoは0.8Bまたは2Bを選択してください");
  return {
    ...info,
    id: model,
    filename: `${model}-Q4_K_M.gguf`,
    url: `https://huggingface.co/pfnet/${model}-GGUF/resolve/${info.revision}/${model}-Q4_K_M.gguf`,
  };
}

async function directory() {
  if (!globalThis.navigator?.storage?.getDirectory)
    throw new Error(
      "このブラウザではモデルを保存できません。通常モードの最新版Chromeを使用してください"
    );
  return (await navigator.storage.getDirectory()).getDirectoryHandle(
    "plamo-weights-v1",
    { create: true }
  );
}

export async function modelStatus(model) {
  const info = modelInfo(model),
    dir = await directory();
  try {
    const marker = JSON.parse(
      await (
        await (await dir.getFileHandle(info.filename + ".json")).getFile()
      ).text()
    );
    const file = await (await dir.getFileHandle(info.filename)).getFile();
    return {
      ready: marker.sha256 === info.sha256 && file.size === info.bytes,
      bytes: info.bytes,
    };
  } catch {
    return { ready: false, bytes: info.bytes };
  }
}

export async function cachedModelFile(model) {
  if (!(await modelStatus(model)).ready)
    throw new Error(
      "PLaMoのモデルがありません。「ローカルAI」ボタンの▾でPLaMoを選んでボタンを押すと、ダウンロードできます"
    );
  const info = modelInfo(model);
  return (await (await directory()).getFileHandle(info.filename)).getFile();
}

export async function writeVerifiedStream(
  reader,
  writable,
  info,
  { signal, onProgress = () => {} } = {}
) {
  const hash = sha256.create();
  let loaded = 0,
    last = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      loaded += value.byteLength;
      if (loaded > info.bytes)
        throw new Error("モデルのファイルサイズが一致しません");
      hash.update(value);
      await writable.write(value);
      if (Date.now() - last > 150 || loaded === info.bytes) {
        onProgress({ loaded, total: info.bytes });
        last = Date.now();
      }
    }
    const digest = Array.from(hash.digest(), (b) =>
      b.toString(16).padStart(2, "0")
    ).join("");
    if (loaded !== info.bytes || digest !== info.sha256)
      throw new Error(
        "モデルのSHA256またはサイズが一致しません。再ダウンロードしてください"
      );
    signal?.throwIfAborted();
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => {});
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

async function prepareUnlocked(model, { signal, onProgress, file } = {}) {
  signal?.throwIfAborted();
  if ((await modelStatus(model)).ready) return cachedModelFile(model);
  const info = modelInfo(model),
    dir = await directory();
  let reader, writable;
  try {
    if (file) {
      if (file.size !== info.bytes)
        throw new Error("選択したモデルとGGUFファイルのサイズが一致しません");
      reader = file.stream().getReader();
    } else {
      const response = await fetch(info.url, {
        signal,
        credentials: "omit",
        referrerPolicy: "no-referrer",
      });
      if (!response.ok || !response.body)
        throw new Error(
          `モデルを取得できませんでした（HTTP ${response.status}）`
        );
      reader = response.body.getReader();
    }
    writable = await (
      await dir.getFileHandle(info.filename, { create: true })
    ).createWritable();
    await writeVerifiedStream(reader, writable, info, { signal, onProgress });
    const marker = await (
      await dir.getFileHandle(info.filename + ".json", { create: true })
    ).createWritable();
    try {
      await marker.write(JSON.stringify({ sha256: info.sha256 }));
      await marker.close();
    } catch (e) {
      await marker.abort().catch(() => {});
      throw e;
    }
    return cachedModelFile(model);
  } catch (error) {
    await dir.removeEntry(info.filename + ".json").catch(() => {});
    await dir.removeEntry(info.filename).catch(() => {});
    signal?.throwIfAborted();
    if (error.name === "QuotaExceededError")
      throw new Error("モデルを保存する空き容量が不足しています", {
        cause: error,
      });
    throw error;
  }
}

// 保存したモデルを消す。ダウンロードと同じロックを使い、書き込みの途中では消さない
export function removeModel(model) {
  const info = modelInfo(model);
  return navigator.locks.request(`plamo-download-${model}`, async () => {
    const dir = await directory();
    await dir.removeEntry(info.filename + ".json").catch(() => {});
    await dir.removeEntry(info.filename).catch(() => {});
  });
}

export function prepareModel(model, options = {}) {
  modelInfo(model);
  // Prevent two PDF tabs writing the same model at the same time.
  return navigator.locks.request(
    `plamo-download-${model}`,
    { signal: options.signal },
    () => prepareUnlocked(model, options)
  );
}
