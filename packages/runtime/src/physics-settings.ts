/** 物理の計算のしかた。モデルには保存せず、アプリの環境設定で選ぶ。 */
import type { PmxJoint, PmxModel, PmxRigidBody, Vec3 } from "@pmxforge/core";
import { finite } from "./math.ts";

export interface PhysicsSettings {
  /** 減衰・可動範囲・「物理演算＋位置合わせ」の読み方。計算はどちらも Bullet なので、revivr は PhysX の動きの近似 */
  style: "mmd" | "revivr";
  /** 1ステップごとに、ジョイントと接触を解き直す回数。多いほど伸びにくい */
  iterations: number;
  /** 1秒の計算回数。多いほど伸びにくく、暴れにくい */
  stepsPerSecond: number;
  /** 下向きの重力（PMX単位/秒²） */
  gravity: number;
}

export const physicsPresets = {
  mmd: { style: "mmd", iterations: 10, stepsPerSecond: 60, gravity: 98 },
  // 9.81m/s² を 1単位 = 0.08m で割った値。RevivR の反復は PhysX で5回だが、Bullet では同じ硬さにならないため多くする
  revivr: { style: "revivr", iterations: 20, stepsPerSecond: 120, gravity: 122.6 },
} as const satisfies Record<PhysicsSettings["style"], PhysicsSettings>;

/** 足りない値は MMD の値で補い、計算できる範囲に収める */
export function physicsSettings(value: Partial<PhysicsSettings> = {}): PhysicsSettings {
  const d = physicsPresets.mmd;
  const within = (v: number | undefined, fallback: number, min: number, max: number) => Math.min(max, Math.max(min, finite(v ?? fallback, fallback)));
  return {
    style: value.style === "revivr" ? "revivr" : "mmd",
    iterations: Math.round(within(value.iterations, d.iterations, 1, 200)),
    stepsPerSecond: Math.round(within(value.stepsPerSecond, d.stepsPerSecond, 30, 480)),
    gravity: within(value.gravity, d.gravity, 0, 1000),
  };
}

/** 同じ入力には同じ結果を返す。変わった要素を === で見分けられるようにするため */
function memo<K extends object, V>(make: (key: K) => V): (key: K) => V {
  const made = new WeakMap<K, V>();
  return (key) => {
    let value = made.get(key);
    if (value === undefined) made.set(key, value = make(key));
    return value;
  };
}

/** 計算に使うモデル。revivr では、RevivR が PhysX に渡す値と同じ働きになるよう、剛体とジョイントの値を置き換える */
export const interpretModel = (model: PmxModel, style: PhysicsSettings["style"]): PmxModel => (style === "revivr" ? revivrModel(model) : model);

const revivrModel = memo((model: PmxModel): PmxModel => ({ ...model, rigidBodies: revivrBodies(model.rigidBodies), joints: revivrJoints(model.joints) }));
const revivrBodies = memo((bodies: PmxModel["rigidBodies"]) => bodies.map((b) => revivrBody(b)));
const revivrJoints = memo((joints: PmxModel["joints"]) => joints.map((j) => revivrJoint(j)));

const revivrBody = memo((body: PmxRigidBody): PmxRigidBody => ({
  ...body, mode: body.mode === 2 ? 1 : body.mode, linearDamping: revivrDamping(finite(body.linearDamping)), angularDamping: revivrDamping(finite(body.angularDamping)),
}));

/** RevivR は減衰 x を、1秒あたり 4√(-log10(1-x)) の割合で弱まる力に直す。Bullet の減衰は1秒で失う速さの割合 */
const revivrDamping = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.exp(-4 * Math.sqrt(-Math.log10(1 - x))));

/** RevivR の可動範囲は、回転X以外は中心から対称で、移動は3軸で共通。回転ばねのYとZは強いほうに揃う */
const revivrJoint = memo((joint: PmxJoint): PmxJoint => {
  if (joint.type > 1) return joint;
  const reach = (min: Vec3, max: Vec3) => [0, 1, 2].map((k) => Math.max(Math.abs(finite(min[k])), Math.abs(finite(max[k]))));
  const linear = reach(joint.linearMin, joint.linearMax), widest = Math.max(...linear);
  const [lx, ly, lz] = linear.map((v) => (v > 0 ? widest : 0)), linearMin: Vec3 = [-lx, -ly, -lz], linearMax: Vec3 = [lx, ly, lz];
  const angular = reach(joint.angularMin, joint.angularMax), low = finite(joint.angularMin[0]), high = finite(joint.angularMax[0]);
  const angularMin: Vec3 = [low <= high ? low : -angular[0], -angular[1], -angular[2]], angularMax: Vec3 = [low <= high ? high : angular[0], angular[1], angular[2]];
  const [x, y, z] = joint.angularSpring.map((v) => finite(v)), strong = Math.max(y, z);
  return { ...joint, linearMin, linearMax, angularMin, angularMax, angularSpring: [x, angular[1] > 0 ? strong : y, angular[2] > 0 ? strong : z] };
});
