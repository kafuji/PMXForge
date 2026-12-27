/** 確かめるために付けるポーズ。PMXは変えない。ボーンの番号は、そのときのモデルのもの。 */
import { BoneFlag, sidePairs } from "@pmxforge/core";
import type { PmxBone, PmxModel, Vec3, Vec4 } from "@pmxforge/core";
import { matToQuat, quatMul, quatMulInv, quatNormalize, rotateAdd } from "./math.ts";
import type { ModelRuntime } from "./runtime.ts";
import type { BoneScale } from "./shape.ts";

/** 大きさは、曲げる前の形に当てる。MMDのポーズにはない */
export interface BonePose extends BoneScale { readonly translation: Vec3; readonly rotation: Vec4 }
export interface Pose {
  /** 動かしたボーンだけを持つ */
  readonly bones: ReadonlyMap<number, BonePose>;
  /** 切っているIKのボーン */
  readonly ikOff: ReadonlySet<number>;
}
export const restBone: BonePose = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], alone: false };
export const restPose: Pose = { bones: new Map(), ikOff: new Set() };
export const isRest = (pose: Pose): boolean => pose.bones.size === 0 && pose.ikOff.size === 0;

const flags = (bone: PmxBone, mask: number) => (bone.flags & mask) === mask;
/** MMDの画面で操作できるボーンか */
export const canPose = (bone: PmxBone): boolean => flags(bone, BoneFlag.Visible | BoneFlag.Operable) && (bone.flags & (BoneFlag.Rotatable | BoneFlag.Movable)) !== 0;
/** 操作できるボーンが出るまで、付与の元か親へたどる。なければ -1 */
export function posableBone({ bones }: PmxModel, index: number): number {
  for (let i = index, guard = 0; bones[i] && guard <= bones.length; guard++) {
    const bone = bones[i];
    if (canPose(bone)) return i;
    i = bone.inherit && flags(bone, BoneFlag.InheritRotation) && bones[bone.inherit.parent] ? bone.inherit.parent : bone.parent;
  }
  return -1;
}

const isRestBone = ({ translation: t, rotation: q, scale, alone }: BonePose) => Math.hypot(...t) < 1e-6 && Math.hypot(q[0], q[1], q[2]) < 1e-7 && !isScaled(scale) && !alone;
const isScaled = (scale: Vec3) => scale.some((v) => Math.abs(v - 1) > 1e-6);
/** 0や負の大きさは、元に戻せないので避ける */
const sound = (v: number) => (Number.isFinite(v) ? Math.min(100, Math.max(0.01, Math.abs(v))) : 1);
/** 書かなかった項目は、初期の値にする */
export function withBones(pose: Pose, changes: Iterable<readonly [number, Partial<BonePose>]>): Pose {
  const bones = new Map(pose.bones);
  for (const [i, change] of changes) {
    const { translation, rotation, scale, alone } = { ...restBone, ...change }, q = [...rotation];
    quatNormalize(q, 0);
    const next: BonePose = { translation, rotation: q as unknown as Vec4, scale: isScaled(scale) ? scale.map(sound) as unknown as Vec3 : restBone.scale, alone };
    if (isRestBone(next)) bones.delete(i); else bones.set(i, next);
  }
  return { ...pose, bones };
}
export type PosePart = "translation" | "rotation" | "scale";
export const clearBones = (pose: Pose, indices: Iterable<number>, part: PosePart): Pose =>
  withBones(pose, [...indices].flatMap((i) => { const now = pose.bones.get(i); return now ? [[i, { ...now, [part]: restBone[part], alone: part !== "scale" && now.alone }] as const] : []; }));
/** MMDの姿勢には大きさがない。別の姿勢に替えても、付けた大きさは残す */
export const keepScales = (from: Pose, to: Pose): Pose =>
  withBones(to, [...from.bones].flatMap(([i, { scale, alone }]) => (alone || isScaled(scale) ? [[i, { ...to.bones.get(i) ?? restBone, scale, alone }] as const] : [])));

