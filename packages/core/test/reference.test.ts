import assert from "node:assert/strict";
import { test } from "node:test";
import { applyCommands, builtinPlugin, cloneModel, comparePose, readPlugin, replaceWith, runTool } from "../src/index.ts";
import type { PmxModel, Vec3 } from "../src/index.ts";
import { makeModel } from "./fixture.ts";

const base = makeModel();
const withBones = (bones: Readonly<Record<string, Vec3>>): PmxModel => applyCommands(base, [{ op: "insert", target: "bones", items: Object.entries(bones).map(([name, position]) => ({ name, position })) }]);
const near = (a: number | null | undefined, b: number) => assert.ok(a != null && Math.abs(a - b) < 1e-4, `${a} ≠ ${b}`);

test("腕の角度と骨の長さを、左右とも同じ向きで比べる", () => {
  const model = withBones({ 左腕: [1, 10, 0], 左ひじ: [2, 9, 0], 右腕: [-1, 10, 0], 右ひじ: [-2, 9, 0], 首: [0, 12, 0] });
  const reference = withBones({ 左腕: [1, 10, 0], 左ひじ: [3, 10, 0], 右腕: [-1, 10, 0], 右ひじ: [-1, 10, -2] });
  const { angles, lengths } = comparePose(model, reference), [left, right] = ["左腕", "右腕"].map((name) => angles.find((x) => x.name === name)!);
  near(left.model!.down, 45); near(right.model!.down, 45); near(left.reference!.down, 0); near(left.between, 45); near(right.reference!.front, 90);
  assert.deepEqual(angles.map((x) => x.name), ["左腕", "右腕"]);
  near(lengths.find((x) => x.name === "左の上腕")!.ratio, Math.SQRT1_2);
  // 片方にしかないものは、比を出さない
  assert.equal(lengths.find((x) => x.name.startsWith("胴"))!.ratio, null);
});

async function copy(id: string, model: PmxModel, reference: PmxModel | null, selection: readonly number[], params = {}) {
  const run = await runTool(builtinPlugin.tools.find((t) => t.id === id)!, cloneModel(model), selection, params, reference);
  const change = replaceWith(model, run.draft, run.materials);
  return { model: change ? applyCommands(model, [change]) : model, notes: run.notes.map((n) => n.text).join("\n") };
}
const edited = applyCommands(base, [
  { op: "update", target: "materials", where: { all: true }, changes: [{ path: "diffuse", value: [0.5, 0.25, 0, 0.5] }, { path: "edgeSize", value: 2 }, { path: "texture", value: 2 }] },
  { op: "update", target: "materials", where: { names: ["服"] }, changes: [{ path: "name", value: "布" }, { path: "toon", value: 4 }] },
]);

test("お手本の材質の値を、選んだ項目だけ写す", async () => {
  const byName = await copy("copy-materials", base, edited, [0, 1, 2]), [skin, hair, cloth] = byName.model.materials;
  assert.deepEqual([skin.diffuse, skin.edgeSize, skin.texture], [[0.5, 0.25, 0, 1], 2, 0]);
  assert.equal(hair.toon, 1);
  assert.equal(cloth, base.materials[2]);
  assert.match(byName.notes, /同じ名前がない.*「服」/);
  assert.match(byName.notes, /画像なので、写さない: 「髪」/);
  const one = await copy("copy-materials", base, edited, [0, 2], { from: 2, fields: ["alpha", "toon"] });
  assert.deepEqual(one.model.materials.map((m) => [m.diffuse[3], m.toon, m.edgeSize]), [[0.5, 4, 1], [1, 1, 1], [0.5, 4, 1]]);
});

test("剛体とジョイントは、位置とつながりを変えずに写す", async () => {
  const other = applyCommands(base, [
    { op: "update", target: "rigidBodies", where: { all: true }, changes: [{ path: "mass", value: 7 }, { path: "position", value: [9, 9, 9] }] },
    { op: "update", target: "joints", where: { all: true }, changes: [{ path: "angularSpring", value: [5, 6, 7] }, { path: "position", value: [9, 9, 9] }] },
  ]);
  const body = (await copy("copy-bodies", base, other, [0])).model.rigidBodies, joint = (await copy("copy-joints", base, other, [0])).model.joints;
  assert.deepEqual([body[0].mass, body[0].position, body[1]], [7, base.rigidBodies[0].position, base.rigidBodies[1]]);
  assert.deepEqual([joint[0].angularSpring, joint[0].position], [[5, 6, 7], base.joints[0].position]);
});

test("お手本が要る道具は、開いていなければ動かず、要らない道具には渡さない", async () => {
  await assert.rejects(copy("copy-bodies", base, null, [0]), /お手本モデルを開いて/);
  let seen: unknown;
  const tool = (reference?: boolean) => readPlugin({ api: 1, id: "p", name: "p", tools: [{ id: "a", label: "A", reference, params: { x: { kind: "item", target: "bones", from: "reference", label: "X" } }, run(c: { reference: unknown }) { seen = c.reference; } }] }).tools[0];
  await runTool(tool(true), cloneModel(base), [], {}, edited);
  assert.equal(seen, edited);
  await runTool(tool(), cloneModel(base), [], {}, edited);
  assert.equal(seen, null);
});
