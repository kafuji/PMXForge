/** 面を高さで切り、切り口の輪を調べる計算。頂点は、位置が同じなら1つとみなす（UVや材質の境で分かれているため）。 */
import type { PmxModel, PmxMorph, PmxVertices, Vec3 } from "./model.ts";
import { WeightType } from "./model.ts";
import { setWeights, weightsOf } from "./weights.ts";

export const pointOf = ({ positions: p }: PmxVertices, i: number): Vec3 => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];

/** 同じ位置の頂点に、同じ番号（その中で最初の頂点）を付ける */
export function weldIds({ positions, count }: PmxVertices): Int32Array {
  const first = new Map<string, number>(), ids = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const key = `${Math.round(positions[i * 3] * 1e4)},${Math.round(positions[i * 3 + 1] * 1e4)},${Math.round(positions[i * 3 + 2] * 1e4)}`;
    const known = first.get(key);
    if (known === undefined) first.set(key, i);
    ids[i] = known ?? i;
  }
  return ids;
}

/** 輪の上の1点。a から b への辺の、t の所。番号は weldIds のもので、a < b */
export interface RingPoint { readonly key: number; readonly a: number; readonly b: number; readonly t: number; readonly position: Vec3 }

/** 高さ y の切り口のうち、閉じた輪になっているもの。 */
export function ringsAt({ vertices: v, indices }: PmxModel, weld: Int32Array, y: number): RingPoint[][] {
  const p = v.positions, points = new Map<number, RingPoint>(), links = new Map<number, Set<number>>();
  const crossing = (i: number, j: number): number | null => {
    const a = Math.min(weld[i], weld[j]), b = Math.max(weld[i], weld[j]), ya = p[a * 3 + 1], yb = p[b * 3 + 1];
    if ((ya >= y) === (yb >= y)) return null;
    const key = a * v.count + b, t = (y - ya) / (yb - ya);
    if (!points.has(key)) points.set(key, { key, a, b, t, position: [p[a * 3] + (p[b * 3] - p[a * 3]) * t, y, p[a * 3 + 2] + (p[b * 3 + 2] - p[a * 3 + 2]) * t] });
    return key;
  };
  const link = (a: number, b: number) => { const set = links.get(a); if (set) set.add(b); else links.set(a, new Set([b])); };
  for (let f = 0; f + 2 < indices.length; f += 3) {
    const ends = [crossing(indices[f], indices[f + 1]), crossing(indices[f + 1], indices[f + 2]), crossing(indices[f + 2], indices[f])].filter((x) => x !== null);
    if (ends.length === 2 && ends[0] !== ends[1]) { link(ends[0], ends[1]); link(ends[1], ends[0]); }
  }
  const seen = new Set<number>(), rings: RingPoint[][] = [];
  for (const start of links.keys()) {
    if (seen.has(start)) continue;
    const path = [start];
    seen.add(start);
    for (let at = start; ;) {
      const next = [...links.get(at)!].find((k) => !seen.has(k));
      if (next === undefined) break;
      seen.add(next);
      path.push(at = next);
    }
    if (path.length > 2 && links.get(path.at(-1)!)!.has(start)) rings.push(path.map((k) => points.get(k)!));
  }
  return rings;
}

/** 輪が、縦の線 (x, z) を1周囲んでいるか */
export function encloses(ring: readonly { readonly position: Vec3 }[], x: number, z: number): boolean {
  let turn = 0;
  ring.forEach(({ position: a }, i) => {
    const b = ring[(i + 1) % ring.length].position;
    const d = Math.atan2(b[2] - z, b[0] - x) - Math.atan2(a[2] - z, a[0] - x);
    turn += d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d;
  });
  return Math.abs(turn) > Math.PI;
}

/** 新しい頂点。前からある（か、先に作った）頂点 a と b の間の、t の所 */
export interface Birth { readonly a: number; readonly b: number; readonly t: number }

