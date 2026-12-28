/** 選んだ範囲の形・法線・UVを調べて、AIが読む短い表にする。 */
import { fail } from "../commands.ts";
import { Groups, writeNumbers } from "../mesh.ts";
import type { PmxModel, Vec3 } from "../model.ts";
import { findProblem, problemKinds, problemNames } from "./problems.ts";
import type { ProblemKind } from "./problems.ts";
import { pick } from "./select.ts";
import type { MeshSelector, Picked } from "./select.ts";
import { boundsOf, Topology } from "./topology.ts";
import { uvIslands } from "./uv.ts";

export interface MeshProblem {
  readonly kind: ProblemKind;
  readonly level: "warning" | "info";
  readonly label: string;
  /** 面の問題なら面の数、ほかは頂点の数 */
  readonly count: number;
  readonly unit: "faces" | "vertices";
  /** つながった所を1か所と数えた、大きい順のまとまり */
  readonly places: readonly { readonly count: number; readonly materials: readonly string[]; readonly center: Vec3; readonly numbers: string }[];
  readonly morePlaces?: number;
  readonly hint: string;
}
export interface MeshReport {
  readonly vertices: number;
  readonly faces: number;
  readonly min?: Vec3;
  readonly max?: Vec3;
  readonly islands: number;
  readonly uv?: { readonly min: readonly number[]; readonly max: readonly number[]; readonly islands: number };
  readonly materials: readonly { readonly index: number; readonly name: string; readonly vertices: number; readonly faces: number }[];
  readonly weights: readonly { readonly bone: string; readonly vertices: number }[];
  readonly problems: readonly MeshProblem[];
  /** numbers を頼んだときだけ */
  readonly vertexNumbers?: string;
}
export interface InspectOptions {
  readonly where?: MeshSelector;
  /** 調べる問題。省くとすべて */
  readonly checks?: readonly (ProblemKind | "normals" | "shape" | "uv" | "weights")[];
  /** 1種類につき返す、場所の数。省くと、checks があれば 4、なければ短くまとめる */
  readonly places?: number;
  /** 選んだ頂点の番号も返す */
  readonly numbers?: boolean;
}

const round = (v: number) => Number(v.toPrecision(4));
const cut = (text: string, longest: number) => (text.length <= longest ? text : `${text.slice(0, text.lastIndexOf(",", longest))},…`);

/** where に合う頂点と面の番号。run_script から使う */
export function selectMesh(model: PmxModel, where: MeshSelector): { vertices: number[]; faces: number[] } {
  const { vertices, faces } = pick(new Topology(model), where);
  return { vertices: [...vertices].sort((a, b) => a - b), faces: [...faces] };
}

