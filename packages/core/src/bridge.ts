/**
 * Blenderで編集中のメッシュを、開いているモデルに反映する。
 * Blenderの値で上書きするのではなく、つないだ時からBlenderで変わった分だけを当てる。
 * だから、往復で失われるもの（SDEF、頂点の順番）や、こちらで済ませた設定は残る。
 */
import { WeightType } from "./model.ts";
import type { PmxModel, PmxMorph, PmxVertexOffsets, PmxVertices } from "./model.ts";
import { faceRanges } from "./references.ts";
import { itemDefaults } from "./schema.ts";
import { setWeights } from "./weights.ts";

/** Blenderの1つのメッシュの、今の状態。座標とUVは、送る側でPMXの向きと単位に直してある */
export interface BridgeMesh {
  readonly object: string;
  /** マテリアルスロットごとの、PMXでの材質名 */
  readonly materials: readonly string[];
  /** 頂点ごとに3個 */
  readonly co: Float32Array;
  /** 面の角（ループ）ごと */
  readonly loopVert: Int32Array;
  readonly uv: Float32Array;
  readonly normal: Float32Array;
  /** 三角形ごと。tris はループの番号を3個ずつ、poly は分ける前の面の番号 */
  readonly tris: Int32Array;
  readonly poly: Int32Array;
  readonly mat: Int32Array;
  /** 分ける前の面ごとの、最初のループとスロット。四角形は動かすだけで分け方が変わるので、つながりはこちらで比べる */
  readonly start: Int32Array;
  readonly slot: Int32Array;
  readonly weights?: { readonly groups: readonly string[]; readonly start: Int32Array; readonly group: Int32Array; readonly weight: Float32Array };
  /** シェイプキーの、基本形からの差。変位のある頂点だけ */
  readonly keys?: readonly { readonly name: string; readonly index: Int32Array; readonly value: Float32Array }[];
}
/** つないだ時の対応。PMXの頂点とBlenderの面の角は、多対多なので両方の向きで持つ */
interface Link {
  readonly mesh: BridgeMesh;
  /** PMXの頂点 → ループ。Blenderにない頂点は -1 */
  readonly loopOf: Int32Array;
  /** ループ → PMXの頂点。PMXにない角は -1 */
  readonly vertexOf: Int32Array;
  /** 法線の本来の値。Blenderで元の形に戻したら、ここへ戻る */
  readonly first: { readonly mesh: BridgeMesh; readonly vertices: PmxVertices };
  /** PMXの位置と、Blenderの位置との差。足していくと丸めの誤差が溜まるので、いつもここから求める。null なら、次に動いた時に測る */
  readonly base: Float64Array | null;
}
interface Step { readonly model: PmxModel; readonly link: Link; readonly added: number; readonly removed: number; /** 頂点の番号を付け直したときの、前の番号 → 新しい番号 */ readonly map: Int32Array | null }

export interface BridgeResult {
  readonly model: PmxModel;
  /** 初めてつないだか */
  readonly first: boolean;
  /** 対応の付いた頂点の数と、PMXに対応する頂点のない面の角の数 */
  readonly linked: number;
  readonly unmatched: number;
  readonly added: number;
  readonly removed: number;
  /** ウェイトに使われているのに、モデルにないボーン */
  readonly missingBones: readonly string[];
}

/** 形の合う材質がない。新しいメッシュとして足すか、開くモデルを替えるか、人に決めてもらう */
export class UnmatchedMeshError extends Error { override name = "UnmatchedMeshError"; }

/** 開いている1つのモデルと、Blenderのメッシュたちとのつながり */
export class Bridge {
  #links: ReadonlyMap<string, Link> = new Map();
  /** 頂点とモーフの状態ごとの、その時のつながり。履歴を戻したときに、その時の形との違いから始められる */
  readonly #states = new WeakMap<PmxVertices, WeakMap<readonly PmxMorph[], ReadonlyMap<string, Link>>>();

