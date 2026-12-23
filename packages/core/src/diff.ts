import type { PmxModel } from "./model.ts";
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

/** 2つのモデルの違い。要素の対応は、同じ名前の同じ出現順で取り、残りは番号で取る。 */
export function diffModels(a: PmxModel, b: PmxModel): DiffEntry[] {
  const out: DiffEntry[] = [];
  const info = changedValues(a.info, b.info);
  if (info.length > 0) out.push({ kind: "info", values: info });
  if (a.vertices.count !== b.vertices.count || a.indices.length !== b.indices.length) {
    out.push({
      kind: "geometry",
      summary: `頂点 ${a.vertices.count} → ${b.vertices.count}、面 ${a.indices.length / 3} → ${b.indices.length / 3}`,
    });
  } else {
    const keys = (["positions", "normals", "uvs", "additionalUvs", "weightTypes", "boneIndices", "boneWeights", "sdef", "edgeScales"] as const)
      .filter((k) => !sameValue(a.vertices[k], b.vertices[k]));
    if (keys.length > 0) out.push({ kind: "geometry", summary: `頂点データを変更（${keys.join(", ")}）` });
    if (!sameValue(a.indices, b.indices)) out.push({ kind: "geometry", summary: "面の並びを変更" });
  }
  for (const target of collections) diffCollection(a, b, target, out);
  return out;
}

function diffCollection(a: PmxModel, b: PmxModel, target: Collection, out: DiffEntry[]): void {
  const x = getCollection(a, target), y = getCollection(b, target);
  if (x === y) return;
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
