import * as THREE from "three";
import type { PmxModel } from "@pmxforge/core";

/**
 * 材質タイプ（core/src/surface.ts）を、RevivR の質感に近づけて描くための値。
 * 式と定数は RevivR の VRToonSkin.hlsl・VRToonSurfacePbr.hlsl・PmxSkinDetail.cs に合わせる。
 * ここにないタイプは、これまでどおり MMD の材質として描く。足すときは、この表と shaders.ts の surface() に足す。
 */
export interface SurfaceLook {
  /** シェーダーでの種類。0 は指定なし */
  readonly code: number;
  /** 滑らかさ。加算スフィアの明暗差が小さいときと、大きいとき */
  readonly smoothness: readonly [number, number];
  /** 細部の模様1枚の、実際の大きさ（m） */
  readonly tile: number;
}
const looks: Readonly<Record<string, SurfaceLook>> = {
  skin: { code: 1, smoothness: [0.43, 0.61], tile: 0.04 },
};
export const surfaceLook = (surface: string): SurfaceLook | null => (Object.hasOwn(looks, surface) ? looks[surface] : null);

/** contrast は加算スフィアの明暗差。加算スフィアがなければ null で、中間のつやにする */
export function surfaceRoughness({ smoothness: [low, high] }: SurfaceLook, contrast: number | null): number {
  const strength = contrast === null ? 0.4 : Math.min(1, Math.max(0, (contrast - 0.005) / 0.045));
  return 1 - (low + (high - low) * strength);
}

const metresPerUnit = 0.08;
/** 模様をUVの1あたり何回繰り返すか。面の実寸とUVの面積から決める。UVが潰れていれば 0 */
export function surfaceTiling({ tile }: SurfaceLook, { vertices, indices }: Pick<PmxModel, "vertices" | "indices">, start: number, end: number): number {
  const { positions: p, uvs, count } = vertices;
  let length = 0, total = 0;
  for (let i = start; i + 2 < end; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    if (a >= count || b >= count || c >= count) continue;
    const area = Math.abs((uvs[b * 2] - uvs[a * 2]) * (uvs[c * 2 + 1] - uvs[a * 2 + 1]) - (uvs[b * 2 + 1] - uvs[a * 2 + 1]) * (uvs[c * 2] - uvs[a * 2]));
    const [ux, uy, uz, vx, vy, vz] = [b, c].flatMap((k) => [0, 1, 2].map((n) => p[k * 3 + n] - p[a * 3 + n]));
    const world = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) * metresPerUnit ** 2;
    if (!(area > 0 && world > 0 && Number.isFinite(area + world))) continue;
    length += Math.sqrt(world * area);
    total += area;
  }
  return total ? length / total / tile : 0;
}

/** スフィア画像の円の中の、明るさのばらつき（標準偏差、0〜1） */
export function sphereContrast(image: ImageBitmap): number {
  const width = Math.min(64, image.width), height = Math.min(64, image.height);
  const context = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true })!;
  context.imageSmoothingEnabled = false;
  context.drawImage(image, 0, 0, width, height);
  return discContrast(context.getImageData(0, 0, width, height).data, width, height);
}
export function discContrast(data: ArrayLike<number>, width: number, height: number): number {
  let sum = 0, squares = 0, count = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (((x + 0.5) / width - 0.5) ** 2 + ((y + 0.5) / height - 0.5) ** 2 > 0.45 ** 2) continue;
      const i = (y * width + x) * 4;
      const luma = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) * data[i + 3] / 255 ** 2;
      sum += luma;
      squares += luma * luma;
      count++;
    }
  }
  return count ? Math.sqrt(Math.max(0, squares / count - (sum / count) ** 2)) : 0;
}

/** 肌のキメ。溝と毛穴の高さから、RG に傾き、B に粗さのむら、A に陰影を入れる。端はつながる */
export function createSkinDetail(): THREE.DataTexture {
  const size = 256, cells = 48, wrap = (v: number, n: number) => (v + n) % n;
  let seed = 1817;
  const random = () => { // mulberry32。いつも同じ模様にする
    seed = seed + 0x6d2b79f5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 2 ** 32;
  };
  const points = Array.from({ length: cells * cells }, () => [random(), random(), random()] as const);
  const height = new Float32Array(size * size), data = new Uint8Array(size * size * 4);
  const byte = (v: number) => Math.round(255 * Math.min(1, Math.max(0, v)));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) * cells / size, v = (y + 0.5) * cells / size;
      let nearest = 8, second = 8, depth = 0;
      for (let cy = Math.floor(v) - 1; cy <= Math.floor(v) + 1; cy++) {
        for (let cx = Math.floor(u) - 1; cx <= Math.floor(u) + 1; cx++) {
          const [px, py, pz] = points[wrap(cy, cells) * cells + wrap(cx, cells)], d = (cx + px - u) ** 2 + (cy + py - v) ** 2;
          if (d < nearest) { second = nearest; nearest = d; depth = pz; } else if (d < second) second = d;
        }
      }
      const groove = Math.max(0, 1 - 5 * (Math.sqrt(second) - Math.sqrt(nearest))), pore = Math.max(0, 1 - nearest * 17) * depth, grain = random() - 0.5;
      const i = y * size + x;
      height[i] = grain * 0.18 - groove * 0.24 - pore * 0.72;
      data[i * 4 + 2] = byte(0.5 + (depth - 0.5) * 0.6 + grain * 0.32);
      data[i * 4 + 3] = byte(0.56 + height[i] * 0.62);
    }
  }
  const at = (x: number, y: number) => height[wrap(y, size) * size + wrap(x, size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      data[i] = byte(0.5 + 0.68 * (at(x - 1, y) - at(x + 1, y)));
      data[i + 1] = byte(0.5 + 0.68 * (at(x, y - 1) - at(x, y + 1)));
    }
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 2;
  texture.needsUpdate = true;
  return texture;
}
