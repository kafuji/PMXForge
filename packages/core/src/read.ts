import { BinaryReader, PmxFormatError, readText } from "./binary.ts";
import { BoneFlag, WeightType } from "./model.ts";
import type {
  IndexSizes, PmxBone, PmxDisplayFrame, PmxHeader, PmxJoint, PmxMaterial, PmxModel, PmxMorph, PmxRigidBody, PmxVertices,
} from "./model.ts";

export function readPmx(bytes: Uint8Array): PmxModel {
  const r = new BinaryReader(bytes);
  if (bytes.length < 9 || String.fromCharCode(...bytes.subarray(0, 4)) !== "PMX ") {
    throw new PmxFormatError("PMXファイルではありません");
  }
  r.offset = 4;
  const header = readHeader(r);
  const { encoding, indexSizes: size } = header;
  const text = () => readText(r, encoding);

  const info = { name: text(), nameEn: text(), comment: text(), commentEn: text(), effect: "", effectShow: "" };
  const vertices = readVertices(r, header);

  const indexCount = r.count(size.vertex);
  const indices = new Uint32Array(indexCount);
  for (let i = 0; i < indexCount; i++) indices[i] = r.vertexIndex(size.vertex);

  const list = <T>(minBytes: number, read: () => T): T[] => {
    const n = r.count(minBytes);
    const items = new Array<T>(n);
    for (let i = 0; i < n; i++) items[i] = read();
    return items;
  };

  const model: PmxModel = {
    header,
    info,
    vertices,
    indices,
    textures: list(4, text),
    materials: list(80, () => readMaterial(r, text, size)),
    bones: list(28, () => readBone(r, text, size)),
    morphs: list(14, () => readMorph(r, text, size)),
    displayFrames: list(13, (): PmxDisplayFrame => ({
      name: text(),
      nameEn: text(),
      special: r.u8() !== 0,
      items: list(2, () => {
        const kind = r.u8() === 0 ? "bone" as const : "morph" as const;
        return { kind, index: r.index(kind === "bone" ? size.bone : size.morph) };
      }),
    })),
    rigidBodies: list(69, (): PmxRigidBody => ({
      name: text(), nameEn: text(),
      bone: r.index(size.bone), group: r.u8(), collisionMask: r.u16(), shape: r.u8(),
      size: r.vec3(), position: r.vec3(), rotation: r.vec3(),
      mass: r.f32(), linearDamping: r.f32(), angularDamping: r.f32(), restitution: r.f32(), friction: r.f32(),
      mode: r.u8(),
    })),
    joints: list(107, (): PmxJoint => ({
      name: text(), nameEn: text(),
      type: r.u8(), bodyA: r.index(size.rigidBody), bodyB: r.index(size.rigidBody),
      position: r.vec3(), rotation: r.vec3(),
      linearMin: r.vec3(), linearMax: r.vec3(), angularMin: r.vec3(), angularMax: r.vec3(),
      linearSpring: r.vec3(), angularSpring: r.vec3(),
    })),
    tail: r.raw(bytes.length - r.offset),
  };
  return model;
}

function readHeader(r: BinaryReader): PmxHeader {
  const raw = r.f32();
  const version = raw === 2 ? 2 : Math.abs(raw - 2.1) < 1e-5 ? 2.1 : null;
  if (version === null) throw new PmxFormatError(`対応していないPMXバージョンです: ${raw}`);
  const count = r.u8();
  if (count < 8) throw new PmxFormatError(`ヘッダーの設定が不足しています（${count}個）`);
  const g = Array.from(r.raw(count));
  if (g[0] > 1) throw new PmxFormatError(`文字コードの指定が不正です: ${g[0]}`);
  if (g[1] > 4) throw new PmxFormatError(`追加UV数が不正です: ${g[1]}`);
  for (const s of g.slice(2, 8)) {
    if (s !== 1 && s !== 2 && s !== 4) throw new PmxFormatError(`番号のバイト幅が不正です: ${s}`);
  }
  const indexSizes: IndexSizes = { vertex: g[2], texture: g[3], material: g[4], bone: g[5], morph: g[6], rigidBody: g[7] };
  return { version, encoding: g[0] as 0 | 1, additionalUvCount: g[1], indexSizes, extraGlobals: g.slice(8) };
}

function readVertices(r: BinaryReader, header: PmxHeader): PmxVertices {
  const uvFloats = header.additionalUvCount * 4;
  const boneSize = header.indexSizes.bone;
  const count = r.count(37 + uvFloats * 4 + boneSize);
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  const additionalUvs = new Float32Array(count * uvFloats);
  const weightTypes = new Uint8Array(count);
  const boneIndices = new Int32Array(count * 4).fill(-1);
  const boneWeights = new Float32Array(count * 4);
  const edgeScales = new Float32Array(count);
  let sdef: Float32Array | null = null;

  for (let i = 0; i < count; i++) {
    r.floats(positions, i * 3, 3);
    r.floats(normals, i * 3, 3);
    r.floats(uvs, i * 2, 2);
    r.floats(additionalUvs, i * uvFloats, uvFloats);
    const type = r.u8();
    weightTypes[i] = type;
    const b = i * 4;
    switch (type) {
      case WeightType.BDEF1:
        boneIndices[b] = r.index(boneSize);
        boneWeights[b] = 1;
        break;
      case WeightType.BDEF2:
      case WeightType.SDEF:
        boneIndices[b] = r.index(boneSize);
        boneIndices[b + 1] = r.index(boneSize);
        boneWeights[b] = r.f32();
        boneWeights[b + 1] = 1 - boneWeights[b];
        if (type === WeightType.SDEF) {
          sdef ??= new Float32Array(count * 9);
          r.floats(sdef, i * 9, 9);
        }
        break;
      case WeightType.BDEF4:
      case WeightType.QDEF:
        for (let k = 0; k < 4; k++) boneIndices[b + k] = r.index(boneSize);
        r.floats(boneWeights, b, 4);
        break;
      default:
        throw new PmxFormatError(`頂点 ${i} のウェイト方式が不正です: ${type}`);
    }
    edgeScales[i] = r.f32();
  }
  return { count, positions, normals, uvs, additionalUvs, weightTypes, boneIndices, boneWeights, sdef, edgeScales };
}

