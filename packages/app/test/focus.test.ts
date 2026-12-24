import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { applyCommands, readPmx, verticesOfMaterials } from "@pmxforge/core";
import type { BrushStroke, Mark } from "@pmxforge/render";
import { describeMark, followMarks, focusText, lookWords, markSign, nextNumber, paint, screenRight } from "../src/focus.ts";

const model = readPmx(await readFile(new URL("../../../samples/teruteru/teruteru.pmx", import.meta.url)));
const noItems = { bones: [], rigidBodies: [], joints: [] };
const material = model.materials.length - 1, vertices = verticesOfMaterials(model, [material]);
const area: Mark = { kind: "area", materials: [material], vertices, anchor: { vertex: vertices[0], offset: [0, 0, 0] }, items: noItems };

test("視点を、モデル自身の左右で言い表す", () => {
  assert.equal(lookWords({ yaw: 0, pitch: 0 }), "モデルの正面から");
  assert.equal(lookWords({ yaw: Math.PI / 4 - Math.PI * 4, pitch: 0.4 }), "モデルの左前・やや上から");
  assert.equal(lookWords({ yaw: -Math.PI / 2, pitch: 0 }), "モデルの右から");
  assert.equal(lookWords({ yaw: 1, pitch: -1.5 }), "モデルの真下から");
  // 左手系で、モデルの左が +X。左から見ると、画面の右は後ろになる
  assert.match(screenRight({ yaw: 0 }), /\+X/);
  assert.match(screenRight({ yaw: Math.PI / 2 }), /\+Z/);
});

test("指した範囲を、材質と、動かしているボーンと、近い剛体で説明する", () => {
  const { label, detail } = describeMark(model, area) as { label: string; detail: any };
  assert.ok(label.startsWith(model.materials[material].name));
  assert.deepEqual(detail.materials, [{ index: material, name: model.materials[material].name, vertices: vertices.length }]);
  assert.equal(detail.paintedVertices, vertices.length);
  assert.ok(detail.weightedTo.length > 0 && detail.nearRigidBodies.length > 0);
});

test("印は、並べ替えても同じものを指し、消えたものからは外れる", () => {
  const marks = [{ number: 1, mark: { kind: "item", target: "bones", index: 1 } as Mark }, { number: 2, mark: area }];
  const moved = applyCommands(model, [{ op: "move", target: "bones", where: { indices: [1] }, to: 3 }]), [item] = followMarks(model, moved, marks);
  assert.equal(item.mark.kind === "item" && moved.bones[item.mark.index].name, model.bones[1].name);
  const removed = applyCommands(model, [{ op: "remove", target: "rigidBodies", where: { indices: [0] } }]);
  assert.deepEqual(followMarks(model, removed, [{ number: 1, mark: { kind: "item", target: "rigidBodies", index: 0 } }]), []);
  assert.deepEqual(followMarks(model, { ...model, vertices: { ...model.vertices, count: 1 } }, marks).map((m) => m.number), [1]);
  assert.equal(nextNumber(marks), 3);
  assert.equal(markSign(1) + markSign(20), "①⑳");
});

test("外したものは、AIに渡す文に書かない", () => {
  assert.equal(focusText({ marks: [], images: 0 }), "");
  const text = focusText({ selection: null, view: { from: "x" }, marks: [{ number: "①", label: "髪" }], images: 1 });
  for (const part of ["何も選択していません", "見ている画面", "①", "view_attachments"]) assert.ok(text.includes(part), part);
});

test("ブラシ: 離れた所は次の番号、印の上からは同じ番号に足し、消し切ると外れる", () => {
  const stroke = (vertices: number[], more: Partial<BrushStroke> = {}): BrushStroke => ({ erase: false, first: vertices, vertices, materials: [material], items: noItems, hit: null, passed: [], ...more });
  const [a, b, c, d] = vertices, one = paint(model, [], stroke([a, b])), two = paint(model, one, stroke([d]));
  assert.deepEqual(two.map((m) => m.number), [1, 2]);
  const more = paint(model, two, stroke([b, c]));
  assert.deepEqual(more.map(({ mark }) => mark.kind === "area" && mark.vertices), [[a, b, c], [d]]);
  const less = paint(model, more, stroke([a, d], { erase: true }));
  assert.deepEqual(less.map(({ number, mark }) => [number, mark.kind === "area" && mark.vertices]), [[1, [b, c]]]);
  const bone: Mark = { kind: "item", target: "bones", index: 2 }, picked = paint(model, less, stroke([], { hit: bone }));
  assert.equal(picked.length, 2);
  assert.equal(paint(model, picked, stroke([], { hit: bone })), picked);
  assert.equal(paint(model, picked, stroke([], { erase: true, passed: [2] })).length, 1);
  assert.equal(paint(model, one, stroke([])), one);
});
