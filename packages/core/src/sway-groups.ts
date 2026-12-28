/** 揺れもののまとまり。剛体を、髪の束やスカートのように、ジョイントでつながったものごとに読む。 */
import { standardName } from "./builtin/skeleton.ts";
import type { PmxModel, Vec3 } from "./model.ts";
import { meaningOf, stemOf } from "./names.ts";
import type { Meaning } from "./names.ts";

/** 縦は根元から先へ、裏はその逆向き、横は同じ段どうし */
export type LinkKind = "down" | "back" | "side";
export interface Link { readonly joint: number; readonly kind: LinkKind; /** 先の側の段 */ readonly level: number; /** 先の側の剛体 */ readonly tip: number }
/** ジョイントでつながった、物理で動く剛体のひとかたまり */
export interface Strand {
  readonly bodies: readonly number[];
  /** 剛体の番号 → 根元から数えた段（根元が0） */
  readonly levels: ReadonlyMap<number, number>;
  readonly depth: number;
  readonly links: readonly Link[];
  readonly root: number;
  readonly region: string;
}
/** 同じ所に付いた、同じ名前の束。対応表の1行になる */
export interface SwayGroup {
  readonly name: string;
  readonly stem: string;
  readonly region: string;
  readonly meaning: Meaning;
  readonly strands: readonly Strand[];
}

const regions: readonly (readonly [RegExp, string])[] = [[/^(?:頭|首|両目|[左右]目)$/, "頭"], [/^上半身2?$/, "上半身"], [/^(?:下半身|腰.*|センター|グルーブ|[左右](?:足|ひざ|足首).*)$/, "下半身"], [/^[左右]/, "腕"]];
/** ボーンから親をたどって、体のどこに付いているかを調べる */
function regionOf({ bones }: PmxModel, bone: number): string {
  for (let i = bone, guard = 0; i >= 0 && i < bones.length && guard <= bones.length; i = bones[i].parent, guard++) {
    const name = standardName(bones[i].name), found = name === null ? undefined : regions.find(([pattern]) => pattern.test(name));
    if (found) return found[1];
  }
  return "";
}
function most<T>(list: readonly T[]): T {
  const counts = new Map<T, number>();
  for (const x of list) counts.set(x, (counts.get(x) ?? 0) + 1);
  return [...counts].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
}

function strandsOf(model: PmxModel): Strand[] {
  const { rigidBodies, joints, bones } = model, near = new Map<number, number[]>(), seen = new Set<number>(), strands: Strand[] = [];
  const moves = (i: number) => i in rigidBodies && rigidBodies[i].mode !== 0;
  const real = joints.flatMap((j, joint) => (j.bodyA in rigidBodies && j.bodyB in rigidBodies && j.bodyA !== j.bodyB && (moves(j.bodyA) || moves(j.bodyB)) ? [{ joint, a: j.bodyA, b: j.bodyB }] : []));
  for (const { a, b } of real) for (const [x, y] of [[a, b], [b, a]]) { const list = near.get(x); if (list) list.push(y); else near.set(x, [y]); }
  const deep = (bone: number) => { let n = 0; for (let i = bone; i >= 0 && i < bones.length && n <= bones.length; i = bones[i].parent) n++; return n; };
  const linksAt = new Map<number, typeof real>();
  for (const x of real) { const body = moves(x.a) ? x.a : x.b, list = linksAt.get(body); if (list) list.push(x); else linksAt.set(body, [x]); }
  for (let start = 0; start < rigidBodies.length; start++) {
    if (!moves(start) || seen.has(start)) continue;
    const bodies = [start];
    seen.add(start);
    for (const b of bodies) for (const n of near.get(b) ?? []) if (moves(n) && !seen.has(n)) { seen.add(n); bodies.push(n); }
    bodies.sort((a, b) => a - b);
    // 体に付いた剛体が根元。どこにも付いていなければ、ボーンがいちばん親のもの
    let roots = bodies.filter((b) => near.get(b)?.some((n) => !moves(n)));
    if (roots.length === 0) { const depths = bodies.map((b) => deep(rigidBodies[b].bone)), least = Math.min(...depths); roots = bodies.filter((_, k) => depths[k] === least); }
    const levels = new Map(roots.map((b) => [b, 0])), queue = [...roots];
    for (const b of queue) for (const n of near.get(b) ?? []) if (moves(n) && !levels.has(n)) { levels.set(n, levels.get(b)! + 1); queue.push(n); }
    const links = bodies.flatMap((x) => linksAt.get(x) ?? []).map(({ joint, a, b }): Link => {
      const from = levels.get(a) ?? -1, to = levels.get(b) ?? -1;
      return { joint, kind: from < to ? "down" : from > to ? "back" : "side", level: Math.max(from, to), tip: from > to ? a : b };
    }).sort((a, b) => a.joint - b.joint);
    const holders = roots.flatMap((b) => (near.get(b) ?? []).filter((n) => !moves(n)));
    strands.push({ bodies, levels, depth: Math.max(...levels.values()), links, root: roots[0], region: most((holders.length > 0 ? holders : roots).map((b) => regionOf(model, rigidBodies[b].bone))) });
  }
  return strands;
}

export function swayGroups(model: PmxModel): SwayGroup[] {
  const groups = new Map<string, { stem: string; region: string; strands: Strand[] }>();
  for (const strand of strandsOf(model)) {
    const stem = most(strand.bodies.map((b) => stemOf(model.rigidBodies[b].name))), key = `${strand.region}\n${stem}`, known = groups.get(key);
    if (known) known.strands.push(strand); else groups.set(key, { stem, region: strand.region, strands: [strand] });
  }
  return [...groups.values()].map((g) => {
    const names = g.strands.flatMap((s) => s.bodies.map((b) => model.rigidBodies[b].name)), bones = g.strands.map((s) => model.bones[model.rigidBodies[s.root].bone]?.name ?? "");
    const own = meaningOf(g.stem);
    return { ...g, name: g.stem || names[0] || "（名前なし）", meaning: own.all.size > 0 ? own : meaningOf(most(bones)) };
  });
}
export const groupLabel = (g: SwayGroup): string => `${g.name}（${g.region ? `${g.region}、` : ""}剛体${g.strands.reduce((n, s) => n + s.bodies.length, 0)}個）`;
/** 対応表で、まとまりを指す番号。はじめの剛体 */
export const groupKey = (g: SwayGroup): number => g.strands[0].bodies[0];
export const groupWith = (groups: readonly SwayGroup[], body: number): SwayGroup | undefined => groups.find((g) => g.strands.some((s) => s.levels.has(body)));

/** 要素の並ぶ範囲の中での場所（0〜1）。体の大きさが違っても比べられる */
export function placer(points: readonly Vec3[]): (p: Vec3) => Vec3 {
  const low = [0, 1, 2].map((k) => Math.min(...points.map((p) => p[k]))), size = [0, 1, 2].map((k) => Math.max(...points.map((p) => p[k])) - low[k]), least = Math.max(...size) * 0.05;
  const at = (p: Vec3, k: number) => (size[k] > least ? (p[k] - low[k]) / size[k] : 0.5);
  return (p) => [at(p, 0), at(p, 1), at(p, 2)];
}