/** 2つの頂点の間に頂点を足す。UV、ウェイト、モーフの動きも、間の値にする。 */
export function addBetween(model: PmxModel, births: readonly Birth[]): PmxModel {
  if (births.length === 0) return model;
  const v = model.vertices, extra = model.header.additionalUvCount * 4, count = v.count + births.length;
  const grow = <T extends Float32Array | Int32Array | Uint8Array>(from: T, width: number): T => { const to = new (from.constructor as new (n: number) => T)(count * width); to.set(from as never); return to; };
  const vertices = {
    count, positions: grow(v.positions, 3), normals: grow(v.normals, 3), uvs: grow(v.uvs, 2), additionalUvs: grow(v.additionalUvs, extra), edgeScales: grow(v.edgeScales, 1),
    weightTypes: grow(v.weightTypes, 1), boneIndices: grow(v.boneIndices, 4), boneWeights: grow(v.boneWeights, 4), sdef: v.sdef && grow(v.sdef, 9),
  };
  const mix = (list: Float32Array, width: number, to: number, { a, b, t }: Birth) => { for (let k = 0; k < width; k++) list[to * width + k] = list[a * width + k] + (list[b * width + k] - list[a * width + k]) * t; };
  births.forEach((x, n) => {
    const i = v.count + n;
    for (const [list, width] of [[vertices.positions, 3], [vertices.normals, 3], [vertices.uvs, 2], [vertices.additionalUvs, extra], [vertices.edgeScales, 1]] as const) mix(list, width, i, x);
    const l = Math.hypot(...vertices.normals.subarray(i * 3, i * 3 + 3)) || 1;
    for (let k = 0; k < 3; k++) vertices.normals[i * 3 + k] /= l;
    vertices.weightTypes[i] = vertices.weightTypes[x.a] === WeightType.QDEF ? WeightType.QDEF : WeightType.BDEF1;
    vertices.boneIndices.set([0, -1, -1, -1], i * 4);
    vertices.boneWeights[i * 4] = 1;
    setWeights(vertices, i, [...weightsOf(vertices, x.a).map(([bone, w]) => [bone, w * (1 - x.t)] as const), ...weightsOf(vertices, x.b).map(([bone, w]) => [bone, w * x.t] as const)]);
  });
  const morphs = model.morphs.map((x): PmxMorph => {
    if (x.type !== 1 && !(x.type >= 3 && x.type <= 7)) return x;
    const { indices, values } = x.offsets as { indices: Int32Array; values: Float32Array }, width = x.type === 1 ? 3 : 4;
    const at = new Map<number, number[]>(), added: number[] = [];
    indices.forEach((i, n) => at.set(i, [...values.subarray(n * width, (n + 1) * width)]));
    births.forEach(({ a, b, t }, n) => {
      const p = at.get(a), q = at.get(b);
      if (!p && !q) return;
      at.set(v.count + n, Array.from({ length: width }, (_, k) => (p?.[k] ?? 0) * (1 - t) + (q?.[k] ?? 0) * t));
      added.push(v.count + n);
    });
    return added.length === 0 ? x : { ...x, offsets: { indices: Int32Array.from([...indices, ...added]), values: Float32Array.from([...values, ...added.flatMap((i) => at.get(i)!)]) } } as PmxMorph;
  });
  return { ...model, vertices, morphs };
}

/** つながった面のまとまり。頂点ごとに、まとまりの番号を返す */
export function islands(indices: ArrayLike<number>, ids: Int32Array): Int32Array {
  const parent = Int32Array.from(ids.keys());
  const find = (i: number) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const join = (a: number, b: number) => { const x = find(a), y = find(b); if (x !== y) parent[Math.max(x, y)] = Math.min(x, y); };
  ids.forEach((id, i) => join(id, i));
  for (let f = 0; f + 2 < indices.length; f += 3) { join(indices[f], indices[f + 1]); join(indices[f + 1], indices[f + 2]); }
  return parent.map((_, i) => find(i));
}