/** runtime に当てる。モーフの強さには触らない */
export function applyPose(runtime: ModelRuntime, { bones, ikOff }: Pose): void {
  const { poseTranslations: t, poseRotations: r, ikEnabled, scales } = runtime, next = new Map([...bones].filter(([i, b]) => i * 4 < r.length && isScaled(b.scale)));
  // 曲げているだけのあいだは、形を作り直さない
  if (next.size !== scales.size || [...next].some(([i, b]) => { const now = scales.get(i); return now?.scale !== b.scale || now.alone !== b.alone; })) runtime.scales = next;
  t.fill(0);
  for (let i = 0; i < r.length; i++) r[i] = i % 4 === 3 ? 1 : 0;
  ikEnabled.fill(1);
  for (const [i, { translation, rotation }] of bones) if (i * 4 < r.length) { t.set(translation, i * 3); r.set(rotation, i * 4); }
  for (const i of ikOff) if (i < ikEnabled.length) ikEnabled[i] = 0;
}
/** 初期姿勢から pose へ向かう途中。share が1で pose になる */
export const partway = (pose: Pose, share: number): Pose => withBones(pose, [...pose.bones].map(([i, { translation, rotation: [x, y, z, w], ...rest }]) => {
  const half = Math.acos(Math.min(1, Math.abs(w))), k = (half > 1e-6 ? Math.sin(half * share) / Math.sin(half) : share) * (w < 0 ? -1 : 1);
  return [i, { ...rest, translation: translation.map((v) => v * share) as unknown as Vec3, rotation: [x * k, y * k, z * k, Math.cos(half * share)] }];
}));
/** 今の姿勢を取り出す。モーションの1コマをポーズにするときに使う */
export function readPose({ model, poseTranslations: t, poseRotations: r, ikEnabled, scales }: ModelRuntime): Pose {
  const bones = model.bones.map((_, i) => [i, { ...restBone, ...scales.get(i), translation: [t[i * 3], t[i * 3 + 1], t[i * 3 + 2]], rotation: [r[i * 4], r[i * 4 + 1], r[i * 4 + 2], r[i * 4 + 3]] }] as [number, BonePose]);
  return withBones({ bones: new Map(), ikOff: new Set(model.bones.flatMap((b, i) => (b.ik && !ikEnabled[i] ? [i] : []))) }, bones);
}

/** ボーンの向きの逆。行列は列優先なので、行優先として読むと逆回転になる */
function inverseTurn({ boneWorldMatrices: m, model }: ModelRuntime, bone: number): number[] {
  const q = [0, 0, 0, 1];
  if (model.bones[bone]) { matToQuat(q, 0, m, bone * 16, 4); quatNormalize(q, 0); }
  return q;
}
const worldPosition = ({ boneWorldMatrices: m }: ModelRuntime, bone: number): Vec3 => [m[bone * 16 + 12], m[bone * 16 + 13], m[bone * 16 + 14]];
/** 動きを、ボーンの親の向きに直して足す */
function moved(pose: Pose, bone: number, inverse: number[], by: Vec3): BonePose {
  const now = pose.bones.get(bone) ?? restBone, translation = [0, 0, 0];
  rotateAdd(translation, 0, inverse, 0, ...by, ...now.translation);
  return { ...now, translation: translation as unknown as Vec3 };
}

/**
 * 画面で見た向きの回転と移動を、つかんだ時の姿勢から当てる。
 * 回転は、選んだボーンがそれぞれ自分の位置で回る（指をまとめて選ぶと、丸まる）。親子の両方を選んでいるときの移動と大きさは、親だけを変える。
 */
export function holdBones(runtime: ModelRuntime, pose: Pose, indices: readonly number[]): { turn: (world: Vec4) => Pose; move: (world: Vec3) => Pose; scale: (factor: Vec3) => Pose } {
  const { bones } = runtime.model, chosen = new Set(indices);
  const inverses = new Map(indices.map((i) => [i, inverseTurn(runtime, bones[i].parent)]));
  const carried = (i: number, by: (parent: number) => boolean) => { for (let p = bones[i].parent, guard = 0; bones[p] && guard <= bones.length; p = bones[p].parent, guard++) if (chosen.has(p) && by(p)) return true; return false; };
  const movable = indices.filter((i) => flags(bones[i], BoneFlag.Movable) && !carried(i, (p) => flags(bones[p], BoneFlag.Movable)));
  const resized = indices.filter((i) => !carried(i, (p) => !pose.bones.get(p)?.alone));
  return {
    turn: (world) => withBones(pose, indices.filter((i) => flags(bones[i], BoneFlag.Rotatable)).map((i) => {
      const inverse = inverses.get(i)!, now = pose.bones.get(i) ?? restBone, q = [0, 0, 0, 1], { fixedAxis } = bones[i];
      quatMul(q, 0, inverse, 0, world as unknown as number[], 0);
      quatMulInv(q, 0, q, 0, inverse, 0);
      if (fixedAxis && flags(bones[i], BoneFlag.FixedAxis)) {
        // 軸を固定したボーンは、軸まわりのねじりだけを受け取る
        const length = Math.hypot(...fixedAxis) || 1, axis = fixedAxis.map((v) => v / length), along = q[0] * axis[0] + q[1] * axis[1] + q[2] * axis[2];
        for (let k = 0; k < 3; k++) q[k] = axis[k] * along;
        quatNormalize(q, 0);
      }
      quatMul(q, 0, q, 0, now.rotation as unknown as number[], 0);
      return [i, { ...now, rotation: q as unknown as Vec4 }];
    })),
    // 倍率は、それぞれのボーンのローカル軸に掛ける
    scale: (factor) => withBones(pose, resized.map((i) => { const now = pose.bones.get(i) ?? restBone; return [i, { ...now, scale: now.scale.map((v, k) => v * factor[k]) as unknown as Vec3 }]; })),
    move: (world) => withBones(pose, movable.map((i) => [i, moved(pose, i, inverses.get(i)!, world)])),
  };
}

