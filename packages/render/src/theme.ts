import { BoneFlag } from "@pmxforge/core";
import type { PmxModel } from "@pmxforge/core";

export type ThemeName = "dark" | "light";
export type Rgb = readonly [number, number, number];

export function rgb(hex: number): Rgb {
  return [(hex >> 16 & 255) / 255, (hex >> 8 & 255) / 255, (hex & 255) / 255];
}

/** 色分けに使うボーンの種類。いくつも当てはまるときは、ik、physics、inherit の順で決める */
export type BoneKind = "plain" | "ik" | "physics" | "inherit";
/** physics は、物理演算の剛体に動かされるボーン */
export function boneKinds({ bones, rigidBodies }: Pick<PmxModel, "bones" | "rigidBodies">): BoneKind[] {
  const driven = new Set(rigidBodies.filter((b) => b.mode !== 0).map((b) => b.bone));
  return bones.map(({ flags }, i) => (flags & BoneFlag.Ik ? "ik" : driven.has(i) ? "physics" : flags & (BoneFlag.InheritRotation | BoneFlag.InheritTranslation) ? "inherit" : "plain"));
}

export interface Theme {
  readonly top: Rgb;
  readonly bottom: Rgb;
  readonly grid: Rgb;
  readonly gridAlpha: number;
  readonly wire: Rgb;
  readonly wireAlpha: number;
  /** 透過の表示で、材質の色に混ぜる色。背景から浮き立たせる */
  readonly ghost: Rgb;
  readonly normal: Rgb;
  readonly bone: Readonly<Record<BoneKind, Rgb>>;
  readonly joint: Rgb;
  readonly selected: Rgb;
  /** ミラー編集で一緒に変わるもの */
  readonly mirrored: Rgb;
  /** 利用者が指した所の印。明るい服にも暗い服にも埋もれない色にする */
  readonly mark: Rgb;
  /** 線や丸の縁取り */
  readonly halo: Rgb;
}

export const themes: Record<ThemeName, Theme> = {
  dark: {
    top: rgb(0x404040), bottom: rgb(0x363636), grid: rgb(0xa0a0a0), gridAlpha: 0.22,
    wire: rgb(0x8fd0ff), wireAlpha: 0.32, ghost: rgb(0xb4b4b4), normal: rgb(0x5fe0c8),
    bone: { plain: rgb(0x6aa8ff), ik: rgb(0xf2cf4a), physics: rgb(0x55d69e), inherit: rgb(0xb592ff) },
    joint: rgb(0xffd166), selected: rgb(0xff7a2f), mirrored: rgb(0xff78c4), mark: rgb(0x8b3dff), halo: rgb(0x161616),
  },
  light: {
    top: rgb(0xc9c9c9), bottom: rgb(0xb9b9b9), grid: rgb(0x5a5a5a), gridAlpha: 0.24,
    wire: rgb(0x1f5fa8), wireAlpha: 0.3, ghost: rgb(0x202428), normal: rgb(0x00917a),
    bone: { plain: rgb(0x2f74dd), ik: rgb(0xc99700), physics: rgb(0x169a62), inherit: rgb(0x8150dc) },
    joint: rgb(0xc77f00), selected: rgb(0xf25c05), mirrored: rgb(0xc8288a), mark: rgb(0x7a2cf0), halo: rgb(0xffffff),
  },
};

/** 背景の色に合わせた配色。縁取りのない格子や線が埋もれないように、背景の明るさに合う側の色に替える。ボーンは縁取りがあり、一覧と同じ色にするので替えない */
export function sceneTheme(name: ThemeName, background: Rgb | null): Theme {
  if (!background) return themes[name];
  const { grid, gridAlpha, wire, wireAlpha, ghost, normal, joint } = themes[isLight(background) ? "light" : "dark"];
  return { ...themes[name], top: background, bottom: background, grid, gridAlpha, wire, wireAlpha, ghost, normal, joint };
}
/** 上に暗い文字や線を置くほうが読みやすい、明るい色か */
export const isLight = ([r, g, b]: Rgb): boolean => r * 0.299 + g * 0.587 + b * 0.114 > 0.5;

/** 剛体のグループ 0〜15 の色。PMX Editor と同じ */
export const groupColors: readonly Rgb[] = [
  0xffd47f, 0xd4ff7f, 0x7fff7f, 0x7fffd4, 0x7fd4ff, 0x7f7fff, 0xd47fff, 0xff5400,
  0xffff00, 0x00ff55, 0x00ffff, 0x0055ff, 0x5400ff, 0xff00ff, 0xff0054, 0x7f7f00,
].map(rgb);
/** 剛体の動き方（ボーン追従・物理演算・位置合わせ）の色。PMX Editor と同じ */
export const bodyModeColors: readonly Rgb[] = [0xc8ff96, 0xffc896, 0xffff96].map(rgb);
