import * as THREE from "three";

/**
 * 材質タイプの細部の模様。RevivR の PmxSkinDetail.cs・RvrDetailTexture.cs と同じ作り方で、同じ画像になる。
 * RG に傾き、B に粗さのむら、A に明暗を入れ、どれも 0.5 が中立。虹彩は明暗を R に入れる。虹彩のほかは、端がつながる。
 */
export type SurfacePattern = "skin" | "iris" | "strands" | "weave" | "knit" | "stocking" | "grain";

const size = 256, cells = 48, tau = Math.PI * 2;
const { sin, cos, abs, sqrt, floor, min, max, round } = Math;
const clamp = (v: number) => min(1, max(0, v));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (t: number) => { const c = clamp(t); return c * c * (3 - 2 * c); };

export function createPattern(pattern: SurfacePattern): THREE.DataTexture {
  const texture = new THREE.DataTexture(patternPixels(pattern), size, size);
  texture.wrapS = texture.wrapT = pattern === "iris" ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = pattern === "skin" ? 2 : 4;
  texture.needsUpdate = true;
  return texture;
}

export function patternPixels(pattern: SurfacePattern): Uint8Array<ArrayBuffer> {
  if (pattern === "skin") return skin();
  const random = dotnetRandom(97531), noise = Float32Array.from({ length: size }, () => random() - 0.5);
  return pattern === "iris" ? iris(noise) : relief(0.65, (x, y) => {
    const grain = random() - 0.5, h = heights[pattern]((x + 0.5) / size, (y + 0.5) / size, grain, noise);
    return [h, 0.5 - h * 0.76 + grain * 0.22, 0.5 + h];
  });
}

/** 画素ごとの [高さ, B, A] から、傾きを求めて RG に入れる */
function relief(slope: number, at: (x: number, y: number) => readonly [number, number, number]): Uint8Array<ArrayBuffer> {
  const height = new Float32Array(size * size), data = new Uint8Array(size * size * 4);
  for (let i = 0; i < height.length; i++) {
    const [h, rough, shade] = at(i % size, floor(i / size));
    height[i] = h;
    data[i * 4 + 2] = round(255 * clamp(rough));
    data[i * 4 + 3] = round(255 * clamp(shade));
  }
  const all = height.length;
  for (let i = 0; i < all; i++) {
    const x = i % size, row = i - x;
    data[i * 4] = floor(255 * clamp(0.5 + slope * (height[row + (x + size - 1) % size] - height[row + (x + 1) % size])));
    data[i * 4 + 1] = floor(255 * clamp(0.5 + slope * (height[(i + all - size) % all] - height[(i + size) % all])));
  }
  return data;
}

/** 肌と革のキメ。細い溝と、不規則な毛穴 */
function skin(): Uint8Array<ArrayBuffer> {
  const random = dotnetRandom(1817), points = Array.from({ length: cells * cells }, () => [random(), random(), random()] as const);
  return relief(0.68, (x, y) => {
    const u = (x + 0.5) * cells / size, v = (y + 0.5) * cells / size;
    let nearest = 8, second = 8, depth = 0;
    for (let cy = floor(v) - 1; cy <= floor(v) + 1; cy++) {
      for (let cx = floor(u) - 1; cx <= floor(u) + 1; cx++) {
        const [px, py, pz] = points[(cy + cells) % cells * cells + (cx + cells) % cells], d = (cx + px - u) ** 2 + (cy + py - v) ** 2;
        if (d < nearest) { second = nearest; nearest = d; depth = pz; } else if (d < second) second = d;
      }
    }
    const groove = clamp(1 - 5 * (sqrt(second) - sqrt(nearest))), pore = clamp(1 - nearest * 17) * depth, grain = random() - 0.5;
    const h = grain * 0.18 - groove * 0.24 - pore * 0.72;
    return [h, 0.5 + (depth - 0.5) * 0.6 + grain * 0.32, 0.56 + h * 0.62];
  });
}

