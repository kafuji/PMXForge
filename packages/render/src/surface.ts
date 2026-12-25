import { faceRanges } from "@pmxforge/core";
import type { PmxMaterial, PmxModel } from "@pmxforge/core";
import type { SurfacePattern } from "./surface-pattern.ts";

/**
 * 材質タイプ（core/src/surface.ts）を、RevivR と同じ質感で描くための値。
 * 値は RevivR の RvrSurfacePreset.cs、測り方は PmxSurfaceDetail.cs・PmxModelBuilder.cs に合わせる。式は surface-shader.ts。
 * ここにないタイプは、タイプの指定がない材質として描く。
 */
export interface SurfaceLook {
  /** 滑らかさ。加算スフィアの明暗差で、range の幅だけ前後する */
  readonly smoothness: number;
  readonly range: number;
  /** 肌の散乱と、二重のつや */
  readonly skin: boolean;
  /** 透けていても、反射は薄めない */
  readonly glass: boolean;
  readonly pattern: SurfacePattern | null;
  /** 模様1枚の実際の大きさ（mm）と、縦の伸び */
  readonly tile: number;
  readonly stretch: number;
  /** 模様の凹凸と濃淡 */
  readonly bump: number;
  readonly contrast: number;
  /** 繊維に沿った反射の細長さ */
  readonly anisotropy: number;
  /** 髪の、色の付いた二つめの反射 */
  readonly hair: number;
  /** 斜めから見たときの濃さ */
  readonly edge: number;
  readonly metal: number;
  readonly specular: number;
  readonly ior: number;
  /** 上塗りのつや */
  readonly coat: number;
  readonly coatRoughness: number;
  /** 毛羽立ち */
  readonly fuzz: number;
  readonly fuzzRoughness: number;
}

