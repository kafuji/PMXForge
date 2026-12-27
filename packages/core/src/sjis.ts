/** MMDのモーション（VMD）と、MMEffectの割り当て（.emd）で使われる文字コード、Shift_JIS（Windowsの CP932）。 */
let wide: ReadonlyMap<string, readonly [number, number]> | null = null;
/** 2バイトの文字と、そのバイト。表は持たず、読む側の変換器にすべての組み合わせを読ませて作る */
function wideChars(): ReadonlyMap<string, readonly [number, number]> {
  if (wide) return wide;
  const chars = new Map<string, readonly [number, number]>(), decoder = new TextDecoder("shift_jis");
  const leads = Array.from({ length: 0x7c }, (_, i) => 0x81 + i).filter((a) => a < 0xa0 || a > 0xdf);
  // 同じ文字が2か所にあるものは、Windows と同じ番号で書く。0xed と 0xee は、後ろにある方が選ばれる
  for (const a of leads.sort((x, y) => Number(x === 0xed || x === 0xee) - Number(y === 0xed || y === 0xee) || x - y)) for (let b = 0x40; b <= 0xfc; b++) {
    if (b === 0x7f) continue;
    const char = decoder.decode(Uint8Array.of(a, b));
    if (!char.includes("\uFFFD") && !chars.has(char)) chars.set(char, [a, b]);
  }
  return wide = chars;
}

/** 1文字のバイト数。Shift_JIS にない文字は 0 */
export const sjisSize = (char: string): number => (/^[\x00-\x7f｡-ﾟ]$/.test(char) ? 1 : wideChars().has(char) ? 2 : 0);

/** Shift_JIS のバイト。書けない文字があれば null */
export function encodeSjis(text: string): number[] | null {
  const out: number[] = [];
  for (const char of text) {
    const size = sjisSize(char);
    if (size === 0) return null;
    if (size === 2) out.push(...wideChars().get(char)!);
    else out.push(char < "\x80" ? char.charCodeAt(0) : char.charCodeAt(0) - 0xff61 + 0xa1);
  }
  return out;
}
