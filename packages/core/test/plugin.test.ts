import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { applyCommands, builtinPlugin, cloneModel, fillParams, pluginInfo, readPlugin, readPluginInfo, readPmx, replaceWith, runTool, validateModel, weightsOf, writePmx } from "../src/index.ts";
import type { PmxModel } from "../src/index.ts";
import { makeModel } from "./fixture.ts";

const sample = readPmx(new Uint8Array(readFileSync(new URL("../../../samples/teruteru/teruteru.pmx", import.meta.url))));
/** 本物と同じ道を通す: 写しに対して動かし、確かめてから1つのコマンドにする */
async function use(model: PmxModel, id: string, params: Record<string, unknown> = {}, selection: readonly number[] = []) {
  const run = await runTool(builtinPlugin.tools.find((t) => t.id === id)!, cloneModel(model), selection, params);
  const change = replaceWith(model, run.draft, run.materials), next = change ? applyCommands(model, [change]) : model;
  assert.deepEqual(readPmx(writePmx(next)).bones, next.bones);
  return { ...run, model: next, text: run.notes.map((n) => n.text).join("\n") };
}
const bone = (m: PmxModel, name: string) => m.bones[m.bones.findIndex((b) => b.name === name)];
const parentName = (m: PmxModel, name: string) => m.bones[bone(m, name).parent]?.name;
const errors = (m: PmxModel) => validateModel(m).filter((x) => x.severity === "error");

/** 腕とひじと手首を足し、頂点を腕に沿って並べたモデル */
function withArms(): PmxModel {
  const m = applyCommands(sample, [{ op: "insert", target: "bones", items: [
    { name: "左肩", parent: 2, position: [0.2, 5.5, 0] }, { name: "左腕", parent: 48, position: [1, 5.5, 0], tailBone: 50 },
    { name: "左ひじ", parent: 49, position: [3, 5.5, 0], tailBone: 51 }, { name: "左手首", parent: 50, position: [5, 5.5, 0] },
  ] }]);
  const v = m.vertices, positions = v.positions.slice(), boneIndices = v.boneIndices.slice(), boneWeights = v.boneWeights.slice(), weightTypes = v.weightTypes.slice();
  for (let i = 0; i <= 8; i++) {
    positions.set([1 + i / 4, 5.5, 0], i * 3);
    weightTypes[i] = 0; boneIndices.set([49, -1, -1, -1], i * 4); boneWeights.set([1, 0, 0, 0], i * 4);
  }
  return { ...m, vertices: { ...v, positions, boneIndices, boneWeights, weightTypes } };
}

test("プラグインの形を確かめ、処理を除いた説明にする", () => {
  const plugin = { api: 1, id: "my-tools", name: "私の道具", tools: [{ id: "a", label: "A", target: "bones", params: { n: { kind: "number", label: "数", default: 1, max: 3 } }, run() {} }] };
  const info = pluginInfo(readPlugin(plugin));
  assert.deepEqual(JSON.parse(JSON.stringify(readPluginInfo(info))), JSON.parse(JSON.stringify(info)));
  assert.equal(readPlugin(builtinPlugin).tools.length, builtinPlugin.tools.length);
  assert.throws(() => readPlugin({ ...plugin, api: 2 }), /新しい版/);
  assert.throws(() => readPlugin({ ...plugin, tools: [{ ...plugin.tools[0], params: { n: { kind: "number", label: "数", default: 9, max: 3 } } }] }), /3以下/);
  assert.throws(() => fillParams(info.tools[0], { n: 4 }), /数.*3以下/);
  assert.throws(() => fillParams(info.tools[0], { x: 1 }), /使える設定: n/);
});

test("標準ボーンの名前、親、捩りの軸を直し、正しいモデルは変えない", async () => {
  const good = await use(sample, "check-bones");
  assert.equal(good.model.bones, sample.bones);
  let m = applyCommands(withArms(), [
    { op: "insert", target: "bones", at: 50, items: [{ name: "左腕捩", parent: 49, position: [2, 5.5, 0], fixedAxis: [0, 1, 0] }] },
    { op: "update", target: "bones", where: { names: ["首"] }, changes: [{ path: "parent", value: 0 }] },
    { op: "update", target: "bones", where: { names: ["左ひざ"] }, changes: [{ path: "name", value: "膝.L" }] },
  ]);
  const fixed = await use(m, "check-bones");
  m = fixed.model;
  assert.equal(parentName(m, "首"), "上半身");
  assert.equal(parentName(m, "左ひざ"), "左足");
  assert.equal(parentName(m, "左ひじ"), "左腕捩");
  assert.deepEqual(bone(m, "左腕捩").fixedAxis, [1, 0, 0]);
  const only = await use(fixed.model, "check-bones");
  assert.equal(only.model.bones, m.bones);
});

