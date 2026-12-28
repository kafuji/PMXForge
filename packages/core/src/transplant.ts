/** 別のモデルの部品を、ボーン、ウェイト、モーフ、剛体、ジョイントごと、モデルに加える。どちらのモデルも書き換えない。 */
import { boneMap, standardName } from "./builtin/skeleton.ts";
import { BoneFlag, MorphType, origin, WeightType } from "./model.ts";
import type { PmxBone, PmxDisplayFrame, PmxMaterial, PmxMaterialOffset, PmxModel, PmxMorph, PmxRigidBody, PmxVertices, Vec3 } from "./model.ts";
import { compactVertices, faceRanges, remapReferences, reorderMaterials } from "./references.ts";

/** 大きさを変えてから動かす。点 from が、点 to に重なる */
export interface Move { readonly scale: number; readonly from: Vec3; readonly to: Vec3 }
export const moved = ({ scale: s, from, to }: Move, p: Vec3): Vec3 => [(p[0] - from[0]) * s + to[0], (p[1] - from[1]) * s + to[1], (p[2] - from[2]) * s + to[2]];

/** モデルをまるごと、大きさを変えて動かす */
export function moveModel(model: PmxModel, move: Move): PmxModel {
  const { scale: s } = move, size = (v: Vec3): Vec3 => [v[0] * s, v[1] * s, v[2] * s], at = (v: Vec3) => moved(move, v);
  const points = (list: Float32Array): Float32Array => { const to = list.slice(); for (let i = 0; i + 2 < to.length; i += 3) to.set(at([to[i], to[i + 1], to[i + 2]]), i); return to; };
  const v = model.vertices;
  return {
    ...model, vertices: { ...v, positions: points(v.positions), sdef: v.sdef && points(v.sdef) },
    bones: model.bones.map((b) => ({ ...b, position: at(b.position), tailOffset: b.tailOffset && size(b.tailOffset) })),
    morphs: model.morphs.map((x): PmxMorph => (x.type === MorphType.Vertex ? { ...x, offsets: { indices: x.offsets.indices, values: x.offsets.values.map((n) => n * s) } }
      : x.type === MorphType.Bone ? { ...x, offsets: x.offsets.map((o) => ({ ...o, translation: size(o.translation) })) } : x)),
    rigidBodies: model.rigidBodies.map((b) => ({ ...b, position: at(b.position), size: size(b.size) })),
    joints: model.joints.map((j) => ({ ...j, position: at(j.position), linearMin: size(j.linearMin), linearMax: size(j.linearMax) })),
  };
}

/** 面ごとの印。1 なら残す */
export type FaceMask = Uint8Array;
/** 残す面が使う頂点 */
export function usedVertices(model: PmxModel, keep: FaceMask): Uint8Array {
  const used = new Uint8Array(model.vertices.count);
  for (let i = 0; i < model.indices.length; i++) if (keep[Math.floor(i / 3)]) used[model.indices[i]] = 1;
  return used;
}
/** 頂点に効いているボーン */
export function weightedBones(v: PmxVertices, used?: Uint8Array): Set<number> {
  const found = new Set<number>();
  for (let i = 0; i < v.count; i++) {
    if (used && !used[i]) continue;
    const slots = v.weightTypes[i] === WeightType.BDEF1 ? 1 : v.weightTypes[i] === WeightType.BDEF2 || v.weightTypes[i] === WeightType.SDEF ? 2 : 4;
    for (let k = 0; k < slots; k++) if (v.boneIndices[i * 4 + k] >= 0 && (slots === 1 || v.boneWeights[i * 4 + k] !== 0)) found.add(v.boneIndices[i * 4 + k]);
  }
  return found;
}

