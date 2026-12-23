/** 30fps。フレーム番号順に並び、同じフレームは最後のものだけが残る。 */
export interface VmdBoneTrack {
  /** 最大15バイト（Shift_JIS）で切れた名前 */
  readonly name: string;
  readonly frames: Uint32Array;
  /** キーごとに3個 */
  readonly translations: Float32Array;
  /** キーごとに四元数xyzw */
  readonly rotations: Float32Array;
  /** キーごとに X・Y・Z・回転 の順で x1,y1,x2,y2（0〜127）。前のキーからこのキーまでの曲線 */
  readonly curves: Uint8Array;
}
export interface VmdMorphTrack {
  readonly name: string;
  readonly frames: Uint32Array;
  readonly weights: Float32Array;
}
export interface VmdIkKey {
  readonly frame: number;
  readonly visible: boolean;
  readonly ik: readonly { readonly name: string; readonly enabled: boolean }[];
}
export interface VmdMotion {
  readonly modelName: string;
  readonly bones: readonly VmdBoneTrack[];
  readonly morphs: readonly VmdMorphTrack[];
  readonly ikKeys: readonly VmdIkKey[];
  readonly lastFrame: number;
}

const isLead = (byte: number) => (byte >= 0x81 && byte <= 0x9f) || (byte >= 0xe0 && byte <= 0xfc);

export function readVmd(bytes: Uint8Array): VmdMotion {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), decoder = new TextDecoder("shift_jis");
  const cache = new Map<string, string>();
  /** 途中で切れた2バイト文字は落とす */
  const text = (offset: number, size: number): string => {
    let end = offset;
    while (end < offset + size && bytes[end] !== 0) {
      const width = isLead(bytes[end]) ? 2 : 1;
      if (end + width > offset + size || (width === 2 && bytes[end + 1] === 0)) break;
      end += width;
    }
    const raw = bytes.subarray(offset, end), key = raw.join();
    let value = cache.get(key);
    if (value === undefined) cache.set(key, value = decoder.decode(raw));
    return value;
  };
  const header = text(0, Math.min(30, bytes.length));
  if (!header.startsWith("Vocaloid Motion Data")) throw new Error("VMDファイルではありません");
  const nameSize = header.startsWith("Vocaloid Motion Data 0002") ? 20 : 10;
  if (bytes.length < 30 + nameSize) throw new Error("VMDファイルが途中で切れています");
  let offset = 30 + nameSize;
  /** 件数を読む。途中で切れたファイルは読める所まで */
  const count = (size: number): number => {
    if (offset + 4 > bytes.length) { offset = bytes.length; return 0; }
    const n = view.getUint32(offset, true);
    offset += 4;
    return Math.min(n, Math.floor((bytes.length - offset) / size));
  };

  let lastFrame = 0;
  const group = (n: number, size: number) => {
    const groups = new Map<string, number[]>();
    for (let i = 0; i < n; i++, offset += size) {
      const name = text(offset, 15), list = groups.get(name);
      if (list) list.push(offset); else groups.set(name, [offset]);
      lastFrame = Math.max(lastFrame, view.getUint32(offset + 15, true));
    }
    return [...groups].map(([name, offsets]) => {
      const byFrame = new Map(offsets.map((o) => [view.getUint32(o + 15, true), o]));
      return { name, keys: [...byFrame].sort((a, b) => a[0] - b[0]) };
    });
  };

  const bones = group(count(111), 111).map(({ name, keys }): VmdBoneTrack => {
    const translations = new Float32Array(keys.length * 3), rotations = new Float32Array(keys.length * 4), curves = new Uint8Array(keys.length * 16);
    keys.forEach(([, o], i) => {
      for (let k = 0; k < 3; k++) translations[i * 3 + k] = finiteOr(view.getFloat32(o + 19 + k * 4, true), 0);
      for (let k = 0; k < 4; k++) rotations[i * 4 + k] = finiteOr(view.getFloat32(o + 31 + k * 4, true), k === 3 ? 1 : 0);
      const c = o + 47;
      // 1行目の3・4バイト目は物理の切替に転用されることがあるため、1つずれた2行目から読む
      let shifted = false;
      for (let k = 16; k < 31; k++) if (bytes[c + k]) { shifted = true; break; }
      for (let axis = 0; axis < 4; axis++) {
        for (let k = 0; k < 4; k++) curves[i * 16 + axis * 4 + k] = Math.min(127, bytes[c + axis + k * 4 + (shifted && axis > 0 ? 15 : 0)]);
      }
    });
    return { name, frames: Uint32Array.from(keys, ([frame]) => frame), translations, rotations, curves };
  });
  const morphs = group(count(23), 23).map(({ name, keys }): VmdMorphTrack => ({
    name, frames: Uint32Array.from(keys, ([frame]) => frame), weights: Float32Array.from(keys, ([, o]) => finiteOr(view.getFloat32(o + 19, true), 0)),
  }));
  // カメラ、照明、セルフ影は使わない
  for (const size of [61, 28, 9]) { const n = count(size); offset += n * size; }

  const ikKeys: VmdIkKey[] = [];
  for (let n = count(9); n > 0 && offset + 9 <= bytes.length; n--) {
    const frame = view.getUint32(offset, true), visible = bytes[offset + 4] !== 0, ik: { name: string; enabled: boolean }[] = [];
    let states = view.getUint32(offset + 5, true);
    offset += 9;
    for (; states > 0 && offset + 21 <= bytes.length; states--, offset += 21) ik.push({ name: text(offset, 20), enabled: bytes[offset + 20] !== 0 });
    ikKeys.push({ frame, visible, ik });
    lastFrame = Math.max(lastFrame, frame);
  }
  ikKeys.sort((a, b) => a.frame - b.frame);
  return { modelName: text(30, nameSize), bones, morphs, ikKeys, lastFrame };
}

const finiteOr = (v: number, fallback: number) => (Number.isFinite(v) ? v : fallback);

/** PMXの名前を、VMDに入る長さ（Shift_JISで最大バイト数）に切る。半角英数と半角カナは1バイト、他は2バイト */
export function truncateName(name: string, maxBytes = 15): string {
  let used = 0, out = "";
  for (const char of name) {
    const code = char.codePointAt(0)!;
    used += code < 0x80 || (code >= 0xff61 && code <= 0xff9f) ? 1 : 2;
    if (used > maxBytes) break;
    out += char;
  }
  return out;
}
