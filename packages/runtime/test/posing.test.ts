import assert from "node:assert/strict";
import { test } from "node:test";
import { BoneFlag, itemDefaults } from "@pmxforge/core";
import type { PmxBone, PmxModel, PmxVertices, Vec3, Vec4 } from "@pmxforge/core";
import { makeModel } from "../../core/test/fixture.ts";
import { applyPose, bakePose, blockingIks, flipPose, holdBones, ikGroup, isRest, ModelRuntime, poseFromVpd, posableBone, readPose, readVpd, restBone, restPose, setIk, vpdFromPose, withBones, writeVpd } from "../src/index.ts";
import type { Pose } from "../src/index.ts";

const { Movable, Ik, FixedAxis, InheritRotation, Visible } = BoneFlag;
const bone = (name: string, parent: number, position: Vec3, extra: Partial<PmxBone> = {}): PmxBone =>
  ({ ...itemDefaults.bones, name, parent, position, ...extra, flags: itemDefaults.bones.flags | (extra.flags ?? 0) });
const withModel = (bones: PmxBone[]): PmxModel => ({ ...makeModel(), bones, morphs: [], rigidBodies: [], joints: [] });
const at = (r: ModelRuntime, b: number) => [...r.boneWorldMatrices.subarray(b * 16 + 12, b * 16 + 15)];
const near = (actual: readonly number[], expected: readonly number[], tolerance = 1e-4) =>
  actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) <= tolerance, `${actual} ≠ ${expected}`));
const show = (r: ModelRuntime, pose: Pose) => { applyPose(r, pose); r.evaluate(0); };
const turn = (axis: Vec3, angle: number): Vec4 => [...axis.map((v) => v * Math.sin(angle / 2)), Math.cos(angle / 2)] as unknown as Vec4;

test("回転: 親が回っていても画面で見た向きに回り、続きのボーンは丸まる", () => {
  const model = withModel([bone("a", -1, [0, 0, 0]), bone("b", 0, [1, 0, 0]), bone("c", 1, [2, 0, 0]), bone("d", 2, [3, 0, 0])]), r = new ModelRuntime(model), quarter = Math.PI / 2;
  let pose = holdBones(r, restPose, [0]).turn(turn([1, 0, 0], quarter));
  show(r, pose);
  pose = holdBones(r, pose, [1, 2]).turn(turn([0, 0, 1], quarter));
  show(r, pose);
  near(at(r, 2), [1, 1, 0]);
  near(at(r, 3), [0, 1, 0]);
  assert.ok(isRest(holdBones(r, restPose, [1]).turn([0, 0, 0, 1])));
});

test("移動は動かせるボーンだけで、親子なら親だけ。軸を固定したボーンは、ねじりだけ受け取る", () => {
  const model = withModel([bone("a", -1, [0, 0, 0], { flags: Movable }), bone("b", 0, [1, 0, 0], { flags: Movable }), bone("捩", 1, [2, 0, 0], { flags: FixedAxis, fixedAxis: [1, 0, 0] })]), r = new ModelRuntime(model);
  assert.deepEqual([...holdBones(r, restPose, [0, 1, 2]).move([0, 2, 0]).bones], [[0, { ...restBone, translation: [0, 2, 0] }]]);
  const { turn: twist } = holdBones(r, restPose, [2]);
  assert.ok(isRest(twist(turn([0, 0, 1], 1))));
  near(twist(turn([1, 0, 0], 1)).bones.get(2)!.rotation, turn([1, 0, 0], 1));
});

