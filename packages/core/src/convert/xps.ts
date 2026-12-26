/** XPS（XNALara）の .xps、.mesh、.mesh.ascii を読む。 */
import { BinaryReader, PmxFormatError } from "../binary.ts";
import type { PmxMaterial, Vec3 } from "../model.ts";
import { unitsPerMeter } from "./source.ts";
import type { Source, SourceBone, SourceMorph } from "./source.ts";

interface Mesh {
  readonly name: string;
  readonly textures: readonly string[];
  readonly positions: number[];
  readonly normals: number[];
  readonly uvs: number[];
  readonly weights: (readonly [number, number])[][];
  readonly indices: number[];
}
interface Raw { readonly bones: { readonly name: string; readonly parent: number; readonly position: Vec3 }[]; readonly meshes: Mesh[] }

const magic = 323232;
const lastPart = (path: string) => path.split(/[\\/]/).pop()!.trim();

function readBinary(bytes: Uint8Array): Raw {
  const r = new BinaryReader(bytes), decoder = new TextDecoder();
  const text = () => { const a = r.u8(); return decoder.decode(r.raw(a < 128 ? a : a - 128 + r.u8() * 128)); };
  let major = 0, minor = 0;
  if (r.i32() === magic) {
    major = r.u16(); minor = r.u16();
    text();
    const settings = r.i32();
    text(); text(); text();
    r.raw(settings * 4);
  } else r.offset = 0;
  // 古い版は、UVごとに接線を持つ。3以降は、頂点ごとのボーンの数が決まっていない
  const tangents = major <= 2 && minor <= 12, free = major >= 3;
  const bones = Array.from({ length: r.count(15) }, () => ({ name: text(), parent: (r.u16() << 16) >> 16, position: r.vec3() }));
  const meshes = Array.from({ length: r.count(17) }, (): Mesh => {
    const name = text(), layers = r.i32(), textures = Array.from({ length: r.count(5) }, () => { const path = text(); r.i32(); return lastPart(path); });
    const mesh: Mesh = { name, textures, positions: [], normals: [], uvs: [], weights: [], indices: [] };
    const n = r.count(28);
    for (let i = 0; i < n; i++) {
      mesh.positions.push(...r.vec3());
      mesh.normals.push(...r.vec3());
      r.raw(4);
      for (let k = 0; k < layers; k++) { const u = r.f32(), v = r.f32(); if (k === 0) mesh.uvs.push(u, v); if (tangents) r.raw(16); }
      if (layers === 0) mesh.uvs.push(0, 0);
      if (bones.length === 0) { mesh.weights.push([]); continue; }
      const used = free ? r.u16() : 4, ids = Array.from({ length: used }, () => r.u16());
      mesh.weights.push(ids.map((id) => [id, r.f32()]));
    }
    const faces = r.count(12);
    for (let i = 0; i < faces * 3; i++) mesh.indices.push(r.i32());
    return mesh;
  });
  return { bones, meshes };
}

function readAscii(bytes: Uint8Array): Raw {
  const lines = new TextDecoder().decode(bytes).split(/\r?\n/);
  let at = 0;
  const line = () => { if (at >= lines.length) throw new PmxFormatError(`ファイルが途中で終わっています（${at}行目）`); return lines[at++]; };
  const text = () => line().split("#")[0].trim();
  const numbers = () => line().split("#")[0].trim().split(/\s+/).filter((x) => x !== "").map(Number);
  const int = (max = lines.length) => { const [n] = numbers(); if (!Number.isInteger(n) || n > max) throw new PmxFormatError(`${at}行目の数値が不正です`); return n; };
  const vec = (): Vec3 => { const [x = 0, y = 0, z = 0] = numbers(); return [x, y, z]; };
  const bones = Array.from({ length: int() }, () => ({ name: text(), parent: int(), position: vec() }));
  const meshes = Array.from({ length: int() }, (): Mesh => {
    const name = text(), layers = int(), textures = Array.from({ length: int() }, () => { const path = text(); int(); return lastPart(path); });
    const mesh: Mesh = { name, textures, positions: [], normals: [], uvs: [], weights: [], indices: [] };
    const n = int();
    for (let i = 0; i < n; i++) {
      mesh.positions.push(...vec());
      mesh.normals.push(...vec());
      line();
      for (let k = 0; k < layers; k++) { const [u = 0, v = 0] = numbers(); if (k === 0) mesh.uvs.push(u, v); }
      if (layers === 0) mesh.uvs.push(0, 0);
      if (bones.length === 0) { mesh.weights.push([]); continue; }
      const ids = numbers(), weights = numbers();
      mesh.weights.push(ids.map((id, k) => [id, weights[k] ?? 0]));
    }
    const faces = int();
    for (let i = 0; i < faces; i++) mesh.indices.push(...vec());
    return mesh;
  });
  return { bones, meshes };
}

