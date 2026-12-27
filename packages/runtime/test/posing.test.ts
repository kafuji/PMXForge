import assert from "node:assert/strict";
import { test } from "node:test";
import { BoneFlag, itemDefaults } from "@pmxforge/core";
import type { PmxBone, PmxModel, Vec3, Vec4 } from "@pmxforge/core";
import { makeModel } from "../../core/test/fixture.ts";
import { applyPose, blockingIks, flipPose, holdBones, ikGroup, isRest, ModelRuntime, poseFromVpd, posableBone, readPose, readVpd, restPose, setIk, vpdFromPose, withBones, writeVpd } from "../src/index.ts";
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
  assert.deepEqual([...holdBones(r, restPose, [0, 1, 2]).move([0, 2, 0]).bones], [[0, { translation: [0, 2, 0], rotation: [0, 0, 0, 1] }]]);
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
  assert.deepEqual([...got.pose.bones], [[0, { translation: [1, 2, 3], rotation: [0, 0, 0, 1] }]]);
  assert.deepEqual(got.missing, ["ない"]);
  assert.throws(() => readVpd(new Uint8Array(50)), /VPD/);
});