/** 選んだ番号の要素を、参照も合わせて取り除く */
export function drop(model: PmxModel, target: "materials" | "bones" | "morphs" | "rigidBodies" | "displayFrames" | "textures", gone: (i: number) => boolean): PmxModel {
  const items: readonly unknown[] = model[target], map = new Int32Array(items.length);
  let n = 0;
  for (let i = 0; i < items.length; i++) map[i] = gone(i) ? -1 : n++;
  if (n === items.length) return model;
  const order = [...map.keys()].filter((i) => map[i] >= 0);
  const next = target === "materials" ? reorderMaterials(model, order) : { ...model, [target]: order.map((i) => items[i]) };
  return remapReferences(next, target, map, items);
}
/** 印のない面を取り除く。面のなくなった材質と、中身のなくなったモーフも取り除く。頂点の番号は変えない。 */
export function keepFaces(model: PmxModel, keep: FaceMask): PmxModel {
  const used = usedVertices(model, keep), out: number[] = [];
  const materials = faceRanges(model).map(([start, end], m) => {
    const from = out.length;
    for (let i = start; i < end; i += 3) if (keep[i / 3]) out.push(model.indices[i], model.indices[i + 1], model.indices[i + 2]);
    return out.length - from === model.materials[m].indexCount ? model.materials[m] : { ...model.materials[m], indexCount: out.length - from };
  });
  const morphs = model.morphs.map((x): PmxMorph => {
    if (x.type !== 1 && !(x.type >= 3 && x.type <= 7)) return x;
    const { indices, values } = x.offsets as { indices: Int32Array; values: Float32Array }, width = x.type === 1 ? 3 : 4, rows = [...indices.keys()].filter((i) => used[indices[i]]);
    return rows.length === indices.length ? x : { ...x, offsets: { indices: Int32Array.from(rows, (i) => indices[i]), values: Float32Array.from(rows.flatMap((i) => [...values.subarray(i * width, (i + 1) * width)])) } } as PmxMorph;
  });
  return drop({ ...model, indices: Uint32Array.from(out), materials, morphs }, "materials", (m) => materials[m].indexCount === 0 && model.materials[m].indexCount > 0);
}
const sizeOf = (x: PmxMorph): number => (Array.isArray(x.offsets) ? x.offsets.length : (x.offsets as { indices: Int32Array }).indices.length);
/** 前は中身があったのに、空になったモーフを取り除く。まとめるモーフが空になったら、それも取り除く */
function dropEmptyMorphs(model: PmxModel, filled: ReadonlySet<string>): PmxModel {
  for (;;) {
    const next = drop(model, "morphs", (i) => sizeOf(model.morphs[i]) === 0 && filled.has(model.morphs[i].name));
    if (next === model) return model;
    model = next;
  }
}

/** bone の子孫。自分は含まない */
export function descendants({ bones }: PmxModel, top: number): Set<number> {
  const found = new Set<number>();
  for (let grew = true; grew;) {
    grew = false;
    bones.forEach((b, i) => { if (i !== top && !found.has(i) && (b.parent === top || found.has(b.parent))) { found.add(i); grew = true; } });
  }
  return found;
}

export interface Removed { readonly model: PmxModel; readonly bones: number; readonly bodies: number; readonly morphs: number }
/**
 * 部品（keep に印のない面）だけが使っているボーン。体の標準ボーンは含まない。
 * under のボーンの子孫は、標準ボーンでも、ウェイトがなくても、残るものが使っていなければ含む。
 */
export function ownedBones(model: PmxModel, keep: FaceMask, under = -1): Set<number> {
  const { bones } = model, before = weightedBones(model.vertices, usedVertices(model, new Uint8Array(keep.length).fill(1))), after = weightedBones(model.vertices, usedVertices(model, keep));
  const below = under >= 0 ? descendants(model, under) : new Set<number>(), standard = bones.map((b) => standardName(b.name) !== null);
  const gone = new Set<number>();
  // 先に、使っていたのに使われなくなったもの。次に、その先に付いていたもの
  bones.forEach((_, i) => { if (!after.has(i) && (below.has(i) || (!standard[i] && before.has(i)))) gone.add(i); });
  for (let grew = true; grew;) {
    grew = false;
    bones.forEach((b, i) => {
      if (!gone.has(i) && !after.has(i) && !standard[i] && !before.has(i) && (gone.has(b.parent) || (b.ik && gone.has(b.ik.target)))) { gone.add(i); grew = true; }
    });
  }
  // 残るボーンの親は、残す
  bones.forEach((b, i) => { if (!gone.has(i)) for (let p = b.parent, n = 0; gone.has(p) && n < bones.length; p = bones[p].parent, n++) gone.delete(p); });
  return gone;
}
/** ボーンに付いている剛体と、それだけにつながった、ボーンのない剛体 */
export function ownedBodies(model: PmxModel, bones: ReadonlySet<number>): Set<number> {
  return new Set(model.rigidBodies.flatMap((b, i) => {
    if (b.bone >= 0) return bones.has(b.bone) ? [i] : [];
    const mates = model.joints.flatMap((j) => (j.bodyA === i ? [j.bodyB] : j.bodyB === i ? [j.bodyA] : []));
    return mates.length > 0 && mates.every((m) => bones.has(model.rigidBodies[m]?.bone)) ? [i] : [];
  }));
}
/** 部品を、その部品だけが使っていたボーン、剛体、ジョイント、モーフごと取り除く。under は ownedBones と同じ。頂点の番号は変えない。 */
export function removePart(model: PmxModel, keep: FaceMask, under = -1): Removed {
  const gone = ownedBones(model, keep, under), lost = ownedBodies(model, gone), filled = new Set(model.morphs.filter((x) => sizeOf(x) > 0).map((x) => x.name));
  let next = keepFaces(model, keep);
  next = drop(next, "rigidBodies", (i) => lost.has(i));
  next = drop(next, "bones", (i) => gone.has(i));
  const morphs = next.morphs.length;
  next = dropEmptyMorphs(next, filled);
  const removedMorphs = morphs - next.morphs.length;
  next = drop(next, "displayFrames", (i) => !next.displayFrames[i].special && next.displayFrames[i].items.length === 0 && model.displayFrames[i].items.length > 0);
  return { model: next, bones: gone.size, bodies: lost.size, morphs: removedMorphs };
}

