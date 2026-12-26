/** 画像の透明な所にしか当たらない面を見分ける。MMDの輪郭と影は、画像の透明な所にも描かれてしまう。 */

/** PNGの、画素ごとの不透明度。透明な所を持てない形式や、読めないものは null */
async function alphaOf(png: Uint8Array): Promise<{ width: number; height: number; alpha: Uint8Array } | null> {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  if (png.length < 33 || view.getUint32(0) !== 0x89504e47) return null;
  const width = view.getUint32(16), height = view.getUint32(20), [depth, color, , , interlace] = png.subarray(24, 29);
  // 8ビットのRGBAだけを見る。VRoid Studio などが書くのは、この形
  if (depth !== 8 || color !== 6 || interlace !== 0 || width * height > 8192 * 8192) return null;
  const parts: Uint8Array<ArrayBuffer>[] = [];
  for (let at = 8; at + 12 <= png.length;) {
    const size = view.getUint32(at);
    if (view.getUint32(at + 4) === 0x49444154) parts.push(png.slice(at + 8, at + 8 + size));
    at += 12 + size;
  }
  const row = width * 4;
  let raw: Uint8Array;
  try { raw = new Uint8Array(await new Response(new Blob(parts).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer()); } catch { return null; }
  if (raw.length < (row + 1) * height) return null;
  const alpha = new Uint8Array(width * height);
  // 不透明度の列だけを、前の画素（左、上、左上）との差から戻す
  for (let y = 0; y < height; y++) {
    const start = y * (row + 1), filter = raw[start];
    for (let x = 0; x < width; x++) {
      const at = y * width + x, a = x > 0 ? alpha[at - 1] : 0, b = y > 0 ? alpha[at - width] : 0, c = x > 0 && y > 0 ? alpha[at - width - 1] : 0;
      let guess = 0;
      if (filter === 1) guess = a; else if (filter === 2) guess = b; else if (filter === 3) guess = (a + b) >> 1;
      else if (filter === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); guess = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      alpha[at] = raw[start + 4 + x * 4] + guess;
    }
  }
  return { width, height, alpha };
}

/** 面を渡すと、見える所が少しでもありそうかを答える。画像に透明な所がなければ null */
export async function visibleFaces(png: Uint8Array, threshold: number): Promise<((uv: readonly (readonly [number, number])[]) => boolean) | null> {
  const image = await alphaOf(png);
  if (!image) return null;
  const { width, height, alpha } = image, w = width + 1, sums = new Uint32Array(w * (height + 1));
  for (let y = 0; y < height; y++) {
    let line = 0;
    for (let x = 0; x < width; x++) { line += alpha[y * width + x] >= threshold ? 1 : 0; sums[(y + 1) * w + x + 1] = sums[y * w + x + 1] + line; }
  }
  if (sums[sums.length - 1] === width * height) return null;
  return (uv) => {
    const range = (k: 0 | 1, size: number): [number, number] | null => {
      const values = uv.map((p) => p[k]), low = Math.min(...values), high = Math.max(...values), tile = Math.floor(low);
      // にじむ分として、1画素ずつ広く見る。繰り返しの境目をまたぐものは残す
      return high - tile > 1 || !Number.isFinite(high) ? null : [Math.max(0, Math.floor((low - tile) * size) - 1), Math.min(size, Math.ceil((high - tile) * size) + 1)];
    };
    const x = range(0, width), y = range(1, height);
    return !x || !y || sums[y[1] * w + x[1]] - sums[y[0] * w + x[1]] - sums[y[1] * w + x[0]] + sums[y[0] * w + x[0]] > 0;
  };
}
