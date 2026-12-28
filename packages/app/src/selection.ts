/** 選択の計算。画面には触れない。 */
import { isMirrorTarget, mirrorTargets } from "@pmxforge/core";
import type { Collection, MirrorTarget } from "@pmxforge/core";

export type EditTarget = Exclude<Collection, "textures">;
/** 3Dビューでつかんで動かせる種類。混ぜて選べるのは、これだけ */
export type Movable = MirrorTarget;
export const movables: readonly Movable[] = mirrorTargets;
export const isMovable: (target: string) => target is Movable = isMirrorTarget;

/** 種類ごとの番号 */
export type Parts = Partial<Record<EditTarget, Iterable<number>>>;
/**
 * 選択。target と indices が、一覧とプロパティに出す種類。also は、一緒に選んでいるほかの種類で、動かす、隠す、削除するなどは全体に効く。
 * also に空の種類は入れず、indices が空なら also も持たない。
 */
export interface Selection { readonly target: EditTarget; readonly indices: readonly number[]; readonly also?: Partial<Record<Movable, readonly number[]>> }

const inOrder = (indices: Iterable<number>) => [...new Set(indices)].sort((a, b) => a - b);

/** target を先頭にした選択を作る。そこが空で、ほかの種類が残っていれば、残ったものを先頭にする */
export function makeSelection(target: EditTarget, parts: Parts): Selection {
  const indices = inOrder(parts[target] ?? []);
  if (!isMovable(target)) return { target, indices };
  const others = movables.flatMap((t): [Movable, number[]][] => { const list = t === target ? [] : inOrder(parts[t] ?? []); return list.length > 0 ? [[t, list]] : []; });
  if (others.length === 0) return { target, indices };
  if (indices.length === 0) return makeSelection(others[0][0], Object.fromEntries(others));
  return { target, indices, also: Object.fromEntries(others) };
}
/** 種類ごとの選択。先頭は target */
export const partsOf = ({ target, indices, also }: Selection): (readonly [EditTarget, readonly number[]])[] =>
  [[target, indices], ...movables.flatMap((t) => (also?.[t] ? [[t, also[t]] as const] : []))];
export const chosenOf = (s: Selection | null, target: EditTarget): readonly number[] => (s?.target === target ? s.indices : isMovable(target) ? s?.also?.[target] ?? [] : []);
const tableOf = (s: Selection): Parts => Object.fromEntries(partsOf(s));

/** 一覧に出す種類だけを替える。その種類を選んでいなければ null */
export const leadBy = (s: Selection | null, target: EditTarget): Selection | null => (s && chosenOf(s, target).length > 0 ? makeSelection(target, tableOf(s)) : null);
/** 1つを、選んでいれば外し、いなければ加える */
export function toggled(s: Selection, target: EditTarget, index: number): Selection {
  const now = chosenOf(s, target);
  return makeSelection(s.target, { ...tableOf(s), [target]: now.includes(index) ? now.filter((i) => i !== index) : [...now, index] });
}
/** 囲んだものを、選び直す・加える・外す */
export function boxed(s: Selection | null, target: EditTarget, found: Parts, how: "replace" | "add" | "remove"): Selection {
  if (how === "replace" || !s) return makeSelection(target, how === "remove" ? {} : found);
  // 材質と、ボーン・剛体・ジョイントは混ぜない
  if (isMovable(s.target) !== isMovable(target)) return how === "add" && Object.values(found).some((list) => [...list!].length > 0) ? makeSelection(target, found) : s;
  const next: Parts = tableOf(s);
  for (const [t, list] of Object.entries(found) as [EditTarget, Iterable<number>][]) {
    const now = chosenOf(s, t), inside = new Set(list);
    next[t] = how === "add" ? [...now, ...inside] : now.filter((i) => !inside.has(i));
  }
  return makeSelection(s.target, next);
}
/** 選んでいるものが同じか。どの種類を一覧に出しているかは問わない */
export function sameSelection(a: Selection | null, b: Selection | null): boolean {
  const key = (s: Selection | null) => (s ? partsOf(s).filter(([, list]) => list.length > 0).map(([t, list]) => `${t}:${list.join()}`).sort().join("/") : "");
  return key(a) === key(b);
}
