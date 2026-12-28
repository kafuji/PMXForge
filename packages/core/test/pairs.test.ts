import assert from "node:assert/strict";
import { test } from "node:test";
import { applyCommands, builtinPlugin, cloneModel, defaultParams, itemDefaults, pairRows, pairTables, readPlugin, replaceWith, runTool } from "../src/index.ts";
import type { PmxJoint, PmxModel, PmxRigidBody, Vec3 } from "../src/index.ts";
import { closeEnough, closeness, meaningOf, stemOf } from "../src/names.ts";
import { swayGroups } from "../src/sway-groups.ts";
import { makeModel } from "./fixture.ts";

const base = makeModel(), materials = (...names: string[]): PmxModel => ({ ...base, materials: names.map((name) => ({ ...itemDefaults.materials, name })) });
const matched = (here: PmxModel, there: PmxModel) => pairRows({ target: "materials" }, here, there, here.materials.map((_, i) => i)).map((r) => [r.fromName, r.how]);

test("材質は、同じ名前、書き方の違い、意味の順に組にする", () => {
  assert.deepEqual(matched(materials("服", "ＳＫＩＮ", "Hair_Front", "白目", "髪リボン", "謎"), materials("肌", "前髪", "後髪", "目", "EyeWhite", "服", "ribbon", "skin")),
    [["服", "same"], ["skin", "same"], ["前髪", "guess"], ["EyeWhite", "guess"], ["ribbon", "guess"], [null, "none"]]);
  // 同じ名前が続くときは、順番どおり
  assert.deepEqual(pairRows({ target: "materials" }, materials("a", "a", "a"), materials("a", "a"), [0, 1, 2]).map((r) => r.from), [0, 1, 1]);
});

test("別の単語の一部や、違う役割は、同じとみなさない", () => {
  assert.equal(meaningOf("year").all.size, 0);
  assert.deepEqual([...meaningOf("靴下").all], ["靴下"]);
  assert.ok(closeness(meaningOf("前髪"), meaningOf("後ろ髪")) < closeEnough);
  assert.deepEqual(["左前髪_01", "J_Hair_L_002", "スカート左前1", "裏_横髪2"].map(stemOf), ["前髪", "hair", "スカート", "横髪"]);
});

/** 頭から下がる束。質量は根元から先へ masses のとおり */
function strands(prefix: string, xs: readonly number[], masses: readonly number[], extra: Partial<PmxJoint> = {}): PmxModel {
  const bodies: PmxRigidBody[] = [{ ...itemDefaults.rigidBodies, name: "頭", bone: 2, mode: 0 }], joints: PmxJoint[] = [];
  for (const x of xs) masses.forEach((mass, k) => {
    const position: Vec3 = [x, 10 - k, 0], at = bodies.length;
    bodies.push({ ...itemDefaults.rigidBodies, name: `${prefix}${x > 0 ? "左" : "右"}${k + 1}`, bone: 2, mode: 1, mass: mass + (x > 0 ? 0 : 100), position });
    joints.push({ ...itemDefaults.joints, name: `${prefix}${k}`, bodyA: k === 0 ? 0 : at - 1, bodyB: at, position: [x, 10.5 - k, 0], angularMax: [mass / 10, 0, 0], ...extra });
  });
  return { ...base, rigidBodies: bodies, joints };
}
async function sway(model: PmxModel, reference: PmxModel, selection: readonly number[] = [], params = {}) {
  const run = await runTool(builtinPlugin.tools.find((t) => t.id === "copy-sway")!, cloneModel(model), selection, params, reference), change = replaceWith(model, run.draft, run.materials);
  return { model: change ? applyCommands(model, [change]) : model, notes: run.notes.map((n) => n.text).join("\n") };
}

test("節の数と名前が違う揺れものへ、根元から先までの同じ所の値を、同じ側から写す", async () => {
  const model = strands("髪", [2, -2], [9, 9, 9]), reference = strands("Bang", [1, -1], [1, 2, 3, 4, 5]);
  assert.deepEqual(swayGroups(model).map((g) => [g.region, g.strands.length, g.strands[0].depth]), [["頭", 2, 2]]);
  const { model: after, notes } = await sway(model, reference);
  assert.deepEqual(after.rigidBodies.map((b) => b.mass), [1, 1, 3, 5, 101, 103, 105]);
  assert.deepEqual(after.joints.map((j) => Math.round(j.angularMax[0] * 10)), [1, 3, 5, 1, 3, 5]);
  assert.deepEqual(after.rigidBodies[2].position, model.rigidBodies[2].position);
  assert.match(notes, /推定.*節の数が違う/);
  // 間の値は補う。端数は付けない
  assert.deepEqual((await sway(strands("髪", [2], [9, 9, 9, 9]), strands("髪", [2], [1, 2]))).model.rigidBodies.slice(1).map((b) => Number(b.mass.toFixed(4))), [1, 1.3333, 1.6667, 2]);
});

