/** 2つの切り口の輪を、すき間なくつなぐ計算。片方（体）の形は変えず、もう片方（頭）を合わせる。 */
import { addToRing, distancesFrom, weldIds } from "./boundary.ts";
import type { RingNode } from "./boundary.ts";
import type { PmxModel, PmxMorph, Vec3 } from "./model.ts";
import { setWeights, weightsOf } from "./weights.ts";

export const middle = (ring: readonly { readonly position: Vec3 }[]): Vec3 => {
  // 点の混み具合に左右されないよう、辺の長さで重みを付ける
  let total = 0;
  const sum = [0, 0, 0];
  ring.forEach(({ position: a }, i) => {
    const b = ring[(i + 1) % ring.length].position, l = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    total += l;
    for (let k = 0; k < 3; k++) sum[k] += (a[k] + b[k]) / 2 * l;
  });
  return [sum[0] / total, sum[1] / total, sum[2] / total];
};
/** 囲む広さと同じ広さの円の半径 */
export function radiusOf(ring: readonly { readonly position: Vec3 }[]): number {
  let area = 0;
  ring.forEach(({ position: a }, i) => { const b = ring[(i + 1) % ring.length].position; area += a[0] * b[2] - b[0] * a[2]; });
  return Math.sqrt(Math.abs(area) / 2 / Math.PI);
}
const turnAt = (p: Vec3, c: Vec3) => { const t = Math.atan2(p[0] - c[0], p[2] - c[2]) / (2 * Math.PI); return t < 0 ? t + 1 : t; };

interface Lap { readonly ring: readonly RingNode[]; readonly at: readonly number[] }
/** 輪の点を、中心から見た向き（0〜1）の順に並べる。くびれがあっても、順番は輪のとおりにする */
function lap(ring: readonly RingNode[]): Lap {
  const center = middle(ring), turns = ring.map((x) => turnAt(x.position, center));
  let sum = 0;
  turns.forEach((t, i) => { const d = turns[(i + 1) % turns.length] - t; sum += d > 0.5 ? d - 1 : d < -0.5 ? d + 1 : d; });
  if (sum < 0) return lap(ring.toReversed());
  const first = turns.indexOf(Math.min(...turns)), order = [...ring.slice(first), ...ring.slice(0, first)], at: number[] = [];
  for (const x of order) { let t = turnAt(x.position, center); if (at.length > 0) { while (t < at.at(-1)! - 0.5) t += 1; if (t > at.at(-1)! + 0.5) t -= 1; t = Math.max(t, at.at(-1)! + 1e-6); } at.push(t); }
  return { ring: order, at };
}

