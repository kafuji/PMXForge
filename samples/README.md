# サンプルモデル

`teruteru/teruteru.pmx` は「てるてるちゃん」です。`tools/make-sample.mjs` が、形・ボーン・物理・表情・画像をすべて計算で作ります。ほかの人のデータは入っていません。

作り直すとき: `node tools/make-sample.mjs`

`stickman/stickman.pmx` は「棒人間ちゃん（準標準ボーン）」です。標準ボーンと準標準ボーンを一通り持つ人型で、ポーズ、モーション、ウェイトの確認に使えます。

1. 市松の模様は、曲げたときのつぶれを見るためのものです。正面の太い線と背中の破線はねじれを、太い輪は関節の位置を示します。
2. 水色がモデルの左、赤が右です。
3. 表情「棒だけ」を1にすると、スカートと髪が消え、体だけになります。

作り直すとき: `node tools/make-stickman.mjs`（準標準ボーンは、アプリの道具「準標準ボーンを追加」で加えています）

`plugins/number-names.js` は、プラグインの見本です。作り方は [docs/plugins.md](../docs/plugins.md) にあります。

## ライセンス

このフォルダーの中身は [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/deed.ja) です（作者は著作権を放棄しています）。改造、再配布、商用利用など、断りなく自由に使えます。

The files in this folder are dedicated to the public domain under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