test("選んだ束だけに写し、指定した対応を優先する", async () => {
  const model = strands("髪", [2, -2], [9, 9]), reference = strands("髪", [2, -2], [1, 2]);
  assert.deepEqual((await sway(model, reference, [2])).model.rigidBodies.map((b) => b.mass), [1, 1, 2, 109, 109]);
  assert.equal((await sway(model, reference, [], { pairs: [{ index: 4, from: -1 }] })).model, model);
  await assert.rejects(sway(model, reference, [], { pairs: [{ index: 1, from: 0 }] }), /揺れものではありません/);
  await assert.rejects(sway(model, reference, [], { pairs: [{ index: 1, from: 99 }] }), /お手本に剛体 99 はありません/);
});

test("お手本にない横のつなぎや裏ジョイントは変えず、軸の向きの違いを知らせる", async () => {
  const model = strands("髪", [2], [9, 9]), reversed = { ...model, joints: [...model.joints, { ...model.joints[1], name: "裏", bodyA: 2, bodyB: 1 }] };
  const kept = await sway(reversed, strands("髪", [2], [1, 2]));
  assert.equal(kept.model.joints[2], reversed.joints[2]);
  assert.match(kept.notes, /ジョイント1個は変えない/);
  assert.match((await sway(model, strands("髪", [2], [1, 2], { rotation: [0, 0, Math.PI / 2] }))).notes, /軸の向き/);
});

test("対応表はプラグインでも使え、書かなかった行も埋まる", async () => {
  let seen: unknown;
  const write = (extra: object) => readPlugin({ api: 1, id: "p", name: "p", tools: [{ id: "a", label: "A", target: "materials", reference: true, params: { x: { kind: "pairs", target: "materials", label: "X" } }, run(c: { params: { x: unknown } }) { seen = c.params.x; }, ...extra }] }).tools[0];
  const tool = write({});
  assert.deepEqual(defaultParams(tool), { x: [] });
  await runTool(tool, cloneModel(materials("肌", "謎")), [0, 1], { x: [{ index: 1, from: 0 }] }, materials("skin"));
  assert.deepEqual((seen as { from: number; how: string }[]).map((r) => [r.from, r.how]), [[0, "guess"], [0, "chosen"]]);
  assert.throws(() => write({ reference: false }), /reference/);
});

test("対象にない要素を指定した対応表は、断る", () => {
  const tool = builtinPlugin.tools.find((t) => t.id === "copy-materials")!, here = materials("肌", "髪");
  assert.throws(() => pairTables(tool, here, here, [0], { pairs: [{ index: 1, from: 0 }] }), /対象に入っていません/);
  assert.equal(pairTables(tool, here, here, [0], { from: 1 }).length, 0);
});

test("実モデルにあった紛らわしい名前", () => {
  const like = (a: string, b: string) => closeness(meaningOf(a), meaningOf(b)) >= closeEnough;
  for (const [a, b] of [["髪 後ろ", "hair_back"], ["前髮", "hair_front0"], ["eyes_0white", "白目"], ["胸 mune", "breast_wj"], ["髪リボン", "ribon"]]) assert.ok(like(a, b), `${a} ${b}`);
  for (const [a, b] of [["FX/Eye/Heart", "eye"], ["髪影", "髪"], ["face/tongue", "face"], ["髪 後ろ", "前髪"], ["乳首", "胸"]]) assert.ok(!like(a, b), `${a} ${b}`);
  // どの材質にも同じ英名が付いていれば、使わない
  const junk = (...names: string[]): PmxModel => ({ ...base, materials: names.map((name) => ({ ...itemDefaults.materials, name, nameEn: "mat" })) });
  assert.deepEqual(matched(junk("甲", "乙"), junk("丙")), [[null, "none"], [null, "none"]]);
});

test("お手本の範囲の外の値は、範囲に収めて写す", async () => {
  const reference = strands("髪", [2], [1, 2]), wild = { ...reference, rigidBodies: reference.rigidBodies.map((b) => ({ ...b, restitution: 6 })) };
  assert.equal((await sway(strands("髪", [2], [9, 9]), wild)).model.rigidBodies[1].restitution, 1);
});
