import assert from "node:assert/strict";
import { test } from "node:test";
import { BoneFlag, itemDefaults } from "@pmxforge/core";
import type { PmxBone, PmxModel, Vec3 } from "@pmxforge/core";
import { makeModel } from "../../core/test/fixture.ts";
import { applyPose, ModelRuntime, partway, restPose, standardPose, standardPoseIds, withBones } from "../src/index.ts";
import type { StandardPoseId } from "../src/index.ts";

/** 腕を斜めに下げた、標準ボーンの体 */
function body(): PmxModel {
  const bones: PmxBone[] = [], index = (name: string) => bones.findIndex((b) => b.name === name);
  const add = (name: string, parent: string, position: Vec3, extra: Partial<PmxBone> = {}) => bones.push({ ...itemDefaults.bones, name, parent: index(parent), position, ...extra, flags: itemDefaults.bones.flags | (extra.flags ?? 0) });
  add("センター", "", [0, 8, 0]); add("上半身", "センター", [0, 12, 0]); add("上半身2", "上半身", [0, 13.5, 0]); add("首", "上半身2", [0, 16, 0]); add("頭", "首", [0, 17, 0]); add("下半身", "センター", [0, 12, 0]);
  for (const [s, o] of [["左", 1], ["右", -1]] as const) {
    const down = (x: number, y = 0): Vec3 => [o * (1.5 + x), 15.5 - x * 0.7 - y, 0];
    add(`${s}肩`, "上半身2", [0.4 * o, 15.6, 0]); add(`${s}腕`, `${s}肩`, down(0)); add(`${s}ひじ`, `${s}腕`, down(2)); add(`${s}手首`, `${s}ひじ`, down(4));
    ["１", "２", "３"].forEach((n, i) => add(`${s}人指${n}`, i ? `${s}人指${"１２"[i - 1]}` : `${s}手首`, down(4.6 + i * 0.3)));
    ["１", "２", "３"].forEach((n, i) => add(`${s}中指${n}`, i ? `${s}中指${"１２"[i - 1]}` : `${s}手首`, down(4.6 + i * 0.3)));
    add(`${s}足`, "下半身", [o, 11, 0]); add(`${s}ひざ`, `${s}足`, [o, 6, -0.1]); add(`${s}足首`, `${s}ひざ`, [o, 1, 0]);
    const knee = { bone: index(`${s}ひざ`), limit: { min: [-Math.PI, 0, 0] as Vec3, max: [-0.01, 0, 0] as Vec3 } };
    add(`${s}足ＩＫ`, "", [o, 1, 0], { flags: BoneFlag.Ik | BoneFlag.Movable, ik: { target: index(`${s}足首`), loopCount: 40, limitAngle: 2, links: [knee, { bone: index(`${s}足`), limit: null }] } });
  }
  return { ...makeModel(), bones, morphs: [], rigidBodies: [], joints: [] };
}
const model = body(), at = (r: ModelRuntime, name: string) => { const i = model.bones.findIndex((b) => b.name === name) * 16 + 12; return [...r.boneWorldMatrices.subarray(i, i + 3)]; };
const wear = (id: StandardPoseId) => { const r = new ModelRuntime(model); applyPose(r, standardPose(model, id)!); r.evaluate(0); return (from: string, to: string) => { const a = at(r, from), b = at(r, to), d = b.map((v, k) => v - a[k]), l = Math.hypot(...d); return d.map((v) => v / l); }; };

test("定番のポーズ: 腕は下がり具合に関わらず同じ向きになり、足は前や横へ動く", () => {
  assert.ok(standardPoseIds.every((id) => standardPose(model, id)));
  const up = wear("arms-up"), front = wear("arms-forward"), apart = wear("legs-apart"), raised = wear("leg-up");
  assert.ok(up("左腕", "左ひじ")[1] > 0.9 && up("右腕", "右ひじ")[1] > 0.9 && up("右腕", "右ひじ")[0] < 0);
  assert.ok(front("右腕", "右ひじ")[2] < -0.95);
  assert.ok(Math.abs(wear("arms-side")("左腕", "左ひじ")[0] - 1) < 1e-4);
  assert.ok(wear("elbows")("左ひじ", "左手首")[2] < -0.9);
  assert.ok(apart("左足", "左ひざ")[0] > 0.6 && apart("右足", "右ひざ")[0] < -0.6);
  assert.ok(raised("左足", "左ひざ")[2] < -0.9 && raised("左ひざ", "左足首")[1] < -0.95 && raised("右足", "右ひざ")[1] < -0.99);
  // 握った指先は、手首のほうへ戻る
  const grip = wear("grip")("左人指２", "左人指３"), rest = wear("look")("左人指２", "左人指３");
  assert.ok(grip.reduce((sum, v, k) => sum + v * rest[k], 0) < -0.7);
});

test("定番のポーズ: しゃがんでも足は床に残り、ボーンが足りなければ使えない", () => {
  const r = new ModelRuntime(model);
  applyPose(r, standardPose(model, "crouch")!);
  r.evaluate(0);
  assert.ok(Math.abs(at(r, "左足首")[1] - 1) < 0.05 && at(r, "左足")[1] < 7 && at(r, "左ひざ")[2] < -2);
  const bare = { ...model, bones: model.bones.filter((b) => b.name === "センター") };
  assert.ok(standardPoseIds.every((id) => standardPose(bare, id) === null));
});

test("途中のポーズ: 0で初期姿勢、1でそのもの、半分で半分の角度", () => {
  const pose = withBones(restPose, [[1, { translation: [2, 0, 0], rotation: [0, 0, Math.sin(0.8), Math.cos(0.8)] }]]), half = partway(pose, 0.5).bones.get(1)!;
  assert.equal(partway(pose, 0).bones.size, 0);
  assert.ok(Math.abs(partway(pose, 1).bones.get(1)!.rotation[2] - Math.sin(0.8)) < 1e-9 && Math.abs(half.rotation[2] - Math.sin(0.4)) < 1e-9 && half.translation[0] === 1);
});

test("一時の姿: 画面の姿勢と表情を変えずに、別の姿を計算できる", () => {
  const r = new ModelRuntime(model), before = r.boneWorldMatrices.slice();
  const moved = r.aside(null, () => { applyPose(r, standardPose(model, "arms-up")!); r.evaluate(0); return r.boneWorldMatrices.slice(); });
  assert.notDeepEqual(moved, before);
  assert.deepEqual(r.boneWorldMatrices, before);
});
