import assert from "node:assert/strict";
import { test } from "node:test";
import {
  areasIn, arrange, closeArea, defaultLayout, dockArea, findArea, gap, moveBorder, readLayout, removeArea, settle, showTab, splitArea, swapAreas, toggleEditor,
} from "../src/layout.ts";
import type { Part, Rect } from "../src/layout.ts";

const whole: Rect = { x: 0, y: 0, width: 1440, height: 830 };
/** 一覧と情報を2つずつ並べたもの */
const double = ["list-1", "info-1"].reduce((l, id) => splitArea(settle(l, whole), id, "bottom", 150, arrange(l, whole).places), defaultLayout);
const at = (layout: Part, id: string, rect = whole) => arrange(layout, rect).places.get(id)!;
/** 隙間を除いて、エリアが画面をちょうど埋めているか */
function assertFilled(layout: Part): void {
  const { places, borders } = arrange(layout, whole);
  const sum = [...places.values(), ...borders].reduce((n, r) => { assert.ok(r.width > 0 && r.height > 0); return n + r.width * r.height; }, 0);
  assert.ok(Math.abs(sum - whole.width * whole.height) < 1);
}

test("最初の配置は、画面の大きさが変わると3Dビューだけが横に伸び縮みする", () => {
  assert.deepEqual(readLayout(JSON.parse(JSON.stringify(defaultLayout))), defaultLayout);
  assertFilled(defaultLayout);
  assert.deepEqual([...arrange(defaultLayout, whole).places.keys()], ["list-1", "inspector", "view", "info-1", "ai"]);
  for (const width of [1440, 2200]) assert.equal(at(defaultLayout, "view", { ...whole, width }).width, width - 360 - 335 - gap * 2);
  assert.ok(at(defaultLayout, "view", { ...whole, width: 500 }).width >= 240, "狭くても3Dビューは残る");
});
test("境目を動かすと、両側だけが変わる", () => {
  const { borders } = arrange(defaultLayout, whole), settled = settle(defaultLayout, whole), left = borders.find((b) => b.direction === "row")!, inner = borders.find((b) => b.direction === "column")!;
  const moved = moveBorder(settled, left, 60);
  assert.equal(at(moved, "list-1").width, 420);
  assert.equal(at(moved, "ai").width, 335);
  assert.ok(at(moveBorder(settled, left, -9999), "list-1").width > 0);
  assert.ok(Math.abs(at(moveBorder(settled, inner, 50), "list-1").height - at(defaultLayout, "list-1").height - 50) < 0.01);
});
test("移動・入れ替え・並べて増やす・閉じるをしても、隙間なく並ぶ", () => {
  const settled = settle(double, whole), { places } = arrange(double, whole);
  assert.deepEqual(["list-2", "info-2"].map((id) => findArea(double, id)!.tab), ["bones", "textures"], "増やしたほうには、まだ出していないタブを出す");
  for (const side of ["left", "right", "top", "bottom"] as const) for (const id of places.keys()) for (const target of places.keys()) {
    if (id === target) continue;
    const next = dockArea(settled, id, target, side, places);
    assert.equal(areasIn(next).length, places.size);
    assertFilled(next);
  }
  const swapped = swapAreas(settled, "view", "list-1");
  assert.equal(at(swapped, "list-1").width, at(settled, "view").width);
  assertFilled(removeArea(settled, "list-2"));
});
test("一覧の対象は、出ている一覧に合わせる", () => {
  assert.equal(showTab(double, "bones", "materials"), double, "もう出ている");
  assert.equal(findArea(showTab(double, "joints", "bones"), "list-2")!.tab, "joints", "使っていた一覧を切り替える");
  assert.equal(findArea(showTab(double, "bones", "bones", "list-1"), "list-1")!.tab, "bones");
  const history = showTab(double, "history", null, "list-1");
  assert.deepEqual(areasIn(history).flatMap((a) => a.tab ?? []), ["materials", "bones", "history", "textures"], "情報のページは、一覧の対象を変えない");
});
test("閉じても、出し直すと元の場所と大きさに戻る", () => {
  let closed = defaultLayout;
  for (const id of ["list-1", "inspector", "info-1", "ai", "view"]) { closed = closeArea(closed, id); assertFilled(closed); }
  assert.deepEqual([...arrange(closed, whole).places.keys()], ["view"], "3Dビューは閉じない");
  const back = (["ai", "info", "inspector", "list"] as const).reduce((l, editor) => toggleEditor(l, editor), closed);
  assert.deepEqual(arrange(back, whole), arrange(defaultLayout, whole));
  assert.equal(findArea(closeArea(double, "list-1"), "list-1"), undefined, "2つあるうちの1つは取り除く");
});
test("使えない配置は読まない", () => {
  const broken = [null, [], {}, removeArea(defaultLayout, "ai"), JSON.parse(JSON.stringify(defaultLayout).replace('"materials"', '"nothing"'))];
  for (const bad of broken) assert.equal(readLayout(bad), null);
});
