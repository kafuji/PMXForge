import assert from "node:assert/strict";
import { test } from "node:test";
import { applyCommands, jointsBetween, physicsForBones, validateModel } from "@pmxforge/core";
import { makeModel } from "../../core/test/fixture.ts";
import { connectedBodies, gradientCommands, neutralOffset, newItem, renamed, withOperation } from "../src/tools.ts";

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
