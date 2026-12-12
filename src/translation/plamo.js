// PLaMo runs entirely inside this browser; there is no inference HTTP endpoint.
import { MissingTranslationsError } from "./gemini.js";
import { browserCompletion } from "./browser-runtime.js";
import { DEFAULT_PLAMO_MODEL, modelInfo } from "./browser-models.js";
export { DEFAULT_PLAMO_MODEL } from "./browser-models.js";

const LANGUAGES = new Set([
  "en",
  "ja",
  "zh-hans",
  "ko",
  "fr",
  "de",
  "es",
  "ru",
]);
const language = (code) => (code === "zh" ? "zh-hans" : code);

export function plamoCacheKey(model, source, target) {
  return JSON.stringify([
    "plamo-browser-pfml3-v1",
    model,
    modelInfo(model).sha256,
    source,
    target,
  ]);
}

// 1つの段落だけの失敗（訳文が途中で切れた、など）。モデルは動いているので、ほかの段落は続けて訳す。
// モデルを読み込めない、実行が落ちた、などエンジン全体の失敗はこの型にしない
export class PlamoBlockError extends Error {
  constructor(reason, message, translated = "") {
    super(message);
    this.name = "PlamoBlockError";
    this.reason = reason;
    this.translated = translated;
  }
}

function safeText(text) {
  if (/<\|plamo:[^>]*\|>/.test(text))
    throw new PlamoBlockError(
      "reserved",
      "原文にPLaMoの予約トークンが含まれるため翻訳できません"
    );
  return text;
}

export function buildPlamoPrompt(text, source, target, context = "") {
  source = language(source);
  target = language(target);
  if (!LANGUAGES.has(source) || !LANGUAGES.has(target))
    throw new Error("PLaMoで未対応の言語コードです");
  return (
    "<|plamo:tag|>dataset<|plamo:msg|>translation" +
    (context ? "<|plamo:tag|>context<|plamo:msg|>" + safeText(context) : "") +
    "<|plamo:tag|>input<|plamo:key|>lang<|plamo:val|>" +
    source +
    "<|plamo:msg|>" +
    safeText(text) +
    "<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>" +
    target +
    "<|plamo:msg|>"
  );
}

// Bound requests for the 8K context (n_ctx 8192). Keep Unicode code points intact.
export function splitPlamoText(text, limit = 1200) {
  const chars = Array.from(text),
    out = [];
  for (let start = 0; start < chars.length;) {
    let end = Math.min(start + limit, chars.length);
    if (end < chars.length) {
      for (let i = end; i > start + limit / 2; i--)
        if (/[\s。！？]/u.test(chars[i - 1])) {
          end = i;
          break;
        }
    }
    out.push(chars.slice(start, end).join(""));
    start = end;
  }
  return out;
}

export function createPlamoTranslator({
  model = DEFAULT_PLAMO_MODEL,
  sourceLanguage = "en",
  targetLanguage = "ja",
  signal,
  onWait = () => {},
  complete = browserCompletion,
} = {}) {
  modelInfo(model);
  async function request(text, context) {
    signal?.throwIfAborted();
    const body = await complete({
      model,
      prompt: buildPlamoPrompt(text, sourceLanguage, targetLanguage, context),
      signal,
      onWait,
    });
    signal?.throwIfAborted();
    const choice = body.choices?.[0];
    const result = choice?.text?.trim() || "";
    if (choice && choice.finish_reason !== "stop")
      throw new PlamoBlockError(
        "truncated",
        "PLaMoの訳文が出力の上限で途中で切れました",
        result
      );
    if (!result || /<\|plamo:/.test(result))
      throw new PlamoBlockError(
        "invalid",
        "PLaMoから有効な訳文が返りませんでした",
        result
      );
    return result;
  }

  // 出力は温度0で決まるので、同じ入力で訳し直しても同じ結果になる。
  // 一度失敗した段落は、短く区切って入力を変えてから訳し直す
  const failedBefore = new Set();
  async function translateText(text, context = "", limit = 900) {
    const out = [];
    for (const part of splitPlamoText(text, limit))
      out.push(await request(part, context));
    return out.join("\n");
  }

  return {
    async translateBatch(texts, onEach = () => {}) {
      const out = [];
      for (let i = 0; i < texts.length; i++) {
        const text = await translateText(texts[i]);
        out.push(text);
        onEach(i, text);
      }
      return out;
    },
    async translateDocument(
      pages,
      ids,
      onTranslation = () => {},
      onBatch = () => {}
    ) {
      const blocks = pages.flatMap((p) => p.blocks);
      const positions = new Map(blocks.map((b, i) => [b.id, i]));
      const out = new Map(),
        issues = [];
      try {
        for (let index = 0; index < ids.length; index++) {
          signal?.throwIfAborted();
          const id = ids[index],
            position = positions.get(id),
            block = blocks[position];
          if (!block) throw new Error("翻訳対象の原文が見つかりません");
          // Keep formulas in the original PDF rather than risking altered notation.
          const context = Array.from(
            blocks
              .slice(Math.max(0, position - 1), position + 2)
              .filter((b) => b.id !== id)
              .map((b) => b.text)
              .join("\n")
          )
            .slice(0, 400)
            .join("");
          let text;
          try {
            text =
              block.mathUncertain || block.mathSpans?.length
                ? null
                : await translateText(
                    block.text,
                    // 前後の段落は参考に添えるだけ。予約トークンを含むなら添えない
                    /<\|plamo:/.test(context) ? "" : context,
                    failedBefore.has(id) ? 300 : 900
                  );
          } catch (error) {
            signal?.throwIfAborted();
            if (!(error instanceof PlamoBlockError)) throw error;
            // この段落だけを翻訳できなかったものとして残し、次の段落へ進む
            failedBefore.add(id);
            issues.push({
              id,
              reason: error.reason,
              translated: error.translated,
            });
            continue;
          }
          signal?.throwIfAborted();
          out.set(id, text);
          onTranslation(id, text);
          onBatch({ translations: new Map([[id, text]]) });
        }
      } catch (error) {
        signal?.throwIfAborted();
        // モデルを読み込めない・実行が落ちたなど。原因をそのまま伝える
        // （訳せた段落は onBatch で確定済みなので、再試行では残りだけを訳す）
        throw error;
      }
      if (issues.length)
        throw new MissingTranslationsError(
          `${issues.length}段落を翻訳できませんでした`,
          out,
          issues.map((issue) => issue.id),
          issues
        );
      return out;
    },
  };
}