function readMaterial(r: BinaryReader, text: () => string, size: IndexSizes): PmxMaterial {
  const head = {
    name: text(), nameEn: text(),
    diffuse: r.vec4(), specular: r.vec3(), specularPower: r.f32(), ambient: r.vec3(),
    flags: r.u8(), edgeColor: r.vec4(), edgeSize: r.f32(),
    texture: r.index(size.texture), sphereTexture: r.index(size.texture), sphereMode: r.u8(),
  };
  const sharedToon = r.u8() !== 0;
  return {
    ...head,
    sharedToon,
    toon: sharedToon ? r.u8() : r.index(size.texture),
    memo: text(), surface: "", surfaceStrength: 1, blend: "", emission: false, emissionColor: [1, 1, 1], emissionIntensity: 1, effect: "", effectShow: "",
    indexCount: r.i32(),
  };
}

function readBone(r: BinaryReader, text: () => string, size: IndexSizes): PmxBone {
  const name = text(), nameEn = text(), position = r.vec3();
  const parent = r.index(size.bone), layer = r.i32(), flags = r.u16();
  const has = (flag: number) => (flags & flag) !== 0;
  const tailBone = has(BoneFlag.TailIsBone) ? r.index(size.bone) : null;
  const tailOffset = tailBone === null ? r.vec3() : null;
  const inherit = has(BoneFlag.InheritRotation | BoneFlag.InheritTranslation)
    ? { parent: r.index(size.bone), ratio: r.f32() } : null;
  const fixedAxis = has(BoneFlag.FixedAxis) ? r.vec3() : null;
  const localAxis = has(BoneFlag.LocalAxis) ? { x: r.vec3(), z: r.vec3() } : null;
  const externalParentKey = has(BoneFlag.ExternalParent) ? r.i32() : null;
  let ik: PmxBone["ik"] = null;
  if (has(BoneFlag.Ik)) {
    const target = r.index(size.bone), loopCount = r.i32(), limitAngle = r.f32();
    const n = r.count(size.bone + 1);
    const links = Array.from({ length: n }, () => ({
      bone: r.index(size.bone),
      limit: r.u8() !== 0 ? { min: r.vec3(), max: r.vec3() } : null,
    }));
    ik = { target, loopCount, limitAngle, links };
  }
  return { name, nameEn, position, parent, layer, flags, tailBone, tailOffset, inherit, fixedAxis, localAxis, externalParentKey, ik };
}

function readMorph(r: BinaryReader, text: () => string, size: IndexSizes): PmxMorph {
  const base = { name: text(), nameEn: text(), panel: r.u8() };
  const type = r.u8();
  switch (type) {
    case 0: case 9: {
      const n = r.count(size.morph + 4);
      return { ...base, type, offsets: Array.from({ length: n }, () => ({ morph: r.index(size.morph), weight: r.f32() })) };
    }
    case 1: case 3: case 4: case 5: case 6: case 7: {
      const width = type === 1 ? 3 : 4;
      const n = r.count(size.vertex + width * 4);
      const indices = new Int32Array(n), values = new Float32Array(n * width);
      for (let i = 0; i < n; i++) {
        indices[i] = r.vertexIndex(size.vertex);
        r.floats(values, i * width, width);
      }
      return { ...base, type, offsets: { indices, values } };
    }
    case 2: {
      const n = r.count(size.bone + 28);
      return {
        ...base, type,
        offsets: Array.from({ length: n }, () => ({ bone: r.index(size.bone), translation: r.vec3(), rotation: r.vec4() })),
      };
    }
    case 8: {
      const n = r.count(size.material + 113);
      return {
        ...base, type,
        offsets: Array.from({ length: n }, () => ({
          material: r.index(size.material), operation: r.u8(),
          diffuse: r.vec4(), specular: r.vec3(), specularPower: r.f32(), ambient: r.vec3(),
          edgeColor: r.vec4(), edgeSize: r.f32(),
          textureTint: r.vec4(), sphereTint: r.vec4(), toonTint: r.vec4(),
        })),
      };
    }
    case 10: {
      const n = r.count(size.rigidBody + 25);
      return {
        ...base, type,
        offsets: Array.from({ length: n }, () => ({
          rigidBody: r.index(size.rigidBody), local: r.u8() !== 0, velocity: r.vec3(), torque: r.vec3(),
        })),
      };
    }
    default:
      throw new PmxFormatError(`モーフ「${base.name}」の種類が不正です: ${type}`);
  }
}
