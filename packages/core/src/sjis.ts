/** MMDのモーション（VMD）で名前に使われる文字コード、Shift_JIS（Windowsの CP932）。 */
let wide: ReadonlySet<string> | null = null;
/** 2バイトの文字。表は持たず、読む側の変換器にすべての組み合わせを読ませて作る */
function wideChars(): ReadonlySet<string> {
  if (wide) return wide;
  const bytes: number[] = [];
  for (let a = 0x81; a <= 0xfc; a++) if (a < 0xa0 || a > 0xdf) for (let b = 0x40; b <= 0xfc; b++) if (b !== 0x7f) bytes.push(a, b);
  const chars = new Set(new TextDecoder("shift_jis").decode(Uint8Array.from(bytes)));
  chars.delete("\uFFFD");
  return wide = chars;
}

/** 1文字のバイト数。Shift_JIS にない文字は 0 */
export const sjisSize = (char: string): number => (/^[\x00-\x7f｡-ﾟ]$/.test(char) ? 1 : wideChars().has(char) ? 2 : 0);
