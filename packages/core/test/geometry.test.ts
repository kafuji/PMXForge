import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { applyCommands, inspectMesh, readPmx, resolveMarks, selectMesh, validateModel, weightsOf, writePmx } from "../src/index.ts";
import type { MeshCommand, MeshEdit, MeshSelector, PmxModel, ProblemKind } from "../src/index.ts";

const sample = readPmx(new Uint8Array(readFileSync(new URL("../../../samples/stickman/stickman.pmx", import.meta.url))));
const errors = (m: PmxModel) => validateModel(m).filter((x) => x.severity === "error").length;
function edit(model: PmxModel, where: MeshSelector, what: MeshEdit): PmxModel {
  const next = applyCommands(model, [{ op: "editMesh", where, ...what } as MeshCommand]);
  assert.equal(errors(next), 0);
  assert.deepEqual(readPmx(writePmx(next)).vertices.boneIndices, next.vertices.boneIndices);
  return next;
}
const problem = (m: PmxModel, kind: ProblemKind, where: MeshSelector = { all: true }) => inspectMesh(m, { where, checks: [kind] }).problems[0]?.count ?? 0;

/** 縦横 n 升の平らな板。正面（-Z）が表。右半分は別の頂点で、x = 0 にUVの境目がある */
function plate(n = 4): PmxModel {
  const positions: number[] = [], uvs: number[] = [], indices: number[] = [];
  for (const side of [0, 1]) {
    const start = positions.length / 3;
    for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) { positions.push(x / n - 1 + side, y / n, 0); uvs.push((x / n + side) * 0.5, 1 - y / n); }
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const a = start + y * (n + 1) + x, b = a + n + 1; indices.push(a, b, a + 1, b, b + 1, a + 1); }
  }
  const count = positions.length / 3;
  const one = <T extends { new (n: number): Float32Array | Uint8Array | Int32Array }>(T: T, width: number, at0: number, rest: number) => { const a = new T(count * width); for (let i = 0; i < a.length; i++) a[i] = i % width === 0 ? at0 : rest; return a as InstanceType<T>; };
  const normals = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) normals[i * 3 + 2] = -1;
  return {
    ...sample, header: { ...sample.header, additionalUvCount: 0 }, indices: Uint32Array.from(indices), materials: [{ ...sample.materials[0], name: "板", indexCount: indices.length }],
    morphs: [{ name: "動く", nameEn: "", panel: 4, type: 1, offsets: { indices: Int32Array.from([0]), values: Float32Array.from([0, 0, 1]) } }],
    displayFrames: [], vertices: {
      count, positions: Float32Array.from(positions), normals, uvs: Float32Array.from(uvs), additionalUvs: new Float32Array(0), weightTypes: new Uint8Array(count),
      boneIndices: one(Int32Array, 4, 0, -1), boneWeights: one(Float32Array, 4, 1, 0), sdef: null, edgeScales: new Float32Array(count).fill(1),
    },
  };
}
const flat = plate();
const at = (m: PmxModel, v: number) => [...m.vertices.positions.subarray(v * 3, v * 3 + 3)];
const seam = selectMesh(flat, { box: { min: [-0.01, null, null], max: [0.01, null, null] } }).vertices;

test("条件で頂点と面を選ぶ", () => {
  assert.equal(seam.length, 10);
  assert.equal(selectMesh(flat, { all: true }).faces.length, 64);
  assert.equal(selectMesh(flat, { vertices: "0", grow: 1 }).vertices.length, 3);
  assert.equal(selectMesh(flat, { vertices: [0], connected: true }).vertices.length, 50);
  assert.equal(selectMesh(flat, { all: true, grow: -1 }).vertices.length, 50);
  assert.deepEqual(selectMesh(flat, { morph: "動く" }).vertices, [0]);
  assert.equal(selectMesh(flat, { all: true, not: { vertices: "0-24" } }).vertices.length, 25);
  assert.equal(selectMesh(flat, { facing: { direction: [0, 0, 1], withinDegrees: 60 } }).vertices.length, 0);
  assert.deepEqual(resolveMarks({ not: { marks: [2] }, edit: "smooth" }, (n) => [n * 10]), { not: { vertices: [20] }, edit: "smooth" });
  assert.throws(() => selectMesh(flat, {}), /all: true/);
  assert.throws(() => selectMesh(flat, { material: 1 } as MeshSelector), /使えません/);
});