export function inspectMesh(model: PmxModel, { where = { all: true }, checks, places, numbers = false }: InspectOptions = {}): MeshReport {
  const topology = new Topology(model), picked = pick(topology, where), { vertices, faces } = picked, { mesh: { island }, material } = topology, { uvs } = model.vertices;
  const kinds = problemNames.filter((k) => !checks || checks.includes(k) || checks.includes(problemKinds[k].group));
  for (const c of checks ?? []) if (!Object.hasOwn(problemKinds, c) && !["normals", "shape", "uv", "weights"].includes(c)) fail(`checks に「${c}」は使えません（normals, shape, uv, weights か、${problemNames.join(", ")}）`);
  const box = boundsOf(model.vertices.positions, vertices), used = new Map<number, { vertices: Set<number>; faces: number }>(), weighted = new Map<number, number>();
  for (const f of faces) {
    let row = used.get(material[f]);
    if (!row) used.set(material[f], row = { vertices: new Set(), faces: 0 });
    row.faces++;
    for (let k = 0; k < 3; k++) row.vertices.add(model.indices[f * 3 + k]);
  }
  const low = [Infinity, Infinity], high = [-Infinity, -Infinity];
  for (const v of vertices) {
    for (let k = 0; k < 2; k++) { low[k] = Math.min(low[k], uvs[v * 2 + k]); high[k] = Math.max(high[k], uvs[v * 2 + k]); }
    const main = [0, 1, 2, 3].reduce((best, k) => (model.vertices.boneWeights[v * 4 + k] > model.vertices.boneWeights[v * 4 + best] ? k : best), 0), b = model.vertices.boneIndices[v * 4 + main];
    weighted.set(b, (weighted.get(b) ?? 0) + 1);
  }
  const uvGroups = faces.size > 0 ? uvIslands(topology, faces) : null, uvParts = new Set<number>();
  if (uvGroups) for (const f of faces) uvParts.add(uvGroups.of(model.indices[f * 3]));
  return {
    vertices: vertices.size, faces: faces.size, ...(box ? { min: box.min.map(round) as unknown as Vec3, max: box.max.map(round) as unknown as Vec3 } : {}),
    islands: new Set([...vertices].map((v) => island[v])).size,
    ...(vertices.size > 0 ? { uv: { min: low.map(round), max: high.map(round), islands: uvParts.size } } : {}),
    materials: [...used].filter(([m]) => m >= 0).sort(([a], [b]) => a - b).map(([index, x]) => ({ index, name: model.materials[index].name, vertices: x.vertices.size, faces: x.faces })),
    weights: [...weighted].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([b, n]) => ({ bone: model.bones[b]?.name ?? `${b}`, vertices: n })),
    problems: kinds.flatMap((kind) => readProblem(topology, picked, kind, places ?? (checks ? 4 : problemKinds[kind].level === "info" ? 1 : 3), checks || places ? 400 : 100)).sort((a, b) => Number(a.level === "info") - Number(b.level === "info")),
    ...(numbers ? { vertexNumbers: writeNumbers(vertices) } : {}),
  };
}

function readProblem(topology: Topology, picked: Picked, kind: ProblemKind, most: number, longest: number): MeshProblem[] {
  const { model, mesh: { point, edges }, material } = topology, found = findProblem(topology, kind), byFace = found.faces !== undefined;
  const list = byFace ? found.faces.filter((f) => picked.faces.has(f)) : (found.vertices ?? []).filter((v) => picked.vertices.has(v));
  if (list.length === 0) return [];
  const groups = new Groups(model.vertices.count), corners = (f: number) => [0, 1, 2].map((k) => model.indices[f * 3 + k]);
  if (byFace) for (const f of list) { const [a, b, c] = corners(f).map((v) => point[v]); groups.join(a, b); groups.join(a, c); }
  else { const has = new Set(list.map((v) => point[v])); for (let e = 0; e < edges.length; e += 2) if (has.has(edges[e]) && has.has(edges[e + 1])) groups.join(edges[e], edges[e + 1]); }
  const parts = new Map<number, number[]>();
  for (const i of list) { const key = groups.of(point[byFace ? model.indices[i * 3] : i]), part = parts.get(key); if (part) part.push(i); else parts.set(key, [i]); }
  const sorted = [...parts.values()].sort((a, b) => b.length - a.length), { level, label, hint } = problemKinds[kind];
  return [{
    kind, level, label, count: list.length, unit: byFace ? "faces" : "vertices", hint,
    places: sorted.slice(0, most).map((part) => ({
      count: part.length, center: boundsOf(model.vertices.positions, byFace ? part.flatMap(corners) : part)!.center.map(round) as unknown as Vec3, numbers: cut(writeNumbers(part), longest),
      materials: [...new Set((byFace ? part : part.flatMap((v) => [...topology.vertexFaces.of(v)])).map((f) => material[f]))].filter((m) => m >= 0).map((m) => model.materials[m].name).slice(0, 6),
    })),
    ...(sorted.length > most ? { morePlaces: sorted.length - most } : {}),
  }];
}
