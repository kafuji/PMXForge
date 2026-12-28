/** 面のつながりと、近い面の探し方。同じ位置にある頂点（UVや材質の境目で分かれたもの）は、1つの点として扱う。 */
import type { PmxModel } from "./model.ts";

export interface Mesh {
  /** 頂点ごとの点の番号。点の番号は、その位置にある初めの頂点 */
  readonly point: Int32Array;
  /** 同じ位置に2つ以上の頂点がある所 */
  readonly seams: readonly (readonly number[])[];
  /** 点と点を結ぶ辺。2つずつ並べる */
  readonly edges: Uint32Array;
  /** 点ごとの、つながった面のかたまり。番号は、かたまりの中の1つの点 */
  readonly island: Int32Array;
}

export function readMesh({ vertices: { count, positions }, indices }: PmxModel): Mesh {
  const point = new Int32Array(count), first = new Map<string, number>(), same = new Map<number, number[]>();
  for (let v = 0; v < count; v++) {
    const key = `${Math.round(positions[v * 3] * 1e4)},${Math.round(positions[v * 3 + 1] * 1e4)},${Math.round(positions[v * 3 + 2] * 1e4)}`, at = first.get(key);
    if (at === undefined) { first.set(key, v); point[v] = v; continue; }
    point[v] = at;
    const list = same.get(at);
    if (list) list.push(v); else same.set(at, [at, v]);
  }
  const seen = new Set<number>(), edges: number[] = [], groups = new Groups(count);
  for (let i = 0; i + 2 < indices.length; i += 3) for (let k = 0; k < 3; k++) {
    const a = point[indices[i + k]], b = point[indices[i + (k + 1) % 3]], key = Math.min(a, b) * count + Math.max(a, b);
    if (a === b || a === undefined || b === undefined || seen.has(key)) continue;
    seen.add(key);
    edges.push(a, b);
    groups.join(a, b);
  }
  return { point, seams: [...same.values()], edges: Uint32Array.from(edges), island: Int32Array.from(point, (p) => groups.of(p)) };
}

