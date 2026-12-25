import type { PmxModel } from "./model.ts";
import { faceRanges, remapReferences } from "./references.ts";
import { collections, getCollection, itemName } from "./schema.ts";
import type { Collection } from "./schema.ts";

export interface ValueChange { readonly path: string; readonly before: unknown; readonly after: unknown }
export type DiffEntry =
  | { readonly kind: "changed"; readonly target: Collection; readonly index: number; readonly name: string; readonly values: readonly ValueChange[] }
  | { readonly kind: "added" | "removed"; readonly target: Collection; readonly index: number; readonly name: string }
  | { readonly kind: "reordered"; readonly target: Collection }
  | { readonly kind: "info"; readonly values: readonly ValueChange[] }
  | { readonly kind: "geometry"; readonly summary: string };

export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (ArrayBuffer.isView(a) && ArrayBuffer.isView(b)) {
    const x = a as unknown as ArrayLike<number>, y = b as unknown as ArrayLike<number>;
    if (x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) if (!Object.is(x[i], y[i])) return false;
    return true;
  }
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => sameValue((a as never)[k], (b as never)[k]));
}

function changedValues(a: object, b: object): ValueChange[] {
  return Object.keys({ ...a, ...b })
    .filter((k) => !sameValue((a as never)[k], (b as never)[k]))
    .map((path) => ({ path, before: (a as never)[path], after: (b as never)[path] }));
}

/** 2つのモデルの違い。要素の対応は、同じ名前の同じ出現順で取り、残りは番号で取る。追加や並べ替えで番号がずれただけの参照は、違いに数えない。 */
export function diffModels(before: PmxModel, b: PmxModel): DiffEntry[] {
  const pairs = Object.fromEntries(collections.map((c) => [c, pairItems(before, b, c)])) as Record<Collection, Int32Array>;
  let a = before;
  for (const target of collections) {
    const list = getCollection(before, target), map = new Int32Array(list.length).fill(-1);
    pairs[target].forEach((from, i) => { if (from >= 0) map[from] = i; });
    // 消した要素を指していた参照は、行き先が変わったことも見せる
    if (!map.includes(-1) && map.some((to, i) => to !== i)) a = remapReferences(a, target, map, list);
  }
  const out: DiffEntry[] = [];
  const info = changedValues(a.info, b.info);
  if (info.length > 0) out.push({ kind: "info", values: info });
  if (a.vertices.count !== b.vertices.count || a.indices.length !== b.indices.length) {
    out.push({
      kind: "geometry",
      summary: `頂点 ${a.vertices.count} → ${b.vertices.count}、面 ${a.indices.length / 3} → ${b.indices.length / 3}`,
    });
  } else {
    out.push(...vertexChanges(a, b).map((summary) => ({ kind: "geometry", summary }) as const));
    if (!sameValue(a.indices, b.indices)) out.push({ kind: "geometry", summary: "面の並びを変更" });
  }
  for (const target of collections) diffCollection(a, b, target, pairs[target], out);
  return out;
}

const vertexFields = [
  ["頂点の位置", "positions"], ["法線", "normals"], ["UV", "uvs"], ["追加UV", "additionalUvs"],
  ["ウェイト", "weightTypes", "boneIndices", "boneWeights", "sdef"], ["頂点の輪郭倍率", "edgeScales"],
] as const;
/** 頂点の値の違い。どれだけの頂点が、どの材質で変わったか */
function vertexChanges(a: PmxModel, b: PmxModel): string[] {
  const n = b.vertices.count, out: string[] = [];
  for (const [label, ...keys] of vertexFields) {
    const changed = new Uint8Array(n);
    let whole = false;
    for (const key of keys) {
      const x = a.vertices[key], y = b.vertices[key];
      if (x === y) continue;
      if (!x || !y || x.length !== y.length) { whole = true; continue; }
      const width = y.length / n;
      for (let i = 0; i < y.length; i++) if (!Object.is(x[i], y[i])) changed[Math.floor(i / width)] = 1;
    }
    const count = changed.reduce((sum, x) => sum + x, 0);
    if (count === 0) { if (whole) out.push(`${label}を変更`); continue; }
    let far = 0;
    if (keys[0] === "positions") {
      const x = a.vertices.positions, y = b.vertices.positions;
      for (let i = 0; i < n; i++) if (changed[i]) far = Math.max(far, Math.hypot(y[i * 3] - x[i * 3], y[i * 3 + 1] - x[i * 3 + 1], y[i * 3 + 2] - x[i * 3 + 2]));
    }
    const ranges = faceRanges(b), names = b.materials.flatMap(({ name }, i) => (b.indices.subarray(...ranges[i]).some((v) => changed[v] === 1) ? [`「${name}」`] : []));
    const where = names.length === 0 ? "" : `。材質${names.slice(0, 3).join("")}${names.length > 3 ? `ほか${names.length - 3}件` : ""}`;
    out.push(`${label}を変更（${count.toLocaleString("ja-JP")}頂点${far > 0 ? `、最大 ${Number(far.toPrecision(3))} 動く` : ""}${where}）`);
  }
  return out;
}

/** b の各要素が、a の何番にあたるか。なければ -1 */
function pairItems(a: PmxModel, b: PmxModel, target: Collection): Int32Array {
  const x = getCollection(a, target), y = getCollection(b, target);
  if (x === y) return Int32Array.from(y, (_, i) => i);
  const pair = new Int32Array(y.length).fill(-1);
  const used = new Uint8Array(x.length);
  const byName = new Map<string, number[]>();
  x.forEach((item, i) => {
    const name = itemName(target, item);
    const list = byName.get(name);
    if (list) list.push(i); else byName.set(name, [i]);
  });
  y.forEach((item, i) => {
    const from = byName.get(itemName(target, item))?.shift();
    if (from !== undefined) { pair[i] = from; used[from] = 1; }
  });
  // 改名は、残ったもの同士が同じ番号にあるときだけ同じ要素とみなす。
  y.forEach((_, i) => { if (pair[i] < 0 && i < x.length && !used[i]) { pair[i] = i; used[i] = 1; } });
  return pair;
}

function diffCollection(a: PmxModel, b: PmxModel, target: Collection, pair: Int32Array, out: DiffEntry[]): void {
  const x = getCollection(a, target), y = getCollection(b, target);
  if (x === y) return;
  const used = new Uint8Array(x.length);
  for (const from of pair) if (from >= 0) used[from] = 1;
  x.forEach((item, i) => { if (!used[i]) out.push({ kind: "removed", target, index: i, name: itemName(target, item) }); });
  let last = -1, reordered = false;
  y.forEach((item, i) => {
    const name = itemName(target, item), from = pair[i];
    if (from < 0) { out.push({ kind: "added", target, index: i, name }); return; }
    if (from < last) reordered = true;
    last = Math.max(last, from);
    if (x[from] === item) return;
    const values = target === "textures" ? (x[from] === item ? [] : [{ path: "path", before: x[from], after: item }])
      : changedValues(x[from] as object, item as object);
    if (values.length > 0) out.push({ kind: "changed", target, index: i, name, values });
  });
  if (reordered) out.push({ kind: "reordered", target });
}
