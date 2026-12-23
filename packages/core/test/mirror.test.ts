import assert from "node:assert/strict";
import { test } from "node:test";
import { applyCommands, mirrorEdit, mirrorName, mirrorNames, mirrorToOpposite, sidePairs } from "../src/index.ts";
import type { Command } from "../src/index.ts";
import { makeModel } from "./fixture.ts";

test("左右の名前", () => {
  const pairs = [
    ["左髪1", "右髪1"], ["上半身2左", "上半身2右"], ["左足ＩＫ", "右足ＩＫ"], ["左スカート右", "右スカート左"], ["髪Ｌ", "髪Ｒ"], ["髪L1", "髪R1"],
    ["hair.L", "hair.R"], ["hair.L.001", "hair.R.001"], ["Hair_l-02", "Hair_r-02"], ["腕.L", "腕.R"], ["L_hair", "R_hair"], ["r.hair.001", "l.hair.001"],
    ["hair-L", "hair-R"], ["hair L", "hair R"], ["J_Bip_L_Hand", "J_Bip_R_Hand"], ["LeftArm", "RightArm"], ["armright", "armleft"], ["arm_LEFT.002", "arm_RIGHT.002"],
    ["mixamorig:LeftArm", "mixamorig:RightArm"],
  ];
  for (const [a, b] of pairs) { assert.equal(mirrorName(a), b); assert.equal(mirrorName(b), a); }
  for (const name of ["頭", "Model", "左右目", "Bright", "Collar", "ribbon", ""]) assert.equal(mirrorName(name), null, name);
  assert.deepEqual(mirrorNames("L_hair.R"), ["L_hair.L", "R_hair.R"]);
});

/** ボーン4左・5右、剛体3左・4右、ジョイント2左・3右 */
const sided = () => applyCommands(makeModel(), [
  { op: "insert", target: "bones", items: [{ name: "左髪", parent: 2, position: [1, 2, 3] }, { name: "右髪", parent: 2, position: [-1, 2, 4] }] },
  { op: "insert", target: "rigidBodies", items: [{ name: "hair.L.001", bone: 4, position: [1, 2, 3] }, { name: "hair.R.001", bone: 5, position: [-1, 2, 3] }] },
  { op: "insert", target: "joints", items: [{ name: "左髪", bodyA: 0, bodyB: 3, position: [1, 2, 3] }, { name: "右髪", bodyA: 0, bodyB: 4, position: [-1, 2, 3] }] },
]);
const run = (m: ReturnType<typeof sided>, commands: Command[], both: "follow" | "keep" = "follow") => applyCommands(m, mirrorEdit(m, commands, both));
const update = (target: "bones" | "rigidBodies" | "joints", indices: number[], path: string, value: unknown): Command => ({ op: "update", target, where: { indices }, changes: [{ path, value }] });

test("変えた項目だけが、反転して反対側に入る", () => {
  let m = run(sided(), [update("bones", [4], "position.0", 5), update("rigidBodies", [4], "rotation", [0.5, 0.25, 1]), update("joints", [2], "angularMin.1", -0.5), update("joints", [2], "linearMax", [2, 3, 4])]);
  assert.deepEqual(m.bones[5].position, [-5, 2, 4]); // Zのずれは残る
  assert.deepEqual(m.rigidBodies[3].rotation, [0.5, -0.25, -1]);
  assert.deepEqual([m.joints[3].angularMax, m.joints[3].linearMin, m.joints[3].linearMax], [[0, 0.5, 0], [-2, 0, 0], [0, 3, 4]]);
  m = run(m, [update("bones", [4], "flags.visible", false), update("bones", [4], "tailBone", 4), update("bones", [4], "name", "左毛"), update("rigidBodies", [0], "mass", 7)]);
  assert.deepEqual([m.bones[5].tailBone, m.bones[5].name, m.bones[5].flags], [5, "右毛", m.bones[4].flags]);
  assert.equal(m.rigidBodies.filter((b) => b.mass === 7).length, 1);
});

