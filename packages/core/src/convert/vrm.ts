/** VRM 0.x と 1.0 を読む。 */
import { PmxFormatError } from "../binary.ts";
import type { PmxMaterial, Vec3, Vec4 } from "../model.ts";
import { visibleFaces } from "./clear.ts";
import { Gltf } from "./gltf.ts";
import type { GltfPrimitive } from "./gltf.ts";
import { fileNameOf } from "./names.ts";
import { unitsPerMeter } from "./source.ts";
import type { Source, SourceBone, SourceCollider, SourceMorph, SourceSway } from "./source.ts";
import { multiply, transform } from "./vector.ts";
import type { Matrix } from "./vector.ts";

type Note = Source["notes"][number];
/** 0.x と 1.0 の違いを除いたもの */
interface Spec {
  /** 0.x は -Z 向き、1.0 は +Z 向き */
  readonly old: boolean;
  readonly title: string;
  readonly comment: string;
  readonly warnings: readonly string[];
  readonly human: ReadonlyMap<string, number>;
  readonly expressions: readonly { readonly name: string; readonly preset: string; readonly binds: readonly { readonly mesh: number; readonly target: number; readonly weight: number }[]; readonly colored: boolean }[];
  readonly springs: readonly { readonly name: string; readonly roots: readonly number[] | null; readonly joints: readonly number[]; readonly stiffness: number; readonly drag: number; readonly radius: number }[];
  readonly colliders: readonly { readonly node: number; readonly radius: number; readonly from: Vec3; readonly to: Vec3 }[];
  /** 輪郭と陰の色。色はsRGB */
  readonly looks: readonly { readonly outline: Vec3 | null; readonly shade: Vec3 | null; readonly matcap: number; readonly order: number }[];
}

const encode = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.min(v, 1) ** (1 / 2.4) - 0.055);
const srgb = ([r, g, b]: readonly number[]): Vec3 => [encode(r), encode(g), encode(b)];
const vec = (v: { x: number; y: number; z: number } | undefined): Vec3 => (v ? [v.x, v.y, v.z] : [0, 0, 0]);
const text = (label: string, value: unknown) => (value === undefined || value === "" ? [] : [`${label}: ${Array.isArray(value) ? value.join("、") : value}`]);

function readOld(gltf: Gltf): Spec {
  const vrm = gltf.json.extensions.VRM, meta = vrm.meta ?? {}, { materials = [] } = gltf.json;
  const nd = /ND|Prohibited/i.test(meta.licenseName ?? "") || /modification=(disallow|prohibited)/i.test(meta.otherPermissionUrl ?? "");
  return {
    old: true, title: meta.title || "", warnings: nd ? ["改変か再配布が認められていないモデルかもしれません。元のライセンスを確かめてください"] : [],
    comment: [...text("作者", meta.author), ...text("連絡先", meta.contactInformation), ...text("ライセンス", meta.licenseName), ...text("URL", meta.otherLicenseUrl || meta.otherPermissionUrl), ...text("使える人", meta.allowedUserName), ...text("暴力表現", meta.violentUssageName), ...text("性的表現", meta.sexualUssageName), ...text("商用利用", meta.commercialUssageName)].join("\r\n"),
    human: new Map((vrm.humanoid?.humanBones ?? []).map((b: any) => [b.bone, b.node])),
    expressions: (vrm.blendShapeMaster?.blendShapeGroups ?? []).map((g: any) => ({
      name: g.name ?? "", preset: g.presetName ?? "unknown", colored: (g.materialValues ?? []).length > 0,
      binds: (g.binds ?? []).map((b: any) => ({ mesh: b.mesh, target: b.index, weight: b.weight / 100 })),
    })),
    springs: (vrm.secondaryAnimation?.boneGroups ?? []).map((g: any) => ({ name: g.comment ?? "", roots: g.bones ?? [], joints: [], stiffness: g.stiffiness ?? 1, drag: g.dragForce ?? 0.4, radius: g.hitRadius ?? 0 })),
    // 0.x の位置は、Unityの座標（Zが逆）で書かれている
    colliders: (vrm.secondaryAnimation?.colliderGroups ?? []).flatMap((g: any) => (g.colliders ?? []).map((c: any) => { const [x, y, z] = vec(c.offset), at: Vec3 = [x, y, -z]; return { node: g.node, radius: c.radius, from: at, to: at }; })),
    looks: materials.map((_, i) => {
      const { floatProperties: f = {}, vectorProperties: v = {}, textureProperties: t = {}, renderQueue = 0, shader = "" } = vrm.materialProperties?.[i] ?? {}, toon = /MToon/i.test(shader);
      return { outline: toon && f._OutlineWidthMode > 0 && f._OutlineWidth > 0 ? (v._OutlineColor ?? [0, 0, 0]).slice(0, 3) : null, shade: toon && v._ShadeColor ? v._ShadeColor.slice(0, 3) : null, matcap: t._SphereAdd ?? -1, order: renderQueue };
    }),
  };
}