  has(id: string): boolean { return this.#links.has(id); }
  /** 名前のあるものだけを残す */
  keep(ids: ReadonlySet<string>): void { this.#links = new Map([...this.#links].filter(([id]) => ids.has(id))); }

  /** 届いた形を model に当てる。add なら、つないだ時から形の合わない所も、新しい頂点と面として足す */
  receive(model: PmxModel, id: string, now: BridgeMesh, add = false): BridgeResult {
    const links = this.#follow(model), old = links.get(id);
    let step: Step;
    if (add) step = rebuild(model, old ?? linkMesh(model, now), now, true);
    else if (old) step = advance(model, old, now);
    else {
      const link = linkMesh(model, now);
      if (link.loopOf.every((l) => l < 0)) throw new UnmatchedMeshError("開いているモデルに、形の合う材質がありません");
      step = { model, link, added: 0, removed: 0, map: null };
    }
    const next = new Map(links).set(id, step.link);
    if (step.map) for (const [key, link] of next) if (key !== id) next.set(key, renumber(link, step.map, step.model));
    this.#links = next;
    const { vertices, morphs } = step.model, states = this.#states.get(vertices) ?? new WeakMap();
    this.#states.set(vertices, states.set(morphs, next));
    const count = (list: Int32Array, linked: boolean) => list.reduce((n, x) => n + (x >= 0 === linked ? 1 : 0), 0);
    return {
      model: step.model, first: !old, added: step.added, removed: step.removed,
      linked: count(step.link.loopOf, true), unmatched: count(step.link.vertexOf, false), missingBones: missingBones(step.model, now),
    };
  }

  /** つながりを、今のモデルに合わせる。こちらで頂点が変わっていることがある */
  #follow(model: PmxModel): ReadonlyMap<string, Link> {
    const known = this.#states.get(model.vertices)?.get(model.morphs);
    return new Map([...this.#links].flatMap(([id, link]): [string, Link][] => {
      const then = known?.get(id);
      if (then) return [[id, then]];
      if (link.loopOf.length === model.vertices.count) return [[id, { ...link, base: null, first: { mesh: link.mesh, vertices: model.vertices } }]];
      const again = linkMesh(model, link.mesh);
      return again.loopOf.some((l) => l >= 0) ? [[id, again]] : [];
    }));
  }
}

function renumber(link: Link, map: Int32Array, model: PmxModel): Link {
  const loopOf = new Int32Array(model.vertices.count).fill(-1);
  link.loopOf.forEach((l, p) => { if (l >= 0 && map[p] >= 0) loopOf[map[p]] = l; });
  return { ...link, loopOf, vertexOf: link.vertexOf.map((p) => (p < 0 ? -1 : map[p])), base: null, first: { mesh: link.mesh, vertices: model.vertices } };
}
function missingBones(model: PmxModel, { weights }: BridgeMesh): string[] {
  if (!weights) return [];
  const known = new Set(model.bones.map((x) => x.name)), used = new Set(weights.group);
  return [...used].map((i) => weights.groups[i]).filter((x) => !known.has(x));
}

const near = 0.002, nearUv = 0.002, cell = 0.05;
const cellKey = (x: number, y: number, z: number) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) | 0;

/** PMXとBlenderの頂点を、材質・位置・UV・法線の近さで結び付ける */
function linkMesh(model: PmxModel, mesh: BridgeMesh): Link {
  const { vertices: v, indices } = model, ranges = faceRanges(model);
  const loopOf = new Int32Array(v.count).fill(-1), vertexOf = new Int32Array(mesh.loopVert.length).fill(-1);
  // 同じ名前の材質どうしで比べる。名前の合わないもの（どちらかで改名した材質）は、まとめて比べる
  const names = new Set(model.materials.map((x) => x.name)), slots = new Set(mesh.materials);
  const groups = new Map<string | null, { loops: number[]; points: number[] }>();
  const group = (name: string | null) => { let g = groups.get(name); if (!g) groups.set(name, g = { loops: [], points: [] }); return g; };
  for (let t = 0; t < mesh.mat.length; t++) {
    const name = mesh.materials[mesh.mat[t]] ?? "", { loops } = group(names.has(name) ? name : null);
    loops.push(mesh.tris[t * 3], mesh.tris[t * 3 + 1], mesh.tris[t * 3 + 2]);
  }
  model.materials.forEach(({ name }, m) => { const { points } = group(slots.has(name) ? name : null); for (let i = ranges[m][0]; i < ranges[m][1]; i++) points.push(indices[i]); });
  for (const g of groups.values()) {
    const loops = [...new Set(g.loops)], points = [...new Set(g.points)].filter((p) => p < v.count);
    if (loops.length === 0 || points.length === 0) continue;
    const grid = (ids: readonly number[], at: (i: number) => number, from: Float32Array) => {
      const cells = new Map<number, number[]>();
      for (const i of ids) {
        const k = at(i) * 3, key = cellKey(Math.floor(from[k] / cell), Math.floor(from[k + 1] / cell), Math.floor(from[k + 2] / cell));
        const list = cells.get(key); if (list) list.push(i); else cells.set(key, [i]);
      }
      return cells;
    };
    const best = (cells: Map<number, number[]>, p: Float32Array, a: number, uv: Float32Array, u: number, n: Float32Array, b: number,
      toP: (i: number) => number, fromP: Float32Array, fromUv: Float32Array, fromN: Float32Array) => {
      let found = -1, score = Infinity;
      const lo = [0, 1, 2].map((k) => Math.floor((p[a + k] - near) / cell)), hi = [0, 1, 2].map((k) => Math.floor((p[a + k] + near) / cell));
      for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
        for (const i of cells.get(cellKey(x, y, z)) ?? []) {
          const q = toP(i) * 3, d = Math.max(Math.abs(fromP[q] - p[a]), Math.abs(fromP[q + 1] - p[a + 1]), Math.abs(fromP[q + 2] - p[a + 2]));
          if (d > near) continue;
          const e = Math.max(Math.abs(fromUv[i * 2] - uv[u]), Math.abs(fromUv[i * 2 + 1] - uv[u + 1]));
          if (e > nearUv) continue;
          const s = d + e + (1 - (fromN[i * 3] * n[b] + fromN[i * 3 + 1] * n[b + 1] + fromN[i * 3 + 2] * n[b + 2]));
          if (s < score) { score = s; found = i; }
        }
      }
      return found;
    };
    const vert = (l: number) => mesh.loopVert[l], self = (p: number) => p;
    const loopCells = grid(loops, vert, mesh.co), pointCells = grid(points, self, v.positions);
    for (const p of points) {
      if (loopOf[p] >= 0) continue;
      loopOf[p] = best(loopCells, v.positions, p * 3, v.uvs, p * 2, v.normals, p * 3, vert, mesh.co, mesh.uv, mesh.normal);
    }
    for (const l of loops) vertexOf[l] = best(pointCells, mesh.co, vert(l) * 3, mesh.uv, l * 2, mesh.normal, l * 3, self, v.positions, v.uvs, v.normals);
  }
  return { mesh, loopOf, vertexOf, first: { mesh, vertices: v }, base: null };
}

