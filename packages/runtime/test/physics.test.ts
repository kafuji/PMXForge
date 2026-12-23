import assert from "node:assert/strict";
import { test } from "node:test";
import { itemDefaults } from "@pmxforge/core";
import type { PmxJoint, PmxModel, PmxRigidBody, Vec3 } from "@pmxforge/core";
import { makeModel } from "../../core/test/fixture.ts";
import { loadPhysicsEngine, ModelRuntime, physicsPresets, runPhysicsTest } from "../src/index.ts";
import type { PhysicsSettings, PhysicsWorld } from "../src/index.ts";

const engine = await loadPhysicsEngine();
const { rigidBodies: body, joints: joint, bones: bone } = itemDefaults;

const anchor: PmxRigidBody = { ...body, name: "支え", bone: 0, collisionMask: 0 };
const weight: PmxRigidBody = { ...body, name: "おもり", bone: 1, mode: 1, collisionMask: 0, size: [1, 1, 1], linearDamping: 0.9, angularDamping: 0.9 };
const makeRig = (bodies: PmxRigidBody[], joints: Partial<PmxJoint>[]): PmxModel => ({
  ...makeModel(), morphs: [], rigidBodies: bodies, joints: joints.map((j) => ({ ...joint, bodyA: 0, bodyB: 1, ...j })),
  bones: [{ ...bone, name: "根" }, { ...bone, name: "先", parent: 0 }],
});
const only = (axis: number, v: number): Vec3 => [axis === 0 ? v : 0, axis === 1 ? v : 0, axis === 2 ? v : 0];

function start(model: PmxModel, gravity: Vec3 = [0, -98, 0]): { runtime: ModelRuntime; world: PhysicsWorld; run: (seconds: number) => void } {
  const runtime = new ModelRuntime(model), world = engine.createWorld(model);
  world.gravity = gravity;
  runtime.setPhysics(world);
  runtime.evaluate(0);
  return { runtime, world, run: (seconds) => { for (let i = 0; i < Math.round(seconds * 60); i++) runtime.evaluate(1 / 60); } };
}

// PMX Editor では Z の移動ばねが効かない。ここでは全軸で効くことを確かめる
for (const axis of [0, 1, 2]) test(`移動ばね ${"XYZ"[axis]}: 重力 = ばね×伸び の位置でつり合う`, () => {
  for (const [stiffness, expected] of [[0, -50], [10, -1], [100, -0.1]]) {
    const { runtime, world, run } = start(makeRig([anchor, weight], [
      { linearMin: only(axis, -50), linearMax: only(axis, 50), linearSpring: only(axis, stiffness) },
    ]), only(axis, -10));
    run(20);
    const moved = runtime.bodyMatrices[16 + 12 + axis];
    assert.ok(Math.abs(moved - expected) < Math.abs(expected) * 0.03 + 0.002, `ばね ${stiffness}: ${moved}`);
    world.dispose();
  }
});

for (const axis of [0, 1, 2]) test(`回転ばね ${"XYZ"[axis]}: 強いほど傾きが小さく、トルクとつり合う`, () => {
  // 腕の長さ2の先に質量1。重力10を、回転軸と腕の両方に直角にかける
  const arm = axis === 0 ? 2 : 0, pull = axis === 1 ? 2 : 1;
  let before = Infinity;
  for (const stiffness of [0, 20, 100]) {
    const { runtime, world, run } = start(makeRig([anchor, { ...weight, position: only(arm, 2) }], [
      { angularMin: only(axis, -1.4), angularMax: only(axis, 1.4), angularSpring: only(axis, stiffness) },
    ]), only(pull, -10));
    run(20);
    const angle = Math.asin(-runtime.bodyMatrices[16 + 12 + pull] / 2);
    if (stiffness === 0) assert.ok(angle > 1.35, `制限まで倒れる: ${angle}`);
    else assert.ok(Math.abs(stiffness * angle - 20 * Math.cos(angle)) < 1, `つり合い: ${angle}`);
    assert.ok(angle < before - 0.1);
    before = angle;
    world.dispose();
  }
});

