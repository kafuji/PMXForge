/** 変換で使う回転と行列。四元数は xyzw、行列は列優先の4x4。 */
import type { Vec3, Vec4 } from "../model.ts";

export type Matrix = readonly number[];
export const identity: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export const noTurn: Vec4 = [0, 0, 0, 1];

export function multiply(a: Matrix, b: Matrix): Matrix {
  const out = new Array<number>(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return out;
}
export function compose(t: Vec3, [x, y, z, w]: Vec4, s: Vec3): Matrix {
  return [
    (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
    2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
    2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}
/** 点なら w = 1、向きなら w = 0 */
export const transform = (m: Matrix, [x, y, z]: Vec3, w: 0 | 1): Vec3 =>
  [m[0] * x + m[4] * y + m[8] * z + m[12] * w, m[1] * x + m[5] * y + m[9] * z + m[13] * w, m[2] * x + m[6] * y + m[10] * z + m[14] * w];

/** from の向きを to の向きへ、いちばん短く回す。どちらも長さ1 */
export function turnBetween(from: Vec3, to: Vec3): Vec4 {
  const w = 1 + from[0] * to[0] + from[1] * to[1] + from[2] * to[2];
  if (w < 1e-6) return Math.abs(from[0]) < 0.9 ? [1, 0, 0, 0] : [0, 1, 0, 0];
  const q = [from[1] * to[2] - from[2] * to[1], from[2] * to[0] - from[0] * to[2], from[0] * to[1] - from[1] * to[0], w], n = Math.hypot(...q);
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}
export function turn([x, y, z, w]: Vec4, v: Vec3): Vec3 {
  const a = 2 * (y * v[2] - z * v[1]), b = 2 * (z * v[0] - x * v[2]), c = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * a + y * c - z * b, v[1] + w * b + z * a - x * c, v[2] + w * c + x * b - y * a];
}
