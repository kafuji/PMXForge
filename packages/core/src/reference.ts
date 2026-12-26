/** お手本モデルとの比べかた。体つきの違うモデルどうしでも読めるよう、角度は骨の向き、長さは骨ごとの割合で見る。 */
import { boneMap, dot, length, sides, sub, unit } from "./builtin/skeleton.ts";
import type { PmxModel, Vec3 } from "./model.ts";

/** 骨の向き（度）。down は水平から下がる角度、front は前へ出る角度 */
export interface BoneAngle { readonly down: number; readonly front: number }
export interface AngleDifference {
  readonly name: string;
  /** 比べる骨がなければ null */
  readonly model: BoneAngle | null;
  readonly reference: BoneAngle | null;
  /** 2つの向きのあいだの角度（度） */
  readonly between: number | null;
}
export interface LengthDifference {
  readonly name: string;
  readonly model: number | null;
  readonly reference: number | null;
  /** お手本を1としたときの長さ */
  readonly ratio: number | null;
}
export interface PoseDifference { readonly angles: readonly AngleDifference[]; readonly lengths: readonly LengthDifference[] }

const angleParts = [["肩", "腕"], ["腕", "ひじ"], ["ひじ", "手首"], ["手首", "中指１"]] as const;
const lengthParts: readonly (readonly [name: string, from: string, to: string])[] = [
  ["胴（上半身から首）", "上半身", "首"], ["首", "首", "頭"], ["肩幅（左右の腕の間）", "左腕", "右腕"],
  ...[["上腕", "腕", "ひじ"], ["前腕", "ひじ", "手首"], ["太もも", "足", "ひざ"], ["すね", "ひざ", "足首"]].flatMap(([name, from, to]) => sides.map((s) => [`${s}の${name}`, s + from, s + to] as const)),
];
const degrees = (radians: number) => radians * 180 / Math.PI;

/** 腕の向きと骨の長さを、お手本と比べる。どちらのモデルにもない骨の行は出さない */
export function comparePose(model: PmxModel, reference: PmxModel): PoseDifference {
  const [here, there] = [model, reference].map((m) => {
    const bones = boneMap(m), at = (name: string): Vec3 | null => m.bones[bones.get(name) ?? -1]?.position ?? null;
    return (from: string, to: string): Vec3 | null => { const a = at(from), b = at(to); return a && b && sub(b, a); };
  });
  const known = (x: { readonly model: unknown; readonly reference: unknown }) => x.model !== null || x.reference !== null;
  return {
    angles: sides.flatMap((s) => angleParts.map(([from, to]): AngleDifference => {
      const a = unit(here(s + from, s + to) ?? [0, 0, 0]), b = unit(there(s + from, s + to) ?? [0, 0, 0]), out = s === "左" ? 1 : -1;
      const angle = (v: Vec3 | null): BoneAngle | null => v && { down: degrees(Math.atan2(-v[1], v[0] * out)), front: degrees(Math.asin(Math.min(1, Math.max(-1, -v[2])))) };
      return { name: s + from, model: angle(a), reference: angle(b), between: a && b && degrees(Math.acos(Math.min(1, Math.max(-1, dot(a, b))))) };
    })).filter(known),
    lengths: lengthParts.map(([name, from, to]): LengthDifference => {
      const a = here(from, to), b = there(from, to), x = a && length(a), y = b && length(b);
      return { name, model: x, reference: y, ratio: x !== null && y ? x / y : null };
    }).filter(known),
  };
}