test("形を変えても、境目は開かず、法線は面に付いていく", () => {
  const bent = edit(flat, { box: { min: [0.99, null, null] } }, { edit: "transform", move: [0, 0, 1], falloff: 1.5 });
  const [a, b] = [seam[0], seam.find((v) => v !== seam[0] && at(flat, v)[1] === at(flat, seam[0])[1])!];
  assert.deepEqual(at(bent, a), at(bent, b));
  assert.ok(at(bent, a)[2] > 0.1);
  assert.equal(problem(bent, "againstFace"), 0);
  const n = bent.vertices.normals.subarray(seam[0] * 3, seam[0] * 3 + 3);
  assert.ok(n[0] > 0.1 && n[2] < 0, "奥へ曲げた所の法線は、曲げた先を向く");
  assert.deepEqual([0, 1, 2].map((k) => Math.round(edit(flat, { all: true }, { edit: "transform", rotateDegrees: [0, 180, 0] }).vertices.normals[k])).map(Math.abs), [0, 0, 1]);

  const spiked = { ...flat, vertices: { ...flat.vertices, positions: flat.vertices.positions.map((x, i) => (i === 12 * 3 + 2 ? -0.5 : x)) } };
  assert.ok(Math.abs(at(edit(spiked, { all: true }, { edit: "smooth", times: 10, keepVolume: false }), 12)[2]) < 0.15);
});

test("面を分け、消し、切り離しても、つながりとモーフが残る", () => {
  const part = edit(flat, { vertices: [0, 1, 5] }, { edit: "subdivide" });
  assert.equal(problem(part, "openEdge"), problem(flat, "openEdge") + 2, "隣の面にすき間ができない");
  assert.equal(part.indices.length / 3, 64 + 3 + 1);
  const morph = part.morphs[0].offsets as { indices: Int32Array; values: Float32Array };
  assert.deepEqual([...morph.values.filter((_, i) => i % 3 === 2)].sort(), [0.5, 0.5, 1]);
  const all = edit(flat, { all: true }, { edit: "subdivide", round: 1 });
  assert.equal(all.indices.length / 3, 256);
  assert.ok(all.vertices.positions.every((x, i) => i % 3 !== 2 || x === 0), "平らな面は平らなまま");

  const right = { box: { min: [0, null, null] } } as MeshSelector, two = edit(flat, right, { edit: "separate", name: "右" });
  assert.deepEqual(two.materials.map((m) => [m.name, m.indexCount]), [["板", 96], ["右", 96]]);
  const lined = edit(flat, right, { edit: "duplicateFaces", name: "裏地", flip: true, push: -0.1 });
  assert.equal(lined.vertices.count, 75);
  assert.equal(problem(lined, "againstFace"), 0);
  assert.ok(lined.vertices.positions[60 * 3 + 2] > 0.09);
  const gone = edit(flat, right, { edit: "deleteFaces" });
  assert.deepEqual([gone.vertices.count, gone.materials[0].indexCount], [25, 96]);
  assert.throws(() => edit(flat, { all: true }, { edit: "separate" }), /一部の面/);
});

test("頂点をまとめる", () => {
  const cut = { ...flat, vertices: { ...flat.vertices, positions: flat.vertices.positions.map((x, i) => (i >= 75 && i % 3 === 0 ? x + 0.002 : x)) } };
  assert.throws(() => edit(flat, { vertices: [0] }, { edit: "weld" }), /まとめられる頂点/);
  assert.equal(edit(flat, { all: true }, { edit: "weld" }).vertices.count, 45);
  assert.equal(problem({ ...cut, bones: [], vertices: { ...cut.vertices, positions: Float32Array.from([...cut.vertices.positions].map((x, i) => (i >= 75 && i % 3 === 0 ? x - 0.0018 : x))) } }, "gap"), 10);
  assert.equal(edit(cut, { all: true }, { edit: "weld", distance: 0.01 }).vertices.count, 45);
  assert.equal(problem(edit(cut, { all: true }, { edit: "weld", distance: 0.01 }), "openEdge"), 24);
});

test("法線を調べて直す", () => {
  const broken = { ...flat, vertices: { ...flat.vertices, normals: flat.vertices.normals.map((x, i) => (i < 9 ? 0 : i < 75 ? x * 2 : x)) } };
  assert.deepEqual([problem(broken, "zeroNormal"), problem(broken, "longNormal")], [3, 22]);
  assert.deepEqual(edit(broken, { all: true }, { edit: "repairNormals" }).vertices.normals, flat.vertices.normals);
  const back = edit(flat, { vertices: "0-24" }, { edit: "flipFaces" });
  assert.equal(problem(back, "againstFace"), 32);
  assert.ok(problem(back, "windingMismatch") > 0);
  assert.deepEqual(edit(back, { found: "againstFace" }, { edit: "flipFaces" }).indices, flat.indices);
  const tilted = edit(flat, { vertices: "0-24" }, { edit: "aimNormals", direction: [1, 0, -1] });
  assert.equal(problem(tilted, "normalSeam"), 10);
  assert.equal(problem(edit(tilted, { all: true }, { edit: "recalcNormals" }), "normalSeam"), 0);
  assert.equal(problem(edit(tilted, { vertices: "0-24" }, { edit: "copyNormals", from: { vertices: "25-49" }, reach: 0.01 }), "normalSeam"), 0);

  // 直角の折れ目は、頂点を分けると両側が面の向きになる
  const joined = edit(flat, { all: true }, { edit: "weld" });
  const folded = { ...joined, vertices: { ...joined.vertices, positions: joined.vertices.positions.map((x, i, p) => (i % 3 === 0 && x > 0 ? 0 : i % 3 === 2 && p[i - 2] > 0 ? p[i - 2] : x)) } };
  const crisp = edit(folded, { all: true }, { edit: "recalcNormals", sharpDegrees: 40, split: true });
  assert.equal(crisp.vertices.count, 50);
  assert.ok([...crisp.vertices.normals].every((x) => Math.abs(x) < 1e-6 || Math.abs(Math.abs(x) - 1) < 1e-6));
});

