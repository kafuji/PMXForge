import type { PmxBone, PmxModel, PmxVertices } from "./model.ts";
import { getCollection, itemName } from "./schema.ts";
import type { Collection } from "./schema.ts";

/**
 * 編集の前の番号を、後の番号に直す。なくなったものは除く。
 * 追加や削除で参照が付け替わると中身だけが変わるので、同じものと言えなければ名前で探す。
 */
export function followItems(before: PmxModel, after: PmxModel, target: Collection, indices: Iterable<number>): number[] {
  const a: readonly unknown[] = getCollection(before, target), b: readonly unknown[] = getCollection(after, target);
  if (a === b) return [...indices];
  const same = new Map(b.map((x, i) => [x, i]));
  const byName = (items: readonly unknown[]) => {
    const found = new Map<string, number[]>();
    items.forEach((x, i) => { const name = itemName(target, x as never), list = found.get(name); if (list) list.push(i); else found.set(name, [i]); });
    return found;
  };
  let names: [Map<string, number[]>, Map<string, number[]>] | null = null;
  const follow = (i: number): number => {
    const kept = same.get(a[i]);
    if (kept !== undefined) return kept;
    const name = itemName(target, a[i] as never);
    if (a.length === b.length && itemName(target, b[i] as never) === name) return i;
    names ??= [byName(a), byName(b)];
    const from = names[0].get(name) ?? [], to = names[1].get(name) ?? [];
    // 同じ名前の一部だけが増減したときは、どれのことか決められない
    if (from.length === to.length) return to[from.indexOf(i)];
    return a.length === b.length ? i : -1;
  };
  return [...indices].map(follow).filter((i) => i >= 0);
}

/** 材質ごとの、indices の中の始まりと終わり。壊れた面数が書かれていても、実際にある面に収める。 */
export function faceRanges({ materials, indices }: PmxModel): readonly (readonly [number, number])[] {
  let end = 0;
  return materials.map((x) => { const start = end; end = Math.min(indices.length, start + Math.max(0, x.indexCount)); return [start, end]; });
}

/** 材質を並べ替え、面も同じ順にする。含まれない材質の面は取り除き、どの材質にも属さない面は末尾に残す。 */
export function reorderMaterials(model: PmxModel, order: readonly number[]): PmxModel {
  const ranges = faceRanges(model), rest = ranges.at(-1)?.[1] ?? 0;
  const parts = [...order.map((i) => model.indices.subarray(...ranges[i])), model.indices.subarray(rest)];
  const indices = new Uint32Array(parts.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const part of parts) { indices.set(part, at); at += part.length; }
  // 壊れた面数のまま並べ替えると、後ろの材質の面まで取ってしまうので、実際の数に直す
  const materials = order.map((i, to) => (model.materials[i].indexCount === parts[to].length ? model.materials[i] : { ...model.materials[i], indexCount: parts[to].length }));
  return { ...model, indices, materials };
}

/**
 * 番号の付け替え。map は元の番号から新しい番号への対応で、-1 は削除。
 * 削除されたボーンのウェイトと子は、残っている最も近い祖先が引き継ぐ。
 */
export function remapReferences(model: PmxModel, target: Collection, map: Int32Array, previous: readonly unknown[]): PmxModel {
  const to = (i: number) => (i >= 0 && i < map.length ? map[i] : i);
  const kept = (i: number) => to(i) >= 0;

  switch (target) {
    case "textures":
      return {
        ...model,
        materials: model.materials.map((x) => ({
          ...x, texture: to(x.texture), sphereTexture: to(x.sphereTexture), toon: x.sharedToon ? x.toon : to(x.toon),
        })),
      };
    case "materials":
      return {
        ...model,
        morphs: model.morphs.map((x) => (x.type !== 8 ? x : {
          ...x, offsets: x.offsets.filter((o) => o.material === -1 || kept(o.material)).map((o) => ({ ...o, material: to(o.material) })),
        })),
      };
    case "bones": return remapBones(model, map, previous as readonly PmxBone[]);
    case "morphs":
      return {
        ...model,
        morphs: model.morphs.map((x) => (x.type !== 0 && x.type !== 9 ? x : {
          ...x, offsets: x.offsets.filter((o) => kept(o.morph)).map((o) => ({ ...o, morph: to(o.morph) })),
        })),
        displayFrames: remapFrames(model, "morph", to),
      };
    case "rigidBodies":
      return {
        ...model,
        // 片方の剛体を失ったジョイントは成り立たないので一緒に取り除く。元から -1 のものは触らない。
        joints: model.joints.filter((x) => (x.bodyA < 0 || kept(x.bodyA)) && (x.bodyB < 0 || kept(x.bodyB)))
          .map((x) => ({ ...x, bodyA: to(x.bodyA), bodyB: to(x.bodyB) })),
        morphs: model.morphs.map((x) => (x.type !== 10 ? x : {
          ...x, offsets: x.offsets.filter((o) => kept(o.rigidBody)).map((o) => ({ ...o, rigidBody: to(o.rigidBody) })),
        })),
      };
    case "displayFrames":
    case "joints":
      return model;
  }
}