const look = (smoothness: number, values: Partial<SurfaceLook> = {}): SurfaceLook => ({
  smoothness, range: 0.1, skin: false, glass: false, pattern: null, tile: 0, stretch: 1, bump: 0, contrast: 0, anisotropy: 0, hair: 0, edge: 0,
  metal: 0, specular: 1, ior: 1.5, coat: 0, coatRoughness: 0.15, fuzz: 0, fuzzRoughness: 0.5, ...values,
});
const looks: Readonly<Record<string, SurfaceLook>> = {
  "skin": look(0.502, { pattern: "skin", tile: 40, ior: 1.4, range: 0.18, skin: true }),
  "skin/mucous": look(0.59, { ior: 1.36, coat: 0.72, coatRoughness: 0.22, skin: true }),
  "skin/lips": look(0.55, { pattern: "skin", tile: 24, ior: 1.39, coat: 0.42, coatRoughness: 0.28, skin: true }),
  "eye": look(0.42, { ior: 1.34, coat: 0.42, coatRoughness: 0.24, range: 0.05 }),
  "eye/iris": look(0.48, { pattern: "iris", ior: 1.34, coat: 0.68, coatRoughness: 0.2, range: 0.05 }),
  "eye/white": look(0.36, { ior: 1.35, coat: 0.22, coatRoughness: 0.32, range: 0.04 }),
  "hair": look(0.55, { pattern: "strands", tile: 24, bump: 0.14, contrast: 0.18, stretch: 6, anisotropy: 0.79, hair: 1, specular: 0.8, fuzz: 0.065 }),
  "hair/matte": look(0.38, { pattern: "strands", tile: 24, bump: 0.12, contrast: 0.15, stretch: 6, anisotropy: 0.68, hair: 0.44, specular: 0.6, fuzz: 0.09 }),
  "cloth": look(0.24, { pattern: "weave", tile: 22, bump: 0.24, contrast: 0.35, specular: 0.4, fuzz: 0.18, fuzzRoughness: 0.68 }),
  "cloth/satin": look(0.57, { pattern: "weave", tile: 12, bump: 0.095, contrast: 0.15, stretch: 2.4, anisotropy: 0.84, specular: 1.2, fuzz: 0.12 }),
  "cloth/velvet": look(0.15, { pattern: "grain", tile: 18, bump: 0.2, contrast: 0.29, edge: 0.25, specular: 0.18, fuzz: 0.46, fuzzRoughness: 0.42 }),
  "cloth/knit": look(0.18, { pattern: "knit", tile: 40, bump: 0.54, contrast: 0.72, specular: 0.38, fuzz: 0.22, fuzzRoughness: 0.76 }),
  "cloth/stocking": look(0.5, { pattern: "stocking", tile: 7, bump: 0.19, contrast: 0.6, anisotropy: 0.72, edge: 0.76, specular: 1.02, fuzz: 0.06 }),
  "leather": look(0.43, { pattern: "skin", tile: 103, bump: 0.36, contrast: 0.28, coat: 0.16, coatRoughness: 0.43 }),
  "leather/patent": look(0.56, { pattern: "skin", tile: 84, bump: 0.1, contrast: 0.11, coat: 0.86, coatRoughness: 0.19 }),
  "metal": look(0.59, { pattern: "grain", tile: 30, bump: 0.066, contrast: 0.06, metal: 0.82 }),
  "metal/polished": look(0.81, { metal: 0.95, range: 0.06 }),
  "metal/brushed": look(0.52, { pattern: "strands", tile: 16, bump: 0.2, contrast: 0.18, stretch: 3, anisotropy: 0.86, metal: 0.86 }),
  "plastic": look(0.52, { pattern: "grain", tile: 28, bump: 0.05, contrast: 0.04 }),
  "plastic/matte": look(0.27, { pattern: "grain", tile: 33, bump: 0.16, contrast: 0.09, specular: 0.76 }),
  "plastic/gloss": look(0.61, { coat: 0.53, coatRoughness: 0.23 }),
  "rubber": look(0.21, { pattern: "grain", tile: 42, bump: 0.21, contrast: 0.15, specular: 0.46, edge: 0.17 }),
  "rubber/gloss": look(0.56, { pattern: "grain", tile: 32, bump: 0.08, contrast: 0.055, coat: 0.42, coatRoughness: 0.3 }),
  "glass": look(0.81, { ior: 1.46, glass: true, range: 0.07 }),
  "glass/frosted": look(0.38, { pattern: "grain", tile: 20, bump: 0.24, contrast: 0.1, ior: 1.46, glass: true }),
  "ceramic": look(0.37, { ior: 1.46, coat: 0.46, coatRoughness: 0.32 }),
};
/** 背後に光として足す材質か */
export const isAdditive = ({ blend }: Pick<PmxMaterial, "blend">): boolean => blend === "additive";
/**
 * 光らせる色。リニアの色で、材質の色に掛けて足す。
 * メタ情報の指定がなければ、反射強度が 100 を超える材質を光らせる（AutoLuminous の約束。値は RevivR の PmxAutoLuminous.cs）
 */
export function emissionOf(m: Pick<PmxMaterial, "emission" | "emissionColor" | "emissionIntensity" | "specular" | "specularPower">): readonly number[] {
  if (m.emission) return m.emissionColor.map((v) => v * m.emissionIntensity);
  if (!(m.specularPower > 100.01)) return [0, 0, 0];
  const strength = Math.min(4, Math.max(0.2, (m.specularPower - 100) * 0.25)), colored = m.specular.some((v) => v > 0.001);
  return m.specular.map((v) => (!colored ? 1 : v > 0 ? v : 0) * strength);
}
type Hint = Pick<PmxMaterial, "surface" | "surfaceStrength" | "blend">;
/** 強さが 0 か、加算の材質なら、タイプの指定がないのと同じに描く */
export const surfaceLook = ({ surface, surfaceStrength, blend }: Hint): SurfaceLook | null => (surfaceStrength > 0 && !isAdditive({ blend }) && Object.hasOwn(looks, surface) ? looks[surface] : null);

