/** 単精度の値を、同じ単精度へ戻る最短の10進表記の数値にする（0.10000000149 → 0.1）。 */
export function tidyFloat(value: number): number {
  if (!Number.isFinite(value) || Number.isInteger(value)) return value;
  for (let digits = 6; digits <= 9; digits++) {
    const short = Number(value.toPrecision(digits));
    if (Math.fround(short) === Math.fround(value)) return short;
  }
  return value;
}