function readNew(gltf: Gltf): Spec {
  const { nodes, materials = [], extensions } = gltf.json, vrm = extensions.VRMC_vrm, meta = vrm.meta ?? {}, spring = extensions.VRMC_springBone ?? {};
  const mode: Record<string, unknown> = { ...vrm.expressions?.preset }, own: Record<string, unknown> = { ...vrm.expressions?.custom };
  const expression = (name: string, e: any, preset: string) => ({
    name, preset, colored: (e.materialColorBinds ?? []).length + (e.textureTransformBinds ?? []).length > 0,
    binds: (e.morphTargetBinds ?? []).flatMap((b: any) => (nodes[b.node]?.mesh === undefined ? [] : [{ mesh: nodes[b.node].mesh, target: b.index, weight: b.weight }])),
  });
  return {
    old: false, title: meta.name || "", warnings: meta.modification === "prohibited" ? ["改変が認められていないモデルです。元のライセンスを確かめてください"] : [],
    comment: [...text("作者", meta.authors), ...text("著作権", meta.copyrightInformation), ...text("連絡先", meta.contactInformation), ...text("ライセンス", meta.licenseUrl), ...text("改変", meta.modification), ...text("商用利用", meta.commercialUsage), ...text("クレジット", meta.creditNotation), ...text("再配布", meta.allowRedistribution)].join("\r\n"),
    human: new Map(Object.entries(vrm.humanoid?.humanBones ?? {}).map(([name, b]: [string, any]) => [name === "leftThumbProximal" || name === "rightThumbProximal" ? name.replace("Proximal", "Intermediate") : name.replace("ThumbMetacarpal", "ThumbProximal"), b.node])),
    expressions: [...Object.entries(mode).map(([name, e]) => expression(name, e, name)), ...Object.entries(own).map(([name, e]) => expression(name, e, "unknown"))],
    springs: (spring.springs ?? []).flatMap((s: any) => {
      const joints: any[] = s.joints ?? [], first = joints[0];
      return first ? [{ name: s.name ?? "", roots: null, joints: joints.map((j) => j.node), stiffness: first.stiffness ?? 1, drag: first.dragForce ?? 0.5, radius: first.hitRadius ?? 0 }] : [];
    }),
    colliders: (spring.colliders ?? []).flatMap((c: any) => {
      const s = c.shape?.capsule ?? c.shape?.sphere;
      return s ? [{ node: c.node, radius: s.radius ?? 0, from: s.offset ?? [0, 0, 0], to: s.tail ?? s.offset ?? [0, 0, 0] }] : [];
    }),
    looks: materials.map((m) => {
      const t = m.extensions?.VRMC_materials_mtoon;
      return { outline: t && t.outlineWidthMode && t.outlineWidthMode !== "none" && t.outlineWidthFactor > 0 ? srgb(t.outlineColorFactor ?? [0, 0, 0]) : null, shade: t ? srgb(t.shadeColorFactor ?? [1, 1, 1]) : null, matcap: t?.matcapTexture?.index ?? -1, order: t?.renderQueueOffsetNumber ?? 0 };
    }),
  };
}

