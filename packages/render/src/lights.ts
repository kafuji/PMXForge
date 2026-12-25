/** 3Dビューの光。画面だけの設定で、PMXには保存しない。向きと距離はモデルの中心と大きさから測るので、どの大きさのモデルにも同じ光が当たる。 */
import type { Vec3 } from "@pmxforge/core";
import type { Caster } from "./shadows.ts";
import type { ShadingModel } from "./types.ts";

export interface Light {
  /** sun は平行光、point は点光源 */
  readonly kind: "sun" | "point";
  readonly on: boolean;
  /** 光のある向き（度）。yaw は正面が0で、モデルの左へ回ると増える。pitch は上が正 */
  readonly yaw: number;
  readonly pitch: number;
  /** 画面と同じ sRGB の色 */
  readonly color: Vec3;
  /** 1 で標準の明るさ。点光源では、モデルの中心での明るさ */
  readonly brightness: number;
  /** 点光源の、モデルの中心からの距離と、光が届く距離。モデルの大きさ（中心から隅まで）を 1 とする */
  readonly distance: number;
  readonly reach: number;
}
export interface Lighting {
  /** 1〜4灯。MMD の式では、初めの1灯だけが効く */
  readonly lights: readonly Light[];
  /** 周りからの光と映り込み。MMD の式にはない */
  readonly sky: { readonly color: Vec3; readonly brightness: number };
}
export interface LightPreset { readonly name: string; readonly lighting: Lighting }

export const maxLights = 4;
const white: Vec3 = [1, 1, 1];
export const newLight = (values: Partial<Light> = {}): Light => ({ kind: "sun", on: true, yaw: 45, pitch: 54.7356, color: white, brightness: 1, distance: 1.5, reach: 6, ...values });
const lighting = (lights: readonly Partial<Light>[], sky = 1, color = white): Lighting => ({ lights: lights.map(newLight), sky: { color, brightness: sky } });
const point = (yaw: number, pitch: number, brightness: number, color = white): Partial<Light> => ({ kind: "point", yaw, pitch, brightness, color });

/**
 * 標準は、MMD を開いたときの光。複数の灯りは RevivR の式でだけ、すべて効く。
 * RevivR の式では、後ろからの光も面全体を明るくするので、灯りの明るさの合計を 1 前後にして、影の形が見えるようにする。
 */
export const lightPresets: readonly LightPreset[] = [
  { name: "標準", lighting: lighting([{}]) },
  { name: "明るい", lighting: lighting([{ brightness: 3 }], 2) },
  { name: "暗い", lighting: lighting([{ brightness: 0.08, color: [0.85, 0.9, 1] }], 0.3) },
  { name: "夕方", lighting: lighting([{ yaw: 70, pitch: 14, color: [1, 0.72, 0.48], brightness: 1.3 }], 0.7, [0.86, 0.8, 1]) },
  { name: "横から", lighting: lighting([{ yaw: 90, pitch: 10 }]) },
  { name: "逆光", lighting: lighting([{ yaw: 160, pitch: 30, brightness: 1.2 }]) },
  { name: "下から", lighting: lighting([{ yaw: 15, pitch: -60 }]) },
  { name: "三点照明", lighting: lighting([point(40, 35, 0.6), point(-50, 10, 0.15, [0.85, 0.92, 1]), point(165, 40, 0.35)], 0.6) },
  { name: "両側から", lighting: lighting([point(80, 15, 0.45), point(-80, 15, 0.45)], 0.3) },
  { name: "リム強め", lighting: lighting([point(20, 30, 0.12), point(150, 25, 0.5), point(-150, 25, 0.5)], 0.3) },
  { name: "ステージ", lighting: lighting([point(15, 50, 0.3), point(75, 10, 0.4, [1, 0.35, 0.75]), point(-75, 10, 0.4, [0.35, 0.75, 1]), point(180, 45, 0.2)], 0.4, [0.75, 0.7, 1]) },
];
export const standardLighting = lightPresets[0].lighting;

/** モデルの中心から見た、光のある向き（PMXの座標系） */
export function lightVector({ yaw, pitch }: Pick<Light, "yaw" | "pitch">): Vec3 {
  const a = yaw * Math.PI / 180, b = pitch * Math.PI / 180;
  return [Math.sin(a) * Math.cos(b), Math.sin(b), -Math.cos(a) * Math.cos(b)];
}
/** 向きを角度に直す。真上と真下では、yaw を決められないので前の値を使う */
export function lightAngles([x, y, z]: Vec3, before = 0): { yaw: number; pitch: number } {
  const round = (v: number) => Math.round(v * 10) / 10 + 0, flat = Math.hypot(x, z);
  return { yaw: round(flat < 1e-6 ? before : Math.atan2(x, -z) * 180 / Math.PI), pitch: round(Math.atan2(y, flat) * 180 / Math.PI) };
}
/** -180〜180度に直す */
export const wrapAngle = (degrees: number): number => { const v = ((degrees + 180) % 360 + 360) % 360 - 180; return Math.round(v * 10) / 10; };
export const turned = (value: Lighting, degrees: number): Lighting => (degrees === 0 ? value : { ...value, lights: value.lights.map((l) => ({ ...l, yaw: wrapAngle(l.yaw + degrees) })) });

