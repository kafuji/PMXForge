/** お手本モデルの初期姿勢に、体の角度と骨の長さを合わせるポーズを作る。bakePose で反映すると、初期姿勢そのものがそろう。 */
import { boneAxes, boneMap } from "@pmxforge/core";
import type { PmxModel, Vec3, Vec4 } from "@pmxforge/core";
import { bakePose } from "./bake.ts";
import { applyPose, holdBones, restBone, restPose, withBones } from "./pose.ts";
import type { Pose } from "./pose.ts";
import { ModelRuntime } from "./runtime.ts";
import { freeIks } from "./standard-poses.ts";

export const matchParts = ["arms", "fingers", "legs", "lengths"] as const;
export type MatchPart = (typeof matchParts)[number];
export interface MatchedPose {
  readonly pose: Pose;
  /** 回した角度（度）。長さは、変えた倍率 */
  readonly turned: readonly { readonly name: string; readonly degrees: number }[];
  readonly resized: readonly { readonly name: string; readonly ratio: number }[];
  /** 向きか長さを合わせられなかったボーン。どちらかのモデルにないもの */
  readonly missing: readonly string[];
}

const sides = ["左", "右"] as const;
const each = (pairs: readonly (readonly [string, string])[]) => sides.flatMap((s) => pairs.map(([a, b]) => [s + a, s + b] as const));
const fingers = ["親指", "人指", "中指", "薬指", "小指"].flatMap((f) => (f === "親指" ? [["親指０", "親指１"], ["親指１", "親指２"]] : [[`${f}１`, `${f}２`], [`${f}２`, `${f}３`]]) as [string, string][]);
const arms = each([["肩", "腕"], ["腕", "ひじ"], ["ひじ", "手首"]]), legs = each([["足", "ひざ"], ["ひざ", "足首"]]);
const spine = [["上半身", "首"], ["首", "頭"]] as const;

