# コマンドと MCP

`pmxforge` は、アプリのフォルダーにある `pmxforge.cmd` です。画面を開かずに PMX を調べたり変えたりできます。Node.js は要りません。一覧は `pmxforge --help` でも出ます。

## コマンド

```
pmxforge inspect <file>                     概要
pmxforge list <file> <target>               一覧（--match 正規表現、--where JSON、--fields a,b）
pmxforge validate <file>                    問題点を調べる
pmxforge diff <a> <b>                       2つのモデルの違い
pmxforge apply <file> --commands <json>     まとめて変える（-o 出力先 か --dry-run が必要）
pmxforge tools                              標準の道具と、設定の項目
pmxforge tool <道具> <file>                 道具を使う（対象は --match か --where、設定は --params JSON、お手本は --reference、-o か --dry-run が必要）
pmxforge convert <file> -o <out.pmx>        VRM・XPS を PMX にする（.vrm、.xps、.mesh、.mesh.ascii）
pmxforge mesh <file>                        頂点・面・法線・UV の問題を調べる（範囲は --where JSON、書き方は schema mesh）
pmxforge physics <file>                     物理の揺れを数値で確かめる（--seconds、--motion a.vmd、--preset mmd|revivr）
pmxforge schema [target]                    編集できる項目と、変更の書き方
pmxforge open [model.pmx]                   アプリで開く（もう動いていれば、その画面で開く）
```

1. `target` は `materials` `bones` `morphs` `displayFrames` `rigidBodies` `joints` `textures` `info` `summary` のどれか。
2. `--json` を付けると、結果を JSON で出す。
3. 終了コードは、0 が成功、1 が失敗（`validate` では、エラーが見つかったとき）、2 が使い方の誤り。
4. 角度はすべてラジアン、長さは PMX の単位。
5. 隣に `<file>.rvr.json`（メタ情報）があれば一緒に読み、`apply` で一緒に保存する。材質タイプは `materials` の `surface`、その強さは `surfaceStrength`（0〜2、標準は 1、0 は効かせない）。合成は `blend`（`additive` か空）、発光は `emission`（指定するか）と `emissionColor`、`emissionIntensity`。読めないときは、`apply` は何も書かずに止まり、ほかは知らせて続ける。
6. 隣の `<モデル名>.emd`（MMDエフェクトの割り当て）も同じように扱う。材質ごとの指定は `materials` の `effect`（`.fx` のパス。空はモデル全体に従う、`none` は掛けない）と `effectShow`（`true`、`false`、空）、モデル全体の指定は `info` の同じ項目。

## まとめて変える例

名前に「髪」が入る剛体の質量を 1.2 倍にします。

```json
[{ "op": "update", "target": "rigidBodies", "where": { "match": "髪" }, "changes": [{ "path": "mass", "action": "mul", "value": 1.2 }] }]
```

```
pmxforge apply model.pmx --commands edit.json --dry-run        何が変わるかを見るだけ
pmxforge apply model.pmx --commands edit.json -o model2.pmx    別の名前で保存
```

`-o` に同じファイルを指定すると、`.bak` を残して上書きします。1つでも誤りがあれば、何も変えません。

## 道具を使う例

足りない準標準ボーンを加えます。

```
pmxforge tool add-bones model.pmx --params "{\"bones\":[\"upper2\",\"legD\"]}" -o model2.pmx
```

お手本のモデルから、同じ名前か、似た役割の材質の色と輪郭を写します。

```
pmxforge tool copy-materials model.pmx --match . --reference other.pmx --params "{\"fields\":[\"color\",\"edge\"]}" -o model2.pmx
```

お手本のモデルから、髪やスカートの揺れ方を写します。名前や節の数が違ってもかまいません。推定した対応が番号付きで出るので、違うものは `pairs` で直します。`from` を -1 にすると写しません。

```
pmxforge tool copy-sway model.pmx --reference other.pmx --params "{\"pairs\":[{\"index\":12,\"from\":30}]}" -o model2.pmx
```

お手本のモデルの頭に挿げ替えます。使うテクスチャも、保存先にコピーします。コマンドでは画像の色を読めないので、肌の色は合わせません。

```
pmxforge tool swap-head body.pmx --reference head.pmx -o new.pmx
```

使えるのは標準の道具だけです。加えた[プラグイン](plugins.md)は、編集画面から使います。

## ほかの AI をつなぐ（MCP）

`pmxforge mcp` は、標準入出力で動く MCP サーバーです。編集画面で開いているモデルを AI が読み、変更を提案し、画面と物理を確かめられます。変更は、画面で承認してから入ります（「すぐ適用」がオフのとき）。

Claude Code に登録する例:

```
claude mcp add pmxforge --env ELECTRON_RUN_AS_NODE=1 -- "<アプリのフォルダー>\PMX Forge.exe" "<アプリのフォルダー>\resources\app\pmxforge.mjs" mcp
```

Codex に登録する例:

```
codex mcp add pmxforge --env ELECTRON_RUN_AS_NODE=1 -- "<アプリのフォルダー>\PMX Forge.exe" "<アプリのフォルダー>\resources\app\pmxforge.mjs" mcp
```

画面の「AI」欄と違い、この方法でつないだ AI は、モデルを開くことと、頼まれたときに保存することもできます。その AI が持っているほかの道具（ファイルやコマンド）は、PMX Forge では制限できません。

よくある仕事の手順書（[スキル](skills.md)）も、`list_skills` と `read_skill` で読めます。「スキルを使って、配布前の点検をして」のように頼んでください。標準のものと、画面で有効にしたものだけが出ます。「今の仕事をスキルにして」と頼むと、`draft_skill` で下書きが画面に出ます。保存は、画面で中身を見て行います。

## 「AI」の欄に、ほかのエージェントを足す

Claude Code、Codex、Antigravity、GitHub Copilot CLI、Gemini CLI、Cursor CLI、OpenCode は、入れてサインインするだけで選べます。そのほかのものは、[ACP（Agent Client Protocol）](https://agentclientprotocol.com)に対応していれば、`C:\Users\<名前>\.pmxforge\agents.json` に書くと選べるようになります。

```json
[{ "name": "Goose", "command": "C:\\Tools\\goose.exe", "args": ["acp"], "env": {} }]
```

1. `command` は、実行ファイルの完全なパス。`args` と `env` は省ける。
2. 書いたら、アプリを開き直す。
3. ここに書いたプログラムは、あなたの権限で動く。信頼できるものだけを書く。
