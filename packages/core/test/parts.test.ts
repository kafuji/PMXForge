import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { applyCommands, builtinPlugin, cloneModel, faceRanges, newProblems, readPmx, replaceWith, runTool, verticesOfMaterials, weightsOf, writePmx } from "../src/index.ts";
import type { PmxModel } from "../src/index.ts";
import { makeModel } from "./fixture.ts";

const stickman = readPmx(new Uint8Array(readFileSync(new URL("../../../samples/stickman/stickman.pmx", import.meta.url))));
const names = (list: readonly { readonly name: string }[]) => list.map((x) => x.name);
const at = (list: readonly { readonly name: string }[], name: string) => { const i = names(list).indexOf(name); assert.ok(i >= 0, `${name} がない`); return i; };
const near = (a: readonly number[], b: readonly number[]) => a.forEach((x, i) => assert.ok(Math.abs(x - b[i]) < 1e-3, `${a} と ${b}`));

async function use(id: string, chosen: readonly string[], params = {}, model: PmxModel = stickman) {
  const run = await runTool(builtinPlugin.tools.find((t) => t.id === id)!, cloneModel(model), chosen.map((n) => at(model.materials, n)), params);
  const command = replaceWith(model, run.draft, run.materials), after = command ? applyCommands(model, [command]) : model;
  assert.deepEqual(newProblems(model, after).filter((x) => x.severity !== "info"), []);
  return { model: readPmx(writePmx(after)), notes: run.notes.map((n) => n.text).join("\n"), select: run.select?.indices ?? [] };
}
const points = (m: PmxModel, name: string) => verticesOfMaterials(m, [at(m.materials, name)]).map((v) => [...m.vertices.positions.subarray(v * 3, v * 3 + 3)]);
const middle = (list: number[][]) => [0, 1, 2].map((k) => list.reduce((sum, p) => sum + p[k], 0) / list.length);

test("動かすと、部品だけが使う揺れものも付いてきて、ほかは動かない", async () => {
  const { model, notes } = await use("move-parts", ["髪"], { y: 1, turnY: 90, scale: 2, pivot: "origin" });
  assert.match(notes, /ボーン5本、剛体5個/);
  // Y軸まわりの90度では、(x, y, z) が (z, y, -x) に移る
  const want = ([x, y, z]: readonly number[]) => [z * 2, y * 2 + 1, -x * 2];
  near(middle(points(model, "髪")), want(middle(points(stickman, "髪"))));
  for (const list of ["bones", "rigidBodies"] as const) near(model[list][at(model[list], "後ろ髪3")].position, want(stickman[list][at(stickman[list], "後ろ髪3")].position));
  assert.deepEqual(model.bones[at(model.bones, "頭")], stickman.bones[at(stickman.bones, "頭")]);
  assert.deepEqual(points(model, "顔"), points(stickman, "顔"));
});

test("動かすとき、ほかの材質と共有する頂点は切り離す", async () => {
  const before = makeModel(), { model, notes } = await use("move-parts", ["髪"], { x: 5 }, before);
  assert.match(notes, /切り離す/);
  assert.deepEqual(points(model, "肌"), points(before, "肌"));
  near(middle(points(model, "髪")), middle(points(before, "髪")).map((x, k) => (k === 0 ? x + 5 : x)));
});

