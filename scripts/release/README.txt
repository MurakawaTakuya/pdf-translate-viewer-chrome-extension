PDF翻訳ビューア v{{VERSION}}

PLaMoブラウザ内翻訳（0.8B / 2B）
ツールバーの「ローカルAI」ボタンの右の▾でPLaMoのモデルを選び、ボタンを押してください。
0.8Bは約573 MB、2Bは約1.81 GBです。初めて使うモデルは、確認のあとダウンロードし、
検証が済むとそのまま翻訳を始めます。次回以降はブラウザ内に保存したモデルを再利用します。
別のサーバー、PowerShell、Python、Node.jsの起動は不要です。
ローカルAIの既定はブラウザ内蔵翻訳です。設定の「ローカルAIの既定」でPLaMoに変えられます。
モデルにはPLaMo Community Licenseが適用されます。重みはこのZIPに含みません。
https://plamo.preferredai.jp/plamo-community-license/
対応する最新版デスクトップChromeを使用してください。実機確認はWindowsのChromeで実施。

以下は既存機能の説明です。「ローカルAI」はブラウザ内蔵翻訳を指します。

インストール
1. このZIPを展開し、できた pdf-translate-viewer フォルダを、消さない場所へ移します。
   例: Macは ~/Applications/pdf-translate-viewer
       Windowsは C:\Users\<ユーザー名>\Extensions\pdf-translate-viewer
   ダウンロードフォルダや、iCloud Drive・OneDriveで同期しているフォルダは避けてください。
2. 拡張機能の管理画面を開き、開発者向けのモードをONにします。
   Chrome: chrome://extensions の「デベロッパー モード」
   Edge:   edge://extensions の「開発者モード」
3. Chromeは「パッケージ化されていない拡張機能を読み込む」、Edgeは「展開して読み込み」を押します。
4. 1で移した、manifest.jsonのある pdf-translate-viewer フォルダを選びます。
5. PDFを開きます。既定ではローカルAIの日本語翻訳が始まります。

フォルダについての注意
- ブラウザは拡張機能をコピーせず、このフォルダをそのまま読み込みます。フォルダを消すと動かなくなります。
- 読み込んだあとにフォルダを移動・改名すると、別の拡張機能として扱われ、
  Gemini APIキーなどの設定が引き継がれません。

更新
1. 新しいZIPを展開します（pdf-translate-viewer フォルダができます）。
2. 今ブラウザへ読み込ませているフォルダを開き、中身をすべて削除します。
   フォルダ自体は削除せず、場所と名前も変えません。
3. 新しい pdf-translate-viewer フォルダの中身を、そのフォルダへ移します。
4. 拡張機能の画面で再読み込み（丸い矢印）を押し、PDFの元URLを開き直します。
フォルダの場所と名前が同じなら、APIキーなどの設定はそのまま残ります。
拡張機能の画面の「削除」は押さないでください（設定も消えます）。
v0.8.7以前の「pdf-translate-viewer-v0.8.7」などのフォルダも、名前はそのままで大丈夫です。
念のため、更新の前にAPIキーを控えておくと安心です。

動作環境
Chrome 138以降、またはChromiumベースのEdgeが必要です。
ローカルAIはChrome 138以降・Edge 148以降で使えます。
元のPDF URLを保つ自動表示は、Chrome 151以降とEdgeで使えます。
ローカルAIの初回利用では翻訳モデルのダウンロードが必要になる場合があります。
Geminiを使う場合は、右上の設定へ自分のAPIキーを入力してください。
無料枠・課金条件は利用するGoogleプロジェクトとモデルに従います。
Node.jsやnpmによるインストール作業は不要です。

引用
NeurIPS・ICML・CVPR・ICCV・ACL・ICLR・JMLRなどは、会議・雑誌の公式BibTeXで引用します。
arXivのPDFや手元のPDFからでも、会議・雑誌に載った論文なら公式の版を探します。
使っている版数は、右上の設定（歯車）の見出しに表示されます。
Safariは試験的な対応で、このZIPでは使えません（リポジトリのREADMEを参照）。

使い方: https://github.com/MurakawaTakuya/pdf-translate-viewer-chrome-extension
fork元: https://github.com/kobayashi-31/pdf-translate-viewer-chrome-extension
ライセンス: LICENSES/ と fonts/ 内の各ライセンスを参照してください。
