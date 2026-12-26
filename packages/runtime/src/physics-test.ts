import { bySeverity } from "@pmxforge/core";
import type { PmxModel, PmxRigidBody, Severity, Vec3 } from "@pmxforge/core";
import type { PhysicsEngine } from "./engine.ts";
import { finite, quatInvMul, quatMul, rotateAdd, rotateInv } from "./math.ts";
import { isDynamic, isUsableJoint, jointFrame, jointLimits } from "./physics.ts";
import type { PhysicsSettings } from "./physics-settings.ts";
import { MotionPlayer } from "./player.ts";
import { ModelRuntime } from "./runtime.ts";
import { canShake, shakes as shakeMotions, Shaker } from "./shake.ts";
import type { ShakeKind } from "./shake.ts";
import type { VmdMotion } from "./vmd.ts";

export interface PhysicsShake {
  /** 揺らす方向。軸の名前かベクトル */
  axis: "x" | "y" | "z" | Vec3;
  /** 振れ幅（PMX単位） */
  amplitude: number;
  /** 1秒あたりの往復回数 */
  frequency: number;
}
export interface PhysicsTestOptions {
  /** 秒数。既定は5。部位ごとの shake では、動かし終えてから3秒静止するまで。motion があるときはモーションを再生する秒数で、既定は全体（最大60秒） */
  seconds?: number;
  /** 再生するモーション。終わったら最後の姿勢のまま2秒静止させる */
  motion?: VmdMotion;
  /**
   * 揺らし方。PhysicsShake なら体全体を前半の4割で揺らし、残りは静止させる。名前なら、その部位の動きを1回行ってから静止させる。
   * null なら揺らさない。既定と body は、体全体の左右と上下の揺れ（motion があるときの既定は、揺らさない）
   */
  shake?: PhysicsShake | ShakeKind | null;
  /** bodies と joints に載せる剛体の番号。省略すると動く剛体すべて */
  bodies?: readonly number[];
  /** 計算のしかた。既定は MMD と同じ */
  physics?: Partial<PhysicsSettings>;
}

/** 長さはPMX単位（1単位 = 約8cm）、角度はラジアン、速さは1秒あたりのPMX単位 */
export interface PhysicsReport {
  /** この結果を出した計算のしかた */
  physics: PhysicsSettings;
  /** 値が壊れたり、つながっている剛体が大きく飛んだりしなかったか */
  stable: boolean;
  /** 計算した秒数と、そのうち静止させ始めた時刻 */
  seconds: number;
  restStart: number;
  /** 静止させてから揺れが収まるまでの秒数。収まらなければ null */
  settleSeconds: number | null;
  /** 最後の0.5秒の、最も動いている剛体の平均の速さ（回転は表面の速さに換算） */
  residualSpeed: number;
  bodies: {
    index: number;
    name: string;
    /** 物理がない場合の位置・向きからの最大のずれ */
    maxDisplacement: number;
    maxAngle: number;
    /** 最後の0.5秒の平均の速さ。0に近いほど静か */
    residualSpeed: number;
  }[];
  joints: {
    index: number;
    name: string;
    /** 移動・回転の可動範囲から最大どれだけはみ出したか */
    maxLinearExcess: number;
    maxAngularExcess: number;
    /** 可動軸のどれかが範囲の端に当たっていた時間の割合（0〜1） */
    limitRatio: number;
  }[];
  /** めり込みが深い順に最大10組。ratio は接触していた時間の割合、time は最も深かった時刻 */
  contacts: { a: number; b: number; nameA: string; nameB: string; maxDepth: number; ratio: number; time: number }[];
  /** 重要な順に最大40件。omittedProblems は載せきれなかった件数 */
  problems: PhysicsProblem[];
  omittedProblems: number;
}
export interface PhysicsProblem {
  severity: Severity;
  target: "rigidBodies" | "joints";
  index: number;
  name: string;
  message: string;
}

/** 揺れが収まったとみなす速さ。0.1秒ごとの姿勢を比べるので、目に見えない細かな震えは数えない */
const SETTLED_SPEED = 0.3, SWAY_WINDOW = 0.1;
/** 静止中の震えを問題として知らせる速さ（1/60秒で約1mm） */
const JITTER_SPEED = 1;
const AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } as const;
const round = (v: number) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : 0);

