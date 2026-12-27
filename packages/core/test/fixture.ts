/** 実モデルに無い要素（PMX 2.1、UTF-8、QDEF、追加UVモーフなど）まで含む小さなモデル。 */
import { itemDefaults } from "../src/index.ts";
import type { PmxModel } from "../src/index.ts";

const f = Math.fround;

export function makeModel(options: { version?: 2 | 2.1; encoding?: 0 | 1 } = {}): PmxModel {
  const version = options.version ?? 2, v21 = version === 2.1;
  const types = v21 ? [0, 1, 2, 3, 4, 0] : [0, 1, 2, 3, 0, 0];
  const n = types.length;
  const boneIndices = new Int32Array(n * 4).fill(-1), boneWeights = new Float32Array(n * 4);
  types.forEach((t, i) => {
    const used = t === 0 ? 1 : t === 1 || t === 3 ? 2 : 4;
    for (let k = 0; k < used; k++) { boneIndices[i * 4 + k] = k % 3; boneWeights[i * 4 + k] = used === 1 ? 1 : f(1 / used); }
  });
  const seq = (len: number) => Float32Array.from({ length: len }, (_, i) => f(i * 0.1));
  const { materials: mat, bones: bone, rigidBodies: body, joints: joint } = itemDefaults;
  return {
    header: {
      version, encoding: options.encoding ?? 0, additionalUvCount: 1, extraGlobals: [],
      indexSizes: { vertex: 1, texture: 1, material: 1, bone: 1, morph: 1, rigidBody: 1 },
    },
    info: { name: "テスト𠮷", nameEn: "test", comment: "一行目\r\n二行目", commentEn: "", effect: "", effectShow: "" },
    vertices: {
      count: n, positions: seq(n * 3), normals: seq(n * 3), uvs: seq(n * 2), additionalUvs: seq(n * 4),
      weightTypes: Uint8Array.from(types), boneIndices, boneWeights,
      sdef: Float32Array.from({ length: n * 9 }, (_, i) => (types[Math.floor(i / 9)] === 3 ? f(i * 0.1) : 0)),
      edgeScales: seq(n),
    },
    indices: Uint32Array.from([0, 1, 2, 1, 2, 3, 2, 3, 4]),
    textures: ["tex\\body.png", "tex\\toon.bmp", "未使用.png"],
    materials: [
      { ...mat, name: "肌", texture: 0, indexCount: 3 },
      { ...mat, name: "髪", texture: 0, sphereTexture: 1, sharedToon: false, toon: 1, indexCount: 3 },
      { ...mat, name: "服", indexCount: 3 },
    ],
    bones: [
      { ...bone, name: "センター" },
      { ...bone, name: "上半身", parent: 0, flags: bone.flags | 1, tailBone: 2, tailOffset: null },
      { ...bone, name: "頭", parent: 1, flags: bone.flags | 0x2f00, inherit: { parent: 0, ratio: f(0.5) }, fixedAxis: [1, 0, 0], localAxis: { x: [1, 0, 0], z: [0, 0, 1] }, externalParentKey: 3 },
      {
        ...bone, name: "足IK", parent: 0, flags: bone.flags | 0x20,
        ik: { target: 2, loopCount: 40, limitAngle: 2, links: [{ bone: 1, limit: { min: [-3, 0, 0], max: [0, 0, 0] } }, { bone: 0, limit: null }] },
      },
    ],
    morphs: [
      { name: "まばたき", nameEn: "blink", panel: 2, type: 1, offsets: { indices: Int32Array.from([0, 5]), values: seq(6) } },
      { name: "UV", nameEn: "", panel: 4, type: 3, offsets: { indices: Int32Array.from([1]), values: seq(4) } },
      { name: "追加UV", nameEn: "", panel: 4, type: 4, offsets: { indices: Int32Array.from([2]), values: seq(4) } },
      { name: "ボーン", nameEn: "", panel: 4, type: 2, offsets: [{ bone: 2, translation: [0, 1, 0], rotation: [0, 0, 0, 1] }] },
      {
        name: "照れ", nameEn: "", panel: 4, type: 8, offsets: [-1, 1].map((material) => ({
          material, operation: 1, diffuse: [0, 0, 0, 0], specular: [0, 0, 0], specularPower: 0, ambient: [0, 0, 0],
          edgeColor: [0, 0, 0, 0], edgeSize: 0, textureTint: [0, 0, 0, 0], sphereTint: [0, 0, 0, 0], toonTint: [0, 0, 0, 0],
        } as const)),
      },
      { name: "笑い", nameEn: "", panel: 3, type: 0, offsets: [{ morph: 0, weight: 1 }, { morph: 3, weight: 0.5 }] },
      ...(v21 ? [
        { name: "フリップ", nameEn: "", panel: 4, type: 9 as const, offsets: [{ morph: 0, weight: 1 }] },
        { name: "インパルス", nameEn: "", panel: 4, type: 10 as const, offsets: [{ rigidBody: 1, local: true, velocity: [0, 1, 0] as const, torque: [0, 0, 1] as const }] },
      ] : []),
    ],
    displayFrames: [
      { name: "Root", nameEn: "Root", special: true, items: [{ kind: "bone", index: 0 }] },
      { name: "表情", nameEn: "Exp", special: true, items: [{ kind: "morph", index: 0 }, { kind: "morph", index: 5 }] },
      { name: "体", nameEn: "", special: false, items: [{ kind: "bone", index: 1 }, { kind: "bone", index: 2 }] },
    ],
    rigidBodies: [
      { ...body, name: "頭", bone: 2 },
      { ...body, name: "髪1", bone: 2, mode: 1 },
      { ...body, name: "髪2", bone: 2, mode: 1 },
    ],
    joints: [
      { ...joint, name: "J1", bodyA: 0, bodyB: 1, linearSpring: [0, 0, 100] },
      { ...joint, name: "J2", bodyA: 1, bodyB: 2 },
    ],
    tail: v21 ? Uint8Array.from([0, 0, 0, 0]) : new Uint8Array(0),
  };
}