test("UVを調べて直す", () => {
  const right: MeshSelector = { vertices: "25-49" };
  const away = edit(flat, right, { edit: "transformUv", move: [3, -2] });
  assert.equal(problem(away, "uvOutside"), 32);
  edit(away, { all: true }, { edit: "wrapUv" }).vertices.uvs.forEach((x, i) => assert.ok(Math.abs(x - flat.vertices.uvs[i]) < 1e-5));
  assert.equal(problem(flat, "uvOverlap"), 0);
  assert.equal(problem(edit(flat, right, { edit: "transformUv", move: [-0.5, 0] }), "uvOverlap"), 64);
  assert.equal(problem(edit(flat, right, { edit: "transformUv", scale: [-1, 1] }), "uvMirrored"), 32);
  assert.equal(problem(edit(flat, right, { edit: "transformUv", scale: 0.1 }), "uvStretch") > 0, true);
  const seen = edit(flat, { all: true }, { edit: "projectUv", direction: [0, 0, -1] });
  assert.equal(problem(seen, "uvMirrored"), 0, "正面から見たとおりに貼る");
  assert.deepEqual([seen.vertices.uvs[0], seen.vertices.uvs[1]], [0, 0.75]);
  const pulled = { ...flat, vertices: { ...flat.vertices, uvs: flat.vertices.uvs.map((x, i) => (i === 24 ? 0.05 : x)) } };
  assert.ok(Math.abs(edit(pulled, { all: true }, { edit: "relaxUv", times: 60 }).vertices.uvs[24] - 0.25) < 0.01);
  const fit = inspectMesh(edit(flat, { all: true }, { edit: "fitUv", min: [0, 0], max: [0.5, 0.5] })).uv!;
  assert.deepEqual([fit.min, fit.max], [[0, 0], [0.5, 0.5]]);
});

test("ウェイトをならし、下の面に合わせる", () => {
  const far = edit(flat, { box: { min: [0.99, null, null] } }, { edit: "setWeights", bones: [{ name: sample.bones[1].name, weight: 1 }], falloff: 1.5 });
  const share = (m: PmxModel, v: number) => weightsOf(m.vertices, v).find(([b]) => b === 1)?.[1] ?? 0;
  assert.equal(share(far, 29), 1);
  assert.ok(share(far, seam[0]) > 0 && share(far, seam[0]) < 1);
  assert.equal(share(edit(flat, { vertices: "25-49" }, { edit: "setWeights", bones: [{ name: sample.bones[1].name, weight: 1 }] }), 0), 0);
  const copied = edit(edit(far, { all: true }, { edit: "duplicateFaces", push: 0.01 }), { vertices: "50-99" }, { edit: "setWeights", bones: [{ name: sample.bones[0].name, weight: 1 }] });
  const again = edit(copied, { vertices: "50-99" }, { edit: "copyWeights", from: { vertices: "0-49" }, reach: 0.05 });
  const last = Array.from({ length: 50 }, (_, i) => i + 50).find((v) => at(again, v)[0] === 1)!;
  assert.deepEqual([share(copied, last), share(again, last)], [0, 1]);
  assert.equal(edit(far, { all: true }, { edit: "smoothWeights" }).vertices.count, 50);
});

test("めり込んだ所だけを持ち上げる", () => {
  const cloth = edit(flat, { all: true }, { edit: "duplicateFaces", name: "服", push: 0.05 });
  const sunk = { ...cloth, vertices: { ...cloth.vertices, positions: cloth.vertices.positions.map((x, i) => (i === 62 * 3 + 2 ? 0.02 : x)) } };
  const fixed = edit(sunk, { materials: { names: ["服"] } }, { edit: "liftOff", from: { materials: { names: ["板"] } }, gap: 0.03, reach: 0.2 });
  assert.ok(at(fixed, 62)[2] <= -0.0299 && at(fixed, 62)[2] > -0.04, `${at(fixed, 62)}`);
  assert.deepEqual(at(fixed, 12), at(sunk, 12));
  assert.throws(() => edit(cloth, { materials: { names: ["服"] } }, { edit: "liftOff", from: { materials: { names: ["板"] } }, gap: 0.03, reach: 0.2 }), /めり込んでいる/);
});

test("実際のモデルを調べる", () => {
  const report = inspectMesh(sample);
  assert.equal(report.faces, sample.indices.length / 3);
  for (const p of report.problems) assert.ok(p.places.length > 0 && p.count > 0);
  assert.throws(() => inspectMesh(sample, { checks: ["x" as "uv"] }), /使えません/);
});
