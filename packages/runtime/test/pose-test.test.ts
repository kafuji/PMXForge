import assert from "node:assert/strict";
import { test } from "node:test";
import { builtinPlugin, cloneModel, itemDefaults, readNumbers, runTool, setWeights } from "@pmxforge/core";
import type { PmxModel, Vec3 } from "@pmxforge/core";
import { makeModel } from "../../core/test/fixture.ts";
import { morphCases, poseCases, restPose, runPoseTest, withBones } from "../src/index.ts";
import type { FindingKind } from "../src/pose-test.ts";

/** 両腕と、その上に重ねた袖。12角の筒で、ひじの前後のウェイトをなめらかに混ぜる */
const round = 12, rings = 41;
function arms(): PmxModel {
  const at = (x: number): Vec3 => [x, 15, 0], bone = (name: string, parent: number, position: Vec3) => ({ ...itemDefaults.bones, name, parent, position });
  const bones = [bone("上半身", -1, [0, 12, 0]), ...([["左", 1], ["右", -1]] as const).flatMap(([s, o], k) => [bone(`${s}腕`, 0, at(2 * o)), bone(`${s}ひじ`, 1 + k * 3, at(5 * o)), bone(`${s}手首`, 2 + k * 3, at(8 * o))])];
  const positions: number[] = [], normals: number[] = [], weights: [number, number][][] = [], skin: number[] = [], cloth: number[] = [];
  for (const [side, o] of [1, -1].entries()) for (const [radius, faces] of [[0.5, skin], [0.56, cloth]] as const) {
    const first = positions.length / 3, elbow = 2 + side * 3;
    // 一周の終わりは、UVの継ぎ目のように、初めと同じ位置に別の頂点を置く
    for (let i = 0; i < rings; i++) for (let k = 0; k <= round; k++) {
      const x = 2 + i * 0.15, a = (k % round) / round * Math.PI * 2, w = Math.max(0, Math.min(1, (x - 4.4) / 1.2));
      positions.push(x * o, 15 + Math.cos(a) * radius, Math.sin(a) * radius);
      normals.push(0, Math.cos(a), Math.sin(a));
      weights.push(([[elbow - 1, 1 - w], [elbow, w]] as [number, number][]).filter(([, x]) => x > 0));
      if (i + 1 < rings && k < round) { const p = first + i * (round + 1) + k, q = p + round + 1; faces.push(p, q, p + 1, p + 1, q, q + 1); }
    }
  }
  // 高さを人に合わせる
  positions.push(0, 0, 0, 0, 20, 0); normals.push(0, 1, 0, 0, 1, 0); weights.push([[0, 1]], [[0, 1]]);
  const base = makeModel(), count = weights.length;
  const vertices = { ...base.vertices, count, positions: Float32Array.from(positions), normals: Float32Array.from(normals), uvs: new Float32Array(count * 2), additionalUvs: new Float32Array(count * 4), weightTypes: new Uint8Array(count), boneIndices: new Int32Array(count * 4).fill(-1), boneWeights: new Float32Array(count * 4), sdef: null, edgeScales: new Float32Array(count) };
  weights.forEach((w, i) => { setWeights(vertices, i, w); });
  const material = (name: string, faces: number[]) => ({ ...itemDefaults.materials, name, indexCount: faces.length });
  return { ...base, vertices, bones, indices: Uint32Array.from([...skin, ...cloth]), materials: [material("肌", skin), material("袖", cloth)], morphs: [], rigidBodies: [], joints: [], displayFrames: [] };
}
const spoil = (change: (m: PmxModel) => void) => { const m = cloneModel(arms()); change(m as PmxModel); return m as PmxModel; };
const elbows = (m: PmxModel) => poseCases(m).filter((x) => x.name === "ひじを曲げる");
const find = async (m: PmxModel, kind: FindingKind) => (await runPoseTest(m, elbows(m))).findings.filter((x) => x.kind === kind);
const mend = async (m: PmxModel, params: Record<string, unknown>) => (await runTool(builtinPlugin.tools.find((t) => t.id === "mend-weights")!, cloneModel(m), [], params)).draft as PmxModel;
const ring = (i: number, sleeve = false) => (sleeve ? rings * (round + 1) : 0) + i * (round + 1);

test("ポーズの点検: 問題のない腕では、破れも突き抜けも出ない", async () => {
  const { findings, cases } = await runPoseTest(arms(), elbows(arms()));
  assert.deepEqual(cases, ["ひじを曲げる"]);
  assert.deepEqual(findings.filter((x) => x.kind !== "thin"), []);
});

test("ポーズの点検: 継ぎ目のすき間を見つけ、道具でふさげる", async () => {
  const model = spoil((m) => setWeights(m.vertices, ring(22), [[1, 1]])), [found] = await find(model, "split");
  assert.equal(found.vertices, `${ring(22)},${ring(22) + round}`);
  assert.match(found.worst.weights + found.worst.otherWeights, /左ひじ/);
  assert.deepEqual(await find(await mend(model, {}), "split"), []);
});

test("ポーズの点検: 取り残された頂点だけを挙げ、周りになじませると消える", async () => {
  const bad = [ring(30) + 3, ring(30) + 4, ring(31) + 3], model = spoil((m) => { for (const i of bad) setWeights(m.vertices, i, [[0, 1]]); });
  const [found, ...more] = await find(model, "stretch");
  assert.ok(found.stray && more.length === 0 && found.ratio! > 3);
  assert.deepEqual(readNumbers(found.vertices, model.vertices.count), bad.sort((a, b) => a - b));
  const fixed = await mend(model, { stray: found.vertices });
  assert.deepEqual((await runPoseTest(fixed, elbows(fixed))).findings.filter((x) => x.kind !== "thin"), []);
});

test("ポーズの点検: 服から出る肌を見つけ、下の面に合わせると消える", async () => {
  // 袖のひじだけ、曲がり始めが遅い
  const model = spoil((m) => { for (let i = 14; i < 27; i++) for (let k = 0; k <= round; k++) { const w = Math.max(0, Math.min(1, (2 + i * 0.15 - 4.9) / 1.2)); setWeights(m.vertices, ring(i, true) + k, [[1, 1 - w], [2, w]]); } });
  let found = await find(model, "through"), fixed = model;
  assert.ok(found.length > 0 && found.every((x) => x.material === "袖" && x.inner === "肌" && x.amount > 0.03 && /^左/.test(x.bone)));
  // 広く合っていない所は、測り直して残りを直す
  for (let n = 0; n < 3 && found.length > 0; n++) { fixed = await mend(fixed, { follow: found.map((x) => x.vertices).join() }); found = await find(fixed, "through"); }
  assert.deepEqual(found, []);
});

test("ポーズの点検: ねじって細くなる所と、頂点が抜けた表情を見つける", async () => {
  const model = arms(), pose = withBones(restPose, [[2, { rotation: [Math.sin(1.3), 0, 0, Math.cos(1.3)] }]]);
  const [thin, ...more] = (await runPoseTest(model, [{ name: "ねじり", pose }])).findings;
  assert.ok(more.length === 0 && thin.kind === "thin" && thin.bone === "左ひじ" && thin.amount < 0.5);
  const face = { ...model, morphs: [{ name: "あ", nameEn: "", panel: 3 as const, type: 1 as const, offsets: { indices: Int32Array.from([ring(10)]), values: Float32Array.from([0, -0.1, 0]) } }] };
  assert.deepEqual((await runPoseTest(face, morphCases(face))).findings.map((x) => [x.kind, x.case]), [["split", "あ"]]);
});