test("IKは、変えた所だけが反対側のボーンに直って入る", () => {
  const limit = { min: [-1, -0.5, 0], max: [0, 0.25, 0] }, ik = { target: 4, loopCount: 10, limitAngle: 1, links: [{ bone: 4, limit: null }] };
  let m = run(sided(), [update("bones", [4], "ik", ik)]);
  assert.deepEqual(m.bones[5].ik, { ...ik, target: 5, links: [{ bone: 5, limit: null }] });
  m = applyCommands(m, [update("bones", [5], "ik", { ...m.bones[5].ik!, loopCount: 99 })]);
  m = run(m, [update("bones", [4], "ik", { ...ik, links: [{ bone: 4, limit }] })]);
  assert.deepEqual([m.bones[5].ik!.loopCount, m.bones[5].ik!.links[0].limit], [99, { min: [-1, -0.25, 0], max: [0, 0.5, 0] }]);
});

test("両方を同時に変えると、画面の操作はX+側に合わせ、AIの指定はそのまま使う", () => {
  const both = [update("bones", [4, 5], "position.0", 2)];
  assert.deepEqual([4, 5].map((i) => run(sided(), both).bones[i].position[0]), [2, -2]);
  assert.deepEqual([4, 5].map((i) => run(sided(), both, "keep").bones[i].position[0]), [2, 2]);
});

test("追加と削除も左右で揃い、つながりは反対側のものになる", () => {
  const m = run(sided(), [
    { op: "insert", target: "bones", at: 5, items: [{ name: "左袖", parent: 4, position: [2, 0, 0] }, { name: "左袖先", parent: 6, position: [3, 0, 0], tailBone: 6 }, { name: "帯" }] },
    { op: "insert", target: "rigidBodies", items: [{ name: "左袖", bone: 5 }] },
    { op: "insert", target: "joints", items: [{ name: "左袖", bodyA: 3, bodyB: 5 }] },
  ]);
  const at = (name: string) => m.bones.findIndex((b) => b.name === name);
  assert.equal(m.bones.length, 11);
  assert.deepEqual(m.bones[at("右袖")].position, [-2, 0, 0]);
  assert.equal(m.bones[at("右袖")].parent, at("右髪"));
  const body = m.rigidBodies.findIndex((b) => b.name === "右袖"), joint = m.joints.find((j) => j.name === "右袖")!;
  assert.equal(m.rigidBodies[body].bone, at("右袖"));
  assert.deepEqual([joint.bodyA, joint.bodyB], [4, body]);
  const less = run(sided(), [{ op: "remove", target: "rigidBodies", where: { indices: [3] } }, { op: "remove", target: "bones", where: { indices: [4] } }]);
  assert.deepEqual([less.rigidBodies.length, less.joints.length, less.bones.length], [3, 2, 4]);
});

test("同じ名前が複数あれば、位置の近いもの同士が組になる", () => {
  const m = applyCommands(makeModel(), [{ op: "insert", target: "bones", items: [[1, 5], [1, 1], [-1, 1], [-1, 5]].map(([x, y]) => ({ name: x > 0 ? "左髪" : "右髪", position: [x, y, 0] })) }]);
  assert.deepEqual([...sidePairs(m, "bones")].slice(4), [7, 6, 5, 4]);
});

test("反対側へ写すと、可動範囲も反転し、もう一度写すと元に戻る", () => {
  const base = applyCommands(sided(), [
    { op: "remove", target: "rigidBodies", where: { indices: [4] } },
    { op: "update", target: "joints", where: { indices: [2] }, changes: [{ path: "linearMin", value: [-1, 0, 0] }, { path: "linearMax", value: [2, 0, 0] }, { path: "angularMin", value: [-1, -0.5, 0] }, { path: "angularMax", value: [2, 0.25, 3] }] },
  ]);
  assert.throws(() => mirrorToOpposite(base, "joints", [2]), /hair\.R\.001/);
  const bodies = applyCommands(base, mirrorToOpposite(base, "rigidBodies", [3]));
  assert.deepEqual([bodies.rigidBodies[4].bone, bodies.rigidBodies[4].position], [5, [-1, 2, 3]]);
  const both = applyCommands(bodies, mirrorToOpposite(bodies, "joints", [2])), j = both.joints[3];
  assert.deepEqual([j.bodyA, j.bodyB, j.linearMin[0], j.linearMax[0], j.angularMin, j.angularMax], [0, 4, -2, 1, [-1, -0.25, -3], [2, 0.5, 0]]);
  assert.deepEqual(applyCommands(both, mirrorToOpposite(both, "joints", [3])).joints[2], both.joints[2]);
  assert.throws(() => mirrorToOpposite(both, "joints", [2, 3]), /片側だけ/);
});
