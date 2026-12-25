/** 頂点のウェイトの付け替え。渡した配列を書き換えるので、写しに対して使う。 */
import { WeightType } from "./model.ts";
import type { PmxVertices } from "./model.ts";

const slots = (type: number) => (type === WeightType.BDEF1 ? 1 : type === WeightType.BDEF2 || type === WeightType.SDEF ? 2 : 4);

/** 頂点が付いているボーンと重み。重み0の枠は除く */
export function weightsOf(v: PmxVertices, i: number): [bone: number, weight: number][] {
  const type = v.weightTypes[i], at = i * 4;
  if (type === WeightType.BDEF1) return [[v.boneIndices[at], 1]];
  if (slots(type) === 2) { const w = v.boneWeights[at]; return ([[v.boneIndices[at], w], [v.boneIndices[at + 1], 1 - w]] as [number, number][]).filter(([, x]) => x !== 0); }
  return [0, 1, 2, 3].map((k): [number, number] => [v.boneIndices[at + k], v.boneWeights[at + k]]).filter(([, x]) => x !== 0);
}

/** 同じボーンをまとめ、重い順に4本までにして書く。4本に収まらない分は、残りに同じ割合で配る */
export function setWeights(v: PmxVertices, i: number, weights: readonly (readonly [bone: number, weight: number])[]): void {
  const sum = new Map<number, number>();
  for (const [bone, w] of weights) sum.set(bone, (sum.get(bone) ?? 0) + w);
  const all = [...sum].reduce((n, [, w]) => n + w, 0), best = [...sum].filter(([, w]) => w > 1e-5).sort((a, b) => b[1] - a[1]).slice(0, 4);
  const total = best.reduce((n, [, w]) => n + w, 0);
  if (best.length === 0 || !(total > 0)) return;
  const at = i * 4, n = best.length;
  // QDEF は、混ぜ方が変わらないようそのまま残す。SDEF の中心は2本の並びで決まるので、本数か並びが変わるなら BDEF にする
  v.weightTypes[i] = n === 1 ? WeightType.BDEF1 : v.weightTypes[i] === WeightType.QDEF ? WeightType.QDEF : n === 2 ? WeightType.BDEF2 : WeightType.BDEF4;
  for (let k = 0; k < 4; k++) {
    v.boneIndices[at + k] = best[k]?.[0] ?? -1;
    // 4本の合計は、元の合計のままにする（1でないモデルもある）
    v.boneWeights[at + k] = k < n ? best[k][1] / total * (n > 2 ? all : 1) : 0;
  }
  if (v.weightTypes[i] === WeightType.QDEF) for (let k = n; k < 4; k++) v.boneIndices[at + k] = -1;
}

/**
 * from に付いている重みを、ボーンに分け直す。share は、頂点ごとの分け方（合計1）。null なら変えない。
 * 丸ごと1本に移すだけなら、変形方法（SDEF など）はそのまま残る。変えた頂点の数を返す。
 */
export function splitWeight(v: PmxVertices, from: number, share: (x: number, y: number, z: number, vertex: number) => readonly (readonly [bone: number, ratio: number])[] | null): number {
  let changed = 0;
  for (let i = 0; i < v.count; i++) {
    const at = i * 4, used = slots(v.weightTypes[i]);
    let has = false;
    for (let k = 0; k < used; k++) has ||= v.boneIndices[at + k] === from;
    if (!has) continue;
    const parts = share(v.positions[i * 3], v.positions[i * 3 + 1], v.positions[i * 3 + 2], i)?.filter(([, r]) => r > 1e-5);
    if (!parts || parts.length === 0 || (parts.length === 1 && parts[0][0] === from)) continue;
    changed++;
    const present = [0, 1, 2, 3].slice(0, used).map((k) => v.boneIndices[at + k]);
    if (parts.length === 1 && !present.includes(parts[0][0])) {
      for (let k = 0; k < used; k++) if (v.boneIndices[at + k] === from) v.boneIndices[at + k] = parts[0][0];
      continue;
    }
    setWeights(v, i, weightsOf(v, i).flatMap(([bone, w]) => (bone === from ? parts.map(([b, r]) => [b, w * r] as const) : [[bone, w] as const])));
  }
  return changed;
}
