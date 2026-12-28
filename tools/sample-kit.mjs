/**
 * サンプルモデルを計算で作るための部品。1回の実行で1体だけ作るので、作りかけのモデルはここに1つ持つ。
 * 座標は PMX のまま（左手系、Y が上、正面は -Z、モデルの左が +X）。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { BoneFlag, WeightType, itemDefaults, writePmx } from "../packages/core/src/index.ts";

export const { PI, abs, atan2, asin, cos, exp, floor, hypot, max, min, round, sin, sqrt } = Math;
export const clamp = (v, a = 0, b = 1) => min(b, max(a, v));
export const mix = (a, b, t) => a + (b - a) * t;
export const mixAll = (a, b, t) => a.map((v, i) => mix(v, b[i], t));
export const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
export const add = (a, b) => a.map((v, i) => v + b[i]), sub = (a, b) => a.map((v, i) => v - b[i]), times = (a, k) => a.map((v) => v * k);
export const cross = ([a, b, c], [x, y, z]) => [b * z - c * y, c * x - a * z, a * y - b * x];
export const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
export const unit = (v) => times(v, 1 / (hypot(...v) || 1));

// ---- ボーン ----

export const bones = [], boneIndex = new Map();
export function bone(name, nameEn, position, parent, more = {}) {
  const { flags = 0, tail = [0, 0, 0], ...rest } = more, toBone = typeof tail === "string";
  boneIndex.set(name, bones.length);
  bones.push({
    ...itemDefaults.bones, name, nameEn, position, parent, flags: itemDefaults.bones.flags | flags | (toBone ? BoneFlag.TailIsBone : 0),
    tailBone: toBone ? tail : null, tailOffset: toBone ? null : tail, ...rest,
  });
}
export const sides = [["左", "L", 1], ["右", "R", -1]];
export const chain = (names) => names.map((name, i) => [name, i + 1 < names.length ? names[i + 1] : null]);
export const boneOf = (name) => boneIndex.get(name) ?? (() => { throw new Error(`ボーンがありません: ${name}`); })();

// ---- 形 ----

export const vertices = [], faces = {};
/** 揺れる骨の列に沿った重み。s = 0 が1本目の根元で、1本ごとに1増える */
export function along(names, parent, s) {
  const k = floor(s - 0.5), t = smooth(0, 1, s - 0.5 - k), at = (i) => (i < 0 ? parent : names[min(i, names.length - 1)]);
  return [[at(k), 1 - t], [at(k + 1), t]];
}
/** 面を格子で張る。つなぎ目と極は、同じ位置の法線を揃えて滑らかにする。inside は、面の裏側にある点 */
export function grid(material, columns, rows, { point, uv = (u, v) => [u, v], weights, inside, edge = () => 1, hard = false }) {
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
export const only = (name) => () => [[name, 1]];
export const ball = (material, columns, rows, center, radii, options) => grid(material, columns, rows, {
  point: (u, v) => add(center, [radii[0] * sin(v * PI) * sin(u * 2 * PI), radii[1] * cos(v * PI), -radii[2] * sin(v * PI) * cos(u * 2 * PI)]), inside: () => center, ...options,
});
export const ring = (material, columns, rows, center, big, small, options) => grid(material, columns, rows, {
  point: (u, v) => { const r = big + small * cos(v * 2 * PI), a = u * 2 * PI; return add(center, options.upright ? [r * sin(a), r * cos(a), small * sin(v * 2 * PI)] : [r * sin(a), small * sin(v * 2 * PI), -r * cos(a)]); },
  inside: (p) => { const d = sub(p, center), flat = unit(options.upright ? [d[0], d[1], 0] : [d[0], 0, d[2]]); return add(center, times(flat, big)); }, ...options,
});

/** 顔の部品を、頭の丸みに貼る道具。角度は中心からで、名前の付いたモーフの動きを morphs に集める */
export function faceOn(center, radii) {
  const morphs = {};
  const onHead = (yaw, pitch, lift) => add(center, [sin(yaw) * cos(pitch), sin(pitch), -cos(yaw) * cos(pitch)].map((d, i) => d * (radii[i] + lift)));
  /** 円を変形した部品。shape は (横, 縦) を -1〜1 で受け取り、顔の上の角度を返す。targets は、モーフで動いた先の形 */
  function facePart(material, [yaw, pitch], lift, columns, rows, shape, uv, targets = {}, bone = "頭") {
    const spot = (f, u, v) => f(sin(u * 2 * PI) * v, cos(u * 2 * PI) * v), place = ([a, b, up = 0]) => onHead(yaw + a, pitch + b, lift + up);
    const made = grid(material, columns, rows, { point: (u, v) => place(spot(shape, u, v)), inside: () => center, weights: only(bone), uv: (u, v) => uv(...spot((a, b) => [a, b], u, v)), edge: () => 0 });
    for (const [name, target] of Object.entries(targets)) made.forEach((index, i) => {
      const c = i % (columns + 1), r = floor(i / (columns + 1));
      (morphs[name] ??= []).push([index, sub(place(spot(target, c / columns, r / rows)), vertices[index].position)]);
    });
  }
  return { facePart, onHead, morphs };
}

// ---- 揺れもの ----

/** 毛束。path は t = 0 が付け根、1 が毛先。side は、毛束がおよそ直交する向き */
export function strand(path, names, side = [0, 0, 1]) {
  const count = names.length, at = (i) => path(i / count);
  return {
    bones(namesEn, parent) {
      chain(names).forEach(([name, next], i) => bone(name, namesEn[i], at(i), i === 0 ? parent : names[i - 1], { tail: next ?? sub(at(count), at(i)) }));
    },
    shape(material, parent, width) {
      grid(material, 10, 20, {
        point: (u, t) => {
          const forward = unit(sub(path(min(1, t + 0.01)), path(max(0, t - 0.01)))), across = unit(cross(forward, side)), depth = cross(across, forward), a = u * 2 * PI;
          // 断面に浅い溝をつけて、毛束に見せる
          const r = width(t) * (1 + 0.07 * cos(a * 5));
          return add(path(t), add(times(across, r * cos(a)), times(depth, r * 0.72 * sin(a))));
        },
        inside: (p) => { let best = path(0); for (let i = 1; i <= 60; i++) { const q = path(i / 60); if (hypot(...sub(p, q)) < hypot(...sub(p, best))) best = q; } return best; },
        weights: (u, t) => along(names, parent, t * count), uv: (u, t) => [u * 2, t], edge: (u, t) => mix(1, 0.4, t),
      });
    },
    bodies(namesEn, parent, thick, thin) {
      names.forEach((own, i) => {
        const from = at(i), to = at(i + 1), length = hypot(...sub(from, to)), t = i / (count - 1), radius = mix(thick, thin, t), rotation = toward(from, to);
        body(own, namesEn[i], groups.hair, 2, [radius, max(0.1, length - radius), 0], mixAll(from, to, 0.5), rotation, { ...swings, collisionMask: i === 0 ? 0 : swings.collisionMask, mass: mix(1, 0.4, t) });
        joint(own, namesEn[i], i === 0 ? parent : names[i - 1], own, from, rotation, [mix(10, 18, t), 5, mix(6, 15, t)], mix(400, 100, t));
      });
    },
  };
}

/** 正面から、モデルの左回り。角度の順に並べる */
const skirtNames = [["前", "F"], ["左前", "FL"], ["左", "L"], ["左後", "BL"], ["後", "B"], ["右後", "BR"], ["右", "R"], ["右前", "FR"]];
/** 8方向に骨を並べたスカート。place は、正面から左回りの角度と、上から下への 0〜1 を位置にする */
export function skirt(place, count) {
  const at = (i, level) => place(i * PI / 4, level / count);
  return {
    bones(parent) {
      skirtNames.forEach(([name, en], i) => {
        chain(Array.from({ length: count }, (_, k) => `スカート${name}${k + 1}`)).forEach(([own, next], k) => {
          bone(own, `Skirt${k + 1}_${en}`, at(i, k), k === 0 ? parent : `スカート${name}${k}`, { tail: next ?? sub(at(i, k + 1), at(i, k)) });
        });
      });
    },
    /** u は1周で1、v は place と同じ */
    weights(u, v, parent) {
      const turn = u * 8, i = floor(turn) % 8, t = smooth(0, 1, turn - floor(turn));
      const names = (k) => Array.from({ length: count }, (_, n) => `スカート${skirtNames[k % 8][0]}${n + 1}`);
      return [...along(names(i), parent, v * count).map(([n, w]) => [n, w * (1 - t)]), ...along(names(i + 1), parent, v * count).map(([n, w]) => [n, w * t])];
    },
    /** lift は、上の段から順に、外側へ持ち上がれる角度 */
    bodies(parent, lift = Array(count).fill(25)) {
      skirtNames.forEach(([name, en], i) => {
        for (let k = 0; k < count; k++) {
          const from = at(i, k), to = at(i, k + 1), up = unit(sub(from, to)), own = `スカート${name}${k + 1}`;
          const rotation = [asin(-hypot(up[0], up[2])), atan2(to[0], to[2]), 0];
          body(own, `Skirt${k + 1}_${en}`, groups.skirt, 1, [0.36 * hypot(to[0], to[2]) * 0.9, hypot(...sub(from, to)) / 2, 0.08], mixAll(from, to, 0.5), rotation, { ...swings, mass: mix(1, 0.7, k / 2) });
          joint(own, `Skirt${k + 1}_${en}`, k === 0 ? parent : `スカート${name}${k}`, own, from, rotation, [lift[k], 3, 5], 200, { low: [-4, -3, -5] });
        }
      });
      // 隣どうしをゆるくつなぎ、布が裂けないようにする
      skirtNames.forEach(([name, en], i) => {
        const next = (i + 1) % 8;
        for (let k = 1; k < count; k++) {
          const a = `スカート${name}${k + 1}`, b = `スカート${skirtNames[next][0]}${k + 1}`, middle = (n) => mixAll(at(n, k), at(n, k + 1), 0.5);
          joint(`${a}横`, `SkirtSide${k + 1}_${en}`, a, b, mixAll(middle(i), middle(next), 0.5), [0, atan2(...[0, 2].map((axis) => middle(i)[axis] + middle(next)[axis])), 0], [60, 60, 60], 0, { slide: 0.8 });
        }
      });
    },
  };
}

// ---- テクスチャ ----

export function png(width, height, color) {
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
export const rgb = (hex) => [hex >> 16, hex >> 8 & 255, hex & 255].map((v) => v / 255);

// ---- 材質 ----

/** 材質の下地。トゥーンの番号は、画像の並びから決める。面の数は save が数える */
// 両面 1、地面影 2、セルフ影マップ 4、セルフ影 8、輪郭線 16
export const solidOf = (toon) => ({ ...itemDefaults.materials, specularPower: 0, flags: 0x1e, sharedToon: false, toon, edgeSize: 0.8 });

// ---- 剛体とジョイント ----

export const rigidBodies = [], joints = [], bodyOf = (name) => rigidBodies.findIndex((b) => b.name === name);
export const groups = { body: 0, hair: 1, skirt: 2 };
/** 揺れるもの。体とだけぶつかり、揺れるもの同士はぶつからない */
export const swings = { mode: 1, collisionMask: 1 << groups.body, linearDamping: 0.9, angularDamping: 0.98 };
export function body(name, nameEn, group, shape, size, position, rotation, more = {}) {
  rigidBodies.push({ ...itemDefaults.rigidBodies, name, nameEn, bone: name, group, shape, size, position, rotation, ...more });
}
/** 縦に長い剛体を、from から to への向きに合わせる回転 */
export const toward = (from, to) => { const up = unit(sub(from, to)); return [atan2(up[2], up[1]), 0, -asin(clamp(up[0], -1, 1))]; };
/** 角度は度。X は、下限から上限の順に [内側, 外側]。下限を省くと上下対称 */
export function joint(name, nameEn, a, b, position, rotation, angle, spring, { low = times(angle, -1), slide = 0 } = {}) {
  joints.push({
    ...itemDefaults.joints, name, nameEn, bodyA: bodyOf(a), bodyB: bodyOf(b), position, rotation, linearMin: [-slide, -slide, -slide], linearMax: [slide, slide, slide],
    angularMin: times(low, PI / 180), angularMax: times(angle, PI / 180), angularSpring: times([1, 1, 1], spring),
  });
}

// ---- モーフと表示枠 ----

export const vertexMorph = (name, nameEn, panel, moved) => ({ name, nameEn, panel, type: 1, offsets: { indices: Int32Array.from(moved, ([i]) => i), values: Float32Array.from(moved.flatMap(([, d]) => d)) } });
export const nothing = {
  operation: 1, diffuse: [0, 0, 0, 0], specular: [0, 0, 0], specularPower: 0, ambient: [0, 0, 0], edgeColor: [0, 0, 0, 0], edgeSize: 0, textureTint: [0, 0, 0, 0], sphereTint: [0, 0, 0, 0], toonTint: [0, 0, 0, 0],
};
export const frame = (name, nameEn, match) => ({ name, nameEn, special: false, items: bones.flatMap((b, index) => (match.test(b.name) ? [{ kind: "bone", index }] : [])) });

// ---- 書き出し ----

/** できたモデルを書き出す。finish は、書く前にモデルを直す */
export async function save({ folder, file, info, textures, looks, morphs, displayFrames, finish = (model) => model }) {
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
  const materials = looks.map((m) => ({ ...m, indexCount: faces[m.name].length }));
  /** @type {import("../packages/core/src/index.ts").PmxModel} */
  const made = {
    header: { version: 2, encoding: 0, additionalUvCount: 0, extraGlobals: [], indexSizes: { vertex: 1, texture: 1, material: 1, bone: 1, morph: 1, rigidBody: 1 } },
    info,
    vertices: { count, positions: flat("position"), normals: flat("normal"), uvs: flat("uv"), additionalUvs: new Float32Array(0), weightTypes, boneIndices, boneWeights, sdef: null, edgeScales: flat("edge") },
    indices: Uint32Array.from(materials.flatMap((m) => faces[m.name])),
    textures: Object.keys(textures).map((name) => `tex\\${name}`), materials,
    bones: bones.map((b) => ({ ...b, parent: toIndex(b.parent), tailBone: b.tailBone === null ? null : toIndex(b.tailBone), inherit: b.inherit && { ...b.inherit, parent: toIndex(b.inherit.parent) }, ik: b.ik && { ...b.ik, target: toIndex(b.ik.target), links: b.ik.links.map((l) => ({ ...l, bone: toIndex(l.bone) })) } })),
    morphs, displayFrames, rigidBodies: rigidBodies.map((b) => ({ ...b, bone: toIndex(b.bone) })), joints, tail: new Uint8Array(0),
  };
  const model = await finish(made), path = fileURLToPath(new URL(`../samples/${folder}/`, import.meta.url));
  mkdirSync(`${path}tex`, { recursive: true });
  writeFileSync(`${path}${file}.pmx`, writePmx(model));
  for (const [name, bytes] of Object.entries(textures)) writeFileSync(`${path}tex/${name}`, bytes);
  console.log(`${path}${file}.pmx（頂点 ${count}、面 ${model.indices.length / 3}、ボーン ${model.bones.length}）`);
}