const same = (a: ArrayLike<number>, b: ArrayLike<number>) => { if (a === b) return true; if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };

/** 今のスロット → 前のスロット。名前で探し、Blenderで改名しただけなら同じ番号のものとみなす。なければ -1 */
function oldSlots(old: BridgeMesh, now: BridgeMesh): number[] {
  return now.materials.map((name, i) => {
    if (old.materials[i] === name) return i;
    const at = old.materials.indexOf(name);
    return at >= 0 ? at : i < old.materials.length && !now.materials.includes(old.materials[i]) ? i : -1;
  });
}

function advance(model: PmxModel, link: Link, now: BridgeMesh): Step {
  const { mesh: old } = link;
  const steady = same(old.loopVert, now.loopVert) && same(old.start, now.start) && same(old.slot, now.slot) && oldSlots(old, now).every((x, i) => x === i || !now.slot.includes(i));
  return steady && !splitsUv(link, now) ? move(model, link, now) : rebuild(model, link, now);
}

/** 1つのPMXの頂点を共有する角どうしで、UVの動きが違うか */
function splitsUv({ mesh: old, loopOf, vertexOf }: Link, now: BridgeMesh): boolean {
  if (same(old.uv, now.uv)) return false;
  for (let l = 0; l < vertexOf.length; l++) {
    const p = vertexOf[l], r = p < 0 ? -1 : loopOf[p];
    if (r < 0 || r === l) continue;
    if (Math.abs(now.uv[l * 2] - now.uv[r * 2]) > nearUv || Math.abs(now.uv[l * 2 + 1] - now.uv[r * 2 + 1]) > nearUv) return true;
  }
  return false;
}

/** 面のつながりが同じとき。頂点の番号も数も変えない */
function move(model: PmxModel, link: Link, now: BridgeMesh): Step {
  const { mesh: old, loopOf, first } = link, v = model.vertices;
  const positions = v.positions.slice(), normals = v.normals.slice(), uvs = v.uvs.slice(), sdef = v.sdef?.slice() ?? null;
  const base = link.base ?? new Float64Array(v.count * 3);
  if (!link.base) for (let p = 0; p < v.count; p++) if (loopOf[p] >= 0) for (let k = 0; k < 3; k++) base[p * 3 + k] = v.positions[p * 3 + k] - old.co[old.loopVert[loopOf[p]] * 3 + k];
  let moved = false, turned = false, slid = false;
  for (let p = 0; p < v.count; p++) {
    const l = loopOf[p];
    if (l < 0) continue;
    const q = now.loopVert[l] * 3, a = p * 3;
    for (let k = 0; k < 3; k++) {
      const d = now.co[q + k] - old.co[q + k];
      if (d === 0) continue;
      positions[a + k] = base[a + k] + now.co[q + k];
      if (sdef) for (let c = 0; c < 9; c += 3) sdef[p * 9 + c + k] += d;
      moved = true;
    }
    for (let k = 0; k < 2; k++) { const d = now.uv[l * 2 + k] - old.uv[l * 2 + k]; if (d !== 0) { uvs[p * 2 + k] += d; slid = true; } }
    const n = l * 3, turn = (m: BridgeMesh) => Math.abs(now.normal[n] - m.normal[n]) + Math.abs(now.normal[n + 1] - m.normal[n + 1]) + Math.abs(now.normal[n + 2] - m.normal[n + 2]);
    if (turn(old) > 1e-4) {
      // 番号が変わっていなければ、つないだ時の向きに戻ったら元の法線に戻す
      const back = first.vertices.count === v.count && first.mesh.loopVert.length === now.loopVert.length && turn(first.mesh) < 1e-3;
      for (let k = 0; k < 3; k++) normals[a + k] = back ? first.vertices.normals[a + k] : now.normal[n + k];
      turned = true;
    }
  }
  let vertices: PmxVertices = moved || turned || slid
    ? { ...v, ...(moved ? { positions, sdef } : {}), ...(turned ? { normals } : {}), ...(slid ? { uvs } : {}) } : v;
  vertices = paint(model, link, now, vertices);
  const morphs = shape(link, now, (p) => (loopOf[p] < 0 ? -1 : now.loopVert[loopOf[p]]), model.morphs, vertices.count);
  const next = vertices === v && morphs === model.morphs ? model : { ...model, vertices, morphs };
  return { model: next, link: { ...link, mesh: keep(old, now), base }, added: 0, removed: 0, map: null };
}
/** 送られてこなかったものは、前の値のままとみなす */
const keep = (old: BridgeMesh, now: BridgeMesh): BridgeMesh => ({ ...now, weights: now.weights ?? old.weights, keys: now.keys ?? old.keys });