test("IK: 切っても入れても足の位置が変わらない。下のIKも一緒に入り切りする", () => {
  const model = withModel([
    bone("足", -1, [0, 10, 0]), bone("ひざ", 0, [0, 5, -0.1]), bone("足首", 1, [0, 0, 0]), bone("つま先", 2, [0, -1, -1.5]),
    bone("足IK", -1, [0, 0, 0], { flags: Ik | Movable, ik: { target: 2, loopCount: 40, limitAngle: 2, links: [{ bone: 1, limit: { min: [-Math.PI, 0, 0], max: [-0.01, 0, 0] } }, { bone: 0, limit: null }] } }),
    bone("つま先IK", 4, [0, -1, -1.5], { flags: Ik | Movable, layer: 1, ik: { target: 3, loopCount: 10, limitAngle: 4, links: [{ bone: 2, limit: null }] } }),
  ]), r = new ModelRuntime(model), iks = ikGroup(model, 4);
  assert.deepEqual(iks, [4, 5]);
  const posed = withBones(restPose, [[4, { translation: [1, 3, -2], rotation: turn([1, 0, 0], 0.4) }]]);
  show(r, posed);
  const feet = [2, 3].flatMap((b) => at(r, b));
  assert.deepEqual(blockingIks(model, posed, 0), [4]);
  let pose = setIk(r, posed, iks, false);
  show(r, pose);
  near([2, 3].flatMap((b) => at(r, b)), feet, 1e-3);
  assert.deepEqual(blockingIks(model, pose, 0), []);
  pose = holdBones(r, pose, [0]).turn(turn([1, 0, 0], 0.5));
  show(r, pose);
  const lifted = [2, 3].flatMap((b) => at(r, b));
  pose = setIk(r, pose, iks, true);
  show(r, pose);
  near([2, 3].flatMap((b) => at(r, b)), lifted, 0.02);
  assert.equal(pose.ikOff.size, 0);
});

test("左右の入れ替えと、操作できるボーンへのたどり", () => {
  const model = withModel([bone("中", -1, [0, 0, 0]), bone("左腕", 0, [1, 0, 0]), bone("右腕", 0, [-1, 0, 0]), { ...bone("左補助", 0, [1, 0, 0], { flags: InheritRotation, inherit: { parent: 1, ratio: 1 } }) }]);
  const hidden = { ...model, bones: model.bones.map((b, i) => (i === 3 ? { ...b, flags: b.flags & ~Visible } : b)) }, r = new ModelRuntime(model);
  show(r, flipPose(model, withBones(restPose, [[1, { translation: [1, 2, 3], rotation: turn([0, 0, 1], 0.5) }]])));
  const { bones } = readPose(r);
  assert.deepEqual([...bones.keys()], [2]);
  near(bones.get(2)!.translation, [-1, 2, 3]);
  near(bones.get(2)!.rotation, turn([0, 0, 1], -0.5));
  assert.equal(posableBone(hidden, 3), 1);
});

test("VPD: 書いたものを読むと元に戻る。書き方の揺れと、なかったボーンにも応じる", () => {
  const model = { ...makeModel(), bones: [bone("センター", -1, [0, 0, 0]), bone("右親指１", 0, [0, 0, 0]), bone("①長い長い長いボーンの名前", 0, [0, 0, 0]), bone("한", 0, [0, 0, 0])] };
  const pose = withBones(restPose, [0, 1, 2, 3].map((i) => [i, { translation: [i, -0.5, 1e-5], rotation: turn([0, 1, 0], 0.3 + i) }]));
  const { vpd, lost } = vpdFromPose(model, pose, { まばたき: 0.5 }), bytes = writeVpd(vpd), back = poseFromVpd(model, readVpd(bytes));
  assert.deepEqual(lost, ["한"]);
  assert.deepEqual([...back.pose.bones.keys()], [0, 1, 2]);
  near(back.pose.bones.get(1)!.rotation, pose.bones.get(1)!.rotation);
  near(back.pose.bones.get(1)!.translation, pose.bones.get(1)!.translation);
  assert.deepEqual(back.morphs, [[0, 0.5]]);
  assert.ok(new TextDecoder("shift_jis").decode(bytes).includes("\r\n3;\t\t\t\t// 総ポーズボーン数\r\n\r\nBone0{センター\r\n  0.000000,"));

  const loose = readVpd(new TextEncoder().encode("Vocaloid Pose Data file\n\nモデル.osm;\n9;\n\nBone0{センター\n 1,2,3; // 9,9\n 0,0,0,0;\n}\nBone1{ない\n0,0,0;\n0,0,0,1;\n}\n"));
  const got = poseFromVpd(model, loose);
  assert.equal(loose.modelName, "モデル");
  assert.deepEqual([...got.pose.bones], [[0, { ...restBone, translation: [1, 2, 3] }]]);
  assert.deepEqual(got.missing, ["ない"]);
  assert.throws(() => readVpd(new Uint8Array(50)), /VPD/);
});

