import { NearFaces, readMesh, readNumbers } from "../mesh.ts";
import type { Mesh } from "../mesh.ts";
import { WeightType } from "../model.ts";
import type { PmxModel, PmxVertices } from "../model.ts";
import type { Tool } from "../plugin.ts";
import { isUnder } from "./skeleton.ts";
import { setWeights, weightsOf } from "../weights.ts";

type Weights = ReadonlyMap<number, number>;
const read = (v: PmxVertices, i: number): Weights => { const out = new Map<number, number>(); for (const [b, w] of weightsOf(v, i)) out.set(b, (out.get(b) ?? 0) + w); return out; };
function mix(parts: readonly (readonly [Weights, number])[]): Weights {
  const out = new Map<number, number>(), total = parts.reduce((sum, [, share]) => sum + share, 0);
  for (const [weights, share] of parts) for (const [b, w] of weights) out.set(b, (out.get(b) ?? 0) + w * share / total);
  return out;
}
const gap = (a: Weights, b: Weights) => { let sum = 0; for (const k of new Set([...a.keys(), ...b.keys()])) sum += Math.abs((a.get(k) ?? 0) - (b.get(k) ?? 0)); return sum; };
const differ = (a: Weights, b: Weights) => gap(a, b) > 1e-3;

/** 曲げたときに開く継ぎ目、取り残される頂点、服から出る肌を、ウェイトだけで直す */
export const mendWeights: Tool = {
  id: "mend-weights", label: "ウェイトのほころびを直す",
  help: "曲げたときに開く継ぎ目をふさぎ、番号で指定した頂点のウェイトを周りや下の面に合わせる。頂点の位置と面は変えない",
  params: {
    seams: { kind: "boolean", label: "継ぎ目をそろえる", default: true, help: "同じ位置にあるのにウェイトの違う頂点を、周りになじむほうへ寄せてそろえる" },
    stray: { kind: "text", label: "周りになじませる頂点", default: "", help: "取り残された頂点の番号。「3-7,12」のように書く。周りの頂点のウェイトから、なめらかに埋め直す" },
    follow: { kind: "text", label: "下の面に合わせる頂点", default: "", help: "肌が突き抜ける服の頂点の番号。すぐ下にある肌と同じウェイトにし、その周りは少しずつ元につなぐ" },
  },
  run({ model, params, note }) {
    const m: PmxModel = model, v = m.vertices, mesh = readMesh(m), numbers = (key: "stray" | "follow", label: string) => {
      const list = readNumbers(params[key], v.count);
      if (!list) throw new Error(`「${label}」の番号が読めません。0〜${v.count - 1}の番号を「3-7,12」のように書いてください`);
      return new Set(list.map((i) => mesh.point[i]));
    };
    const stray = numbers("stray", "周りになじませる頂点"), follow = numbers("follow", "下の面に合わせる頂点");
    const twins = new Map(mesh.seams.map((list) => [list[0], list])), sdef = () => v.weightTypes.reduce((n, t) => n + Number(t === WeightType.SDEF), 0), before = sdef();
    /** 同じ位置の頂点は、いつも一緒に変える */
    const write = (point: number, weights: Weights) => { for (const i of twins.get(point) ?? [point]) if (differ(read(v, i), weights)) setWeights(v, i, [...weights]); };

    const around = neighbors(mesh, v.count);
    if (stray.size > 0 || follow.size > 0) {
      if (stray.size > 0) {
        const { filled, left } = fill(v, around, stray);
        for (const [i, weights] of filled) write(i, weights);
        if (filled.size > 0) note(`頂点${filled.size}か所のウェイトを、周りになじませる`);
        if (left > 0) note(`${left}か所は、指定していない頂点につながっていないため変えません`, "warning");
      }
      if (follow.size > 0) {
        const { made, left } = settle(m, mesh, around, follow);
        for (const [i, weights] of made) write(i, weights);
        if (made.size > 0) note(`頂点${made.size}か所のウェイトを、下の面に合わせる（なじませた周りも含む）`);
        if (left > 0) note(`${left}か所は、すぐ下に別の面がないか、物理で揺れるため変えません`, "warning");
      }
    }
    if (params.seams) {
      let changed = 0;
      for (const list of mesh.seams) {
        const all = list.map((i) => read(v, i));
        if (all.some((w) => differ(w, all[0]))) {
          // 片側だけが間違っていることが多いので、周りと合うほうを重く見る
          const near = around[list[0]].flatMap((j) => (twins.get(j) ?? [j]).map((i) => [read(v, i), 1] as const)), usual = near.length > 0 ? mix(near) : null;
          const mean = mix(all.map((w) => [w, usual ? 1 / (gap(w, usual) + 0.05) ** 2 : 1] as const));
          for (const i of list) setWeights(v, i, [...mean]);
          changed++;
        } else if (copyKind(v, list)) changed++;
      }
      note(changed > 0 ? `継ぎ目${changed}か所のウェイトをそろえる` : "ウェイトの違う継ぎ目はありません");
    }
    const lost = before - sdef();
    if (lost > 0) note(`頂点${lost}個は、SDEF から BDEF に変わります`, "warning");
  },
};

