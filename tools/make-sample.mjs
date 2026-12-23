/**
 * サンプルモデル（samples/teruteru）を作る。形もテクスチャもすべて計算で描くので、ほかの人のデータは含まない。
 * 使い方: node tools/make-sample.mjs
 * 座標は PMX のまま（左手系、Y が上、正面は -Z、モデルの左が +X）。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { BoneFlag, WeightType, itemDefaults, writePmx } from "../packages/core/src/index.ts";

const folder = fileURLToPath(new URL("../samples/teruteru/", import.meta.url));
const { PI, abs, atan2, asin, cos, exp, floor, hypot, max, min, round, sin, sqrt } = Math;
const clamp = (v, a = 0, b = 1) => min(b, max(a, v));
const mix = (a, b, t) => a + (b - a) * t;
const mixAll = (a, b, t) => a.map((v, i) => mix(v, b[i], t));
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const add = (a, b) => a.map((v, i) => v + b[i]), sub = (a, b) => a.map((v, i) => v - b[i]), times = (a, k) => a.map((v) => v * k);
const cross = ([a, b, c], [x, y, z]) => [b * z - c * y, c * x - a * z, a * y - b * x];
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const unit = (v) => times(v, 1 / (hypot(...v) || 1));

// ---- ボーン ----

const bones = [], boneIndex = new Map();
function bone(name, nameEn, position, parent, more = {}) {
  const { flags = 0, tail = [0, 0, 0], ...rest } = more, toBone = typeof tail === "string";
  boneIndex.set(name, bones.length);
  bones.push({
    ...itemDefaults.bones, name, nameEn, position, parent, flags: itemDefaults.bones.flags | flags | (toBone ? BoneFlag.TailIsBone : 0),
    tailBone: toBone ? tail : null, tailOffset: toBone ? null : tail, ...rest,
  });
}
const sides = [["左", "L", 1], ["右", "R", -1]];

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
const hairCount = 5;
const chain = (names) => names.map((name, i) => [name, i + 1 < names.length ? names[i + 1] : null]);
for (const [side, en, x] of sides) {
  chain(Array.from({ length: hairCount }, (_, i) => `${side}髪${i + 1}`)).forEach(([name, next], i) => {
    const at = hairPath(i / hairCount, x);
    bone(name, `Hair${i + 1}_${en}`, at, i === 0 ? "頭" : `${side}髪${i}`, { tail: next ?? sub(hairPath(1, x), at) });
  });
}

/** 布のすその広がり。v = 0 が首、1 がすそ */
const clothTop = neck + 0.15, clothBottom = 1.25;
const clothRadius = (v) => 0.85 + 2.1 * v ** 1.2;
const clothPoint = (angle, v, fold = 1) => {
  const r = clothRadius(v) + fold * 0.17 * v * v * cos(8 * angle);
  return [r * sin(angle), mix(clothTop, clothBottom, v) - fold * 0.09 * v ** 3 * cos(8 * angle), -r * cos(angle)];
};
const skirtTop = 0.4, skirtCount = 3;
/** 正面から、モデルの左回り。角度の順に並べる */
const skirtNames = [["前", "F"], ["左前", "FL"], ["左", "L"], ["左後", "BL"], ["後", "B"], ["右後", "BR"], ["右", "R"], ["右前", "FR"]];
const skirtAngle = (i) => i * PI / 4;
const skirtPoint = (i, level) => clothPoint(skirtAngle(i), mix(skirtTop, 1, level / skirtCount), 0.5);
skirtNames.forEach(([name, en], i) => {
  chain(Array.from({ length: skirtCount }, (_, k) => `スカート${name}${k + 1}`)).forEach(([own, next], k) => {
    const at = skirtPoint(i, k);
    bone(own, `Skirt${k + 1}_${en}`, at, k === 0 ? "下半身" : `スカート${name}${k}`, { tail: next ?? sub(skirtPoint(i, k + 1), at) });
  });
});
const boneOf = (name) => boneIndex.get(name) ?? (() => { throw new Error(`ボーンがありません: ${name}`); })();

