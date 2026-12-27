import type { PmxModel } from "@pmxforge/core";
import { eulerYxzToQuat, quatMul, rotateAdd, writeMatrix } from "./math.ts";
import { Morphs } from "./morphs.ts";
import type { EvaluatedMaterial } from "./morphs.ts";
import type { PhysicsWorld } from "./physics.ts";
import { same, shapeModel } from "./shape.ts";
import type { Scales, Shaped } from "./shape.ts";
import { bodyOffset, Skeleton } from "./skeleton.ts";

/** 1つのモデルの姿勢を計算する。出力の配列は使い回し、updateModel の後だけ差し替わることがある。 */
export class ModelRuntime {
  #model: PmxModel;
  #skeleton: Skeleton;
  #morphs: Morphs;
  #physics: PhysicsWorld | null = null;
  #restOffset: Float64Array;
  #restRotation: Float64Array;
  /** ボーンの大きさを変えていなければ null */
  #shape: Shaped | null = null;

  /** ボーンごとに移動3・回転4（四元数xyzw） */
  poseTranslations: Float32Array;
  poseRotations: Float32Array;
  morphWeights: Float32Array;
  /** ボーン番号ごとのIKの有効・無効（1: 有効）。IKでないボーンの値は使わない */
  ikEnabled: Uint8Array;
  /** ボーンの大きさ。中身を変えずに、丸ごと差し替えること */
  scales: Scales = noScales;
  #shapedBy: Scales = noScales;
  /** モーションの表示切替。描画側が見る */
  visible = true;

  boneWorldMatrices: Float32Array;
  skinMatrices: Float32Array;
  bodyMatrices: Float32Array;