type Weights = NonNullable<BridgeMesh["weights"]>;
const weightsAt = (w: Weights, i: number) => { const out: [string, number][] = []; for (let k = w.start[i]; k < w.start[i + 1]; k++) out.push([w.groups[w.group[k]], w.weight[k]]); return out; };
/** ウェイトが変わった頂点だけを書き換える。触っていない頂点は、SDEFも、こちらで付け替えた分も残る */
function paint(model: PmxModel, { mesh: old, loopOf }: Link, now: BridgeMesh, v: PmxVertices): PmxVertices {
  const a = old.weights, b = now.weights;
  if (!a || !b || a === b || (same(a.start, b.start) && same(a.group, b.group) && same(a.weight, b.weight) && a.groups.join("\n") === b.groups.join("\n"))) return v;
  const bones = new Map(model.bones.map((x, i) => [x.name, i]));
  const changed = new Uint8Array(b.start.length - 1);
  for (let i = 0; i < changed.length; i++) {
    const x = weightsAt(a, i), y = weightsAt(b, i);
    changed[i] = x.length !== y.length || x.some(([n, w], k) => n !== y[k][0] || Math.abs(w - y[k][1]) > 1e-5) ? 1 : 0;
  }
  let next: PmxVertices | null = null;
  for (let p = 0; p < v.count; p++) {
    const i = loopOf[p] < 0 ? -1 : now.loopVert[loopOf[p]];
    if (i < 0 || !changed[i]) continue;
    next ??= { ...v, weightTypes: v.weightTypes.slice(), boneIndices: v.boneIndices.slice(), boneWeights: v.boneWeights.slice() };
    setWeights(next, p, weightsAt(b, i).flatMap(([n, w]) => (bones.has(n) ? [[bones.get(n)!, w] as const] : [])));
  }
  return next ?? v;
}

/** シェイプキーの変わった分を、同じ名前の頂点モーフに当てる */
function shape({ mesh: old }: Link, now: BridgeMesh, vertOf: (p: number) => number, morphs: readonly PmxMorph[], count: number): readonly PmxMorph[] {
  if (!now.keys || !old.keys || now.keys === old.keys) return morphs;
  const before = new Map(old.keys.map((x) => [x.name, x]));
  const size = now.co.length / 3;
  let next = morphs;
  for (const key of now.keys) {
    const was = before.get(key.name), at = morphs.findIndex((x) => x.type === 1 && x.name === key.name);
    if (at < 0 || !was || (same(was.index, key.index) && same(was.value, key.value))) continue;
    const delta = new Float32Array(size * 3);
    key.index.forEach((i, k) => { for (let c = 0; c < 3; c++) delta[i * 3 + c] += key.value[k * 3 + c]; });
    was.index.forEach((i, k) => { for (let c = 0; c < 3; c++) delta[i * 3 + c] -= was.value[k * 3 + c]; });
    const morph = morphs[at] as Extract<PmxMorph, { offsets: PmxVertexOffsets }>, rows = new Map<number, [number, number, number]>();
    morph.offsets.indices.forEach((p, k) => rows.set(p, [morph.offsets.values[k * 3], morph.offsets.values[k * 3 + 1], morph.offsets.values[k * 3 + 2]]));
    let changed = false;
    for (let p = 0; p < count; p++) {
      const i = vertOf(p) * 3;
      if (i < 0 || Math.abs(delta[i]) + Math.abs(delta[i + 1]) + Math.abs(delta[i + 2]) < 1e-5) continue;
      const r = rows.get(p) ?? [0, 0, 0];
      const moved: [number, number, number] = [r[0] + delta[i], r[1] + delta[i + 1], r[2] + delta[i + 2]];
      if (Math.max(...moved.map(Math.abs)) < 1e-5) rows.delete(p); else rows.set(p, moved);
      changed = true;
    }
    if (!changed) continue;
    if (next === morphs) next = morphs.slice();
    (next as PmxMorph[])[at] = { ...morph, offsets: { indices: Int32Array.from(rows.keys()), values: Float32Array.from([...rows.values()].flat()) } };
  }
  return next;
}

