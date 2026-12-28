/** 部品（材質で選んだ面）を1つのまとまりとして、分ける、動かす、反対側へ写す。どれも、モデルを書き換えずに新しいモデルを返す。 */
import { applyCommands } from "./commands.ts";
import { anglesToQuaternion, quaternionToAngles } from "./csv.ts";
import { addVertices } from "./geometry/build.ts";
import { mirrorItem, mirrorName, mirrorNames, sidePairs } from "./mirror.ts";
import type { MirrorTarget, Opposite } from "./mirror.ts";
import { MorphType, origin } from "./model.ts";
import type { PmxBone, PmxModel, PmxMorph, PmxRigidBody, Vec3, Vec4 } from "./model.ts";
import { faceRanges, remapReferences } from "./references.ts";
import { freeName, joinMorphs, ownedBodies, ownedBones, usedVertices } from "./transplant.ts";
import type { FaceMask } from "./transplant.ts";

const opposite = (faces: FaceMask): FaceMask => faces.map((x) => 1 - x);

// ---- 材質の並び ----

/** 新しい並びの材質。name があれば、from の設定を写した新しい材質になる */
export interface MaterialPiece { readonly from: number; readonly name?: string; readonly nameEn?: string; readonly indices: ArrayLike<number> }
/** 材質と面を並べ直す。from の1つは name なしで残すこと。材質モーフは、新しい材質にも同じように効かせる */
export function arrangeMaterials(model: PmxModel, pieces: readonly MaterialPiece[]): { readonly model: PmxModel; /** 元の番号 → 新しい番号 */ readonly map: Int32Array; readonly added: readonly number[] } {
  if (model.tail.length > 0) throw new Error("ソフトボディを含むPMX 2.1のモデルでは、材質の数を変えられません");
  const map = new Int32Array(model.materials.length).fill(-1), fresh = new Map<number, number[]>(), rest = model.indices.subarray(faceRanges(model).at(-1)?.[1] ?? 0);
  pieces.forEach((x, i) => { if (x.name === undefined) map[x.from] = i; });
  pieces.forEach((x, i) => { if (x.name !== undefined) fresh.set(map[x.from], [...fresh.get(map[x.from]) ?? [], i]); });
  const moved = remapReferences(model, "materials", map, model.materials), indices = new Uint32Array(pieces.reduce((n, x) => n + x.indices.length, rest.length));
  let at = 0;
  for (const list of [...pieces.map((x) => x.indices), rest]) { indices.set(list, at); at += list.length; }
  return {
    map, added: pieces.flatMap((x, i) => (x.name === undefined ? [] : [i])),
    model: {
      ...moved, indices,
      materials: pieces.map(({ from, name, nameEn, indices: { length: indexCount } }) => {
        const base = model.materials[from];
        if (name !== undefined) return { ...base, [origin]: {}, name, nameEn: nameEn ?? base.nameEn, indexCount };
        return base.indexCount === indexCount ? base : { ...base, indexCount };
      }),
      morphs: moved.morphs.map((m) => (m.type !== MorphType.Material || !m.offsets.some((o) => fresh.has(o.material)) ? m
        : { ...m, offsets: m.offsets.flatMap((o) => [o, ...(fresh.get(o.material) ?? []).map((material) => ({ ...o, material }))]) })),
    },
  };
}

/** 材質の面を、組ごとの材質に分ける。初めの組が元の材質として残る。pieces の faces は、面の番号 */
export function splitMaterials(model: PmxModel, plan: ReadonlyMap<number, readonly { readonly name: string; readonly faces: readonly number[] }[]>) {
  const used = new Set(model.materials.map((x) => x.name)), ranges = faceRanges(model), corners = (faces: readonly number[]) => Uint32Array.from(faces.flatMap((f) => [...model.indices.subarray(f * 3, f * 3 + 3)]));
  const kept = new Map<number, string>();
  const done = arrangeMaterials(model, model.materials.flatMap((x, m): MaterialPiece[] => {
    const parts = plan.get(m);
    if (!parts) return [{ from: m, indices: model.indices.subarray(...ranges[m]) }];
    return parts.map(({ name, faces }, i) => {
      if (i > 0) return { from: m, name: freeName(name, used), indices: corners(faces) };
      if (name !== x.name) kept.set(m, freeName(name, used));
      return { from: m, indices: corners(faces) };
    });
  }));
  const names = new Map([...kept].map(([m, name]) => [done.map[m], name]));
  return { ...done, model: { ...done.model, materials: done.model.materials.map((x, i) => (names.has(i) ? { ...x, name: names.get(i)! } : x)) } };
}

