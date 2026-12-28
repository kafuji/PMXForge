# プラグインの作り方

プラグインは、PMX Forge に道具を加える1つの JavaScript ファイルです。道具は「プラグイン」メニュー、操作の検索、AI から使えます。設定の画面、適用する前の試し表示、「元に戻す」は、アプリが用意します。標準の道具（準標準ボーンの追加など）も、同じ形で作られています。

## 使う

1. `.js` ファイルを画面に落とすか、「プラグイン」→「プラグインを管理…」→「ファイルから加える…」で選びます。
2. 同じ画面で、オンとオフ、削除ができます。ファイルは `C:\Users\<名前>\.pmxforge\plugins` に入ります。直接書き換えたら「読み直す」を押します。
3. プラグインは、通信もファイルの読み書きもできない所で動きます。変えられるのは、開いているモデルだけです。それでも、モデルを望まない形に変えることはできます。試し表示と「変わる所の一覧」を見てから適用してください。

## いちばん小さい例

```js
definePlugin({
  api: 1,
  id: "my-plugin",
  name: "私のプラグイン",
  tools: [{
    id: "heavier",
    label: "剛体を重くする",
    target: "rigidBodies",
    params: { rate: { kind: "number", label: "倍率", default: 1.2, min: 0 } },
    run({ model, selection, params, note }) {
      for (const i of selection) model.rigidBodies[i].mass *= params.rate;
      note(`${selection.length}個の質量を${params.rate}倍にした`);
    },
  }],
});
```

もう少し長い見本は [samples/plugins/number-names.js](../samples/plugins/number-names.js) です。

## プラグインの項目

1. `api`: `1`。この番号が同じあいだは、アプリが新しくなっても動くようにします。
2. `id`: 半角の英小文字、数字、`-`。ほかのプラグインと重ならないものにします。
3. `name`: 画面に出る名前。
4. `version`、`author`、`description`: 省けます。
5. `tools`: 道具の配列。

`definePlugin` は1回だけ呼びます。`import` と `require` は使えないので、ほかのライブラリを使うときは1つのファイルにまとめてください。大きさは2MBまでです。

## 道具の項目

1. `id`、`label`、`help`: 番号と、画面に出る名前と説明。`help` は AI も読みます。省けます。
2. `target`: 何を選んで使うか。`materials` `bones` `morphs` `displayFrames` `rigidBodies` `joints` のどれか。省くと、選択に関係なく使えます。
3. `min`: 選ぶ数の下限。初めは1です。0にすると、選ばなくても使えます。
4. `reference`: `true` にすると、お手本モデルを使う道具になります。お手本が開かれていなければ、開くように案内が出ます。
5. `params`: 設定の項目。画面の欄はここから作られます。
6. `run(context)`: 処理。`async` でもかまいません。設定を変えるたびに、元のモデルの写しに対して呼ばれます。

## 設定の項目

どれも `label` が要り、`help` を付けられます。前に使った値は、次に開いたときの初めの値になります。移動量のように毎回違うものは、`once: true` で `default` に戻します。

| `kind` | 値 | ほかの項目 |
| --- | --- | --- |
| `number` | 数値 | `default`、`min`、`max`、`step`、`integer` |
| `boolean` | `true` か `false` | `default` |
| `text` | 文字 | `default`（空でもよい） |
| `choice` | 選んだ `value` | `default`、`options: [{ value, label }]` |
| `choices` | 選んだ `value` の配列 | `default`、`options` |
| `item` | 要素の番号。選ばなければ `-1` | `target`（`bones` など）。`from: "reference"` で、お手本モデルから選ぶ |
| `items` | 要素の番号の配列。選ばなければ空 | `item` と同じ |
| `pairs` | 対応表。選んだ要素のそれぞれに、お手本のどれをあてるか。`[{ index, from }]`（`from` が `-1` なら、なし） | `target`（道具の `target` と同じもの）。`by: "sway"` で、剛体を、髪の束やスカートのようなまとまりで組にする。`unless` に `item` の設定の名前を書くと、それが選ばれているあいだは表を出さない |

`pairs` は、道具の `reference` を `true` にしたときに使えます。人が選ばなかった行は、名前などから決めて、`run` に渡すときに埋めます。どう決めたかは、行の `how`（`same`、`guess`、`chosen`、`none`）で分かります。

## `run` に渡されるもの

1. `model`: モデルの写し。自由に書き換えられます。項目の名前は `pmxforge schema` で出ます。
2. `selection`: 選んでいる要素の番号の配列。
3. `params`: 設定の値。
4. `apply(commands)`: 編集コマンドを写しに当てます。要素の追加、削除、並べ替えには、こちらを使ってください。親ボーンやウェイトなどの番号も、一緒に付け替わります。書き方は [コマンドと MCP](cli.md) と `pmxforge schema` にあります。
5. `query(options)`、`validate()`: 要素を探す、問題点を調べる。
6. `note(text, level)`: したことと、しなかったことを画面に出します。`level` を `"warning"` にすると目立ちます。
7. `select(target, indices)`: 適用した後に選んでおくもの。
8. `reference`: お手本モデル。形は `model` と同じで、書き換えても反映されません。道具の `reference` を `true` にしたときだけ入り、ほかでは `null` です。

ほかに、計算を助ける `pmx`（AI のスクリプトと同じもの）と、`console` が使えます。

## 約束ごと

1. 角度はラジアン、長さは PMX の単位です。
2. うまくいかないときは `throw new Error("理由")`。モデルは変わらず、理由が画面に出ます。
3. モデルが壊れる結果（ない番号を指すなど）は、アプリが断ります。
4. 終わらない処理は、時間切れで止まります。
5. ミラー編集は働きません。左右をそろえるかどうかは、道具が決めます。
6. コマンド（`pmxforge tool`）で使えるのは、標準の道具だけです。加えたプラグインは、編集画面か、そこにつないだ AI から使います。
