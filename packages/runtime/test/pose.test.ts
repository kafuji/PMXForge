import assert from "node:assert/strict";
import { test } from "node:test";
import { BoneFlag, itemDefaults } from "@pmxforge/core";
import type { PmxBone, PmxModel, Vec3 } from "@pmxforge/core";
import { makeModel } from "../../core/test/fixture.ts";
import { ModelRuntime } from "../src/index.ts";

const { InheritRotation, InheritTranslation, LocalInherit, Ik, AfterPhysics } = BoneFlag;
const bone = (name: string, parent: number, position: Vec3, extra: Partial<PmxBone> = {}): PmxBone =>
  ({ ...itemDefaults.bones, name, parent, position, ...extra, flags: itemDefaults.bones.flags | (extra.flags ?? 0) });
const withBones = (bones: PmxBone[]): PmxModel => ({ ...makeModel(), bones, morphs: [], rigidBodies: [], joints: [] });
const at = (r: ModelRuntime, b: number) => [...r.boneWorldMatrices.subarray(b * 16 + 12, b * 16 + 15)];
const near = (actual: number[], expected: number[], tolerance = 1e-4) =>
  actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) <= tolerance, `${actual} ≠ ${expected}`));
const turnZ = (r: ModelRuntime, b: number, angle: number) => r.poseRotations.set([0, 0, Math.sin(angle / 2), Math.cos(angle / 2)], b * 4);
/** ワールド行列のZ回転 */
const angleZ = (r: ModelRuntime, b: number) => Math.atan2(r.boneWorldMatrices[b * 16 + 1], r.boneWorldMatrices[b * 16]);

const leg = (extra: Partial<PmxBone> = {}) => withBones([
  bone("足", -1, [0, 10, 0]),
  bone("ひざ", 0, [0, 5, -0.1]),
  bone("足首", 1, [0, 0, 0]),
  bone("足IK", -1, [0, 0, 0], {
    flags: Ik,
    ik: { target: 2, loopCount: 40, limitAngle: 2, links: [{ bone: 1, limit: { min: [-Math.PI, 0, 0], max: [-0.01, 0, 0] } }, { bone: 0, limit: null }] },
    ...extra,
  }),
]);

test("IK: 足首が目標に届き、膝は決められた軸と向きだけに曲がる", () => {
  const r = new ModelRuntime(leg());
  for (const goal of [[0, 3, 0], [2, 2, -3], [-1, 3, 4]]) {
    r.poseTranslations.set(goal, 9);
    r.evaluate(0);
    near(at(r, 2), goal, 0.02);
    // 膝の、足に対する回転
    const [a, b] = [0, 1].map((i) => r.boneWorldMatrices.subarray(i * 16, i * 16 + 11));
    const dot = (i: number, j: number) => a[i * 4] * b[j * 4] + a[i * 4 + 1] * b[j * 4 + 1] + a[i * 4 + 2] * b[j * 4 + 2];
    assert.ok(Math.abs(dot(0, 0) - 1) < 1e-5, "X軸以外に曲がった");
    assert.ok(Math.atan2(dot(2, 1), dot(1, 1)) < 0, "膝が逆に曲がった");
  }
  r.ikEnabled[3] = 0;
  r.evaluate(0);
  near(at(r, 2), [0, 0, 0]);
});

test("IKの結果が付与に伝わる", () => {
  const model = leg();
  const r = new ModelRuntime(withBones([...model.bones, bone("足D", -1, [0, 10, 0], { layer: 1, flags: InheritRotation, inherit: { parent: 0, ratio: 1 } })]));
  r.poseTranslations.set([3, 3, 0], 9);
  r.evaluate(0);
  near([...r.boneWorldMatrices.subarray(64, 75)], [...r.boneWorldMatrices.subarray(0, 11)]);
  assert.ok(Math.abs(r.boneWorldMatrices[1]) > 0.05);
});

