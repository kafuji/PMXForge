/**
 * Blenderで編集中のメッシュを、開いているモデルに反映する。
 * Blenderの値で上書きするのではなく、つないだ時からBlenderで変わった分だけを当てる。
 * だから、往復で失われるもの（SDEF、頂点の順番）や、こちらで済ませた設定は残る。
 */
import { WeightType } from "./model.ts";
import type { PmxMaterial, PmxModel, PmxMorph, PmxVertexOffsets, PmxVertices } from "./model.ts";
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
export interface BridgeResult {
  readonly model: PmxModel;
  readonly link: BridgeLink;
  /** 面のつながりが変わり、頂点の番号を付け直したか */
  readonly rebuilt: boolean;
  readonly added: number;
  readonly removed: number;
}

/** つないだ時の対応。PMXの頂点とBlenderの面の角は、多対多なので両方の向きで持つ */
export interface BridgeLink {
  /** これと違うモデルになっていたら、つなぎ直す */
  readonly model: PmxModel;
  readonly mesh: BridgeMesh;
  /** PMXの頂点 → ループ。Blenderにない頂点は -1 */
  readonly loopOf: Int32Array;
  /** ループ → PMXの頂点。PMXにない角は -1 */
  readonly vertexOf: Int32Array;
  /** つないだ時の法線とウェイトの本来の値。Blenderで元に戻したら、ここへ戻る */
  readonly first: { readonly mesh: BridgeMesh; readonly vertices: PmxVertices };
  readonly linked: number;
  /** PMXの位置と、Blenderの位置との差。足していくと丸めの誤差が溜まるので、いつもここから求める。null なら、次に動いた時に測る */
  readonly base: Float64Array | null;
}

const near = 0.002, nearUv = 0.002, cell = 0.05;
const cellKey = (x: number, y: number, z: number) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) | 0;

/** PMXとBlenderの頂点を、材質・位置・UV・法線の近さで結び付ける */
export function linkBridge(model: PmxModel, mesh: BridgeMesh): BridgeLink {
  const { vertices: v, indices } = model, ranges = faceRanges(model);
  const loopOf = new Int32Array(v.count).fill(-1), vertexOf = new Int32Array(mesh.loopVert.length).fill(-1);
  const loopsByMaterial = new Map<number, number[]>();
  for (let t = 0; t < mesh.mat.length; t++) {
    const m = model.materials.findIndex((x) => x.name === mesh.materials[mesh.mat[t]]);
    if (m < 0) continue;
    const list = loopsByMaterial.get(m) ?? [];
    if (list.length === 0) loopsByMaterial.set(m, list);
    list.push(mesh.tris[t * 3], mesh.tris[t * 3 + 1], mesh.tris[t * 3 + 2]);
  }
  let linked = 0;
  for (const [m, raw] of loopsByMaterial) {
    const loops = [...new Set(raw)], points = [...new Set(indices.subarray(...ranges[m]))].filter((p) => p < v.count);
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
      if (loopOf[p] >= 0) linked++;
    }
    for (const l of loops) vertexOf[l] = best(pointCells, mesh.co, vert(l) * 3, mesh.uv, l * 2, mesh.normal, l * 3, self, v.positions, v.uvs, v.normals);
  }
  return { model, mesh, loopOf, vertexOf, first: { mesh, vertices: v }, linked, base: null };
}

const same = (a: ArrayLike<number>, b: ArrayLike<number>) => { if (a === b) return true; if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };

export function applyBridge(link: BridgeLink, now: BridgeMesh): BridgeResult {
  const { mesh: old } = link;
  const steady = same(old.loopVert, now.loopVert) && same(old.start, now.start) && same(old.slot, now.slot) && old.materials.every((x, i) => x === now.materials[i]);
  return steady && !splitsUv(link, now) ? move(link, now) : rebuild(link, now);
}

/** 1つのPMXの頂点を共有する角どうしで、UVの動きが違うか */
function splitsUv({ mesh: old, loopOf, vertexOf }: BridgeLink, now: BridgeMesh): boolean {
  if (same(old.uv, now.uv)) return false;
  for (let l = 0; l < vertexOf.length; l++) {
    const p = vertexOf[l], r = p < 0 ? -1 : loopOf[p];
    if (r < 0 || r === l) continue;
    if (Math.abs(now.uv[l * 2] - now.uv[r * 2]) > nearUv || Math.abs(now.uv[l * 2 + 1] - now.uv[r * 2 + 1]) > nearUv) return true;
  }
  return false;
}