/** 点光源の弱まり方。距離の2乗に反比例し、届く距離で 0 になる（URP と同じ） */
export function falloff(distance: number, reach: number): number {
  const near = Math.max(0, 1 - (distance / reach) ** 4);
  return near * near / Math.max(distance * distance, 1e-6);
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
/** シェーダーに渡す値。place は xyz が位置（平行光なら向き）で w が点光源か。tint は rgb がリニアの明るさで w が届く距離の2乗の逆数 */
export interface LightValues {
  readonly count: number;
  readonly place: Float32Array<ArrayBuffer>;
  readonly tint: Float32Array<ArrayBuffer>;
  readonly sky: Vec3;
  /** MMD の式の、光の進む向きと色 */
  readonly mmdDirection: Vec3;
  readonly mmdColor: Vec3;
}
export function lightValues({ lights, sky }: Lighting, center: Vec3, size: number): LightValues {
  const place = new Float32Array(maxLights * 4), tint = new Float32Array(maxLights * 4), lit = lights.filter((l) => l.on).slice(0, maxLights);
  lit.forEach((light, i) => {
    const at = lightVector(light), far = light.distance * size, reach = Math.max(light.reach, light.distance * 1.2) * size;
    const point = light.kind === "point", gain = light.brightness / (point ? falloff(far, reach) : 1);
    place.set(point ? [at[0] * far + center[0], at[1] * far + center[1], at[2] * far + center[2], 1] : [...at, 0], i * 4);
    tint.set([...light.color.map((c) => toLinear(c) * gain), point ? 1 / (reach * reach) : 0], i * 4);
  });
  const main = lights[0], [x, y, z] = lightVector(main);
  // MMD の光の色は画面の値のまま掛けるので、明るさを画面の値に直す。1 より明るくはできない
  const level = main.on ? main.brightness ** (1 / 2.2) * 154 / 255 : 0;
  return {
    count: lit.length, place, tint, sky: sky.color.map((c) => toLinear(c) * sky.brightness) as unknown as Vec3,
    mmdDirection: [-x, -y, -z], mmdColor: main.color.map((c) => Math.min(1, c * level)) as unknown as Vec3,
  };
}

/** 影を落とす灯り。lightValues の灯りと同じ順に並ぶ。MMD の式では、初めの1灯を平行光とみなす */
export function shadowCasters({ lights }: Lighting, model: ShadingModel, center: Vec3, size: number): Caster[] {
  return (model === "mmd" ? lights.slice(0, 1).map((l) => ({ ...l, kind: "sun" as const })) : lights).filter((l) => l.on).slice(0, maxLights).map((light) => {
    const at = lightVector(light), far = light.distance * size;
    return { kind: light.kind, at: light.kind === "sun" ? at : [at[0] * far + center[0], at[1] * far + center[1], at[2] * far + center[2]] };
  });
}

/** 保存してあった光を確かめる。壊れていれば null */
export function readLighting(value: unknown): Lighting | null {
  const v = value as Lighting | null, inside = (n: unknown, min: number, max: number) => typeof n === "number" && n >= min && n <= max;
  const color = (c: unknown) => Array.isArray(c) && c.length === 3 && c.every((n) => inside(n, 0, 1));
  const light = (l: Light | null) => !!l && (l.kind === "sun" || l.kind === "point") && typeof l.on === "boolean" && inside(l.yaw, -180, 180) && inside(l.pitch, -90, 90)
    && color(l.color) && inside(l.brightness, 0, 100) && inside(l.distance, 0.01, 1000) && inside(l.reach, 0.01, 1000);
  return v && Array.isArray(v.lights) && v.lights.length > 0 && v.lights.length <= maxLights && v.lights.every(light) && !!v.sky && color(v.sky.color) && inside(v.sky.brightness, 0, 100) ? v : null;
}

/** 画面での位置（右と上。灯りが回る球の半径が 1）を、右・上・手前の成分の向きに直す。球の外まで動かすと、縁を回って反対側へ入る */
export function onSphere(x: number, y: number, front: boolean): Vec3 {
  const out = Math.hypot(x, y), r = out > 1 ? Math.max(0, 2 - out) : out, k = out > 1e-9 ? r / out : 0, z = Math.sqrt(Math.max(0, 1 - r * r));
  return [x * k, y * k, front === out <= 1 ? z : -z];
}
