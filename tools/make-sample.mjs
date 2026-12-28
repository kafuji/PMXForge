/**
 * サンプルモデル（samples/teruteru）を作る。形もテクスチャもすべて計算で描くので、ほかの人のデータは含まない。
 * 使い方: node tools/make-sample.mjs
 * 座標は PMX のまま（左手系、Y が上、正面は -Z、モデルの左が +X）。
 */
import { BoneFlag } from "../packages/core/src/index.ts";
import {
  PI, abs, add, along, ball, body, bone, boneOf, clamp, cos, exp, faceOn, frame, grid, groups, hypot, max, min, mix, mixAll, nothing, only, png, rgb, ring, sides, sin, skirt, smooth, solidOf, sqrt, strand, vertexMorph,
  save,
} from "./sample-kit.mjs";

// ---- ボーン ----

const neck = 5.9, waist = 3.7;
bone("全ての親", "Root", [0, 0, 0], null, { flags: BoneFlag.Movable, tail: "センター" });
bone("センター", "Center", [0, waist, 0], "全ての親", { flags: BoneFlag.Movable, tail: [0, -waist, 0] });
bone("上半身", "UpperBody", [0, waist, 0], "センター", { tail: "首" });
bone("首", "Neck", [0, neck, 0], "上半身", { tail: "頭" });
bone("頭", "Head", [0, neck + 0.4, 0], "首", { tail: [0, 2.5, 0] });
bone("下半身", "LowerBody", [0, waist, 0], "センター", { tail: [0, -1.2, 0] });
for (const [side, en, x] of sides) {
  bone(`${side}足`, `Leg_${en}`, [0.8 * x, 2.5, 0], "下半身", { tail: `${side}ひざ` });
  bone(`${side}ひざ`, `Knee_${en}`, [0.8 * x, 1.45, -0.06], `${side}足`, { tail: `${side}足首` });
  bone(`${side}足首`, `Ankle_${en}`, [0.8 * x, 0.5, 0], `${side}ひざ`, { tail: [0, -0.35, -0.7] });
}
for (const [side, en, x] of sides) {
  const degree = PI / 180;
  bone(`${side}足ＩＫ`, `LegIK_${en}`, [0.8 * x, 0.5, 0], "全ての親", {
    flags: BoneFlag.Movable | BoneFlag.Ik, tail: [0, 0, 1],
    ik: { target: `${side}足首`, loopCount: 40, limitAngle: 2, links: [{ bone: `${side}ひざ`, limit: { min: [-PI, 0, 0], max: [-0.5 * degree, 0, 0] } }, { bone: `${side}足`, limit: null }] },
  });
}

/** 髪の通り道。t = 0 が付け根、1 が毛先 */
const hairPoints = [[2.05, 9.15, 0.25], [3.35, 9.2, 0.35], [4.0, 6.6, 0.45], [3.75, 4.2, 0.45], [3.95, 1.7, 0.2]];
const hairPath = (t, x) => {
  let points = hairPoints;
  while (points.length > 1) points = points.slice(1).map((p, i) => mixAll(points[i], p, t));
  return [points[0][0] * x, points[0][1], points[0][2]];
};
const hairs = sides.map(([side, en, x]) => {
  const count = [1, 2, 3, 4, 5];
  return { x, namesEn: count.map((i) => `Hair${i}_${en}`), path: (t) => hairPath(t, x), ...strand((t) => hairPath(t, x), count.map((i) => `${side}髪${i}`)) };
});
for (const { bones, namesEn } of hairs) bones(namesEn, "頭");

/** 布のすその広がり。v = 0 が首、1 がすそ */
const clothTop = neck + 0.15, clothBottom = 1.25;
const clothRadius = (v) => 0.85 + 2.1 * v ** 1.2;
const clothPoint = (angle, v, fold = 1) => {
  const r = clothRadius(v) + fold * 0.17 * v * v * cos(8 * angle);
  return [r * sin(angle), mix(clothTop, clothBottom, v) - fold * 0.09 * v ** 3 * cos(8 * angle), -r * cos(angle)];
};
const skirtTop = 0.4, hem = skirt((angle, v) => clothPoint(angle, mix(skirtTop, 1, v), 0.5), 3);
hem.bones("下半身");

