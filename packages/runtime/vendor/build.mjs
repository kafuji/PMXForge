// vendor/ammo.js を作り直す: node packages/runtime/vendor/build.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

let source = readFileSync(fileURLToPath(import.meta.resolve("ammojs-typed/wasm")), "utf8");
const replace = (from, to) => {
  if (source.split(from).length !== 2) throw new Error(`ammojs-typed の内容が想定と違います: ${from.slice(0, 60)}`);
  source = source.replace(from, () => to);
};
// 実行環境の判定をやめる。wasm の中身は必ず呼び出し側が渡すため、fs や fetch を使う部分は要らない
replace(`da="object"==typeof window,ea="function"==typeof importScripts,fa="object"==typeof process&&"object"==typeof process.versions&&"string"==typeof process.versions.node`, "da=!1,ea=!1,fa=!1");
replace(/if\(fa\)\{var fs=require[\s\S]*?\}else if\(da\|\|\nea\)/.exec(source)?.[0] ?? "?", "if(da||ea)");
replace("this.Ammo=b;", "");
replace(/if \(typeof exports === 'object' && typeof module === 'object'\)[\s\S]*$/.exec(source)?.[0] ?? "?", "export default Ammo;\n");

writeFileSync(new URL("./ammo.js", import.meta.url), `/* eslint-disable */
// 自動生成: vendor/build.mjs。手で書き換えないこと。
// 元: ammojs-typed 1.1.0 の ammo/ammo.wasm.js (MIT, https://github.com/giniedp/ammojs-typed)
//     = ammo.js (zlib, https://github.com/kripken/ammo.js) / Bullet Physics (zlib)
// 変更点: ES モジュール化と、実行環境ごとの wasm 読み込み処理の削除のみ。
${source}`);