/** 輪の上の1点にある頂点。UVなどの境では、同じ位置にいくつもある */
export interface RingNode { readonly vertices: readonly number[]; readonly position: Vec3 }
export interface Cut {
  readonly model: PmxModel;
  /** 切り口の上の側と下の側の輪。同じ並びで、頂点は別 */
  readonly upper: readonly RingNode[];
  readonly lower: readonly RingNode[];
  /** 面ごとの、切る前の面の番号 */
  readonly faces: Int32Array;
  /** 頂点ごとの、つながったまとまりの番号。輪の上と下は、つながっていないとみなす */
  readonly island: Int32Array;
}

/** 輪に沿って面を切り分ける。ほかの所の面は、同じ高さにあっても切らない。 */
export function cutAlong(model: PmxModel, weld: Int32Array, ring: readonly RingPoint[]): Cut {
  const { vertices: v, indices } = model, y = ring[0].position[1], on = new Map(ring.map((x, i) => [x.key, i]));
  const births: Birth[] = [], made = new Map<string, number>(), sides = [ring.map((): number[] => []), ring.map((): number[] => [])];
  const born = (i: number, j: number, side: 0 | 1): number => {
    const [a, b] = weld[i] < weld[j] ? [i, j] : [j, i], name = `${a},${b},${side}`, known = made.get(name);
    if (known !== undefined) return known;
    const at = on.get(weld[a] * v.count + weld[b])!, vertex = v.count + births.length;
    births.push({ a, b, t: ring[at].t });
    sides[side][at].push(vertex);
    made.set(name, vertex);
    return vertex;
  };
  const crosses = (i: number, j: number) => (v.positions[i * 3 + 1] >= y) !== (v.positions[j * 3 + 1] >= y) && on.has(Math.min(weld[i], weld[j]) * v.count + Math.max(weld[i], weld[j]));
  const { faces, ...next } = splitFaces(model, (tri) => {
    // 1つだけ反対側にある角を、先頭に回す
    const k = [0, 1, 2].find((n) => crosses(tri[n], tri[(n + 1) % 3]) && crosses(tri[n], tri[(n + 2) % 3]));
    if (k === undefined) return null;
    const [a, b, c] = [tri[k], tri[(k + 1) % 3], tri[(k + 2) % 3]], tip = v.positions[a * 3 + 1] >= y ? 0 : 1, rest = tip === 0 ? 1 : 0;
    const p = born(a, b, rest), q = born(a, c, rest);
    return [a, born(a, b, tip), born(a, c, tip), p, b, c, p, c, q];
  });
  const cut = addBetween({ ...model, ...next }, births), ids = Int32Array.from({ length: cut.vertices.count }, (_, i) => (i < v.count ? weld[i] : i));
  // 輪の上の点は、同じ側どうしだけをつなぐ
  const nodes = sides.map((side) => side.map((list, i): RingNode => { for (const x of list) ids[x] = list[0]; return { vertices: list, position: ring[i].position }; }));
  return { model: cut, faces, upper: nodes[0], lower: nodes[1], island: islands(cut.indices, ids) };
}

/** 面を分ける。split は、分けた後の頂点の並びか、そのままなら null を返す */
function splitFaces({ indices, materials }: PmxModel, split: (tri: readonly [number, number, number]) => readonly number[] | null): Pick<PmxModel, "indices" | "materials"> & { faces: Int32Array } {
  const out: number[] = [], faces: number[] = [];
  let at = 0;
  const next = materials.map((x) => {
    const end = Math.min(indices.length, at + Math.max(0, x.indexCount)), start = out.length;
    for (; at + 2 < end; at += 3) { const tri = [indices[at], indices[at + 1], indices[at + 2]] as const; for (const i of split(tri) ?? tri) out.push(i); while (faces.length < out.length / 3) faces.push(at / 3); }
    at = end;
    return out.length - start === x.indexCount ? x : { ...x, indexCount: out.length - start };
  });
  // どの材質にも属さない面は、そのまま残す
  for (; at + 2 < indices.length; at += 3) { out.push(indices[at], indices[at + 1], indices[at + 2]); faces.push(at / 3); }
  return { indices: Uint32Array.from(out), materials: next, faces: Int32Array.from(faces) };
}