/** contrast は加算スフィアの明暗差。加算スフィアがなければ null で、タイプごとの初期値にする */
export function surfaceRoughness({ smoothness, range }: SurfaceLook, contrast: number | null): number {
  const strength = contrast === null ? 0.4 : clamp((contrast - 0.005) / 0.045);
  return 1 - clamp(smoothness + (strength - 0.4) * range);
}
const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** 材質1つ分の値。uniform vec4 look[7] の並び */
export const SurfaceSlot = {
  Kind: 0, Roughness: 1, Metal: 2, Specular: 3, Ior: 4, Coat: 5, CoatRoughness: 6, Glass: 7,
  Fuzz: 8, FuzzRoughness: 9, Anisotropy: 10, Hair: 11, Tiling: 12, Bump: 14, Contrast: 15, Edge: 16, Strength: 17, Iris: 20,
  Length: 28,
} as const;

type Faces = Pick<PmxModel, "vertices" | "indices">;

/** 粗さのほかの値を入れる。粗さは、スフィアの画像が届いてから決まる。UVが使えなければ、模様と、向きのある反射を省く */
export function fillSurface(out: Float32Array, value: SurfaceLook | null, strength: number, model: Faces, start: number, end: number): void {
  const S = SurfaceSlot, roughness = out[S.Roughness];
  out.fill(0);
  out[S.Roughness] = roughness;
  if (!value) return;
  out[S.Kind] = value.skin ? 1 : 2;
  out[S.Strength] = strength;
  // 反射や肌の散乱など、残りの強さは式の側で掛ける
  out[S.Metal] = value.metal * Math.min(1, strength);
  out[S.Specular] = value.specular;
  out[S.Ior] = value.ior;
  out[S.Coat] = value.coat;
  out[S.CoatRoughness] = value.coatRoughness;
  out[S.Glass] = value.glass ? 1 : 0;
  out[S.Fuzz] = value.fuzz;
  out[S.FuzzRoughness] = value.fuzzRoughness;
  out[S.Bump] = value.bump * strength;
  out[S.Contrast] = value.contrast * strength;
  out[S.Edge] = Math.min(1, value.edge * strength);
  if (value.pattern === "iris") out.set(irisFrames(model, start, end) ?? [], S.Iris);
  else if (value.pattern) {
    const tiles = metresPerUv(model, start, end) / value.tile * 1000;
    if (!(tiles > 0 && Number.isFinite(tiles))) return;
    out.set([tiles, tiles / value.stretch], S.Tiling);
    out[S.Anisotropy] = value.anisotropy;
    out[S.Hair] = value.hair;
  }
}

const metresPerUnit = 0.08;
/** UVの1あたりの実寸（m）。UVの面積で重みを付けて、細い三角形の極端な伸びの影響を抑える。UVが潰れていれば 0 */
export function metresPerUv({ vertices, indices }: Faces, start: number, end: number): number {
  const { positions: p, count } = vertices;
  let length = 0, total = 0;
  for (let i = start; i + 2 < end; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    if (a >= count || b >= count || c >= count) continue;
    const area = uvArea(vertices.uvs, a, b, c);
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
    const world = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) * metresPerUnit ** 2;
    if (!(area > 0 && world > 0 && Number.isFinite(area + world))) continue;
    length += Math.sqrt(world * area);
    total += area;
  }
  return total ? length / total : 0;
}
const uvArea = (uvs: Float32Array, a: number, b: number, c: number) =>
  Math.abs((uvs[b * 2] - uvs[a * 2]) * (uvs[c * 2 + 1] - uvs[a * 2 + 1]) - (uvs[b * 2 + 1] - uvs[a * 2 + 1]) * (uvs[c * 2] - uvs[a * 2]));

interface Island { minU: number; minV: number; maxU: number; maxV: number; area: number }

