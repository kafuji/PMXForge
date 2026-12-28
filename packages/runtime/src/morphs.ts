import { MorphType } from "@pmxforge/core";
import type { PmxMaterial, PmxMaterialOffset, PmxModel, PmxMorph, Vec3, Vec4 } from "@pmxforge/core";
import { finite, quatMul, quatNormalize, quatScale } from "./math.ts";

/** 材質モーフを当てた後の値 */
export interface EvaluatedMaterial {
  readonly diffuse: Vec4;
  readonly specular: Vec3;
  readonly specularPower: number;
  readonly ambient: Vec3;
  readonly edgeColor: Vec4;
  readonly edgeSize: number;
  /** 乗算（初期値1） */
  readonly textureTint: Vec4;
  readonly sphereTint: Vec4;
  readonly toonTint: Vec4;
  /** 加算（初期値0） */
  readonly textureAdd: Vec4;
  readonly sphereAdd: Vec4;
  readonly toonAdd: Vec4;
}

const ONE: Vec4 = [1, 1, 1, 1], ZERO: Vec4 = [0, 0, 0, 0];
const MAX_GROUP_STEPS = 20000;

export class Morphs {
  model: PmxModel;
  positions: Float32Array;
  positionsVersion = 0;
  uvs: Float32Array;
  uvsVersion = 0;
  materials: EvaluatedMaterial[];
  materialsVersion = 0;
  boneTranslation: Float64Array;
  boneRotation: Float64Array;
  hasBoneMorph = false;

  /** グループを展開した後の重み */
  #weights: Float64Array;
  /** 前回当てた重み */
  #applied: Float64Array;
  #byType: { vertex: number[]; uv: number[]; bone: number[]; material: number[]; group: number[] };
  #visiting: Uint8Array;
  #groupSteps = 0;
  #morphedMaterials = new Set<number>();

  constructor(model: PmxModel) {
    this.model = model;
    this.positions = model.vertices.positions.slice();
    this.uvs = model.vertices.uvs.slice();
    this.materials = model.materials.map(plainMaterial);
    this.boneTranslation = new Float64Array(model.bones.length * 3);
    this.boneRotation = identityRotations(model.bones.length);
    this.#weights = new Float64Array(model.morphs.length);
    this.#applied = new Float64Array(model.morphs.length);
    this.#visiting = new Uint8Array(model.morphs.length);
    this.#byType = classify(model.morphs);
  }