/** つながったものを、1つの組にまとめる */
export class Groups {
  readonly #up: Int32Array;
  constructor(count: number) { this.#up = Int32Array.from({ length: count }, (_, i) => i); }
  of(i: number): number {
    const up = this.#up;
    while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; }
    return i;
  }
  join(a: number, b: number): void { const x = this.of(a), y = this.of(b); if (x !== y) this.#up[Math.max(x, y)] = Math.min(x, y); }
}

export interface Near {
  /** 三角形の番号（indices の3つ組） */
  readonly face: number;
  /** 三角形の中の場所。3つの角の割合 */
  readonly share: readonly [number, number, number];
  readonly distance: number;
}
/** reach より近くにある面を探す。面は、範囲の升目に分けておく */
export class NearFaces {
  readonly #cells = new Map<number, number[]>();
  readonly #reach: number;
  readonly #model: PmxModel;
  constructor(model: PmxModel, reach: number) {
    this.#reach = reach;
    this.#model = model;
    const { indices, vertices: { positions: p } } = model;
    for (let f = 0; f * 3 + 2 < indices.length; f++) {
      const range = [0, 1, 2].map((k) => { const v = [0, 1, 2].map((c) => p[indices[f * 3 + c] * 3 + k]); return [this.#cell(Math.min(...v) - reach), this.#cell(Math.max(...v) + reach)]; });
      // 升目に比べて大きすぎる面は、背景の板など
      if (range.some(([a, b]) => !(b - a < 60))) continue;
      for (let x = range[0][0]; x <= range[0][1]; x++) for (let y = range[1][0]; y <= range[1][1]; y++) for (let z = range[2][0]; z <= range[2][1]; z++) {
        const key = this.#key(x, y, z), list = this.#cells.get(key);
        if (list) list.push(f); else this.#cells.set(key, [f]);
      }
    }
  }
  #cell(v: number): number { return Math.floor(v / this.#reach / 2); }
  #key(x: number, y: number, z: number): number { return ((x + 1e5) * 2e5 + y + 1e5) * 2e5 + z + 1e5; }

  /** skip が true を返す面は飛ばす */
  find(x: number, y: number, z: number, skip: (face: number) => boolean): Near | null {
    const { indices, vertices: { positions } } = this.#model;
    let best: Near | null = null, limit = this.#reach;
    for (const face of this.#cells.get(this.#key(this.#cell(x), this.#cell(y), this.#cell(z))) ?? []) {
      if (skip(face)) continue;
      const share = closest(positions, indices[face * 3] * 3, indices[face * 3 + 1] * 3, indices[face * 3 + 2] * 3, x, y, z);
      const at = (k: number) => share[0] * positions[indices[face * 3] * 3 + k] + share[1] * positions[indices[face * 3 + 1] * 3 + k] + share[2] * positions[indices[face * 3 + 2] * 3 + k];
      const distance = Math.hypot(x - at(0), y - at(1), z - at(2));
      if (distance < limit) { limit = distance; best = { face, share, distance }; }
    }
    return best;
  }
}

/** 三角形の上で、いちばん近い点 */
function closest(p: Float32Array, a: number, b: number, c: number, x: number, y: number, z: number): [number, number, number] {
  const abx = p[b] - p[a], aby = p[b + 1] - p[a + 1], abz = p[b + 2] - p[a + 2], acx = p[c] - p[a], acy = p[c + 1] - p[a + 1], acz = p[c + 2] - p[a + 2];
  const d1 = abx * (x - p[a]) + aby * (y - p[a + 1]) + abz * (z - p[a + 2]), d2 = acx * (x - p[a]) + acy * (y - p[a + 1]) + acz * (z - p[a + 2]);
  if (d1 <= 0 && d2 <= 0) return [1, 0, 0];
  const d3 = abx * (x - p[b]) + aby * (y - p[b + 1]) + abz * (z - p[b + 2]), d4 = acx * (x - p[b]) + acy * (y - p[b + 1]) + acz * (z - p[b + 2]);
  if (d3 >= 0 && d4 <= d3) return [0, 1, 0];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const t = d1 / (d1 - d3); return [1 - t, t, 0]; }
  const d5 = abx * (x - p[c]) + aby * (y - p[c + 1]) + abz * (z - p[c + 2]), d6 = acx * (x - p[c]) + acy * (y - p[c + 1]) + acz * (z - p[c + 2]);
  if (d6 >= 0 && d5 <= d6) return [0, 0, 1];
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const t = d2 / (d2 - d6); return [1 - t, 0, t]; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 >= d3 && d5 >= d6) { const t = (d4 - d3) / (d4 - d3 + d5 - d6); return [0, 1 - t, t]; }
  const sum = va + vb + vc;
  return sum > 0 ? [va / sum, vb / sum, vc / sum] : [1, 0, 0];
}

/** 頂点の番号の並びを、「3-7,12」のように短く書く */
export function writeNumbers(list: Iterable<number>): string {
  const sorted = [...new Set(list)].sort((a, b) => a - b), parts: string[] = [];
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(i === j ? `${sorted[i]}` : `${sorted[i]}-${sorted[j]}`);
    i = j + 1;
  }
  return parts.join(",");
}
/** writeNumbers の逆。書き方が違えば null */
export function readNumbers(text: string, count: number): number[] | null {
  const out = new Set<number>();
  for (const part of text.split(/[,、\s]+/).filter(Boolean)) {
    const [, from, to = from] = /^(\d+)(?:-(\d+))?$/.exec(part) ?? [];
    if (from === undefined || Number(to) >= count || Number(to) < Number(from)) return null;
    for (let v = Number(from); v <= Number(to); v++) out.add(v);
  }
  return [...out];
}