/** 頂点を共有する三角形を、UVの島としてまとめる。islands の番号は、島の代表の頂点 */
function collectIslands({ vertices, indices }: Faces, start: number, end: number): { islands: Map<number, Island>; root(v: number): number } {
  const { count, uvs } = vertices, parents = new Map<number, number>(), islands = new Map<number, Island>();
  const root = (v: number) => {
    let at = v, up = parents.get(at) ?? at;
    while (up !== at) {
      const next = parents.get(up) ?? up;
      parents.set(at, next);
      at = up;
      up = next;
    }
    return at;
  };
  const each = (visit: (a: number, b: number, c: number) => void) => {
    for (let i = start; i + 2 < end; i += 3) if (indices[i] < count && indices[i + 1] < count && indices[i + 2] < count) visit(indices[i], indices[i + 1], indices[i + 2]);
  };
  each((a, b, c) => { const top = root(a); parents.set(root(b), top); parents.set(root(c), top); });
  each((a, b, c) => {
    const area = uvArea(uvs, a, b, c);
    if (!(area > 1e-10 && Number.isFinite(area))) return;
    const top = root(a);
    let island = islands.get(top);
    if (!island) islands.set(top, island = { minU: Infinity, minV: Infinity, maxU: -Infinity, maxV: -Infinity, area: 0 });
    for (const v of [a, b, c]) {
      island.minU = Math.min(island.minU, uvs[v * 2]);
      island.maxU = Math.max(island.maxU, uvs[v * 2]);
      island.minV = Math.min(island.minV, uvs[v * 2 + 1]);
      island.maxV = Math.max(island.maxV, uvs[v * 2 + 1]);
    }
    island.area += area;
  });
  return { islands, root };
}

/** 虹彩のUVの範囲を2つまで。[中心U, 中心V, 幅の逆数の2倍, 高さの逆数の2倍] が2組。Vは上向き */
export function irisFrames(model: Faces, start: number, end: number): number[] | null {
  const [first, second] = [...collectIslands(model, start, end).islands.values()].sort((a, b) => b.area - a.area);
  if (!first) return null;
  const frame = (i: Island) => [(i.minU + i.maxU) / 2, 1 - (i.minV + i.maxV) / 2, 2 / (i.maxU - i.minU), 2 / (i.maxV - i.minV)];
  return [...frame(first), ...frame(second && second.area >= first.area * 0.5 ? second : first)];
}

export interface SurfaceFlow {
  /** 接線（UVのUの向き）と、Vの向きの符号。4つずつ */
  readonly tangents: Float32Array;
  /** 毛束の向き。負なら横向き。0に近いほど、UVの継ぎ目として細い筋をなじませる。髪のほかは 1 */
  readonly flow: Float32Array;
}

/** 模様と、向きのある反射に使う、頂点ごとの向き。使う材質がなければ null */
export function surfaceFlow(model: Pick<PmxModel, "vertices" | "indices" | "materials">): SurfaceFlow | null {
  const { vertices, indices } = model, { count, positions: p, normals, uvs } = vertices;
  const ranges = faceRanges(model as PmxModel).map(([start, end], i) => ({ start, end, look: surfaceLook(model.materials[i]) })).filter((r) => r.look?.pattern);
  if (!ranges.length) return null;

  const used = new Uint8Array(count);
  for (const { start, end } of ranges) for (let i = start; i < end; i++) if (indices[i] < count) used[indices[i]] = 1;
  // 材質の境で頂点を共有する面も、向きに含める
  const along = new Float32Array(count * 3), across = new Float32Array(count * 3);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    if (a >= count || b >= count || c >= count || !(used[a] || used[b] || used[c])) continue;
    const s1 = uvs[b * 2] - uvs[a * 2], s2 = uvs[c * 2] - uvs[a * 2], t1 = uvs[a * 2 + 1] - uvs[b * 2 + 1], t2 = uvs[a * 2 + 1] - uvs[c * 2 + 1];
    const area = s1 * t2 - s2 * t1;
    if (!(Math.abs(area) >= 1e-8)) continue;
    for (let k = 0; k < 3; k++) {
      const d1 = p[b * 3 + k] - p[a * 3 + k], d2 = p[c * 3 + k] - p[a * 3 + k];
      const s = (t2 * d1 - t1 * d2) / area, t = (s1 * d2 - s2 * d1) / area;
      for (const v of [a, b, c]) { along[v * 3 + k] += s; across[v * 3 + k] += t; }
    }
  }
  const tangents = new Float32Array(count * 4), flow = new Float32Array(count).fill(1);
  for (let v = 0; v < count; v++) {
    if (!used[v]) continue;
    const n = normalOf(normals, v), side: Vector = [along[v * 3], along[v * 3 + 1], along[v * 3 + 2]], d = dot(side, n);
    let t = unit([side[0] - n[0] * d, side[1] - n[1] * d, side[2] - n[2] * d]);
    if (!t) t = Math.abs(n[1]) < 0.99 ? unit([n[2], 0, -n[0]])! : [1, 0, 0];
    tangents.set([...t, dot(cross(n, t), [across[v * 3], across[v * 3 + 1], across[v * 3 + 2]]) < 0 ? -1 : 1], v * 4);
  }
  alignHair(model, ranges, tangents, flow);
  return { tangents, flow };
}