const bits = new Int32Array(1), float = new Float32Array(bits.buffer);
const raw = (x: number) => { float[0] = x; return bits[0]; };

type CornerHash = (m: BridgeMesh, l: number, slot: number) => number;
type CornerMatch = (l: number, slot: number, now: BridgeMesh, m: number) => boolean;
/** ぴったり同じ値の角を、すばやく探す表 */
class CornerTable {
  readonly #heads = new Map<number, number>();
  readonly #next: Int32Array;
  readonly #hash: CornerHash;
  readonly #same: CornerMatch;
  constructor(size: number, hash: CornerHash, equal: CornerMatch) { this.#next = new Int32Array(size).fill(-1); this.#hash = hash; this.#same = equal; }
  add(mesh: BridgeMesh, l: number, slot: number): void { const h = this.#hash(mesh, l, slot); this.#next[l] = this.#heads.get(h) ?? -1; this.#heads.set(h, l); }
  *find(now: BridgeMesh, l: number, slot: number): Iterable<number> {
    for (let x = this.#heads.get(this.#hash(now, l, slot)) ?? -1; x >= 0; x = this.#next[x]) if (this.#same(x, slot, now, l)) yield x;
  }
}

/** 面と、その角にある頂点。三角形がどの面のものかを探す */
class Faces {
  readonly list = new Map<number, { readonly slot: number; readonly tris: number[]; readonly corners: Set<number>; found: number }>();
  readonly #at = new Map<number, number[]>();
  constructor(mesh: BridgeMesh, vertexOf: Int32Array) {
    for (let t = 0; t < mesh.mat.length; t++) {
      const id = mesh.poly[t];
      let face = this.list.get(id);
      if (!face) this.list.set(id, face = { slot: mesh.mat[t], tris: [], corners: new Set(), found: 0 });
      face.tris.push(t);
      for (let k = 0; k < 3; k++) {
        const p = vertexOf[mesh.tris[t * 3 + k]];
        if (p < 0 || face.corners.has(p)) continue;
        face.corners.add(p);
        const list = this.#at.get(p);
        if (list) list.push(id); else this.#at.set(p, [id]);
      }
    }
  }
  /** 3つの角をすべて持ち、まだ三角形が足りない面。見つけたら数える */
  take(a: number, b: number, c: number, fits: (slot: number) => boolean = () => true): number {
    for (const id of this.#at.get(a) ?? []) {
      const x = this.list.get(id)!;
      if (x.found < x.tris.length && x.corners.has(b) && x.corners.has(c) && fits(x.slot)) { x.found++; return id; }
    }
    return -1;
  }
}

/** 面のつながりが変わったとき。残った頂点は番号の順を保ち、新しい頂点は後ろに足す。残った面の並びも変えない（半透明の重なり順のため） */
function rebuild(given: PmxModel, link: Link, now: BridgeMesh, adopt = false): Step {
  const { mesh: old } = link;
  if (given.tail.length > 0) throw new Error("ソフトボディを含むPMX 2.1では、頂点の数を変える編集を受け取れません");
  const before = oldSlots(old, now), size = old.loopVert.length;
  /** 前のスロットの番号で比べる。前になかったスロットは、どれとも合わない */
  const slotOfNow = (slot: number) => (before[slot] ?? -1) >= 0 ? before[slot] : -2 - slot;
  const oldSlot = new Int32Array(size).fill(-1);
  // 1. 動いていない角は、直前の状態と位置・UV・材質がぴったり同じ。形も同時に動いていたら、頂点の番号とUVが同じものを探す
  const uvSame = (l: number, m: number) => old.uv[l * 2] === now.uv[m * 2] && old.uv[l * 2 + 1] === now.uv[m * 2 + 1];
  const places = new CornerTable(size, (m, l, slot) => {
    const q = m.loopVert[l] * 3;
    return Math.imul(Math.imul(Math.imul(Math.imul(Math.imul(raw(m.co[q]), 31) + raw(m.co[q + 1]), 31) + raw(m.co[q + 2]), 31) + raw(m.uv[l * 2]), 31) + raw(m.uv[l * 2 + 1]), 31) + slot | 0;
  }, (l, slot, _, m) => {
    const a = old.loopVert[l] * 3, b = now.loopVert[m] * 3;
    return oldSlot[l] === slot && old.co[a] === now.co[b] && old.co[a + 1] === now.co[b + 1] && old.co[a + 2] === now.co[b + 2] && uvSame(l, m);
  });
  const numbers = new CornerTable(size, (m, l, slot) => Math.imul(Math.imul(Math.imul(m.loopVert[l], 31) + raw(m.uv[l * 2]), 31) + raw(m.uv[l * 2 + 1]), 31) + slot | 0,
    (l, slot, _, m) => oldSlot[l] === slot && old.loopVert[l] === now.loopVert[m] && uvSame(l, m));
  for (let t = 0; t < old.mat.length; t++) for (let k = 0; k < 3; k++) {
    const l = old.tris[t * 3 + k];
    if (oldSlot[l] !== -1) continue;
    oldSlot[l] = old.mat[t];
    places.add(old, l, old.mat[t]);
    numbers.add(old, l, old.mat[t]);
  }
  const facing = (a: number, b: number) => old.normal[a * 3] * now.normal[b * 3] + old.normal[a * 3 + 1] * now.normal[b * 3 + 1] + old.normal[a * 3 + 2] * now.normal[b * 3 + 2];
  const turn = (a: number, b: number) => Math.abs(old.normal[a * 3] - now.normal[b * 3]) + Math.abs(old.normal[a * 3 + 1] - now.normal[b * 3 + 1]) + Math.abs(old.normal[a * 3 + 2] - now.normal[b * 3 + 2]) > 1e-4;
  const nearest = (hits: Iterable<number>, l: number) => { let best = -1, score = -Infinity; for (const h of hits) { const s = facing(h, l); if (s > score) { score = s; best = h; } } return best; };

  const v = given.vertices, vertexOf = new Int32Array(now.loopVert.length).fill(-1);
  const fresh: { loop: number; donor: number }[] = [], made = new Map<string, number>();
  const kin = new Map<number, number>(); // Blenderの頂点 → 残っているPMXの頂点
  /** つないだ時から、PMXに対応する頂点のない角。腕の角度が違うなど、形の合わない所なので、つながりが変わっても、adopt でなければ足さない */
  const foreign = new Uint8Array(now.loopVert.length);
  const todo: [number, number][] = [], taken = new Uint8Array(v.count), shifted = new Map<number, number>(), turned = new Map<number, number>();
  for (let t = 0; t < now.mat.length; t++) for (let k = 0; k < 3; k++) {
    const l = now.tris[t * 3 + k];
    if (vertexOf[l] >= 0 || foreign[l]) continue;
    const best = nearest(places.find(now, l, slotOfNow(now.mat[t])), l);
    if (best < 0 || (adopt && link.vertexOf[best] < 0)) { todo.push([l, now.mat[t]]); continue; }
    const p = link.vertexOf[best];
    if (p < 0) { foreign[l] = 1; continue; }
    vertexOf[l] = p;
    taken[p] = 1;
    if (turn(best, l)) turned.set(p, l);
    kin.set(now.loopVert[l], p);
  }
  for (const [l, slot] of todo) {
    if (vertexOf[l] >= 0) continue;
    const h = nearest(numbers.find(now, l, slotOfNow(slot)), l), q = h < 0 ? -1 : link.vertexOf[h];
    if (q >= 0 && !taken[q]) { vertexOf[l] = q; shifted.set(q, l); if (turn(h, l)) turned.set(q, l); kin.set(now.loopVert[l], q); continue; }
    const n = [0, 1, 2].map((k) => Math.round(now.normal[l * 3 + k] * 50)), key = `${slot} ${now.loopVert[l]} ${Math.round(now.uv[l * 2] * 4096)} ${Math.round(now.uv[l * 2 + 1] * 4096)} ${n}`;
    let p = made.get(key);
    if (p === undefined) { p = v.count + fresh.length; made.set(key, p); fresh.push({ loop: l, donor: kin.get(now.loopVert[l]) ?? -1 }); }
    vertexOf[l] = p;
  }
  // 2. ウェイトの手がかりがない頂点は、面でつながった隣から借りる
  const beside = new Map<number, number>();
  for (let t = 0; t < now.mat.length; t++) {
    const c = [0, 1, 2].map((k) => vertexOf[now.tris[t * 3 + k]]), ok = c.find((p) => p >= 0 && p < v.count);
    if (ok !== undefined) for (const p of c) if (p >= v.count) beside.set(p, ok);
  }

  // 3. 面。まず、もとの三角形のうちこのメッシュのものを見分ける。ほかのメッシュや、Blenderにない面には触れない
  const twin = (p: number) => { const l = link.loopOf[p] ?? -1; return l < 0 ? -1 : link.vertexOf[l]; }; // 同じ場所に重なった頂点は、対応の付いた1つで代表する
  const oldFaces = new Faces(old, link.vertexOf), votes = old.materials.map(() => new Map<number, number>()), own = new Uint8Array(given.indices.length / 3);
  const each = (m: PmxModel, run: (material: number, at: number, a: number, b: number, c: number) => void) =>
    faceRanges(m).forEach(([start, end], i) => { for (let k = start; k + 2 < end; k += 3) run(i, k, m.indices[k], m.indices[k + 1], m.indices[k + 2]); });
  each(given, (m, at, a, b, c) => {
    const id = oldFaces.take(twin(a), twin(b), twin(c));
    if (id < 0) return;
    own[at / 3] = 1;
    const vote = votes[oldFaces.list.get(id)!.slot];
    vote?.set(m, (vote.get(m) ?? 0) + 1);
  });
  // 材質は、こちらで改名していても、その面が今ある材質とする
  const { model, slotOf } = pickMaterials(given, now, before.map((x) => { const best = x < 0 ? undefined : [...votes[x]].sort((a, b) => b[1] - a[1])[0]; return best?.[0] ?? -1; }));
  const nowFaces = new Faces(now, vertexOf), owner = new Int32Array(model.indices.length / 3).fill(-1);
  each(model, (m, at, a, b, c) => { if (own[at / 3]) owner[at / 3] = nowFaces.take(twin(a), twin(b), twin(c), (slot) => slotOf[slot] === m); });
  // 辺に頂点が足された面は、もとの三角形では足りないので、丸ごと新しくする
  const whole = (id: number) => { const x = nowFaces.list.get(id)!; return x.found === x.tris.length; };
  const known = (tris: readonly number[]) => tris.every((t) => [0, 1, 2].every((k) => vertexOf[now.tris[t * 3 + k]] >= 0));
  const faces: number[][] = model.materials.map(() => []);
  each(model, (m, at, a, b, c) => { if (!own[at / 3] || (owner[at / 3] >= 0 && whole(owner[at / 3]))) faces[m].push(a, b, c); });
  for (const [id, face] of nowFaces.list) if (!whole(id) && known(face.tris)) for (const t of face.tris) for (let k = 0; k < 3; k++) faces[slotOf[face.slot]].push(vertexOf[now.tris[t * 3 + k]]);

  // 4. 頂点。使われなくなったものを除き、新しいものを後ろに足す
  const total = v.count + fresh.length, used = new Uint8Array(total), map = new Int32Array(total).fill(-1);
  for (const list of faces) for (const p of list) used[p] = 1;
  const order: number[] = [];
  for (let p = 0; p < total; p++) if (used[p] || (p < v.count && link.loopOf[p] < 0)) { map[p] = order.length; order.push(p); }
  const extra = model.header.additionalUvCount * 4, source = (p: number) => (p < v.count ? p : fresh[p - v.count].donor >= 0 ? fresh[p - v.count].donor : beside.get(p) ?? -1);
  const pick = <T extends Float32Array | Int32Array | Uint8Array>(from: T, width: number): T => {
    const out = new (from.constructor as new (n: number) => T)(order.length * width);
    order.forEach((p, i) => { const s = source(p) * width; if (s >= 0) for (let k = 0; k < width; k++) out[i * width + k] = from[s + k]; });
    return out;
  };
  const vertices: PmxVertices = {
    count: order.length, positions: pick(v.positions, 3), normals: pick(v.normals, 3), uvs: pick(v.uvs, 2), additionalUvs: pick(v.additionalUvs, extra),
    weightTypes: pick(v.weightTypes, 1), boneIndices: pick(v.boneIndices, 4), boneWeights: pick(v.boneWeights, 4), sdef: v.sdef && pick(v.sdef, 9), edgeScales: pick(v.edgeScales, 1),
  };
  for (let p = 0; p < v.count; p++) {
    if (map[p] < 0 || link.loopOf[p] < 0) continue;
    const moved = shifted.get(twin(p)), faced = turned.get(twin(p)), i = map[p] * 3;
    for (let k = 0; k < 3; k++) {
      if (moved !== undefined) {
        // こちらでの位置の違いは残し、Blenderで動いた分だけを足す
        const d = now.co[now.loopVert[moved] * 3 + k] - old.co[old.loopVert[link.loopOf[p]] * 3 + k];
        vertices.positions[i + k] += d;
        if (vertices.sdef) for (let c = 0; c < 9; c += 3) vertices.sdef[i * 3 + c + k] += d;
      }
      if (faced !== undefined) vertices.normals[i + k] = now.normal[faced * 3 + k];
    }
  }
  const born: [number, number][] = [], bones = new Map(model.bones.map((x, i) => [x.name, i]));
  order.forEach((p, i) => {
    if (p < v.count) return;
    const { loop } = fresh[p - v.count], vert = now.loopVert[loop];
    born.push([i, p]);
    for (let k = 0; k < 3; k++) { vertices.positions[i * 3 + k] = now.co[vert * 3 + k]; vertices.normals[i * 3 + k] = now.normal[loop * 3 + k]; }
    for (let k = 0; k < 2; k++) vertices.uvs[i * 2 + k] = now.uv[loop * 2 + k];
    if (source(p) < 0) { vertices.boneIndices.set([model.bones.length > 0 ? 0 : -1, -1, -1, -1], i * 4); vertices.boneWeights[i * 4] = 1; vertices.edgeScales[i] = 1; }
    if (vertices.weightTypes[i] === WeightType.SDEF) vertices.weightTypes[i] = WeightType.BDEF2;
    if (now.weights) setWeights(vertices, i, weightsAt(now.weights, vert).flatMap(([n, w]) => (bones.has(n) ? [[bones.get(n)!, w] as const] : [])));
  });

  // 5. 頂点・UVモーフ。残った頂点の変位は残し、新しい頂点はシェイプキーか、同じ場所の頂点から
  const keys = new Map((now.keys ?? []).map((x) => [x.name, x]));
  const morphs = model.morphs.map((x): PmxMorph => {
    if (x.type !== 1 && !(x.type >= 3 && x.type <= 7)) return x;
    const { indices, values } = x.offsets as { indices: Int32Array; values: Float32Array }, width = x.type === 1 ? 3 : 4;
    const at = new Map<number, number>(), ids: number[] = [], out: number[] = [];
    indices.forEach((p, k) => { at.set(p, k); if (map[p] >= 0) { ids.push(map[p]); for (let c = 0; c < width; c++) out.push(values[k * width + c]); } });
    const key = x.type === 1 ? keys.get(x.name) : undefined, row = new Map<number, number>();
    if (key && born.length) key.index.forEach((i, k) => row.set(i, k));
    for (const [i, p] of born) {
      const { loop, donor } = fresh[p - v.count], k = key ? row.get(now.loopVert[loop]) : at.get(donor), from = key ? key.value : values;
      if (k === undefined) continue;
      ids.push(i);
      for (let c = 0; c < width; c++) out.push(from[k * width + c]);
    }
    return { ...x, offsets: { indices: Int32Array.from(ids), values: Float32Array.from(out) } } as PmxMorph;
  });

  const lists = [...faces.map((list) => list.map((p) => map[p])), Array.from(model.indices.subarray(faceRanges(model).at(-1)?.[1] ?? 0), (p) => map[p])];
  const indices = new Uint32Array(lists.reduce((n, x) => n + x.length, 0));
  let end = 0;
  for (const list of lists) { indices.set(list, end); end += list.length; }
  const next: PmxModel = {
    ...model, vertices, indices, morphs,
    materials: model.materials.map((x, i) => (x.indexCount === faces[i].length ? x : { ...x, indexCount: faces[i].length })),
  };
  const back = vertexOf.map((p) => (p < 0 ? -1 : map[p])), loopOf = new Int32Array(vertices.count).fill(-1);
  back.forEach((p, l) => { if (p >= 0 && loopOf[p] < 0) loopOf[p] = l; });
  for (let p = 0; p < v.count; p++) { const t = twin(p); if (map[p] >= 0 && t >= 0 && map[t] >= 0 && loopOf[map[p]] < 0) loopOf[map[p]] = loopOf[map[t]]; }
  const mesh = keep(old, now);
  return { model: next, added: born.length, removed: v.count + born.length - vertices.count, map: map.subarray(0, v.count), link: { mesh, loopOf, vertexOf: back, first: { mesh, vertices }, base: null } };
}

/** スロットごとの材質を決める。known は、もとの面から分かった番号。なければ同じ名前のもの、それもなければ足す */
function pickMaterials(model: PmxModel, now: BridgeMesh, known: readonly number[]): { model: PmxModel; slotOf: number[] } {
  const materials = [...model.materials], used = new Set(now.mat);
  const slots = Math.max(now.materials.length, ...[...used].map((x) => x + 1));
  const slotOf = Array.from({ length: slots }, (_, slot) => {
    if (!used.has(slot)) return -1;
    if ((known[slot] ?? -1) >= 0) return known[slot];
    const name = now.materials[slot] || now.object, at = materials.findIndex((x) => x.name === name);
    return at >= 0 ? at : materials.push({ ...itemDefaults.materials, name, indexCount: 0 }) - 1;
  });
  return { model: materials.length === model.materials.length ? model : { ...model, materials }, slotOf };
}
