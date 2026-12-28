/** 頂点・辺・面の計算の土台。同じ位置の頂点（UVや材質の境目で分かれたもの）を1つの点として見る readMesh（mesh.ts）に、面の表を足す。 */
import { readMesh } from "../mesh.ts";
import type { Mesh } from "../mesh.ts";
import type { PmxModel, Vec3 } from "../model.ts";
import { faceRanges } from "../references.ts";

/** 番号ごとの一覧を、1本の配列に詰めたもの */
export class Lists {
  readonly #start: Int32Array;
  readonly #items: Int32Array;
  /** pairs は [番号, 値] を順に渡す関数。2回呼ぶ */
  constructor(count: number, each: (add: (key: number, value: number) => void) => void) {
    const start = this.#start = new Int32Array(count + 1);
    each((key) => { start[key + 1]++; });
    for (let i = 0; i < count; i++) start[i + 1] += start[i];
    const at = start.slice(), items = this.#items = new Int32Array(start[count]);
    each((key, value) => { items[at[key]++] = value; });
  }
  of(key: number): Int32Array { return this.#items.subarray(this.#start[key], this.#start[key + 1]); }
}

/** 辺を使う面と向き。面は2つまで持ち、count は使う面の数 */
export interface Edge { readonly a: number; readonly b: number; readonly faces: number[]; /** faces と同じ順。a から b へ回っていれば true */ readonly forward: boolean[] }

export class Topology {
  readonly model: PmxModel;
  readonly mesh: Mesh;
  readonly faceCount: number;
  /** 面ごとの材質。どの材質にも属さなければ -1 */
  readonly material: Int32Array;
  #vertexFaces: Lists | null = null;
  #pointFaces: Lists | null = null;
  #pointVertices: Lists | null = null;
  #around: Lists | null = null;
  #edges: Edge[] | null = null;

  constructor(model: PmxModel) {
    this.model = model;
    this.mesh = readMesh(model);
    this.faceCount = Math.floor(model.indices.length / 3);
    this.material = new Int32Array(this.faceCount).fill(-1);
    faceRanges(model).forEach(([from, to], m) => this.material.fill(m, Math.ceil(from / 3), Math.floor(to / 3)));
  }
  /** 頂点を使う面 */
  get vertexFaces(): Lists { return this.#vertexFaces ??= new Lists(this.model.vertices.count, (add) => this.model.indices.forEach((v, i) => add(v, Math.floor(i / 3)))); }
  /** 点に集まる面。境目の向こう側も含む */
  get pointFaces(): Lists { return this.#pointFaces ??= new Lists(this.model.vertices.count, (add) => this.model.indices.forEach((v, i) => add(this.mesh.point[v], Math.floor(i / 3)))); }
  get pointVertices(): Lists { return this.#pointVertices ??= new Lists(this.model.vertices.count, (add) => this.mesh.point.forEach((p, v) => add(p, v))); }
  /** 点の、辺でつながった隣 */
  get around(): Lists {
    const { edges } = this.mesh;
    return this.#around ??= new Lists(this.model.vertices.count, (add) => { for (let e = 0; e < edges.length; e += 2) { add(edges[e], edges[e + 1]); add(edges[e + 1], edges[e]); } });
  }
  get edges(): readonly Edge[] {
    if (this.#edges) return this.#edges;
    const found = new Map<number, Edge>(), { count } = this.model.vertices, { indices } = this.model, { point } = this.mesh;
    for (let i = 0; i < this.faceCount * 3; i++) {
      const p = point[indices[i]], q = point[indices[i % 3 === 2 ? i - 2 : i + 1]];
      if (p === q) continue;
      const a = Math.min(p, q), b = Math.max(p, q), key = a * count + b;
      let edge = found.get(key);
      if (!edge) found.set(key, edge = { a, b, faces: [], forward: [] });
      edge.faces.push(Math.floor(i / 3));
      edge.forward.push(p === a);
    }
    return this.#edges = [...found.values()];
  }
}

export const at3 = (list: ArrayLike<number>, i: number): Vec3 => [list[i * 3], list[i * 3 + 1], list[i * 3 + 2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const plus = (a: Vec3, b: Vec3, scale = 1): Vec3 => [a[0] + b[0] * scale, a[1] + b[1] * scale, a[2] + b[2] * scale];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const unit = (v: Vec3): Vec3 | null => { const l = Math.hypot(...v); return l > 1e-12 && Number.isFinite(l) ? [v[0] / l, v[1] / l, v[2] / l] : null; };
export const mixed = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** 面の表の向き。長さは面積の2倍。左手系で時計回りが表なので、ふつうの外積でよい */
export function faceNormal(positions: ArrayLike<number>, indices: ArrayLike<number>, face: number): Vec3 {
  const a = at3(positions, indices[face * 3]);
  return cross(sub(at3(positions, indices[face * 3 + 1]), a), sub(at3(positions, indices[face * 3 + 2]), a));
}
export const degrees = (cos: number): number => Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;

export function boundsOf(positions: ArrayLike<number>, vertices: Iterable<number>): { min: Vec3; max: Vec3; center: Vec3 } | null {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const v of vertices) for (let k = 0; k < 3; k++) { const x = positions[v * 3 + k]; if (x < min[k]) min[k] = x; if (x > max[k]) max[k] = x; }
  return min[0] <= max[0] ? { min: min as unknown as Vec3, max: max as unknown as Vec3, center: min.map((x, k) => (x + max[k]) / 2) as unknown as Vec3 } : null;
}
/** 長さの目安。モデルの高さ */
export function heightOf({ vertices: { positions } }: PmxModel): number {
  let low = Infinity, high = -Infinity;
  for (let i = 1; i < positions.length; i += 3) { if (positions[i] < low) low = positions[i]; if (positions[i] > high) high = positions[i]; }
  return high > low ? high - low : 1;
}