/** 輪の辺を分けて、点を足す。at は、点を足す所（k 番目の点から次の点への間の割合）で、辺の順に並べる。足した点も含む輪と、面ごとの元の番号を返す */
export function addToRing(model: PmxModel, ring: readonly RingNode[], at: readonly { readonly after: number; readonly t: number }[]): { model: PmxModel; ring: RingNode[]; faces: Int32Array } {
  if (at.length === 0) return { model, ring: [...ring], faces: Int32Array.from({ length: model.indices.length / 3 }, (_, f) => f) };
  const node = new Map<number, number>(ring.flatMap(({ vertices }, i) => vertices.map((x) => [x, i] as const))), births: Birth[] = [], made = new Map<string, number>();
  const list = at.map(({ after, t }) => ({ after, t, vertices: [] as number[] }));
  const born = (a: number, b: number, n: number) => {
    const name = `${a},${b},${n}`, known = made.get(name);
    if (known !== undefined) return known;
    const vertex = model.vertices.count + births.length;
    births.push({ a, b, t: list[n].t });
    list[n].vertices.push(vertex);
    made.set(name, vertex);
    return vertex;
  };
  const { faces, ...next } = splitFaces(model, (tri) => {
    for (let k = 0; k < 3; k++) {
      const [a, b, c] = [tri[k], tri[(k + 1) % 3], tri[(k + 2) % 3]], i = node.get(a), j = node.get(b);
      if (i === undefined || j === undefined) continue;
      const forward = (i + 1) % ring.length === j;
      if (!forward && (j + 1) % ring.length !== i) continue;
      const from = forward ? a : b, to = forward ? b : a, points = list.flatMap((x, n) => (x.after === (forward ? i : j) ? [born(from, to, n)] : []));
      if (points.length === 0) return null;
      const line = [from, ...points, to];
      return line.slice(1).flatMap((x, n) => (forward ? [line[n], x, c] : [x, line[n], c]));
    }
    return null;
  });
  const grown = addBetween({ ...model, ...next }, births);
  return { model: grown, faces, ring: ring.flatMap((x, i) => [x, ...list.filter((p) => p.after === i).map(({ vertices }): RingNode => ({ vertices, position: pointOf(grown.vertices, vertices[0]) }))]) };
}

/** 出発点（いくつでも）から、面の辺に沿った道のり。limit より遠い頂点は含まない */
export function distancesFrom({ vertices: v, indices }: PmxModel, ids: Int32Array, starts: Iterable<number>, limit: number): Map<number, number> {
  const near = new Map<number, Set<number>>(), found = new Map<number, number>();
  const link = (a: number, b: number) => { const set = near.get(ids[a]); if (set) set.add(ids[b]); else near.set(ids[a], new Set([ids[b]])); };
  for (let f = 0; f + 2 < indices.length; f += 3) for (let k = 0; k < 3; k++) { const a = indices[f + k], b = indices[f + (k + 1) % 3]; link(a, b); link(b, a); }
  let front = new Set<number>();
  for (const i of starts) { found.set(ids[i], 0); front.add(ids[i]); }
  while (front.size > 0) {
    const next = new Set<number>();
    for (const i of front) for (const j of near.get(i) ?? []) {
      const p = pointOf(v, i), q = pointOf(v, j), d = found.get(i)! + Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
      if (d < limit && d < (found.get(j) ?? Infinity) - 1e-7) { found.set(j, d); next.add(j); }
    }
    front = next;
  }
  return found;
}