/** XPSの決まった名前と、MMDの標準ボーン。手前ほど優先する */
const roles: readonly (readonly [RegExp, string])[] = [
  [/^(?:root )?pelvis$/, "下半身"], [/^root hips$/, "下半身"], [/^spine lower$/, "上半身"], [/^spine middle$/, "上半身2"], [/^spine upper$/, "上半身3"], [/^head neck lower$/, "首"], [/^head neck upper$/, "頭"],
  ...([["left", "左"], ["right", "右"]] as const).flatMap(([en, s]): (readonly [RegExp, string])[] => [
    [new RegExp(`^head eyeball ${en}$`), `${s}目`],
    [new RegExp(`^arm ${en} shoulder 1$`), `${s}肩`], [new RegExp(`^arm ${en} shoulder 2$`), `${s}腕`], [new RegExp(`^arm ${en} elbow$`), `${s}ひじ`], [new RegExp(`^arm ${en} wrist$`), `${s}手首`],
    ...["親指", "人指", "中指", "薬指", "小指"].flatMap((finger, i) => [..."abc"].map((c, k): readonly [RegExp, string] => [new RegExp(`^arm ${en} finger ${i + 1}${c}$`), `${s}${finger}${"０１２３"[k + (i === 0 ? 0 : 1)]}`])),
    [new RegExp(`^leg ${en} thigh$`), `${s}足`], [new RegExp(`^leg ${en} knee$`), `${s}ひざ`], [new RegExp(`^leg ${en} ankle$`), `${s}足首`], [new RegExp(`^leg ${en} toes$`), `${s}つま先`],
  ]),
];

function rolesOf(bones: Raw["bones"]): (string | null)[] {
  const names = bones.map((b) => b.name.trim().toLowerCase()), found = names.map((name) => roles.find(([pattern]) => pattern.test(name))?.[1] ?? null);
  // 骨盤と腰の両方があるモデルでは、どちらも下半身にまとめる
  if (!found.includes("上半身2")) for (let i = 0; i < found.length; i++) if (found[i] === "上半身3") found[i] = "上半身2";
  return found;
}

/** 半透明で描く、レンダーグループの番号 */
const alphaGroups = new Set([6, 7, 8, 9, 12, 15, 18, 19, 20, 21, 23, 25, 27, 29, 31, 33, 37, 39, 41, 43]);

interface Part { readonly group: number; readonly name: string; readonly shown: boolean; readonly set: string | null }
/** メッシュの名前「番号_名前_反射_繰り返し_繰り返し」。名前の頭の + と - は、出し入れできる部品で、- は初めは見えない */
function partOf(mesh: string): Part {
  const m = /^(\d+)_(.*)$/.exec(mesh), full = (m ? m[2] : mesh).replace(/_-?[\d.]+_-?[\d.]+_-?[\d.]+(_.*)?$/, "");
  // 頂点が多いメッシュは、「body1nPart!」「body!2nPart!」「body!!」のように分けられている
  const split = /^(.*?)(!*)(\d+)nPart!?$/.exec(full), marks = split?.[2].length ?? 0;
  let name = full;
  if (marks > 0) name = split![1];
  else if (split && /1nPart!?$/.test(full)) name = full.replace(/1nPart!?$/, "");
  name = name.replace(/!+$/, "");
  const sign = /^[+-]/.exec(name)?.[0], bare = name.replace(/^[+-]/, "");
  return { group: m ? Number(m[1]) : 5, name: bare || mesh, shown: sign !== "-", set: sign ? bare.split(/[.|]/)[0] : null };
}

/** 書かれた名前のテクスチャを、実際にあるファイルから探す。.tga を .png に直して配られていることも多い */
function finder(siblings: readonly string[]): (name: string) => string | null {
  const images = siblings.filter((x) => /\.(png|tga|dds|bmp|jpe?g)$/i.test(x)), stem = (x: string) => x.toLowerCase().replace(/(\.(png|tga|dds|bmp|jpe?g))+$/, "");
  const exact = new Map(images.map((x) => [x.toLowerCase(), x])), loose = new Map(images.map((x) => [stem(x), x]));
  return (name) => exact.get(name.toLowerCase()) ?? loose.get(stem(name)) ?? null;
}

