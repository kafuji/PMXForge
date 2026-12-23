import { BoneFlag } from "@pmxforge/core";
import type { PmxModel, PmxBone } from "@pmxforge/core";
import { finite, quatInvMul, quatMul, quatNormalize, quatScale, rotateAdd, rotateInv, writeMatrix } from "./math.ts";

const MAX_IK_LOOPS = 256;
const HALF_PI = Math.PI / 2;

interface IkLink {
  bone: number;
  /** path の中での位置。ここから先を計算し直す */
  pathIndex: number;
  /** 1回に回せる角度。効果器から遠いほど大きい（MMDと同じ） */
  maxAngle: number;
  limit: { min: number[]; max: number[]; order: "YXZ" | "ZYX" | "XZY"; axis: 0 | 1 | 2 | -1 } | null;
}
interface IkChain {
  bone: number;
  target: number;
  loopCount: number;
  links: IkLink[];
  /** 根から target まで */
  path: Int32Array;
}

/** ボーンの変形。物理は知らず、driven に印のあるボーンのワールド姿勢だけを外から受け取る。 */
export class Skeleton {
  readonly count: number;
  readonly rest: Float64Array;
  /** 循環や範囲外を取り除いた親 */
  readonly parent: Int32Array;
  /** 親が必ず先に来る順番 */
  readonly topological: Int32Array;
  readonly #before: Int32Array;
  readonly #after: Int32Array;
  /** 親に対する移動（初期位置からの差）と回転 */
  readonly localPosition: Float64Array;
  readonly localRotation: Float64Array;
  readonly worldPosition: Float64Array;
  readonly worldRotation: Float64Array;
  /** 1: ワールド姿勢を物理が決めた */
  readonly driven: Uint8Array;
  readonly #inheritParent: Int32Array;
  readonly #inheritRatio: Float64Array;
  readonly #inheritFlags: Int32Array;
  readonly #ik: (IkChain | null)[];