type Matched = ReturnType<typeof addToRing>;
/** 2つの輪の点の数と並びをそろえる。足りない所には、辺の上に点を足す。どちらの形も変わらない */
export function matchRings(a: { model: PmxModel; ring: readonly RingNode[] }, b: typeof a): { a: Matched; b: Matched } {
  const x = lap(a.ring), y = lap(b.ring), gap = 0.35 / Math.max(x.at.length, y.at.length);
  const apart = (p: number, q: number) => { const d = Math.abs(p - q) % 1; return Math.min(d, 1 - d); };
  const nearest = (p: number, list: readonly number[]) => list.reduce((best, q, i) => (apart(p, q) < apart(p, list[best]) ? i : best), 0);
  const pairs = x.at.map((p, i) => { const j = nearest(p, y.at); return apart(p, y.at[j]) < gap && nearest(y.at[j], x.at) === i ? j : -1; }), paired = new Set(pairs);
  /** 相手の点のうち、組になるものがなかったものを、辺の上に足す */
  const fill = (to: Lap, others: readonly number[]) => others.map((p) => {
    const n = to.at.length, base = Math.floor(to.at[0]);
    let t = p - Math.floor(p) + base;
    if (t < to.at[0]) t += 1;
    let after = n - 1;
    while (after > 0 && to.at[after] > t) after--;
    const start = to.at[after], end = after === n - 1 ? to.at[0] + 1 : to.at[after + 1];
    return { after, t: Math.min(0.98, Math.max(0.02, (t - start) / Math.max(1e-9, end - start))) };
  }).sort((p, q) => p.after - q.after || p.t - q.t);
  const aFull = addToRing(a.model, x.ring, fill(x, y.at.filter((_, j) => !paired.has(j)))), bFull = addToRing(b.model, y.ring, fill(y, x.at.filter((_, i) => pairs[i] < 0)));
  // 組の1つが同じ番号に来るように、片方を回す
  const i = pairs.findIndex((j) => j >= 0), ra = aFull.ring, rb = bFull.ring;
  let shift = 0;
  if (i >= 0) shift = rb.indexOf(rb.find((n) => n.vertices === y.ring[pairs[i]].vertices)!) - ra.indexOf(ra.find((n) => n.vertices === x.ring[i].vertices)!);
  else { const c = middle(ra), d = middle(rb), t = turnAt(ra[0].position, c); shift = nearest(t, rb.map((n) => turnAt(n.position, d))); }
  const m = rb.length, turned = rb.map((_, k) => rb[(k + shift + m) % m]);
  return { a: aFull, b: { ...bFull, ring: turned } };
}

const smooth = (t: number) => { const x = Math.min(1, Math.max(0, 1 - t)); return x * x * (3 - 2 * x); };
const unit = (v: readonly number[]): Vec3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

/**
 * 頭の側の輪を体の側の輪に重ね、reach までの範囲を、離れるほど弱く合わせる。
 * 形とウェイトは頭の側だけを、法線は両側を変える。輪の上は、位置、法線、ウェイトが両側で同じになる。
 */