test("ばねの変更は揺れを止めずに反映され、構成の変更では作り直す", () => {
  const spring = (z: number) => ({ linearMin: only(2, -50), linearMax: only(2, 50), linearSpring: only(2, z) });
  const model = makeRig([anchor, weight], [spring(10)]), { runtime, world, run } = start(model, [0, 0, -10]);
  run(20);
  const next = { ...model, joints: [{ ...model.joints[0], ...spring(20) }], rigidBodies: [anchor, { ...weight, friction: 1, size: [2, 1, 1] as Vec3 }] };
  assert.equal(world.updateModel(next), false);
  runtime.updateModel(next);
  assert.ok(Math.abs(runtime.bodyMatrices[30] + 1) < 0.05, "その場に留まる");
  run(20);
  assert.ok(Math.abs(runtime.bodyMatrices[30] + 0.5) < 0.02);
  assert.equal(world.updateModel({ ...next, rigidBodies: [...next.rigidBodies, weight] }), true);
  world.dispose();
});

test("剛体の動き方: 1は位置も回転も、2は回転だけがボーンに反映される", () => {
  const hanging = { ...weight, position: [1, 0, 0] as Vec3 };
  for (const mode of [1, 2]) {
    const { runtime, world, run } = start(makeRig([anchor, { ...hanging, mode }], [
      { linearMin: [0, mode === 1 ? -3 : 0, 0], angularMin: [-1, -1, -1], angularMax: [1, 1, 1] },
    ]));
    run(3);
    const y = runtime.boneWorldMatrices[16 + 13];
    assert.ok(mode === 1 ? y < -2 : y === 0, `mode ${mode}: ${y}`);
    assert.ok(Math.abs(runtime.boneWorldMatrices[17]) > 0.3, "回転する");
    world.reset();
    runtime.evaluate(0);
    assert.ok(Math.abs(runtime.boneWorldMatrices[16 + 13]) < 1e-6 && Math.abs(runtime.boneWorldMatrices[17]) < 1e-6);
    world.dispose();
  }
});

test("衝突は両方のマスクが許すときだけ起き、箱の寸法どおりに止まる", () => {
  const floor = { ...anchor, shape: 1, size: [5, 1, 5] as Vec3, group: 15, collisionMask: 1 };
  for (const [mask, rests] of [[1 << 15, true], [0, false]] as const) {
    const { runtime, world, run } = start(makeRig([floor, { ...weight, shape: 1, position: [0, 4, 0], collisionMask: mask }], []));
    run(2);
    const y = runtime.bodyMatrices[16 + 13];
    assert.ok(rests ? Math.abs(y - 2) < 0.1 : y < -5, `${y}`);
    world.dispose();
  }
});

test("更新間隔が違っても、ほぼ同じ速さで落ちる", () => {
  const heights = [30, 60, 75, 144].map((fps) => {
    const { runtime, world } = start(makeRig([anchor, { ...weight, linearDamping: 0 }], []));
    for (let i = 0; i < fps; i++) runtime.evaluate(1 / fps);
    const y = runtime.bodyMatrices[16 + 13];
    world.dispose();
    return y;
  });
  for (const y of heights) assert.ok(Math.abs(y + 49) < 2, `${heights}`);
});

test("壊れた剛体とジョイントでも止まらず、報告に載る", () => {
  const nan = NaN;
  const model = makeRig(
    [anchor, { ...weight, mass: 0 }, { ...weight, name: "NaN", position: [nan, 0, 0], rotation: [nan, 0, 0], size: [nan, -1, 0], shape: 2, bone: 99 }, { ...weight, mass: nan, shape: 9 }],
    [{ bodyA: -1 }, { bodyB: 99 }, { bodyA: 1, bodyB: 1 }, { bodyA: 0, bodyB: 2, linearMin: [nan, 0, 0], angularSpring: [nan, 1e30, 0], angularMax: [1, 1, 1], type: 3 }],
  );
  const { runtime, world, run } = start(model);
  run(1);
  assert.ok(runtime.bodyMatrices.every(Number.isFinite));
  world.dispose();
  const { problems } = runPhysicsTest(engine, model, { seconds: 1 });
  assert.ok(problems.some((p) => p.target === "joints" && p.index === 0));
  assert.ok(problems.some((p) => p.severity === "error" && p.index === 1 && p.message.includes("質量")));
});

