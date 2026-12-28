# 開発に参加する

不具合の報告、要望、変更の提案を歓迎します。大きな変更は、作り始める前に [Issues](https://github.com/kafuji/PMXForge/issues) で相談してください。

PMX Forge はセットアップ専用の道具です。画面に、頂点、辺、面を選んで編集する機能は加えません（材質や部品のような、まとまった単位の操作はかまいません。AI とプラグインは、スクリプトで変えられます）。特定の作業向けの道具は、本体に加える前に、[プラグイン](docs/plugins.md)で作れないか考えてください。

## 準備

[Node.js](https://nodejs.org) 22.18 以上が必要です。Windows、Linux、macOS で開発できますが、配布するのは Windows 版だけです。

```
git clone https://github.com/kafuji/PMXForge.git
cd PMXForge
npm install
npm run app
```

## コマンド

| コマンド | 内容 |
| --- | --- |
| `npm run app` | アプリをビルドして、その場で動かす |
| `npm test` | テスト |
| `npm run typecheck` | 型の確認 |
| `npm run build` | `dist` に、アプリの中身（`dist/desktop`）と、ブラウザで使う版（`dist/pmxforge.mjs`、`dist/app`）を作る |
| `npm run package` | `dist` に Windows 用のアプリを作る。Linux でも作れる |
| `npm run dev` | 画面だけをブラウザで動かす。保存先の指定と AI は使えない |
| `node tools/make-sample.mjs` | サンプルモデル「てるてるちゃん」を作り直す |
| `node tools/make-stickman.mjs` | サンプルモデル「棒人間ちゃん」を作り直す |

ブラウザで使う版は、`node dist/pmxforge.mjs open model.pmx` で開きます。コマンドは、ビルドせずに `node packages/server/src/main.ts --help` でも動きます。

## 約束ごと

構成と約束ごとは [docs/architecture.md](docs/architecture.md) にあります。特に、次の点に気を付けてください。

1. モデルは直接書き換えず、必ず編集コマンド（`applyCommands`）を通す。
2. 何も編集せずに保存したファイルは、元とバイト単位で同じにする。
3. 壊れたモデルでも、読み込みと表示は止めない。問題は検証で知らせる。
4. 操作は `packages/app/src/commands.ts` に1回だけ書く。
5. 画面の文字とコメントは日本語で、短く書く。コメントは、コードだけではわからない理由を書く。
6. TypeScript は、Node.js がそのまま動かせる書き方（型を消すだけで動くもの）にする。
7. ファイルや通信に触れる変更では、[SECURITY.md](SECURITY.md) の守り方を崩さない。

## テストとモデル

1. 変更には、できるだけテストを添える。テストは各パッケージの `test` にあり、Node.js の標準のテスト機能で動く。
2. ほかの人が作ったモデル、モーション、画像は、リポジトリに入れない。必要なデータは、テストの中で作るか、`samples` のサンプルモデルを使う。
3. 送る前に `npm test`、`npm run typecheck`、`npm run build` を通す。

## ライブラリを加えるとき

ビルドは、配布物に入るライブラリを調べて `THIRD_PARTY_NOTICES.txt` を作ります（`tools/licenses.mjs`）。次のときは、ビルドが止まります。

1. ライセンス文がない: 作者の配布元で文を確かめ、`tools/licenses/<名前>.txt` に置く。
2. 認めていないライセンス: 条件を確かめ、問題がなければ `tools/licenses.mjs` の一覧に加える。GPL などの、配布物全体に条件が及ぶものは使わない。

## 別の名前で配るとき

変えるのは、直下の `package.json` だけです。

1. `name`: コマンド、設定のフォルダー（`~/.<name>`）、MCP サーバー、環境変数の名前
2. `productName`: 画面とアプリの名前
3. `appId`: Windows がアプリを見分けるための名前
4. `repository` と `homepage`: 自分のリポジトリ

アイコンは `packages/app/public/icon.png` と `packages/desktop/icon.ico` です。README などの文章は、手で直してください。

## ライセンス

送っていただいた変更は、このリポジトリと同じ [MIT ライセンス](LICENSE)で公開します。