export function joinSeam(model: PmxModel, head: readonly RingNode[], body: readonly RingNode[], reach: number): PmxModel {
  const v = model.vertices, positions = v.positions.slice(), normals = v.normals.slice(), edgeScales = v.edgeScales.slice();
  const next = { ...v, positions, normals, edgeScales, weightTypes: v.weightTypes.slice(), boneIndices: v.boneIndices.slice(), boneWeights: v.boneWeights.slice() };
  const at = (list: Float32Array, i: number): Vec3 => [list[i * 3], list[i * 3 + 1], list[i * 3 + 2]];
  const mean = ({ vertices }: RingNode): Vec3 => unit(vertices.reduce((n, i) => { const x = at(v.normals, i); return [n[0] + x[0], n[1] + x[1], n[2] + x[2]]; }, [0, 0, 0]));
  const joints = head.map((h, k) => {
    const b = body[k], p = at(v.positions, h.vertices[0]), q = at(v.positions, b.vertices[0]), hn = mean(h), bn = mean(b);
    // 裏返しの面どうしなら、混ぜると消えてしまうので、体の側に合わせる
    const normal = hn[0] * bn[0] + hn[1] * bn[1] + hn[2] * bn[2] > 0 ? unit([hn[0] + bn[0], hn[1] + bn[1], hn[2] + bn[2]]) : bn;
    return { p, q, normal, shift: [q[0] - p[0], q[1] - p[1], q[2] - p[2]] as Vec3, hn, bn, weights: weightsOf(v, b.vertices[0]), edge: v.edgeScales[b.vertices[0]] };
  });
  /** 向きから、輪のどのあたりかを調べ、両隣の値を混ぜる */
  const locate = (ring: readonly Vec3[]) => {
    const c = middle(ring.map((position) => ({ position }))), turns = ring.map((p) => turnAt(p, c)), order = [...ring.keys()].sort((a, b) => turns[a] - turns[b]);
    return (p: Vec3): [number, number, number] => {
      const t = turnAt(p, c);
      let n = order.findIndex((k) => turns[k] > t);
      if (n < 0) n = 0;
      const b = order[n], a = order[(n + order.length - 1) % order.length], span = (turns[b] - turns[a] + 1) % 1 || 1;
      return [a, b, Math.min(1, ((t - turns[a] + 1) % 1) / span)];
    };
  };
  const weld = weldIds(v);
  const spread = (ring: readonly RingNode[], change: (i: number, power: number, a: number, b: number, t: number) => void) => {
    const own = new Set(ring.flatMap((x) => x.vertices)), ids = weld.slice();
    // 輪の上では、反対の側の頂点と重なっていても、つながっていないとみなす
    for (const x of ring) for (const i of x.vertices) ids[i] = x.vertices[0];
    for (const x of ring === head ? body : head) for (const i of x.vertices) ids[i] = (ring === head ? body : head).find((y) => y.vertices.includes(i))!.vertices[0];
    const far = distancesFrom(model, ids, own, reach), find = locate(ring.map((x) => at(v.positions, x.vertices[0])));
    for (let i = 0; i < v.count; i++) { const d = far.get(ids[i]); if (d !== undefined && !own.has(i)) change(i, smooth(d / reach), ...find(at(v.positions, i))); }
  };
  const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const bend = (i: number, power: number, by: Vec3) => normals.set(unit(at(v.normals, i).map((x, k) => x + by[k] * power)), i * 3);
  const bends = (side: "hn" | "bn") => joints.map((j): Vec3 => [j.normal[0] - j[side][0], j.normal[1] - j[side][1], j.normal[2] - j[side][2]]);
  const headBends = bends("hn"), bodyBends = bends("bn");
  spread(head, (i, power, a, b, t) => {
    const by = mix(joints[a].shift, joints[b].shift, t), p = at(v.positions, i);
    positions.set([p[0] + by[0] * power, p[1] + by[1] * power, p[2] + by[2] * power], i * 3);
    bend(i, power, mix(headBends[a], headBends[b], t));
    edgeScales[i] += (joints[a].edge + (joints[b].edge - joints[a].edge) * t - edgeScales[i]) * power;
    setWeights(next, i, [...weightsOf(v, i).map(([bone, w]) => [bone, w * (1 - power)] as const), ...joints[a].weights.map(([bone, w]) => [bone, w * power * (1 - t)] as const), ...joints[b].weights.map(([bone, w]) => [bone, w * power * t] as const)]);
  });
  spread(body, (i, power, a, b, t) => bend(i, power, mix(bodyBends[a], bodyBends[b], t)));
  head.forEach((h, k) => {
    const { q, normal, weights, edge } = joints[k];
    for (const i of h.vertices) { positions.set(q, i * 3); edgeScales[i] = edge; }
    for (const i of [...h.vertices, ...body[k].vertices]) { normals.set(normal, i * 3); setWeights(next, i, weights); }
  });
  // 輪の上のモーフは体の側に合わせる。片方だけが動くと、すき間が開く
  const twin = new Map(head.flatMap((h, k) => h.vertices.map((i) => [i, body[k].vertices[0]] as const))), onBody = new Map([...twin].map(([i, b]) => [b, [] as number[]]));
  for (const [i, b] of twin) onBody.get(b)!.push(i);
  const morphs = model.morphs.map((x): PmxMorph => {
    if (x.type !== 1) return x;
    const { indices, values } = x.offsets, rows: number[] = [], list: number[] = [];
    let changed = false;
    indices.forEach((i, n) => {
      const value = values.subarray(n * 3, n * 3 + 3);
      if (twin.has(i)) { changed = true; return; }
      rows.push(i); list.push(...value);
      for (const other of onBody.get(i) ?? []) { changed = true; rows.push(other); list.push(...value); }
    });
    return changed ? { ...x, offsets: { indices: Int32Array.from(rows), values: Float32Array.from(list) } } : x;
  });
  return { ...model, vertices: next, morphs };
}