// ---- 形 ----

const headCenter = [0, 8.05, 0], headRadii = [2.35, 2.2, 2.25];
ball("布", 28, 16, headCenter, headRadii, { weights: only("頭"), uv: (u, v) => [u * 0.5, v] });

const cloth = (u, v) => clothPoint(u * 2 * PI, v);
grid("布", 48, 12, {
  point: cloth, inside: (p) => [0, p[1] - 0.5, 0], uv: (u, v) => [0.5 + u * 0.5, v],
  weights: (u, v) => hem.weights(u, (v - skirtTop) / (1 - skirtTop), "上半身"),
});
for (const [side, , x] of sides) {
  const names = [`${side}足`, `${side}ひざ`, `${side}足首`], foot = [0.8 * x, 0.42, -0.16];
  grid("布", 8, 6, {
    point: (u, v) => [0.8 * x + 0.3 * sin(u * 2 * PI), mix(2.9, 0.5, v), -0.3 * cos(u * 2 * PI)], inside: (p) => [0.8 * x, p[1], 0],
    uv: (u) => [0.1 + u * 0.1, 0.5], weights: (u, v) => { const y = mix(2.9, 0.5, v); return along(names, "下半身", y > 1.45 ? (2.5 - y) / 1.05 : 1 + (1.45 - y) / 0.95); },
  });
  ball("リボン", 12, 8, foot, [0.52, 0.42, 0.72], { weights: only(`${side}足首`), uv: (u, v) => [u * 3, v * 1.5] });
}

// 首のリボンと、てっぺんのひも
ring("リボン", 24, 6, [0, neck + 0.05, 0], 0.98, 0.24, { weights: only("上半身"), uv: (u, v) => [u * 6, v] });
ring("リボン", 16, 6, [0, 10.6, 0], 0.4, 0.09, { upright: true, weights: only("頭"), uv: (u, v) => [u * 2, v * 0.4] });
const knot = [0, neck - 0.02, -1.3];
ball("リボン", 10, 6, knot, [0.3, 0.32, 0.24], { weights: only("上半身"), uv: (u, v) => [u, v * 0.6] });
for (const [, , x] of sides) {
  const round_ = (v) => sqrt(max(0, 1 - v ** 5)), center = (v) => add(knot, [x * mix(0.12, 1.7, v), 0.22 * v, 0.1 + 0.4 * v * v]);
  grid("リボン", 12, 8, {
    point: (u, v) => add(center(v), [0, (0.14 + 0.66 * v ** 0.8) * round_(v) * cos(u * 2 * PI), (0.12 + 0.16 * v) * round_(v) * sin(u * 2 * PI)]),
    inside: (p) => center(clamp((p[0] - knot[0]) * x / 1.7)), weights: only("上半身"), uv: (u, v) => [v * 1.6, abs(u * 2 - 1) * 1.4],
  });
  grid("リボン", 2, 8, {
    point: (u, v) => {
      const width = mix(0.14, 0.36, v), px = mix(0.08, 0.85, v) + (u - 0.5) * 2 * width, y = neck - 0.1 - 1.9 * v + (v === 1 && u === 0.5 ? 0.22 : 0);
      const r = clothRadius((clothTop - y) / (clothTop - clothBottom)) + 0.13 + 0.06 * sin(v * 5);
      return [x * px, y, -sqrt(max(0, r * r - px * px))];
    },
    inside: ([px, y]) => [px, y, 0], weights: (u, v) => along([`スカート${x > 0 ? "左前" : "右前"}1`], "上半身", max(0, v - 0.75)), uv: (u, v) => [u * 0.7, v * 2],
  });
}

// 髪と、付け根の玉
const hairWidth = (t) => (0.24 + 0.62 * smooth(0, 0.35, t)) * sqrt(max(0, 1 - ((t - 0.02) / 0.98) ** 4)) * mix(1, 0.72, t);
for (const { shape, path } of hairs) {
  shape("髪", "頭", hairWidth);
  ball("リボン", 12, 8, path(0.02), [0.5, 0.5, 0.5], { weights: only("頭"), uv: (u, v) => [u * 2, v] });
}

