/** ポーズを付けて見えている形を、モデルの初期の形にする。PMX Editor の「現在の状態でモデル形状を更新」にあたる。 */
import { BoneFlag, MorphType, WeightType } from "@pmxforge/core";
import type { PmxBone, PmxModel, PmxMorph, PmxVertices, Vec3, Vec4 } from "@pmxforge/core";
import { matToQuat, quatMul, quatMulInv, quatNormalize, rotateAdd, rotateInv } from "./math.ts";
import { applyPose, isRest } from "./pose.ts";
import type { Pose } from "./pose.ts";
import { ModelRuntime } from "./runtime.ts";
import { add, compose, same, subtract, transform, turnOf } from "./shape.ts";
import type { Linear } from "./shape.ts";

/**
 * 頂点、法線、ボーン、剛体、ジョイント、頂点とボーンのモーフを、今の形に合わせる。表情の強さと物理の揺れは入れない。
 * 結果をポーズなしで表示すると、今と同じ形に見える。動いていない所の値は、1ビットも変えない。
 */
export function bakePose(model: PmxModel, pose: Pose): PmxModel {
  if (isRest(pose)) return model;
  const runtime = new ModelRuntime(model), before = runtime.skinMatrices.slice();
  applyPose(runtime, pose);
  runtime.evaluate(0);
  const { skinMatrices: skin, boneWorldMatrices: world, bodyMatrices, shaped, shape } = runtime, { bones } = model;
  // 初めからIKで少し動いて見えるボーンもあるので、初期姿勢の表示と比べる
  const still = bones.map((_, b) => { for (let k = b * 16; k < b * 16 + 16; k++) if (Math.abs(skin[k] - before[k]) > 1e-6) return false; return true; });
  if (still.every(Boolean)) return model;

  const turns = bones.map((_, b) => rotation(world, b)), linears = shape?.linears, carried = shape?.carried;
  const baked = bakeBones(model, still, turns, (b) => column(world, b), (b, v) => transform(compose(turns[b], linears?.[b] ?? same), v));
  const skinner = new Skinner(model.vertices, still, skin, world);
  const morphs = model.morphs.map((morph): PmxMorph => {
    if (morph.type === MorphType.Vertex) return bakeVertexMorph(morph, model.vertices, skinner);
    if (morph.type !== MorphType.Bone || morph.offsets.every(({ bone }) => still[bone] ?? true)) return morph;
    return { ...morph, offsets: morph.offsets.map((offset) => {
      const { bone: b } = offset;
      if (still[b] ?? true) return offset;
      const { parent } = bones[b], q = quaternion(world, b), r = [...offset.rotation];
      quatMul(r, 0, q, 0, r, 0);
      quatMulInv(r, 0, r, 0, q, 0);
      return { ...offset, translation: transform(compose(turns[parent] ?? same, carried?.[b] ?? same), offset.translation), rotation: r as unknown as Vec4 };
    }) };
  });

  // 剛体とジョイントは、画面に出ている位置と向きにする
  const placed = model.rigidBodies.map((body, i) => {
    if (still[body.bone] ?? true) return body;
    return { ...body, size: shaped.rigidBodies[i].size, position: column(bodyMatrices, i), rotation: angles(rotation(bodyMatrices, i), body.rotation) };
  });
  const joints = model.joints.map((joint, i) => {
    const link = [joint.bodyA, joint.bodyB].find((b) => model.rigidBodies[b]) ?? -1, from = shaped.rigidBodies[link], b = model.rigidBodies[link]?.bone ?? -1;
    if (!from || (still[b] ?? true)) return joint;
    return { ...joint, position: add(column(bodyMatrices, link), transform(turns[b], subtract(shaped.joints[i].position, from.position))), rotation: angles(compose(turns[b], turnOf(joint.rotation)), joint.rotation) };
  });
  return { ...model, vertices: bakeVertices(model.vertices, skinner), bones: baked, morphs, rigidBodies: placed, joints };
}

/** 今の姿勢と表情での、頂点の位置。before は、初期姿勢の skinMatrices */
export function posedPositions({ model, skinMatrices: skin, boneWorldMatrices: world, morphedPositions }: ModelRuntime, before: Float32Array): Float32Array {
  const still = model.bones.map((_, b) => { for (let k = b * 16; k < b * 16 + 16; k++) if (Math.abs(skin[k] - before[k]) > 1e-6) return false; return true; });
  const out = morphedPositions.slice(), skinner = new Skinner(model.vertices, still, skin, world);
  for (let v = 0; v < model.vertices.count; v++) { const weights = skinner.weights(v); if (weights) out.set(skinner.point(v, weights, vectorAt(out, v)), v * 3); }
  return out;
}

