# PLaMoブラウザ内翻訳の検証記録

> この記録は、PR #30のコミット（`8d0d312`）の時点のもの。その後、モデルは設定画面ではなく「ローカルAI」ボタンの▾で選び、初めて使うときにダウンロードする形に変わった。GPU（WebGPU）も使うようになった。今の動作は[README](../README.md)を、macOSでの確認と速さは[翻訳エンジンの比較](translation-comparison.md)を参照。

確認日：2026-12-11。対象ブランチ：`feat/plamo-browser`。

## 自動チェック

`npm ci --no-audit --no-fund` 後に `npm run check` を実行。

- ESLint：合格。
- Prettier：合格。
- Nodeテスト：462件合格、失敗0件。元の443件とPLaMo関連の追加19件を含む。
- `git diff --check`：合格。

拡張の実行ファイルは既存の方針どおり `src/` に配置し、追加テストはルートの `tests/` に移植した。Geminiの実装および引用モジュールの内容は変更していない。

## forkの実機確認

WindowsのChrome for Testing 160.0.8195.19で、forkの `src/` を新規の専用プロファイルへ読み込んだ。拡張IDは `nomnafccdpgfiinppmmpghcaghodblkp`。

1. 英語1ページの検証用PDF（見出し1つ、本文3段落）を開く。
2. 設定画面からPLaMo 3 Translate 0.8Bの公式Q4_K_Mを初回ダウンロード（573,126,848 bytes）。保存とSHA256検証の完了を確認。
3. 「ブラウザ内で翻訳テスト」が成功。「会議は来週の月曜日に延期されました。」と表示。
4. 設定を保存し、PDF画面のPLaMoボタンを押す。見出しと本文3段落すべての日本語訳を対訳表示できた。

本文の例：

> This model translates documents on your own computer.

訳文：このモデルは、ご自身のコンピューターで文書を翻訳します。

推論サーバーは使用していない。検証用のlocalhost HTTPサーバーはPDFの配信だけに使用し、翻訳は拡張同梱のwllama/WASMがブラウザ内で実行した。GGUFモデルやChrome実行ファイル・プロファイルはリポジトリへ含めていない。

![forkの0.8BでPDF対訳を表示](../docs/plamo/fork-0.8b.jpg)

## 既存の確認結果と未確認事項

移植前の配布版では、0.8Bと2Bの取得・PDF翻訳・切り替え・保存データの再利用をWindowsのChromeで確認済み（[0.8B](../docs/plamo/plamo-0.8b.jpg)、[2B](../docs/plamo/plamo-2b.jpg)）。今回のforkでの再実行は0.8Bのみで、2Bの再実行とは区別する。

Geminiは既存の自動テストで回帰確認したが、実APIへの送信は行っていない。macOS／Linuxの実機確認、長文論文の性能評価は未実施。数式を含む段落を原文で保持する制約は利用ガイドに記載している。

GitHubへのpush、Release公開、PR送信はこの作業では実行していない。
