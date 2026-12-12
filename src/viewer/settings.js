// 開いたときの自動翻訳とGemini APIの設定
import {
  createGeminiTranslator,
  DEFAULT_MODEL,
} from "../translation/gemini.js";
import {
  PLAMO_MODELS,
  modelForSize,
  modelInfo,
  modelStatus,
  prepareModel,
  removeModel,
} from "../translation/browser-models.js";
import { releaseBrowserModel } from "../translation/browser-runtime.js";
import { dismissOnOutsideClick } from "./dialog.js";
import { showVersion } from "./app-version.js";

const DEFAULTS = {
  autoTranslate: true,
  geminiKey: "",
  geminiModel: DEFAULT_MODEL,
  // ローカルAIの既定のエンジン: "chrome"（ブラウザ内蔵）か、PLaMoのモデル。
  // PDFを開いたときの自動翻訳と、「ローカルAI」ボタンで最初に選ばれているもの。
  // PLaMoはモデルのダウンロードが要るので、選んだ人だけが使う
  localEngine: "chrome",
};

const localEngineOf = (value) =>
  Object.hasOwn(PLAMO_MODELS, value) ? value : "chrome";

// 拡張機能の保存領域（この拡張だけが読める）に保存する。拡張の外で開いたとき（開発用）は localStorage
const area = self.chrome?.storage?.local;

// 廃止されたモデル → 代わりのモデル。Gemini 4 Argonは2026年12月15日に廃止され、
// それ以降はGemini 4 Carbonへ（Carbonの料金で）回されるため、勧められているNeonにする
const RETIRED_MODELS = { "gemini-4-argon": "gemini-4-neon" };

export async function loadSettings() {
  const settings = await readSettings();
  settings.localEngine = localEngineOf(settings.localEngine);
  const replacement = RETIRED_MODELS[settings.geminiModel];
  if (!replacement) return settings;
  const next = { ...settings, geminiModel: replacement };
  await saveSettings(next).catch(() => {});
  return next;
}

