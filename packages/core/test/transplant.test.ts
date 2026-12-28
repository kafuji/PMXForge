import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { applyCommands, borrowImages, builtinPlugin, cloneModel, newProblems, readMesh, readPmx, replaceWith, runTool, usedVertices, weightsOf, writePmx } from "../src/index.ts";
import type { PmxModel } from "../src/index.ts";

const sample = (name: string) => readPmx(new Uint8Array(readFileSync(new URL(`../../../samples/${name}/${name}.pmx`, import.meta.url))));
const stickman = sample("stickman"), teruteru = sample("teruteru");
async function use(id: string, model: PmxModel, reference: PmxModel, params = {}) {
  const run = await runTool(builtinPlugin.tools.find((t) => t.id === id)!, cloneModel(model), [], params, reference);
  const after = applyCommands(model, [replaceWith(model, run.draft, run.materials)!]);
  return { model: readPmx(writePmx(after)), after, notes: run.notes.map((n) => n.text).join("\n") };
}
const names = (list: readonly { readonly name: string }[]) => list.map((x) => x.name);
const at = (model: PmxModel, list: readonly { readonly name: string }[], name: string) => { const i = names(list).indexOf(name); assert.ok(i >= 0, `${name} がない`); return i; };

test("頭部を挿げ替えると、首がすき間なくつながり、体は変わらない", async () => {
  const { model, after, notes } = await use("swap-head", stickman, teruteru);
  assert.match(notes, /首でつないだ/);
  assert.deepEqual(newProblems(stickman, after).filter((x) => x.severity !== "info"), []);
  // 頭のものだけが入れ替わる。リボンは、腰にも使われているので残る
  assert.deepEqual(names(model.materials), [...names(stickman.materials).filter((x) => !["頭", "髪", "顔", "頬"].includes(x)), "布", "リボン_2", "髪", "顔", "頬"]);
  assert.ok(names(model.morphs).includes(teruteru.morphs[0].name));
  const hand = at(model, model.bones, "左手首"), was = stickman.bones[at(stickman, stickman.bones, "左手首")];
  assert.deepEqual(model.bones[hand].position, was.position);

  // 首のまわりに、片側しか面のない辺がない
  const { point } = readMesh(model), sides = new Map<string, number>(), neck = model.bones[at(model, model.bones, "首")].position[1], head = model.bones[at(model, model.bones, "頭")].position[1];
  const throat = (i: number) => { const [x, y, z] = model.vertices.positions.subarray(i * 3, i * 3 + 3); return y > neck && y < head && Math.hypot(x, z) < 1; };
  for (let i = 0; i < model.indices.length; i++) {
    const a = point[model.indices[i]], b = point[model.indices[i % 3 === 2 ? i - 2 : i + 1]];
    if (a !== b && throat(a) && throat(b)) { const key = `${Math.min(a, b)},${Math.max(a, b)}`; sides.set(key, (sides.get(key) ?? 0) + 1); }
  }
  assert.ok(sides.size > 50);
  assert.deepEqual([...sides.values()].filter((n) => n < 2), []);
  // 同じ位置の頂点は、ウェイトも法線も同じなので、曲げても開かず、陰も途切れない
  const v = model.vertices, seam = point.reduce<number[]>((list, p, i) => (p !== i && throat(i) ? [...list, i] : list), []);
  assert.ok(seam.length > 10);
  for (const i of seam) assert.deepEqual(new Map(weightsOf(v, i)), new Map(weightsOf(v, point[i])));
});

test("部品を取り込むと、揺れものの仕組みとテクスチャも付いてくる", async () => {
  const skirt = at(stickman, stickman.materials, "スカート"), { model, after, notes } = await use("take-parts", teruteru, stickman, { materials: [skirt], replace: [at(teruteru, teruteru.materials, "リボン")] });
  assert.ok(!names(model.materials).includes("リボン"));
  assert.deepEqual(newProblems(teruteru, after).filter((x) => x.severity !== "info"), []);
  const material = model.materials[at(model, model.materials, "スカート")];
  assert.equal(model.textures[material.texture], stickman.textures[stickman.materials[skirt].texture]);
  assert.equal(material.indexCount, stickman.materials[skirt].indexCount);
  const added = model.rigidBodies.filter((b) => b.name.startsWith("スカート"));
  assert.ok(added.length > 0 && added.every((b) => b.bone >= 0 && model.bones[b.bone].name.startsWith("スカート")), notes);
  assert.ok(model.joints.length > teruteru.joints.length - 10 && model.joints.every((j) => j.bodyA >= 0 && j.bodyB >= 0));
  assert.equal(usedVertices(model, new Uint8Array(model.indices.length / 3).fill(1)).indexOf(0), -1);
});

test("お手本の画像は、同じ名前の別の画像があれば、番号を付けて置く", async () => {
  const theirs: Record<string, number> = { "tex\\a.png": 1, "tex\\b.png": 2, "..\\c.png": 3 }, ours: Record<string, number> = { "tex\\a.png": 9, "tex\\b.png": 2 };
  const read = (files: Record<string, number>) => async (path: string) => (path in files ? Uint8Array.of(files[path]) : null), images = borrowImages(read(theirs), read(ours));
  assert.deepEqual(await Promise.all([...Object.keys(theirs), "d.png"].map(images.place)), ["tex\\a_2.png", "tex\\b.png", "tex\\c.png", "d.png"]);
  assert.deepEqual([...images.files.keys()].sort(), ["tex\\a_2.png", "tex\\c.png"]);
  assert.deepEqual(images.missing, ["d.png"]);
});