type Height = (u: number, v: number, grain: number, noise: Float32Array) => number;
const heights: Readonly<Record<Exclude<SurfacePattern, "skin" | "iris">, Height>> = {
  // V に沿う束に、太さの違う繊維を重ねる
  strands: (u, v, grain, noise) => {
    const p = u + 0.0026 * sin(tau * v + 1.1 * sin(tau * u * 5));
    return 0.58 * wave(noise, p, 128) + 0.26 * wave(noise, p, 32) + 0.23 * wave(noise, 2 * u - p + 0.003 * sin(tau * v), 256) + 0.06 * grain;
  },
  // 縦糸と横糸が交互に上を通る平織り
  weave: (u, v, grain) => {
    const a = u * 16 * tau, b = v * 16 * tau;
    return -0.34 * mix(cos(a * 2), cos(b * 2), 0.5 + 0.5 * sin(a) * sin(b)) + 0.16 * grain;
  },
  // メリヤス編み。隣り合う段が重なるように糸を伸ばし、手前にある方の山を拾う
  knit: (u, v, grain) => {
    const x = abs((u * 8) % 1 - 0.5), y = (v * 10) % 1;
    return (max(yarn(x, y), yarn(x, y < 0.5 ? y + 1 : y - 1)) - 0.55) * 0.84 + 0.21 * grain;
  },
  // 薄い経編み。隣り合う糸を半目ずらし、小さな透き間と糸の重なりを作る
  stocking: (u, v, grain) => {
    const course = v * 8 * tau, warp = u * 12 * tau + 0.32 * sin(course * 2), bend = 1.8 * cos(course);
    return (max(0, cos(warp + bend)) + max(0, -cos(warp - bend)) - 0.64) * 0.48 + grain * 0.12;
  },
  grain: (u, v, grain, noise) => grain * 0.76 + 0.25 * wave(noise, u + v, 128),
};

function yarn(u: number, v: number): number {
  const t = v - 0.5, across = (u - 0.25 - t * (0.3 - 0.13 * t * t)) * 6.5, cap = max(0, abs(t) - 0.44) * 3.6;
  const rest = 1 - across * across - cap * cap;
  return rest <= 0 ? 0 : sqrt(rest) * (0.9 + 0.1 * cos(6 * across + 3 * tau * t) - 0.3 * t * t);
}

/** 虹彩の放射状の筋。瞳孔と外周には描かない */
function iris(noise: Float32Array): Uint8Array<ArrayBuffer> {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const x = (2 * (i % size) + 1) / size - 1, y = (2 * floor(i / size) + 1) / size - 1, r = sqrt(x * x + y * y), angle = Math.atan2(y, x) / tau;
    const offset = r - (0.52 + 0.13 * wave(noise, angle, 32) + 0.06 * wave(noise, angle, 128));
    const split = abs(offset) * (0.012 + 0.034 * wave(noise, angle, 16));
    const fibre = wave(noise, angle + split, 256), body = wave(noise, angle - 0.7 * split, 64);
    const crests = max(0, 1 - abs(offset) * 13);
    const band = smooth((r - 0.28 - 0.12 * body) * 6) * smooth((0.92 + 0.18 * wave(noise, angle, 128) - r) * 5);
    data.fill(round(255 * clamp(0.5 + (0.58 * fibre + 0.4 * body + crests * (0.12 - 0.28 * body)) * band)), i * 4, i * 4 + 4);
  }
  return data;
}

/** 1の幅を count 個に区切った、つながる雑音。count は2のべき乗 */
function wave(noise: Float32Array, x: number, count: number): number {
  const t = x * count, left = floor(t);
  return mix(noise[left & count - 1], noise[left + 1 & count - 1], t - left);
}

/** .NET の System.Random(seed).NextDouble()。RevivR と同じ模様にするために使う */
export function dotnetRandom(seed: number): () => number {
  const big = 0x7fffffff, table = new Int32Array(56);
  let last = 161803398 - seed, next = 1;
  table[55] = last;
  for (let i = 1; i < 55; i++) {
    const at = 21 * i % 55;
    table[at] = next;
    next = last - next;
    if (next < 0) next += big;
    last = table[at];
  }
  for (let round = 0; round < 4; round++) {
    for (let i = 1; i < 56; i++) {
      table[i] -= table[1 + (i + 30) % 55];
      if (table[i] < 0) table[i] += big;
    }
  }
  let a = 0, b = 21;
  return () => {
    if (++a >= 56) a = 1;
    if (++b >= 56) b = 1;
    let value = table[a] - table[b];
    if (value === big) value--;
    if (value < 0) value += big;
    table[a] = value;
    return value / big;
  };
}
