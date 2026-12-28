/** 頂点と面を条件で選ぶ。AIの道具だけが使い、画面には編集モードを作らない。 */
import { fail, select } from "../commands.ts";
import type { Selector } from "../commands.ts";
import { readNumbers } from "../mesh.ts";
import type { PmxVertexOffsets, Vec2, Vec3 } from "../model.ts";
import { weightsOf } from "../weights.ts";
import { findProblem, problemKinds } from "./problems.ts";
import type { ProblemKind } from "./problems.ts";
import { at3, dot, unit } from "./topology.ts";
import type { Topology } from "./topology.ts";

/** 番号の配列か、「3-7,12」の形の文字列 */
export type Numbers = readonly number[] | string;
/** 書いた条件をすべて満たす頂点。空の {} は受け付けず、全部は all: true と書く */
export interface MeshSelector {
  readonly all?: true;
  readonly materials?: Selector;
  readonly vertices?: Numbers;
  readonly faces?: Numbers;
  /** 人が3Dビューで指した所の番号。画面が頂点の番号に直す */
  readonly marks?: readonly number[];
  /** 合計で minWeight（省くと 0.5）以上、これらのボーンに付いている頂点 */
  readonly bones?: Selector;
  readonly minWeight?: number;
  /** このモーフが動かす頂点 */
  readonly morph?: string;
  /** 軸ごとに null で、その向きは限らない */
  readonly box?: { readonly min?: readonly (number | null)[]; readonly max?: readonly (number | null)[] };
  readonly sphere?: { readonly center: Vec3; readonly radius: number };
  readonly facing?: { readonly direction: Vec3; readonly withinDegrees: number };
  readonly uvBox?: { readonly min: Vec2; readonly max: Vec2 };
  /** 検査（inspectMesh）で見つかった所 */
  readonly found?: ProblemKind;
  readonly not?: MeshSelector;
  /** つながった面のかたまり全体に広げる */
  readonly connected?: boolean;
  /** 辺をたどって広げる段数。マイナスなら縮める */
  readonly grow?: number;
}
export interface Picked {
  readonly vertices: ReadonlySet<number>;
  readonly faces: ReadonlySet<number>;
}

const keys = ["all", "materials", "vertices", "faces", "marks", "bones", "minWeight", "morph", "box", "sphere", "facing", "uvBox", "found", "not", "connected", "grow"];
const numbers = (given: Numbers, count: number, what: string): readonly number[] => {
  const list = typeof given === "string" ? readNumbers(given, count) : given;
  if (!Array.isArray(list) || list.some((i) => !Number.isInteger(i) || i < 0 || i >= count)) return fail(`${what}の番号は 0〜${count - 1} を、配列か "3-7,12" の形で書いてください`);
  return list;
};
export const isNumbers = (v: unknown, size: number): v is number[] => Array.isArray(v) && v.length === size && v.every(Number.isFinite);
export const vector = (v: unknown, name: string): Vec3 => (isNumbers(v, 3) ? v as unknown as Vec3 : fail(`${name} は3つの数値の配列にしてください`));
const direction = (v: unknown, name: string): Vec3 => unit(vector(v, name)) ?? fail(`${name} の長さが0です`);