function neighbors({ edges }: Mesh, count: number): readonly (readonly number[])[] {
  const out: number[][] = Array.from({ length: count }, () => []);
  for (let e = 0; e < edges.length; e += 2) { out[edges[e]].push(edges[e + 1]); out[edges[e + 1]].push(edges[e]); }
  return out;
}

/** 指定した所を、外側から順に埋めてから、ならす */
function fill(v: PmxVertices, around: readonly (readonly number[])[], points: ReadonlySet<number>): { filled: Map<number, Weights>; left: number } {
  const filled = new Map<number, Weights>(), known = (i: number) => (points.has(i) ? filled.get(i) : read(v, i));
  const mean = (i: number) => { const parts = around[i].flatMap((j) => { const w = known(j); return w ? [[w, 1] as const] : []; }); return parts.length > 0 ? mix(parts) : null; };
  for (;;) {
    const ring = [...points].flatMap((i) => { const w = filled.has(i) ? null : mean(i); return w ? [[i, w] as const] : []; });
    if (ring.length === 0) break;
    for (const [i, w] of ring) filled.set(i, w);
  }
  for (let n = 0; n < 20; n++) for (const i of filled.keys()) filled.set(i, mean(i)!);
  return { filled, left: points.size - filled.size };
}

function settle(m: PmxModel, { island }: Mesh, around: readonly (readonly number[])[], points: ReadonlySet<number>): { made: Map<number, Weights>; left: number } {
  const { vertices: v, indices } = m, p = v.positions;
  let low = Infinity, high = -Infinity;
  for (let i = 1; i < p.length; i += 3) { low = Math.min(low, p[i]); high = Math.max(high, p[i]); }
  // 物理で揺れる部分は、体に合わせると揺れなくなる。揺れる面を手本にもしない
  const driven = new Set(m.rigidBodies.filter((b) => b.mode !== 0).map((b) => b.bone)), sways = m.bones.map((_, b) => [...driven].some((d) => d >= 0 && isUnder(m, b, d)));
  const loose = (i: number) => weightsOf(v, i).reduce((sum, [b, w]) => sum + (sways[b] ? w : 0), 0) > 0.2;
  const near = new NearFaces(m, Math.max((high - low) * 0.015, 1e-3)), made = new Map<number, Weights>();
  const below = (i: number) => {
    const at = i * 3, found = near.find(p[at], p[at + 1], p[at + 2], (f) => {
      const c = indices[f * 3], facing = [0, 1, 2].reduce((sum, k) => sum + v.normals[at + k] * v.normals[c * 3 + k], 0);
      // 向きの違う面は、反対の足や裏地。表の側にある面は、上に重ねた別の服
      return island[c] === island[i] || facing < 0.3 || loose(c) || [0, 1, 2].reduce((sum, k) => sum + v.normals[at + k] * ([0, 1, 2].reduce((x, j) => x + p[indices[f * 3 + j] * 3 + k], 0) / 3 - p[at + k]), 0) > 0;
    });
    return found && mix(found.share.map((share, k) => [read(v, indices[found.face * 3 + k]), share] as const).filter(([, share]) => share > 0));
  };
  let left = 0;
  for (const i of points) { const w = loose(i) ? null : below(i); if (w) made.set(i, w); else left++; }
  let ring: readonly number[] = [...made.keys()];
  for (const share of [0.8, 0.6, 0.4, 0.2]) {
    ring = [...new Set(ring.flatMap((i) => around[i]))].filter((i) => !made.has(i) && !points.has(i));
    for (const i of ring) { const w = below(i); if (w && !loose(i)) made.set(i, mix([[w, share], [read(v, i), 1 - share]])); }
  }
  return { made, left };
}

/** ウェイトは同じで、曲げ方（SDEF と BDEF など）だけが違う継ぎ目 */
function copyKind(v: PmxVertices, list: readonly number[]): boolean {
  const from = list.find((i) => v.weightTypes[i] === WeightType.SDEF) ?? list[0], round = v.weightTypes[from] === WeightType.SDEF && v.sdef;
  // BDEF1、2、4 は、同じウェイトなら同じ動きになる
  const special = (i: number) => (v.weightTypes[i] === WeightType.SDEF || v.weightTypes[i] === WeightType.QDEF ? v.weightTypes[i] : 0);
  let changed = false;
  for (const i of list) {
    if (special(i) === special(from) && !(round && [0, 1, 2, 3, 4, 5, 6, 7, 8].some((k) => Math.abs(v.sdef![i * 9 + k] - v.sdef![from * 9 + k]) > 1e-4))) continue;
    v.weightTypes[i] = v.weightTypes[from];
    v.boneIndices.copyWithin(i * 4, from * 4, from * 4 + 4);
    v.boneWeights.copyWithin(i * 4, from * 4, from * 4 + 4);
    if (round) v.sdef!.copyWithin(i * 9, from * 9, from * 9 + 9);
    changed = true;
  }
  return changed;
}