/** VRMの人型ボーンと、MMDの標準ボーン */
const roles = new Map<string, string>([
  ["hips", "下半身"], ["spine", "上半身"], ["chest", "上半身2"], ["upperChest", "上半身3"], ["neck", "首"], ["head", "頭"],
  ...([["left", "左"], ["right", "右"]] as const).flatMap(([en, s]): [string, string][] => [
    [`${en}Eye`, `${s}目`], [`${en}Shoulder`, `${s}肩`], [`${en}UpperArm`, `${s}腕`], [`${en}LowerArm`, `${s}ひじ`], [`${en}Hand`, `${s}手首`],
    [`${en}UpperLeg`, `${s}足`], [`${en}LowerLeg`, `${s}ひざ`], [`${en}Foot`, `${s}足首`], [`${en}Toes`, `${s}つま先`],
    ...[["Thumb", "親指", "０１２"], ["Index", "人指", "１２３"], ["Middle", "中指", "１２３"], ["Ring", "薬指", "１２３"], ["Little", "小指", "１２３"]]
      .flatMap(([finger, name, n]) => ["Proximal", "Intermediate", "Distal"].map((joint, k): [string, string] => [`${en}${finger}${joint}`, `${s}${name}${n[k]}`])),
  ]),
]);

/** 決まった表情の、MMDでの名前と、出す場所（1 眉、2 目、3 口、4 その他） */
const faces: Readonly<Record<string, readonly [string, number]>> = {
  a: ["あ", 3], i: ["い", 3], u: ["う", 3], e: ["え", 3], o: ["お", 3], aa: ["あ", 3], ih: ["い", 3], ou: ["う", 3], ee: ["え", 3], oh: ["お", 3],
  blink: ["まばたき", 2], blink_l: ["ウィンク２", 2], blink_r: ["ｳｨﾝｸ２右", 2], blinkleft: ["ウィンク２", 2], blinkright: ["ｳｨﾝｸ２右", 2],
  joy: ["喜び", 4], angry: ["怒り顔", 4], sorrow: ["哀しみ", 4], fun: ["楽しい", 4], happy: ["喜び", 4], sad: ["哀しみ", 4], relaxed: ["楽しい", 4], surprised: ["驚き", 4], neutral: ["普通", 4],
};
/** VRoid Studio の表情の部品（Fcl_〜）のうち、MMDでよく使われる名前があるもの */
const pieces: Readonly<Record<string, string>> = {
  EYE_Close: "まばたき", EYE_Close_L: "ウィンク２", EYE_Close_R: "ｳｨﾝｸ２右", EYE_Joy: "笑い", EYE_Joy_L: "ウィンク", EYE_Joy_R: "ウィンク右", EYE_Surprised: "びっくり", EYE_Angry: "ｷﾘｯ", EYE_Highlight_Hide: "ハイライト消", EYE_HighlightHide: "ハイライト消",
  BRW_Angry: "怒り", BRW_Fun: "にこり", BRW_Joy: "眉喜び", BRW_Sorrow: "困る", BRW_Surprised: "上",
  MTH_A: "あ", MTH_I: "い", MTH_U: "う", MTH_E: "え", MTH_O: "お", MTH_Up: "口上", MTH_Down: "口下", MTH_Fun: "にやり", MTH_Joy: "ワ", MTH_Angry: "∧", MTH_Large: "口横広げ", MTH_Small: "口横狭め",
};
const panels: Readonly<Record<string, number>> = { BRW: 1, EYE: 2, MTH: 3, HA: 3 };

/** 陰の色を、トゥーンの画像（BMP）にする。上が光の当たる側、下が陰 */
function toonImage([r, g, b]: Vec3): Uint8Array {
  const size = 32, bytes = new Uint8Array(54 + size * size * 3), v = new DataView(bytes.buffer);
  bytes.set([0x42, 0x4d]);
  v.setUint32(2, bytes.length, true); v.setUint32(10, 54, true); v.setUint32(14, 40, true); v.setInt32(18, size, true); v.setInt32(22, size, true);
  v.setUint16(26, 1, true); v.setUint16(28, 24, true); v.setUint32(34, size * size * 3, true);
  for (let y = 0; y < size; y++) {
    // BMPは下の行から並ぶ
    const lit = Math.min(1, Math.max(0, (y - 13) / 4));
    for (let x = 0; x < size; x++) [b, g, r].forEach((c, k) => { bytes[54 + (y * size + x) * 3 + k] = Math.round(255 * (c + (1 - c) * lit)); });
  }
  return bytes;
}