export function pick(topology: Topology, where: MeshSelector): Picked {
  if (typeof where !== "object" || where === null || Array.isArray(where)) return fail("where に、対象の頂点の条件を書いてください");
  const unknown = Object.keys(where).find((k) => !keys.includes(k));
  if (unknown) fail(`where に「${unknown}」は使えません（使える条件: ${keys.join(", ")}）`);
  if (!Object.keys(where).some((k) => !["minWeight", "connected", "grow"].includes(k))) fail("where の条件が空です。すべての頂点なら { all: true } と書いてください");
  if (where.marks) fail("marks が使えるのは、編集画面への依頼だけです。run_script では marks[番号].vertices を vertices に書いてください");
  const { model, mesh: { point, island }, material, faceCount } = topology, { indices, vertices: v } = model;
  const tests: ((i: number) => boolean)[] = [], inside = (list: Iterable<number>) => { const set = new Set(list); tests.push((i) => set.has(i)); };

  let faceTest = (_: number) => true;
  const limitFaces = (test: (f: number) => boolean) => {
    const before = faceTest, used = new Uint8Array(v.count);
    faceTest = (f) => before(f) && test(f);
    for (let f = 0; f < faceCount; f++) if (test(f)) for (let k = 0; k < 3; k++) used[indices[f * 3 + k]] = 1;
    tests.push((i) => used[i] === 1);
  };
  if (where.materials) { const chosen = new Set(select(model, "materials", where.materials)); limitFaces((f) => chosen.has(material[f])); }
  if (where.faces !== undefined) { const chosen = new Set(numbers(where.faces, faceCount, "面")); limitFaces((f) => chosen.has(f)); }
  if (where.vertices !== undefined) inside(numbers(where.vertices, v.count, "頂点"));
  if (where.bones) {
    const chosen = new Set(select(model, "bones", where.bones)), least = where.minWeight ?? 0.5;
    tests.push((i) => { const w = weightsOf(v, i).reduce((sum, [b, x]) => sum + (chosen.has(b) ? x : 0), 0); return w > 0 && w >= least - 1e-6; });
  }
  if (where.morph !== undefined) {
    const morph = model.morphs.find((m) => m.name === where.morph) ?? fail(`モーフ「${where.morph}」はありません`);
    if (morph.type !== 1 && !(morph.type >= 3 && morph.type <= 7)) fail(`「${morph.name}」は、頂点モーフでもUVモーフでもありません`);
    const { indices: list, values } = morph.offsets as PmxVertexOffsets, width = values.length / list.length;
    inside([...list].filter((_, i) => values.subarray(i * width, (i + 1) * width).some((x) => x !== 0)));
  }
  if (where.box) {
    const { min = [], max = [] } = where.box;
    tests.push((i) => [0, 1, 2].every((k) => { const x = v.positions[i * 3 + k]; return x >= (min[k] ?? -Infinity) && x <= (max[k] ?? Infinity); }));
  }
  if (where.sphere) {
    const c = vector(where.sphere.center, "sphere.center"), r = where.sphere.radius;
    if (!(r > 0)) fail("sphere.radius は0より大きくしてください");
    tests.push((i) => Math.hypot(v.positions[i * 3] - c[0], v.positions[i * 3 + 1] - c[1], v.positions[i * 3 + 2] - c[2]) <= r);
  }
  if (where.facing) {
    const d = direction(where.facing.direction, "facing.direction"), least = Math.cos((where.facing.withinDegrees ?? 45) * Math.PI / 180);
    tests.push((i) => { const n = unit(at3(v.normals, i)); return n !== null && dot(n, d) >= least; });
  }
  if (where.uvBox) {
    const { min, max } = where.uvBox;
    if (!isNumbers(min, 2) || !isNumbers(max, 2)) fail("uvBox は { min: [u, v], max: [u, v] } と書いてください");
    tests.push((i) => [0, 1].every((k) => v.uvs[i * 2 + k] >= min[k] && v.uvs[i * 2 + k] <= max[k]));
  }
  if (where.found !== undefined) {
    if (!Object.hasOwn(problemKinds, where.found)) fail(`found は ${Object.keys(problemKinds).join(", ")} のどれかです`);
    const found = findProblem(topology, where.found);
    if (found.faces) { const chosen = new Set(found.faces); limitFaces((f) => chosen.has(f)); } else inside(found.vertices ?? []);
  }
  if (where.not) { const { vertices } = pick(topology, where.not); tests.push((i) => !vertices.has(i)); }

  let chosen = new Set<number>();
  for (let i = 0; i < v.count; i++) if (tests.every((t) => t(i))) chosen.add(i);
  const grow = where.grow ?? 0;
  if (!Number.isInteger(grow)) fail("grow は整数にしてください");
  const { pointVertices, around } = topology;
  if (where.connected) {
    const parts = new Set([...chosen].map((i) => island[i]));
    chosen = new Set([...island.keys()].filter((i) => parts.has(island[i])));
  }
  for (let n = 0; n < grow; n++) for (const p of new Set([...chosen].map((i) => point[i]))) for (const q of [p, ...around.of(p)]) for (const i of pointVertices.of(q)) chosen.add(i);
  for (let n = 0; n > grow; n--) {
    const has = new Set([...chosen].map((i) => point[i]));
    chosen = new Set([...chosen].filter((i) => around.of(point[i]).every((q) => has.has(q))));
  }
  // 広げたあとは、初めの材質や面には限らない
  const wide = where.connected || grow > 0, faces = new Set<number>();
  for (let f = 0; f < faceCount; f++) if ((wide || faceTest(f)) && chosen.has(indices[f * 3]) && chosen.has(indices[f * 3 + 1]) && chosen.has(indices[f * 3 + 2])) faces.add(f);
  return { vertices: chosen, faces };
}

/** 人が指した所の番号（marks）を、頂点の番号に直す。中の not や from なども直す */
export function resolveMarks<T>(value: T, verticesOf: (mark: number) => readonly number[]): T {
  if (Array.isArray(value)) return (value.some((x) => typeof x === "object" && x !== null) ? value.map((x) => resolveMarks(x, verticesOf)) : value) as T;
  if (typeof value !== "object" || value === null || ArrayBuffer.isView(value)) return value;
  const { marks, ...rest } = value as Record<string, unknown>, next = Object.fromEntries(Object.entries(rest).map(([k, x]) => [k, resolveMarks(x, verticesOf)]));
  if (!Array.isArray(marks)) return (marks === undefined ? next : { ...next, marks }) as T;
  const found = marks.flatMap((n) => verticesOf(n)), own = next.vertices;
  if (own !== undefined) fail("marks と vertices は、一緒には使えません");
  return { ...next, vertices: found } as T;
}