  constructor(bones: readonly PmxBone[]) {
    const n = this.count = bones.length;
    this.rest = new Float64Array(n * 3);
    bones.forEach((b, i) => { for (let k = 0; k < 3; k++) this.rest[i * 3 + k] = finite(b.position[k]); });
    this.localPosition = new Float64Array(n * 3);
    this.localRotation = new Float64Array(n * 4);
    this.worldPosition = new Float64Array(n * 3);
    this.worldRotation = new Float64Array(n * 4);
    this.driven = new Uint8Array(n);

    this.parent = new Int32Array(n);
    const valid = (i: number) => Number.isInteger(i) && i >= 0 && i < n;
    bones.forEach((b, i) => { this.parent[i] = valid(b.parent) && b.parent !== i ? b.parent : -1; });
    this.topological = this.#sortByParent();

    const order = Array.from({ length: n }, (_, i) => i);
    order.sort((a, b) => bones[a].layer - bones[b].layer || a - b);
    this.#before = Int32Array.from(order.filter((i) => !(bones[i].flags & BoneFlag.AfterPhysics)));
    this.#after = Int32Array.from(order.filter((i) => bones[i].flags & BoneFlag.AfterPhysics));

    this.#inheritParent = new Int32Array(n).fill(-1);
    this.#inheritRatio = new Float64Array(n);
    this.#inheritFlags = new Int32Array(n);
    const mask = BoneFlag.InheritRotation | BoneFlag.InheritTranslation;
    this.#ik = bones.map((b, i) => {
      if (b.inherit && b.flags & mask && valid(b.inherit.parent) && b.inherit.parent !== i) {
        this.#inheritParent[i] = b.inherit.parent;
        this.#inheritRatio[i] = finite(b.inherit.ratio);
        this.#inheritFlags[i] = b.flags;
      }
      return b.ik && b.flags & BoneFlag.Ik && valid(b.ik.target) ? this.#compileIk(i, b.ik) : null;
    });
  }

  /** 循環している親子は、たどって戻ってきた所で切る */
  #sortByParent(): Int32Array {
    const { parent, count } = this;
    const state = new Uint8Array(count), out = new Int32Array(count), stack: number[] = [];
    let filled = 0;
    for (let i = 0; i < count; i++) {
      for (let b = i; b >= 0 && state[b] !== 2; b = parent[b]) {
        if (state[b] === 1) { parent[stack[stack.length - 1]] = -1; break; }
        state[b] = 1;
        stack.push(b);
      }
      while (stack.length) { const b = stack.pop()!; state[b] = 2; out[filled++] = b; }
    }
    return out;
  }

  #compileIk(bone: number, ik: NonNullable<PmxBone["ik"]>): IkChain {
    const path: number[] = [];
    for (let b = ik.target; b >= 0; b = this.parent[b]) path.push(b);
    path.reverse();
    const step = Math.abs(finite(ik.limitAngle));
    const links: IkLink[] = [];
    ik.links.forEach((link, i) => {
      const pathIndex = path.indexOf(link.bone);
      // 効果器の祖先でないリンクは回しても届かない
      if (pathIndex < 0 || link.bone === ik.target) return;
      links.push({ bone: link.bone, pathIndex, maxAngle: step * (i + 1), limit: link.limit && compileLimit(link.limit.min, link.limit.max) });
    });
    return { bone, target: ik.target, loopCount: Math.min(MAX_IK_LOOPS, Math.max(0, finite(ik.loopCount))), links, path: Int32Array.from(path) };
  }

  /** 入力の姿勢とボーンモーフを置く。morphRotation は正規化済み */
  begin(translations: Float32Array, rotations: Float32Array, morphTranslation: Float64Array, morphRotation: Float64Array, hasMorph: boolean): void {
    const { localPosition: lp, localRotation: lr } = this;
    for (let i = 0, n = this.count * 3; i < n; i++) lp[i] = finite(translations[i]) + morphTranslation[i];
    for (let i = 0, n = this.count * 4; i < n; i += 4) {
      lr[i] = rotations[i]; lr[i + 1] = rotations[i + 1]; lr[i + 2] = rotations[i + 2]; lr[i + 3] = rotations[i + 3];
      quatNormalize(lr, i);
      if (hasMorph) quatMul(lr, i, lr, i, morphRotation, i);
    }
    this.driven.fill(0);
  }

  get hasAfterPhysics(): boolean { return this.#after.length > 0; }

  /** 付与とIKを変形順に計算する。ワールド姿勢は updateWorld で別に更新する */
  solve(phase: "before" | "after", ikEnabled: Uint8Array): void {
    const order = phase === "before" ? this.#before : this.#after;
    for (let k = 0; k < order.length; k++) {
      const b = order[k];
      if (this.#inheritParent[b] >= 0) this.#applyInherit(b);
      const ik = this.#ik[b];
      if (ik && ikEnabled[b]) this.#solveIk(ik);
    }
  }

  updateWorld(): void {
    const order = this.topological;
    for (let k = 0; k < order.length; k++) this.updateBone(order[k]);
  }

  updateBone(b: number): void {
    if (this.driven[b]) return;
    const { parent, rest, localPosition: lp, localRotation: lr, worldPosition: wp, worldRotation: wr } = this;
    const p = parent[b], b3 = b * 3, b4 = b * 4;
    if (p < 0) {
      wp[b3] = rest[b3] + lp[b3]; wp[b3 + 1] = rest[b3 + 1] + lp[b3 + 1]; wp[b3 + 2] = rest[b3 + 2] + lp[b3 + 2];
      wr[b4] = lr[b4]; wr[b4 + 1] = lr[b4 + 1]; wr[b4 + 2] = lr[b4 + 2]; wr[b4 + 3] = lr[b4 + 3];
      return;
    }
    const p3 = p * 3, p4 = p * 4;
    rotateAdd(wp, b3, wr, p4,
      rest[b3] - rest[p3] + lp[b3], rest[b3 + 1] - rest[p3 + 1] + lp[b3 + 1], rest[b3 + 2] - rest[p3 + 2] + lp[b3 + 2],
      wp[p3], wp[p3 + 1], wp[p3 + 2]);
    quatMul(wr, b4, wr, p4, lr, b4);
  }

  /** 物理が決めたワールド姿勢を固定し、付与の元になる親基準の姿勢も合わせる。親は計算済みであること */
  drive(b: number): void {
    const { parent, rest, localPosition: lp, localRotation: lr, worldPosition: wp, worldRotation: wr } = this;
    const p = parent[b], b3 = b * 3, b4 = b * 4;
    this.driven[b] = 1;
    if (p < 0) {
      for (let k = 0; k < 3; k++) lp[b3 + k] = wp[b3 + k] - rest[b3 + k];
      for (let k = 0; k < 4; k++) lr[b4 + k] = wr[b4 + k];
      return;
    }
    const p3 = p * 3;
    rotateInv(lp, b3, wr, p * 4, wp[b3] - wp[p3], wp[b3 + 1] - wp[p3 + 1], wp[b3 + 2] - wp[p3 + 2]);
    for (let k = 0; k < 3; k++) lp[b3 + k] -= rest[b3 + k] - rest[p3 + k];
    quatInvMul(lr, b4, wr, p * 4, wr, b4);
  }

  writeMatrices(world: Float32Array, skin: Float32Array): void {
    const { rest, worldPosition: wp, worldRotation: wr, count } = this;
    for (let b = 0; b < count; b++) {
      const b3 = b * 3, m = b * 16;
      writeMatrix(world, m, wr, b * 4, wp[b3], wp[b3 + 1], wp[b3 + 2]);
      for (let k = 0; k < 12; k++) skin[m + k] = world[m + k];
      rotateAdd(scratch, 0, wr, b * 4, -rest[b3], -rest[b3 + 1], -rest[b3 + 2], wp[b3], wp[b3 + 1], wp[b3 + 2]);
      skin[m + 12] = scratch[0]; skin[m + 13] = scratch[1]; skin[m + 14] = scratch[2]; skin[m + 15] = 1;
    }
  }

  #refreshAncestors(b: number): void {
    const p = this.parent[b];
    if (p >= 0) this.#refreshAncestors(p);
    this.updateBone(b);
  }

  #applyInherit(b: number): void {
    const source = this.#inheritParent[b], ratio = this.#inheritRatio[b], flags = this.#inheritFlags[b];
    const { localPosition: lp, localRotation: lr, worldPosition: wp, worldRotation: wr, rest } = this;
    // ローカル付与は、付与親の親まで含めたモデル全体での変形量を使う
    const local = (flags & BoneFlag.LocalInherit) !== 0;
    if (local) this.#refreshAncestors(source);
    if (flags & BoneFlag.InheritRotation) {
      quatScale(scratch, 0, local ? wr : lr, source * 4, ratio);
      quatMul(lr, b * 4, lr, b * 4, scratch, 0);
    }
    if (flags & BoneFlag.InheritTranslation) {
      for (let k = 0; k < 3; k++) {
        const s = source * 3 + k;
        lp[b * 3 + k] += ratio * (local ? wp[s] - rest[s] : lp[s]);
      }
    }
  }

  #solveIk(ik: IkChain): void {
    const { links, path } = ik;
    if (!links.length) return;
    const { worldPosition: wp, localRotation: lr, worldRotation: wr, parent, driven } = this;
    for (let i = 0; i < links.length; i++) driven[links[i].bone] = 0;
    this.#refreshAncestors(ik.bone);
    for (let i = 0; i < path.length; i++) this.updateBone(path[i]);
    const gx = wp[ik.bone * 3], gy = wp[ik.bone * 3 + 1], gz = wp[ik.bone * 3 + 2], t = ik.target * 3;
    if ((wp[t] - gx) ** 2 + (wp[t + 1] - gy) ** 2 + (wp[t + 2] - gz) ** 2 < 1e-8) return;

    for (let loop = 0; loop < ik.loopCount; loop++) {
      // 前半は膝のような1軸のリンクを、その軸だけで回す
      const singleAxis = loop < ik.loopCount / 2;
      let moved = false;
      for (let i = 0; i < links.length; i++) {
        const link = links[i], b = link.bone, b3 = b * 3, b4 = b * 4;
        let ax = wp[t] - wp[b3], ay = wp[t + 1] - wp[b3 + 1], az = wp[t + 2] - wp[b3 + 2];
        let bx = gx - wp[b3], by = gy - wp[b3 + 1], bz = gz - wp[b3 + 2];
        const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz);
        if (!(la > 1e-8 && lb > 1e-8)) continue;
        ax /= la; ay /= la; az /= la; bx /= lb; by /= lb; bz /= lb;
        let cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
        const sin = Math.hypot(cx, cy, cz);
        if (!(sin > 1e-7)) continue;
        const angle = Math.min(link.maxAngle, Math.atan2(sin, ax * bx + ay * by + az * bz));
        cx /= sin; cy /= sin; cz /= sin;
        // 回転軸を親の座標系へ
        if (parent[b] >= 0) {
          rotateInv(scratch, 0, wr, parent[b] * 4, cx, cy, cz);
          cx = scratch[0]; cy = scratch[1]; cz = scratch[2];
        }
        const axis = link.limit && singleAxis ? link.limit.axis : -1;
        if (axis >= 0) {
          const sign = (axis === 0 ? cx : axis === 1 ? cy : cz) >= 0 ? 1 : -1;
          cx = axis === 0 ? sign : 0; cy = axis === 1 ? sign : 0; cz = axis === 2 ? sign : 0;
        }
        const s = Math.sin(angle / 2);
        scratch[0] = cx * s; scratch[1] = cy * s; scratch[2] = cz * s; scratch[3] = Math.cos(angle / 2);
        quatMul(lr, b4, scratch, 0, lr, b4);
        if (link.limit) clampRotation(lr, b4, link.limit, singleAxis);
        quatNormalize(lr, b4);
        for (let k = link.pathIndex; k < path.length; k++) this.updateBone(path[k]);
        moved = true;
      }
      if (!moved || (wp[t] - gx) ** 2 + (wp[t + 1] - gy) ** 2 + (wp[t + 2] - gz) ** 2 < 1e-8) break;
    }
  }
}