const column = (m: Float32Array, i: number): Vec3 => [m[i * 16 + 12], m[i * 16 + 13], m[i * 16 + 14]];
const rotation = (m: Float32Array, i: number): Linear => Array.from({ length: 9 }, (_, k) => m[i * 16 + (k % 3) * 4 + Math.floor(k / 3)]);
/** 行列は列優先なので、行優先として読むと逆回転になる */
function quaternion(m: Float32Array, i: number): number[] {
  const q = [0, 0, 0, 1];
  matToQuat(q, 0, m, i * 16, 4);
  quatNormalize(q, 0);
  return [-q[0], -q[1], -q[2], q[3]];
}
/** Ry Rx Rz の角度。向きが変わっていなければ、元の数字のままにする */
function angles(m: Linear, now: Vec3): Vec3 {
  if (turnOf(now).every((v, k) => Math.abs(v - m[k]) < 1e-6)) return now;
  const x = Math.asin(Math.max(-1, Math.min(1, -m[5])));
  return Math.abs(m[5]) < 0.999999 ? [x, Math.atan2(m[2], m[8]), Math.atan2(m[3], m[4])] : [x, Math.atan2(-m[6], m[0]), 0];
}
const unit = (v: Vec3): Vec3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

function bakeBones({ bones }: PmxModel, still: readonly boolean[], turns: readonly Linear[], at: (b: number) => Vec3, carry: (b: number, v: Vec3) => Vec3): readonly PmxBone[] {
  // IKのボーンは、届く先にぴったり置く。ずれていると、ポーズを戻した途端に足が引かれて形が変わる
  const shifts = bones.map(({ ik, flags }, b): Vec3 | null => (ik && flags & BoneFlag.Ik && bones[ik.target] && [b, ik.target, ...ik.links.map((l) => l.bone)].some((i) => still[i] === false)
    ? subtract(still[ik.target] ? bones[ik.target].position : at(ik.target), still[b] ? bones[b].position : at(b)) : null));
  /** IKのボーンに付いているボーンも、一緒にずらす */
  const shift = (b: number): Vec3 | null => { for (let i = b, n = 0; bones[i] && n <= bones.length; i = bones[i].parent, n++) if (shifts[i]) return shifts[i]; return null; };
  return bones.map((bone, b) => {
    const by = shift(b), moved = by !== null && Math.hypot(...by) > 1e-6;
    if (still[b]) return moved ? { ...bone, position: add(bone.position, by) } : bone;
    const position = moved ? add(at(b), by) : at(b), { localAxis } = bone;
    let axis = localAxis;
    if (localAxis) {
      const x = unit(carry(b, localAxis.x)), z = transform(turns[b], localAxis.z), along = x[0] * z[0] + x[1] * z[1] + x[2] * z[2];
      axis = { x, z: unit([z[0] - x[0] * along, z[1] - x[1] * along, z[2] - x[2] * along]) };
    }
    return { ...bone, position, tailOffset: bone.tailOffset && carry(b, bone.tailOffset), fixedAxis: bone.fixedAxis && unit(carry(b, bone.fixedAxis)), localAxis: axis };
  });
}

/** 描画のシェーダー（render/src/shaders.ts の skin）と同じ式で、頂点を動かす */
class Skinner {
  readonly #vertices: PmxVertices;
  readonly #still: readonly boolean[];
  /** 行列と、姿勢だけの回転。動いていないボーンと、ないボーンは、動かさない行列にする */
  readonly #m: Float32Array;
  readonly #q: Float64Array;
  constructor(vertices: PmxVertices, still: readonly boolean[], skin: Float32Array, world: Float32Array) {
    this.#vertices = vertices;
    this.#still = still;
    const m = this.#m = new Float32Array((still.length + 1) * 16), q = this.#q = new Float64Array((still.length + 1) * 4);
    for (let i = 0; i <= still.length; i++) {
      if (i > 0 && !still[i - 1]) { m.set(skin.subarray(i * 16 - 16, i * 16), i * 16); q.set(quaternion(world, i - 1), i * 4); }
      else { m[i * 16] = m[i * 16 + 5] = m[i * 16 + 10] = m[i * 16 + 15] = 1; q[i * 4 + 3] = 1; }
    }
  }

