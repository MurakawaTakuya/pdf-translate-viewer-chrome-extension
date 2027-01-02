# エージェント向けの指示

このリポジトリで作業するAIエージェント（Claude Code、Codexなど）への指示。

## 全体

- ビルドはない。拡張機能は素のESモジュールで、`src/`（`manifest.json`のあるフォルダー）をそのまま読み込む。
  拡張機能が読み込むファイルは`src/`に置き、ルートには開発用のもの（テスト、スクリプト、設定、記録）だけを置く。
- `src/`の直下には入口（`manifest.json`、`background.js`、`viewer.html`、`popup.html`）だけを置き、モジュールは機能ごとのフォルダー
  （`viewer/`、`translation/`、`citations/`、`pdf/`、`popup/`、`content/`）に入れる。
  `viewer.html`は直下から動かさない（URLが変わると、開いたままのタブや履歴のリンクが壊れる）。
  `fetch("fonts/…")`のようにページのURLを基準にするパスは、モジュールの場所ではなく`src/`の直下から数える。
- コミットの前に`npm run check`（lint・整形・テスト）を通す。GitHub ActionsもPRとmainへのpushで同じものを回す。
- 外部に送ってよいのは、論文の識別子・題名・論文のページのURLだけ。PDF本文、Gemini APIキーは送らない。CookieはOpenReview自身への問い合わせにだけ付ける。

## リリース

GitHubのReleaseに付ける配布用のzipは、次の手順で作る。

1. `src/manifest.json`、`package.json`、`package-lock.json`の版を上げる（揃っているかは`tests/version.test.mjs`が確かめる）。PRを作り、CIが通ったらマージする。
2. mainで`node scripts/build-release.mjs`を流す。`dist/release/`に`pdf-translate-viewer-vX.Y.Z.zip`と`SHA256SUMS.txt`ができる。
   - zipの中は`pdf-translate-viewer/`フォルダ1つで、拡張機能が読み込むファイルと`README.txt`だけが入る。
   - 入れるファイルは、`src/`の中身すべてと`LICENSES/`。拡張機能が参照するファイルがすべて入っているかは`tests/release.test.mjs`が確かめる。
   - `README.txt`は`scripts/release/README.txt`から作る。インストール・更新の手順を変えたら、ここも直す。
3. `gh release create vX.Y.Z --repo MurakawaTakuya/pdf-translate-viewer-chrome-extension`で、zipと`SHA256SUMS.txt`を付けて出す。リリースノートは日本語で、前の版からの変更、検証、インストール・更新の手順を書く。
4. Releaseからzipを落とし直し、`shasum -a 256 -c SHA256SUMS.txt`で一致を確かめる。

## 引用（BibTeX）のコードを変えたとき

対象: `src/citations/`の`citations.js`、`local-citations.js`、`citation-ui.js`、PDFの題名や識別子の読み取り。

CIのテストは保存した応答で動くので、会議のサイトや書誌サービスに実際に問い合わせたときの正しさは確かめられない。次の順で確かめ、結果をユーザーに報告する。

1. `npm run check`を通す。
2. 手で確かめた正解との比較を、実際のサービスで回す。すべてOKであること（OpenReviewとCVFのSKIPは可。CVFがSKIPになったら、下の「CVFがスクリプトを断るとき」も行う）。

   ```sh
   node scripts/evaluation/bibliography-accuracy.mjs --run
   ```

3. 無作為の3つの標本で評価を回す。1つの標本で30〜40分ほどかかるので、バックグラウンドで回す。出力はリポジトリの外に置く（PDFの保存先も兼ねる）。

   ```sh
   node scripts/evaluation/bibliography-eval.mjs --sample scripts/evaluation/bibliography-sample.json --output <作業用の場所>/sample --run
   node scripts/evaluation/bibliography-eval.mjs --sample scripts/evaluation/bibliography-sample-heldout.json --output <作業用の場所>/heldout --run
   node scripts/evaluation/bibliography-eval.mjs --sample scripts/evaluation/bibliography-sample-recent.json --output <作業用の場所>/recent --run
   ```

   - 最初の2つは2018〜2023年、3つ目は2024・2025年の論文。3つ目は、会議のサイトの作りの変化（PMLRのPDFがGitHubに移ったなど）に気づくためのもの。
   - 3つを同じ日に続けて回すと、OpenAlexの1日の上限に近づく。上限に当たったら（`429`など）、日を改めてもう一度流す。

   - 通信の失敗（`fetch failed`など）は、同じコマンドをもう一度流すと、失敗した分だけやり直す。
   - 変更が一部の会議にしか効かないときは、`--only NeurIPS`のように絞ってよい。ただし、絞った理由を報告に書く。
4. それぞれの`OUT/report.md`を、[reports/bibliography-accuracy.md](reports/bibliography-accuracy.md)の数字と比べる。
   - **別の論文の引用（見つかった引用で題名が正解と違うもの）が1件でも出たら、直すまで先に進まない。**
   - 正解率が下がったものは、すべて原因を調べて報告する。外部のデータの変化（会議のサイトの作りの変更など）か、コードの後退かを分ける。
5. 数字が変わったら、`reports/bibliography-accuracy.md`、3つの詳しい報告（`reports/bibliography-accuracy-sample.md`、`reports/bibliography-accuracy-heldout.md`、`reports/bibliography-accuracy-recent.md`）、READMEの数字を更新する。研究室のNotionの紹介ページにも正解率を載せているので、変わったことをユーザーに伝える（書き込みはユーザーのOKを取ってから）。

### CVFがスクリプトを断るとき

CVF（CVPR・ICCV・WACVの公式サイト）は、2027年1月から、スクリプトと自動操作のブラウザに403を返す。普段のChromeと拡張機能からは使えるので、コードの後退ではない。評価のスクリプトは、CVFが403を返す間、CVFが要る論文をSKIPにして数えない。

- 普段のChromeで https://arxiv.org/pdf/2301.08243 を開き、ツールバーの引用ボタンを押して、「取得元」が「CVF公式」で始まり、題名・著者・年・会議名が`scripts/evaluation/bibliography-golden.json`の正解と合うことを確かめる。エージェントは拡張機能の画面を操作できないので、ユーザーに頼む。
- 「取得元」が「CVF公式」にならないときは、拡張機能もCVFに断られている。ユーザーに伝えて、直し方を相談する。
- ブラウザを装うなどして、スクリプトからの403を避けない。
- 報告には、CVFの何件を確かめられなかったかを書く。正解率はCVFを除いた数字になるので、`reports/`とREADMEの数字（CVFを含む）とは会議ごとに比べ、書き換えない。

### 評価を公正に保つ

- 正解は各会議の公式BibTeX。拡張機能の出力から正解を作らない。
- 標本の論文に合わせただけの修正（特定の論文の題名や著者を見て分岐するなど）はしない。
- 標本で見つけた誤りを直したら、そのことを報告に書く。その標本は、もう「まだ見ていない標本」ではなくなる。新しい標本（`bibliography-sample-heldout.json`）と2024・2025年の標本（`bibliography-sample-recent.json`）も、すでにそうなっている。
- 修正を大きく重ねたあとは、新しい乱数の種で標本を作る（`bibliography-sample.mjs --seed N`、2024年以降の論文なら`--set recent`も付ける）。これまでの種（20261202〜20261204）は使わない。評価を流す前にコミットして固定する。
- OpenAlexはAPIキーなしで使っており、同じIPアドレスからの1日の利用量に上限がある。評価を何度も続けて回さない。