/** 画面なしで物理を動かし、調整の良し悪しを数値で返す。 */
export function runPhysicsTest(engine: PhysicsEngine, model: PmxModel, options: PhysicsTestOptions = {}): PhysicsReport {
  if (typeof options.shake === "string" && !canShake(model, options.shake)) throw new Error(`この動きに使うボーンがありません: ${shakeMotions[options.shake].label}`);
  const world = engine.createWorld(model, options.physics);
  try {
    return simulate(world, world.model, options);
  } finally {
    world.dispose();
  }
}

function simulate(world: ReturnType<PhysicsEngine["createWorld"]>, model: PmxModel, options: PhysicsTestOptions): PhysicsReport {
  const { rigidBodies, joints } = model, h = world.timeStep;
  const runtime = new ModelRuntime(model), player = options.motion ? new MotionPlayer(options.motion, model) : null;
  const shaker = typeof options.shake === "string" && options.shake !== "body" ? new Shaker(options.shake) : null, whole = typeof options.shake === "object" ? options.shake : null;
  const usual = player ? Math.min(60, player.durationSeconds) : shaker ? shaker.seconds + 3 : 5;
  const wanted = Math.min(600, Math.max(0.1, finite(options.seconds ?? usual, 5)));
  const restStart = player ? Math.min(wanted, Math.max(0.1, player.durationSeconds)) : shaker ? Math.min(wanted, shaker.seconds) : wanted * 0.4;
  const seconds = player ? restStart + 2 : wanted;
  const shakes: PhysicsShake[] = whole ? [whole] : shaker || options.shake === null || (player && options.shake === undefined) ? [] : [
    { axis: "x", amplitude: 1, frequency: 1.5 }, { axis: "y", amplitude: 0.4, frequency: 3 },
  ];
  const roots = model.bones.flatMap((b, i) => (model.bones[b.parent] ? [] : [i]));

  const pose = (time: number): void => {
    shaker?.lift(runtime);
    if (player) player.apply(runtime, Math.min(time, restStart));
    // 途中で打ち切るときも、最後は元の姿勢で静止させる
    shaker?.apply(runtime, time < restStart ? time : shaker.seconds);
    if (!shakes.length) return;
    const offset = [0, 0, 0];
    // 始めと終わりを滑らかにして、急発進による揺れを混ぜない
    const envelope = time < restStart ? Math.sin(Math.PI * time / restStart) ** 2 : 0;
    for (const { axis, amplitude, frequency } of shakes) {
      const direction = typeof axis === "string" ? AXES[axis] : axis;
      const v = envelope * finite(amplitude) * Math.sin(2 * Math.PI * finite(frequency) * time);
      for (let k = 0; k < 3; k++) offset[k] += finite(direction[k]) * v;
    }
    for (const root of roots) for (let k = 0; k < 3; k++) runtime.poseTranslations[root * 3 + k] = offset[k];
  };

  const dynamic = rigidBodies.flatMap((b, i) => (isDynamic(b) ? [i] : []));
  const usable = joints.flatMap((j, i) => (isUsableJoint(model, j) ? [i] : []));
  const probes = usable.map((i) => new JointProbe(model, i));
  const displacement = new Float64Array(rigidBodies.length), angle = new Float64Array(rigidBodies.length), residual = new Float64Array(rigidBodies.length);
  const contacts = new Map<number, { a: number; b: number; maxDepth: number; steps: number; initial: number; time: number }>();

  pose(0);
  runtime.setPhysics(world);
  runtime.evaluate(0);
  const previousPosition = world.bodyPosition.slice(), previousRotation = world.bodyRotation.slice(), radius = rigidBodies.map(surfaceRadius);
  const steps = Math.max(1, Math.round(seconds / h)), tail = Math.min(steps, Math.round(0.5 / h));
  const windowPosition = previousPosition.slice(), windowRotation = previousRotation.slice(), windowSteps = Math.max(1, Math.round(SWAY_WINDOW / h));
  let lastMoving = restStart;
  for (let step = 1; step <= steps; step++) {
    const time = step * h;
    pose(time);
    runtime.evaluate(h);
    for (const i of dynamic) {
      const speed = moved(world.bodyPosition, world.bodyRotation, previousPosition, previousRotation, i, radius[i]) / h;
      if (step > steps - tail) residual[i] += speed / tail;
      const p = world.bodyPosition, t = world.targetPosition, i3 = i * 3, i4 = i * 4;
      displacement[i] = Math.max(displacement[i], Math.hypot(p[i3] - t[i3], p[i3 + 1] - t[i3 + 1], p[i3 + 2] - t[i3 + 2]));
      quatInvMul(relative, 0, world.targetRotation, i4, world.bodyRotation, i4);
      angle[i] = Math.max(angle[i], 2 * Math.atan2(Math.hypot(relative[0], relative[1], relative[2]), Math.abs(relative[3])));
    }
    previousPosition.set(world.bodyPosition);
    previousRotation.set(world.bodyRotation);
    if (step % windowSteps === 0) {
      const sway = (i: number) => moved(world.bodyPosition, world.bodyRotation, windowPosition, windowRotation, i, radius[i]) / (windowSteps * h);
      if (time > restStart && dynamic.some((i) => !(sway(i) <= SETTLED_SPEED))) lastMoving = time;
      windowPosition.set(world.bodyPosition);
      windowRotation.set(world.bodyRotation);
    }
    for (const probe of probes) probe.measure(world.bodyPosition, world.bodyRotation);
    world.forEachContact((a, b, depth) => {
      if (!isDynamic(rigidBodies[a]) && !isDynamic(rigidBodies[b])) return;
      const key = a * rigidBodies.length + b, found = contacts.get(key);
      if (!found) contacts.set(key, { a, b, maxDepth: depth, steps: 1, initial: step === 1 ? depth : 0, time });
      else { found.steps++; if (depth > found.maxDepth) { found.maxDepth = depth; found.time = time; } }
    });
  }

  // ---- 問題の抽出 ----
  const problems: (PhysicsProblem & { score: number })[] = [];
  const report = (severity: PhysicsProblem["severity"], target: PhysicsProblem["target"], index: number, score: number, message: string) =>
    problems.push({ severity, target, index, name: model[target][index].name, message, score });
  const name = (i: number) => `「${rigidBodies[i].name}」`;

  const anchored = findAnchored(model, usable);
  const flightLimit = Math.max(10, extent(model));
  let stable = world.resetCount === 0;
  if (!stable) {
    const worst = dynamic.reduce((a, b) => (displacement[b] > displacement[a] ? b : a), dynamic[0] ?? 0);
    report("error", "rigidBodies", worst, 1e6, `計算が発散して値が壊れました（${world.resetCount}回作り直し）。質量の差、強すぎるばね、重なりを確認してください`);
  }
  rigidBodies.forEach((body, i) => {
    if (body.mode !== 0 && !isDynamic(body)) report("error", "rigidBodies", i, 1000, "質量が0以下なので動きません");
    if (!isDynamic(body)) return;
    if (!anchored.has(i)) {
      report("warning", "rigidBodies", i, 500, "ボーン追従の剛体までジョイントでつながっていないため、落下します");
    } else if (displacement[i] > flightLimit) {
      stable = false;
      report("error", "rigidBodies", i, displacement[i], `元の位置から ${round(displacement[i])} 離れました。飛ばされています`);
    } else if (residual[i] > JITTER_SPEED) {
      report("warning", "rigidBodies", i, residual[i], `静止しても揺れが残ります（速さ ${round(residual[i])}）。減衰を上げるか、重なりとばねを見直してください`);
    }
  });
  joints.forEach((joint, i) => {
    if (isUsableJoint(model, joint)) return;
    const a = rigidBodies[joint.bodyA], b = rigidBodies[joint.bodyB];
    if (!a || !b) report("warning", "joints", i, 400, "つなぐ剛体が指定されていないため、働きません");
    else report("info", "joints", i, 1, a === b ? "同じ剛体どうしをつないでいるため、働きません" : "両方の剛体が物理で動かないため、働きません");
  });
  for (const probe of probes) {
    const joint = joints[probe.index], i = probe.index, limits = jointLimits(joint);
    if (probe.linearExcess > 0.3) {
      report(probe.linearExcess > 2 ? "error" : "warning", "joints", i, probe.linearExcess * 10,
        `${name(joint.bodyA)}と${name(joint.bodyB)}の間が、移動範囲を ${round(probe.linearExcess)} 超えて伸びました`);
    }
    if (probe.angularExcess > 0.5) {
      report("warning", "joints", i, probe.angularExcess, `回転範囲を ${Math.round(probe.angularExcess * 180 / Math.PI)}° 超えました`);
    }
    if (joint.type !== 0) continue;
    const invMass = (n: number) => (isDynamic(rigidBodies[n]) ? 1 / rigidBodies[n].mass : 0);
    const inverse = invMass(joint.bodyA) + invMass(joint.bodyB), locked: string[] = [];
    let tooStiff = 0;
    for (let axis = 0; axis < 6; axis++) {
      const k = axis % 3, linear = axis < 3, spring = finite((linear ? joint.linearSpring : joint.angularSpring)[k]);
      if (spring === 0) continue;
      if ((linear ? limits.linearMin : limits.angularMin)[k] === (linear ? limits.linearMax : limits.angularMax)[k]) locked.push(`${linear ? "移動" : "回転"}${"XYZ"[k]}`);
      else if (linear) tooStiff = Math.max(tooStiff, spring * h * h * inverse);
    }
    if (locked.length) report("info", "joints", i, 0, `${locked.join("・")}は動く範囲が0なので、ばねが効きません`);
    if (tooStiff > 1) report("warning", "joints", i, tooStiff, `移動ばねが剛体の質量に対して強すぎ、振動や暴れの原因になります（この質量なら ${round(1 / (h * h * inverse))} 以下が目安）`);
  }
  const deepest = [...contacts.values()].sort((a, b) => b.maxDepth - a.maxDepth);
  for (const { a, b, initial, maxDepth, time } of deepest) {
    if (initial > 0.1) report("warning", "rigidBodies", isDynamic(rigidBodies[a]) ? a : b, initial, `${name(a)}と${name(b)}が最初から ${round(initial)} めり込んでいます。衝突グループを外すか、離してください`);
    // 薄いほうの半分を超えて食い込めば、見た目でも突き抜けている見込みが高い。薄い板では、見えないほどの浅さは数えない
    else if (maxDepth > Math.max(0.1, Math.min(thickness(rigidBodies[a]), thickness(rigidBodies[b])) / 2)) {
      report("warning", "rigidBodies", isDynamic(rigidBodies[a]) ? a : b, maxDepth, `${round(time)}秒に、${name(a)}と${name(b)}が ${round(maxDepth)} めり込みました`);
    }
  }
  problems.sort((a, b) => bySeverity(a, b) || b.score - a.score);

  const shown = options.bodies ? new Set(options.bodies) : null;
  return {
    physics: world.settings, stable, seconds: round(seconds), restStart: round(restStart),
    settleSeconds: steps * h - lastMoving < 0.25 ? null : round(lastMoving - restStart),
    residualSpeed: round(dynamic.reduce((v, i) => Math.max(v, residual[i]), 0)),
    bodies: dynamic.filter((i) => !shown || shown.has(i)).map((i) => ({
      index: i, name: rigidBodies[i].name, maxDisplacement: round(displacement[i]), maxAngle: round(angle[i]), residualSpeed: round(residual[i]),
    })),
    joints: probes.filter(({ index }) => !shown || shown.has(joints[index].bodyA) || shown.has(joints[index].bodyB)).map((p) => ({
      index: p.index, name: joints[p.index].name,
      maxLinearExcess: round(p.linearExcess), maxAngularExcess: round(p.angularExcess), limitRatio: round(p.limitSteps / steps),
    })),
    contacts: deepest.slice(0, 10).map(({ a, b, maxDepth, time, steps: touched }) => ({
      a, b, nameA: rigidBodies[a].name, nameB: rigidBodies[b].name, maxDepth: round(maxDepth), ratio: round(touched / steps), time: round(time),
    })),
    problems: problems.slice(0, 40).map(({ score: _, ...problem }) => problem),
    omittedProblems: Math.max(0, problems.length - 40),
  };
}