test("付与: 割合、負の割合、多重、移動、ローカル", () => {
  const r = new ModelRuntime(withBones([
    bone("親", -1, [0, 0, 0]),
    bone("元", 0, [0, 0, 0]),
    bone("半分", -1, [0, 0, 0], { flags: InheritRotation | InheritTranslation, inherit: { parent: 1, ratio: 0.5 } }),
    bone("逆", -1, [0, 0, 0], { flags: InheritRotation, inherit: { parent: 1, ratio: -1 } }),
    bone("多重", -1, [0, 0, 0], { flags: InheritRotation, inherit: { parent: 2, ratio: 0.5 } }),
    bone("ローカル", -1, [0, 0, 0], { flags: InheritRotation | LocalInherit, inherit: { parent: 1, ratio: 1 } }),
  ]));
  turnZ(r, 0, 0.3);
  turnZ(r, 1, 0.8);
  r.poseTranslations.set([2, 0, 0], 3);
  r.evaluate(0);
  near([2, 3, 4, 5].map((b) => angleZ(r, b)), [0.4, -0.8, 0.2, 1.1]);
  near(at(r, 2), [1, 0, 0]);
});

test("子が親より前に並んでいても、同じフレームで追従する", () => {
  const r = new ModelRuntime(withBones([bone("子", 1, [0, 1, 0]), bone("親", -1, [0, 0, 0], { flags: AfterPhysics })]));
  turnZ(r, 1, Math.PI / 2);
  r.evaluate(0);
  near(at(r, 0), [-1, 0, 0]);
});

test("モーフ: 外すと元の値に完全に戻り、変化がなければ何もしない", () => {
  const model = makeModel(), r = new ModelRuntime(model);
  const set = (name: string, w: number) => { r.morphWeights[model.morphs.findIndex((m) => m.name === name)] = w; };
  set("まばたき", 0.3); set("笑い", 0.7); set("UV", 0.123); set("照れ", 1); // 笑い = まばたき×1 + ボーン×0.5
  r.evaluate(0);
  const offsets = model.morphs[0].offsets as { values: Float32Array };
  assert.ok(Math.abs(r.morphedPositions[15] - (model.vertices.positions[15] + offsets.values[3])) < 1e-6);
  near(at(r, 2), [0, 0.35, 0]);
  const versions = [r.positionsVersion, r.uvsVersion, r.materialsVersion];
  r.evaluate(0);
  assert.deepEqual([r.positionsVersion, r.uvsVersion, r.materialsVersion], versions);
  r.morphWeights.fill(0);
  r.evaluate(0);
  assert.deepEqual(r.morphedPositions, model.vertices.positions);
  assert.deepEqual(r.morphedUvs, model.vertices.uvs);
  assert.deepEqual(r.materials[1].diffuse, model.materials[1].diffuse);
});

test("材質モーフ: 乗算と加算", () => {
  const base = makeModel(), one = [1, 1, 1, 1] as const, zero = [0, 0, 0, 0] as const;
  const offset = (operation: number, diffuse: readonly [number, number, number, number]) => ({
    material: operation ? -1 : 0, operation, diffuse, specular: [operation ? 0 : 1, 1, 1] as const, specularPower: 1, ambient: [1, 1, 1] as const,
    edgeColor: one, edgeSize: 1, textureTint: operation ? zero : [0.5, 1, 1, 1] as const, sphereTint: operation ? one : one, toonTint: one,
  });
  const model: PmxModel = { ...base, morphs: [{ name: "m", nameEn: "", panel: 4, type: 8, offsets: [offset(0, [0, 1, 1, 1]), offset(1, [0.2, 0, 0, 0])] }] };
  const r = new ModelRuntime(model);
  r.morphWeights[0] = 0.5;
  r.evaluate(0);
  near([r.materials[0].diffuse[0], r.materials[1].diffuse[0]], [base.materials[0].diffuse[0] * 0.5 + 0.1, base.materials[1].diffuse[0] + 0.1]);
  near([r.materials[0].textureTint[0], r.materials[0].textureAdd[0], r.materials[0].sphereAdd[0]], [0.75, 0, 0.5]);
});