function remapFrames(model: PmxModel, kind: "bone" | "morph", to: (i: number) => number): PmxModel["displayFrames"] {
  return model.displayFrames.map((f) => ({
    ...f,
    items: f.items.filter((x) => x.kind !== kind || to(x.index) >= 0).map((x) => (x.kind === kind ? { kind, index: to(x.index) } : x)),
  }));
}

function remapBones(model: PmxModel, map: Int32Array, previous: readonly PmxBone[]): PmxModel {
  const to = (i: number) => (i >= 0 && i < map.length ? map[i] : i);
  const heir = new Int32Array(map.length);
  for (let i = 0; i < map.length; i++) {
    let b = i;
    for (let guard = 0; b >= 0 && map[b] < 0 && guard < map.length; guard++) b = previous[b].parent;
    heir[i] = b >= 0 && b < map.length ? map[b] : -1;
  }
  const inheritFrom = (i: number) => (i >= 0 && i < heir.length ? heir[i] : i);
  const fallback = model.bones.length > 0 ? 0 : -1;

  const boneIndices = model.vertices.boneIndices.slice();
  for (let i = 0; i < boneIndices.length; i++) {
    const b = boneIndices[i];
    if (b < 0) continue;
    const next = inheritFrom(b);
    boneIndices[i] = next >= 0 ? next : fallback;
  }
  return {
    ...model,
    vertices: { ...model.vertices, boneIndices },
    bones: model.bones.map((b) => {
      const inheritLost = b.inherit !== null && b.inherit.parent >= 0 && to(b.inherit.parent) < 0;
      const ikLost = b.ik !== null && b.ik.target >= 0 && to(b.ik.target) < 0;
      let flags = b.flags;
      if (inheritLost) flags &= ~0x0300;
      if (ikLost) flags &= ~0x0020;
      return {
        ...b, flags,
        parent: inheritFrom(b.parent),
        tailBone: b.tailBone === null ? null : to(b.tailBone),
        inherit: b.inherit === null || inheritLost ? null : { ...b.inherit, parent: to(b.inherit.parent) },
        ik: b.ik === null || ikLost ? null : {
          ...b.ik, target: to(b.ik.target),
          links: b.ik.links.filter((l) => l.bone < 0 || to(l.bone) >= 0).map((l) => ({ ...l, bone: to(l.bone) })),
        },
      };
    }),
    morphs: model.morphs.map((x) => (x.type !== 2 ? x : {
      ...x, offsets: x.offsets.filter((o) => o.bone < 0 || to(o.bone) >= 0).map((o) => ({ ...o, bone: to(o.bone) })),
    })),
    displayFrames: remapFrames(model, "bone", to),
    rigidBodies: model.rigidBodies.map((x) => ({ ...x, bone: to(x.bone) })),
  };
}

/** どの面からも使われていない頂点を取り除く。 */
export function compactVertices(model: PmxModel): PmxModel {
  if (model.tail.length > 0) throw new Error("ソフトボディを含むPMX 2.1では、頂点の整理はできません");
  const v = model.vertices;
  const map = new Int32Array(v.count).fill(-1);
  for (const i of model.indices) map[i] = 0;
  const keep: number[] = [];
  for (let i = 0; i < v.count; i++) if (map[i] === 0) { map[i] = keep.length; keep.push(i); }
  if (keep.length === v.count) return model;

  const pick = <T extends Float32Array | Int32Array | Uint8Array>(source: T, width: number): T => {
    const out = new (source.constructor as new (n: number) => T)(keep.length * width);
    keep.forEach((from, i) => { for (let k = 0; k < width; k++) out[i * width + k] = source[from * width + k]; });
    return out;
  };
  const vertices: PmxVertices = {
    count: keep.length,
    positions: pick(v.positions, 3), normals: pick(v.normals, 3), uvs: pick(v.uvs, 2),
    additionalUvs: pick(v.additionalUvs, model.header.additionalUvCount * 4),
    weightTypes: pick(v.weightTypes, 1), boneIndices: pick(v.boneIndices, 4), boneWeights: pick(v.boneWeights, 4),
    sdef: v.sdef && pick(v.sdef, 9), edgeScales: pick(v.edgeScales, 1),
  };
  return {
    ...model, vertices, indices: model.indices.map((i) => map[i]),
    morphs: model.morphs.map((x) => {
      if (x.type !== 1 && !(x.type >= 3 && x.type <= 7)) return x;
      const { indices, values } = x.offsets as { indices: Int32Array; values: Float32Array };
      const width = x.type === 1 ? 3 : 4;
      const rows = Array.from(indices.keys()).filter((i) => map[indices[i]] >= 0);
      const next = new Float32Array(rows.length * width);
      rows.forEach((from, i) => next.set(values.subarray(from * width, (from + 1) * width), i * width));
      return { ...x, offsets: { indices: Int32Array.from(rows, (i) => map[indices[i]]), values: next } } as typeof x;
    }),
  };
}
