import assert from "node:assert/strict";
import { test } from "node:test";
import { applyCommands, describeSchema, diffModels, newProblems, readPmx, replaceWith, sealModel, summarizeDiff, writePmx } from "../src/index.ts";
import type { Command, PmxModel } from "../src/index.ts";
import { makeModel } from "./fixture.ts";

/** スクリプトがするように、写しを書き換えて受け取る */
function edit(model: PmxModel, change: (draft: any) => void) {
  const draft = structuredClone(model);
  change(draft);
  return replaceWith(model, draft);
}

test("スクリプト: 何も変えなければ、変更にならない", () => {
  const model = makeModel();
  assert.equal(edit(model, () => {}), null);
  assert.equal(sealModel(model, structuredClone(model)), model);
});

test("スクリプト: 頂点・面・ウェイトを変えられ、変えていない要素は同じ参照のまま", () => {
  const model = makeModel(), command = edit(model, (m) => {
    m.vertices.positions[1] = 5;
    m.vertices.weightTypes[0] = 1;
    m.vertices.boneIndices.set([0, 1], 0);
    m.vertices.boneWeights.set([0.25, 9], 0);
    m.indices.set([2, 1, 0], 0);
    m.bones[1].position = [0, 3, 0];
  })!;
  const next = applyCommands(model, [command]);
  assert.equal(next.vertices.positions[1], 5);
  assert.deepEqual([...next.vertices.boneWeights.slice(0, 4)], [0.25, 0.75, 0, 0]);
  assert.deepEqual([...next.indices.slice(0, 3)], [2, 1, 0]);
  assert.equal(next.vertices.normals, model.vertices.normals);
  assert.equal(next.materials, model.materials);
  assert.equal(next.bones[0], model.bones[0]);
  assert.deepEqual(next.bones[1].position, [0, 3, 0]);
  assert.equal(model.vertices.positions[1], Math.fround(0.1), "元のモデルは変わらない");
  assert.ok(summarizeDiff(diffModels(model, next)).length >= 3);
  assert.deepEqual(readPmx(writePmx(next)).vertices.positions, next.vertices.positions);
});

test("スクリプト: 頂点と材質を増やせる", () => {
  const model = makeModel(), next = applyCommands(model, [edit(model, (m) => {
    const v = m.vertices, n = v.count;
    for (const [key, width] of [["positions", 3], ["normals", 3], ["uvs", 2], ["additionalUvs", 4], ["weightTypes", 1], ["boneIndices", 4], ["boneWeights", 4], ["sdef", 9], ["edgeScales", 1]] as const) v[key] = [...v[key], ...v[key].slice(0, width)];
    v.count = n + 1;
    m.indices = [...m.indices, 0, 1, n];
    m.materials.push({ name: "追加", indexCount: 3 });
  })!]);
  assert.equal(next.vertices.count, 7);
  assert.equal(next.materials.length, 4);
  assert.deepEqual(readPmx(writePmx(next)).indices, next.indices);
});

test("スクリプト: 不正な形と、モデルを壊す変更は通さない", () => {
  const model = makeModel();
  const bad: [(m: any) => void, RegExp][] = [
    [(m) => { m.vertices.positions[0] = NaN; }, /positions\[0\]/],
    [(m) => { m.vertices.positions = [1, 2]; }, /3倍/],
    [(m) => { m.vertices.uvs = []; }, /uvs/],
    [(m) => { m.vertices.boneIndices[0] = 99; }, /ボーン 99/],
    [(m) => { m.indices[0] = 99; }, /./],
    [(m) => { m.indices = m.indices.slice(3); }, /./],
    [(m) => { m.materials[0].alpha = 1; }, /alpha/],
    [(m) => { m.bones[1].parent = 50; }, /./],
    [(m) => { m.extra = 1; }, /extra/],
    [(m) => { m.bones = null; }, /bones/],
  ];
  for (const [change, message] of bad) assert.throws(() => edit(model, change), message);
});

test("スクリプト: JSONで届いた replace は通さない", () => {
  const model = makeModel();
  const forged = { op: "replace", from: model, to: { ...model, bones: [] } } as unknown as Command;
  assert.throws(() => applyCommands(model, [forged]), /使えません/);
});

test("スクリプト: 待つ間の人の編集は、重ならなければ残り、重なれば断る", () => {
  const model = makeModel(), command = edit(model, (m) => { m.vertices.positions[0] = 9; m.bones[1].position = [0, 1, 0]; })!;
  const human = applyCommands(model, [{ op: "update", target: "bones", where: { indices: [2] }, changes: [{ path: "position", value: [0, 7, 0] }] }]);
  const both = applyCommands(human, [command]);
  assert.deepEqual([both.vertices.positions[0], both.bones[1].position, both.bones[2].position], [9, [0, 1, 0], [0, 7, 0]]);
  const same = applyCommands(model, [{ op: "update", target: "bones", where: { indices: [1] }, changes: [{ path: "position", value: [0, 7, 0] }] }]);
  assert.throws(() => applyCommands(same, [command]), /もう一度/);
  const removed = applyCommands(model, [{ op: "remove", target: "joints", where: { indices: [0] } }]);
  assert.throws(() => applyCommands(removed, [command]), /もう一度/);
});

test("スクリプト: 新しく増えた問題だけを返し、説明がある", () => {
  const model = makeModel();
  assert.deepEqual(newProblems(model, model), []);
  assert.match(describeSchema("script"), /positions/);
});