/** すべての頂点を、ボーン0と1に半分ずつ付ける */
const skinned = (type: number, points: Vec3[]): PmxVertices => ({
  ...makeModel().vertices, count: points.length, positions: Float32Array.from(points.flat()), normals: Float32Array.from(points.flatMap(() => [0, 1, 0])), weightTypes: new Uint8Array(points.length).fill(type),
  boneIndices: Int32Array.from(points.flatMap(() => [0, 1, -1, -1])), boneWeights: Float32Array.from(points.flatMap(() => [0.5, 0.5, 0, 0])), sdef: Float32Array.from(points.flatMap((p) => [...p, 0, 0, 0, 2, 0, 0])),
});

test("大きさ: 子も付いてきて、曲げてもゆがまない。子に伝えないと、位置だけが付いてくる", () => {
  const body = { ...itemDefaults.rigidBodies, bone: 1, position: [2, 0, 0] as Vec3, shape: 0, size: [1, 0, 0] as Vec3 };
  const model = { ...withModel([bone("a", -1, [0, 0, 0]), bone("b", 0, [1, 0, 0]), bone("c", 1, [3, 0, 0])]), rigidBodies: [body] }, r = new ModelRuntime(model);
  const big = withBones(restPose, [[0, { scale: [2, 2, 2] }], [1, { rotation: turn([0, 0, 1], Math.PI / 2) }]]);
  show(r, big);
  near([...at(r, 1), ...at(r, 2)], [2, 0, 0, 2, 4, 0]);
  near([...r.bodyMatrices.subarray(12, 15), r.shaped.rigidBodies[0].size[0]], [2, 2, 0, 2]);
  show(r, withBones(big, [[0, { scale: [2, 2, 2], alone: true }]]));
  near([...at(r, 1), ...at(r, 2)], [2, 0, 0, 2, 2, 0]);
  show(r, restPose);
  assert.equal(r.shaped, model);
  // 親子を選んで変えても、倍率は二重に掛からない
  assert.deepEqual([...holdBones(r, restPose, [0, 1]).scale([2, 1, 1]).bones.keys()], [0]);
});

test("大きさ: IKのある足は曲がらずに伸び、付与で動くボーンにも効く", () => {
  const model = withModel([
    bone("足", -1, [0, 10, 0]), bone("ひざ", 0, [0, 5, -0.1]), bone("足首", 1, [0, 0, 0]),
    bone("足IK", -1, [0, 0, 0], { flags: Ik | Movable, ik: { target: 2, loopCount: 40, limitAngle: 2, links: [{ bone: 1, limit: null }, { bone: 0, limit: null }] } }),
    bone("足D", -1, [0, 10, 0], { flags: InheritRotation, inherit: { parent: 0, ratio: 1 } }),
  ]), r = new ModelRuntime(model);
  show(r, withBones(restPose, [[0, { scale: [1, 1.2, 1] }]]));
  near([1, 2, 3].flatMap((b) => at(r, b)), [0, 4, -0.1, 0, -2, 0, 0, -2, 0]);
  near([...r.skinMatrices.subarray(4 * 16 + 4, 4 * 16 + 7)], [0, 1.2, 0]);
});