test("反対側へコピーすると、反対側のボーンに付き、面の表も外を向く", async () => {
  const { model, select } = await use("mirror-parts", ["左腕"], { replace: [at(stickman.materials, "右腕")] });
  assert.deepEqual(select, [at(model.materials, "右腕")]);
  assert.equal(model.bones.length, stickman.bones.length);
  near(middle(points(model, "右腕")), middle(points(stickman, "左腕")).map((x, k) => (k === 0 ? -x : x)));
  const weighted = new Set(verticesOfMaterials(model, select).flatMap((v) => weightsOf(model.vertices, v).map(([b]) => model.bones[b].name)));
  assert.ok(weighted.has("右ひじ") && ![...weighted].some((n) => n.startsWith("左")));
  // 面の向きと法線が合っている割合は、元と同じ
  const agree = (m: PmxModel, name: string) => {
    const [from, to] = faceRanges(m)[at(m.materials, name)], { positions: p, normals } = m.vertices;
    let good = 0;
    for (let i = from; i < to; i += 3) {
      const [a, b, c] = m.indices.subarray(i, i + 3), e = (v: number, k: number) => p[v * 3 + k] - p[a * 3 + k];
      const n = [0, 1, 2].map((k) => e(b, (k + 1) % 3) * e(c, (k + 2) % 3) - e(b, (k + 2) % 3) * e(c, (k + 1) % 3));
      if (n.reduce((sum, x, k) => sum + x * normals[a * 3 + k], 0) > 0) good++;
    }
    return good;
  };
  assert.equal(agree(model, "右腕"), agree(stickman, "左腕"));
});

test("反対側に相手のない揺れものは、ボーン、剛体、ジョイントごと作る", async () => {
  // 後ろ髪を片側に寄せて、左右の印のない部品にする
  const side = (await use("move-parts", ["髪"], { x: 3 })).model, { model } = await use("mirror-parts", ["髪"], {}, side);
  assert.deepEqual([model.bones.length - side.bones.length, model.rigidBodies.length - side.rigidBodies.length, model.joints.length - side.joints.length], [5, 5, 5]);
  const [a, b] = ["後ろ髪3", "右後ろ髪3"].map((n) => at(model.bones, n));
  near(model.bones[b].position, model.bones[a].position.map((x, k) => (k === 0 ? -x : x)));
  assert.equal(model.bones[model.bones[b].parent].name, "右後ろ髪2");
  const joint = model.joints.at(-1)!;
  assert.ok(model.rigidBodies[joint.bodyB].name.startsWith("右") && model.rigidBodies[joint.bodyB].bone >= side.bones.length);
});

test("複製、分割、結合で、面の数と設定が合う", async () => {
  const copied = await use("duplicate-parts", ["胴", "髪"], { flip: true });
  assert.deepEqual(copied.select.map((i) => copied.model.materials[i].name), ["胴の写し", "髪の写し"]);

  const split = await use("split-material", ["スカート"], { by: "sides" });
  assert.deepEqual(split.select.map((i) => split.model.materials[i].name), ["スカート_左", "スカート_右"]);
  assert.ok(middle(points(split.model, "スカート_左"))[0] > 0);
  assert.equal(split.select.reduce((n, i) => n + split.model.materials[i].indexCount, 0), stickman.materials[at(stickman.materials, "スカート")].indexCount);

  const pieces = await use("split-material", ["左腕"], { by: "bones", max: 3 });
  assert.equal(pieces.select.length, 3);
  assert.match(pieces.notes, /1つにまとめる/);
  // 分けたものは同じ設定なので、元の数に戻る
  const merged = await use("merge-same", [], {}, pieces.model);
  assert.equal(merged.model.materials.length, stickman.materials.length);
  assert.equal(merged.model.indices.length, stickman.indices.length);
});

test("削除して掃除すると、その部品のものだけが消える", async () => {
  const { model, notes } = await use("remove-parts", ["スカート"]);
  assert.ok(![...names(model.bones), ...names(model.rigidBodies), ...names(model.joints)].some((n) => n.startsWith("スカート")), notes);
  assert.equal(model.vertices.count, applyCommands(stickman, [{ op: "cleanup", remove: ["vertices"] }]).vertices.count - points(stickman, "スカート").length);
  assert.ok(["下半身", "左足", "後ろ髪5"].every((n) => names(model.bones).includes(n)));
  assert.deepEqual(names(model.morphs), names(stickman.morphs));
  const kept = await use("remove-parts", ["スカート"], { rig: false });
  assert.equal(kept.model.bones.length, stickman.bones.length);
});