export interface AddOptions {
  /** 取り込む面 */
  readonly faces: FaceMask;
  /** 同じ名前のボーンがモデルにあっても、部品のものを使うボーン。ウェイトも子もないものまで取り込む */
  readonly own?: ReadonlySet<number>;
  /** 部品のボーンの位置を、モデルのボーンに写すもの（部品の番号 → モデルの番号）。付いている剛体も取り込む */
  readonly over?: ReadonlyMap<number, number>;
  readonly physics?: boolean;
  readonly morphs?: boolean;
  /** 部品のテクスチャを、モデルで使うときのパス。空ならテクスチャなしにする */
  readonly place: (path: string) => Promise<string>;
}
export interface Added {
  readonly model: PmxModel;
  /** 部品の頂点の番号に、これを足すと、モデルの頂点の番号になる */
  readonly offset: number;
  /** 部品のボーンの番号 → モデルのボーンの番号。取り込まなかったものは、-1 */
  readonly bones: Int32Array;
  readonly materials: readonly number[];
  /** 取り込んだ材質の、部品での番号 */
  readonly from: readonly number[];
  readonly counts: { readonly bones: number; readonly bodies: number; readonly joints: number; readonly morphs: number };
  readonly notes: readonly string[];
}

/** 名前が重なれば、後ろに番号を付ける */
export function freeName(name: string, used: Set<string>): string {
  let made = name;
  for (let n = 2; used.has(made); n++) made = `${name}_${n}`;
  used.add(made);
  return made;
}
export const listNames = (names: readonly string[]) => `${names.slice(0, 5).map((n) => `「${n}」`).join("")}${names.length > 5 ? `ほか${names.length - 5}個` : ""}`;