test("足りない準標準ボーンだけを加え、ウェイトを連続して付け替える", async () => {
  const before = withArms(), all = builtinPlugin.tools.find((t) => t.id === "add-bones")!.params!.bones;
  assert.ok(all.kind === "choices");
  const { model: m, text } = await use(before, "add-bones", { bones: all.options.map((o) => o.value) });
  assert.match(text, /「全ての親」はすでにあります/);
  assert.deepEqual(errors(m), []);
  assert.deepEqual(["上半身", "下半身", "首", "左肩", "左腕", "左ひじ", "左足", "左足D", "左ひざD", "左足先EX", "左足ＩＫ"].map((x) => parentName(m, x)),
    ["腰", "腰", "上半身2", "左肩P", "左肩C", "左腕捩", "腰キャンセル左", "腰キャンセル左", "左足D", "左足首D", "左足IK親"]);
  assert.ok(m.bones.every((b, i) => b.parent < i || b.layer > m.bones[b.parent].layer), "親が先に変形する");
  assert.ok(m.bones.every((b) => !b.inherit || m.bones.indexOf(b) > b.inherit.parent));
  // 面と頂点の位置は変えない
  assert.equal(m.vertices.positions, before.vertices.positions);
  assert.equal(m.indices, before.indices);
  // 腕の頂点のねじれは、付け根の0からひじの1まで、まっすぐ増える
  const ratio = (i: number) => weightsOf(m.vertices, i).reduce((n, [b, w]) => n + w * (m.bones[b].name === "左腕捩" ? 1 : m.bones[b].inherit?.ratio ?? 0), 0);
  for (let i = 0; i <= 8; i++) assert.ok(Math.abs(ratio(i) - i / 8) < 1e-6);
  for (let i = 0; i < m.vertices.count; i++) assert.ok(Math.abs(weightsOf(m.vertices, i).reduce((n, [, w]) => n + w, 0) - 1) < 1e-4);
  assert.ok(!m.vertices.boneIndices.includes(m.bones.findIndex((b) => b.name === "左足")));
  // もう一度動かしても増えない
  assert.equal((await use(m, "add-bones", { bones: all.options.map((o) => o.value) })).model.bones, m.bones);
});

test("調整用の親は、選んだボーンのすぐ上に入る", async () => {
  const { model: m } = await use(sample, "add-bones", { bones: [], adjust: true }, [3, 4]);
  assert.deepEqual(["首調整", "首", "頭調整", "頭"].map((x) => parentName(m, x)), ["上半身", "首調整", "首", "頭調整"]);
  assert.deepEqual(bone(m, "頭調整").position, bone(m, "頭").position);
});

test("スカートを輪につなぎ、裏ジョイントと強さの変化を付ける", async () => {
  const skirt = sample.bones.flatMap((b, i) => (b.name.startsWith("スカート") ? [i] : []));
  const bare = applyCommands(sample, [{ op: "remove", target: "rigidBodies", where: { match: "^スカート" } }]);
  const { model: m, text } = await use(bare, "add-sway", { cross: "ring", shape: "box", reverse: true, angleRoot: 5, angleTip: 20, massTip: 0.4 }, skirt);
  assert.match(text, /剛体25個と、ジョイント64個（縦24、横24、裏16）/);
  assert.deepEqual(errors(m), []);
  const added = m.rigidBodies.slice(bare.rigidBodies.length), degrees = (name: string) => Math.round(m.joints.find((j) => j.name === name)!.angularMax[0] * 180 / Math.PI);
  assert.deepEqual(["スカート前1", "スカート前2", "スカート前3"].map(degrees), [5, 13, 20]);
  assert.ok(Math.abs(added.find((b) => b.name === "スカート左3")!.mass - 0.4) < 1e-6);
  // 横は、必ず隣の列の同じ段とつながる
  for (const j of m.joints.filter((x) => x.name.startsWith("横_"))) {
    const [a, b] = [m.rigidBodies[j.bodyA], m.rigidBodies[j.bodyB]];
    assert.equal(a.name.at(-1), b.name.at(-1));
    assert.ok(Math.hypot(...[0, 1, 2].map((k) => a.position[k] - b.position[k])) < 2.2, `${a.name} と ${b.name}`);
  }
  // 箱のZ軸（面の向き）は、前のスカートなら前後を向く
  const front = added.find((b) => b.name === "スカート前2")!, [x, y] = front.rotation;
  assert.ok(Math.abs(Math.cos(x) * Math.cos(y)) > 0.8);
});

test("モーフの左右を足すと元に戻り、表示枠でも隣に並ぶ", async () => {
  const { model: m } = await use(sample, "split-morphs", { blend: 0.5 }, [0, 3]);
  assert.deepEqual(m.morphs.slice(0, 4).map((x) => x.name), ["まばたき", "まばたき左", "まばたき右", "笑い"]);
  assert.deepEqual(m.displayFrames[1].items.slice(0, 3).map((x) => x.index), [0, 1, 2]);
  const sum = new Map<number, number>(), read = (k: number) => m.morphs[k].offsets as { indices: Int32Array; values: Float32Array };
  for (const k of [1, 2]) read(k).indices.forEach((v, i) => sum.set(v, (sum.get(v) ?? 0) + read(k).values[i * 3 + 1]));
  read(0).indices.forEach((v, i) => assert.ok(Math.abs(sum.get(v)! - read(0).values[i * 3 + 1]) < 1e-5));
});

test("表示枠の漏れを仲間の枠に入れ、表情を並べ替える", async () => {
  const broken = applyCommands(sample, [
    { op: "remove", target: "displayFrames", where: { names: ["足"] } },
    { op: "update", target: "displayFrames", where: { names: ["表情"] }, changes: [{ path: "items", value: [{ kind: "morph", index: 3 }, { kind: "morph", index: 2 }, { kind: "morph", index: 0 }, { kind: "morph", index: 0 }] }] },
    { op: "insert", target: "bones", items: [{ name: "左髪6", parent: 18 }] },
  ]);
  const { model: m } = await use(broken, "tidy-frames");
  assert.deepEqual(m.displayFrames[1].items.map((x) => x.index), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(m.displayFrames.find((f) => f.name === "足")!.items.map((x) => m.bones[x.index].name), ["左足", "左ひざ", "左足首", "右足", "右ひざ", "右足首"]);
  assert.ok(m.displayFrames.find((f) => f.name === "髪")!.items.some((x) => x.index === 48));
  assert.equal(validateModel(m).filter((x) => /表示枠/.test(x.message)).length, 0);
  assert.equal((await use(makeModel(), "tidy-frames", { list: true })).model.morphs[1].name, "笑い");
});
