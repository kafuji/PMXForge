/** 曲げた姿と表情で、頂点の動きを測り、破れ・つぶれ・突き抜けの場所を探す。画像では小さくて見落とす所を、頂点の番号まで絞る。 */
import { Groups, isUnder, MorphType, NearFaces, readMesh, tailOf, weightsOf, writeNumbers } from "@pmxforge/core";
import type { PmxModel, Vec3 } from "@pmxforge/core";
import { posedPositions } from "./bake.ts";
import { applyPose, restPose } from "./pose.ts";
import type { Pose } from "./pose.ts";
import { ModelRuntime } from "./runtime.ts";
import { standardPose, standardPoseIds, standardPoses } from "./standard-poses.ts";

export interface PoseCase { readonly name: string; readonly pose?: Pose; readonly morphs?: readonly (readonly [index: number, weight: number])[] }
/**
 * split: 同じ位置の頂点が離れて、すき間が開く。stretch: 辺が大きく伸びる。
 * thin: 関節のまわりが細くつぶれる。through: 重なった面の、内側が外へ出る。
 */
export type FindingKind = "split" | "stretch" | "thin" | "through";
export interface PoseFinding {
  readonly kind: FindingKind;
  /** いちばん悪い姿と、同じ所が悪くなるほかの姿 */
  readonly case: string;
  readonly also: readonly string[];
  readonly bone: string;
  readonly material: string;
  /** through のときの、内側の材質 */
  readonly inner?: string;
  /** split はすき間、stretch は伸びた長さ、through は深さ（PMXの単位）。thin は、初めの太さに対する割合 */
  readonly amount: number;
  /** stretch の、初めの長さに対する倍率 */
  readonly ratio?: number;
  readonly count: number;
  /** stretch: 周りから取り残された頂点の集まりか。false なら、伸びた辺の両端 */
  readonly stray?: boolean;
  /** いちばん悪い頂点と、比べた相手（継ぎ目の反対側、辺の反対の端、下の面の角） */
  readonly worst: { readonly vertex: number; readonly position: Vec3; readonly weights: string; readonly other?: number; readonly otherWeights?: string };
  /** 頂点の番号。「3-7,12」の形。through は、外側の材質の頂点だけ */
  readonly vertices: string;
}
export interface PoseReport {
  readonly cases: readonly string[];
  readonly findings: readonly PoseFinding[];
  /** モデルの高さ。amount を比べる目安 */
  readonly height: number;
  /** 物理で動くので調べなかった頂点の数。初期の姿勢で体と一緒に曲がるだけなので、重なりを正しく測れない */
  readonly loose: number;
}

/** 使える定番のポーズ全部 */
export const poseCases = (model: PmxModel): PoseCase[] => standardPoseIds.flatMap((id) => { const pose = standardPose(model, id); return pose ? [{ name: standardPoses[id].label, pose }] : []; });
/** 形を変えるモーフを1つずつ */
export const morphCases = (model: PmxModel): PoseCase[] => model.morphs.flatMap(({ name, panel, type }, i) =>
  (panel !== 0 && [MorphType.Vertex, MorphType.Bone, MorphType.Group].includes(type as 0) ? [{ name, pose: restPose, morphs: [[i, 1]] as const }] : []));

/** 高さに対する割合。人の大きさ（20）なら、すき間 0.01、伸び 0.3、深さ 0.03、重なりを探す距離 0.16 */
const limits = { split: 0.0005, stretch: 0.015, deep: 0.0015, near: 0.008 };
const stretched = 2.5, thinned = 0.5;
/** 取り残されたとみなす集まりの大きさ。つながった面の頂点に対する割合 */
const smallest = 0.1;

interface Spot { finding: Omit<PoseFinding, "vertices" | "count" | "also">; readonly vertices: Set<number>; readonly also: Set<string>; readonly bad: number }