  constructor(model: PmxModel) {
    this.#model = model;
    const bones = model.bones.length;
    this.#skeleton = new Skeleton(model.bones);
    this.#morphs = new Morphs(model);
    this.poseTranslations = new Float32Array(bones * 3);
    this.poseRotations = new Float32Array(bones * 4);
    this.ikEnabled = new Uint8Array(bones);
    this.morphWeights = new Float32Array(model.morphs.length);
    this.boneWorldMatrices = new Float32Array(bones * 16);
    this.skinMatrices = new Float32Array(bones * 16);
    [this.#restOffset, this.#restRotation] = restBodies(model);
    this.bodyMatrices = new Float32Array(model.rigidBodies.length * 16);
    this.resetPose();
    this.evaluate(0);
  }

  get model(): PmxModel { return this.#model; }
  /** 大きさを当てたあとの、ボーン・剛体・ジョイント。頂点は model と同じ */
  get shaped(): PmxModel { return this.#shape?.model ?? this.#model; }
  /** 大きさによる、ボーンごとの形の変え方。変えていなければ null */
  get shape(): Shaped | null { return this.#shape; }
  get physics(): PhysicsWorld | null { return this.#physics; }
  get morphedPositions(): Float32Array { return this.#morphs.positions; }
  get positionsVersion(): number { return this.#morphs.positionsVersion; }
  get morphedUvs(): Float32Array { return this.#morphs.uvs; }
  get uvsVersion(): number { return this.#morphs.uvsVersion; }
  get materials(): readonly EvaluatedMaterial[] { return this.#morphs.materials; }
  get materialsVersion(): number { return this.#morphs.materialsVersion; }

  /** ボーン・モーフ・IK切替を初期状態に戻す */
  resetPose(): void {
    this.poseTranslations.fill(0);
    for (let i = 0; i < this.poseRotations.length; i++) this.poseRotations[i] = i % 4 === 3 ? 1 : 0;
    this.morphWeights.fill(0);
    this.ikEnabled.fill(1);
    this.scales = noScales;
    this.visible = true;
  }

  /** 編集後のモデルに差し替え、出力も計算し直す。つないでいる物理にも反映する */
  updateModel(model: PmxModel): void {
    const before = this.#model;
    if (model === before) return;
    this.#model = model;
    if (model.bones !== before.bones) {
      const map = matchByName(before.bones, model.bones);
      if (map) {
        this.poseTranslations = remap(this.poseTranslations, map, [0, 0, 0]);
        this.poseRotations = remap(this.poseRotations, map, [0, 0, 0, 1]);
        this.ikEnabled = remap(this.ikEnabled, map, [1]);
        this.scales = new Map([...map].flatMap((from, i) => (this.scales.has(from) ? [[i, this.scales.get(from)!] as const] : [])));
      }
      if (model.bones.length !== before.bones.length) {
        this.boneWorldMatrices = new Float32Array(model.bones.length * 16);
        this.skinMatrices = new Float32Array(model.bones.length * 16);
      }
    }
    if (model.morphs !== before.morphs) {
      const map = matchByName(before.morphs, model.morphs);
      if (map) this.morphWeights = remap(this.morphWeights, map, [0]);
    }
    if (model.rigidBodies.length !== before.rigidBodies.length) this.bodyMatrices = new Float32Array(model.rigidBodies.length * 16);
    this.#morphs.updateModel(model);
    this.#reshape(before);
    this.evaluate(0);
  }

  /** 大きさを変えた形を作り直し、骨組みと物理に伝える */
  #reshape(before: PmxModel): void {
    const { scales } = this, old = this.#shape?.model ?? before;
    this.#shapedBy = scales;
    this.#shape = scales.size > 0 ? shapeModel(this.#model, scales) : null;
    const { shaped } = this;
    if (shaped.bones !== old.bones) this.#skeleton = new Skeleton(shaped.bones);
    if (shaped.rigidBodies !== old.rigidBodies || shaped.bones !== old.bones) [this.#restOffset, this.#restRotation] = restBodies(shaped);
    this.#physics?.updateModel(shaped);
  }

  /** 物理をつなぐ。剛体は次の evaluate のボーン姿勢から始まる。null で止める（破棄は呼び出し側が行う） */
  setPhysics(physics: PhysicsWorld | null): void {
    this.#physics = physics;
    physics?.updateModel(this.shaped);
    physics?.reset();
  }

  /** 姿勢と物理を一時だけ替えて run を動かし、元に戻す。画面の姿勢も揺れも変えずに、別の姿を撮るのに使う */
  aside<T>(physics: PhysicsWorld | null, run: () => T): T {
    const own = this.#physics, { visible, scales } = this, inputs = [this.poseTranslations, this.poseRotations, this.morphWeights, this.ikEnabled], kept = inputs.map((x) => x.slice());
    this.#physics = physics;
    physics?.updateModel(this.shaped);
    physics?.reset();
    try { return run(); } finally {
      inputs.forEach((x, i) => { x.set(kept[i]); });
      this.visible = visible;
      this.scales = scales;
      this.#physics = own;
      this.evaluate(0);
    }
  }

  /** 姿勢を計算する。deltaSeconds = 0 なら物理は進めず、今の揺れのまま表示する */
  evaluate(deltaSeconds: number): void {
    if (this.scales !== this.#shapedBy) this.#reshape(this.#model);
    const s = this.#skeleton, morphs = this.#morphs, physics = this.#physics;
    morphs.evaluate(this.morphWeights);
    s.begin(this.poseTranslations, this.poseRotations, morphs.boneTranslation, morphs.boneRotation, morphs.hasBoneMorph);
    s.solve("before", this.ikEnabled);
    s.updateWorld();
    if (physics) {
      physics.advance(s.worldRotation, s.worldPosition, deltaSeconds);
      for (let k = 0; k < s.count; k++) {
        const b = s.topological[k];
        s.updateBone(b);
        if (physics.driver[b] < 0) continue;
        physics.writeBone(b, s.worldPosition, s.worldPosition, s.worldRotation);
        s.drive(b);
      }
    }
    if (s.hasAfterPhysics) {
      s.solve("after", this.ikEnabled);
      s.updateWorld();
    }
    s.writeMatrices(this.boneWorldMatrices, this.skinMatrices);
    if (this.#shape) stretchSkin(this.skinMatrices, this.#model, this.#shape);
    this.#writeBodies();
  }

  #writeBodies(): void {
    const { rigidBodies, bones } = this.#model, out = this.bodyMatrices, physics = this.#physics;
    const { worldPosition: wp, worldRotation: wr } = this.#skeleton, o = this.#restOffset, r = this.#restRotation;
    for (let i = 0; i < rigidBodies.length; i++) {
      const i3 = i * 3, i4 = i * 4, b = rigidBodies[i].bone;
      if (physics) {
        const p = physics.bodyPosition;
        writeMatrix(out, i * 16, physics.bodyRotation, i4, p[i3], p[i3 + 1], p[i3 + 2]);
      } else if (bones[b]) {
        rotateAdd(position, 0, wr, b * 4, o[i3], o[i3 + 1], o[i3 + 2], wp[b * 3], wp[b * 3 + 1], wp[b * 3 + 2]);
        quatMul(rotation, 0, wr, b * 4, r, i4);
        writeMatrix(out, i * 16, rotation, 0, position[0], position[1], position[2]);
      } else writeMatrix(out, i * 16, r, i4, o[i3], o[i3 + 1], o[i3 + 2]);
    }
  }
}

const noScales: Scales = new Map();
/** 元の形の頂点に当てる行列にする。大きさを変えてから、姿勢を当てるのと同じ */
function stretchSkin(skin: Float32Array, { bones }: PmxModel, { model, linears }: Shaped): void {
  linears.forEach((m, b) => {
    if (m === same && model.bones[b] === bones[b]) return;
    const at = b * 16, s = skin.slice(at, at + 16), from = bones[b].position, to = model.bones[b].position;
    const offset = [0, 1, 2].map((r) => to[r] - m[r * 3] * from[0] - m[r * 3 + 1] * from[1] - m[r * 3 + 2] * from[2]);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) skin[at + c * 4 + r] = s[r] * m[c] + s[r + 4] * m[c + 3] + s[r + 8] * m[c + 6];
      skin[at + 12 + r] = s[r] * offset[0] + s[r + 4] * offset[1] + s[r + 8] * offset[2] + s[r + 12];
    }
  });
}

const position = new Float64Array(3), rotation = new Float64Array(4);

function restBodies(model: PmxModel): [Float64Array, Float64Array] {
  const offset = new Float64Array(model.rigidBodies.length * 3), rotations = new Float64Array(model.rigidBodies.length * 4);
  model.rigidBodies.forEach((body, i) => {
    bodyOffset(model, i, offset);
    eulerYxzToQuat(rotations, i * 4, body.rotation[0], body.rotation[1], body.rotation[2]);
  });
  return [offset, rotations];
}

/** 新しい番号 → 古い番号。並びがそのままなら null。同名は出てきた順に対応させ、同じ位置での改名は同じものとみなす */
function matchByName(before: readonly { name: string }[], after: readonly { name: string }[]): Int32Array | null {
  if (before.length === after.length && after.every((item, i) => item.name === before[i].name)) return null;
  const byName = new Map<string, number[]>();
  before.forEach(({ name }, i) => { const list = byName.get(name); if (list) list.push(i); else byName.set(name, [i]); });
  const map = Int32Array.from(after, ({ name }) => byName.get(name)?.shift() ?? -1);
  if (before.length === after.length) {
    const used = new Set(map);
    map.forEach((from, i) => { if (from < 0 && !used.has(i)) map[i] = i; });
  }
  return map.every((from, i) => from === i) && before.length === after.length ? null : map;
}

function remap<T extends Float32Array | Uint8Array>(source: T, map: Int32Array, initial: readonly number[]): T {
  const size = initial.length, out = new (source.constructor as new (length: number) => T)(map.length * size);
  map.forEach((from, i) => { for (let k = 0; k < size; k++) out[i * size + k] = from < 0 ? initial[k] : source[from * size + k]; });
  return out;
}
