/** MMDのモーション（VMD）とポーズ（VPD）で使われる文字コード、Shift_JIS（Windowsの CP932）。 */
let wide: ReadonlyMap<string, number> | null = null;
/** 2バイトの文字と、その符号。表は持たず、読む側の変換器に1つずつ読ませて作る */
function wideChars(): ReadonlyMap<string, number> {
  if (wide) return wide;
  const decoder = new TextDecoder("shift_jis"), chars = new Map<string, number>(), leads = Array.from({ length: 0xfc - 0x81 + 1 }, (_, i) => 0x81 + i).filter((a) => a < 0xa0 || a > 0xdf);
  // 同じ文字に符号が2つあるときは、Windowsと同じほうにする（0xED・0xEE の行は使わない）
  const late = (a: number) => Number(a === 0xed || a === 0xee);
  for (const a of leads.sort((x, y) => late(x) - late(y) || x - y)) for (let b = 0x40; b <= 0xfc; b++) {
    const char = b === 0x7f ? "" : decoder.decode(Uint8Array.of(a, b));
    if (char.length === 1 && char !== "\uFFFD" && !chars.has(char)) chars.set(char, a << 8 | b);
  }
  return wide = chars;
}

/** 1文字のバイト数。Shift_JIS にない文字は 0 */
export const sjisSize = (char: string): number => (/^[\x00-\x7f｡-ﾟ]$/.test(char) ? 1 : wideChars().has(char) ? 2 : 0);

/** Shift_JIS にする。ない文字は「?」になる */
export function encodeSjis(text: string): Uint8Array {
  const out: number[] = [];
  for (const char of text) {
    const code = char.charCodeAt(0), size = sjisSize(char), two = size === 2 ? wideChars().get(char)! : 0;
    if (size === 2) out.push(two >> 8, two & 0xff);
    else out.push(size === 0 ? 0x3f : code < 0x80 ? code : code - 0xff61 + 0xa1);
  }
  return Uint8Array.from(out);
}