/** 部品のボーンを、モデルのどのボーンにするかを決め、足りないものを加える */
function addBones(host: PmxModel, part: PmxModel, weighted: ReadonlySet<number>, own: ReadonlySet<number>, over: ReadonlyMap<number, number>, notes: string[]) {
  const { bones } = part, known = boneMap(host), everWeighted = weightedBones(part.vertices), map = new Int32Array(bones.length).fill(-1);
  const names = bones.map((b) => standardName(b.name)), hostWeighted = weightedBones(host.vertices), byName = new Map(host.bones.map((b, i) => [b.name, i]));
  const near = Math.max(0.02, ...host.bones.map((b) => b.position[1] * 0.005)), collapsed: string[] = [];
  /** 体の骨組みの途中にあるボーン（子孫に標準ボーンがある） */
  const structural = new Set<number>();
  names.forEach((name, i) => { if (name !== null && known.has(name) && !own.has(i)) for (let p = bones[i].parent, n = 0; p >= 0 && p < bones.length && n < bones.length; p = bones[p].parent, n++) structural.add(p); });
  /** モデルの対応するボーン。加えるものなら null */
  const settle = (i: number): number | null => {
    if (over.has(i)) return over.get(i)!;
    if (own.has(i)) return null;
    const name = names[i];
    if (name !== null) {
      // 足は、モデルのウェイトが付いているほう（足 か 足D）に合わせる
      const base = name.replace(/D$/, ""), foot = /^[左右](足|ひざ|足首)$/.test(base) ? [`${base}D`, base] : name.endsWith("足先EX") ? [name, `${name[0]}足首D`, `${name[0]}足首`] : [name];
      const found = foot.map((x) => known.get(x)).filter((x) => x !== undefined);
      if (found.length > 0) return found.find((x) => hostWeighted.has(x)) ?? found[0];
    } else {
      const same = byName.get(bones[i].name);
      // ひねりを分けるボーンとつま先は、体の一部なので、少しずれていても同じものとみなす
      if (same !== undefined && /^[左右](腕捩|手捩|つま先)\d*$/.test(bones[i].name)) return same;
      if (same !== undefined && Math.hypot(...[0, 1, 2].map((k) => host.bones[same].position[k] - bones[i].position[k])) < near) return same;
    }
    if (name === null && !structural.has(i)) return null;
    for (let p = bones[i].parent, n = 0; p >= 0 && p < bones.length && n < bones.length; p = bones[p].parent, n++) { const to = own.has(p) ? null : settle(p); if (to !== null) { if (weighted.has(i)) collapsed.push(bones[i].name); return to; } }
    return null;
  };
  const need = new Set<number>(), fresh = new Set<number>();
  const want = (i: number): void => {
    if (i < 0 || i >= bones.length || need.has(i)) return;
    need.add(i);
    const to = settle(i);
    if (to !== null) { map[i] = to; return; }
    fresh.add(i);
    const { parent, inherit, ik } = bones[i];
    want(parent);
    if (inherit) want(inherit.parent);
    if (ik) { want(ik.target); for (const l of ik.links) want(l.bone); }
  };
  for (const i of weighted) want(i);
  for (const i of over.keys()) want(i);
  for (const i of own) if (!everWeighted.has(i)) want(i);
  // 取り込むボーンの先に付いているものと、それを動かすIK。ほかの部品が使うものは除く
  for (let size = -1; size !== need.size;) {
    size = need.size;
    bones.forEach((b, i) => { if (!everWeighted.has(i) && names[i] === null && (fresh.has(b.parent) || (b.ik && b.ik.links.some((l) => fresh.has(l.bone))))) want(i); });
  }
  const used = new Set(host.bones.map((b) => b.name)), added = [...fresh].sort((a, b) => a - b), renamed: string[] = [];
  added.forEach((i, n) => { map[i] = host.bones.length + n; });
  const fallback = host.bones.length > 0 ? 0 : -1;
  const to = (i: number): number => { for (let p = i, n = 0; p >= 0 && p < bones.length && n <= bones.length; p = bones[p].parent, n++) { if (map[p] >= 0) return map[p]; const at = settle(p); if (at !== null) return at; } return fallback; };
  const made = added.map((i): PmxBone => {
    const b = bones[i], name = freeName(b.name, used), tail = b.tailBone === null ? null : map[b.tailBone] ?? -1, inherit = b.inherit && map[b.inherit.parent] >= 0 ? { ...b.inherit, parent: map[b.inherit.parent] } : null;
    if (name !== b.name) renamed.push(b.name);
    const target = bones[b.tailBone ?? -1], loose = tail === -1 && target !== undefined;
    let { flags } = b;
    if (loose) flags &= ~BoneFlag.TailIsBone;
    if (b.inherit && !inherit) flags &= ~(BoneFlag.InheritRotation | BoneFlag.InheritTranslation);
    return {
      ...b, name, flags, parent: b.parent < 0 ? fallback : to(b.parent), inherit, tailBone: loose ? null : tail,
      tailOffset: loose ? [target.position[0] - b.position[0], target.position[1] - b.position[1], target.position[2] - b.position[2]] : b.tailOffset,
      ik: b.ik && { ...b.ik, target: map[b.ik.target] ?? -1, links: b.ik.links.map((l) => ({ ...l, bone: map[l.bone] ?? -1 })) },
    };
  });
  const placed = host.bones.map((b) => b);
  for (const [i, at] of over) {
    const from = bones[i], tail = from.tailBone === null ? null : map[from.tailBone] ?? -1, linked = tail !== null && tail >= 0;
    placed[at] = { ...placed[at], position: from.position, flags: linked ? placed[at].flags | BoneFlag.TailIsBone : placed[at].flags & ~BoneFlag.TailIsBone, tailBone: linked ? tail : null, tailOffset: linked ? null : from.tailOffset ?? [0, 1, 0] };
  }
  if (collapsed.length > 0) notes.push(`モデルにないので、近いボーンにウェイトを移した: ${listNames([...new Set(collapsed)])}`);
  if (renamed.length > 0) notes.push(`モデルに同じ名前があるので、番号を付けたボーン: ${listNames(renamed)}`);
  return { bones: [...placed, ...made], map, to, added };
}