export async function readVrm(file: string, bytes: Uint8Array): Promise<Source> {
  const gltf = new Gltf(bytes), { json } = gltf;
  const spec = json.extensions?.VRMC_vrm ? readNew(gltf) : json.extensions?.VRM ? readOld(gltf) : null;
  if (!spec) throw new PmxFormatError("VRMの情報がありません（ふつうの glTF には対応していません）");
  const notes: Note[] = spec.warnings.map((x) => ({ level: "warning", text: x }));
  const { parents, world } = gltf.placeNodes();
  const point = ([x, y, z]: Vec3): Vec3 => (spec.old ? [-x * unitsPerMeter, y * unitsPerMeter, z * unitsPerMeter] : [x * unitsPerMeter, y * unitsPerMeter, -z * unitsPerMeter]);
  const heading = ([x, y, z]: Vec3): Vec3 => (spec.old ? [-x, y, z] : [x, y, -z]);

  // ---- ボーン ----
  const role = new Map([...spec.human].flatMap(([name, node]) => (roles.has(name) ? [[node, roles.get(name)!] as const] : [])));
  const names = new Set(role.values());
  // 胸が1つだけのモデルでは、それを上半身2にする
  if (!names.has("上半身2")) for (const [node, name] of role) if (name === "上半身3") role.set(node, "上半身2");
  const sways = swaysOf(gltf, spec, parents, role), label = new Map<number, string>();
  const nth = new Map<string, number>();
  for (const { bones, title } of sways) { const n = (nth.get(title) ?? 0) + 1; nth.set(title, n); bones.forEach((b, k) => label.set(b, `${title}${n}_${k + 1}`)); }
  const bones = json.nodes.map((n, i): SourceBone => ({
    name: n.name || `node${i}`, parent: parents[i], position: point([world[i][12], world[i][13], world[i][14]]), role: role.get(i) ?? null, label: label.get(i), keep: label.has(i), follow: followOf(json.nodes, parents, i),
  }));

  // ---- 形 ----
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], weights: (readonly [number, number])[][] = [];
  const faceOf = new Map<number, number[]>(), blocks = new Map<string, { start: number; matrices: Matrix[] }>();
  /** メッシュと表情の番号ごとの、頂点の動き */
  const targets = new Map<string, { name: string; indices: number[]; values: number[] }>();
  json.nodes.forEach((node, at) => {
    if (node.mesh === undefined) return;
    const mesh = json.meshes![node.mesh], skin = node.skin === undefined ? null : json.skins![node.skin];
    const inverse = skin?.inverseBindMatrices === undefined ? null : gltf.read(skin.inverseBindMatrices);
    const joints = skin?.joints.map((j, k) => (inverse ? multiply(world[j], [...inverse.subarray(k * 16, k * 16 + 16)]) : world[j]));
    for (const p of mesh.primitives) {
      if ((p.mode ?? 4) !== 4) continue;
      const key = JSON.stringify([at, p.attributes, p.targets]);
      let block = blocks.get(key);
      if (!block) blocks.set(key, block = addBlock(node.mesh, mesh, p, skin, joints, at));
      const list = p.indices === undefined ? Array.from({ length: block.matrices.length }, (_, i) => i) : gltf.read(p.indices), to = faceOf.get(p.material ?? -1) ?? [];
      faceOf.set(p.material ?? -1, to);
      // 鏡に映すので、面の向きを逆にする
      for (let i = 0; i + 2 < list.length; i += 3) if (Math.max(list[i], list[i + 1], list[i + 2]) < block.matrices.length) to.push(block.start + list[i], block.start + list[i + 2], block.start + list[i + 1]);
    }
  });
  function addBlock(meshIndex: number, mesh: NonNullable<typeof json.meshes>[number], p: GltfPrimitive, skin: { readonly joints: readonly number[] } | null, joints: Matrix[] | undefined, at: number): { start: number; matrices: Matrix[] } {
    const start = weights.length, position = gltf.read(p.attributes.POSITION), n = position.length / 3;
    const normal = p.attributes.NORMAL === undefined ? null : gltf.read(p.attributes.NORMAL), uv = p.attributes.TEXCOORD_0 === undefined ? null : gltf.read(p.attributes.TEXCOORD_0);
    const ids = [0, 1].flatMap((k) => (p.attributes[`JOINTS_${k}`] === undefined || p.attributes[`WEIGHTS_${k}`] === undefined ? [] : [[gltf.read(p.attributes[`JOINTS_${k}`]), gltf.read(p.attributes[`WEIGHTS_${k}`])] as const]));
    const matrices: Matrix[] = [];
    for (let i = 0; i < n; i++) {
      const own = skin && joints ? ids.flatMap(([j, w]) => [0, 1, 2, 3].flatMap((k): [number, number][] => (w[i * 4 + k] > 0 && j[i * 4 + k] < joints.length ? [[j[i * 4 + k], w[i * 4 + k]]] : []))) : [];
      const all = own.reduce((sum, [, w]) => sum + w, 0);
      const m = all > 0 && joints ? (own.length === 1 ? joints[own[0][0]] : own.reduce((sum, [j, w]) => { for (let k = 0; k < 16; k++) sum[k] += joints[j][k] * w / all; return sum; }, new Array<number>(16).fill(0))) : world[at];
      matrices.push(m);
      positions.push(...point(transform(m, [position[i * 3], position[i * 3 + 1], position[i * 3 + 2]], 1)));
      const d = normal ? heading(transform(m, [normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2]], 0)) : [0, 0, -1], size = Math.hypot(...d) || 1;
      normals.push(d[0] / size, d[1] / size, d[2] / size);
      uvs.push(uv?.[i * 2] ?? 0, uv?.[i * 2 + 1] ?? 0);
      weights.push(all > 0 ? own.map(([j, w]) => [skin!.joints[j], w] as const) : [[at, 1]]);
    }
    p.targets?.forEach((t, k) => {
      if (t.POSITION === undefined) return;
      const moved = gltf.read(t.POSITION), id = `${meshIndex}/${k}`, made = targets.get(id) ?? { name: String((mesh.extras?.targetNames ?? p.extras?.targetNames)?.[k] ?? `${mesh.name ?? "mesh"}_${k}`), indices: [], values: [] };
      targets.set(id, made);
      for (let i = 0; i < n; i++) {
        const d: Vec3 = [moved[i * 3], moved[i * 3 + 1], moved[i * 3 + 2]];
        if (Math.abs(d[0]) + Math.abs(d[1]) + Math.abs(d[2]) < 1e-6) continue;
        made.indices.push(start + i);
        made.values.push(...point(transform(matrices[i], d, 0)));
      }
    });
    return { start, matrices };
  }

  // ---- 材質 ----
  const textures: string[] = [], files: { path: string; bytes: Uint8Array }[] = [], placed = new Map<number, number>(), toons = new Map<string, number>(), taken = new Set<string>();
  const addFile = (name: string, ext: string, content: Uint8Array): number => {
    let path = `tex\\${name}.${ext}`;
    for (let n = 2; taken.has(path.toLowerCase()); n++) path = `tex\\${name}_${n}.${ext}`;
    taken.add(path.toLowerCase());
    files.push({ path, bytes: content });
    return textures.push(path) - 1;
  };
  const textureOf = (index: number | undefined): number => {
    const source = index === undefined ? undefined : json.textures?.[index]?.source, image = source === undefined ? undefined : json.images?.[source];
    if (source === undefined || !image || image.bufferView === undefined) return -1;
    const known = placed.get(source);
    if (known !== undefined) return known;
    const made = addFile(fileNameOf(image.name || `image${source}`).replace(/\.(png|jpe?g)$/i, ""), image.mimeType === "image/jpeg" ? "jpg" : image.mimeType === "image/webp" ? "webp" : "png", gltf.chunk(image.bufferView));
    placed.set(source, made);
    return made;
  };
  let cleared = 0;
  for (const [i, face] of faceOf) {
    const m = json.materials?.[i], source = json.textures?.[m?.pbrMetallicRoughness?.baseColorTexture?.index ?? -1]?.source, image = json.images?.[source ?? -1];
    if (!m || (m.alphaMode ?? "OPAQUE") === "OPAQUE" || image?.bufferView === undefined) continue;
    const seen = await visibleFaces(gltf.chunk(image.bufferView), m.alphaMode === "MASK" ? (m.alphaCutoff ?? 0.5) * 255 : 3);
    if (!seen) continue;
    const left: number[] = [];
    for (let k = 0; k + 2 < face.length; k += 3) { const three = [face[k], face[k + 1], face[k + 2]]; if (seen(three.map((v) => [uvs[v * 2], uvs[v * 2 + 1]] as const))) left.push(...three); }
    cleared += (face.length - left.length) / 3;
    if (left.length > 0) faceOf.set(i, left); else faceOf.delete(i);
  }
  if (cleared > 0) notes.push({ level: "info", text: `模様が透明で見えない面${cleared}枚を除きました。残すと、MMDでは輪郭だけが描かれます` });

  const ranks: Readonly<Record<string, number>> = { OPAQUE: 0, MASK: 1, BLEND: 2 };
  const order = [...faceOf.keys()].map((i) => ({ i, rank: ranks[json.materials?.[i]?.alphaMode ?? "OPAQUE"] ?? 0, queue: spec.looks[i]?.order ?? 0 })).sort((a, b) => a.rank - b.rank || (a.rank === 2 ? a.queue - b.queue : 0) || a.i - b.i);
  const indices = new Uint32Array(order.reduce((n, { i }) => n + faceOf.get(i)!.length, 0));
  let filled = 0;
  const materials = order.map(({ i, rank }): Partial<PmxMaterial> => {
    const m = json.materials?.[i] ?? {}, look = spec.looks[i], face = faceOf.get(i)!, base = m.pbrMetallicRoughness?.baseColorFactor ?? [1, 1, 1, 1], color = srgb(base);
    indices.set(face, filled);
    filled += face.length;
    const matcap = json.textures?.[look?.matcap ?? -1]?.source, sphere = matcap === undefined || /none/i.test(json.images?.[matcap]?.name ?? "") ? -1 : textureOf(look!.matcap);
    let toon = -1;
    if (look?.shade) {
      const shade = look.shade.map((c, k) => Math.round(Math.min(1, c / Math.max(color[k], 0.01)) * 255) / 255) as unknown as Vec3, key = shade.join();
      toon = toons.get(key) ?? addFile(`toon${toons.size + 1}`, "bmp", toonImage(shade));
      toons.set(key, toon);
    }
    const edge = look?.outline && rank < 2, original = m.name || `材質${i + 1}`;
    return {
      name: original.replace(/ \(Instance\)$/, "").replace(/^[A-Z]\d\d_\d{3}_\d\d_/, ""), nameEn: original, texture: textureOf(m.pbrMetallicRoughness?.baseColorTexture?.index),
      diffuse: [...color, base[3]] as unknown as Vec4, ambient: [color[0] / 2, color[1] / 2, color[2] / 2], flags: (m.doubleSided ? 1 : 0) | (rank < 2 ? 0x0e : 0) | (edge ? 0x10 : 0),
      edgeColor: [...(look?.outline ?? [0, 0, 0]), 1] as unknown as Vec4, edgeSize: 0.5, sphereTexture: sphere, sphereMode: sphere < 0 ? 0 : 2, ...(toon < 0 ? {} : { sharedToon: false, toon }), indexCount: face.length,
    };
  });

  const morphs = morphsOf(spec, targets);
  if (spec.expressions.some((e) => e.colored)) notes.push({ level: "warning", text: "色や模様を変える表情は、形の動きだけを読みました" });
  if (sways.length > 0) notes.push({ level: "info", text: `揺れもの${sways.length}列に、剛体とジョイントを付けました。硬さは元の設定からの見当です` });
  notes.push({ level: "info", text: "法線マップと発光は、PMXに入らないため読んでいません" });
  return {
    name: spec.title || file.replace(/\.vrm$/i, ""), comment: spec.comment, bones, textures, materials, morphs, sways, files, notes,
    mesh: { positions: Float32Array.from(positions), normals: Float32Array.from(normals), uvs: Float32Array.from(uvs), weights, indices },
    colliders: spec.colliders.map((c): SourceCollider => ({ bone: c.node, radius: c.radius * unitsPerMeter, from: point(transform(world[c.node], c.from, 1)), to: point(transform(world[c.node], c.to, 1)) })),
  };
}