// ---- 形 ----

const vertices = [], faces = {};
/** 揺れる骨の列に沿った重み。s = 0 が1本目の根元で、1本ごとに1増える */
function along(names, parent, s) {
  const k = floor(s - 0.5), t = smooth(0, 1, s - 0.5 - k), at = (i) => (i < 0 ? parent : names[min(i, names.length - 1)]);
  return [[at(k), 1 - t], [at(k + 1), t]];
}
/** 面を格子で張る。つなぎ目と極は、同じ位置の法線を揃えて滑らかにする。inside は、面の裏側にある点 */
function grid(material, columns, rows, { point, uv = (u, v) => [u, v], weights, inside, edge = () => 1, hard = false }) {
  const start = vertices.length, points = [];
  for (let r = 0; r <= rows; r++) for (let c = 0; c <= columns; c++) {
    const u = c / columns, v = r / rows, position = point(u, v);
    points.push(position);
    vertices.push({ position, uv: uv(u, v), weights: weights(u, v, position), edge: edge(u, v), normal: [0, 0, 0] });
  }
  const triangles = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) {
    const a = r * (columns + 1) + c, b = a + 1, d = a + columns + 1;
    triangles.push([a, b, d], [b, d + 1, d]);
  }
  const facing = ([a, b, c]) => cross(sub(points[b], points[a]), sub(points[c], points[a]));
  const real = triangles.filter((t) => hypot(...facing(t)) > 1e-7);
  const outward = real.reduce((sum, t) => sum + dot(facing(t), sub(points[t[0]], inside(points[t[0]]))), 0) > 0;
  const normals = new Map(), key = (i) => (hard ? i : points[i].map((x) => round(x * 1e4) + 0).join());
  for (const t of real) {
    if (!outward) t.reverse();
    const n = facing(t);
    for (const i of t) normals.set(key(i), add(normals.get(key(i)) ?? [0, 0, 0], n));
    (faces[material] ??= []).push(...t.map((i) => i + start));
  }
  points.forEach((_, i) => { vertices[start + i].normal = unit(normals.get(key(i)) ?? [0, 1, 0]); });
  return Array.from(points, (_, i) => start + i);
}
const only = (name) => () => [[name, 1]];
const ball = (material, columns, rows, center, radii, options) => grid(material, columns, rows, {
  point: (u, v) => add(center, [radii[0] * sin(v * PI) * sin(u * 2 * PI), radii[1] * cos(v * PI), -radii[2] * sin(v * PI) * cos(u * 2 * PI)]), inside: () => center, ...options,
});
const ring = (material, columns, rows, center, big, small, options) => grid(material, columns, rows, {
  point: (u, v) => { const r = big + small * cos(v * 2 * PI), a = u * 2 * PI; return add(center, options.upright ? [r * sin(a), r * cos(a), small * sin(v * 2 * PI)] : [r * sin(a), small * sin(v * 2 * PI), -r * cos(a)]); },
  inside: (p) => { const d = sub(p, center), flat = unit(options.upright ? [d[0], d[1], 0] : [d[0], 0, d[2]]); return add(center, times(flat, big)); }, ...options,
});

const headCenter = [0, 8.05, 0], headRadii = [2.35, 2.2, 2.25];
ball("布", 28, 16, headCenter, headRadii, { weights: only("頭"), uv: (u, v) => [u * 0.5, v] });

