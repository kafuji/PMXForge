import { BinaryWriter, writeText } from "./binary.ts";
import { WeightType } from "./model.ts";
import type { IndexSizes, PmxModel, PmxMorph } from "./model.ts";

/** 頂点番号だけ1・2バイトのとき符号なし。それ以外は -1 を表すため符号付き。 */
function fitIndexSize(current: number, count: number, unsigned: boolean): number {
  const needed = count <= (unsigned ? 0x100 : 0x80) ? 1 : count <= (unsigned ? 0x10000 : 0x8000) ? 2 : 4;
  return Math.max(current, needed);
}

export function resolveIndexSizes(m: PmxModel): IndexSizes {
  const s = m.header.indexSizes;
  return {
    vertex: fitIndexSize(s.vertex, m.vertices.count, true),
    texture: fitIndexSize(s.texture, m.textures.length, false),
    material: fitIndexSize(s.material, m.materials.length, false),
    bone: fitIndexSize(s.bone, m.bones.length, false),
    morph: fitIndexSize(s.morph, m.morphs.length, false),
    rigidBody: fitIndexSize(s.rigidBody, m.rigidBodies.length, false),
  };
}

export function writePmx(m: PmxModel): Uint8Array<ArrayBuffer> {
  const { header, vertices: v } = m;
  const size = resolveIndexSizes(m);
  if (m.tail.length > 0 && JSON.stringify(size) !== JSON.stringify(header.indexSizes)) {
    throw new Error("ソフトボディを含むPMX 2.1では、番号のバイト幅が変わるほど要素を増やせません");
  }
  const w = new BinaryWriter(v.count * (64 + header.additionalUvCount * 16) + m.indices.length * size.vertex + 1_000_000);
  const text = (s: string) => writeText(w, header.encoding, s);

  w.raw(new Uint8Array([0x50, 0x4d, 0x58, 0x20]));
  w.f32(header.version);
  w.u8(8 + header.extraGlobals.length);
  for (const g of [
    header.encoding, header.additionalUvCount,
    size.vertex, size.texture, size.material, size.bone, size.morph, size.rigidBody, ...header.extraGlobals,
  ]) w.u8(g);
  text(m.info.name); text(m.info.nameEn); text(m.info.comment); text(m.info.commentEn);

  const uvFloats = header.additionalUvCount * 4;
  w.i32(v.count);
  for (let i = 0; i < v.count; i++) {
    w.floats(v.positions, i * 3, 3);
    w.floats(v.normals, i * 3, 3);
    w.floats(v.uvs, i * 2, 2);
    w.floats(v.additionalUvs, i * uvFloats, uvFloats);
    const type = v.weightTypes[i], b = i * 4;
    w.u8(type);
    if (type === WeightType.BDEF1) {
      w.index(size.bone, v.boneIndices[b]);
    } else if (type === WeightType.BDEF2 || type === WeightType.SDEF) {
      w.index(size.bone, v.boneIndices[b]);
      w.index(size.bone, v.boneIndices[b + 1]);
      w.f32(v.boneWeights[b]);
      if (type === WeightType.SDEF) w.floats(v.sdef!, i * 9, 9);
    } else {
      for (let k = 0; k < 4; k++) w.index(size.bone, v.boneIndices[b + k]);
      w.floats(v.boneWeights, b, 4);
    }
    w.f32(v.edgeScales[i]);
  }

  w.i32(m.indices.length);
  for (let i = 0; i < m.indices.length; i++) w.index(size.vertex, m.indices[i]);

  w.i32(m.textures.length);
  for (const t of m.textures) text(t);

  w.i32(m.materials.length);
  for (const x of m.materials) {
    text(x.name); text(x.nameEn);
    w.vec(x.diffuse); w.vec(x.specular); w.f32(x.specularPower); w.vec(x.ambient);
    w.u8(x.flags); w.vec(x.edgeColor); w.f32(x.edgeSize);
    w.index(size.texture, x.texture); w.index(size.texture, x.sphereTexture); w.u8(x.sphereMode);
    w.u8(x.sharedToon ? 1 : 0);
    if (x.sharedToon) w.u8(x.toon); else w.index(size.texture, x.toon);
    text(x.memo); w.i32(x.indexCount);
  }

  w.i32(m.bones.length);
  for (const x of m.bones) {
    text(x.name); text(x.nameEn); w.vec(x.position);
    w.index(size.bone, x.parent); w.i32(x.layer); w.u16(x.flags);
    if (x.tailBone !== null) w.index(size.bone, x.tailBone); else w.vec(x.tailOffset!);
    if (x.inherit) { w.index(size.bone, x.inherit.parent); w.f32(x.inherit.ratio); }
    if (x.fixedAxis) w.vec(x.fixedAxis);
    if (x.localAxis) { w.vec(x.localAxis.x); w.vec(x.localAxis.z); }
    if (x.externalParentKey !== null) w.i32(x.externalParentKey);
    if (x.ik) {
      w.index(size.bone, x.ik.target); w.i32(x.ik.loopCount); w.f32(x.ik.limitAngle);
      w.i32(x.ik.links.length);
      for (const link of x.ik.links) {
        w.index(size.bone, link.bone);
        w.u8(link.limit ? 1 : 0);
        if (link.limit) { w.vec(link.limit.min); w.vec(link.limit.max); }
      }
    }
  }

  w.i32(m.morphs.length);
  for (const x of m.morphs) {
    text(x.name); text(x.nameEn); w.u8(x.panel); w.u8(x.type);
    writeOffsets(w, x, size);
  }

  w.i32(m.displayFrames.length);
  for (const x of m.displayFrames) {
    text(x.name); text(x.nameEn); w.u8(x.special ? 1 : 0);
    w.i32(x.items.length);
    for (const item of x.items) {
      w.u8(item.kind === "bone" ? 0 : 1);
      w.index(item.kind === "bone" ? size.bone : size.morph, item.index);
    }
  }

  w.i32(m.rigidBodies.length);
  for (const x of m.rigidBodies) {
    text(x.name); text(x.nameEn);
    w.index(size.bone, x.bone); w.u8(x.group); w.u16(x.collisionMask); w.u8(x.shape);
    w.vec(x.size); w.vec(x.position); w.vec(x.rotation);
    w.f32(x.mass); w.f32(x.linearDamping); w.f32(x.angularDamping); w.f32(x.restitution); w.f32(x.friction);
    w.u8(x.mode);
  }

  w.i32(m.joints.length);
  for (const x of m.joints) {
    text(x.name); text(x.nameEn);
    w.u8(x.type); w.index(size.rigidBody, x.bodyA); w.index(size.rigidBody, x.bodyB);
    for (const vec of [
      x.position, x.rotation, x.linearMin, x.linearMax, x.angularMin, x.angularMax, x.linearSpring, x.angularSpring,
    ]) w.vec(vec);
  }
  w.raw(m.tail);
  return w.finish();
}

