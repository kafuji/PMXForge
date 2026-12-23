/** 一覧の行の並べ替え。画面には触れない。 */

/**
 * 一覧の上から at 番目の行の前に、選んだ行をまとめて落としたときの、先頭の移動先。並びが変わらなければ null。
 * shown は一覧に出ている要素の番号（検索で絞り込むと飛び飛びになる）。
 */
export function dropPosition(shown: readonly number[], moving: ReadonlySet<number>, at: number): number | null {
  const before = at < shown.length ? shown[at] : shown[shown.length - 1] + 1;
  const indices = [...moving].sort((a, b) => a - b), to = before - indices.filter((i) => i < before).length;
  return indices.every((i, n) => i === to + n) ? null : to;
}

/** 選んだ要素を to からまとめて並べた列 */
export function moveRows<T>(items: readonly T[], moving: ReadonlySet<number>, to: number): T[] {
  const rest = items.filter((_, i) => !moving.has(i));
  rest.splice(to, 0, ...items.filter((_, i) => moving.has(i)));
  return rest;
}
