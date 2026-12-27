import { Euler, Matrix4, Quaternion, Vector3 } from "three";
import { BoneFlag } from "@pmxforge/core";
import type { PmxModel, Vec3 } from "@pmxforge/core";

/** PMXの回転は Y → X → Z の順に親側から掛ける（R = Ry Rx Rz） */
const order = "YXZ";
const one = new Vector3(1, 1, 1);
const euler = new Euler();
const quaternion = new Quaternion();

export function poseMatrix(position: Vec3, rotation: Vec3, out = new Matrix4()): Matrix4 {
  return out.compose(new Vector3(...position), quaternion.setFromEuler(euler.set(...rotation, order)), one);
}

/** PMXとthree.jsの座標系を行き来する（Zの反転。逆変換も同じ） */
export function mirrorMatrix(m: Matrix4, out = new Matrix4()): Matrix4 {
  out.copy(m);
  const e = out.elements;
  for (const i of [2, 6, 8, 9, 11, 14]) e[i] = -e[i];
  return out;
}

export interface RestItem {
  /** 編集前の初期姿勢での値 */
  readonly position: Vec3;
  readonly rotation: Vec3;
  /** 初期姿勢から表示中の姿勢への変換（PMX座標） */
  readonly carry: Matrix4;
}

/** 表示中の空間での移動 delta（PMX座標）を、初期姿勢での位置と回転に直す。 */
export function applyWorldDelta(item: RestItem, delta: Matrix4): { position: Vec3; rotation: Vec3; display: Matrix4 } {
  const display = delta.clone().multiply(item.carry).multiply(poseMatrix(item.position, item.rotation));
  const rest = item.carry.clone().invert().multiply(display);
  const position = new Vector3();
  rest.decompose(position, quaternion, new Vector3());
  euler.setFromQuaternion(quaternion, order);
  return { position: position.toArray() as Vec3, rotation: nearestEuler([euler.x, euler.y, euler.z], item.rotation), display };
}

/** 同じ向きを表す角度の組のうち、元の値にいちばん近いものを選ぶ。入力欄の数値が飛ばないようにする。 */
export function nearestEuler(angles: Vec3, reference: Vec3): Vec3 {
  const wrap = (v: number, i: number) => v + Math.round((reference[i] - v) / (2 * Math.PI)) * 2 * Math.PI;
  const [x, y, z] = angles;
  const candidates = [[x, y, z], [Math.PI - x, y + Math.PI, z + Math.PI]].map((c) => c.map(wrap) as unknown as Vec3);
  const distance = (c: Vec3) => c.reduce((sum, v, i) => sum + Math.abs(v - reference[i]), 0);
  return distance(candidates[0]) <= distance(candidates[1]) ? candidates[0] : candidates[1];
}

/** 形状ごとに意味のある成分へ倍率を当てる。球は半径、カプセルは半径と高さ。 */
export function scaleSize(shape: number, size: Vec3, factor: Vec3): Vec3 {
  const [x, y, z] = factor.map((v) => Math.max(0.001, Math.abs(v)));
  const strongest = (...v: number[]) => v.reduce((a, b) => Math.abs(Math.log(b)) > Math.abs(Math.log(a)) ? b : a);
  if (shape === 0) return [size[0] * strongest(x, y, z), size[1], size[2]];
  if (shape === 2) return [size[0] * strongest(x, z), size[1] * y, size[2]];
  return [size[0] * x, size[1] * y, size[2] * z];
}

/** MMDが、腕の向きに沿って回すボーン。ローカル軸が書かれていなくても、X軸を先へ向ける */
const armBone = /^[左右](?:肩|腕|ひじ|手首|[親人中薬小]指.*)$/;
/** ボーンのローカル軸の向き。決まっていなければ、モデル全体と同じ */
export function boneAxes({ bones }: PmxModel, index: number, out = new Matrix4()): Matrix4 {
  const { flags, localAxis, fixedAxis, name, tailBone, tailOffset, position } = bones[index], tail = bones[tailBone ?? -1]?.position;
  const x = new Vector3(), z = new Vector3(0, 0, 1);
  if (flags & BoneFlag.FixedAxis && fixedAxis) x.set(...fixedAxis);
  else if (flags & BoneFlag.LocalAxis && localAxis) { x.set(...localAxis.x); z.set(...localAxis.z); }
  else if (armBone.test(name)) x.set(...(tail ?? tailOffset ?? [0, 0, 0])).sub(tail ? new Vector3(...position) : new Vector3());
  if (x.lengthSq() < 1e-10) return out.identity();
  x.normalize();
  const y = new Vector3().crossVectors(z, x);
  // 軸が前後を向いていて、もう1つの軸が決まらないとき
  if (y.lengthSq() < 1e-6) y.crossVectors(new Vector3(0, 1, 0), x);
  return out.makeBasis(x, y.normalize(), z.crossVectors(x, y));
}
