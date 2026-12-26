import assert from "node:assert/strict";
import { test } from "node:test";
import { Bridge, PmxDocument, UnmatchedMeshError, bridgeCommand, itemDefaults, newProblems } from "../src/index.ts";
import type { BridgeMesh, PmxModel } from "../src/index.ts";
import { makeModel } from "./fixture.ts";

/** 横に並んだ四角形を材質ごとに持つモデル。四角形ごとに頂点4つ */
function grid(names: readonly string[], quads: number): PmxModel {
  const base = makeModel(), n = names.length * quads * 4, positions: number[] = [], indices: number[] = [];
  names.forEach((_, m) => { for (let q = 0; q < quads; q++) {
    const p = positions.length / 3;
    for (const [x, y] of [[0, 0], [1, 0], [1, 1], [0, 1]]) positions.push(q + x, y, m * 5);
    indices.push(p, p + 1, p + 2, p, p + 2, p + 3);
  } });
  const boneIndices = new Int32Array(n * 4).fill(-1), boneWeights = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) { boneIndices[i * 4] = 1; boneWeights[i * 4] = 1; }
  return {
    ...base, indices: Uint32Array.from(indices),
    vertices: {
      count: n, positions: Float32Array.from(positions), normals: Float32Array.from({ length: n * 3 }, (_, i) => (i % 3 === 2 ? 1 : 0)), uvs: Float32Array.from({ length: n * 2 }, (_, i) => positions[(i >> 1) * 3 + (i % 2)] / 8),
      additionalUvs: new Float32Array(n * 4), weightTypes: new Uint8Array(n), boneIndices, boneWeights, sdef: null, edgeScales: new Float32Array(n).fill(1),
    },
    materials: names.map((name) => ({ ...itemDefaults.materials, name, indexCount: quads * 6 })),
    morphs: [{ name: "笑い", nameEn: "", panel: 2, type: 1, offsets: { indices: Int32Array.from([2, n - 1]), values: Float32Array.from([0, 1, 0, 0, 2, 0]) } }],
  };
}
/** その材質だけを持つ、Blenderのメッシュ。面は四角形で、頂点は同じ場所のものを1つにまとめない */
function meshOf(model: PmxModel, m: number, faces: readonly number[] = [...Array(model.materials[m].indexCount / 6).keys()], edit: (co: Float32Array) => void = () => {}): BridgeMesh {
  const at = model.materials.slice(0, m).reduce((n, x) => n + x.indexCount, 0), v = model.vertices;
  const verts = faces.flatMap((f) => [0, 1, 2, 5].map((k) => model.indices[at + f * 6 + k]));
  const take = (from: Float32Array, w: number) => Float32Array.from(verts.flatMap((p) => [...from.subarray(p * w, p * w + w)])), co = take(v.positions, 3);
  edit(co);
  const quads = faces.length, tris = Int32Array.from(faces.flatMap((_, f) => [0, 1, 2, 0, 2, 3].map((k) => f * 4 + k)));
  return {
    object: "物", materials: [model.materials[m].name], co, loopVert: Int32Array.from(verts.keys()), uv: take(v.uvs, 2), normal: take(v.normals, 3), tris,
    poly: Int32Array.from({ length: quads * 2 }, (_, t) => t >> 1), mat: new Int32Array(quads * 2), start: Int32Array.from({ length: quads }, (_, f) => f * 4), slot: new Int32Array(quads),
  };
}
const lift = (vert: number, by: number) => (co: Float32Array) => { co[vert * 3 + 1] += by; };
const sound = (from: PmxModel, m: PmxModel) => { assert.deepEqual(newProblems(from, m).filter((x) => x.severity === "error"), []); assert.ok(m.indices.every((p) => p < m.vertices.count)); };

test("つないだだけでは何も変えず、動かした頂点だけを動かす", () => {
  const model = grid(["服", "髪"], 3), bridge = new Bridge(), first = bridge.receive(model, "a", meshOf(model, 1));
  assert.equal(first.model, model);
  assert.deepEqual([first.first, first.linked, first.unmatched], [true, 12, 0]);
  const { model: next } = bridge.receive(model, "a", meshOf(model, 1, undefined, lift(3, 0.5)));
  assert.deepEqual([...next.vertices.positions].flatMap((x, i) => (x === model.vertices.positions[i] ? [] : [i])), [(12 + 3) * 3 + 1]);
  for (const key of ["materials", "bones", "rigidBodies", "joints", "displayFrames", "morphs"] as const) assert.equal(next[key], model[key]);
});