const { facePart, morphs } = faceOn(headCenter, headRadii);
for (const [, , x] of sides) {
  const eye = [0.36 * x, -0.06];
  facePart("顔", eye, 0.02, 16, 3, (a, b) => [a * 0.115, b * 0.17], (a, b) => [0.25 + a * 0.23, 0.5 - b * 0.46], {
    blink: (a, b) => [a * 0.15, -0.09 + 0.05 * a * a + b * 0.017], smile: (a, b) => [a * 0.15, 0.05 - 0.11 * a * a + b * 0.02],
  });
  // 目の光。閉じたときは、目の線の中にたたんで頭の内側へ隠す
  const hide = (y) => () => [0, y, -0.1];
  facePart("顔", eye, 0.035, 10, 1, (a, b) => [-0.035 + a * 0.042, 0.07 + b * 0.05], () => [0.75, 0.25], { blink: hide(-0.09), smile: hide(0.05) });
  facePart("顔", eye, 0.035, 8, 1, (a, b) => [0.04 + a * 0.02, -0.075 + b * 0.024], () => [0.75, 0.25], { blink: hide(-0.09), smile: hide(0.05) });
  facePart("頬", [0.67 * x, -0.25], 0.015, 14, 2, (a, b) => [a * 0.17, b * 0.11], (a, b) => [0.5 + a * 0.5, 0.5 - b * 0.5]);
}
facePart("顔", [0, -0.24], 0.02, 16, 3, (a, b) => [a * 0.085, -0.02 + 0.045 * a * a + b * 0.013], (a, b) => [0.75 + a * 0.2, 0.75 - b * 0.2], {
  open: (a, b) => [a * 0.08, b > 0 ? 0.01 + b * 0.012 : 0.01 + b * 0.12],
});

// ---- テクスチャ ----

const [white, shade, lilac, deep, tip, orange, pale, navy, iris, mouth] = [0xfffdf8, 0xe4e2f2, 0xb3a4ea, 0x8672cc, 0xffdcec, 0xf9a83a, 0xfff6de, 0x2f2a4c, 0x7763b8, 0x9c4650].map(rgb);
const textures = {
  // 左半分は頭、右半分は布。布は谷を少し暗くし、すそに2本の線を入れる
  "cloth.png": png(256, 256, (u, v) => {
    if (u < 0.5) return white;
    const fold = smooth(0.2, 1, v) * (0.5 - 0.5 * cos(8 * (u - 0.5) * 2 * 2 * PI)), line = max(1 - smooth(0.012, 0.018, abs(v - 0.9)), 1 - smooth(0.004, 0.009, abs(v - 0.865)));
    return mixAll(mixAll(white, shade, fold * 0.75), lilac, line);
  }),
  "hair.png": png(64, 256, (u, v) => {
    const strand = 0.5 + 0.5 * cos(u * 2 * PI * 5) * sin(u * 2 * PI * 3 + v * 2);
    return mixAll(mixAll(mixAll(deep, lilac, smooth(0, 0.3, v)), tip, smooth(0.45, 1, v)), deep, 0.16 * strand);
  }),
  "hair_s.png": png(64, 64, (u, v) => { const x = u * 2 - 1, y = v * 2 - 1, light = exp(-(((y + 0.42 + 0.25 * x * x) / 0.16) ** 2)) * 0.28 * smooth(1, 0.5, hypot(x, y)); return [light, light, light * 1.1]; }),
  "ribbon.png": png(128, 128, (u, v) => {
    const spot = (x, y) => hypot(u - x, v - y), near = min(spot(0.25, 0.25), spot(0.75, 0.75));
    return mixAll(pale, orange, smooth(0.09, 0.11, near));
  }),
  // 左が瞳、右上が目の光、右下が口
  "face.png": png(128, 128, (u, v) => (u < 0.5 ? mixAll(navy, iris, smooth(0.45, 0.95, v) * 0.85) : v < 0.5 ? [1, 1, 1] : mouth)),
  "cheek.png": png(64, 64, (u, v) => [1, 0.52, 0.56, smooth(1, 0.25, hypot(u * 2 - 1, v * 2 - 1))]),
  "toon.png": png(8, 64, (u, v) => mixAll([1, 1, 1], rgb(0xcfcbe6), smooth(0.46, 0.56, v))),
};
const texture = (name) => Object.keys(textures).indexOf(name);