  #slot(v: number, k: number): number { const b = this.#vertices.boneIndices[v * 4 + k]; return b >= 0 && b < this.#still.length ? b + 1 : 0; }
  /** 頂点に効くボーンと強さ。どれも動いていなければ null */
  weights(v: number): readonly (readonly [slot: number, weight: number])[] | null {
    const { boneWeights: w, weightTypes } = this.#vertices, type = weightTypes[v], count = type === WeightType.BDEF1 ? 1 : type === WeightType.BDEF2 || type === WeightType.SDEF ? 2 : 4;
    const list: [number, number][] = [];
    for (let k = 0; k < count; k++) list.push([this.#slot(v, k), count === 1 ? 1 : count === 2 && k === 1 ? 1 - w[v * 4] : w[v * 4 + k]]);
    const used = list.filter(([, x]) => x !== 0), total = used.reduce((sum, [, x]) => sum + x, 0);
    if (total === 0 || used.every(([s]) => s === 0 || this.#still[s - 1])) return null;
    return (count === 4 ? used : list).map(([s, x]) => [s, x / total]);
  }

  affine(slot: number, p: Vec3): Vec3 {
    const m = this.#m, o = slot * 16;
    return add(this.linear(slot, p), [m[o + 12], m[o + 13], m[o + 14]]);
  }
  linear(slot: number, [x, y, z]: Vec3): Vec3 {
    const m = this.#m, o = slot * 16;
    return [m[o] * x + m[o + 4] * y + m[o + 8] * z, m[o + 1] * x + m[o + 5] * y + m[o + 9] * z, m[o + 2] * x + m[o + 6] * y + m[o + 10] * z];
  }
  /** 法線の行列（余因子行列）。軸ごとの倍率が違っても、面に垂直なままにする */
  #normal(slot: number, [x, y, z]: Vec3): Vec3 {
    const m = this.#m, o = slot * 16, [a, b, c, d, e, f, g, h, i] = [m[o], m[o + 1], m[o + 2], m[o + 4], m[o + 5], m[o + 6], m[o + 8], m[o + 9], m[o + 10]];
    return [(e * i - f * h) * x + (h * c - i * b) * y + (b * f - c * e) * z, (f * g - d * i) * x + (i * a - g * c) * y + (c * d - a * f) * z, (d * h - e * g) * x + (g * b - h * a) * y + (a * e - b * d) * z];
  }
  #blend(weights: readonly (readonly [number, number])[], at: (slot: number) => Vec3): Vec3 {
    const out = [0, 0, 0];
    for (const [slot, w] of weights) { const p = at(slot); for (let k = 0; k < 3; k++) out[k] += w * p[k]; }
    return out as unknown as Vec3;
  }
  /** 回転を取り除き、大きさの分だけを混ぜる */
  #stretched(weights: readonly (readonly [number, number])[], at: (slot: number) => Vec3): Vec3 {
    return this.#blend(weights, (slot) => { const out = [0, 0, 0]; rotateInv(out, 0, this.#q, slot * 4, ...at(slot)); return out as unknown as Vec3; });
  }

  point(v: number, weights: readonly (readonly [number, number])[], p: Vec3): Vec3 {
    const type = this.#vertices.weightTypes[v], out = [0, 0, 0];
    if (type === WeightType.SDEF && this.#vertices.sdef) {
      const [c, r0, r1] = this.sdef(v), [[s0, w0], [s1, w1]] = weights, center: Vec3 = [0, 1, 2].map((k) => r0[k] * w0 + r1[k] * w1) as unknown as Vec3;
      const a = this.affine(s0, [0, 1, 2].map((k) => c[k] + (r0[k] - center[k]) / 2) as unknown as Vec3), b = this.affine(s1, [0, 1, 2].map((k) => c[k] + (r1[k] - center[k]) / 2) as unknown as Vec3);
      const from = subtract(p, c);
      rotateAdd(out, 0, this.#spin(v, weights), 0, ...this.#stretched(weights, (s) => this.linear(s, from)), a[0] * w0 + b[0] * w1, a[1] * w0 + b[1] * w1, a[2] * w0 + b[2] * w1);
      return out as unknown as Vec3;
    }
    if (type !== WeightType.QDEF) return this.#blend(weights, (s) => this.affine(s, p));
    const { real, dual } = this.#dual(weights), [x, y, z, w] = real, [a, b, c, d] = dual;
    rotateAdd(out, 0, real, 0, ...this.#stretched(weights, (s) => this.linear(s, p)),
      2 * (w * a - d * x + y * c - z * b), 2 * (w * b - d * y + z * a - x * c), 2 * (w * c - d * z + x * b - y * a));
    return out as unknown as Vec3;
  }
  normal(v: number, weights: readonly (readonly [number, number])[], n: Vec3): Vec3 {
    const type = this.#vertices.weightTypes[v];
    if (type !== WeightType.QDEF && !(type === WeightType.SDEF && this.#vertices.sdef)) return unit(this.#blend(weights, (s) => this.#normal(s, n)));
    const out = [0, 0, 0];
    rotateAdd(out, 0, this.#spin(v, weights), 0, ...this.#stretched(weights, (s) => this.#normal(s, n)), 0, 0, 0);
    return unit(out as unknown as Vec3);
  }
  sdef(v: number): [Vec3, Vec3, Vec3] {
    const s = this.#vertices.sdef!, at = v * 9;
    return [[s[at], s[at + 1], s[at + 2]], [s[at + 3], s[at + 4], s[at + 5]], [s[at + 6], s[at + 7], s[at + 8]]];
  }
  #spin(v: number, weights: readonly (readonly [number, number])[]): number[] {
    return this.#vertices.weightTypes[v] === WeightType.QDEF ? this.#dual(weights).real : slerp(this.#turn(weights[0][0]), this.#turn(weights[1][0]), weights[1][1]);
  }
  #turn(slot: number): number[] { return [...this.#q.subarray(slot * 4, slot * 4 + 4)]; }
  #dual(weights: readonly (readonly [number, number])[]): { real: number[]; dual: number[] } {
    const real = [0, 0, 0, 0], dual = [0, 0, 0, 0], first = this.#turn(weights[0][0]);
    for (const [slot, weight] of weights) {
      const q = this.#turn(slot), w = first.reduce((sum, x, k) => sum + x * q[k], 0) < 0 ? -weight : weight, [x, y, z] = this.affine(slot, [0, 0, 0]), half = [x / 2, y / 2, z / 2, 0];
      quatMul(half, 0, half, 0, q, 0);
      for (let k = 0; k < 4; k++) { real[k] += w * q[k]; dual[k] += w * half[k]; }
    }
    const size = Math.max(1e-6, Math.hypot(...real));
    return { real: real.map((x) => x / size), dual: dual.map((x) => x / size) };
  }
}
function slerp(a: number[], b: number[], t: number): number[] {
  const d = a.reduce((sum, x, k) => sum + x * b[k], 0), near = Math.min(1, Math.abs(d)), angle = Math.acos(near);
  const [s, e] = near > 0.9995 ? [1 - t, t] : [Math.sin((1 - t) * angle) / Math.sin(angle), Math.sin(t * angle) / Math.sin(angle)];
  const q = a.map((x, k) => s * x + (d < 0 ? -e : e) * b[k]);
  quatNormalize(q, 0);
  return q;
}

const vectorAt = (list: Float32Array, i: number): Vec3 => [list[i * 3], list[i * 3 + 1], list[i * 3 + 2]];
function bakeVertices(vertices: PmxVertices, skinner: Skinner): PmxVertices {
  const positions = vertices.positions.slice(), normals = vertices.normals.slice(), sdef = vertices.sdef?.slice() ?? null;
  for (let v = 0; v < vertices.count; v++) {
    const weights = skinner.weights(v);
    if (!weights) continue;
    positions.set(skinner.point(v, weights, vectorAt(positions, v)), v * 3);
    const n = vectorAt(normals, v);
    if (Math.hypot(...n) > 1e-6) normals.set(skinner.normal(v, weights, n), v * 3);
    if (!sdef || vertices.weightTypes[v] !== WeightType.SDEF) continue;
    // 曲げの中心は両方のボーンの間に、両端はそれぞれのボーンに付いていく
    const [c, r0, r1] = skinner.sdef(v), [[s0, w0], [s1, w1]] = weights, a = skinner.affine(s0, c), b = skinner.affine(s1, c);
    sdef.set([...a.map((x, k) => x * w0 + b[k] * w1), ...skinner.affine(s0, r0), ...skinner.affine(s1, r1)], v * 9);
  }
  return { ...vertices, positions, normals, sdef };
}
/** 表情で頂点が動く向きと量も、曲げた分だけ回して伸ばす */
function bakeVertexMorph(morph: Extract<PmxMorph, { type: 1 | 3 | 4 | 5 | 6 | 7 }>, { positions, count }: PmxVertices, skinner: Skinner): PmxMorph {
  const { indices } = morph.offsets, values = morph.offsets.values.slice();
  let changed = false;
  indices.forEach((v, i) => {
    const weights = v >= 0 && v < count ? skinner.weights(v) : null;
    if (!weights) return;
    const p = vectorAt(positions, v);
    values.set(subtract(skinner.point(v, weights, add(p, vectorAt(values, i))), skinner.point(v, weights, p)), i * 3);
    changed = true;
  });
  return changed ? { ...morph, offsets: { indices, values } } : morph;
}
