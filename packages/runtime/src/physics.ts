import type AmmoNamespace from "ammojs-typed/wasm";
import type { PmxJoint, PmxModel, PmxRigidBody, Vec3 } from "@pmxforge/core";
import type { Ammo } from "./engine.ts";
import { eulerYxzToQuat, finite, matToQuat, quatInvMul, quatMul, quatMulInv, quatNormalize, rotateAdd, rotateInv } from "./math.ts";
import { interpretModel, physicsSettings } from "./physics-settings.ts";
import type { PhysicsSettings } from "./physics-settings.ts";
import { bodyOffset } from "./skeleton.ts";

type B = typeof AmmoNamespace;
interface Body {
  readonly body: InstanceType<B["btRigidBody"]>;
  shape: InstanceType<B["btCollisionShape"]>;
  /** HEAPF32 の番号。btTransform は行優先3x3（4つおき）＋位置 */
  readonly world: number;
  readonly interpolation: number;
  readonly linear: number;
  readonly angular: number;
}

const KINEMATIC = 2, DISABLE_DEACTIVATION = 4, STOP_ERP = 2;
const MAX_FRAME_SECONDS = 0.1;
/** mode 2 の剛体がボーンから離れてよい距離。毎回ぴったり寄せるとジョイントと取り合って震えるため、少し許す */
const MAX_BONE_DRIFT = 0.3;

/** 動く剛体か。質量0の剛体は Bullet では固定物になる */
export const isDynamic = (body: PmxRigidBody): boolean => body.mode !== 0 && finite(body.mass) > 0;

/** ジョイントとして使える組か */
export function isUsableJoint(model: PmxModel, joint: PmxJoint): boolean {
  const a = model.rigidBodies[joint.bodyA], b = model.rigidBodies[joint.bodyB];
  return !!a && !!b && a !== b && (isDynamic(a) || isDynamic(b));
}

export class PhysicsWorld {
  /** 計算に使っているモデル。設定によっては、元のモデルと値が違う */
  model: PmxModel;
  /** ボーンを動かす剛体の番号。なければ -1 */
  driver: Int32Array = new Int32Array(0);
  /** 表示用の剛体の姿勢 */
  bodyPosition: Float64Array = new Float64Array(0);
  bodyRotation: Float64Array = new Float64Array(0);
  /** 物理がなければこうなるはずの姿勢（ボーンに固定した位置） */
  targetPosition: Float64Array = new Float64Array(0);
  targetRotation: Float64Array = new Float64Array(0);
  /** 値が壊れて作り直した回数 */
  resetCount = 0;

  readonly #ammo: Ammo;
  #settings: PhysicsSettings;
  #source: PmxModel;
  #bullet: ReturnType<typeof createBullet> | null;
  #bodies: Body[] = [];
  #joints: (InstanceType<B["btGeneric6DofSpringConstraint"]> | null)[] = [];
  #offsetPosition: Float64Array = new Float64Array(0);
  /** 剛体の初期回転 */
  #offsetRotation: Float64Array = new Float64Array(0);
  #previousPosition: Float64Array = new Float64Array(0);
  #previousRotation: Float64Array = new Float64Array(0);
  #gravity: Vec3 = [0, -98, 0];
  #needsReset = true;
  #leftover = 0;