  updateModel(model: PmxModel): void {
    const before = this.model;
    if (model === before) return;
    this.model = model;
    const morphsChanged = model.morphs !== before.morphs, bonesChanged = model.bones.length !== before.bones.length;
    if (model.vertices.positions !== before.vertices.positions || model.vertices.uvs !== before.vertices.uvs || morphsChanged) {
      // 当てたモーフの内容が変わったかもしれないので、元の形からやり直す
      const usesVertex = this.#active(this.#byType.vertex), usesUv = this.#active(this.#byType.uv);
      if (model.vertices.positions !== before.vertices.positions || usesVertex) {
        this.positions = copyInto(this.positions, model.vertices.positions);
        this.positionsVersion++;
      }
      if (model.vertices.uvs !== before.vertices.uvs || usesUv) {
        this.uvs = copyInto(this.uvs, model.vertices.uvs);
        this.uvsVersion++;
      }
      for (const i of this.#byType.vertex) this.#applied[i] = 0;
      for (const i of this.#byType.uv) this.#applied[i] = 0;
    }
    if (model.materials !== before.materials) {
      const same = model.materials.length === before.materials.length;
      if (!same) this.materials = model.materials.map(plainMaterial);
      for (let i = 0; i < model.materials.length; i++) {
        if (same && model.materials[i] === before.materials[i]) continue;
        this.materials[i] = plainMaterial(model.materials[i]);
      }
      this.materialsVersion++;
      if (this.#morphedMaterials.size) this.#applyMaterials();
    }
    if (morphsChanged || bonesChanged) {
      if (this.#morphedMaterials.size) {
        for (const i of this.#morphedMaterials) if (model.materials[i]) this.materials[i] = plainMaterial(model.materials[i]);
        this.#morphedMaterials.clear();
        this.materialsVersion++;
      }
      this.boneTranslation = new Float64Array(model.bones.length * 3);
      this.boneRotation = identityRotations(model.bones.length);
      this.hasBoneMorph = false;
      const applied = this.#applied, old = this.#byType;
      this.#byType = classify(model.morphs);
      this.#weights = new Float64Array(model.morphs.length);
      this.#applied = new Float64Array(model.morphs.length);
      this.#visiting = new Uint8Array(model.morphs.length);
      // 頂点とUVは差し替えていなければ当てたままなので引き継ぐ
      if (!morphsChanged) for (const i of [...old.vertex, ...old.uv]) this.#applied[i] = applied[i];
    }
  }

  /** グループを展開した後の、モーフごとの強さ。グループ自身は0 */
  get leafWeights(): Float64Array { return this.#weights; }

  #active(list: number[]): boolean {
    return list.some((i) => this.#applied[i] !== 0);
  }

  evaluate(input: Float32Array): void {
    const { morphs } = this.model, weights = this.#weights, applied = this.#applied, types = this.#byType;
    for (let i = 0; i < morphs.length; i++) weights[i] = morphs[i].type === MorphType.Group ? 0 : finite(input[i]);
    this.#groupSteps = 0;
    for (const i of types.group) { const w = finite(input[i]); if (w !== 0) this.#expandGroup(i, w); }

    if (changed(types.vertex, weights, applied)) {
      this.#applyOffsets(types.vertex, this.positions, this.model.vertices.positions, 3, 3);
      this.positionsVersion++;
    }
    if (changed(types.uv, weights, applied)) {
      this.#applyOffsets(types.uv, this.uvs, this.model.vertices.uvs, 2, 4);
      this.uvsVersion++;
    }
    if (changed(types.bone, weights, applied)) this.#applyBones();
    if (changed(types.material, weights, applied)) this.#applyMaterials();
    applied.set(weights);
  }

  #expandGroup(index: number, weight: number): void {
    const morph = this.model.morphs[index];
    if (morph.type !== MorphType.Group || this.#visiting[index]) return;
    this.#visiting[index] = 1;
    for (const { morph: child, weight: ratio } of morph.offsets) {
      const target = this.model.morphs[child], w = weight * finite(ratio);
      // 入れ子が指数的に膨らむ壊れたデータで止まらないようにする
      if (!target || w === 0 || ++this.#groupSteps > MAX_GROUP_STEPS) continue;
      if (target.type === MorphType.Group) this.#expandGroup(child, w);
      else this.#weights[child] += w;
    }
    this.#visiting[index] = 0;
  }

  /** 触った頂点を元の値に戻してから足し直す。差分の引き算はしないので誤差が残らない */
  #applyOffsets(list: number[], out: Float32Array, base: Float32Array, size: number, stride: number): void {
    const { morphs } = this.model, weights = this.#weights, applied = this.#applied;
    for (const i of list) {
      if (applied[i] === 0 && weights[i] === 0) continue;
      const { indices } = morphs[i].offsets as { indices: Int32Array };
      for (let k = 0; k < indices.length; k++) {
        const v = indices[k] * size;
        if (v < 0 || v + size > base.length) continue;
        for (let c = 0; c < size; c++) out[v + c] = base[v + c];
      }
    }
    for (const i of list) {
      const w = weights[i];
      if (w === 0) continue;
      const { indices, values } = morphs[i].offsets as { indices: Int32Array; values: Float32Array };
      for (let k = 0; k < indices.length; k++) {
        const v = indices[k] * size;
        if (v < 0 || v + size > base.length) continue;
        for (let c = 0; c < size; c++) out[v + c] += values[k * stride + c] * w;
      }
    }
  }

  #applyBones(): void {
    const { morphs, bones } = this.model, t = this.boneTranslation, r = this.boneRotation;
    t.fill(0);
    for (let i = 0; i < r.length; i++) r[i] = i % 4 === 3 ? 1 : 0;
    this.hasBoneMorph = false;
    for (const i of this.#byType.bone) {
      const w = this.#weights[i], morph = morphs[i];
      if (w === 0 || morph.type !== MorphType.Bone) continue;
      this.hasBoneMorph = true;
      for (const offset of morph.offsets) {
        const b = offset.bone;
        if (!bones[b]) continue;
        for (let k = 0; k < 3; k++) t[b * 3 + k] += finite(offset.translation[k]) * w;
        for (let k = 0; k < 4; k++) scratch[k] = offset.rotation[k];
        quatNormalize(scratch, 0);
        quatScale(scratch, 0, scratch, 0, w);
        quatMul(r, b * 4, r, b * 4, scratch, 0);
      }
    }
  }

  #applyMaterials(): void {
    const { materials, morphs } = this.model, touched = new Map<number, { material: PmxMaterialOffset; weight: number }[]>();
    for (const i of this.#byType.material) {
      const weight = this.#weights[i], morph = morphs[i];
      if (weight === 0 || morph?.type !== MorphType.Material) continue;
      for (const material of morph.offsets) {
        const add = (index: number) => {
          if (!materials[index]) return;
          const list = touched.get(index);
          if (list) list.push({ material, weight }); else touched.set(index, [{ material, weight }]);
        };
        if (material.material === -1) for (let k = 0; k < materials.length; k++) add(k);
        else add(material.material);
      }
    }
    for (const i of this.#morphedMaterials) if (!touched.has(i) && materials[i]) this.materials[i] = plainMaterial(materials[i]);
    for (const [i, offsets] of touched) this.materials[i] = morphMaterial(materials[i], offsets);
    this.#morphedMaterials = new Set(touched.keys());
    this.materialsVersion++;
  }
}

const scratch = new Float64Array(4);

function identityRotations(count: number): Float64Array {
  const r = new Float64Array(count * 4);
  for (let i = 3; i < r.length; i += 4) r[i] = 1;
  return r;
}

function copyInto(target: Float32Array, source: Float32Array): Float32Array {
  if (target.length !== source.length) return source.slice();
  target.set(source);
  return target;
}

function changed(list: number[], a: Float64Array, b: Float64Array): boolean {
  for (let k = 0; k < list.length; k++) if (a[list[k]] !== b[list[k]]) return true;
  return false;
}

function classify(morphs: readonly PmxMorph[]) {
  const pick = (type: number) => morphs.flatMap((m, i) => (m.type === type ? [i] : []));
  return {
    vertex: pick(MorphType.Vertex), uv: pick(MorphType.Uv), bone: pick(MorphType.Bone),
    material: pick(MorphType.Material), group: pick(MorphType.Group),
  };
}

function plainMaterial(m: PmxMaterial): EvaluatedMaterial {
  return {
    diffuse: m.diffuse, specular: m.specular, specularPower: m.specularPower, ambient: m.ambient, edgeColor: m.edgeColor, edgeSize: m.edgeSize,
    textureTint: ONE, sphereTint: ONE, toonTint: ONE, textureAdd: ZERO, sphereAdd: ZERO, toonAdd: ZERO,
  };
}

/** 乗算をすべて掛けてから加算を足す */
function morphMaterial(base: PmxMaterial, offsets: { material: PmxMaterialOffset; weight: number }[]): EvaluatedMaterial {
  const scale = (pick: (o: PmxMaterialOffset) => number) =>
    offsets.reduce((v, { material: o, weight }) => (o.operation === 0 ? v * (1 + (finite(pick(o), 1) - 1) * weight) : v), 1);
  const add = (pick: (o: PmxMaterialOffset) => number) =>
    offsets.reduce((v, { material: o, weight }) => (o.operation === 0 ? v : v + finite(pick(o)) * weight), 0);
  const number = (value: number, pick: (o: PmxMaterialOffset) => number) => value * scale(pick) + add(pick);
  const vector = <T extends Vec3 | Vec4>(value: T, pick: (o: PmxMaterialOffset) => T) =>
    value.map((v, k) => number(v, (o) => pick(o)[k])) as unknown as T;
  const tint = (pick: (o: PmxMaterialOffset) => Vec4) => ONE.map((_, k) => scale((o) => pick(o)[k])) as unknown as Vec4;
  const sum = (pick: (o: PmxMaterialOffset) => Vec4) => ONE.map((_, k) => add((o) => pick(o)[k])) as unknown as Vec4;
  return {
    diffuse: vector(base.diffuse, (o) => o.diffuse),
    specular: vector(base.specular, (o) => o.specular),
    specularPower: number(base.specularPower, (o) => o.specularPower),
    ambient: vector(base.ambient, (o) => o.ambient),
    edgeColor: vector(base.edgeColor, (o) => o.edgeColor),
    edgeSize: number(base.edgeSize, (o) => o.edgeSize),
    textureTint: tint((o) => o.textureTint), sphereTint: tint((o) => o.sphereTint), toonTint: tint((o) => o.toonTint),
    textureAdd: sum((o) => o.textureTint), sphereAdd: sum((o) => o.sphereTint), toonAdd: sum((o) => o.toonTint),
  };
}