test("形の反映: ポーズなしの表示が、反映する前の見え方と同じになる", () => {
  const morphs: PmxModel["morphs"] = [
    { name: "m", nameEn: "", panel: 1, type: 1, offsets: { indices: Int32Array.of(1), values: Float32Array.of(1, 0, 0) } },
    { name: "b", nameEn: "", panel: 1, type: 2, offsets: [{ bone: 1, translation: [1, 0, 0], rotation: turn([1, 0, 0], 0.3) }] },
  ];
  const model: PmxModel = {
    ...withModel([bone("a", -1, [0, 0, 0], { tailBone: null, tailOffset: [1, 0, 0] }), bone("b", 0, [2, 0, 0]), bone("c", -1, [9, 9, 9])]), vertices: skinned(1, [[1, 1, 0], [2, 0, 1]]), morphs,
    rigidBodies: [0, 1, 2].map((b) => ({ ...itemDefaults.rigidBodies, bone: b, position: [b, 1, 0] as Vec3, rotation: [0.1, 0.2, 0.3] as Vec3 })), joints: [{ ...itemDefaults.joints, bodyA: 0, bodyB: 1, position: [1, 1, 1], rotation: [0.3, 0, 0] }],
  };
  const pose = withBones(restPose, [[0, { rotation: turn([0, 0, 1], 0.7), translation: [0, 1, 0] }], [1, { rotation: turn([0, 1, 0], 0.5), scale: [1.5, 1, 2] }]]);
  const before = new ModelRuntime(model), after = new ModelRuntime(bakePose(model, pose)), baked = after.model;
  show(before, pose);
  near([0, 1, 2].flatMap((b) => at(after, b)), [0, 1, 2].flatMap((b) => at(before, b)));
  near([...after.bodyMatrices], [...before.bodyMatrices], 1e-5);
  near(baked.bones[0].tailOffset!, [Math.cos(0.7), Math.sin(0.7), 0]);
  const shownAt = (r: ModelRuntime, [x, y, z]: Vec3) => [0, 1, 2].map((k) => [0, 1].reduce((sum, b) => { const m = r.skinMatrices.subarray(b * 16); return sum + 0.5 * (m[k] * x + m[k + 4] * y + m[k + 8] * z + m[k + 12]); }, 0));
  near([...baked.vertices.positions], [...shownAt(before, [1, 1, 0]), ...shownAt(before, [2, 0, 1])]);
  const [vertex, moved] = baked.morphs, shifted = shownAt(before, [3, 0, 1]);
  assert.ok(vertex.type === 1 && moved.type === 2);
  near([...vertex.offsets.values], shownAt(before, [2, 0, 1]).map((v, k) => shifted[k] - v));
  // 動いていない所は、同じ値のまま
  assert.equal(baked.bones[2], model.bones[2]);
  assert.equal(baked.rigidBodies[2], model.rigidBodies[2]);
  assert.equal(bakePose(model, restPose), model);
  // ボーンモーフも、曲げたまま効かせたときと同じ動きになる（大きさのないとき）
  const bent = withBones(pose, [[1, { rotation: turn([0, 1, 0], 0.5) }]]), flat = new ModelRuntime(bakePose(model, bent));
  show(before, bent);
  before.morphWeights[1] = flat.morphWeights[1] = 1;
  before.evaluate(0); flat.evaluate(0);
  near(at(flat, 1), at(before, 1));
  const joint = flat.model.joints[0], relative = (p: readonly number[], q: readonly number[]) => Math.hypot(...p.map((v, k) => v - q[k]));
  assert.ok(Math.abs(relative(joint.position, flat.model.rigidBodies[0].position) - Math.SQRT2) < 1e-5);
});

test("形の反映: SDEFとQDEFも、大きさだけなら伸び、回すだけなら形を保つ", () => {
  for (const type of [3, 4]) {
    const model = { ...withModel([bone("a", -1, [0, 0, 0]), bone("b", 0, [2, 0, 0])]), vertices: skinned(type, [[1, 1, 0]]) };
    near([...bakePose(model, withBones(restPose, [[0, { scale: [2, 3, 1] }]])).vertices.positions], [2, 3, 0]);
    near([...bakePose(model, withBones(restPose, [[0, { rotation: turn([0, 0, 1], Math.PI / 2) }]])).vertices.positions], [-1, 1, 0]);
    near([...bakePose(model, withBones(restPose, [[0, { rotation: turn([0, 0, 1], Math.PI / 2), scale: [2, 3, 1] }]])).vertices.positions], [-3, 2, 0]);
  }
});

test("形の反映: 切ったIKも足の先に合わせ、反映したあとに足が動かない", () => {
  const model = withModel([
    bone("足", -1, [0, 10, 0]), bone("ひざ", 0, [0, 5, -0.1]), bone("足首", 1, [0, 0, 0]),
    bone("足IK", -1, [0, 0, 0], { flags: Ik | Movable, ik: { target: 2, loopCount: 40, limitAngle: 2, links: [{ bone: 1, limit: null }, { bone: 0, limit: null }] } }), bone("IK先", 3, [0, -1, 0]),
  ]), r = new ModelRuntime(model), pose: Pose = { ...withBones(restPose, [[0, { rotation: turn([1, 0, 0], 0.6) }]]), ikOff: new Set([3]) };
  show(r, pose);
  const feet = [0, 1, 2].flatMap((b) => at(r, b)), after = new ModelRuntime(bakePose(model, pose));
  near([0, 1, 2, 3].flatMap((b) => at(after, b)), [...feet, ...at(r, 2)]);
  near(at(after, 4), at(r, 2).map((v, k) => v - (k === 1 ? 1 : 0)));
});