test("2つのメッシュをつなぎ、片方の頂点が減っても、もう片方の対応は保つ", () => {
  const model = grid(["服", "髪"], 3), bridge = new Bridge();
  bridge.receive(model, "a", meshOf(model, 0));
  bridge.receive(model, "b", meshOf(model, 1));
  const cut = bridge.receive(model, "a", meshOf(model, 0, [0, 2]));
  assert.deepEqual([cut.removed, cut.model.materials[0].indexCount, cut.model.materials[1].indexCount], [4, 12, 18]);
  const offsets = (cut.model.morphs[0] as { offsets: { indices: Int32Array } }).offsets;
  assert.deepEqual([...offsets.indices], [2, 19]);
  const { model: next } = bridge.receive(cut.model, "b", meshOf(model, 1, undefined, lift(0, 1)));
  assert.equal(next.vertices.positions[8 * 3 + 1], 1);
  sound(model, next);
});

test("こちらで元に戻したあとの編集は、Blenderの今の形にそろう", () => {
  const model = grid(["服"], 3), bridge = new Bridge();
  bridge.receive(model, "a", meshOf(model, 0));
  bridge.receive(model, "a", meshOf(model, 0, [0, 1]));
  const { model: next } = bridge.receive(model, "a", meshOf(model, 0, [0, 1], lift(0, 1)));
  assert.deepEqual([next.vertices.count, next.vertices.positions[1]], [8, 1]);
  sound(model, next);
});

test("材質をこちらで並べ替えたり改名したりしても、同じ材質の面として受け取る", () => {
  const model = grid(["服", "髪"], 2), bridge = new Bridge(), mesh = meshOf(model, 1);
  bridge.receive(model, "a", mesh);
  const doc = new PmxDocument(model);
  doc.apply([{ op: "move", target: "materials", where: { indices: [1] }, to: 0 }, { op: "update", target: "materials", where: { indices: [0] }, changes: [{ path: "name", value: "前髪" }] }], { label: "" });
  const { model: next } = bridge.receive(doc.model, "a", meshOf(model, 1, [0]));
  assert.deepEqual(next.materials.map((x) => [x.name, x.indexCount]), [["前髪", 6], ["服", 12]]);
  sound(model, next);
});

test("形の合わない所は、つながりが変わっても足さない", () => {
  const model = grid(["服"], 3), bridge = new Bridge(), bent = (co: Float32Array) => { for (let i = 0; i < 4; i++) co[i * 3 + 2] += 3; };
  assert.equal(bridge.receive(model, "a", meshOf(model, 0, undefined, bent)).unmatched, 4);
  const { model: next } = bridge.receive(model, "a", meshOf(model, 0, [0, 1], bent));
  assert.deepEqual([next.vertices.count, next.indices.length], [8, 12]);
  sound(model, next);
  // 頼まれれば、その所だけを足す
  const whole = bridge.receive(next, "a", meshOf(model, 0, [0, 1], bent), true);
  assert.deepEqual([whole.model.vertices.count, whole.model.indices.length, whole.unmatched], [12, 18, 0]);
});

test("合う材質がなければ断り、頼まれたときだけ新しいメッシュとして足す", () => {
  const model = grid(["服"], 2), other = { ...meshOf(grid(["服", "小物"], 1), 1), weights: { groups: ["頭", "ない骨"], start: Int32Array.from([0, 1, 2, 3, 4]), group: Int32Array.from([0, 0, 0, 1]), weight: new Float32Array(4).fill(1) } };
  const bridge = new Bridge();
  assert.throws(() => bridge.receive(model, "a", other), UnmatchedMeshError);
  const { model: next, missingBones } = bridge.receive(model, "a", other, true);
  assert.deepEqual([next.vertices.count, next.materials[1].name, next.materials[1].indexCount, next.vertices.boneIndices[8 * 4]], [12, "小物", 6, 2]);
  assert.deepEqual(missingBones, ["ない骨"]);
  sound(model, next);
});

test("続けて届いた編集は1つの履歴にまとめ、途中のモデルを残さない", () => {
  const model = grid(["服"], 2), bridge = new Bridge(), doc = new PmxDocument(model);
  bridge.receive(model, "a", meshOf(model, 0));
  for (const y of [1, 2, 3]) doc.apply([bridgeCommand(doc.model, bridge.receive(doc.model, "a", meshOf(model, 0, undefined, lift(0, y))).model)], { label: "Blender", mergeKey: "blender" });
  assert.deepEqual([doc.history.length, doc.history[0].commands.length, doc.model.vertices.positions[1]], [1, 1, 3]);
  doc.undo();
  assert.equal(doc.model, model);
  doc.redo();
  assert.equal(doc.model.vertices.positions[1], 3);
});