/** 1つの姿ごとに pause を呼ぶ。画面が固まらないように、間を空けるのに使う */
export async function runPoseTest(model: PmxModel, cases: readonly PoseCase[], pause: () => Promise<void> = async () => {}): Promise<PoseReport> {
  const { vertices: v, bones, materials, indices } = model, rest = v.positions, runtime = new ModelRuntime(model), before = runtime.skinMatrices.slice();
  let low = Infinity, high = -Infinity;
  for (let i = 1; i < rest.length; i += 3) { low = Math.min(low, rest[i]); high = Math.max(high, rest[i]); }
  const height = Math.max(high - low, 1e-3), mesh = readMesh(model), { point, seams, edges, island } = mesh;
  const sizes = new Map<number, number>();
  for (let i = 0; i < v.count; i++) if (point[i] === i) sizes.set(island[i], (sizes.get(island[i]) ?? 0) + 1);
  // 使うときだけ広げる、つぶして隠した部品（涙や頬染めなど）は、広がって当たり前なので調べない
  const folded = new Uint8Array(v.count), tiny = height * 1e-4;
  for (let k = 0; k + 2 < indices.length; k += 3) for (const [a, b] of [[0, 1], [1, 2], [2, 0]].map((c) => c.map((j) => point[indices[k + j]]))) {
    if (Math.hypot(rest[a * 3] - rest[b * 3], rest[a * 3 + 1] - rest[b * 3 + 1], rest[a * 3 + 2] - rest[b * 3 + 2]) < tiny) folded[a] = folded[b] = 1;
  }
  const twins = new Map(seams.map((list) => [list[0], list]));

  const weights = Array.from({ length: v.count }, (_, i) => weightsOf(v, i)), main = weights.map((w) => w.reduce((a, b) => (b[1] > a[1] ? b : a), [-1, 0])[0]);
  const driven = [...new Set(model.rigidBodies.filter((b) => b.mode !== 0).map((b) => b.bone))].filter((b) => bones[b]);
  const swaying = bones.map((_, b) => driven.some((d) => isUnder(model, b, d))), loose = main.map((b) => swaying[b] ?? false);
  const materialOf = new Int32Array(v.count).fill(-1), faceMaterial = new Int32Array(indices.length / 3);
  let start = 0;
  materials.forEach(({ indexCount }, m) => { for (let k = start; k < start + indexCount; k++) { materialOf[indices[k]] = m; faceMaterial[Math.floor(k / 3)] = m; } start += indexCount; });

  const spots = new Map<string, Spot>(), round = (x: number) => Number(x.toPrecision(3));
  const describe = (i: number) => weights[i].slice().sort((a, b) => b[1] - a[1]).map(([b, w]) => `${bones[b]?.name ?? "なし"} ${w.toFixed(2)}`).join("、");
  /** 同じボーンと材質の、同じ悪さは、姿が違っても1つにまとめる */
  const add = (kind: FindingKind, name: string, bad: number, vertex: number, list: Iterable<number>, extra: { bone?: number; other?: number; inner?: number; ratio?: number; stray?: boolean; amount?: number }) => {
    const bone = extra.bone ?? main[vertex], key = [kind, bone, materialOf[vertex], extra.inner, extra.stray].join(), old = spots.get(key);
    const vertices = old?.vertices ?? new Set<number>(), also = old?.also ?? new Set<string>();
    for (const i of list) vertices.add(i);
    also.add(name);
    if (old && old.bad >= bad) return;
    spots.set(key, { bad, vertices, also, finding: {
      kind, case: name, bone: bones[bone]?.name ?? "なし", material: materials[materialOf[vertex]]?.name ?? "", ...(extra.inner === undefined ? {} : { inner: materials[extra.inner]?.name ?? "" }),
      amount: round(extra.amount ?? bad), ...(extra.ratio === undefined ? {} : { ratio: round(extra.ratio) }), ...(extra.stray === undefined ? {} : { stray: extra.stray }),
      worst: { vertex, position: [0, 1, 2].map((k) => round(rest[vertex * 3 + k])) as unknown as Vec3, weights: describe(vertex), ...(extra.other === undefined ? {} : { other: extra.other, otherWeights: describe(extra.other) }) },
    } });
  };
  const whole = (p: number) => twins.get(p) ?? [p];

  // 面に使っていない頂点は、離れても見えない
  const joined = seams.filter((list) => !folded[list[0]]).map((list) => list.filter((i) => materialOf[i] >= 0));
  const pairs = layers(), joints = sections();
  /** 取り残された集まりにつながる辺は、少ししか伸びない姿でも、その集まりのせいにする */
  const strays = new Set<number>(), later: { name: string; a: number; b: number; by: number; ratio: number }[] = [];
  for (const { name, pose, morphs } of cases) {
    await pause();
    applyPose(runtime, pose ?? restPose);
    runtime.morphWeights.fill(0);
    for (const [i, w] of morphs ?? []) runtime.morphWeights[i] = w;
    runtime.evaluate(0);
    const now = posedPositions(runtime, before), apart = (a: number, b: number, p = now) => Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);

    for (const list of joined) for (const i of list) {
      const gap = apart(list[0], i);
      if (gap > limits.split * height) add("split", name, gap, i, list, { other: list[0] });
    }

    const torn: { a: number; b: number; by: number; ratio: number }[] = [];
    for (let e = 0; e < edges.length; e += 2) {
      const a = edges[e], b = edges[e + 1];
      if (folded[a] || folded[b]) continue;
      const from = apart(a, b, rest), by = apart(a, b) - from;
      if (by > limits.stretch * height && by > from * (stretched - 1) && !(loose[a] && loose[b])) torn.push({ a, b, by, ratio: (from + by) / Math.max(from, 1e-6) });
    }
    if (torn.length > 0) {
      // 伸びた辺を切って離れる小さな集まりが、取り残された側
      const cut = new Set(torn.map(({ a, b }) => a * v.count + b)), groups = new Groups(v.count), members = new Map<number, number[]>();
      for (let e = 0; e < edges.length; e += 2) if (!cut.has(edges[e] * v.count + edges[e + 1])) groups.join(edges[e], edges[e + 1]);
      for (let i = 0; i < v.count; i++) if (point[i] === i) { const g = groups.of(i), list = members.get(g); if (list) list.push(i); else members.set(g, [i]); }
      const small = (p: number) => { const n = members.get(groups.of(p))!.length; return n <= Math.max(1, sizes.get(island[p])! * smallest) ? n : 0; };
      for (const { a, b, by, ratio } of torn) {
        const [sa, sb] = [small(a), small(b)], apartNow = groups.of(a) !== groups.of(b), [left, other] = sa && (!sb || sa <= sb) ? [a, b] : [b, a];
        if (!apartNow || !(sa || sb)) { later.push({ name, a, b, by, ratio }); continue; }
        const list = members.get(groups.of(left))!;
        for (const i of list) strays.add(i);
        add("stretch", name, by, left, list.flatMap(whole), { other, ratio, stray: true });
      }
    }

    for (const { bone, list, thickness } of joints) {
      if (turned(runtime, bone) < 0.3) continue;
      const line = moveLine(runtime, bone, restLine(model, bone)), shares = list.map((i, k) => ({ i, share: fromLine(now, i, line) / thickness[k] })).sort((x, y) => x.share - y.share);
      const { i, share } = shares[Math.floor(shares.length / 4)];
      if (share < thinned) add("thin", name, 1 - share, i, shares.filter((x) => x.share < thinned).map((x) => x.i), { bone, amount: share });
    }

    for (const { vertex, face, share, side, outer, inner } of pairs) {
      const c = [0, 1, 2].map((k) => indices[face * 3 + k]), at = [0, 1, 2].map((k) => now[vertex * 3 + k] - share[0] * now[c[0] * 3 + k] - share[1] * now[c[1] * 3 + k] - share[2] * now[c[2] * 3 + k]);
      // 大きくずれたら、初めに向かい合っていた面では比べられない
      if (Math.hypot(...at) > limits.near * height * 3) continue;
      const n = normal(now, c), height0 = (at[0] * n[0] + at[1] * n[1] + at[2] * n[2]) * side;
      if (height0 > -limits.deep * height) continue;
      const cover = outer === materialOf[vertex], shown = cover ? vertex : c[share.indexOf(Math.max(...share))];
      add("through", name, -height0, shown, cover ? [vertex] : c, { inner, other: cover ? c[share.indexOf(Math.max(...share))] : vertex });
    }
  }
  for (const { name, a, b, by, ratio } of later) if (!strays.has(a) && !strays.has(b)) add("stretch", name, by, a, [a, b].flatMap(whole), { other: b, ratio, stray: false });
  const order: readonly FindingKind[] = ["split", "through", "stretch", "thin"];
  const findings = [...spots.values()].sort((a, b) => order.indexOf(a.finding.kind) - order.indexOf(b.finding.kind) || b.bad - a.bad)
    .map(({ finding, vertices, also }): PoseFinding => ({ ...finding, also: [...also].filter((x) => x !== finding.case), count: vertices.size, vertices: writeNumbers(vertices) }));
  return { cases: cases.map((x) => x.name), findings, height: round(height), loose: loose.filter(Boolean).length };

  /** 初めの形で重なっている、別々のかたまりの面。side は、頂点が面の外側にあれば、面の表の向き */
  function layers() {
    const reach = limits.near * height, near = new NearFaces(model, reach), out: { vertex: number; face: number; share: readonly [number, number, number]; side: number; outer: number; inner: number }[] = [];
    for (let i = 0; i < v.count; i++) {
      if (loose[i] || point[i] !== i || materialOf[i] < 0) continue;
      const x = rest[i * 3], y = rest[i * 3 + 1], z = rest[i * 3 + 2], found = near.find(x, y, z, (f) => island[indices[f * 3]] === island[i] || loose[indices[f * 3]]);
      if (!found) continue;
      const { face, share, distance } = found, c = [0, 1, 2].map((k) => indices[face * 3 + k]), n = normal(rest, c);
      const facing = (a: number) => n[0] * v.normals[a * 3] + n[1] * v.normals[a * 3 + 1] + n[2] * v.normals[a * 3 + 2], out0 = Math.sign(c.reduce((sum, a) => sum + facing(a), 0));
      const above = [x, y, z].reduce((sum, p, k) => sum + n[k] * (p - share[0] * rest[c[0] * 3 + k] - share[1] * rest[c[1] * 3 + k] - share[2] * rest[c[2] * 3 + k]), 0) * out0;
      // 同じ向きを向いて、まっすぐ重なっている所だけ。服の裏地や、すその端は除く
      if (out0 === 0 || facing(i) * out0 < 0.3 || Math.abs(above) < 1e-4 || Math.abs(above) < distance * 0.8) continue;
      const [outer, inner] = above > 0 ? [materialOf[i], faceMaterial[face]] : [faceMaterial[face], materialOf[i]];
      out.push({ vertex: i, face, share, side: Math.sign(above) * out0, outer, inner });
    }
    return out;
  }
  /** 親との境目で、両方のウェイトが混ざった頂点。太さは、骨の線からの距離 */
  function sections() {
    const known = new Map<number, boolean>(), under = (x: number, b: number) => { const key = x * bones.length + b; let is = known.get(key); if (is === undefined) known.set(key, is = isUnder(model, x, b)); return is; };
    return bones.flatMap((bone, b) => {
      if (!bones[bone.parent] || swaying[b]) return [];
      const line = restLine(model, b), found: number[] = [], thickness: number[] = [];
      for (let i = 0; i < v.count; i++) {
        const own = weights[i].reduce((sum, [x, w]) => sum + (under(x, b) ? w : 0), 0);
        if (point[i] !== i || own < 0.25 || own > 0.75) continue;
        const from = fromLine(rest, i, line);
        if (from < height * 0.005) continue;
        found.push(i);
        thickness.push(from);
      }
      return found.length >= 6 ? [{ bone: b, list: found, thickness }] : [];
    });
  }
}