/** 剛体のグループを、モデルの使い方に合わせて付け替える */
function regroup(host: PmxModel, part: PmxModel, chosen: readonly number[]): { host: PmxModel; bodies: Map<number, Pick<PmxRigidBody, "group" | "collisionMask">> } {
  const hits = (a: Pick<PmxRigidBody, "group" | "collisionMask">, b: Pick<PmxRigidBody, "group" | "collisionMask">) => (a.collisionMask >> b.group & 1) === 1 && (b.collisionMask >> a.group & 1) === 1;
  const still = (m: PmxModel) => { const count = new Map<number, number>(); for (const b of m.rigidBodies) if (b.mode === 0) count.set(b.group, (count.get(b.group) ?? 0) + 1); return [...count].sort((a, b) => b[1] - a[1])[0]?.[0]; };
  const bodyHere = still(host), bodyThere = still(part), taken = new Set(host.rigidBodies.map((b) => b.group)), map = new Map<number, number>();
  const groups = [...new Set(chosen.map((i) => part.rigidBodies[i].group))].sort((a, b) => a - b);
  for (const g of groups) {
    const free = [g, ...Array.from({ length: 16 }, (_, k) => 15 - k)].find((x) => !taken.has(x));
    // 空きがなければ、同じ番号のグループに入れる
    const to = g === bodyThere && bodyHere !== undefined ? bodyHere : free ?? g;
    map.set(g, to);
    taken.add(to);
  }
  const bodies = new Map(chosen.map((i) => {
    const b = part.rigidBodies[i];
    let mask = 0;
    for (const [from, to] of map) if (b.collisionMask >> from & 1) mask |= 1 << to;
    if (bodyThere !== undefined && bodyHere !== undefined && b.collisionMask >> bodyThere & 1) mask |= 1 << bodyHere;
    return [i, { group: map.get(b.group)!, collisionMask: mask }] as const;
  }));
  // 体の剛体は、部品の元のモデルで当たっていたグループにだけ当たるようにする。ほかの揺れものとは、当たらない
  const fresh = [...map].filter(([, to]) => to !== bodyHere), body = part.rigidBodies.find((b) => b.mode === 0 && b.group === bodyThere);
  const rigidBodies = host.rigidBodies.map((b) => {
    let { collisionMask } = b;
    for (const [from, to] of fresh) {
      if (host.rigidBodies.some((x) => x.group === to)) continue;
      const touch = b.mode === 0 && b.group === bodyHere && body !== undefined && chosen.some((i) => part.rigidBodies[i].group === from && hits(part.rigidBodies[i], body));
      collisionMask = touch ? collisionMask | 1 << to : collisionMask & ~(1 << to);
    }
    return collisionMask === b.collisionMask ? b : { ...b, collisionMask };
  });
  return { host: { ...host, rigidBodies }, bodies };
}

