/** 単精度の値を、同じ単精度へ戻る最短の10進表記の数値にする（0.10000000149 → 0.1）。 */
export function tidyFloat(value: number): number {
  if (!Number.isFinite(value) || Number.isInteger(value)) return value;
  for (let digits = 6; digits <= 9; digits++) {
    const short = Number(value.toPrecision(digits));
    if (Math.fround(short) === Math.fround(value)) return short;
  }
  return value;
}

const degrees = 180 / Math.PI;
/** 単精度のラジアンを、同じ単精度へ戻る最短の度の数値にする（0.5235987901 → 30）。 */
export function tidyDegrees(radians: number): number {
  const value = radians * degrees;
  if (value === 0 || !Number.isFinite(value)) return 0;
  for (let digits = 6; digits < 16; digits++) {
    const short = Number(value.toPrecision(digits));
    if (Math.fround(short / degrees) === Math.fround(radians)) return short;
  }
  return value;
}

/** 数値を、値を変えずに文字にする。欄からはみ出しても大きさを読み違えないよう、小さい値も指数では書かない。 */
export function numberText(value: number): string {
  const text = String(value), [mantissa, exponent] = text.split("e-");
  return exponent === undefined ? text : value.toFixed(Number(exponent) + (mantissa.split(".")[1]?.length ?? 0));
}

/** 画面に見えている値どうしで計算する。単精度の誤差が積もって、30°に1°を足した値が 30.999998° にならないようにする。 */
export function calculate(action: "set" | "add" | "mul", current: number, value: number, angle = false): number {
  if (action === "set") return value;
  const now = angle ? tidyDegrees(current) : tidyFloat(current);
  if (action === "mul") return now * tidyFloat(value) / (angle ? degrees : 1);
  return angle ? (now + tidyDegrees(value)) / degrees : now + tidyFloat(value);
}