// ---- 材質 ----

const solid = solidOf(texture("toon.png"));
const looks = [
  { ...solid, name: "布", nameEn: "Cloth", flags: 0x1f, texture: texture("cloth.png"), edgeColor: [0.42, 0.4, 0.58, 1], memo: "頭、体、足" },
  { ...solid, name: "リボン", nameEn: "Ribbon", flags: 0x1f, texture: texture("ribbon.png"), specular: [0.12, 0.12, 0.12], specularPower: 20, edgeColor: [0.55, 0.26, 0.12, 1] },
  { ...solid, name: "髪", nameEn: "Hair", texture: texture("hair.png"), sphereTexture: texture("hair_s.png"), sphereMode: 2, edgeColor: [0.32, 0.24, 0.52, 1] },
  { ...solid, name: "顔", nameEn: "Face", flags: 0, texture: texture("face.png"), sharedToon: true, toon: 9, memo: "目と口。モーフで動く" },
  { ...solid, name: "頬", nameEn: "Cheek", flags: 0, diffuse: [1, 1, 1, 0.55], texture: texture("cheek.png"), sharedToon: true, toon: 9, memo: "「照れ」で濃くなる" },
];

// ---- 剛体とジョイント ----

body("頭", "Head", groups.body, 0, [2.2, 0, 0], headCenter, [0, 0, 0]);
body("上半身", "UpperBody", groups.body, 2, [0.75, 1.6, 0], [0, 4.4, 0], [0, 0, 0]);
for (const [side, en, x] of sides) body(`${side}ひざ`, `Leg_${en}`, groups.body, 2, [0.42, 1.2, 0], [0.8 * x, 1.3, 0], [0, 0, 0]);
for (const { bodies, namesEn } of hairs) bodies(namesEn, "頭", 0.45, 0.28);
hem.bodies("上半身");

// ---- モーフと表示枠 ----

const tilt = 14 * PI / 180;
const allMorphs = [
  vertexMorph("まばたき", "Blink", 2, morphs.blink), vertexMorph("笑い", "Smile", 2, morphs.smile), vertexMorph("あ", "A", 3, morphs.open),
  { name: "照れ", nameEn: "Blush", panel: 4, type: 8, offsets: [{ ...nothing, material: looks.findIndex((m) => m.name === "頬"), diffuse: [0, 0, 0, 0.45] }] },
  { name: "かしげる", nameEn: "TiltHead", panel: 4, type: 2, offsets: [{ bone: boneOf("頭"), translation: [0, 0, 0], rotation: [0, 0, sin(tilt / 2), cos(tilt / 2)] }] },
  { name: "ごきげん", nameEn: "Happy", panel: 4, type: 0, offsets: [[1, 1], [2, 0.8], [3, 1]].map(([morph, weight]) => ({ morph, weight })) },
];
const displayFrames = [
  { ...frame("Root", "Root", /^全ての親$/), special: true },
  { name: "表情", nameEn: "Exp", special: true, items: allMorphs.map((_, index) => ({ kind: "morph", index })) },
  frame("センター", "Center", /^センター$/), frame("ＩＫ", "IK", /ＩＫ$/), frame("体", "Body", /^(上半身|首|頭|下半身)$/), frame("足", "Legs", /^[左右](足|ひざ|足首)$/), frame("髪", "Hair", /髪/), frame("スカート", "Skirt", /^スカート/),
];

// ---- 書き出し ----

const comment = `PMX Forge のサンプルモデル「てるてるちゃん」\r
\r
tools/make-sample.mjs が計算で作ったもので、ほかの人のデータは含みません。\r
CC0 1.0（著作権を放棄しています）。改造、再配布、商用利用など、断りなく自由に使えます。`;
const commentEn = `Sample model for PMX Forge.\r
\r
Generated by tools/make-sample.mjs. Contains no third-party data.\r
CC0 1.0: no rights reserved. Use it freely for any purpose.`;
await save({ folder: "teruteru", file: "teruteru", info: { name: "てるてるちゃん", nameEn: "Teruteru", comment, commentEn }, textures, looks, morphs: allMorphs, displayFrames });