// ---- 動かす ----

export interface PartMove { readonly move: Vec3; /** X、Y、Z軸まわりの角度（ラジアン）。剛体の向きと同じ決まり */ readonly rotation: Vec3; readonly scale: number; readonly pivot: Vec3 }
const turn = ([x, y, z, w]: Vec4, v: Vec3): Vec3 => {
  const a = 2 * (y * v[2] - z * v[1]), b = 2 * (z * v[0] - x * v[2]), c = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * a + y * c - z * b, v[1] + w * b + z * a - x * c, v[2] + w * c + x * b - y * a];
};
const times = (a: Vec4, b: Vec4): Vec4 => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];

/** ほかの材質と一緒に使っている頂点を分け、部品だけを動かせるようにする */
function detach(model: PmxModel, faces: FaceMask): { model: PmxModel; shared: number } {
  const mine = usedVertices(model, faces), others = usedVertices(model, opposite(faces)), copies = new Map<number, number>();
  for (let v = 0; v < mine.length; v++) if (mine[v] && others[v]) copies.set(v, mine.length + copies.size);
  if (copies.size === 0) return { model, shared: 0 };
  const grown = addVertices(model, [...copies.keys()].map((v) => [[v, 1]]));
  return { model: { ...grown, indices: model.indices.map((v, i) => (faces[Math.floor(i / 3)] ? copies.get(v) ?? v : v)) }, shared: copies.size };
}

export interface MovedPart { readonly model: PmxModel; readonly bones: number; readonly bodies: number; /** 分けた頂点の数 */ readonly shared: number }
/** 部品を動かす。rig なら、その部品だけが使うボーン、剛体、ジョイントも一緒に動かす。モーフの動きも、向きと大きさを合わせる */
export function movePart(given: PmxModel, faces: FaceMask, { move, rotation, scale, pivot }: PartMove, rig: boolean): MovedPart {
  const { model, shared } = detach(given, faces), used = usedVertices(model, faces), q = anglesToQuaternion(rotation), turned = rotation.some((x) => x !== 0);
  const way = (v: Vec3): Vec3 => (turned ? turn(q, v) : v), size = (v: Vec3): Vec3 => way([v[0] * scale, v[1] * scale, v[2] * scale]);
  const still = !turned && scale === 1;
  const at = (p: Vec3): Vec3 => {
    if (still) return [p[0] + move[0], p[1] + move[1], p[2] + move[2]];
    const d = size([p[0] - pivot[0], p[1] - pivot[1], p[2] - pivot[2]]);
    return [d[0] + pivot[0] + move[0], d[1] + pivot[1] + move[1], d[2] + pivot[2] + move[2]];
  };
  const v = model.vertices, points = (list: Float32Array, each: number, change: (p: Vec3) => Vec3): Float32Array => {
    const out = list.slice();
    for (let i = 0; i < v.count; i++) if (used[i]) for (let k = i * each; k < (i + 1) * each; k += 3) out.set(change([list[k], list[k + 1], list[k + 2]]), k);
    return out;
  };
  const bones = rig ? ownedBones(model, opposite(faces)) : new Set<number>(), bodies = ownedBodies(model, bones), spin = (r: Vec3): Vec3 => (turned ? quaternionToAngles(times(q, anglesToQuaternion(r))) : r), scaled = (x: Vec3): Vec3 => [x[0] * scale, x[1] * scale, x[2] * scale];
  return {
    shared, bones: bones.size, bodies: bodies.size,
    model: {
      ...model,
      vertices: { ...v, positions: points(v.positions, 3, at), normals: turned ? points(v.normals, 3, way) : v.normals, sdef: v.sdef && points(v.sdef, 9, at) },
      bones: model.bones.map((b, i): PmxBone => (!bones.has(i) ? b : {
        ...b, position: at(b.position), tailOffset: b.tailOffset && size(b.tailOffset), fixedAxis: b.fixedAxis && way(b.fixedAxis), localAxis: b.localAxis && { x: way(b.localAxis.x), z: way(b.localAxis.z) },
      })),
      rigidBodies: model.rigidBodies.map((b, i) => (bodies.has(i) ? { ...b, position: at(b.position), rotation: spin(b.rotation), size: scaled(b.size) } : b)),
      joints: model.joints.map((j) => (bodies.has(j.bodyA) || bodies.has(j.bodyB) ? { ...j, position: at(j.position), rotation: spin(j.rotation), linearMin: scaled(j.linearMin), linearMax: scaled(j.linearMax) } : j)),
      morphs: still ? model.morphs : model.morphs.map((x): PmxMorph => {
        if (x.type === MorphType.Vertex && x.offsets.indices.some((i) => used[i])) {
          const { indices } = x.offsets, values = x.offsets.values.slice();
          indices.forEach((i, k) => { if (used[i]) values.set(size([values[k * 3], values[k * 3 + 1], values[k * 3 + 2]]), k * 3); });
          return { ...x, offsets: { indices, values } };
        }
        if (x.type === MorphType.Bone && x.offsets.some((o) => bones.has(o.bone))) {
          return { ...x, offsets: x.offsets.map((o) => (bones.has(o.bone) ? { ...o, translation: size(o.translation), rotation: turned ? times(times(q, o.rotation), [-q[0], -q[1], -q[2], q[3]]) : o.rotation } : o)) };
        }
        return x;
      }),
    },
  };
}