const cloth = (u, v) => clothPoint(u * 2 * PI, v);
grid("布", 48, 12, {
  point: cloth, inside: (p) => [0, p[1] - 0.5, 0], uv: (u, v) => [0.5 + u * 0.5, v],
  weights: (u, v) => {
    const at = u * 8, i = floor(at) % 8, t = smooth(0, 1, at - floor(at)), s = (v - skirtTop) / (1 - skirtTop) * skirtCount;
    const names = (k) => Array.from({ length: skirtCount }, (_, n) => `スカート${skirtNames[k % 8][0]}${n + 1}`);
    return [...along(names(i), "上半身", s).map(([n, w]) => [n, w * (1 - t)]), ...along(names(i + 1), "上半身", s).map(([n, w]) => [n, w * t])];
  },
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
for (const [side, , x] of sides) {
  const names = Array.from({ length: hairCount }, (_, i) => `${side}髪${i + 1}`);
  const width = (t) => (0.24 + 0.62 * smooth(0, 0.35, t)) * sqrt(max(0, 1 - ((t - 0.02) / 0.98) ** 4)) * mix(1, 0.72, t);
  grid("髪", 10, 20, {
    point: (u, t) => {
      const forward = unit(sub(hairPath(min(1, t + 0.01), x), hairPath(max(0, t - 0.01), x))), across = unit(cross(forward, [0, 0, 1])), depth = cross(across, forward), a = u * 2 * PI;
      // 断面に浅い溝をつけて、毛束に見せる
      const r = width(t) * (1 + 0.07 * cos(a * 5));
      return add(hairPath(t, x), add(times(across, r * cos(a)), times(depth, r * 0.72 * sin(a))));
    },
    inside: (p) => { let best = hairPath(0, x); for (let i = 1; i <= 60; i++) { const q = hairPath(i / 60, x); if (hypot(...sub(p, q)) < hypot(...sub(p, best))) best = q; } return best; },
    weights: (u, t) => along(names, "頭", t * hairCount), uv: (u, t) => [u * 2, t], edge: (u, t) => mix(1, 0.4, t),
  });
  ball("リボン", 12, 8, hairPath(0.02, x), [0.5, 0.5, 0.5], { weights: only("頭"), uv: (u, v) => [u * 2, v] });
}

/** 顔の部品を頭の丸みに貼る。a, b は中心からの角度 */
const onHead = (yaw, pitch, lift) => add(headCenter, [sin(yaw) * cos(pitch), sin(pitch), -cos(yaw) * cos(pitch)].map((d, i) => d * (headRadii[i] + lift)));
const morphs = { blink: [], smile: [], open: [] };
/** 円を変形した部品。shape は (横, 縦) を -1〜1 で受け取り、顔の上の角度を返す。targets は、モーフで動いた先の形 */
function facePart(material, [yaw, pitch], lift, columns, rows, shape, uv, targets = {}) {
  const spot = (f, u, v) => f(sin(u * 2 * PI) * v, cos(u * 2 * PI) * v), place = ([a, b, up = 0]) => onHead(yaw + a, pitch + b, lift + up);
  const made = grid(material, columns, rows, { point: (u, v) => place(spot(shape, u, v)), inside: () => headCenter, weights: only("頭"), uv: (u, v) => uv(...spot((a, b) => [a, b], u, v)), edge: () => 0 });
  for (const [name, target] of Object.entries(targets)) made.forEach((index, i) => {
    const c = i % (columns + 1), r = floor(i / (columns + 1));
    morphs[name].push([index, sub(place(spot(target, c / columns, r / rows)), vertices[index].position)]);
  });
}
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

function png(width, height, color) {
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [r, g, b, a = 1] = color((x + 0.5) / width, (y + 0.5) / height);
    raw.set([r, g, b, a].map((v) => round(clamp(v) * 255)), y * (width * 4 + 1) + 1 + x * 4);
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head.set([8, 6], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}
function crc(bytes) {
  let c = ~0;
  for (const b of bytes) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? c >>> 1 ^ 0xedb88320 : c >>> 1; }
  return ~c >>> 0;
}
const rgb = (hex) => [hex >> 16, hex >> 8 & 255, hex & 255].map((v) => v / 255);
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
const textureNames = Object.keys(textures), texture = (name) => textureNames.indexOf(name);

// ---- 材質 ----

// 両面 1、地面影 2、セルフ影マップ 4、セルフ影 8、輪郭線 16
const solid = { ...itemDefaults.materials, specularPower: 0, flags: 0x1e, sharedToon: false, toon: texture("toon.png"), edgeSize: 0.8 };
const looks = [
  { ...solid, name: "布", nameEn: "Cloth", flags: 0x1f, texture: texture("cloth.png"), edgeColor: [0.42, 0.4, 0.58, 1], memo: "頭、体、足" },
  { ...solid, name: "リボン", nameEn: "Ribbon", flags: 0x1f, texture: texture("ribbon.png"), specular: [0.12, 0.12, 0.12], specularPower: 20, edgeColor: [0.55, 0.26, 0.12, 1] },
  { ...solid, name: "髪", nameEn: "Hair", texture: texture("hair.png"), sphereTexture: texture("hair_s.png"), sphereMode: 2, edgeColor: [0.32, 0.24, 0.52, 1] },
  { ...solid, name: "顔", nameEn: "Face", flags: 0, texture: texture("face.png"), sharedToon: true, toon: 9, memo: "目と口。モーフで動く" },
  { ...solid, name: "頬", nameEn: "Cheek", flags: 0, diffuse: [1, 1, 1, 0.55], texture: texture("cheek.png"), sharedToon: true, toon: 9, memo: "「照れ」で濃くなる" },
];
const materials = looks.map((m) => ({ ...m, indexCount: faces[m.name].length }));

// ---- 剛体とジョイント ----

const rigidBodies = [], joints = [], bodyOf = (name) => rigidBodies.findIndex((b) => b.name === name);
const groups = { body: 0, hair: 1, skirt: 2 };
/** 揺れるもの。体とだけぶつかり、揺れるもの同士はぶつからない */
const swings = { mode: 1, collisionMask: 1 << groups.body, linearDamping: 0.9, angularDamping: 0.98 };
function body(name, nameEn, group, shape, size, position, rotation, more = {}) {
  rigidBodies.push({ ...itemDefaults.rigidBodies, name, nameEn, bone: name, group, shape, size, position, rotation, ...more });
}
/** 角度は度。X は、下限から上限の順に [内側, 外側]。下限を省くと上下対称 */
function joint(name, nameEn, a, b, position, rotation, angle, spring, { low = times(angle, -1), slide = 0 } = {}) {
  joints.push({
    ...itemDefaults.joints, name, nameEn, bodyA: bodyOf(a), bodyB: bodyOf(b), position, rotation, linearMin: [-slide, -slide, -slide], linearMax: [slide, slide, slide],
    angularMin: times(low, PI / 180), angularMax: times(angle, PI / 180), angularSpring: times([1, 1, 1], spring),
  });
}
body("頭", "Head", groups.body, 0, [2.2, 0, 0], headCenter, [0, 0, 0]);
body("上半身", "UpperBody", groups.body, 2, [0.75, 1.6, 0], [0, 4.4, 0], [0, 0, 0]);
for (const [side, en, x] of sides) body(`${side}ひざ`, `Leg_${en}`, groups.body, 2, [0.42, 1.2, 0], [0.8 * x, 1.3, 0], [0, 0, 0]);
for (const [side, en, x] of sides) for (let i = 0; i < hairCount; i++) {
  const from = hairPath(i / hairCount, x), to = hairPath((i + 1) / hairCount, x), length = hypot(...sub(from, to)), up = unit(sub(from, to)), t = i / (hairCount - 1), radius = mix(0.45, 0.28, t);
  const rotation = [atan2(up[2], up[1]), 0, -asin(clamp(up[0], -1, 1))], own = `${side}髪${i + 1}`;
  body(own, `Hair${i + 1}_${en}`, groups.hair, 2, [radius, max(0.1, length - radius), 0], mixAll(from, to, 0.5), rotation, { ...swings, collisionMask: i === 0 ? 0 : swings.collisionMask, mass: mix(1, 0.4, t) });
  joint(own, `Hair${i + 1}_${en}`, i === 0 ? "頭" : `${side}髪${i}`, own, from, rotation, [mix(10, 18, t), 5, mix(6, 15, t)], mix(400, 100, t));
}
skirtNames.forEach(([name, en], i) => {
  for (let k = 0; k < skirtCount; k++) {
    const from = skirtPoint(i, k), to = skirtPoint(i, k + 1), up = unit(sub(from, to)), own = `スカート${name}${k + 1}`;
    const rotation = [asin(-hypot(up[0], up[2])), atan2(to[0], to[2]), 0];
    body(own, `Skirt${k + 1}_${en}`, groups.skirt, 1, [0.36 * hypot(to[0], to[2]) * 0.9, hypot(...sub(from, to)) / 2, 0.08], mixAll(from, to, 0.5), rotation, { ...swings, mass: mix(1, 0.7, k / 2) });
    joint(own, `Skirt${k + 1}_${en}`, k === 0 ? "上半身" : `スカート${name}${k}`, own, from, rotation, [25, 3, 5], 200, { low: [-4, -3, -5] });
  }
});
// 隣どうしをゆるくつなぎ、布が裂けないようにする
skirtNames.forEach(([name, en], i) => {
  const next = (i + 1) % 8;
  for (let k = 1; k < skirtCount; k++) {
    const a = `スカート${name}${k + 1}`, b = `スカート${skirtNames[next][0]}${k + 1}`, middle = (n) => mixAll(skirtPoint(n, k), skirtPoint(n, k + 1), 0.5);
    joint(`${a}横`, `SkirtSide${k + 1}_${en}`, a, b, mixAll(middle(i), middle(next), 0.5), [0, atan2(...[0, 2].map((axis) => middle(i)[axis] + middle(next)[axis])), 0], [60, 60, 60], 0, { slide: 0.8 });
  }
});

// ---- モーフと表示枠 ----

const vertexMorph = (name, nameEn, panel, moved) => ({ name, nameEn, panel, type: 1, offsets: { indices: Int32Array.from(moved, ([i]) => i), values: Float32Array.from(moved.flatMap(([, d]) => d)) } });
const nothing = {
  operation: 1, diffuse: [0, 0, 0, 0], specular: [0, 0, 0], specularPower: 0, ambient: [0, 0, 0], edgeColor: [0, 0, 0, 0], edgeSize: 0, textureTint: [0, 0, 0, 0], sphereTint: [0, 0, 0, 0], toonTint: [0, 0, 0, 0],
};
const tilt = 14 * PI / 180;
const allMorphs = [
  vertexMorph("まばたき", "Blink", 2, morphs.blink), vertexMorph("笑い", "Smile", 2, morphs.smile), vertexMorph("あ", "A", 3, morphs.open),
  { name: "照れ", nameEn: "Blush", panel: 4, type: 8, offsets: [{ ...nothing, material: materials.findIndex((m) => m.name === "頬"), diffuse: [0, 0, 0, 0.45] }] },
  { name: "かしげる", nameEn: "TiltHead", panel: 4, type: 2, offsets: [{ bone: boneOf("頭"), translation: [0, 0, 0], rotation: [0, 0, sin(tilt / 2), cos(tilt / 2)] }] },
  { name: "ごきげん", nameEn: "Happy", panel: 4, type: 0, offsets: [[1, 1], [2, 0.8], [3, 1]].map(([morph, weight]) => ({ morph, weight })) },
];
const frame = (name, nameEn, match) => ({ name, nameEn, special: false, items: bones.flatMap((b, index) => (match.test(b.name) ? [{ kind: "bone", index }] : [])) });
const displayFrames = [
  { ...frame("Root", "Root", /^全ての親$/), special: true },
  { name: "表情", nameEn: "Exp", special: true, items: allMorphs.map((_, index) => ({ kind: "morph", index })) },
  frame("センター", "Center", /^センター$/), frame("ＩＫ", "IK", /ＩＫ$/), frame("体", "Body", /^(上半身|首|頭|下半身)$/), frame("足", "Legs", /^[左右](足|ひざ|足首)$/), frame("髪", "Hair", /髪/), frame("スカート", "Skirt", /^スカート/),
];

// ---- 書き出し ----

const toIndex = (name) => (typeof name === "string" ? boneOf(name) : name ?? -1);
const count = vertices.length, boneIndices = new Int32Array(count * 4).fill(-1), boneWeights = new Float32Array(count * 4), weightTypes = new Uint8Array(count);
vertices.forEach(({ weights }, i) => {
  const merged = new Map();
  for (const [name, w] of weights) if (w > 0.005) merged.set(name, (merged.get(name) ?? 0) + w);
  const sorted = [...merged].sort((a, b) => b[1] - a[1]).slice(0, 4), total = sorted.reduce((sum, [, w]) => sum + w, 0);
  weightTypes[i] = sorted.length === 1 ? WeightType.BDEF1 : sorted.length === 2 ? WeightType.BDEF2 : WeightType.BDEF4;
  if (sorted.length > 2) boneIndices.fill(0, i * 4, i * 4 + 4);
  sorted.forEach(([name, w], k) => { boneIndices[i * 4 + k] = boneOf(name); boneWeights[i * 4 + k] = w / total; });
});
const flat = (key) => Float32Array.from(vertices.flatMap((v) => v[key]));
const comment = `PMX Forge のサンプルモデル「てるてるちゃん」\r
\r
tools/make-sample.mjs が計算で作ったもので、ほかの人のデータは含みません。\r
CC0 1.0（著作権を放棄しています）。改造、再配布、商用利用など、断りなく自由に使えます。`;
const commentEn = `Sample model for PMX Forge.\r
\r
Generated by tools/make-sample.mjs. Contains no third-party data.\r
CC0 1.0: no rights reserved. Use it freely for any purpose.`;
/** @type {import("../packages/core/src/index.ts").PmxModel} */
const model = {
  header: { version: 2, encoding: 0, additionalUvCount: 0, extraGlobals: [], indexSizes: { vertex: 1, texture: 1, material: 1, bone: 1, morph: 1, rigidBody: 1 } },
  info: { name: "てるてるちゃん", nameEn: "Teruteru", comment, commentEn },
  vertices: { count, positions: flat("position"), normals: flat("normal"), uvs: flat("uv"), additionalUvs: new Float32Array(0), weightTypes, boneIndices, boneWeights, sdef: null, edgeScales: flat("edge") },
  indices: Uint32Array.from(materials.flatMap((m) => faces[m.name])),
  textures: textureNames.map((name) => `tex\\${name}`), materials,
  bones: bones.map((b) => ({ ...b, parent: toIndex(b.parent), tailBone: b.tailBone === null ? null : toIndex(b.tailBone), ik: b.ik && { ...b.ik, target: toIndex(b.ik.target), links: b.ik.links.map((l) => ({ ...l, bone: toIndex(l.bone) })) } })),
  morphs: allMorphs, displayFrames, rigidBodies: rigidBodies.map((b) => ({ ...b, bone: toIndex(b.bone) })), joints, tail: new Uint8Array(0),
};
mkdirSync(`${folder}tex`, { recursive: true });
writeFileSync(`${folder}teruteru.pmx`, writePmx(model));
for (const [name, bytes] of Object.entries(textures)) writeFileSync(`${folder}tex/${name}`, bytes);
console.log(`${folder}teruteru.pmx（頂点 ${count}、面 ${model.indices.length / 3}）`);