  constructor(ammo: Ammo, model: PmxModel, settings: Partial<PhysicsSettings> = {}) {
    this.#ammo = ammo;
    this.#settings = physicsSettings(settings);
    this.#source = model;
    this.model = interpretModel(model, this.#settings.style);
    this.#bullet = createBullet(ammo);
    this.#applySettings();
    this.#build();
  }

  /** 1ステップの秒数 */
  get timeStep(): number { return 1 / this.#settings.stepsPerSecond; }
  get settings(): PhysicsSettings { return this.#settings; }
  /** 読み方（style）が変わったときだけ剛体を初期位置から作り直し、ほかは揺らしたまま変える */
  set settings(value: Partial<PhysicsSettings>) {
    const before = this.#settings;
    this.#settings = physicsSettings(value);
    this.#leftover = 0;
    this.#applySettings();
    if (this.#settings.style === before.style) return;
    this.#clear();
    this.model = interpretModel(this.#source, this.#settings.style);
    this.#build();
  }
  #applySettings(): void {
    this.#live().world.getSolverInfo().set_m_numIterations(this.#settings.iterations);
    this.gravity = [0, -this.#settings.gravity, 0];
  }

  get gravity(): Vec3 { return this.#gravity; }
  set gravity(value: Vec3) {
    this.#gravity = value;
    this.#applyGravity();
  }
  #applyGravity(): void {
    const { world, vector } = this.#live();
    const [x, y, z] = this.#gravity;
    vector.setValue(finite(x), finite(y), finite(z));
    world.setGravity(vector);
  }

  #live(): ReturnType<typeof createBullet> {
    if (!this.#bullet) throw new Error("破棄済みの物理ワールドです");
    return this.#bullet;
  }

  /** 次の evaluate で、剛体をそのときのボーン姿勢へ戻し、速度を0にする */
  reset(): void { this.#needsReset = true; }

  #build(): void {
    const { model } = this, n = model.rigidBodies.length;
    this.driver = new Int32Array(model.bones.length).fill(-1);
    this.bodyPosition = new Float64Array(n * 3); this.bodyRotation = new Float64Array(n * 4);
    this.targetPosition = new Float64Array(n * 3); this.targetRotation = new Float64Array(n * 4);
    this.#previousPosition = new Float64Array(n * 3); this.#previousRotation = new Float64Array(n * 4);
    this.#offsetPosition = new Float64Array(n * 3); this.#offsetRotation = new Float64Array(n * 4);
    this.#applyGravity();
    model.rigidBodies.forEach((source, i) => {
      this.#updateOffset(i);
      this.#bodies.push(this.#createBody(source));
      if (isDynamic(source) && model.bones[source.bone]) this.driver[source.bone] = i;
    });
    this.#joints = model.joints.map((joint) => this.#createJoint(joint));
    this.#needsReset = true;
  }

  #clear(): void {
    const { world } = this.#live(), { destroy } = this.#ammo;
    for (const joint of this.#joints) if (joint) { world.removeConstraint(joint); destroy(joint); }
    for (const { body, shape } of this.#bodies) { world.removeRigidBody(body); destroy(body); destroy(shape); }
    this.#joints = [];
    this.#bodies = [];
  }

  dispose(): void {
    if (!this.#bullet) return;
    this.#clear();
    const b = this.#bullet, { destroy } = this.#ammo;
    // world が他を参照しているので先に壊す
    for (const item of [b.world, b.solver, b.broadphase, b.dispatcher, b.configuration, b.vector, b.quaternion, b.frameA, b.frameB]) destroy(item);
    this.#bullet = null;
  }

  #updateOffset(i: number): void {
    bodyOffset(this.model, i, this.#offsetPosition);
    const [x, y, z] = this.model.rigidBodies[i].rotation;
    eulerYxzToQuat(this.#offsetRotation, i * 4, x, y, z);
  }

  #createShape({ shape, size }: PmxRigidBody): InstanceType<B["btCollisionShape"]> {
    const { btSphereShape, btBoxShape, btCapsuleShape } = this.#ammo;
    const [x, y, z] = size.map((v) => Math.max(1e-3, finite(v)));
    if (shape === 0) return new btSphereShape(x);
    if (shape === 2) return new btCapsuleShape(x, y);
    const { vector } = this.#live();
    vector.setValue(x, y, z);
    return new btBoxShape(vector);
  }

  #createBody(source: PmxRigidBody): Body {
    const { btRigidBodyConstructionInfo, btRigidBody, getPointer, destroy } = this.#ammo, { vector } = this.#live();
    const dynamic = isDynamic(source), mass = dynamic ? source.mass : 0;
    const shape = this.#createShape(source);
    vector.setValue(0, 0, 0);
    if (dynamic) shape.calculateLocalInertia(mass, vector);
    // 姿勢は直接読み書きするので MotionState は使わない
    const info = new btRigidBodyConstructionInfo(mass, null as never, shape, vector);
    info.m_additionalDamping = true;
    const body = new btRigidBody(info);
    destroy(info);
    if (!dynamic) body.setCollisionFlags(body.getCollisionFlags() | KINEMATIC);
    body.setSleepingThresholds(0, 0);
    body.forceActivationState(DISABLE_DEACTIVATION);
    this.#applySurface(body, source);
    this.#addToWorld(body, source);
    return {
      body, shape,
      world: getPointer(body.getWorldTransform()) >> 2, interpolation: getPointer(body.getInterpolationWorldTransform()) >> 2,
      linear: getPointer(body.getLinearVelocity()) >> 2, angular: getPointer(body.getAngularVelocity()) >> 2,
    };
  }

  #applySurface(body: InstanceType<B["btRigidBody"]>, source: PmxRigidBody): void {
    body.setDamping(finite(source.linearDamping), finite(source.angularDamping));
    body.setFriction(finite(source.friction));
    body.setRestitution(finite(source.restitution));
  }

  #addToWorld(body: InstanceType<B["btRigidBody"]>, source: PmxRigidBody): void {
    this.#live().world.addRigidBody(body, 1 << (source.group & 15), source.collisionMask & 0xffff);
  }

  #createJoint(joint: PmxJoint): InstanceType<B["btGeneric6DofSpringConstraint"]> | null {
    const { model } = this;
    if (!isUsableJoint(model, joint)) return null;
    const { frameA, frameB, world } = this.#live();
    this.#writeFrame(frameA, joint, joint.bodyA);
    this.#writeFrame(frameB, joint, joint.bodyB);
    const constraint = new this.#ammo.btGeneric6DofSpringConstraint(this.#bodies[joint.bodyA].body, this.#bodies[joint.bodyB].body, frameA, frameB, true);
    // MMDの硬さに合わせる値（Bulletの既定は0.2）
    for (let axis = 0; axis < 6; axis++) constraint.setParam(STOP_ERP, 0.475, axis);
    this.#applyJoint(constraint, joint);
    world.addConstraint(constraint, false);
    return constraint;
  }

  /** ジョイントの初期姿勢を剛体の座標系で表す */
  #writeFrame(out: InstanceType<B["btTransform"]>, joint: PmxJoint, index: number): void {
    const { vector, quaternion } = this.#live();
    jointFrame(this.model, joint, index, framePosition, frameRotation);
    vector.setValue(framePosition[0], framePosition[1], framePosition[2]);
    quaternion.setValue(frameRotation[0], frameRotation[1], frameRotation[2], frameRotation[3]);
    out.setOrigin(vector);
    out.setRotation(quaternion);
  }

  #applyJoint(constraint: InstanceType<B["btGeneric6DofSpringConstraint"]>, joint: PmxJoint): void {
    const { vector } = this.#live(), limits = jointLimits(joint);
    const set = (value: Vec3) => { vector.setValue(value[0], value[1], value[2]); return vector; };
    constraint.setLinearLowerLimit(set(limits.linearMin));
    constraint.setLinearUpperLimit(set(limits.linearMax));
    constraint.setAngularLowerLimit(set(limits.angularMin));
    constraint.setAngularUpperLimit(set(limits.angularMax));
    for (let axis = 0; axis < 6; axis++) {
      const stiffness = joint.type !== 0 ? 0 : finite(axis < 3 ? joint.linearSpring[axis] : joint.angularSpring[axis - 3]);
      constraint.enableSpring(axis, stiffness !== 0);
      constraint.setStiffness(axis, stiffness);
      constraint.setEquilibriumPoint(axis, 0);
    }
  }

  /** 剛体・ジョイントの値の変更を、揺れを止めずに反映する。構成が変わったときだけ作り直して true を返す */
  updateModel(source: PmxModel): boolean {
    const before = this.model, model = interpretModel(source, this.#settings.style);
    this.#source = source;
    if (model === before) return false;
    this.#live();
    this.model = model;
    if (model.rigidBodies === before.rigidBodies && model.joints === before.joints && model.bones === before.bones) return false;
    if (structureChanged(before, model)) {
      this.#clear();
      this.#build();
      return true;
    }
    const moved = new Set<number>();
    model.rigidBodies.forEach((body, i) => {
      const old = before.rigidBodies[i], bone = model.bones[body.bone];
      if (body !== old) this.#updateBody(i, old, body);
      const restMoved = body.position !== old.position || body.rotation !== old.rotation;
      if (restMoved) moved.add(i);
      if (restMoved || (bone && bone.position !== before.bones[body.bone].position)) this.#moveBody(i);
    });
    model.joints.forEach((joint, i) => {
      const old = before.joints[i];
      if (joint.position !== old.position || joint.rotation !== old.rotation || moved.has(joint.bodyA) || moved.has(joint.bodyB)) {
        const constraint = this.#joints[i];
        if (constraint) { this.#live().world.removeConstraint(constraint); this.#ammo.destroy(constraint); }
        this.#joints[i] = this.#createJoint(joint);
      } else if (joint !== old && this.#joints[i]) this.#applyJoint(this.#joints[i]!, joint);
    });
    return false;
  }

  #updateBody(i: number, old: PmxRigidBody, next: PmxRigidBody): void {
    const item = this.#bodies[i], { world, vector } = this.#live();
    const shapeChanged = next.shape !== old.shape || next.size !== old.size;
    const readd = shapeChanged || next.group !== old.group || next.collisionMask !== old.collisionMask;
    if (readd) world.removeRigidBody(item.body);
    if (shapeChanged) {
      const shape = this.#createShape(next);
      item.body.setCollisionShape(shape);
      this.#ammo.destroy(item.shape);
      item.shape = shape;
    }
    if (isDynamic(next) && (shapeChanged || next.mass !== old.mass)) {
      item.shape.calculateLocalInertia(next.mass, vector);
      item.body.setMassProps(next.mass, vector);
      item.body.updateInertiaTensor();
    }
    this.#applySurface(item.body, next);
    if (readd) this.#addToWorld(item.body, next);
    // 質量に応じた重力を計算し直す
    vector.setValue(finite(this.#gravity[0]), finite(this.#gravity[1]), finite(this.#gravity[2]));
    if (isDynamic(next)) item.body.setGravity(vector);
  }

  /** 剛体とボーンの位置関係が変わったとき、今の揺れを保ったまま剛体をずらす */
  #moveBody(i: number): void {
    this.#boneFromBody(i, framePosition, frameRotation);
    this.#updateOffset(i);
    this.#bodyFromBone(i, framePosition, 0, frameRotation, 0, this.bodyPosition, this.bodyRotation);
    if (isDynamic(this.model.rigidBodies[i]) && !this.#needsReset) this.#place(i, this.bodyPosition, this.bodyRotation, false);
  }

  #bodyFromBone(i: number, bonePosition: Float64Array, bp: number, boneRotation: Float64Array, br: number, position: Float64Array, rotation: Float64Array): void {
    const o = this.#offsetPosition, i3 = i * 3;
    rotateAdd(position, i3, boneRotation, br, o[i3], o[i3 + 1], o[i3 + 2], bonePosition[bp], bonePosition[bp + 1], bonePosition[bp + 2]);
    quatMul(rotation, i * 4, boneRotation, br, this.#offsetRotation, i * 4);
  }

  /** 剛体の姿勢から関連ボーンの姿勢を求める */
  #boneFromBody(i: number, position: Float64Array, rotation: Float64Array, p = 0, r = 0): void {
    const o = this.#offsetPosition, i3 = i * 3, b = this.bodyPosition;
    quatMulInv(rotation, r, this.bodyRotation, i * 4, this.#offsetRotation, i * 4);
    rotateAdd(position, p, rotation, r, -o[i3], -o[i3 + 1], -o[i3 + 2], b[i3], b[i3 + 1], b[i3 + 2]);
  }

  /** Bullet 側の姿勢を書き換える。restart なら速度も0にする */
  #place(i: number, position: Float64Array, rotation: Float64Array, restart: boolean): void {
    const heap = this.#ammo.HEAPF32, item = this.#bodies[i];
    writeTransform(heap, item.world, position, i * 3, rotation, i * 4);
    writeTransform(heap, item.interpolation, position, i * 3, rotation, i * 4);
    if (!restart) { item.body.updateInertiaTensor(); return; }
    for (let k = 0; k < 3; k++) heap[item.linear + k] = heap[item.angular + k] = 0;
    const { vector } = this.#live();
    vector.setValue(0, 0, 0);
    item.body.setInterpolationLinearVelocity(vector);
    item.body.setInterpolationAngularVelocity(vector);
    item.body.clearForces();
    item.body.updateInertiaTensor();
    // 範囲外へ飛んだ剛体は Bullet が止めてしまうので起こし直す
    item.body.forceActivationState(DISABLE_DEACTIVATION);
  }

  /** ボーンの姿勢（物理を当てる前）を渡して時間を進める。ModelRuntime が呼ぶ */
  advance(boneRotation: Float64Array, bonePosition: Float64Array, deltaSeconds: number): void {
    const { world } = this.#live(), { rigidBodies, bones } = this.model, n = rigidBodies.length;
    const { targetPosition: tp, targetRotation: tr } = this;
    for (let i = 0; i < n; i++) {
      const { bone } = rigidBodies[i];
      if (bones[bone]) this.#bodyFromBone(i, bonePosition, bone * 3, boneRotation, bone * 4, tp, tr);
      else {
        for (let k = 0; k < 3; k++) tp[i * 3 + k] = this.#offsetPosition[i * 3 + k];
        for (let k = 0; k < 4; k++) tr[i * 4 + k] = this.#offsetRotation[i * 4 + k];
      }
    }
    if (this.#needsReset) this.#restart();

    const steps = this.#countSteps(deltaSeconds);
    if (steps > 0) {
      const h = this.timeStep, dt = Math.min(MAX_FRAME_SECONDS, deltaSeconds);
      const first = this.#snapped ? 1 / steps : (h - this.#leftoverBefore) / dt, stride = this.#snapped ? 1 / steps : h / dt;
      for (let s = 0; s < steps; s++) {
        const alpha = Math.min(1, Math.max(0, first + stride * s));
        for (let i = 0; i < n; i++) if (!isDynamic(rigidBodies[i])) this.#moveKinematic(i, alpha);
        world.stepSimulation(h, 0);
      }
    }
    this.#read(this.#leftover);
    if (deltaSeconds > 0) { this.#previousPosition.set(tp); this.#previousRotation.set(tr); }
  }

  #restart(): void {
    this.#needsReset = false;
    this.#leftover = 0;
    this.bodyPosition.set(this.targetPosition);
    this.bodyRotation.set(this.targetRotation);
    this.#previousPosition.set(this.targetPosition);
    this.#previousRotation.set(this.targetRotation);
    for (let i = 0; i < this.#bodies.length; i++) this.#place(i, this.targetPosition, this.targetRotation, true);
  }

  #snapped = false;
  #leftoverBefore = 0;
  /** 固定ステップの回数。画面の更新が約60Hzなら毎回ちょうど1回にして、ゆらぎによるがたつきを防ぐ */
  #countSteps(deltaSeconds: number): number {
    if (!(deltaSeconds > 0)) return 0;
    const h = this.timeStep, dt = Math.min(MAX_FRAME_SECONDS, deltaSeconds), whole = Math.round(dt / h);
    this.#snapped = whole >= 1 && Math.abs(dt - whole * h) < h * 0.1;
    if (this.#snapped) { this.#leftover = 0; return whole; }
    this.#leftoverBefore = this.#leftover;
    const total = this.#leftover + dt, steps = Math.floor(total / h + 1e-6);
    this.#leftover = Math.max(0, total - steps * h);
    return steps;
  }

  #moveKinematic(i: number, alpha: number): void {
    const { targetPosition: tp, targetRotation: tr } = this, pp = this.#previousPosition, pr = this.#previousRotation;
    const i3 = i * 3, i4 = i * 4;
    const dot = pr[i4] * tr[i4] + pr[i4 + 1] * tr[i4 + 1] + pr[i4 + 2] * tr[i4 + 2] + pr[i4 + 3] * tr[i4 + 3];
    for (let k = 0; k < 3; k++) framePosition[k] = pp[i3 + k] + (tp[i3 + k] - pp[i3 + k]) * alpha;
    for (let k = 0; k < 4; k++) frameRotation[k] = pr[i4 + k] * (dot < 0 ? alpha - 1 : 1 - alpha) + tr[i4 + k] * alpha;
    quatNormalize(frameRotation, 0);
    writeTransform(this.#ammo.HEAPF32, this.#bodies[i].world, framePosition, 0, frameRotation, 0);
  }

  /** 結果を読む。固定ステップに満たない端数の時間は、速度で先へ延ばして表示を滑らかにする */
  #read(ahead: number): void {
    const heap = this.#ammo.HEAPF32, { rigidBodies } = this.model, { bodyPosition: p, bodyRotation: r } = this;
    let broken = false;
    for (let i = 0; i < rigidBodies.length; i++) {
      const i3 = i * 3, i4 = i * 4;
      if (!isDynamic(rigidBodies[i])) {
        for (let k = 0; k < 3; k++) p[i3 + k] = this.targetPosition[i3 + k];
        for (let k = 0; k < 4; k++) r[i4 + k] = this.targetRotation[i4 + k];
        continue;
      }
      const { world, linear, angular } = this.#bodies[i];
      matToQuat(r, i4, heap, world, 4);
      for (let k = 0; k < 3; k++) p[i3 + k] = heap[world + 12 + k] + heap[linear + k] * ahead;
      if (ahead > 0) {
        const wx = heap[angular] * ahead / 2, wy = heap[angular + 1] * ahead / 2, wz = heap[angular + 2] * ahead / 2;
        frameRotation[0] = wx; frameRotation[1] = wy; frameRotation[2] = wz; frameRotation[3] = 1;
        quatMul(r, i4, frameRotation, 0, r, i4);
      }
      if (!Number.isFinite(p[i3] + p[i3 + 1] + p[i3 + 2] + r[i4] + r[i4 + 1] + r[i4 + 2] + r[i4 + 3])) broken = true;
      else quatNormalize(r, i4);
    }
    if (!broken) return;
    // 値が壊れた世界は元に戻らないので作り直す
    const { targetPosition, targetRotation } = this;
    this.#clear();
    this.#build();
    this.targetPosition.set(targetPosition);
    this.targetRotation.set(targetRotation);
    this.#restart();
    this.resetCount++;
  }

  /** 剛体が動かすボーンのワールド姿勢を書く。mode 2 の位置はボーン側（親から求めた値）を使い、剛体が離れすぎたら引き戻す */
  writeBone(bone: number, fkPosition: Float64Array, position: Float64Array, rotation: Float64Array): void {
    const i = this.driver[bone];
    this.#boneFromBody(i, framePosition, rotation, 0, bone * 4);
    if (this.model.rigidBodies[i].mode !== 2) {
      for (let k = 0; k < 3; k++) position[bone * 3 + k] = framePosition[k];
      return;
    }
    let distance = 0;
    for (let k = 0; k < 3; k++) {
      framePosition[k] = fkPosition[bone * 3 + k] - framePosition[k];
      position[bone * 3 + k] = fkPosition[bone * 3 + k];
      distance = Math.hypot(distance, framePosition[k]);
    }
    if (distance <= MAX_BONE_DRIFT) return;
    const heap = this.#ammo.HEAPF32, { world, interpolation, linear } = this.#bodies[i], pull = 1 - MAX_BONE_DRIFT / distance;
    let along = 0;
    for (let k = 0; k < 3; k++) {
      const d = framePosition[k] * pull;
      this.bodyPosition[i * 3 + k] += d;
      heap[world + 12 + k] += d;
      heap[interpolation + 12 + k] += d;
      framePosition[k] /= distance;
      along += framePosition[k] * heap[linear + k];
    }
    // ボーンから離れていく速度だけを消す。残すとジョイントのない剛体が加速し続ける
    if (along < 0) for (let k = 0; k < 3; k++) heap[linear + k] -= framePosition[k] * along;
  }

  /** 接触している剛体の組ごとに1回呼ぶ。depth はめり込みの深さ */
  forEachContact(callback: (a: number, b: number, depth: number) => void): void {
    const { dispatcher } = this.#live(), { getPointer } = this.#ammo;
    const indices = new Map(this.#bodies.map(({ body }, i) => [getPointer(body), i]));
    for (let m = 0, count = dispatcher.getNumManifolds(); m < count; m++) {
      const manifold = dispatcher.getManifoldByIndexInternal(m);
      let depth = 0;
      for (let k = 0, contacts = manifold.getNumContacts(); k < contacts; k++) depth = Math.max(depth, -manifold.getContactPoint(k).getDistance());
      if (depth <= 0) continue;
      const a = indices.get(getPointer(manifold.getBody0())), b = indices.get(getPointer(manifold.getBody1()));
      if (a !== undefined && b !== undefined) callback(Math.min(a, b), Math.max(a, b), depth);
    }
  }
}

function createBullet(ammo: Ammo) {
  const configuration = new ammo.btDefaultCollisionConfiguration();
  const dispatcher = new ammo.btCollisionDispatcher(configuration);
  const broadphase = new ammo.btDbvtBroadphase();
  const solver = new ammo.btSequentialImpulseConstraintSolver();
  return {
    configuration, dispatcher, broadphase, solver,
    world: new ammo.btDiscreteDynamicsWorld(dispatcher, broadphase, solver, configuration),
    vector: new ammo.btVector3(0, 0, 0), quaternion: new ammo.btQuaternion(0, 0, 0, 1),
    frameA: new ammo.btTransform(), frameB: new ammo.btTransform(),
  };
}

const framePosition = new Float64Array(3), frameRotation = new Float64Array(4), jointRotation = new Float64Array(4);

/** 剛体から見たジョイントの初期姿勢 */
export function jointFrame(model: PmxModel, joint: PmxJoint, index: number, position: Float64Array, rotation: Float64Array): void {
  const body = model.rigidBodies[index], jp = joint.position, bp = body.position;
  const q = new Float64Array(4);
  eulerYxzToQuat(q, 0, body.rotation[0], body.rotation[1], body.rotation[2]);
  eulerYxzToQuat(jointRotation, 0, joint.rotation[0], joint.rotation[1], joint.rotation[2]);
  rotateInv(position, 0, q, 0, finite(jp[0]) - finite(bp[0]), finite(jp[1]) - finite(bp[1]), finite(jp[2]) - finite(bp[2]));
  quatInvMul(rotation, 0, q, 0, jointRotation, 0);
}

/** 種類ごとの可動範囲。PMX 2.1 の種類は6軸の制限で近似する。下限 > 上限 の軸は自由に動く（Bulletの仕様） */
export function jointLimits(joint: PmxJoint): { linearMin: Vec3; linearMax: Vec3; angularMin: Vec3; angularMax: Vec3 } {
  const clean = (v: Vec3): Vec3 => [finite(v[0]), finite(v[1]), finite(v[2])];
  const linearMin = clean(joint.linearMin), linearMax = clean(joint.linearMax);
  const angularMin = clean(joint.angularMin), angularMax = clean(joint.angularMax), zero: Vec3 = [0, 0, 0];
  switch (joint.type) {
    case 2: return { linearMin: zero, linearMax: zero, angularMin: [1, 1, 1], angularMax: zero };
    case 3: return { linearMin: zero, linearMax: zero, angularMin, angularMax };
    case 4: return { linearMin: [linearMin[0], 0, 0], linearMax: [linearMax[0], 0, 0], angularMin: [angularMin[0], 0, 0], angularMax: [angularMax[0], 0, 0] };
    case 5: return { linearMin: zero, linearMax: zero, angularMin: [angularMin[0], 0, 0], angularMax: [angularMax[0], 0, 0] };
    default: return { linearMin, linearMax, angularMin, angularMax };
  }
}

function structureChanged(before: PmxModel, after: PmxModel): boolean {
  if (before.rigidBodies.length !== after.rigidBodies.length || before.joints.length !== after.joints.length || before.bones.length !== after.bones.length) return true;
  return after.rigidBodies.some((b, i) => {
    const a = before.rigidBodies[i];
    return a !== b && (a.bone !== b.bone || a.mode !== b.mode || isDynamic(a) !== isDynamic(b));
  }) || after.joints.some((b, i) => {
    const a = before.joints[i];
    return a !== b && (a.type !== b.type || a.bodyA !== b.bodyA || a.bodyB !== b.bodyB);
  });
}

function writeTransform(heap: Float32Array, o: number, p: Float64Array, i: number, q: Float64Array, j: number): void {
  const x = q[j], y = q[j + 1], z = q[j + 2], w = q[j + 3];
  heap[o] = 1 - 2 * (y * y + z * z); heap[o + 1] = 2 * (x * y - z * w); heap[o + 2] = 2 * (x * z + y * w);
  heap[o + 4] = 2 * (x * y + z * w); heap[o + 5] = 1 - 2 * (x * x + z * z); heap[o + 6] = 2 * (y * z - x * w);
  heap[o + 8] = 2 * (x * z - y * w); heap[o + 9] = 2 * (y * z + x * w); heap[o + 10] = 1 - 2 * (x * x + y * y);
  heap[o + 12] = p[i]; heap[o + 13] = p[i + 1]; heap[o + 14] = p[i + 2];
}