async function readSettings() {
  if (area) return { ...DEFAULTS, ...(await area.get(DEFAULTS)) };
  try {
    return {
      ...DEFAULTS,
      ...JSON.parse(localStorage.getItem("settings") || "{}"),
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export async function saveSettings(s) {
  if (area) await area.set(s);
  else localStorage.setItem("settings", JSON.stringify(s));
}

const $ = (s) => document.querySelector(s);

// 設定ダイアログを開く。保存されたら新しい設定、キャンセルなら null を返す
// savedTranslations: 保存した翻訳の { count(), clear() }（使えない環境では null）
export function openSettings(current, { savedTranslations = null } = {}) {
  const dlg = $("#settings");
  dismissOnOutsideClick(dlg);
  const form = dlg.querySelector("form");
  const autoInput = $("#autoTranslate");
  const keyInput = $("#apiKey");
  const modelInput = $("#model");
  const modelPreset = $("#modelPreset");
  const testOut = $("#testResult");
  const testButton = $("#testKey");
  const localEngine = $("#localEngine"),
    modelFile = $("#plamoFile"),
    plamoOut = $("#plamoResult");
  localEngine.value = localEngineOf(current.localEngine);
  // PLaMoのモデルは、ツールバーの「ローカルAI」ボタンで選び、押したときにダウンロードする。
  // ここでは、保存してあるモデルの確認・削除と、手持ちのファイルの取り込みだけを扱う
  let plamoJob = null,
    statusVersion = 0;
  async function refreshModels() {
    const version = ++statusVersion;
    for (const id of Object.keys(PLAMO_MODELS)) {
      const state = $(`[id="plamoState-${id}"]`),
        remove = $(`[id="plamoRemove-${id}"]`);
      let ready = false,
        message;
      try {
        ready = (await modelStatus(id)).ready;
      } catch (e) {
        message = e.message;
      }
      if (version !== statusVersion) return;
      state.textContent =
        message ?? (ready ? "ダウンロード済み" : "未ダウンロード");
      remove.hidden = !ready;
      remove.disabled = false;
      remove.onclick = async () => {
        remove.disabled = true;
        try {
          // 読み込んでいるモデルを手放してから消す（消したファイルを読み続けないように）
          await releaseBrowserModel();
          await removeModel(id);
          plamoOut.textContent = `${modelInfo(id).label}を削除しました`;
        } catch (e) {
          plamoOut.textContent = "削除できませんでした: " + e.message;
        }
        void refreshModels();
      };
    }
  }
  function stopPlamoJob() {
    plamoJob?.abort();
    plamoJob = null;
    modelFile.disabled = false;
  }
  async function importModel(file) {
    stopPlamoJob();
    const model = modelForSize(file.size);
    if (!model) {
      plamoOut.textContent =
        "公式のQ4_K_Mファイル（0.8Bまたは2B）と大きさが一致しません";
      return;
    }
    const job = new AbortController(),
      { label } = modelInfo(model);
    plamoJob = job;
    modelFile.disabled = true;
    plamoOut.textContent = `${label}を取り込み中…`;
    try {
      await prepareModel(model, {
        signal: job.signal,
        file,
        onProgress: ({ loaded, total }) => {
          if (plamoJob === job)
            plamoOut.textContent = `${label}を取り込み中… ${Math.floor((loaded / total) * 100)}%`;
        },
      });
      if (plamoJob === job)
        plamoOut.textContent = `${label}を取り込みました（SHA-256を確認済み）`;
    } catch (e) {
      if (plamoJob === job)
        plamoOut.textContent = "取り込めませんでした: " + e.message;
    } finally {
      if (plamoJob === job) {
        stopPlamoJob();
        modelFile.value = "";
        void refreshModels();
      }
    }
  }
  plamoOut.textContent = "";
  modelFile.value = "";
  modelFile.onchange = () => {
    if (modelFile.files?.[0]) void importModel(modelFile.files[0]);
  };
  void refreshModels();
  let testJob = null;
  function stopTest(message) {
    const job = testJob;
    testJob = null;
    if (job) {
      clearTimeout(job.timer);
      job.controller.abort();
    }
    testButton.textContent = "接続テスト";
    if (message !== undefined) testOut.textContent = message;
  }
  stopTest();
  showVersion($("#appVersion"));

  autoInput.checked = current.autoTranslate !== false;
  keyInput.value = current.geminiKey;
  keyInput.type = "password";
  modelInput.value = current.geminiModel;
  modelPreset.value = [...modelPreset.options].some(
    (option) => option.value === current.geminiModel
  )
    ? current.geminiModel
    : "custom";
  modelInput.hidden = modelPreset.value !== "custom";
  let customModel = modelInput.hidden ? "" : current.geminiModel;
  let previousPreset = modelPreset.value;
  modelPreset.onchange = () => {
    stopTest("");
    if (previousPreset === "custom") customModel = modelInput.value;
    modelInput.hidden = modelPreset.value !== "custom";
    modelInput.value = modelInput.hidden ? modelPreset.value : customModel;
    previousPreset = modelPreset.value;
  };
  testOut.textContent = "";
  showSavedTranslations(savedTranslations);

  $("#toggleKey").onclick = () => {
    keyInput.type = keyInput.type === "password" ? "text" : "password";
  };
  $("#clearKey").onclick = () => {
    stopTest("");
    keyInput.value = "";
  };
  keyInput.oninput = modelInput.oninput = () => stopTest("");
  $("#testKey").onclick = async () => {
    if (testJob) {
      stopTest("接続テストを中断しました");
      return;
    }
    if (!keyInput.value.trim()) {
      testOut.textContent = "APIキーを入力してください";
      return;
    }
    const job = { controller: new AbortController() };
    testJob = job;
    const model = modelInput.value.trim() || DEFAULT_MODEL;
    testButton.textContent = "テストを中断";
    testOut.textContent = `${model}：接続テスト中…`;
    job.timer = setTimeout(() => {
      if (testJob === job)
        stopTest(
          "NG：30秒以内に接続テストが完了しませんでした。モデル側の混雑・利用可否や通信状態を確認してください"
        );
    }, 30000);
    try {
      const tr = createGeminiTranslator({
        apiKey: keyInput.value.trim(),
        model,
        signal: job.controller.signal,
        sourceLanguage: "en",
        targetLanguage: "ja",
        onWait: (m) => {
          if (testJob === job) testOut.textContent = m;
        },
      });
      await tr.translateBatch(["Hello, world."], (_, t) => {
        if (testJob === job) testOut.textContent = `OK（${model}）：「${t}」`;
      });
    } catch (e) {
      if (testJob === job) testOut.textContent = "NG：" + e.message;
    } finally {
      if (testJob === job) stopTest();
    }
  };

  dlg.showModal();
  return new Promise((resolve) => {
    let saving = false;
    dlg.oncancel = () => {
      stopTest();
      stopPlamoJob();
      resolve(null);
    }; // Esc
    dlg.onclose = () => {
      stopTest();
      stopPlamoJob();
      if (!saving) resolve(null);
    }; // 外側クリックもキャンセル扱い
    // close イベントは描画のタイミングまで遅れることがあるので、ボタンの submit で判定する
    form.onsubmit = async (e) => {
      stopTest();
      stopPlamoJob();
      if (e.submitter?.value !== "save") {
        resolve(null);
        return;
      }
      e.preventDefault();
      saving = true;
      const next = {
        autoTranslate: autoInput.checked,
        geminiKey: keyInput.value.trim(),
        geminiModel: modelInput.value.trim() || DEFAULT_MODEL,
        localEngine: localEngineOf(localEngine.value),
      };
      try {
        await saveSettings(next);
        dlg.close("save");
        resolve(next);
      } catch (error) {
        saving = false;
        plamoOut.textContent = "設定を保存できませんでした：" + error.message;
      }
    };
  });
}

function showSavedTranslations(saved) {
  const button = $("#clearSavedTranslations"),
    info = $("#savedTranslationsInfo");
  if (!button || !info) return;
  button.disabled = !saved;
  info.textContent = saved ? "" : "この環境では保存できません";
  if (!saved) return;
  const refresh = () =>
    saved.count().then(
      (n) => {
        info.textContent = `${n}文書`;
        button.disabled = n === 0;
      },
      () => {
        info.textContent = "読み込めませんでした";
      }
    );
  refresh();
  button.onclick = async () => {
    button.disabled = true;
    try {
      await saved.clear();
      info.textContent = "削除しました";
    } catch {
      info.textContent = "削除できませんでした";
      button.disabled = false;
    }
  };
}