const relative = new Float64Array(4), linear = new Float64Array(3), pointA = new Float64Array(3), pointB = new Float64Array(3);
const turnA = new Float64Array(4), turnB = new Float64Array(4), euler = new Float64Array(3);

class JointProbe {
  readonly index: number;
  linearExcess = 0;
  angularExcess = 0;
  limitSteps = 0;
  readonly #a: number;
  readonly #b: number;
  readonly #positionA = new Float64Array(3);
  readonly #rotationA = new Float64Array(4);
  readonly #positionB = new Float64Array(3);
  readonly #rotationB = new Float64Array(4);
  readonly #limits: ReturnType<typeof jointLimits>;

  constructor(model: PmxModel, index: number) {
    const joint = model.joints[index];
    this.index = index;
    this.#a = joint.bodyA;
    this.#b = joint.bodyB;
    this.#limits = jointLimits(joint);
    jointFrame(model, joint, joint.bodyA, this.#positionA, this.#rotationA);
    jointFrame(model, joint, joint.bodyB, this.#positionB, this.#rotationB);
  }

  measure(position: Float64Array, rotation: Float64Array): void {
    const a = this.#a, b = this.#b, pa = this.#positionA, pb = this.#positionB, l = this.#limits;
    rotateAdd(pointA, 0, rotation, a * 4, pa[0], pa[1], pa[2], position[a * 3], position[a * 3 + 1], position[a * 3 + 2]);
    rotateAdd(pointB, 0, rotation, b * 4, pb[0], pb[1], pb[2], position[b * 3], position[b * 3 + 1], position[b * 3 + 2]);
    quatMul(turnA, 0, rotation, a * 4, this.#rotationA, 0);
    quatMul(turnB, 0, rotation, b * 4, this.#rotationB, 0);
    rotateInv(linear, 0, turnA, 0, pointB[0] - pointA[0], pointB[1] - pointA[1], pointB[2] - pointA[2]);
    quatInvMul(relative, 0, turnA, 0, turnB, 0);
    bulletAngles(euler, relative);
    const over = this.#check(linear, l.linearMin, l.linearMax), turned = this.#check(euler, l.angularMin, l.angularMax);
    this.linearExcess = Math.max(this.linearExcess, over.excess);
    this.angularExcess = Math.max(this.angularExcess, turned.excess);
    if (over.touching || turned.touching) this.limitSteps++;
  }

  #check(value: Float64Array, min: Vec3, max: Vec3): { excess: number; touching: boolean } {
    let square = 0, touching = false;
    for (let k = 0; k < 3; k++) {
      if (min[k] > max[k]) continue;
      square += Math.max(0, min[k] - value[k], value[k] - max[k]) ** 2;
      const margin = (max[k] - min[k]) * 0.02;
      if (margin > 0 && (value[k] <= min[k] + margin || value[k] >= max[k] - margin)) touching = true;
    }
    return { excess: Math.sqrt(square), touching };
  }
}

/** 1ステップで動いた距離。回転は表面の動きに直して足す。Bullet の速度は、ジョイントが打ち消す分まで含むため使わない */
function moved(p: Float64Array, q: Float64Array, oldP: Float64Array, oldQ: Float64Array, i: number, radius: number): number {
  const i3 = i * 3;
  quatInvMul(relative, 0, oldQ, i * 4, q, i * 4);
  const turn = 2 * Math.atan2(Math.hypot(relative[0], relative[1], relative[2]), Math.abs(relative[3]));
  return Math.hypot(p[i3] - oldP[i3], p[i3 + 1] - oldP[i3 + 1], p[i3 + 2] - oldP[i3 + 2]) + turn * radius;
}

function surfaceRadius({ shape, size }: PmxRigidBody): number {
  return finite(shape === 0 ? size[0] : shape === 2 ? size[0] + size[1] / 2 : Math.max(size[0], size[1], size[2]));
}

/** 中心から、いちばん近い表面まで */
const thickness = ({ shape, size }: PmxRigidBody): number => finite(shape === 1 ? Math.min(size[0], size[1], size[2]) : size[0]);

/** Bullet が制限と比べる角度。A から見た B の回転の逆向きになる（MMDも同じ） */
function bulletAngles(out: Float64Array, q: Float64Array): void {
  const [x, y, z, w] = q;
  out[0] = Math.atan2(-2 * (y * z + x * w), 1 - 2 * (x * x + y * y));
  out[1] = Math.asin(Math.max(-1, Math.min(1, 2 * (x * z - y * w))));
  out[2] = Math.atan2(-2 * (x * y + z * w), 1 - 2 * (y * y + z * z));
}

/** ボーンに支えられた剛体から、ジョイントでたどれる剛体 */
function findAnchored(model: PmxModel, usable: readonly number[]): Set<number> {
  const neighbors = new Map<number, number[]>();
  const link = (a: number, b: number) => { const list = neighbors.get(a); if (list) list.push(b); else neighbors.set(a, [b]); };
  for (const i of usable) { const { bodyA, bodyB } = model.joints[i]; link(bodyA, bodyB); link(bodyB, bodyA); }
  const queue = model.rigidBodies.flatMap((b, i) => (!isDynamic(b) || (b.mode === 2 && model.bones[b.bone]) ? [i] : []));
  const found = new Set(queue);
  for (const i of queue) for (const n of neighbors.get(i) ?? []) if (!found.has(n)) { found.add(n); queue.push(n); }
  return found;
}

function extent(model: PmxModel): number {
  const size = [0, 1, 2].map((k) => {
    const values = model.rigidBodies.map((b) => finite(b.position[k]));
    return values.reduce((a, b) => Math.max(a, b), -Infinity) - values.reduce((a, b) => Math.min(a, b), Infinity);
  });
  return finite(Math.hypot(...size));
}