test("updateModel: 姿勢を名前で引き継ぎ、材質だけの変更では形に触らない", () => {
  const model = makeModel(), r = new ModelRuntime(model);
  turnZ(r, 1, 0.5);
  r.morphWeights[0] = 1;
  r.evaluate(0);
  const { morphedPositions, positionsVersion, skinMatrices } = r;
  const materials = model.materials.with(1, { ...model.materials[1], edgeSize: 3 });
  r.updateModel({ ...model, materials });
  assert.equal(r.materials[1].edgeSize, 3);
  assert.equal(r.morphedPositions, morphedPositions);
  assert.equal(r.positionsVersion, positionsVersion);
  assert.equal(r.skinMatrices, skinMatrices);

  r.updateModel({ ...model, bones: [bone("追加", -1, [0, 0, 0]), ...model.bones.map((b) => ({ ...b, parent: b.parent + 1, inherit: null, ik: null }))] });
  near([angleZ(r, 2)], [0.5]);
  r.updateModel(model);
  r.updateModel({ ...model, bones: model.bones.with(1, { ...model.bones[1], name: "改名" }) });
  near([...r.poseRotations.subarray(4, 8)], [0, 0, Math.sin(0.25), Math.cos(0.25)]);
});

test("壊れたデータでも止まらない", () => {
  const nan = NaN, base = makeModel(), body = itemDefaults.rigidBodies;
  const r = new ModelRuntime({
    ...base,
    bones: [
      bone("a", 1, [0, 0, 0]), bone("a", 0, [0, 1, 0]), bone("自分が親", 2, [nan, 0, 0]), bone("範囲外", 99, [0, 0, 0]),
      bone("付与", 0, [0, 0, 0], { flags: InheritRotation, inherit: { parent: 5, ratio: nan } }),
      bone("付与2", 0, [0, 0, 0], { flags: InheritRotation, inherit: { parent: 4, ratio: 2 } }),
      bone("IK", 0, [1, 1, 1], { flags: Ik, ik: { target: 77, loopCount: 1e9, limitAngle: nan, links: [{ bone: 50, limit: null }] } }),
      bone("IK2", 0, [1, 1, 1], { flags: Ik, ik: { target: 1, loopCount: 1e9, limitAngle: 1, links: [{ bone: 0, limit: null }, { bone: -1, limit: null }, { bone: 7, limit: null }] } }),
    ],
    morphs: [
      { name: "g1", nameEn: "", panel: 4, type: 0, offsets: [{ morph: 1, weight: 1 }, { morph: 1, weight: 1 }, { morph: 40, weight: 1 }] },
      { name: "g2", nameEn: "", panel: 4, type: 0, offsets: [{ morph: 0, weight: 1 }, { morph: 2, weight: 1 }] },
      { name: "v", nameEn: "", panel: 4, type: 1, offsets: { indices: Int32Array.from([0, 9999, -1]), values: new Float32Array(9).fill(1) } },
      { name: "b", nameEn: "", panel: 4, type: 2, offsets: [{ bone: 99, translation: [0, 0, 0], rotation: [0, 0, 0, 0] }] },
    ],
    rigidBodies: [{ ...body, name: "x", bone: 99, rotation: [nan, 0, 0] }],
  });
  r.morphWeights.fill(1);
  r.poseRotations.set([0, 0, 0, 0, nan, 0, 0, 1]);
  r.evaluate(1 / 60);
  for (const matrix of [r.boneWorldMatrices, r.skinMatrices, r.bodyMatrices]) assert.ok(matrix.every(Number.isFinite));
  assert.equal(r.morphedPositions[0], base.vertices.positions[0] + 4);
});