test("runPhysicsTest: 良い設定は静かで、強すぎるばねと落下を見つける", () => {
  const good = makeRig([anchor, { ...weight, position: [0, -2, 0] }], [{ angularMin: [-0.5, 0, -0.5], angularMax: [0.5, 0, 0.5], angularSpring: [5, 0, 5] }]);
  const report = runPhysicsTest(engine, good);
  assert.equal(report.stable, true);
  assert.ok(report.settleSeconds !== null && report.settleSeconds < 3 && report.bodies[0].maxDisplacement > 0.01);
  assert.deepEqual(report.problems, []);
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report);

  const stiff = { ...good, joints: [{ ...good.joints[0], linearMin: [-9, -9, -9] as Vec3, linearMax: [9, 9, 9] as Vec3, linearSpring: [1e6, 1e6, 1e6] as Vec3 }] };
  assert.ok(runPhysicsTest(engine, stiff).problems.some((p) => p.target === "joints" && p.message.includes("強すぎ")));
  assert.ok(runPhysicsTest(engine, { ...good, joints: [] }).problems.some((p) => p.message.includes("落下")));
});

test("dispose でメモリを返す", () => {
  const model = makeRig([anchor, weight], [{}]);
  const cycle = () => { for (let i = 0; i < 50; i++) { const { world, run } = start(model); run(0.1); world.dispose(); } };
  cycle();
  const before = engine.ammo.HEAP8.length;
  // 1つの世界は数MBを使うので、返し忘れがあればヒープが伸びる
  for (let i = 0; i < 4; i++) cycle();
  assert.equal(engine.ammo.HEAP8.length, before);
});

test("計算のしかた: 反復と回数を増やすと伸びにくく、動かしたまま変えられる", () => {
  const chain = (settings: Partial<PhysicsSettings>) => {
    const bodies = [anchor, ...Array.from({ length: 6 }, (_, i): PmxRigidBody => ({ ...weight, mass: 1 + i * 3, position: [0, -1 - i, 0] }))];
    const model = makeRig(bodies, bodies.slice(1).map((_, i) => ({ bodyA: i, bodyB: i + 1, position: [0, -i, 0] })));
    const runtime = new ModelRuntime(model), world = engine.createWorld(model);
    runtime.setPhysics(world);
    runtime.evaluate(0);
    world.settings = settings;
    for (let i = 0; i < 120; i++) runtime.evaluate(1 / 60);
    const y = world.bodyPosition[6 * 3 + 1];
    world.dispose();
    return -6 - y;
  };
  const base = chain({}), iterated = chain({ iterations: 100 }), fine = chain({ stepsPerSecond: 240 });
  assert.ok(iterated < base * 0.8 && fine < base * 0.8 && fine > -0.01, `伸び: ${base}, ${iterated}, ${fine}`);
});

test("RevivRの読み方: 減衰・可動範囲・位置合わせを置き換え、元のモデルは変えない", () => {
  const model = makeRig([anchor, { ...weight, mode: 2, linearDamping: 0.5, angularDamping: 1 }], [
    { linearMin: [0, -1, 0], linearMax: [0, 2, 3], angularMin: [-1, -0.2, 0], angularMax: [0.5, 0.1, 0], angularSpring: [1, 2, 9] },
  ]);
  const world = engine.createWorld(model, physicsPresets.revivr), [, b] = world.model.rigidBodies, [j] = world.model.joints;
  assert.equal(b.mode, 1);
  assert.ok(Math.abs(b.linearDamping - (1 - Math.exp(-4 * Math.sqrt(Math.log10(2))))) < 1e-9 && b.angularDamping === 1);
  assert.deepEqual([j.linearMin.map(Math.abs), j.linearMax], [[0, 3, 3], [0, 3, 3]]);
  assert.deepEqual([j.angularMin.map((v) => v || 0), j.angularMax, j.angularSpring], [[-1, -0.2, 0], [0.5, 0.2, 0], [1, 9, 9]]);
  // 値の変更は、揺れを止めずに反映される
  assert.equal(world.updateModel({ ...model, rigidBodies: [anchor, { ...model.rigidBodies[1], mass: 3 }] }), false);
  world.settings = physicsPresets.mmd;
  assert.equal(world.model.rigidBodies[1].mass, 3);
  assert.equal(world.model.rigidBodies[1].mode, 2);
  world.dispose();
});