function swaysOf({ json: { nodes } }: Gltf, spec: Spec, parents: readonly number[], role: ReadonlyMap<number, string>): (SourceSway & { readonly title: string })[] {
  const used = new Set<number>(role.keys()), out: (SourceSway & { title: string })[] = [];
  for (const s of spec.springs) {
    const starts = s.roots ?? s.joints.slice(0, 1);
    for (const start of starts) {
      const list: number[] = [], follow = (i: number) => { if (used.has(i) || !nodes[i]) return; used.add(i); list.push(i); nodes[i].children?.forEach(follow); };
      if (s.roots) follow(start); else for (const j of s.joints) if (!used.has(j)) { used.add(j); list.push(j); }
      // 先を示すだけの末端は、ボーンにしない
      const real = list.filter((i) => !(/_end\b|_end$/i.test(nodes[i].name ?? "") && list.includes(parents[i])) && !(!s.roots && i === s.joints[s.joints.length - 1] && list.length > 1));
      if (real.length === 0) continue;
      const words = `${s.name} ${nodes[start]?.name ?? ""}`, kind = /hair|髪/i.test(words) ? "hair" : /skirt|coat|スカート/i.test(words) ? "skirt" : "other";
      const side = /(^|_)L(_|$)/.test(nodes[start]?.name ?? "") ? "左" : /(^|_)R(_|$)/.test(nodes[start]?.name ?? "") ? "右" : "";
      const title = kind === "hair" ? "髪" : /bust|breast|胸/i.test(words) ? `${side}胸` : /skirt|スカート/i.test(words) ? "スカート" : /coat/i.test(words) ? "コート" : `${side}${s.name.slice(0, 8) || "揺れ"}`;
      out.push({ bones: real, kind, stiffness: s.stiffness, drag: s.drag, radius: s.radius * unitsPerMeter, title });
    }
  }
  return out;
}