// ---- 反対側へ写す ----

/** 体の中央とみなす、X の幅 */
const middle = 0.02;
export interface MirroredPart {
  readonly model: PmxModel;
  readonly map: Int32Array;
  readonly added: readonly number[];
  readonly bones: readonly string[];
  readonly bodies: number;
  readonly joints: number;
  /** 反対側のボーンがなく、元と同じボーンに付けたもの */
  readonly alone: readonly string[];
}
/** 部品を X=0 で反転した写しを加える。ウェイトは反対側のボーンに付け、部品だけが使うボーンに相手がいなければ、剛体とジョイントごと作る。leaving は、このあと消す材質で、名前を譲る */
export function mirrorPart(given: PmxModel, faces: FaceMask, physics: boolean, leaving: readonly number[] = []): MirroredPart {
  const used = usedVertices(given, faces), owned = ownedBones(given, opposite(faces)), first = given.vertices.count;
  let model = given;

  // ボーン、剛体、ジョイント
  const made: Record<MirrorTarget, number[]> = { bones: [], rigidBodies: [], joints: [] }, start = { bones: given.bones.length, rigidBodies: given.rigidBodies.length, joints: given.joints.length };
  const other: Opposite = (target, i) => {
    if (i < 0 || i >= given[target].length) return i;
    const at = made[target].indexOf(i), pair = sidePairs(given, target)[i];
    return at >= 0 ? start[target] + at : pair >= 0 ? pair : i;
  };
  const alone = (target: MirrorTarget, i: number) => sidePairs(given, target)[i] < 0;
  made.bones = [...owned].filter((i) => alone("bones", i) && Math.abs(given.bones[i].position[0]) > middle).sort((a, b) => a - b);
  if (physics) {
    const bodies = ownedBodies(given, new Set(made.bones));
    made.rigidBodies = [...bodies].filter((i) => alone("rigidBodies", i)).sort((a, b) => a - b);
    const fresh = new Set(made.rigidBodies);
    made.joints = given.joints.flatMap((j, i) => ((fresh.has(j.bodyA) || fresh.has(j.bodyB)) && alone("joints", i) ? [i] : []));
  }
  const ratio = (x: number) => (x >= 0 ? Math.min(1, x) : 0);
  for (const target of ["bones", "rigidBodies", "joints"] as const) {
    if (made[target].length === 0) continue;
    const names = new Set<string>(given[target].map((x) => x.name));
    const items = made[target].map((i) => {
      const from = given[target][i], side = from.position[0] > 0 ? "右" : "左", item = mirrorItem(target, from, other) as Record<string, unknown>;
      // 減衰が範囲の外のモデルがある。MMDの物理は0〜1に収めて使う
      const damping = target === "rigidBodies" ? { linearDamping: ratio((from as PmxRigidBody).linearDamping), angularDamping: ratio((from as PmxRigidBody).angularDamping) } : {};
      return { ...item, ...damping, name: freeName((item.name as string | undefined) ?? `${side}${from.name}`, names) };
    });
    model = applyCommands(model, [{ op: "insert", target, items }]);
  }

  // 頂点
  const copies = new Map<number, number>();
  used.forEach((on, v) => { if (on) copies.set(v, first + copies.size); });
  const morphsBefore = model.morphs;
  model = addVertices(model, [...copies.keys()].map((v) => [[v, 1]]));
  const { positions, normals, sdef, boneIndices } = model.vertices, lonely = new Set<string>();
  for (const v of copies.values()) {
    positions[v * 3] *= -1;
    normals[v * 3] *= -1;
    if (sdef) for (let k = 0; k < 9; k += 3) sdef[v * 9 + k] *= -1;
    for (let k = v * 4; k < v * 4 + 4; k++) {
      const b = boneIndices[k], to = other("bones", b)!;
      if (to === b && b in given.bones && mirrorName(given.bones[b].name) !== null) lonely.add(given.bones[b].name);
      boneIndices[k] = to;
    }
  }

  // モーフ。片側だけのものは、反対側のモーフに入れる
  const morphs: PmxMorph[] = [...morphsBefore], byName = new Map(morphs.map((x, i) => [x.name, i])), frames = new Map<number, number>();
  const partner = (x: PmxMorph): number | string | null => {
    // 「ウィンク」と「ウィンク右」のように、右にだけ印が付くことがある。「まばたき」に左も右もあるなら、元は両側のもの
    const one = byName.has(`${x.name}左`) ? [] : [`${x.name}右`, ...(x.name.endsWith("右") ? [x.name.slice(0, -1)] : [])], names = [...mirrorNames(x.name), ...one], found = names.map((n) => byName.get(n)).find((i) => i !== undefined && morphs[i].type === x.type);
    return found ?? mirrorName(x.name);
  };
  const copied = new Set(made.bones);
  morphsBefore.forEach((x, i) => {
    let extra: PmxMorph;
    if (x.type === MorphType.Bone) {
      const offsets = x.offsets.filter((o) => copied.has(o.bone)).map((o) => ({ bone: other("bones", o.bone)!, translation: [-o.translation[0], o.translation[1], o.translation[2]] as Vec3, rotation: [o.rotation[0], -o.rotation[1], -o.rotation[2], o.rotation[3]] as Vec4 }));
      if (offsets.length === 0) return;
      extra = { ...x, offsets };
    } else if (x.type === MorphType.Vertex || (x.type >= MorphType.Uv && x.type <= MorphType.Uv4)) {
      const { indices, values } = x.offsets as { indices: Int32Array; values: Float32Array }, width = x.type === MorphType.Vertex ? 3 : 4, rows = [...indices.keys()].filter((k) => copies.has(indices[k]));
      if (rows.length === 0) return;
      const moved = Float32Array.from(rows.flatMap((k) => [...values.subarray(k * width, (k + 1) * width)]));
      if (width === 3) for (let k = 0; k < moved.length; k += 3) moved[k] *= -1;
      extra = { ...x, offsets: { indices: Int32Array.from(rows, (k) => copies.get(indices[k])!), values: moved } } as PmxMorph;
    } else return;
    const to = partner(x);
    if (typeof to === "string") {
      frames.set(i, morphs.length);
      byName.set(to, morphs.push({ ...extra, name: to, nameEn: mirrorName(x.nameEn) ?? x.nameEn }) - 1);
    } else morphs[to ?? i] = joinMorphs(morphs[to ?? i], extra);
  });
  const newBones = new Map(made.bones.map((b, n) => [b, start.bones + n]));
  model = {
    ...model, morphs,
    displayFrames: model.displayFrames.map((f) => {
      const items = f.items.flatMap((x) => { const to = (x.kind === "bone" ? newBones : frames).get(x.index); return to === undefined ? [x] : [x, { kind: x.kind, index: to }]; });
      return items.length === f.items.length ? f : { ...f, items };
    }),
  };

  // 面。裏返るので、回る向きを逆にする
  const names = new Set(model.materials.flatMap((x, i) => (leaving.includes(i) ? [] : [x.name]))), ranges = faceRanges(model);
  const done = arrangeMaterials(model, model.materials.flatMap((x, m): MaterialPiece[] => {
    const own = { from: m, indices: model.indices.subarray(...ranges[m]) }, flipped: number[] = [];
    for (let i = ranges[m][0]; i + 2 < ranges[m][1]; i += 3) if (faces[i / 3]) flipped.push(...[i, i + 2, i + 1].map((k) => copies.get(model.indices[k])!));
    return flipped.length === 0 ? [own] : [own, { from: m, name: freeName(mirrorName(x.name) ?? `${x.name}_反対側`, names), nameEn: mirrorName(x.nameEn) ?? x.nameEn, indices: flipped }];
  }));
  return { ...done, bones: made.bones.map((_, n) => model.bones[start.bones + n].name), bodies: made.rigidBodies.length, joints: made.joints.length, alone: [...lonely] };
}
