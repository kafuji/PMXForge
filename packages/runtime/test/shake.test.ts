import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readPmx } from "@pmxforge/core";
import { canShake, loadPhysicsEngine, ModelRuntime, runPhysicsTest, Shaker, shakeKinds, shakes } from "../src/index.ts";

const model = readPmx(new Uint8Array(readFileSync(new URL("../../../samples/teruteru/teruteru.pmx", import.meta.url))));
const bone = (name: string) => model.bones.findIndex((b) => b.name === name);
/** 動かしたときの、ボーンの位置のずれの最大 */
function reach(kind: (typeof shakeKinds)[number], name: string): [x: number, y: number, z: number] {
  const runtime = new ModelRuntime(model), shaker = new Shaker(kind), at = bone(name), most: [number, number, number] = [0, 0, 0];
  for (let t = 0; t < shaker.seconds; t += 1 / 60) {
    shaker.apply(runtime, t);
    runtime.evaluate(0);
    for (let k = 0; k < 3; k++) most[k] = Math.max(most[k], Math.abs(runtime.boneWorldMatrices[at * 16 + 12 + k] - model.bones[at].position[k]));
  }
  return most;
}

test("揺らす動き: 急に飛ばず、終わると元の姿勢に戻る", () => {
  for (const kind of shakeKinds) {
    const runtime = new ModelRuntime(model), shaker = new Shaker(kind);
    // モーションなどで決まっていた姿勢の上に重ねる
    runtime.poseTranslations[bone("センター") * 3] = 0.5;
    const rest = [runtime.poseTranslations.slice(), runtime.poseRotations.slice(), runtime.ikEnabled.slice()];
    let before = rest[1];
    for (let t = 0; t < shaker.seconds; t += 1 / 120) {
      shaker.apply(runtime, t);
      const now = runtime.poseRotations.slice();
      // 四元数は、符号が逆でも同じ向き
      assert.ok(Array.from({ length: now.length / 4 }, (_, b) => Math.abs([0, 1, 2, 3].reduce((sum, k) => sum + now[b * 4 + k] * before[b * 4 + k], 0))).every((same) => same > 0.995), `${kind} ${t}`);
      before = now;
    }
    shaker.apply(runtime, shaker.seconds);
    assert.deepEqual([runtime.poseTranslations, runtime.poseRotations, runtime.ikEnabled], rest, kind);
  }
});

test("揺らす動き: くるりと回ると、中央の軸を外れずに後ろを向く", () => {
  const runtime = new ModelRuntime(model), shaker = new Shaker("twirl"), at = bone("センター") * 16;
  let facing = 1;
  for (let t = 0; t < shaker.seconds; t += 1 / 60) {
    shaker.apply(runtime, t);
    runtime.evaluate(0);
    facing = Math.min(facing, runtime.boneWorldMatrices[at + 10]);
    assert.ok(Math.hypot(runtime.boneWorldMatrices[at + 12], runtime.boneWorldMatrices[at + 14]) < 0.01);
  }
  assert.ok(facing < -0.99);
});

test("揺らす動き: 部位ごとに、狙ったボーンが動く", () => {
  const long = reach("long-hair", "左髪1"), short = reach("short-hair", "左髪1");
  assert.ok(Math.hypot(...long) > Math.hypot(...short) * 2 && Math.hypot(...short) > 0.2, `${long} / ${short}`);
  assert.ok(reach("bust", "頭")[1] > 1);
  // ももを前（-Z）へ上げると、ひざは上がって前に出る
  const runtime = new ModelRuntime(model), knee = bone("左ひざ") * 16;
  new Shaker("skirt").apply(runtime, 4.65);
  runtime.evaluate(0);
  assert.ok(runtime.boneWorldMatrices[knee + 14] < model.bones[bone("左ひざ")].position[2] - 0.8);
});

test("揺らす動き: 物理テストで、使うボーンがないことと、もも上げでのめり込みを知らせる", async () => {
  const wasm = readFileSync(new URL(import.meta.resolve("ammojs-typed/ammo.wasm.wasm")));
  const engine = await loadPhysicsEngine({ wasmBinary: new Uint8Array(wasm).buffer });
  const bare = { ...model, bones: model.bones.map((b, i) => ({ ...b, name: `b${i}` })) };
  assert.deepEqual(shakeKinds.filter((kind) => canShake(bare, kind)), ["body", "twirl"]);
  assert.throws(() => runPhysicsTest(engine, bare, { shake: "skirt" }), /ボーンがありません/);
  const report = runPhysicsTest(engine, model, { shake: "skirt" });
  assert.equal(report.restStart, shakes.skirt.seconds);
  assert.ok(report.stable && report.contacts.every((c) => c.time <= report.seconds));
  // 足の剛体を太くすると、ももを上げている間のめり込みを、時刻と名前で知らせる
  const thick = { ...model, rigidBodies: model.rigidBodies.map((b) => (/^[左右](足|ひざ)$/.test(b.name) ? { ...b, size: [b.size[0] * 3, b.size[1], b.size[2]] as const } : b)) };
  const found = runPhysicsTest(engine, thick, { shake: "skirt" });
  assert.ok(found.contacts.some((c) => `${c.nameA}${c.nameB}`.includes("スカート") && c.time > 4 && c.time < 6.8), JSON.stringify(found.contacts));
  assert.ok(found.problems.some((p) => /秒に、.*めり込みました/.test(p.message)), JSON.stringify(found.problems));
});
