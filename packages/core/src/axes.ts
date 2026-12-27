/** ボーンのローカル軸。モデルに書かれていないボーンでも、MMDが使う向きを返す。 */
import { BoneFlag } from "./model.ts";
import type { PmxModel, Vec3 } from "./model.ts";

/** MMDが、腕の向きに沿って回すボーン。ローカル軸が書かれていなくても、X軸を先へ向ける */
const armBone = /^[左右](?:肩|腕|ひじ|手首|[親人中薬小]指.*)$/;
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v: Vec3, least: number): Vec3 | null => { const l = Math.hypot(...v); return l > least ? [v[0] / l, v[1] / l, v[2] / l] : null; };

/** X・Y・Z軸の向き。決まっていなければ、モデル全体と同じ */
export function boneAxes({ bones }: PmxModel, index: number): readonly [Vec3, Vec3, Vec3] {
  const { flags, localAxis, fixedAxis, name, tailBone, tailOffset, position: p } = bones[index], tail = bones[tailBone ?? -1]?.position;
  let along: Vec3 = [0, 0, 0], z: Vec3 = [0, 0, 1];
  if (flags & BoneFlag.FixedAxis && fixedAxis) along = fixedAxis;
  else if (flags & BoneFlag.LocalAxis && localAxis) ({ x: along, z } = localAxis);
  else if (armBone.test(name)) along = tail ? [tail[0] - p[0], tail[1] - p[1], tail[2] - p[2]] : tailOffset ?? along;
  const x = unit(along, 1e-5);
  if (!x) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  // 軸が前後を向いていて、もう1つの軸が決まらないときは、上を使う
  const y = unit(cross(z, x), 1e-3) ?? unit(cross([0, 1, 0], x), 0)!;
  return [x, y, cross(x, y)];
}
