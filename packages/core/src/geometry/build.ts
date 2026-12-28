/** 頂点と面を増やす・減らすときの、配列の作り直し。モーフの頂点の番号も一緒に直す。 */
import { fail } from "../commands.ts";
import { WeightType } from "../model.ts";
import type { PmxModel, PmxMorph, PmxVertexOffsets, PmxVertices } from "../model.ts";
import { setWeights, weightsOf } from "../weights.ts";
import { at3, unit } from "./topology.ts";

/** 新しい頂点の作り方。元の頂点の番号と、混ぜる割合（合計1） */
export type Mix = readonly (readonly [vertex: number, share: number])[];

export function refuseSoftBody(model: PmxModel): void {
  if (model.tail.length > 0) fail("ソフトボディを含むPMX 2.1では、頂点と面の数を変えられません");
}

/** 頂点を末尾に足す。位置、法線、UV、ウェイト、モーフの動きを混ぜる */
export function addVertices(model: PmxModel, mixes: readonly Mix[]): PmxModel {
  if (mixes.length === 0) return model;
  refuseSoftBody(model);
  const v = model.vertices, count = v.count + mixes.length;
  const blend = (source: Float32Array, width: number): Float32Array => {
    const out = new Float32Array(count * width);
    out.set(source);
    mixes.forEach((mix, i) => { for (let k = 0; k < width; k++) out[(v.count + i) * width + k] = mix.length === 1 ? source[mix[0][0] * width + k] : mix.reduce((sum, [j, share]) => sum + source[j * width + k] * share, 0); });
    return out;
  };
  const normals = blend(v.normals, 3), weightTypes = new Uint8Array(count), boneIndices = new Int32Array(count * 4).fill(-1), boneWeights = new Float32Array(count * 4);
  weightTypes.set(v.weightTypes); boneIndices.set(v.boneIndices); boneWeights.set(v.boneWeights);
  const next: PmxVertices = {
    count, positions: blend(v.positions, 3), normals, uvs: blend(v.uvs, 2), additionalUvs: blend(v.additionalUvs, model.header.additionalUvCount * 4),
    weightTypes, boneIndices, boneWeights, sdef: v.sdef && blend(v.sdef, 9), edgeScales: blend(v.edgeScales, 1),
  };
  mixes.forEach((mix, i) => {
    const at = v.count + i, [[first]] = mix;
    if (mix.length > 1) {
      const n = unit(at3(normals, at)) ?? at3(v.normals, first);
      normals.set(n, at * 3);
    }
    weightTypes[at] = v.weightTypes[first];
    const sameBones = mix.every(([j]) => v.weightTypes[j] === v.weightTypes[first] && [0, 1, 2, 3].every((k) => v.boneIndices[j * 4 + k] === v.boneIndices[first * 4 + k]));
    if (sameBones) {
      boneIndices.copyWithin(at * 4, first * 4, first * 4 + 4);
      for (let k = 0; k < 4; k++) boneWeights[at * 4 + k] = mix.reduce((sum, [j, share]) => sum + v.boneWeights[j * 4 + k] * share, 0);
    } else {
      // SDEF の中心は、ボーンの組が違うと混ぜられない
      if (weightTypes[at] === WeightType.SDEF) weightTypes[at] = WeightType.BDEF4;
      setWeights(next, at, mix.flatMap(([j, share]) => weightsOf(v, j).map(([b, w]) => [b, w * share] as const)));
      if (next.sdef) next.sdef.fill(0, at * 9, at * 9 + 9);
    }
  });
  return { ...model, vertices: next, morphs: model.morphs.map((m) => addOffsets(m, v.count, mixes)) };
}
function addOffsets(morph: PmxMorph, start: number, mixes: readonly Mix[]): PmxMorph {
  if (morph.type !== 1 && !(morph.type >= 3 && morph.type <= 7)) return morph;
  const { indices, values } = morph.offsets as PmxVertexOffsets, width = morph.type === 1 ? 3 : 4, at = new Map<number, number>();
  indices.forEach((v, i) => at.set(v, i));
  const more: number[] = [], moved: number[] = [];
  mixes.forEach((mix, i) => {
    if (!mix.some(([v]) => at.has(v))) return;
    more.push(start + i);
    for (let k = 0; k < width; k++) moved.push(mix.reduce((sum, [v, share]) => { const j = at.get(v); return j === undefined ? sum : sum + values[j * width + k] * share; }, 0));
  });
  return more.length === 0 ? morph : { ...morph, offsets: { indices: Int32Array.from([...indices, ...more]), values: Float32Array.from([...values, ...moved]) } } as PmxMorph;
}

/** 面を作り直す。of は、元の面の代わりに置く頂点の番号（3つずつ）を返す。材質の面数も直す */
export function replaceFaces(model: PmxModel, material: Int32Array, of: (face: number) => readonly number[]): PmxModel {
  refuseSoftBody(model);
  const indices: number[] = [], counts = model.materials.map(() => 0);
  for (let f = 0; f < material.length; f++) {
    const made = of(f);
    for (const v of made) indices.push(v);
    if (material[f] >= 0) counts[material[f]] += made.length;
  }
  return { ...model, indices: Uint32Array.from(indices), materials: model.materials.map((m, i) => (m.indexCount === counts[i] ? m : { ...m, indexCount: counts[i] })) };
}