export function readXps(file: string, bytes: Uint8Array, siblings: readonly string[]): Source {
  const { bones, meshes } = /\.ascii$/i.test(file) ? readAscii(bytes) : readBinary(bytes), role = rolesOf(bones);
  const at = ([x, y, z]: Vec3): Vec3 => [x * unitsPerMeter, y * unitsPerMeter, -z * unitsPerMeter];
  const notes: { text: string; level: "info" | "warning" }[] = [];

  // 同じ部品が分かれたものは、1つの材質にまとめる。半透明は後ろへ
  const groups = new Map<string, { part: Part; texture: string; meshes: Mesh[] }>();
  for (const mesh of meshes) {
    const part = partOf(mesh.name), texture = mesh.textures[0] ?? "", key = JSON.stringify([part, texture]), known = groups.get(key);
    if (known) known.meshes.push(mesh); else groups.set(key, { part, texture, meshes: [mesh] });
  }
  const parts = [...groups.values()], late = (p: Part) => Number(alphaGroups.has(p.group));
  parts.sort((a, b) => late(a.part) - late(b.part));

  const find = finder(siblings), textures: string[] = [], missing = new Set<string>();
  const textureOf = (name: string): number => {
    if (name === "") return -1;
    const there = find(name), path = there ?? name;
    if (there === null) missing.add(name);
    if (!textures.includes(path)) textures.push(path);
    return textures.indexOf(path);
  };
  const total = meshes.reduce((n, m) => n + m.weights.length, 0), positions = new Float32Array(total * 3), normals = new Float32Array(total * 3), uvs = new Float32Array(total * 2);
  const weights: (readonly [number, number])[][] = [], indices: number[] = [], sets = new Map<string, number[]>();
  const materials = parts.map(({ part, texture, meshes: list }, k): Partial<PmxMaterial> => {
    const start = indices.length;
    for (const mesh of list) {
      const base = weights.length, n = mesh.weights.length;
      for (let i = 0; i < n; i++) {
        positions.set(at([mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]]), (base + i) * 3);
        normals.set([mesh.normals[i * 3], mesh.normals[i * 3 + 1], -mesh.normals[i * 3 + 2]], (base + i) * 3);
        uvs.set([mesh.uvs[i * 2], mesh.uvs[i * 2 + 1]], (base + i) * 2);
        weights.push(mesh.weights[i].filter(([bone, w]) => w > 0 && bone < bones.length));
      }
      // 鏡に映すと面の向きが逆になるが、XPSの表の向きはPMXと逆に書かれているので、並びはそのままでよい
      for (let i = 0; i + 2 < mesh.indices.length; i += 3) if (mesh.indices.slice(i, i + 3).every((x) => x >= 0 && x < n)) indices.push(base + mesh.indices[i], base + mesh.indices[i + 1], base + mesh.indices[i + 2]);
    }
    if (!part.shown) sets.set(part.set!, [...(sets.get(part.set!) ?? []), k]);
    const solid = !alphaGroups.has(part.group) && part.shown;
    return { name: part.name, nameEn: list[0].name, texture: textureOf(texture), diffuse: [1, 1, 1, part.shown ? 1 : 0], flags: solid ? 0x1e : part.shown ? 0x0e : 0, edgeSize: 0.5, indexCount: indices.length - start };
  });

  if (missing.size > 0) notes.push({ level: "warning", text: `見つからないテクスチャ（${missing.size}個）: ${[...missing].slice(0, 5).join("、")}` });
  if (sets.size > 0) notes.push({ level: "info", text: `初めは見えない部品${sets.size}組を透明にし、「表示」のモーフで出せるようにしました: ${[...sets.keys()].slice(0, 8).join("、")}` });
  notes.push({ level: "warning", text: "XPSには、表情のモーフと揺れものの設定がありません。要るものは作ってください" });
  return {
    name: file.replace(/\.(xps|mesh|mesh\.ascii)$/i, ""), comment: "", textures, materials, notes,
    bones: bones.map((b, i): SourceBone => ({ name: b.name, parent: b.parent, position: at(b.position), role: role[i] })),
    mesh: { positions, normals, uvs, weights, indices: Uint32Array.from(indices) },
    morphs: [...sets].map(([set, list]): SourceMorph => ({ name: `表示${set}`, nameEn: `show ${set}`, panel: 4, shape: { kind: "show", materials: list } })),
    sways: [], colliders: [], files: [],
  };
}