/** 面のつながりが同じとき。頂点の番号も数も変えない */
function move(link: BridgeLink, now: BridgeMesh): BridgeResult {
  const { model, mesh: old, loopOf, first } = link, v = model.vertices;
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
  vertices = paint(link, now, vertices);
  const morphs = shape(link, now, (p) => (loopOf[p] < 0 ? -1 : now.loopVert[loopOf[p]]), model.morphs, vertices.count);
  const next = vertices === v && morphs === model.morphs ? model : { ...model, vertices, morphs };
  return { model: next, link: { ...link, model: next, mesh: keep(old, now), base }, rebuilt: false, added: 0, removed: 0 };
}
/** 送られてこなかったものは、前の値のままとみなす */
const keep = (old: BridgeMesh, now: BridgeMesh): BridgeMesh => ({ ...now, weights: now.weights ?? old.weights, keys: now.keys ?? old.keys });

type Weights = NonNullable<BridgeMesh["weights"]>;
const weightsAt = (w: Weights, i: number) => { const out: [string, number][] = []; for (let k = w.start[i]; k < w.start[i + 1]; k++) out.push([w.groups[w.group[k]], w.weight[k]]); return out; };
/** ウェイトが変わった頂点だけを書き換える。触っていない頂点は、SDEFも、こちらで付け替えた分も残る */
function paint({ model, mesh: old, loopOf }: BridgeLink, now: BridgeMesh, v: PmxVertices): PmxVertices {
  const a = old.weights, b = now.weights;
  if (!a || !b || a === b || (same(a.start, b.start) && same(a.group, b.group) && same(a.weight, b.weight))) return v;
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
function shape({ mesh: old }: BridgeLink, now: BridgeMesh, vertOf: (p: number) => number, morphs: readonly PmxMorph[], count: number): readonly PmxMorph[] {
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

/** 面のつながりが変わったとき。残った頂点は番号の順を保ち、新しい頂点は後ろに足す。残った面の並びも変えない（半透明の重なり順のため） */
function rebuild(link: BridgeLink, now: BridgeMesh): BridgeResult {
  const { mesh: old } = link;
  if (link.model.tail.length > 0) throw new Error("ソフトボディを含むPMX 2.1では、頂点の数を変える編集を受け取れません");
  // 1. 動いていない角は、直前の状態と位置・UV・材質がぴったり同じなので、それで元の頂点を見つける
  const seen = new Map<string, number[]>();
  const f = new Float32Array(5), bits = new Int32Array(f.buffer);
  const sign = (m: BridgeMesh, l: number, slot: number) => {
    const q = m.loopVert[l] * 3;
    f[0] = m.co[q]; f[1] = m.co[q + 1]; f[2] = m.co[q + 2]; f[3] = m.uv[l * 2]; f[4] = m.uv[l * 2 + 1];
    return `${m.materials[slot]} ${bits[0]} ${bits[1]} ${bits[2]} ${bits[3]} ${bits[4]}`;
  };
  for (let t = 0; t < old.mat.length; t++) for (let k = 0; k < 3; k++) {
    const l = old.tris[t * 3 + k], p = link.vertexOf[l];
    if (p < 0) continue;
    const key = sign(old, l, old.mat[t]), list = seen.get(key);
    if (!list) seen.set(key, [l]); else if (!list.some((x) => link.vertexOf[x] === p)) list.push(l);
  }
  // 2つめの手がかり: 形も同時に動いていたら、頂点の番号とUVが同じもの
  const byIndex = new Map<string, number>();
  const place = (m: BridgeMesh, l: number, slot: number) => { f[3] = m.uv[l * 2]; f[4] = m.uv[l * 2 + 1]; return `${m.materials[slot]} ${m.loopVert[l]} ${bits[3]} ${bits[4]}`; };
  for (let t = 0; t < old.mat.length; t++) for (let k = 0; k < 3; k++) { const l = old.tris[t * 3 + k]; if (link.vertexOf[l] >= 0) byIndex.set(place(old, l, old.mat[t]), l); }
  const model = addMaterials(link.model, now), v = model.vertices, bones = new Map(model.bones.map((x, i) => [x.name, i]));
  const vertexOf = new Int32Array(now.loopVert.length).fill(-1);
  const fresh: { loop: number; donor: number }[] = [], made = new Map<string, number>();
  const taken = new Set<number>(), shifted = new Map<number, number>(), turned = new Map<number, number>();
  const turn = (a: number, b: number) => [0, 1, 2].reduce((n, k) => n + Math.abs(old.normal[a * 3 + k] - now.normal[b * 3 + k]), 0) > 1e-4;
  const kin = new Map<number, number>(); // Blenderの頂点 → 残っているPMXの頂点
  const todo: [number, number][] = [];
  for (let t = 0; t < now.mat.length; t++) for (let k = 0; k < 3; k++) {
    const l = now.tris[t * 3 + k];
    if (vertexOf[l] >= 0) continue;
    const hits = seen.get(sign(now, l, now.mat[t]));
    if (!hits) { todo.push([l, now.mat[t]]); continue; }
    let best = hits[0], score = -Infinity;
    if (hits.length > 1) for (const h of hits) {
      const s = old.normal[h * 3] * now.normal[l * 3] + old.normal[h * 3 + 1] * now.normal[l * 3 + 1] + old.normal[h * 3 + 2] * now.normal[l * 3 + 2];
      if (s > score) { score = s; best = h; }
    }
    vertexOf[l] = link.vertexOf[best];
    taken.add(vertexOf[l]);
    if (turn(best, l)) turned.set(vertexOf[l], l);
    kin.set(now.loopVert[l], vertexOf[l]);
  }
  for (const [l, slot] of todo) {
    const h = byIndex.get(place(now, l, slot)), q = h === undefined ? -1 : link.vertexOf[h];
    if (q >= 0 && !taken.has(q)) { vertexOf[l] = q; shifted.set(q, l); if (turn(h!, l)) turned.set(q, l); kin.set(now.loopVert[l], q); continue; }
    const n = [0, 1, 2].map((k) => Math.round(now.normal[l * 3 + k] * 50)), key = `${slot} ${now.loopVert[l]} ${Math.round(now.uv[l * 2] * 4096)} ${Math.round(now.uv[l * 2 + 1] * 4096)} ${n}`;
    let p = made.get(key);
    if (p === undefined) { p = v.count + fresh.length; made.set(key, p); fresh.push({ loop: l, donor: kin.get(now.loopVert[l]) ?? -1 }); }
    vertexOf[l] = p;
  }
  // 2. ウェイトの手がかりがない頂点は、面でつながった隣から借りる
  const beside = new Map<number, number>();
  for (let t = 0; t < now.mat.length; t++) {
    const c = [0, 1, 2].map((k) => vertexOf[now.tris[t * 3 + k]]), ok = c.find((p) => p < v.count);
    if (ok !== undefined) for (const p of c) if (p >= v.count) beside.set(p, ok);
  }

  // 3. 面。もとの三角形は、同じ1つの面の角に乗っていれば残す
  const slotOf = now.materials.map((name) => model.materials.findIndex((x) => x.name === name));
  const polys = new Map<number, { material: number; tris: number[]; corners: Set<number>; kept: number }>(), polysAt = new Map<number, number[]>();
  for (let t = 0; t < now.mat.length; t++) {
    const c = [0, 1, 2].map((k) => vertexOf[now.tris[t * 3 + k]]);
    let poly = polys.get(now.poly[t]);
    if (!poly) polys.set(now.poly[t], poly = { material: slotOf[now.mat[t]], tris: [], corners: new Set(), kept: 0 });
    poly.tris.push(t);
    for (const p of c) if (!poly.corners.has(p)) { poly.corners.add(p); const list = polysAt.get(p); if (list) list.push(now.poly[t]); else polysAt.set(p, [now.poly[t]]); }
  }
  const mine = new Uint8Array(v.count);
  link.loopOf.forEach((l, p) => { if (l >= 0) mine[p] = 1; });
  const ranges = faceRanges(model), ownerOf = new Int32Array(model.indices.length / 3).fill(-1);
  ranges.forEach(([start, end], m) => {
    for (let i = start; i + 2 < end; i += 3) {
      const [a, b, c] = [model.indices[i], model.indices[i + 1], model.indices[i + 2]];
      if (!mine[a] || !mine[b] || !mine[c]) continue;
      const id = polysAt.get(a)?.find((x) => { const y = polys.get(x)!; return y.material === m && y.kept < y.tris.length && y.corners.has(b) && y.corners.has(c); });
      if (id !== undefined) { polys.get(id)!.kept++; ownerOf[i / 3] = id; }
    }
  });
  // 辺に頂点が足された面は、もとの三角形では足りないので、丸ごと新しくする
  const whole = (id: number) => { const x = polys.get(id)!; return x.kept === x.tris.length; };
  const faces: number[][] = ranges.map(([start, end]) => {
    const out: number[] = [];
    for (let i = start; i + 2 < end; i += 3) {
      const c = [model.indices[i], model.indices[i + 1], model.indices[i + 2]], id = ownerOf[i / 3];
      if (!c.every((p) => mine[p]) || (id >= 0 && whole(id))) out.push(...c);
    }
    return out;
  });
  for (const [id, poly] of polys) {
    if (poly.material < 0 || whole(id)) continue;
    for (const t of poly.tris) faces[poly.material].push(...[0, 1, 2].map((k) => vertexOf[now.tris[t * 3 + k]]));
  }

  // 4. 頂点。使われなくなったものを除き、新しいものを後ろに足す
  const total = v.count + fresh.length, used = new Uint8Array(total), map = new Int32Array(total).fill(-1);
  for (const list of faces) for (const p of list) used[p] = 1;
  const order: number[] = [];
  for (let p = 0; p < total; p++) if (used[p] || (p < v.count && !mine[p])) { map[p] = order.length; order.push(p); }
  const extra = model.header.additionalUvCount * 4, source = (p: number) => (p < v.count ? p : fresh[p - v.count].donor >= 0 ? fresh[p - v.count].donor : beside.get(p) ?? 0);
  const pick = <T extends Float32Array | Int32Array | Uint8Array>(from: T, width: number): T => {
    const out = new (from.constructor as new (n: number) => T)(order.length * width);
    order.forEach((p, i) => { const s = source(p) * width; for (let k = 0; k < width; k++) out[i * width + k] = from[s + k]; });
    return out;
  };
  const vertices: PmxVertices = {
    count: order.length, positions: pick(v.positions, 3), normals: pick(v.normals, 3), uvs: pick(v.uvs, 2), additionalUvs: pick(v.additionalUvs, extra),
    weightTypes: pick(v.weightTypes, 1), boneIndices: pick(v.boneIndices, 4), boneWeights: pick(v.boneWeights, 4), sdef: v.sdef && pick(v.sdef, 9), edgeScales: pick(v.edgeScales, 1),
  };
  for (const [p, l] of shifted) for (let k = 0; k < 3; k++) if (map[p] >= 0) vertices.positions[map[p] * 3 + k] = now.co[now.loopVert[l] * 3 + k];
  for (const [p, l] of turned) for (let k = 0; k < 3; k++) if (map[p] >= 0) vertices.normals[map[p] * 3 + k] = now.normal[l * 3 + k];
  const born: [number, number][] = [];
  order.forEach((p, i) => {
    if (p < v.count) return;
    const { loop } = fresh[p - v.count], vert = now.loopVert[loop];
    born.push([i, p]);
    for (let k = 0; k < 3; k++) { vertices.positions[i * 3 + k] = now.co[vert * 3 + k]; vertices.normals[i * 3 + k] = now.normal[loop * 3 + k]; }
    for (let k = 0; k < 2; k++) vertices.uvs[i * 2 + k] = now.uv[loop * 2 + k];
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

  const lists = [...faces.map((list) => list.map((p) => map[p])), Array.from(model.indices.subarray(ranges.at(-1)?.[1] ?? 0), (p) => map[p])];
  const indices = new Uint32Array(lists.reduce((n, x) => n + x.length, 0));
  let end = 0;
  for (const list of lists) { indices.set(list, end); end += list.length; }
  const next: PmxModel = {
    ...model, vertices, indices, morphs,
    materials: model.materials.map((x, i) => (x.indexCount === faces[i].length ? x : { ...x, indexCount: faces[i].length })),
  };
  const back = vertexOf.map((p) => (p < 0 ? -1 : map[p])), loopOf = new Int32Array(vertices.count).fill(-1);
  back.forEach((p, l) => { if (p >= 0 && loopOf[p] < 0) loopOf[p] = l; });
  const mesh = keep(old, now);
  return {
    model: next, rebuilt: true, added: born.length, removed: v.count + born.length - vertices.count,
    link: { model: next, mesh, loopOf, vertexOf: back, first: { mesh, vertices }, linked: loopOf.reduce((n, l) => n + (l >= 0 ? 1 : 0), 0), base: null },
  };
}

function addMaterials(model: PmxModel, now: BridgeMesh): PmxModel {
  const names = new Set(Array.from(now.mat, (m) => now.materials[m]));
  const missing = [...names].filter((n) => n !== undefined && !model.materials.some((x) => x.name === n));
  return missing.length === 0 ? model : { ...model, materials: [...model.materials, ...missing.map((name) => ({ ...itemDefaults.materials, name, indexCount: 0 }) as PmxMaterial)] };
}