export const mirrorBone = ({ translation: [x, y, z], rotation: [a, b, c, w], scale, alone }: BonePose): BonePose => ({ scale, alone, translation: [-x, y, z], rotation: [a, -b, -c, w] });
/** 左右を入れ替える */
export function flipPose(model: PmxModel, { bones, ikOff }: Pose): Pose {
  const pairs = sidePairs(model, "bones"), other = (i: number) => (pairs[i] >= 0 ? pairs[i] : i);
  return withBones({ bones: new Map(), ikOff: new Set([...ikOff].map(other)) }, [...bones].map(([i, b]) => [other(i), mirrorBone(b)]));
}

// ---- IK ----

/** このボーンの向きを決めている、効いているIK。あいだは、ボーンを回しても見た目が変わらない */
export const blockingIks = ({ bones }: PmxModel, { ikOff }: Pose, bone: number): number[] =>
  bones.flatMap(({ ik }, i) => (ik && !ikOff.has(i) && ik.links.some((l) => l.bone === bone) ? [i] : []));
/** top から数えた深さ。子孫でなければ -1 */
function depthUnder(bones: PmxModel["bones"], bone: number, top: number): number {
  for (let i = bone, depth = 0; bones[i] && depth <= bones.length; i = bones[i].parent, depth++) if (i === top) return depth;
  return -1;
}
/** 一緒に入り切りするIK。足IKの下にあるつま先IKだけが残ると、足首が元の場所に引かれる */
export function ikGroup({ bones }: PmxModel, ik: number): number[] {
  return bones.flatMap((b, i) => (b.ik && depthUnder(bones, i, ik) >= 0 ? [i] : []));
}
/**
 * IKを入り切りする。見た目が飛ばないように、切るときは解いた関節の向きをポーズに移し、入れるときはIKのボーンを今の先端に合わせる。
 * runtime の姿勢を書き換えるので、あとで当て直すこと。
 */
export function setIk(runtime: ModelRuntime, pose: Pose, targets: readonly number[], on: boolean): Pose {
  const { bones } = runtime.model, show = (p: Pose) => { applyPose(runtime, p); runtime.evaluate(0); };
  // 親のIKを動かすと子のIKも動くので、親から順に合わせる
  const iks = [...targets].sort((a, b) => (depthUnder(bones, b, a) > 0 ? -1 : depthUnder(bones, a, b) > 0 ? 1 : 0));
  show(pose);
  if (on) {
    const ends = iks.map((i) => worldPosition(runtime, bones[i].ik!.target));
    let next = pose;
    iks.forEach((i, k) => {
      if (!pose.ikOff.has(i) || !flags(bones[i], BoneFlag.Movable)) return;
      const now = worldPosition(runtime, i);
      next = withBones(next, [[i, moved(next, i, inverseTurn(runtime, bones[i].parent), [ends[k][0] - now[0], ends[k][1] - now[1], ends[k][2] - now[2]])]]);
      show(next);
    });
    return { ...next, ikOff: new Set([...pose.ikOff].filter((i) => !iks.includes(i))) };
  }
  const links = [...new Set(iks.flatMap((i) => (pose.ikOff.has(i) ? [] : bones[i].ik!.links.map((l) => l.bone))))].filter((i) => bones[i]);
  const local = () => links.map((i) => { const q = [0, 0, 0, 1]; quatMulInv(q, 0, inverseTurn(runtime, bones[i].parent), 0, inverseTurn(runtime, i), 0); return q; });
  const solved = local(), off: Pose = { ...pose, ikOff: new Set([...pose.ikOff, ...iks]) };
  show(off);
  const loose = local();
  return withBones(off, links.map((i, k) => {
    const now = pose.bones.get(i) ?? restBone, q = [0, 0, 0, 1];
    quatMulInv(q, 0, solved[k], 0, loose[k], 0);
    quatMul(q, 0, q, 0, now.rotation as unknown as number[], 0);
    return [i, { ...now, rotation: q as unknown as Vec4 }];
  }));
}
