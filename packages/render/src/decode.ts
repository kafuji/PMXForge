export interface RawImage { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> }

const bitmapOptions: ImageBitmapOptions = { premultiplyAlpha: "none", colorSpaceConversion: "none" };

/** 拡張子は当てにならない（.sph や .spa の中身はBMP）ので、中身で判断する。読めなければ null。 */
export async function decodeImage(bytes: ArrayBuffer | Uint8Array, path: string): Promise<ImageBitmap | null> {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  try {
    if (sniffBrowserImage(b)) return await createImageBitmap(new Blob([b as Uint8Array<ArrayBuffer>]), bitmapOptions);
    const raw = isDds(b) ? decodeDds(b) : decodeTga(b);
    if (!raw) return null;
    return await createImageBitmap(new ImageData(raw.data, raw.width, raw.height), bitmapOptions);
  } catch (error) {
    console.warn(`画像を読み込めません: ${path}`, error);
    return null;
  }
}

function sniffBrowserImage(b: Uint8Array): boolean {
  const starts = (...head: number[]) => head.every((value, i) => b[i] === value);
  return starts(0x89, 0x50, 0x4e, 0x47) || starts(0xff, 0xd8) || starts(0x42, 0x4d) || starts(0x47, 0x49, 0x46)
    || (starts(0x52, 0x49, 0x46, 0x46) && b[8] === 0x57 && b[9] === 0x45);
}

const isDds = (b: Uint8Array) => b[0] === 0x44 && b[1] === 0x44 && b[2] === 0x53 && b[3] === 0x20;
const maxSide = 16384, maxPixels = 8192 * 8192;
/** 見出しの大きさを信じて確保する前に、中身がそれに足りるかを確かめる。needed は、途中で切れた画像も映せるよう、実際の必要量の半分までを許す。 */
const sound = (width: number, height: number, needed: number, held: number): boolean =>
  width > 0 && height > 0 && width <= maxSide && height <= maxSide && width * height <= maxPixels && needed <= held * 2;

export function decodeTga(b: Uint8Array): RawImage | null {
  if (b.length < 18) return null;
  const type = b[2];
  const rle = type >= 9;
  const kind = type & 7; // 1: パレット, 2: フルカラー, 3: 白黒
  const mapLength = b[5] | b[6] << 8;
  const mapFirst = b[3] | b[4] << 8;
  const mapBits = b[7];
  const width = b[12] | b[13] << 8;
  const height = b[14] | b[15] << 8;
  const bits = b[16];
  const descriptor = b[17];
  if (![1, 2, 3, 9, 10, 11].includes(type) || b[1] > 1) return null;
  if (![8, 15, 16, 24, 32].includes(bits) || (kind === 1 && (b[1] !== 1 || bits > 16))) return null;

  const mapStart = 18 + b[0];
  const mapStep = mapBits + 7 >> 3;
  let at = mapStart + (b[1] ? mapLength * mapStep : 0);
  const step = bits + 7 >> 3;
  const count = width * height;
  // RLEは、1つの頭と1画素で、最大128画素になる
  if (!sound(width, height, rle ? count / 128 * (step + 1) : count * step, b.length - at)) return null;
  const data = new Uint8ClampedArray(count * 4);
  let anyAlpha = false;

  const color = (from: number, size: number, out: number) => {
    if (size === 1) {
      data[out] = data[out + 1] = data[out + 2] = b[from];
      data[out + 3] = 255;
    } else if (size === 2) {
      const v = b[from] | b[from + 1] << 8;
      if (kind === 3) {
        data[out] = data[out + 1] = data[out + 2] = v & 255;
        data[out + 3] = v >> 8;
        if (v >> 8) anyAlpha = true;
        return;
      }
      data[out] = (v >> 10 & 31) * 255 / 31;
      data[out + 1] = (v >> 5 & 31) * 255 / 31;
      data[out + 2] = (v & 31) * 255 / 31;
      data[out + 3] = 255;
    } else {
      data[out] = b[from + 2];
      data[out + 1] = b[from + 1];
      data[out + 2] = b[from];
      data[out + 3] = size === 4 ? b[from + 3] : 255;
      if (size === 4 && b[from + 3]) anyAlpha = true;
    }
  };
  const pixel = (from: number, index: number) => {
    const x = index % width;
    const y = index / width | 0;
    const out = ((descriptor & 0x20 ? y : height - 1 - y) * width + (descriptor & 0x10 ? width - 1 - x : x)) * 4;
    if (kind === 1) color(mapStart + ((step === 1 ? b[from] : b[from] | b[from + 1] << 8) - mapFirst) * mapStep, mapStep, out);
    else color(from, step, out);
  };

  if (rle) {
    for (let i = 0; i < count && at < b.length;) {
      const head = b[at++];
      const run = (head & 127) + 1;
      for (let k = 0; k < run && i < count; k++, i++) {
        pixel(at, i);
        if (!(head & 128)) at += step;
      }
      if (head & 128) at += step;
    }
  } else {
    for (let i = 0; i < count && at < b.length; i++, at += step) pixel(at, i);
  }
  // アルファを書かない道具が作った32bit画像は、すべて0になっている
  if (!anyAlpha) for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return { width, height, data };
}