/** start の上に重ねる。回すのは角度の違うボーンだけなので、もう合っていれば何も変わらない */
export function matchPose(model: PmxModel, reference: PmxModel, parts: readonly MatchPart[], start: Pose): MatchedPose {
  const { bones } = model, own = boneMap(model), theirs = boneMap(reference), runtime = new ModelRuntime(model), wants = new Set(parts);
  let pose = start;
  const show = () => { applyPose(runtime, pose); runtime.evaluate(0); };
  const now = (name: string): Vec3 | null => { const i = own.get(name); return i === undefined ? null : [0, 1, 2].map((k) => runtime.boneWorldMatrices[i * 16 + 12 + k]) as unknown as Vec3; };
  const goal = (name: string): Vec3 | null => reference.bones[theirs.get(name) ?? -1]?.position ?? null;
  const line = (at: typeof now, from: string, to: string): Vec3 | null => { const a = at(from), b = at(to); return a && b && minus(b, a); };
  const turned = new Map<string, number>(), resized: { name: string; ratio: number }[] = [], missing = new Set<string>();
  const turn = (name: string, axis: Vec3, angle: number) => {
    const i = own.get(name)!, s = Math.sin(angle / 2), by: Vec4 = [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
    pose = freeIks(model, holdBones(runtime, pose, [i]).turn(by), [i]);
    show();
    turned.set(name, (turned.get(name) ?? 0) + Math.abs(angle) * 180 / Math.PI);
  };
  /** 骨の向きをそろえる。軸まわりのひねりは、できるだけ変えない */
  const aim = (from: string, to: string) => {
    const a = unit(line(now, from, to)), b = unit(line(goal, from, to));
    if (!a || !b) { missing.add(from); return; }
    const axis = unit(cross(a, b)), angle = Math.acos(clamp(dot(a, b)));
    if (axis && angle > least) turn(from, axis, angle);
  };
  show();

  const ankles = () => { const at = sides.flatMap((s) => { const p = now(`${s}足首`); return p ? [p[1]] : []; }); return at.length > 0 ? at.reduce((x, y) => x + y) / at.length : null; };
  const floor = ankles();
  if (wants.has("lengths")) for (const [from, to] of [...spine, ...arms, ...legs]) {
    const a = line(now, from, to), b = line(goal, from, to), i = own.get(from);
    if (!a || !b || i === undefined) { missing.add(from); continue; }
    if (length(a) < 1e-3 || length(b) < 1e-3) continue;
    // 間に入る上半身2も一緒に伸ばす。太さは変えない
    // 肩の付け根の位置はモデルごとに違うので、肩は、左右の腕の間の幅がそろう長さにする
    const way = /肩$/.test(from) ? unit(wants.has("arms") ? b : a) : null, wide = way && Math.abs(way[0]) > 0.3 ? (goal(to)![0] - now(from)![0]) / way[0] : 0;
    const want = wide > length(a) * 0.4 && wide < length(a) * 2.5 ? wide : length(b);
    const chain = [i, ...(from === "上半身" && own.has("上半身2") ? [own.get("上半身2")!] : [])], first = length(a);
    for (let n = 0; n < 3; n++) {
      const v = line(now, from, to)!, by = want / length(v);
      pose = withBones(pose, chain.map((c) => {
        const old = pose.bones.get(c) ?? restBone, fit = boneAxes(model, c).map((axis) => Math.abs(dot(axis, line((name) => bones[own.get(name)!].position, from, to)!))), k = fit.indexOf(Math.max(...fit));
        return [c, { ...old, alone: true, scale: old.scale.map((s, j) => (j === k ? s * by : s)) as unknown as Vec3 }];
      }));
      show();
    }
    if (Math.abs(want / first - 1) >= 0.005) resized.push({ name: from, ratio: length(line(now, from, to)!) / first });
  }
  if (wants.has("arms")) {
    for (const [from, to] of arms) aim(from, to);
    for (const s of sides) hand(s);
  }
  if (wants.has("fingers")) for (const [from, to] of each(fingers)) if (own.has(from) || theirs.has(from)) aim(from, to);
  if (wants.has("legs")) for (const s of sides) {
    // 足先の向きは、足を回す前のまま保つ
    const foot = `${s}足首`, toe = `${s}つま先`, before = unit(line(now, foot, toe));
    aim(`${s}足`, `${s}ひざ`);
    aim(`${s}ひざ`, foot);
    const after = unit(line(now, foot, toe)), axis = before && after && unit(cross(after, before));
    if (axis && Math.acos(clamp(dot(after, before))) > least) turn(foot, axis, Math.acos(clamp(dot(after, before))));
  }
  // 足の長さか向きが変わっても、同じ高さに立たせる
  const low = ankles(), center = own.get("センター");
  if (floor !== null && low !== null && center !== undefined && Math.abs(floor - low) > 1e-3) {
    pose = freeIks(model, pose, sides.flatMap((s) => [`${s}足`, `${s}ひざ`, `${s}足首`].flatMap((name) => own.get(name) ?? [])));
    const old = pose.bones.get(center) ?? restBone, [x, y, z] = old.translation;
    pose = withBones(pose, [[center, { ...old, translation: [x, y + floor - low, z] }]]);
  }
  return { pose, turned: [...turned].map(([name, degrees]) => ({ name, degrees })), resized, missing: [...missing] };

  /** 手は、指の根元の並びで手のひらの向きも合わせる。ひねりは手捩があればそこへ渡し、手首が細くならないようにする */
  function hand(s: string) {
    const wrist = `${s}手首`, middle = `${s}中指１`, across = [`${s}人指１`, `${s}小指１`] as const;
    aim(wrist, middle);
    const roll = () => {
      const along = unit(line(now, wrist, middle)), a = line(now, ...across), b = line(goal, ...across);
      if (!along || !a || !b) return null;
      const flat = (v: Vec3) => unit(minus(v, scaled(along, dot(v, along)))), [x, y] = [flat(a), flat(b)];
      return x && y && { along, angle: Math.atan2(dot(cross(x, y), along), dot(x, y)) };
    };
    const twist = own.get(`${s}手捩`), forearm = unit(line(now, `${s}ひじ`, wrist));
    if (twist !== undefined && forearm) for (let n = 0; n < 3; n++) {
      const r = roll();
      if (!r || Math.abs(r.angle) < least) break;
      turn(`${s}手捩`, forearm, r.angle);
      aim(wrist, middle);
    }
    const rest = roll();
    if (rest && Math.abs(rest.angle) > least) turn(wrist, rest.along, rest.angle);
  }
}

/** model の初期姿勢を reference に合わせた、新しいモデル。どちらも変えない */
export const matchModel = (model: PmxModel, reference: PmxModel, parts: readonly MatchPart[]): PmxModel => bakePose(model, matchPose(model, reference, parts, restPose).pose);

/** これより小さい違い（約0.3度）は、合っているとみなす */
const least = 0.005;
const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scaled = (a: Vec3, by: number): Vec3 => [a[0] * by, a[1] * by, a[2] * by];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = (a: Vec3) => Math.hypot(...a);
const clamp = (v: number) => Math.max(-1, Math.min(1, v));
const unit = (v: Vec3 | null): Vec3 | null => { const l = v ? length(v) : 0; return v && l > 1e-6 ? scaled(v, 1 / l) : null; };
/** 体つきを、向きも長さもすべて合わせる */
export const matchBody = (model: PmxModel, reference: PmxModel): PmxModel => matchModel(model, reference, matchParts);