function writeOffsets(w: BinaryWriter, m: PmxMorph, size: IndexSizes): void {
  switch (m.type) {
    case 0: case 9:
      w.i32(m.offsets.length);
      for (const o of m.offsets) { w.index(size.morph, o.morph); w.f32(o.weight); }
      return;
    case 2:
      w.i32(m.offsets.length);
      for (const o of m.offsets) { w.index(size.bone, o.bone); w.vec(o.translation); w.vec(o.rotation); }
      return;
    case 8:
      w.i32(m.offsets.length);
      for (const o of m.offsets) {
        w.index(size.material, o.material); w.u8(o.operation);
        w.vec(o.diffuse); w.vec(o.specular); w.f32(o.specularPower); w.vec(o.ambient);
        w.vec(o.edgeColor); w.f32(o.edgeSize);
        w.vec(o.textureTint); w.vec(o.sphereTint); w.vec(o.toonTint);
      }
      return;
    case 10:
      w.i32(m.offsets.length);
      for (const o of m.offsets) { w.index(size.rigidBody, o.rigidBody); w.u8(o.local ? 1 : 0); w.vec(o.velocity); w.vec(o.torque); }
      return;
    default: {
      const width = m.type === 1 ? 3 : 4;
      const { indices, values } = m.offsets;
      w.i32(indices.length);
      for (let i = 0; i < indices.length; i++) { w.index(size.vertex, indices[i]); w.floats(values, i * width, width); }
    }
  }
}
