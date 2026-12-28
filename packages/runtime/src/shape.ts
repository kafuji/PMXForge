/**
 * ボーンの大きさ。初期姿勢の形のほうを先に変え、その上でポーズを当てる。
 * 姿勢の行列に倍率を混ぜないので、曲げても形がゆがまず、IK・付与・物理はそのまま動く。
 */
import { BoneFlag, boneAxes } from "@pmxforge/core";
import type { PmxBone, PmxModel, Vec3 } from "@pmxforge/core";

/** scale はボーンのローカル軸ごとの倍率。alone なら、子のボーンの大きさは変えない（位置は付いていく） */
export interface BoneScale { readonly scale: Vec3; readonly alone: boolean }
export type Scales = ReadonlyMap<number, BoneScale>;

/** 行優先の3x3 */
export type Linear = readonly number[];
export const same: Linear = [1, 0, 0, 0, 1, 0, 0, 0, 1];
export const compose = (a: Linear, b: Linear): Linear =>
  a === same ? b : b === same ? a : Array.from({ length: 9 }, (_, k) => { const r = k - k % 3, c = k % 3; return a[r] * b[c] + a[r + 1] * b[c + 3] + a[r + 2] * b[c + 6]; });
export const transform = (m: Linear, [x, y, z]: Vec3): Vec3 =>
  m === same ? [x, y, z] : [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

export interface Shaped {
  /** ボーン・剛体・ジョイントだけを、変えたあとの形にしたもの。頂点とモーフは元のまま */
  readonly model: PmxModel;
  /** ボーンごとの、形の変え方。初期姿勢での位置 p は、linear × (p − 元のボーンの位置) ＋ 新しい位置 に移る */
  readonly linears: readonly Linear[];
  /** 親から受け継いだ分だけの変え方。ボーンモーフの移動量に掛ける */
  readonly carried: readonly Linear[];
}

export function shapeModel(model: PmxModel, scales: Scales): Shaped {
  const { bones } = model, linears: Linear[] = [], carried: Linear[] = [], passed: Linear[] = [], positions: Vec3[] = [];
  const isOver = (top: number, bone: number) => { for (let i = bone, n = 0; bones[i] && n <= bones.length; i = bones[i].parent, n++) if (i === top) return true; return false; };

  const giver = (i: number) => { const { inherit, flags } = bones[i]; return inherit && flags & BoneFlag.InheritRotation && inherit.ratio > 0 && bones[inherit.parent] && !isOver(inherit.parent, i) ? inherit : null; };
  /** 子に伝えないという指定も、大きさと一緒に受け取る */
  const alone = (i: number): boolean => { for (let b = i, n = 0; n <= bones.length; n++) { const given = scales.get(b), from = giver(b); if (given || !from) return given?.alone ?? false; b = from.parent; } return false; };
  /** ボーン自身の倍率。回転を付与で受け取るボーン（足Dなど）は、頂点を実際に動かしているので、元の大きさも受け取る */
  const owns: (Linear | undefined)[] = [];
  const own = (i: number): Linear => {
    const known = owns[i];
    if (known) return known;
    owns[i] = same;
    const from = giver(i);
    const given = scales.get(i), mine = given && given.scale.some((v) => v !== 1) ? stretch(boneAxes(model, i), given.scale) : same;
    return owns[i] = compose(from ? partly(own(from.parent), from.ratio) : same, mine);
  };

  // IKのボーンは、足首などの届く先に合わせて動かす。合わせないと、大きくした足が元の場所に引かれて曲がる
  const state = new Uint8Array(bones.length);
  const place = (i: number): void => {
    if (state[i]) return;
    state[i] = 1;
    const { parent, position, ik, flags } = bones[i], p = parent !== i && bones[parent] ? parent : -1;
    if (p >= 0) place(p);
    const ready = p >= 0 && state[p] === 2;
    carried[i] = ready ? passed[p] : same;
    linears[i] = compose(carried[i], own(i));
    passed[i] = alone(i) ? carried[i] : linears[i];
    positions[i] = !ready || (linears[p] === same && positions[p] === bones[p].position) ? position : add(positions[p], transform(linears[p], subtract(position, bones[p].position)));
    if (ik && flags & BoneFlag.Ik && bones[ik.target] && ik.target !== i) {
      place(ik.target);
      const goal = bones[ik.target].position;
      if (state[ik.target] === 2 && (positions[ik.target] !== goal || linears[i] !== same)) positions[i] = add(positions[ik.target], transform(linears[i], subtract(position, goal)));
    }
    state[i] = 2;
  };
  bones.forEach((_, i) => place(i));

  const still = (i: number) => !bones[i] || (linears[i] === same && positions[i] === bones[i].position);
  const at = (i: number, p: Vec3) => add(positions[i], transform(linears[i], subtract(p, bones[i].position)));
  const rigidBodies = model.rigidBodies.map((body) => (still(body.bone) ? body
    : { ...body, position: at(body.bone, body.position), size: linears[body.bone] === same ? body.size : bodySize(body.shape, body.size, compose(linears[body.bone], turnOf(body.rotation))) }));
  const joints = model.joints.map((joint) => {
    const bone = [joint.bodyA, joint.bodyB].map((b) => model.rigidBodies[b]).find((b) => b)?.bone ?? -1;
    return still(bone) ? joint : { ...joint, position: at(bone, joint.position) };
  });
  const shaped = bones.map((bone, i): PmxBone => (still(i) ? bone : { ...bone, position: positions[i], tailOffset: bone.tailOffset && transform(linears[i], bone.tailOffset) }));
  return { model: { ...model, bones: shaped, rigidBodies, joints }, linears, carried };
}

/** 軸ごとの倍率を、モデル全体の座標での変え方にする */
const stretch = (axes: readonly Vec3[], scale: Vec3): Linear =>
  Array.from({ length: 9 }, (_, k) => axes.reduce((sum, axis, i) => sum + axis[Math.floor(k / 3)] * axis[k % 3] * scale[i], 0));
/** 付与の割合だけ効かせる */
const partly = (m: Linear, ratio: number): Linear => (m === same || ratio === 1 ? m : m.map((v, k) => same[k] + (v - same[k]) * Math.min(1, ratio)));

/** 剛体の回転（Ry Rx Rz） */
export function turnOf([x, y, z]: Vec3): Linear {
  const [a, b, c] = [x, y, z].map(Math.cos), [s, t, u] = [x, y, z].map(Math.sin);
  return [b * c + t * s * u, t * s * c - b * u, t * a, a * u, a * c, -s, b * s * u - t * c, t * u + b * s * c, b * a];
}
/** 剛体の軸ごとの伸びを、形の意味に合わせて大きさに掛ける。球は平均、カプセルは太さと長さ */
function bodySize(shape: number, size: Vec3, m: Linear): Vec3 {
  const [x, y, z] = [0, 1, 2].map((c) => Math.hypot(m[c], m[c + 3], m[c + 6]));
  if (shape === 0) return [size[0] * Math.cbrt(x * y * z), size[1], size[2]];
  if (shape === 2) return [size[0] * Math.sqrt(x * z), size[1] * y, size[2]];
  return [size[0] * x, size[1] * y, size[2] * z];
}