/** 1.0 の「ほかのノードに合わせて動く」指定。PMXの回転付与で近いものにする */
function followOf(nodes: Gltf["json"]["nodes"], parents: readonly number[], i: number): SourceBone["follow"] {
  const c = nodes[i].extensions?.VRMC_node_constraint?.constraint, one = c?.roll ?? c?.rotation;
  if (one) return { bone: one.source, ratio: one.weight ?? 1, twist: !!c.roll };
  // 相手の方を向く指定は、相手の親（太ももなど）と同じだけ回せば、ほぼ同じになる
  return c?.aim ? { bone: parents[c.aim.source], ratio: c.aim.weight ?? 1, twist: false } : undefined;
}

function morphsOf(spec: Spec, targets: ReadonlyMap<string, { readonly name: string; readonly indices: readonly number[]; readonly values: readonly number[] }>): SourceMorph[] {
  const morphs: SourceMorph[] = [], at = new Map<string, number>(), named = new Set<string>();
  /** 1つの部品だけでできている表情。部品のほうに、その名前を付ける */
  const direct = new Map<string, readonly [string, number]>(), rest: Spec["expressions"][number][] = [];
  for (const e of spec.expressions) {
    const [bind] = e.binds, id = bind && `${bind.mesh}/${bind.target}`, face = faces[e.preset.toLowerCase()] ?? faces[e.name.toLowerCase()] ?? ([e.name || "表情", 4] as const);
    if (e.binds.length === 0 || (targets.get(id)?.indices.length === 0 && e.binds.length === 1)) continue;
    named.add(face[0]);
    if (e.binds.length === 1 && bind.weight === 1 && targets.has(id) && !direct.has(id)) direct.set(id, face); else rest.push(e);
  }
  for (const [id, t] of targets) {
    if (t.indices.length === 0) continue;
    const piece = /Fcl_(.+)$/i.exec(t.name)?.[1], short = piece ?? t.name.split(".").pop()!, known = direct.get(id) ?? (piece && Object.hasOwn(pieces, piece) && !named.has(pieces[piece]) ? [pieces[piece], panels[piece.split("_")[0]] ?? 4] as const : null);
    if (known) named.add(known[0]);
    at.set(id, morphs.length);
    morphs.push({ name: known?.[0] ?? short, nameEn: t.name, panel: known?.[1] ?? panels[short.split("_")[0].toUpperCase()] ?? 4, shape: { kind: "vertex", indices: Int32Array.from(t.indices), values: Float32Array.from(t.values) } });
  }
  for (const e of rest) {
    const [name, panel] = faces[e.preset.toLowerCase()] ?? faces[e.name.toLowerCase()] ?? [e.name || "表情", 4];
    const parts = e.binds.flatMap((b) => { const morph = at.get(`${b.mesh}/${b.target}`); return morph === undefined ? [] : [{ morph, weight: b.weight }]; });
    if (parts.length > 0) morphs.push({ name, nameEn: e.name, panel, shape: { kind: "group", parts } });
  }
  return morphs;
}