/** 最大の1枚だけを展開する。DXT1〜5と無圧縮に対応。 */
export function decodeDds(b: Uint8Array): RawImage | null {
  if (b.length < 128 || !isDds(b)) return null;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u32 = (at: number) => view.getUint32(at, true);
  const height = u32(12);
  const width = u32(16);
  const flags = u32(80);
  let fourCC = flags & 4 ? String.fromCharCode(b[84], b[85], b[86], b[87]) : "";
  let start = 128;
  let bits = u32(88);
  let masks = [u32(92), u32(96), u32(100), flags & 1 || flags & 2 ? u32(104) : 0];
  if (fourCC === "DX10") {
    if (b.length < 148) return null;
    const format = u32(128);
    start = 148;
    if (format >= 70 && format <= 72) fourCC = "DXT1";
    else if (format >= 73 && format <= 75) fourCC = "DXT3";
    else if (format >= 76 && format <= 78) fourCC = "DXT5";
    else if (format >= 27 && format <= 29) { fourCC = ""; bits = 32; masks = [0xff, 0xff00, 0xff0000, 0xff000000]; }
    else if (format >= 87 && format <= 91) { fourCC = ""; bits = 32; masks = [0xff0000, 0xff00, 0xff, format === 88 ? 0 : 0xff000000]; }
    else return null;
  }

  if (fourCC) {
    const mode = { DXT1: 1, DXT2: 3, DXT3: 3, DXT4: 5, DXT5: 5 }[fourCC];
    const size = mode === 1 ? 8 : 16;
    if (!mode || !sound(width, height, Math.ceil(width / 4) * Math.ceil(height / 4) * size, b.length - start)) return null;
    const data = new Uint8ClampedArray(width * height * 4);
    const block = new Uint8Array(64);
    let at = start;
    for (let y = 0; y < height; y += 4) for (let x = 0; x < width; x += 4, at += size) {
      if (at + size > b.length) return { width, height, data };
      colorBlock(b, at + size - 8, mode === 1, block);
      if (mode === 3) for (let i = 0; i < 16; i++) block[i * 4 + 3] = (b[at + (i >> 1)] >> (i & 1) * 4 & 15) * 17;
      if (mode === 5) alphaBlock(b, at, block);
      for (let py = 0; py < 4 && y + py < height; py++) for (let px = 0; px < 4 && x + px < width; px++) {
        const from = (py * 4 + px) * 4;
        const to = ((y + py) * width + x + px) * 4;
        for (let c = 0; c < 4; c++) data[to + c] = block[from + c];
      }
    }
    return { width, height, data };
  }

  const step = bits >> 3;
  if (step < 1 || step > 4 || !sound(width, height, width * height * step, b.length - start)) return null;
  const data = new Uint8ClampedArray(width * height * 4);
  if (flags & 0x20000) masks[1] = masks[2] = masks[0]; // 輝度だけの形式
  const channels = masks.map((mask) => {
    const shift = mask ? 31 - Math.clz32(mask & -mask) : 0;
    return { mask, shift, max: mask ? mask >>> shift : 0 };
  });
  for (let i = 0, at = start; i < data.length; i += 4, at += step) {
    let v = 0;
    for (let k = 0; k < step; k++) v |= b[at + k] << k * 8;
    for (let c = 0; c < 4; c++) {
      const { mask, shift, max } = channels[c];
      data[i + c] = max ? ((v & mask) >>> shift) * 255 / max : c === 3 ? 255 : 0;
    }
  }
  return { width, height, data };
}

function colorBlock(b: Uint8Array, at: number, allowTransparent: boolean, out: Uint8Array): void {
  const c0 = b[at] | b[at + 1] << 8;
  const c1 = b[at + 2] | b[at + 3] << 8;
  const p = [c0, c1].map((c) => [(c >> 11) * 255 / 31, (c >> 5 & 63) * 255 / 63, (c & 31) * 255 / 31]);
  const mix = (wa: number, wb: number, d: number) => p[0].map((v, i) => (v * wa + p[1][i] * wb) / d);
  const opaque = c0 > c1 || !allowTransparent;
  p.push(...(opaque ? [mix(2, 1, 3), mix(1, 2, 3)] : [mix(1, 1, 2), [0, 0, 0]]));
  for (let i = 0; i < 16; i++) {
    const code = b[at + 4 + (i >> 2)] >> (i & 3) * 2 & 3;
    for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round(p[code][c]);
    out[i * 4 + 3] = !opaque && code === 3 ? 0 : 255;
  }
}

function alphaBlock(b: Uint8Array, at: number, out: Uint8Array): void {
  const a0 = b[at];
  const a1 = b[at + 1];
  const a = [a0, a1];
  if (a0 > a1) for (let i = 1; i < 7; i++) a.push(((7 - i) * a0 + i * a1) / 7);
  else {
    for (let i = 1; i < 5; i++) a.push(((5 - i) * a0 + i * a1) / 5);
    a.push(0, 255);
  }
  for (let i = 0; i < 16; i++) {
    const bit = i * 3;
    const byte = at + 2 + (bit >> 3);
    const pair = b[byte] | (byte + 1 < at + 8 ? b[byte + 1] << 8 : 0);
    out[i * 4 + 3] = Math.round(a[pair >> (bit & 7) & 7]);
  }
}
