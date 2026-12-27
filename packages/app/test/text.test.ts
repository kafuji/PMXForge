import assert from "node:assert/strict";
import { test } from "node:test";
import { effectPathFrom, fileLabels, imageFolder, numbered, relativeTo, requestToFix } from "../src/text.ts";

test("選んだ画像は、モデルのフォルダーからのパスにする", () => {
  assert.equal(relativeTo("C:\\MMD\\Miku", "c:\\mmd\\miku\\tex\\hair.png"), "tex\\hair.png");
  assert.equal(relativeTo("/mmd/miku", "/mmd/miku2/a.png"), null);
  assert.equal(effectPathFrom("C:\\MMD\\Miku\\a.pmx", "C:\\MMD\\Miku\\fx\\a.fx"), "fx\\a.fx");
  assert.equal(effectPathFrom("C:\\MMD\\Miku\\a.pmx", "D:/fx/a.fx"), "D:\\fx\\a.fx");
});

test("加える画像は、近いテクスチャがいちばん多いフォルダーに置く", () => {
  assert.equal(imageFolder([[], ["tex\\a.png", "sph/b.bmp", "sph/c.bmp"], ["d.png"]]), "sph/");
  assert.equal(imageFolder([["a.png"], ["tex\\b.png"]]), "");
  assert.equal(imageFolder([["C:\\work\\a.png", "..\\b.png", "tex\\..\\..\\c.png"], ["tex\\b.png"]]), "tex\\");
  assert.equal(imageFolder([[], []]), "tex\\");
  assert.deepEqual([1, 2, 3].map((n) => numbered("髪.v1.png", n)), ["髪.v1.png", "髪.v1_2.png", "髪.v1_3.png"]);
});

test("同じ名前のファイルにだけ、フォルダーの名前を添える", () => {
  assert.deepEqual(fileLabels(["C:\\a\\x.pmx", "C:\\b\\x.pmx", "C:\\b\\y.pmx"]), ["x.pmx（a）", "x.pmx（b）", "y.pmx"]);
});

test("直してほしい問題を足しても、書きかけの文は残り、同じ問題は重ならない", () => {
  const once = requestToFix("前髪は変えないで", ["ボーン 1「頭」: 問題"]), twice = requestToFix(once, ["ボーン 1「頭」: 問題", "剛体 2「髪」: 問題"]);
  assert.match(once, /^前髪は変えないで\n\n検証で/);
  assert.equal(twice, `${once}\n- 剛体 2「髪」: 問題`);
});