/** 部品をモデルに加える。part は、位置と大きさを合わせておく。 */
export async function addPart(given: PmxModel, part: PmxModel, options: AddOptions): Promise<Added> {
  if (given.tail.length > 0) throw new Error("ソフトボディを含むPMX 2.1のモデルには、部品を加えられません");
  const { faces, own = new Set<number>(), over = new Map<number, number>(), physics = true, morphs: withMorphs = true } = options, notes: string[] = [];
  let host = given;
  const used = usedVertices(part, faces), offset = host.vertices.count, extra = Math.max(host.header.additionalUvCount, part.header.additionalUvCount);

  // 材質と面
  const kept: number[] = [], out: number[] = [], counts: number[] = [];
  faceRanges(part).forEach(([start, end], m) => {
    const from = out.length;
    for (let i = start; i < end; i += 3) if (faces[i / 3]) out.push(part.indices[i] + offset, part.indices[i + 1] + offset, part.indices[i + 2] + offset);
    if (out.length > from) { kept.push(m); counts.push(out.length - from); }
  });
  if (kept.length === 0) throw new Error("取り込む面がありません");
  const textures = [...host.textures], textureAt = new Map<number, number>(), sameFile = (p: string) => p.replaceAll("\\", "/").toLowerCase();
  const texture = async (i: number): Promise<number> => {
    if (!(i in part.textures)) return -1;
    if (!textureAt.has(i)) {
      const path = await options.place(part.textures[i]), found = path === "" ? -1 : textures.findIndex((t) => sameFile(t) === sameFile(path));
      textureAt.set(i, path === "" ? -1 : found >= 0 ? found : textures.push(path) - 1);
    }
    return textureAt.get(i)!;
  };
  const materialNames = new Set(host.materials.map((x) => x.name)), first = host.materials.length;
  const materialAt = new Map(kept.map((m, n) => [m, first + n])), materials: PmxMaterial[] = [];
  for (const [n, m] of kept.entries()) {
    const { [origin]: _, ...x } = part.materials[m];
    materials.push({ ...x, name: freeName(x.name, materialNames), indexCount: counts[n], texture: await texture(x.texture), sphereTexture: await texture(x.sphereTexture), toon: x.sharedToon ? x.toon : await texture(x.toon), effect: "", effectShow: "" });
  }
  if (kept.some((m) => part.materials[m].effect !== "" && part.materials[m].effect !== "none")) notes.push("MMDエフェクトの割り当ては、取り込まない");

  // ボーンとウェイト
  const weighted = weightedBones(part.vertices, used), linked = new Set(weighted);
  if (physics) {
    // ウェイトのないボーンだけを動かす剛体も、部品のジョイントとつながっていれば要る
    const bodyOf = (i: number) => part.rigidBodies[i]?.bone ?? -1, ever = weightedBones(part.vertices);
    for (const j of part.joints) for (const [a, b] of [[bodyOf(j.bodyA), bodyOf(j.bodyB)], [bodyOf(j.bodyB), bodyOf(j.bodyA)]]) {
      if (weighted.has(a) && b >= 0 && standardName(part.bones[a].name) === null && standardName(part.bones[b].name) === null && !ever.has(b)) linked.add(b);
    }
  }
  const { bones, map, to, added } = addBones(host, part, linked, own, over, notes);
  const v = part.vertices, h = host.vertices, count = h.count + v.count;
  const join = <T extends Float32Array | Int32Array | Uint8Array>(a: T, b: T): T => { const list = new (a.constructor as new (n: number) => T)(a.length + b.length); list.set(a as never); list.set(b as never, a.length); return list; };
  const widen = (list: Float32Array, n: number, from: number) => { if (from === extra) return list; const next = new Float32Array(n * extra * 4); for (let i = 0; i < n; i++) next.set(list.subarray(i * from * 4, (i + 1) * from * 4), i * extra * 4); return next; };
  const boneIndices = v.boneIndices.slice();
  for (let i = 0; i < v.count; i++) for (let k = 0; k < 4; k++) { const b = boneIndices[i * 4 + k]; if (b >= 0) boneIndices[i * 4 + k] = used[i] ? to(b) : 0; }
  const vertices: PmxVertices = {
    count, positions: join(h.positions, v.positions), normals: join(h.normals, v.normals), uvs: join(h.uvs, v.uvs), edgeScales: join(h.edgeScales, v.edgeScales),
    additionalUvs: join(widen(h.additionalUvs, h.count, host.header.additionalUvCount), widen(v.additionalUvs, v.count, part.header.additionalUvCount)),
    weightTypes: join(h.weightTypes, v.weightTypes), boneIndices: join(h.boneIndices, boneIndices), boneWeights: join(h.boneWeights, v.boneWeights),
    sdef: h.sdef || v.sdef ? join(h.sdef ?? new Float32Array(h.count * 9), v.sdef ?? new Float32Array(v.count * 9)) : null,
  };

  // 剛体とジョイント
  const ours = new Set([...added, ...over.keys()]), chosen = new Set<number>(), stand = new Map<number, number>();
  if (physics) {
    part.rigidBodies.forEach((b, i) => { if (ours.has(b.bone)) chosen.add(i); });
    for (const j of part.joints) for (const [a, b] of [[j.bodyA, j.bodyB], [j.bodyB, j.bodyA]]) {
      const other = part.rigidBodies[b];
      if (!chosen.has(a) || chosen.has(b) || stand.has(b) || !other) continue;
      const bone = other.bone < 0 ? -1 : map[other.bone] >= 0 ? map[other.bone] : other.mode === 0 ? to(other.bone) : -2;
      const here = bone < 0 ? -1 : host.rigidBodies.findIndex((x) => x.bone === bone && x.mode === 0);
      if (other.mode === 0 && here >= 0) stand.set(b, here); else if (bone !== -2) chosen.add(b);
    }
  }
  const picked = [...chosen].sort((a, b) => a - b), grouped = regroup(host, part, picked), bodyNames = new Set(host.rigidBodies.map((b) => b.name));
  host = grouped.host;
  const bodyAt = new Map([...stand, ...picked.map((i, n) => [i, host.rigidBodies.length + n] as const)]);
  const bodies = picked.map((i): PmxRigidBody => ({ ...part.rigidBodies[i], ...grouped.bodies.get(i)!, name: freeName(part.rigidBodies[i].name, bodyNames), bone: part.rigidBodies[i].bone < 0 ? -1 : to(part.rigidBodies[i].bone) }));
  const jointNames = new Set(host.joints.map((j) => j.name));
  const joints = part.joints.filter((j) => (chosen.has(j.bodyA) || chosen.has(j.bodyB)) && bodyAt.has(j.bodyA) && bodyAt.has(j.bodyB)).map((j) => ({ ...j, name: freeName(j.name, jointNames), bodyA: bodyAt.get(j.bodyA)!, bodyB: bodyAt.get(j.bodyB)! }));

  // モーフ。取り込むものに効くものだけにする
  const all = [...host.morphs], morphAt = new Map<number, number>(), renamedMorphs: string[] = [];
  let addedMorphs = 0;
  if (withMorphs) {
    const names = new Set(all.map((x) => x.name)), addable = new Set(added);
    const trimmed = part.morphs.map((x): PmxMorph | null => {
      let next: PmxMorph;
      if (x.type === MorphType.Vertex || (x.type >= 3 && x.type <= 7)) {
        const { indices, values } = x.offsets as { indices: Int32Array; values: Float32Array }, width = x.type === 1 ? 3 : 4, rows = [...indices.keys()].filter((i) => used[indices[i]]);
        next = { ...x, offsets: { indices: Int32Array.from(rows, (i) => indices[i] + offset), values: Float32Array.from(rows.flatMap((i) => [...values.subarray(i * width, (i + 1) * width)])) } } as PmxMorph;
      } else if (x.type === MorphType.Bone) next = { ...x, offsets: x.offsets.filter((o) => addable.has(o.bone) || over.has(o.bone)).map((o) => ({ ...o, bone: map[o.bone] })) };
      // 「全材質」は、取り込む材質だけに効かせる
      else if (x.type === MorphType.Material) next = { ...x, offsets: x.offsets.flatMap((o): PmxMaterialOffset[] => (o.material === -1 ? [...materialAt.values()].map((material) => ({ ...o, material })) : materialAt.has(o.material) ? [{ ...o, material: materialAt.get(o.material)! }] : [])) };
      else if (x.type === MorphType.Impulse) next = { ...x, offsets: x.offsets.filter((o) => chosen.has(o.rigidBody)).map((o) => ({ ...o, rigidBody: bodyAt.get(o.rigidBody)! })) };
      else return x;
      return sizeOf(next) > 0 ? next : null;
    });
    /** 中身が残るか。まとめるモーフは、その先を見る */
    const alive = (i: number, depth = 0): boolean => {
      const x = trimmed[i];
      return !!x && ((x.type !== MorphType.Group && x.type !== MorphType.Flip) || (depth < 20 && x.offsets.some((o) => alive(o.morph, depth + 1))));
    };
    const live = part.morphs.flatMap((_, i) => (alive(i) ? [i] : []));
    for (const i of live) {
      const x = trimmed[i]!, same = all.findIndex((y, n) => n < host.morphs.length && y.name === x.name && y.type === x.type && x.type !== MorphType.Group && x.type !== MorphType.Flip);
      // 同じ名前なら1つにまとめ、これまでの表情のモーションで両方が動くようにする
      if (same >= 0) { all[same] = joinMorphs(all[same], x); morphAt.set(i, same); continue; }
      const name = freeName(x.name, names);
      if (name !== x.name) renamedMorphs.push(x.name);
      morphAt.set(i, all.push({ ...x, name }) - 1);
      addedMorphs++;
    }
    for (const i of morphAt.values()) {
      const x = all[i];
      if (i >= host.morphs.length && (x.type === MorphType.Group || x.type === MorphType.Flip)) all[i] = { ...x, offsets: x.offsets.filter((o) => morphAt.has(o.morph)).map((o) => ({ ...o, morph: morphAt.get(o.morph)! })) };
    }
    if (renamedMorphs.length > 0) notes.push(`モデルに種類の違う同じ名前のモーフがあるので、番号を付けた: ${listNames(renamedMorphs)}`);
  }

  const freshMorphs = new Set([...morphAt.values()].filter((i) => i >= host.morphs.length)), freshBones = new Set(added);
  const frames: PmxDisplayFrame[] = [...host.displayFrames], shown = new Set<string>();
  part.displayFrames.forEach((f) => {
    const items = f.items.flatMap((x): PmxDisplayFrame["items"] => (x.kind === "bone" ? (freshBones.has(x.index) ? [{ kind: x.kind, index: map[x.index] }] : []) : freshMorphs.has(morphAt.get(x.index) ?? -1) ? [{ kind: x.kind, index: morphAt.get(x.index)! }] : [])).filter((x) => { const key = `${x.kind}${x.index}`, known = shown.has(key); shown.add(key); return !known; });
    if (items.length === 0) return;
    const at = frames.findIndex((y) => y.name === f.name);
    if (at >= 0) frames[at] = { ...frames[at], items: [...frames[at].items, ...items] }; else frames.push({ ...f, special: false, items });
  });

  const indices = new Uint32Array(host.indices.length + out.length), ends = faceRanges(host).at(-1)?.[1] ?? 0;
  indices.set(host.indices.subarray(0, ends));
  indices.set(out, ends);
  indices.set(host.indices.subarray(ends), ends + out.length);
  return {
    model: {
      ...host, header: { ...host.header, additionalUvCount: extra }, vertices, indices, textures, bones, morphs: all, displayFrames: frames,
      materials: [...host.materials, ...materials], rigidBodies: [...host.rigidBodies, ...bodies], joints: [...host.joints, ...joints],
    },
    offset, bones: map, materials: [...materialAt.values()], from: kept, notes,
    counts: { bones: added.length, bodies: bodies.length, joints: joints.length, morphs: morphAt.size },
  };
}
export function joinMorphs(a: PmxMorph, b: PmxMorph): PmxMorph {
  if (Array.isArray(a.offsets)) return { ...a, offsets: [...a.offsets, ...b.offsets as readonly unknown[]] } as PmxMorph;
  const x = a.offsets as { indices: Int32Array; values: Float32Array }, y = b.offsets as typeof x;
  return { ...a, offsets: { indices: Int32Array.from([...x.indices, ...y.indices]), values: Float32Array.from([...x.values, ...y.values]) } } as PmxMorph;
}

