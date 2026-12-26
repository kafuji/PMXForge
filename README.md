# PMX Forge

MMDモデル（PMX）のセットアップを、人とAIが同じ画面で一緒に進める Windows 用のアプリです。材質、ボーン、剛体、ジョイント、モーフ、表示枠を、動きを見ながら調整できます。

画面に、形（頂点と面）を編集する機能はありません。セットアップ専用の道具なので、モデリングは Blender などで行ってください。

紹介動画（1分32秒、BGMあり）。サンプルモデルの「てるてるちゃん」を使って、材質、剛体とジョイント、物理、AI への依頼、プラグインを順に見せます。

https://github.com/user-attachments/assets/729f40cf-2b76-40c4-b9be-4bbca342c921

![PMX Forge の画面。サンプルモデルの剛体を選んだところ](docs/images/main.png)

[ダウンロード](https://github.com/kafuji/PMXForge/releases) ・ [キーと操作の一覧](docs/keys.md) ・ [変更履歴](CHANGELOG.md) ・ [English](#english)

## 必要なもの

1. Windows 10 か 11（64ビット）
2. AI に頼む機能を使うときだけ、次のどれか1つ。このPCに入れて、サインインしておきます。使用量や料金は、あなたとそのサービスの契約に従います。
   - a. [Claude Code](https://claude.com/claude-code)
   - b. [Codex CLI](https://developers.openai.com/codex/cli)
   - c. [Antigravity CLI](https://antigravity.google)（コマンドの `agy`。Antigravity のエディタだけでは使えません）
   - d. そのほか、GitHub Copilot CLI、Gemini CLI、Cursor CLI、OpenCode など、ACP に対応したもの

どれもなくても、AI 以外の機能はすべて使えます。

## インストール

1. [Releases](https://github.com/kafuji/PMXForge/releases) から、いちばん新しい版のインストーラー（`.exe`）をダウンロードします。
2. ダウンロードしたファイルを開きます。
3. 「WindowsによってPCが保護されました」と出たら、「詳細情報」を押し、「実行」を押します。
   - a. これは、アプリにまだ電子署名（作者を証明する有料の証明書）がないために出ます。ウイルスが見つかったという意味ではありません。
   - b. 署名がないので、偽物かどうかを Windows は見分けられません。必ず上の Releases からダウンロードしてください。
4. 次からの更新は自動です。新しい版が GitHub に出ると、アプリが取り込みます。

## 最初の手順

1. PMX ファイルを画面に落とすか、`Ctrl+O` で開きます。手元にモデルがなければ、[サンプルモデル](samples/teruteru)で試せます（この GitHub のページの緑の「Code」→「Download ZIP」に入っています）。
2. 右ドラッグで回転、中ドラッグで移動、ホイールで拡大します。
3. 左上のタブで「材質」「ボーン」「剛体」などを選び、一覧か画面で直したいものを選びます。値は「プロパティ」で変えます。
4. `Space` で物理が動きます。揺らしたまま値を変えると、すぐに動きに出ます。
5. 迷ったら `F3`。すべての操作を名前で探せます。
6. `Ctrl+S` で保存します。開いたときの内容は、同じ場所に `モデル名.pmx.bak` として残ります。

## できること

1. 編集
   - a. 材質、ボーン（IK、付与、軸）、剛体、ジョイント、モーフ（グループ、ボーン、材質）、表示枠、モデル名とコメント、テクスチャのパス
   - b. 複数を選んでまとめて変更。`*1.2` のような式や、根元から毛先へ段階的に変える入力も使えます
   - c. ミラー編集。左を変えると右にも反転して入ります
   - d. 材質の結合、使っていない頂点とテクスチャの削除
   - e. 選んだボーンに剛体とジョイントを作る「揺れものにする」。スカートの横のつなぎと裏ジョイントも作れる
   - f. 標準ボーンの点検、準標準ボーンの追加、モーフの左右分割、表示枠の整理
   - g. [プラグイン](docs/plugins.md)で道具を加える
   - f. 回数に限りのない「元に戻す」と、編集の履歴
   - g. 材質タイプ（肌、髪、布、金属など）の指定。下の「材質タイプ」へ
2. 確認
   - a. 物理の再生と、体を揺らすテスト。暴れ、伸び、めり込みを数値で探す物理テスト
   - b. モーション（VMD）の再生
   - c. モデルの検証。壊れた参照、名前の重複、見つからないテクスチャなど
   - d. テクスチャの監視。画像をほかのアプリで保存すると、すぐに画面に出ます
   - e. シェーディングの切り替え。MMD と RevivR それぞれの見え方、ソリッド、法線カラー、映り込みの縞、面の表裏、透過、透過ワイヤーなど
   - f. 光の調整。明るい、暗い、夕方、逆光、三点照明などから選ぶか、向き・色・明るさを自分で決める。RevivR の表示では、点光源も含めて4灯まで効く。すべての光での見え方を並べた1枚の画像も作れる。光の設定は PMX に保存しない
   - g. 影。床に落ちる影（地面影）と、モデル自身に落ちる影（セルフ影）を、1つの「影」ボタンで出したり消したりする
3. 画面
   - a. Blender に合わせたキーとマウス。環境設定で変えられます
   - b. パネルの配置、文字とボタンの大きさ、明るい表示と暗い表示、3Dビューの背景の色

## PMX Editor とのやり取り

PMX Editor と同じ CSV を使うので、片方でコピーして、もう片方に貼り付けられます。CSV ファイルも、両方で読み書きできます。

1. やり取りできるもの: 材質、ボーン（IKリンクも）、剛体、ジョイント、モーフ、表示枠
2. 貼り付けたときの動き
   - a. 名前がある行は、同じ名前のものがあれば上書きし、なければ追加します。
   - b. 名前が空欄の行は、選んでいるものに入ります。
   - c. 空欄の項目は、今の値のままです。
3. やり取りできないもの: 頂点、面、ソフトボディ、モデル情報（名前とコメントは、文字としてコピーしてください）

## Blender とつなぐ

Blender でメッシュを編集すると、開いているモデルにすぐ反映します。Blender 4.2 以降と、[mmd_tools](https://extensions.blender.org/add-ons/mmd-tools/) を使います。

1. 準備（1回だけ）
   - a. 「ファイル」→「Blenderとつなぐ…」の「アドオンを保存」で、zip ファイルを保存します。
   - b. Blender の「編集」→「プリファレンス」→「アドオン」を開き、右上の「∨」→「ディスクからインストール」で、その zip を選びます。
2. 使い方
   - a. PMX Forge と Blender で、同じモデルを開きます。Blender では mmd_tools で取り込みます。取り込みの倍率を 0.08 から変えているときは、アドオンの設定も同じ値にします。
   - b. 編集するメッシュを選びます。アーマチュアを選ぶと、その下のメッシュ全部をつなぎます。
   - c. 3Dビューのサイドバー（`N`）の「MMD」タブで、「PMX Forge とつなぐ」を押します。
3. 受け取るもの: 頂点、面、UV、ウェイト、シェイプキー（頂点モーフ）の、つないだ後に変わった分だけです。つなぐ前からある違いは、そのままにします。PMX Forge で済ませた材質、ボーン、剛体、ジョイント、表示枠の設定は残ります。
4. 知っておくこと
   - a. 続けて届いた編集は、PMX Forge の履歴では1つにまとまります。細かく戻すときは、Blender で元に戻してください。PMX Forge で元に戻しても、Blender で次に編集すると、そのメッシュは Blender の今の形にそろいます。
   - b. ミラーなどのモディファイアがあるメッシュは、かけた後の形を送ります。このときシェイプキーの変更は届かず、ポーズやシェイプキーの値を初期に戻すまで待ちます。
   - c. 面を別のオブジェクトに分けると、分けた方は PMX Forge から消えます。残したいときは、分けた方もつなぎ、「新しい頂点と面として加える」を押します。
   - d. 新しいシェイプキー、ボーン、材質の見た目は届きません。新しい材質は、初期設定のまま加わります。
   - e. ソフトボディのあるモデル（PMX 2.1）では、頂点の数を変える編集を受け取れません。
5. 通信は、このPCの中だけで行います。.blend ファイルには何も書き込みません。

## まだできないこと

1. 画面での、形の編集（頂点、面、ウェイト、UV）。頂点モーフとUVモーフは、強さを変えて見ることと、名前や並び順の変更、複製、削除だけできます。今後も、画面には加えない方針です。Blender とつないで編集するか、AI に頼めば、形も変えられます。
2. 材質を新しく作って、面を割り当てること。結合、並べ替え、削除はできます。
3. ソフトボディの編集。モデルに入っていれば、そのまま残します。
4. PMD ファイル。PMX Editor などで PMX に変えてから開いてください。
5. MMD と完全に同じ表示と物理。どちらも近づけていますが、最後の確認は、使うアプリで行ってください。
6. Windows 以外の OS のアプリ。

## AI に頼む

1. 「AI」の欄の上で、頼む相手を選びます。入っていないものを選ぶと、入れ方が出ます。
2. やってほしいことを書きます。例: 「スカートの揺れを、もう少し柔らかくして」
3. AI はモデルを調べて、変更案を出します。画面で変更前と変更後を見比べて、承認か却下を選びます。
4. 「すぐ適用」をオンにすると、確認なしで適用します。どちらの場合も `Ctrl+Z` で戻せます。

どこの話かは、次の3つで伝えられます。添えるものは入力欄の上に札で出て、`×` で外せます。

1. 何もしなくても、選んでいるもの、カメラの向き、見えている材質が伝わります。
2. 「指す」を押し、3Dビューを円形ブラシで塗ると、①②の印が付きます。「①を②くらい広げて」のように書けます。`Shift` で消し、ホイールでブラシの大きさを変えます。AI には、その場所の材質、位置、頂点、近いボーンと剛体が伝わります。右クリックか `Esc` で終わります。
3. 「画像」を押すと、今の画面を、印ごと画像にして添えます。言葉にしにくい見た目の相談に使います。

AI は、用意された操作のほかに、必要な処理をその場でスクリプトに書いて、モデル全体（頂点、面、ウェイト、UV、モーフの中身も）を調べたり変えたりできます。例: 「スカートの裾を少し広げて」「この2つの材質の境目の法線をそろえて」

スクリプトは、通信もファイルの読み書きもできない場所で、モデルの写しに対して動きます。結果は、ほかの変更と同じように変更案になります。書かれたスクリプトは、変更案の「AIが書いたスクリプト」で読めます。

AI がモデルの編集以外にできることは、頼む相手によって違います。

1. Claude Code と Codex: このアプリの編集画面の操作だけを使えます。ほかのファイルを読んだり、コマンドを動かしたりはできません。
2. そのほか: ファイルを読んだりコマンドを動かしたりする機能を、相手が自分で持っています。使う許可を求めてきたら画面に出すので、1回ずつ、許可するか断るかを選んでください。許可を求めずに何をするかは、相手の設定によります。

一覧にないものは、[設定ファイルに書くと足せます](docs/cli.md#aiの欄にほかのエージェントを足す)。

### 送られる情報

1. AI に頼んだときは、次のものが、選んだ相手のサービスに送られます。Claude Code なら Anthropic、Codex なら OpenAI、Antigravity なら Google です。
   - a. 書いた依頼と、入力欄の上の札に出ているもの（選んでいるものの名前、カメラの位置と見えている材質、指した所、添えた画像）
   - b. AI が読んだ、モデルの値（名前、コメント、材質、ボーン、物理、頂点など）と、検証や物理テストの結果
   - c. モデルのファイルの場所。`C:\Users\名前\…` のように、フォルダーの名前も含みます
   - d. AI が撮った、モデルの表示の画像と、AI が見たテクスチャ
2. 相手のアプリ自身の通信（使用状況の送信や、あなたが書いた CLAUDE.md の読み込みなど）は、そのアプリの設定に従います。
3. AI に頼まなければ、モデルの情報はどこにも送りません。
4. それ以外の通信は、新しい版があるかを GitHub に確かめることだけです。利用状況の収集はしていません。

配布や再利用に条件があるモデルでは、AI サービスに渡してよいかを、先に規約で確かめてください。

## 材質タイプ、発光、合成

材質が何でできているか（肌、虹彩、サテン、ヘアラインの金属など）を、「プロパティ」の「質感」で指定できます。対応するアプリでモデルを開くと、質感の表現に使われます。今のところ、対応しているのは RevivR だけです。

「質感の強さ」で、効かせる強さを 0〜2 で変えられます（標準は 1）。0 にすると、材質タイプの指定を残したまま、効かないようにできます。

「発光・合成」では、次の2つを指定できます。

1. 発光: 「発光を指定」をオンにして、色と強さを決めます。材質の色とテクスチャに掛けて光らせるので、黒いところは光りません。
2. 合成: 「加算」にすると、光の筋やにじみのように、背後に光を足します。輪郭線は出ず、材質タイプの質感も効きません。

保存と表示のしかたは、どれも同じです。

1. PMX の形式は変えません。保存すると、隣の `モデル名.pmx.rvr.json`（メタ情報ファイル）に書きます。配るときは、PMX と一緒に入れてください。ないアプリでも、PMX はこれまでどおり使えます。
2. メタ情報ファイルにある、ほかの情報（`pbr`、ライト、拡張モーフなど）は、編集できませんが、そのまま残します。材質を改名したり並べ替えたりしたら、その材質を指す名前と番号も合わせます。削除した材質と、結合されてなくなった材質の情報は除きます。
   - a. ボーンやモーフの改名には合わせません。ライトを付けたボーンなどの名前を変えたら、手で直してください。
3. 3Dビュー上部のシェーディングの一覧で「材質（RevivR）」を選ぶと、RevivR に近い見え方で描き、指定もすべて出ます。「材質（MMD）」では、PMX の値だけで描きます。質感は、肌のキメ、虹彩の筋、髪や布の流れに沿った光沢、編み目、金属の映り込みなど、26種類すべてに対応しています。「質感の強さ」、発光、合成も反映します。PMX の隣にメタ情報ファイルがあれば、開いたときから反映されます。
   - a. スフィアの画像は重ねず、つやの強さを決める目安に使います。透け方は、材質の不透明度のままです。強さが 0 の材質は、タイプの指定がない材質と同じに描きます。
   - b. 背景の映り込み、メタ情報の `pbr`（金属度と滑らかさ）、明るい所の周りににじむ光（ブルーム）、発光を動かす拡張モーフは反映しないので、RevivR とは少し違って見えることがあります。
   - c. RevivR の AutoToon には対応していません。PMX のトゥーン画像で描きます。
   - d. 発光の指定がなくても、反射強度が 100 を超える材質は、RevivR と同じく光らせます（AutoLuminous の約束）。

## ファイルと設定の場所

1. 設定: `C:\Users\<ユーザー名>\.pmxforge`。このフォルダーを消すと、設定がすべて初めに戻ります。
2. 上書き前のモデル: 元のファイルと同じ場所の `モデル名.pmx.bak`（最後に開いたときの内容だけ）。メタ情報ファイルも、同じように `.bak` を残します。
3. 保存前の編集の控え: 手を止めると、設定のフォルダーに1つ取ります。途中で落ちたら、次に起動したときに復元できます。保存するか、普通に閉じると消えます。
4. 画面だけの状態（隠したもの、描く範囲、物理の計算のしかた）は、PMX には保存しません。

## コマンドとほかの AI

画面を開かずに、コマンドで PMX を調べたり、まとめて変えたりできます。MCP に対応したほかの AI もつなげます。[コマンドと MCP の説明](docs/cli.md)へ。

## 困ったとき

1. 不具合と要望は [Issues](https://github.com/kafuji/PMXForge/issues) へ。モデルを添えるときは、配布してよいものかを確かめてください。
2. 安全に関わる問題は、[SECURITY.md](SECURITY.md) の方法で知らせてください。

## 開発

ソースから動かす方法と約束ごとは [CONTRIBUTING.md](CONTRIBUTING.md)、内部の構成は [docs/architecture.md](docs/architecture.md) にあります。

## ライセンス

1. PMX Forge: [MIT](LICENSE)
2. サンプルモデル（`samples/`）: [CC0 1.0](samples/README.md)
3. Blender のアドオン（`blender/pmxforge_bridge/`）: [GPL-3.0-or-later](blender/pmxforge_bridge/LICENSE)。PMX Forge とは別のプログラムで、通信でだけつながります。
4. 使っているソフトウェア: アプリに入っている `THIRD_PARTY_NOTICES.txt` に一覧があります。

PMX Forge は個人が作っているもので、MikuMikuDance と PMX Editor の作者とは関係ありません。

## English

PMX Forge is a Windows app for setting up MMD models (PMX). You and an AI work on the same model in the same window: materials, bones, rigid bodies, joints, morphs and display frames, with live physics.

It is a pure setup tool. The window has no geometry editing (vertices and faces), so do your modelling in Blender or a similar app. The AI can write small sandboxed scripts that read and change the whole model, geometry included; every change is shown for approval. The interface is in Japanese only for now.

1. Requirements: Windows 10 or 11, 64-bit. The AI panel also needs one agent, installed and signed in: [Claude Code](https://claude.com/claude-code), [Codex CLI](https://developers.openai.com/codex/cli), [Antigravity CLI](https://antigravity.google), or another agent that speaks ACP. Everything else works without it.
2. Install: download the installer from [Releases](https://github.com/kafuji/PMXForge/releases). The app is not code-signed yet, so Windows SmartScreen warns you: choose "More info", then "Run anyway". Later versions install automatically.
3. PMX Editor: copy and paste between the two apps, or exchange CSV files. This covers materials, bones, rigid bodies, joints, morphs and display frames, not vertices or faces.
4. Blender: "File" → "Blenderとつなぐ…" saves an add-on (Blender 4.2 or later, with mmd_tools) that sends mesh edits to the open model as you make them. Your materials, bones and physics settings stay as they are.
5. Privacy: when you use the AI panel, your request, the parts of the model the AI reads, the file path and rendered images go to the service behind the agent you chose (Anthropic, OpenAI, Google and so on). Otherwise the app only contacts GitHub to check for updates.
6. Build from source: see [CONTRIBUTING.md](CONTRIBUTING.md).
7. Licence: [MIT](LICENSE). The sample model is CC0. The Blender add-on is GPL-3.0-or-later.
