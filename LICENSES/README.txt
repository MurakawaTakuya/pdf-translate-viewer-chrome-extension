PDF翻訳ビューア に同梱しているソフトウェア・フォントのライセンス
==============================================================

lib/pdf.min.mjs, lib/pdf.worker.min.mjs
  pdf.js 4.10.38 — Copyright 2024 Mozilla Foundation
  Apache License 2.0 → LICENSES/Apache-2.0.txt

lib/pdf-lib.esm.min.js
  pdf-lib 1.17.1 — Copyright (c) 2019 Andrew Dillon — MIT → LICENSES/pdf-lib-LICENSE.txt
  （内部に pako (MIT/zlib → LICENSES/pako-LICENSE.txt) と
    tslib (Copyright (c) Microsoft Corporation, Apache License 2.0) を含む）

lib/fontkit.umd.min.js
  @pdf-lib/fontkit 1.1.1 — MIT → LICENSES/fontkit-LICENSE.txt（1か所改変あり）
  （内部に pako を含む）

fonts/BIZUDPMincho-Regular.ttf
  BIZ UDPMincho — Copyright 2022 The BIZ UDMincho Project Authors
  SIL Open Font License 1.1 → fonts/OFL-BIZUDMincho.txt

fonts/BIZUDPGothic-Regular.ttf, fonts/BIZUDPGothic-Bold.ttf
  BIZ UDPGothic — Copyright 2022 The BIZ UDGothic Project Authors
  SIL Open Font License 1.1 → fonts/OFL-BIZUDGothic.txt

ブラウザ内PLaMo実行に追加した依存関係
  lib/wllama/ — @wllama/wllama 4.0.0 (MIT), llama.cpp (MIT)
  lib/hashes/ — @noble/hashes 2.5.0 (MIT)
  詳細とライセンスは browser-runtime-NOTICES.txt、wllama-LICENSE.txt、
  llama.cpp-LICENSE.txt、noble-hashes-LICENSE.txt を参照してください。
  PLaMoモデル重みは同梱しません。利用にはPLaMo Community Licenseが適用されます。