const scratch = new Float64Array(4);
const angles = new Float64Array(3);

function compileLimit(rawMin: readonly number[], rawMax: readonly number[]): IkLink["limit"] {
  const min = [0, 1, 2].map((k) => Math.min(finite(rawMin[k]), finite(rawMax[k])));
  const max = [0, 1, 2].map((k) => Math.max(finite(rawMin[k]), finite(rawMax[k])));
  const within = (k: number) => min[k] > -HALF_PI && max[k] < HALF_PI;
  const free = [0, 1, 2].filter((k) => min[k] !== 0 || max[k] !== 0);
  return {
    min, max,
    order: within(0) ? "YXZ" : within(1) ? "ZYX" : "XZY",
    axis: free.length === 1 ? (free[0] as 0 | 1 | 2) : -1,
  };
}

/** 制限を超えた角度。前半の反復では反対側へ折り返す（MMDの膝の挙動） */
function clampAngle(angle: number, min: number, max: number, reflect: boolean): number {
  if (angle < min) { const r = 2 * min - angle; return reflect && r <= max ? r : min; }
  if (angle > max) { const r = 2 * max - angle; return reflect && r >= min ? r : max; }
  return angle;
}

const clamp1 = (v: number) => Math.max(-1, Math.min(1, v));

function clampRotation(q: Float64Array, i: number, limit: NonNullable<IkLink["limit"]>, reflect: boolean): void {
  const x = q[i], y = q[i + 1], z = q[i + 2], w = q[i + 3];
  const m00 = 1 - 2 * (y * y + z * z), m01 = 2 * (x * y - z * w), m02 = 2 * (x * z + y * w);
  const m10 = 2 * (x * y + z * w), m11 = 1 - 2 * (x * x + z * z), m12 = 2 * (y * z - x * w);
  const m20 = 2 * (x * z - y * w), m21 = 2 * (y * z + x * w), m22 = 1 - 2 * (x * x + y * y);
  if (limit.order === "YXZ") {
    angles[0] = Math.asin(clamp1(-m12)); angles[1] = Math.atan2(m02, m22); angles[2] = Math.atan2(m10, m11);
  } else if (limit.order === "ZYX") {
    angles[0] = Math.atan2(m21, m22); angles[1] = Math.asin(clamp1(-m20)); angles[2] = Math.atan2(m10, m00);
  } else {
    angles[0] = Math.atan2(m21, m11); angles[1] = Math.atan2(m02, m00); angles[2] = Math.asin(clamp1(-m01));
  }
  for (let k = 0; k < 3; k++) angles[k] = clampAngle(angles[k], limit.min[k], limit.max[k], reflect);
  q[i] = q[i + 1] = q[i + 2] = 0; q[i + 3] = 1;
  for (let k = 0; k < 3; k++) {
    const axis = limit.order.charCodeAt(k) - 88; // "X"
    scratch[0] = scratch[1] = scratch[2] = 0;
    scratch[axis] = Math.sin(angles[axis] / 2);
    scratch[3] = Math.cos(angles[axis] / 2);
    quatMul(q, i, q, i, scratch, 0);
  }
}

/** 剛体の、関連ボーンに対する位置と回転 */
export function bodyOffset(model: PmxModel, index: number, position: Float64Array): void {
  const body = model.rigidBodies[index], bone = model.bones[body.bone];
  for (let k = 0; k < 3; k++) position[index * 3 + k] = finite(body.position[k]) - (bone ? finite(bone.position[k]) : 0);
}