/** 横長の島の毛束は、Uに沿わせる。UVの継ぎ目では両側の向きを揃えて、つやを途切れさせない */
function alignHair(model: Faces, ranges: readonly { start: number; end: number; look: SurfaceLook | null }[], tangents: Float32Array, flow: Float32Array): void {
  const { vertices: { count, positions: p, normals }, indices } = model;
  const hair = new Set<number>();
  for (const { start, end, look } of ranges) {
    if (!look!.hair) continue;
    const { islands, root } = collectIslands(model, start, end);
    for (let i = start; i < end; i++) {
      const v = indices[i];
      if (v >= count) continue;
      const island = islands.get(root(v));
      if (!island) continue;
      hair.add(v);
      flow[v] = island.maxU - island.minU > 1.5 * (island.maxV - island.minV) ? -1 : 1;
    }
  }
  // ほかの模様と共有する頂点では、元の向きを崩さない
  for (const { start, end, look } of ranges) if (!look!.hair) for (let i = start; i < end; i++) hair.delete(indices[i]);

  const seams = new Map<string, { axis: Vector; members: number[] }>();
  for (const v of hair) {
    const n = normalOf(normals, v), t: Vector = [tangents[v * 4], tangents[v * 4 + 1], tangents[v * 4 + 2]], sign = tangents[v * 4 + 3];
    const axis = flow[v] < 0 ? scale(cross(n, t), -sign) : t;
    const key = [p[v * 3], p[v * 3 + 1], p[v * 3 + 2], normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]].join();
    const seam = seams.get(key);
    if (!seam) { seams.set(key, { axis, members: [v] }); continue; }
    const same = dot(seam.axis, axis) < 0 ? -1 : 1;
    seam.axis = [seam.axis[0] + axis[0] * same, seam.axis[1] + axis[1] * same, seam.axis[2] + axis[2] * same];
    seam.members.push(v);
  }
  for (const { axis: sum, members } of seams.values()) {
    const shared = members.length > 1 ? unit(sum) : null;
    if (!shared) continue;
    for (const v of members) {
      const n = normalOf(normals, v), axis = flow[v] < 0 ? scale(cross(n, shared), tangents[v * 4 + 3]) : shared;
      const same = dot(axis, [tangents[v * 4], tangents[v * 4 + 1], tangents[v * 4 + 2]]) < 0 ? -1 : 1;
      tangents.set(scale(axis, same), v * 4);
      flow[v] *= 0.025;
    }
  }
}

type Vector = [number, number, number];
const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vector, b: Vector): Vector => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scale = (a: Vector, s: number): Vector => [a[0] * s, a[1] * s, a[2] * s];
function unit(a: Vector): Vector | null {
  const size = Math.hypot(...a);
  return size > 1e-6 && Number.isFinite(size) ? scale(a, 1 / size) : null;
}
const normalOf = (normals: Float32Array, v: number): Vector => unit([normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]]) ?? [0, 1, 0];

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