const normal = (p: Float32Array, [a, b, c]: readonly number[]): Vec3 => {
  const at = (i: number, k: number) => p[i * 3 + k] - p[a * 3 + k], [ux, uy, uz, vx, vy, vz] = [at(b, 0), at(b, 1), at(b, 2), at(c, 0), at(c, 1), at(c, 2)];
  const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx], l = Math.hypot(...n) || 1;
  return [n[0] / l, n[1] / l, n[2] / l];
};
type Line = readonly [from: Vec3, joint: Vec3, to: Vec3];
/** 離れた所にある親から、関節を通って、先まで */
function restLine(model: PmxModel, bone: number): Line {
  const { bones } = model, { position } = bones[bone];
  let up = bones[bone].parent;
  for (let n = 0; bones[up] && Math.hypot(...bones[up].position.map((x, k) => x - position[k])) < 1e-3 && n < bones.length; n++) up = bones[up].parent;
  return [bones[up]?.position ?? position, position, tailOf(model, bone)];
}
function moveLine({ model, skinMatrices: m }: ModelRuntime, bone: number, [from, joint, to]: Line): Line {
  const move = ([x, y, z]: Vec3, b: number): Vec3 => [0, 1, 2].map((k) => m[b * 16 + k] * x + m[b * 16 + 4 + k] * y + m[b * 16 + 8 + k] * z + m[b * 16 + 12 + k]) as unknown as Vec3;
  return [move(from, model.bones[bone].parent), move(joint, bone), move(to, bone)];
}
function fromLine(p: Float32Array, i: number, [a, b, c]: Line): number {
  const at = [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
  return Math.min(...[[a, b], [b, c]].map(([s, e]) => {
    const d = e.map((x, k) => x - s[k]), q = at.map((x, k) => x - s[k]), size = d.reduce((sum, x) => sum + x * x, 0);
    const t = size > 0 ? Math.max(0, Math.min(1, d.reduce((sum, x, k) => sum + x * q[k], 0) / size)) : 0;
    return Math.hypot(...q.map((x, k) => x - d[k] * t));
  }));
}
/** 親に対して回った角度（ラジアン） */
function turned({ model, skinMatrices: m }: ModelRuntime, bone: number): number {
  const a = bone * 16, b = model.bones[bone].parent * 16;
  let trace = 0;
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) trace += m[a + c * 4 + r] * m[b + c * 4 + r];
  return Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2)));
}
