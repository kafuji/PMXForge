/** 四元数 [x,y,z,w] とベクトルの計算。毎フレーム呼ぶため、配列と位置を受け取り、新しい配列を作らない。 */
export type Numbers = Float32Array | Float64Array | number[];

export const finite = (v: number, fallback = 0): number => (Number.isFinite(v) ? v : fallback);

/** out = a * b（bを先に適用）。out は a, b と同じでもよい */
export function quatMul(out: Numbers, o: number, a: Numbers, i: number, b: Numbers, j: number): void {
  const ax = a[i], ay = a[i + 1], az = a[i + 2], aw = a[i + 3];
  const bx = b[j], by = b[j + 1], bz = b[j + 2], bw = b[j + 3];
  out[o] = aw * bx + ax * bw + ay * bz - az * by;
  out[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
}

/** out = a * conj(b) */
export function quatMulInv(out: Numbers, o: number, a: Numbers, i: number, b: Numbers, j: number): void {
  const ax = a[i], ay = a[i + 1], az = a[i + 2], aw = a[i + 3];
  const bx = -b[j], by = -b[j + 1], bz = -b[j + 2], bw = b[j + 3];
  out[o] = aw * bx + ax * bw + ay * bz - az * by;
  out[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
}

/** out = conj(a) * b */
export function quatInvMul(out: Numbers, o: number, a: Numbers, i: number, b: Numbers, j: number): void {
  const ax = -a[i], ay = -a[i + 1], az = -a[i + 2], aw = a[i + 3];
  const bx = b[j], by = b[j + 1], bz = b[j + 2], bw = b[j + 3];
  out[o] = aw * bx + ax * bw + ay * bz - az * by;
  out[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
}

/** 正規化する。壊れた値なら無回転にする */
export function quatNormalize(q: Numbers, i: number): void {
  const len = Math.hypot(q[i], q[i + 1], q[i + 2], q[i + 3]);
  if (len > 1e-8 && len < Infinity) {
    q[i] /= len; q[i + 1] /= len; q[i + 2] /= len; q[i + 3] /= len;
  } else {
    q[i] = q[i + 1] = q[i + 2] = 0; q[i + 3] = 1;
  }
}

/** ベクトル (x,y,z) を四元数で回し、out に加算して書く */
export function rotateAdd(out: Numbers, o: number, q: Numbers, i: number, x: number, y: number, z: number, bx: number, by: number, bz: number): void {
  const qx = q[i], qy = q[i + 1], qz = q[i + 2], qw = q[i + 3];
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  out[o] = bx + x + qw * tx + qy * tz - qz * ty;
  out[o + 1] = by + y + qw * ty + qz * tx - qx * tz;
  out[o + 2] = bz + z + qw * tz + qx * ty - qy * tx;
}

/** ベクトルを四元数の逆で回す */
export function rotateInv(out: Numbers, o: number, q: Numbers, i: number, x: number, y: number, z: number): void {
  const qx = -q[i], qy = -q[i + 1], qz = -q[i + 2], qw = q[i + 3];
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  out[o] = x + qw * tx + qy * tz - qz * ty;
  out[o + 1] = y + qw * ty + qz * tx - qx * tz;
  out[o + 2] = z + qw * tz + qx * ty - qy * tx;
}

/** 回転の量を ratio 倍する（負や1超も可） */
export function quatScale(out: Numbers, o: number, q: Numbers, i: number, ratio: number): void {
  const sign = q[i + 3] < 0 ? -1 : 1;
  const x = q[i] * sign, y = q[i + 1] * sign, z = q[i + 2] * sign, w = q[i + 3] * sign;
  const s = Math.hypot(x, y, z);
  if (s < 1e-12) { out[o] = out[o + 1] = out[o + 2] = 0; out[o + 3] = 1; return; }
  const half = Math.atan2(s, w) * ratio, k = Math.sin(half) / s;
  out[o] = x * k; out[o + 1] = y * k; out[o + 2] = z * k; out[o + 3] = Math.cos(half);
}

/** PMXの剛体・ジョイントの回転（Y・X・Z の順に親から適用）を四元数にする */
export function eulerYxzToQuat(out: Numbers, o: number, x: number, y: number, z: number): void {
  const cx = Math.cos(finite(x) / 2), sx = Math.sin(finite(x) / 2), cy = Math.cos(finite(y) / 2), sy = Math.sin(finite(y) / 2);
  const cz = Math.cos(finite(z) / 2), sz = Math.sin(finite(z) / 2);
  out[o] = cy * sx * cz + sy * cx * sz;
  out[o + 1] = sy * cx * cz - cy * sx * sz;
  out[o + 2] = cy * cx * sz - sy * sx * cz;
  out[o + 3] = cy * cx * cz + sy * sx * sz;
}

/** 回転と位置を列優先の4x4に書く */
export function writeMatrix(out: Float32Array, o: number, q: Numbers, i: number, px: number, py: number, pz: number): void {
  const x = q[i], y = q[i + 1], z = q[i + 2], w = q[i + 3];
  out[o] = 1 - 2 * (y * y + z * z); out[o + 1] = 2 * (x * y + z * w); out[o + 2] = 2 * (x * z - y * w); out[o + 3] = 0;
  out[o + 4] = 2 * (x * y - z * w); out[o + 5] = 1 - 2 * (x * x + z * z); out[o + 6] = 2 * (y * z + x * w); out[o + 7] = 0;
  out[o + 8] = 2 * (x * z + y * w); out[o + 9] = 2 * (y * z - x * w); out[o + 10] = 1 - 2 * (x * x + y * y); out[o + 11] = 0;
  out[o + 12] = px; out[o + 13] = py; out[o + 14] = pz; out[o + 15] = 1;
}

/** 行優先3x3（行の間隔 stride）から四元数 */
export function matToQuat(out: Numbers, o: number, m: Numbers, i: number, stride: number): void {
  const m00 = m[i], m01 = m[i + 1], m02 = m[i + 2], r1 = i + stride, r2 = r1 + stride;
  const m10 = m[r1], m11 = m[r1 + 1], m12 = m[r1 + 2], m20 = m[r2], m21 = m[r2 + 1], m22 = m[r2 + 2];
  const trace = m00 + m11 + m22;
  let x: number, y: number, z: number, w: number;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = s / 4; x = (m21 - m12) / s; y = (m02 - m20) / s; z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s; x = s / 4; y = (m01 + m10) / s; z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s; x = (m01 + m10) / s; y = s / 4; z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = s / 4;
  }
  out[o] = x; out[o + 1] = y; out[o + 2] = z; out[o + 3] = w;
}
