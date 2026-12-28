import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { applyCommands, jointsBetween, physicsForBones, readPmx, validateModel } from "@pmxforge/core";
import { makeModel } from "../../core/test/fixture.ts";
import { connectedBodies, duplicateRig, gradientCommands, neutralOffset, newItem, relatedRig, renamed, withOperation } from "../src/tools.ts";

test("段階的な変更は両端を含み、つながりは物理演算の剛体だけをたどる", () => {
  const m = makeModel();
  const next = applyCommands(m, gradientCommands("rigidBodies", [0, 1, 2], "mass", 1, 3));
  assert.deepEqual(next.rigidBodies.map((b) => b.mass), [1, 2, 3]);
  assert.deepEqual(connectedBodies(m, [2]).sort(), [1, 2]);
});

test("ボーンから作った剛体は、ボーンの両端の中央に置かれてつながる", () => {
  let m = applyCommands(makeModel(), [{ op: "insert", target: "bones", items: [
    { name: "髪1", parent: 2, position: [0, 10, 0], tailBone: 0 }, { name: "髪2", parent: 4, position: [0, 6, 2], tailBone: 0 },
    { name: "髪先", parent: 5, position: [0, 2, 4] },
  ] }]);
  m = applyCommands(m, [{ op: "update", target: "bones", where: { indices: [4] }, changes: [{ path: "tailBone", value: 5 }] }, { op: "update", target: "bones", where: { indices: [5] }, changes: [{ path: "tailBone", value: 6 }] }]);
  const next = applyCommands(m, physicsForBones(m, [4, 5, 6])); // 末端の「髪先」には剛体を置かない
  assert.deepEqual(next.rigidBodies[3].position, [0, 8, 1]);
  assert.deepEqual(next.joints.slice(2).map((j) => [j.bodyA, j.bodyB]), [[0, 3], [3, 4]]);
  // カプセルのY軸（回転後）がボーンの向き (0, -4, 2) と揃う
  const [x, y] = next.rigidBodies[3].rotation, axis = [Math.sin(x) * Math.sin(y), Math.cos(x), Math.sin(x) * Math.cos(y)];
  assert.ok(Math.abs(axis[1] + 4 / Math.hypot(4, 2)) < 1e-5 && Math.abs(axis[2] - 2 / Math.hypot(4, 2)) < 1e-5);
  assert.deepEqual(validateModel(next).filter((i) => i.severity === "error"), []);
});

test("剛体をジョイントでつなぎ、選んだものの隣に加え、名前をまとめて変える", () => {
  const m = makeModel(), next = applyCommands({ ...m, joints: [] }, jointsBetween({ ...m, joints: [] }, [0, 1, 2]));
  assert.equal(next.joints.length, 2);
  assert.throws(() => jointsBetween(next, [0, 1, 2]), /すでに/);
  const body = newItem(m, "rigidBodies", 1) as { name: string; bone: number };
  assert.ok(!m.rigidBodies.some((b) => b.name === body.name) && body.bone === m.rigidBodies[1].bone);
  assert.deepEqual(renamed(["髪1", "髪2"], { name: "", find: "髪", replace: "前髪", before: "", after: "_##" }), ["前髪1_01", "前髪2_02"]);
  assert.deepEqual(renamed(["a", "b"], { name: "裾#", find: "", replace: "", before: "", after: "" }), ["裾1", "裾2"]);
});

test("材質モーフの乗算と加算を切り替えると、何も変えない値だけが置き換わる", () => {
  const add = withOperation({ material: 1, ...neutralOffset(0), diffuse: [1, 0.5, 1, 1], edgeSize: 2 }, 1);
  assert.deepEqual(add, { material: 1, ...neutralOffset(1), diffuse: [0, 0.5, 0, 0], edgeSize: 2 });
});

test("髪のどれか1種類を選べば、毛先のボーンとジョイントまで一揃いになり、体は入らない", () => {
  const sample = readPmx(readFileSync(new URL("../../../samples/stickman/stickman.pmx", import.meta.url))), end = sample.bones.findIndex((b) => b.name === "後ろ髪5");
  const m = applyCommands(sample, [{ op: "insert", target: "bones", items: [{ name: "後ろ髪先", parent: end }] }]); // 剛体のない毛先
  const hair = m.rigidBodies.flatMap((b, i) => (b.name.startsWith("後ろ髪") ? [i] : [])), none = { bones: [], rigidBodies: [], joints: [] };
  const all = relatedRig(m, { ...none, rigidBodies: hair }), names = all.bones.map((i) => m.bones[i].name);
  assert.ok(names.length === hair.length + 1 && names.every((n) => n.startsWith("後ろ髪")), names.join());
  assert.deepEqual([...all.rigidBodies].sort((a, b) => a - b), hair);
  assert.equal(all.joints.length, hair.length); // 頭につなぐ根元のジョイントも動かす
  const sorted = (rig: typeof all) => [rig.bones, rig.rigidBodies, rig.joints].map((x) => [...x].sort((a, b) => a - b));
  assert.deepEqual(sorted(relatedRig(m, { ...none, bones: all.bones })), sorted(all));
  assert.deepEqual(sorted(relatedRig(m, { ...none, joints: all.joints })), sorted(all));

  // 複製したものは、複製どうしでつながり、選んでいない頭には元と同じようにつながる
  const next = applyCommands(m, duplicateRig(m, all)), copy = { bones: next.bones.slice(m.bones.length), rigidBodies: next.rigidBodies.slice(m.rigidBodies.length), joints: next.joints.slice(m.joints.length) };
  assert.deepEqual(Object.values(copy).map((x) => x.length), [all.bones.length, hair.length, hair.length]);
  assert.ok(copy.rigidBodies.every((b) => next.bones[b.bone].name === `${m.bones[m.rigidBodies.find((x) => `${x.name}+` === b.name)!.bone].name}+`));
  assert.equal(copy.joints.filter((j) => j.bodyA < m.rigidBodies.length).length, 1);
  assert.ok(copy.joints.every((j) => j.bodyB >= m.rigidBodies.length));
  assert.equal(copy.bones.filter((b) => b.parent < m.bones.length).length, 1);
  assert.deepEqual(validateModel(next).filter((i) => i.severity === "error"), []);
});