/** 使わなくなった頂点とテクスチャを取り除いて仕上げる。before にもあった、使っていないテクスチャは残す */
export function finish(model: PmxModel, before: PmxModel): PmxModel {
  const uses = (m: PmxModel) => new Set(m.materials.flatMap((x) => [x.texture, x.sphereTexture, ...(x.sharedToon ? [] : [x.toon])]));
  const was = uses(before), now = uses(model);
  return compactVertices(sound(drop(model, "textures", (i) => !now.has(i) && was.has(i))));
}
/** 配布モデルにときどきある、範囲の外の値を直す。MMDの物理は、減衰を0〜1に収めて使うので、動きは変わらない */
function sound(model: PmxModel): PmxModel {
  const ratio = (x: number) => (x >= 0 ? Math.min(1, x) : 0), real = (v: Vec3): Vec3 => (v.every(Number.isFinite) ? v : v.map((x) => (Number.isFinite(x) ? x : 0)) as unknown as Vec3);
  const { positions: p } = model.vertices, broken = (i: number) => !Number.isFinite(p[i * 3] + p[i * 3 + 1] + p[i * 3 + 2]);
  const next = model.indices.some(broken) ? keepFaces(model, Uint8Array.from({ length: model.indices.length / 3 }, (_, f) => Number(!model.indices.subarray(f * 3, f * 3 + 3).some(broken)))) : model;
  return {
    ...next,
    morphs: next.morphs.map((x) => (x.type === MorphType.Bone && x.offsets.some((o) => o.bone < 0) ? { ...x, offsets: x.offsets.filter((o) => o.bone >= 0) } : x)),
    rigidBodies: next.rigidBodies.map((b) => {
      const linearDamping = ratio(b.linearDamping), angularDamping = ratio(b.angularDamping), position = real(b.position), rotation = real(b.rotation);
      return linearDamping === b.linearDamping && angularDamping === b.angularDamping && position === b.position && rotation === b.rotation ? b : { ...b, linearDamping, angularDamping, position, rotation };
    }),
  };
}
