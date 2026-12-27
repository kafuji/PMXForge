/** 読んだ中身を、MMDの標準ボーンを持つPMXに組み立てる。 */
import { applyCommands } from "../commands.ts";
import { physicsForBones, swayDefaults } from "../builtin/sway.ts";
import { sub } from "../builtin/skeleton.ts";
import { BoneFlag } from "../model.ts";
import type { PmxBone, PmxMorph, PmxModel, PmxRigidBody, Vec3 } from "../model.ts";
import { itemDefaults } from "../schema.ts";
import { setWeights } from "../weights.ts";
import { japaneseName, uniqueName } from "./names.ts";
import { distance, parentFirst } from "./pose.ts";
import type { Source } from "./source.ts";

const { Rotatable, Movable, Visible, Operable, TailIsBone, Ik, InheritRotation } = BoneFlag;
const turnable = Rotatable | Visible | Operable;

/** 標準ボーンの、親と表示先。手前ほど、あれば優先する。この順に並べる */
const body: readonly (readonly [name: string, nameEn: string, parents: string, tails: string])[] = [
  ["下半身", "lower body", "センター", ""], ["上半身", "upper body", "センター", "上半身2 首"], ["上半身2", "upper body2", "上半身", "上半身3 首"], ["上半身3", "upper body3", "上半身2 上半身", "首"],
  ["首", "neck", "上半身3 上半身2 上半身", "頭"], ["頭", "head", "首 上半身3 上半身2 上半身", ""],
  ...["左", "右"].flatMap((s) => {
    const en = s === "左" ? "L" : "R";
    return [
      [`${s}目`, `eye_${en}`, "頭", ""], [`${s}肩`, `shoulder_${en}`, "上半身3 上半身2 上半身", `${s}腕`], [`${s}腕`, `arm_${en}`, `${s}肩 上半身3 上半身2 上半身`, `${s}ひじ`],
      [`${s}ひじ`, `elbow_${en}`, `${s}腕`, `${s}手首`], [`${s}手首`, `wrist_${en}`, `${s}ひじ`, `${s}中指１`],
      ...([["親指", "thumb", "０１２"], ["人指", "fore", "１２３"], ["中指", "middle", "１２３"], ["薬指", "third", "１２３"], ["小指", "little", "１２３"]]).flatMap(([finger, fingerEn, joints]) =>
        [...joints].map((n, k) => [`${s}${finger}${n}`, `${fingerEn}${k + Number(finger !== "親指")}_${en}`, [...joints.slice(0, k)].reverse().map((x) => `${s}${finger}${x}`).concat(`${s}手首`).join(" "), joints[k + 1] ? `${s}${finger}${joints[k + 1]}` : ""] as const)),
      [`${s}足`, `leg_${en}`, "下半身", `${s}ひざ`], [`${s}ひざ`, `knee_${en}`, `${s}足`, `${s}足首`], [`${s}足首`, `ankle_${en}`, `${s}ひざ`, `${s}つま先`], [`${s}つま先`, `toe_${en}`, `${s}足首`, ""],
    ] as const;
  }),
];

export function toModel(source: Source): PmxModel {
  const { bones: from, mesh } = source, count = mesh.weights.length;
  const weighted = new Set<number>();
  for (const list of mesh.weights) for (const [bone, w] of list) if (w > 0) weighted.add(bone);
  const order = parentFirst(from), roleAt = new Map<string, number>();
  from.forEach((b, i) => { if (b.role !== null && !roleAt.has(b.role)) roleAt.set(b.role, i); });
  /** 残すもの。ウェイトも役目もなく、残すものの親でもないボーンは捨てる */
  const kept = new Set<number>();
  for (const i of [...order].reverse()) if (from[i].role !== null || from[i].keep || weighted.has(i) || from.some((b, k) => b.parent === i && kept.has(k) && b.role === null)) kept.add(i);

  const bones: PmxBone[] = [], used = new Set<string>(), indexOf = new Map<string, number>(), indexFrom = new Map<number, number>();
  const add = (name: string, nameEn: string, position: Vec3, parent: number, flags: number = turnable, more: Partial<PmxBone> = {}): number => {
    const made = uniqueName(name, used);
    indexOf.set(made, bones.length);
    bones.push({ ...itemDefaults.bones, name: made, nameEn, position, parent, flags, ...more });
    return bones.length - 1;
  };
  const setTail = (i: number, to: number | Vec3) => {
    bones[i] = typeof to === "number" ? { ...bones[i], flags: bones[i].flags | TailIsBone, tailBone: to, tailOffset: null } : { ...bones[i], flags: bones[i].flags & ~TailIsBone, tailBone: null, tailOffset: to };
  };
  const place = (role: string): Vec3 | null => { const i = roleAt.get(role); return i === undefined ? null : from[i].position; };

  const leg = place("左足") ?? place("下半身") ?? [0, 10, 0], human = roleAt.has("上半身") && roleAt.has("頭");
  add("全ての親", "root", [0, 0, 0], -1, turnable | Movable);
  if (human) {
    add("センター", "center", [0, leg[1] * 0.7, 0], 0, turnable | Movable, { tailOffset: [0, -leg[1] * 0.7, 0] });
    setTail(0, 1);
  }
  const first = (names: string) => names.split(" ").map((x) => indexOf.get(x)).find((x) => x !== undefined);
  for (const [name, nameEn, parents] of body) {
    const i = roleAt.get(name);
    if (i === undefined) continue;
    // 下半身と上半身は、同じ所（腰）で曲がる
    const at = name === "下半身" ? place("上半身") ?? from[i].position : from[i].position;
    indexFrom.set(i, add(name, nameEn, at, first(parents) ?? 0));
  }
  const nearest = (i: number): number => {
    for (let at = i, guard = 0; from[at] && guard <= from.length; at = from[at].parent, guard++) {
      const role = from[at].role, known = indexFrom.get(at) ?? (role === null ? undefined : indexOf.get(role));
      if (known !== undefined) return known;
    }
    return 0;
  };
  for (const i of order) {
    if (!kept.has(i) || indexFrom.has(i)) continue;
    if (from[i].role !== null) { indexFrom.set(i, nearest(i)); continue; }
    indexFrom.set(i, add(from[i].label ?? japaneseName(from[i].name), from[i].name, from[i].position, nearest(from[i].parent), weighted.has(i) || from[i].keep ? turnable : Rotatable));
  }

  // 表示先
  for (const [name, , , tails] of body) {
    const i = indexOf.get(name), to = tails === "" ? undefined : first(tails);
    if (i === undefined) continue;
    if (to !== undefined) setTail(i, to);
    else if (name === "下半身") setTail(i, [0, leg[1] - bones[i].position[1] - 0.5, 0]);
    else if (name === "頭") setTail(i, [0, 1.5, 0]);
    else if (/[１２３]$/.test(name)) { const d = sub(bones[i].position, bones[bones[i].parent].position); setTail(i, [d[0] * 0.8, d[1] * 0.8, d[2] * 0.8]); }
  }
  for (const [i, made] of indexFrom) {
    if (from[i].role !== null) continue;
    const child = order.find((k) => from[k].parent === i && kept.has(k) && from[k].role === null) ?? order.find((k) => from[k].parent === i && from[k].role === null);
    if (child === undefined) continue;
    const there = indexFrom.get(child);
    setTail(made, there ?? sub(from[child].position, from[i].position));
  }

  // ほかのボーンに付いて回るもの。IKで決まる足を写すので、後の階層で動かす
  for (const [i, made] of indexFrom) {
    const { follow } = from[i], parent = follow && nearest(follow.bone);
    if (from[i].role === null && follow && parent !== undefined && parent !== made) bones[made] = { ...bones[made], layer: 1, flags: bones[made].flags | InheritRotation, inherit: { parent, ratio: follow.ratio } };
  }
  bones.forEach((b, i) => { if (b.parent >= 0 && bones[b.parent].layer > b.layer) bones[i] = { ...b, layer: bones[b.parent].layer }; });

  if (human) {
    const head = indexOf.get("頭")!, eyes = ["左目", "右目"].map((x) => indexOf.get(x));
    if (eyes.every((x) => x !== undefined)) {
      const [x, y, z] = bones[head].position, both = add("両目", "eyes", [x, y + 4, z], head, turnable, { tailOffset: [0, 0, -1] });
      for (const i of eyes as number[]) bones[i] = { ...bones[i], layer: 1, flags: bones[i].flags | InheritRotation, tailOffset: [0, 0, -1], inherit: { parent: both, ratio: 1 } };
    }
    for (const s of ["左", "右"]) addLegIk(s, s === "左" ? "L" : "R");
  }
  function addLegIk(s: string, en: string): void {
    const [thigh, knee, ankle] = ["足", "ひざ", "足首"].map((x) => indexOf.get(s + x));
    if (thigh === undefined || knee === undefined || ankle === undefined) return;
    const at = bones[ankle].position;
    let toe = indexOf.get(`${s}つま先`);
    if (toe === undefined) { toe = add(`${s}つま先`, `toe_${en}`, [at[0], 0, at[2] - Math.max(at[1], 0.5) * 1.3], ankle); setTail(ankle, toe); }
    const leg = add(`${s}足ＩＫ`, `leg IK_${en}`, at, 0, turnable | Movable | Ik, {
      tailOffset: [0, 0, 1], ik: { target: ankle, loopCount: 40, limitAngle: 2, links: [{ bone: knee, limit: { min: [-Math.PI, 0, 0], max: [-0.5 * Math.PI / 180, 0, 0] } }, { bone: thigh, limit: null }] },
    });
    add(`${s}つま先ＩＫ`, `toe IK_${en}`, bones[toe].position, leg, turnable | Movable | Ik, { tailOffset: [0, -1, 0], ik: { target: toe, loopCount: 3, limitAngle: 4, links: [{ bone: ankle, limit: null }] } });
  }

  const vertices = {
    count, positions: mesh.positions, normals: mesh.normals, uvs: mesh.uvs, additionalUvs: new Float32Array(0), weightTypes: new Uint8Array(count),
    boneIndices: new Int32Array(count * 4).fill(-1), boneWeights: new Float32Array(count * 4), sdef: null, edgeScales: new Float32Array(count).fill(1),
  };
  for (let i = 0; i < count; i++) {
    vertices.boneIndices[i * 4] = 0;
    vertices.boneWeights[i * 4] = 1;
    const all = mesh.weights[i].reduce((n, [, w]) => n + w, 0);
    setWeights(vertices, i, mesh.weights[i].map(([bone, w]) => [indexFrom.get(bone) ?? nearest(bone), w / all] as const));
  }

  const names = new Set<string>();
  const model: PmxModel = {
    header: { version: 2, encoding: 0, additionalUvCount: 0, indexSizes: { vertex: 2, texture: 1, material: 1, bone: 2, morph: 2, rigidBody: 2 }, extraGlobals: [] },
    info: { name: source.name, nameEn: source.name, comment: source.comment, commentEn: "", effect: "", effectShow: "" },
    vertices, indices: mesh.indices, textures: source.textures, materials: source.materials.map((x) => ({ ...itemDefaults.materials, ...x })), bones,
    morphs: source.morphs.map(({ name, nameEn, panel, shape }): PmxMorph => {
      const base = { name: uniqueName(name, names), nameEn, panel };
      if (shape.kind === "vertex") return { ...base, type: 1, offsets: { indices: shape.indices, values: shape.values } };
      if (shape.kind === "group") return { ...base, type: 0, offsets: shape.parts };
      return { ...base, type: 8, offsets: shape.materials.map((material) => ({
        material, operation: 1, diffuse: [0, 0, 0, 1], specular: [0, 0, 0], specularPower: 0, ambient: [0, 0, 0], edgeColor: [0, 0, 0, 0], edgeSize: 0,
        textureTint: [0, 0, 0, 0], sphereTint: [0, 0, 0, 0], toonTint: [0, 0, 0, 0],
      })) };
    }),
    displayFrames: [
      { name: "Root", nameEn: "Root", special: true, items: [{ kind: "bone", index: 0 }] },
      { name: "表情", nameEn: "Exp", special: true, items: source.morphs.map((_, index) => ({ kind: "morph", index })) },
    ],
    rigidBodies: source.colliders.map(({ bone, radius, from: a, to: b }): PmxRigidBody => {
      const owner = indexFrom.get(bone) ?? nearest(bone), d = sub(b, a), size = distance(a, b), capsule = size > 1e-3;
      return {
        ...itemDefaults.rigidBodies, name: bones[owner].name, nameEn: bones[owner].nameEn, bone: owner, mode: 0, group: 0, collisionMask: 0xfffe,
        shape: capsule ? 2 : 0, size: [radius, capsule ? size : 0, 0], position: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
        rotation: capsule ? [Math.acos(Math.max(-1, Math.min(1, d[1] / size))), Math.atan2(d[0], d[2]), 0] : [0, 0, 0],
      };
    }),
    joints: [], tail: new Uint8Array(0),
  };
  return addSways(model, source, indexFrom);
}

const groups = { hair: 3, skirt: 4, other: 5 } as const;

function addSways(model: PmxModel, { sways }: Source, indexFrom: ReadonlyMap<number, number>): PmxModel {
  let made = model;
  const taken = new Set(model.rigidBodies.map((b) => b.bone));
  for (const { bones, kind, stiffness, drag, radius } of sways) {
    const chain = bones.flatMap((b) => { const i = indexFrom.get(b); return i === undefined || taken.has(i) ? [] : [i]; }), start = made.rigidBodies.length;
    if (chain.length === 0) continue;
    chain.forEach((b) => taken.add(b));
    // 硬いほど、曲がる角度を狭く、ばねを強くする
    const angle = Math.max(5, 40 / (1 + stiffness * 2)), spring = 10 + stiffness * 40;
    made = applyCommands(made, physicsForBones(made, chain, { ...swayDefaults, group: groups[kind], angle: [angle, angle * 1.5], spring: [spring, spring / 2], mass: [1, 0.5], anchor: true }));
    const roots = new Set(chain.filter((b) => !chain.includes(made.bones[b].parent)));
    made = { ...made, rigidBodies: made.rigidBodies.map((b, i): PmxRigidBody => (i < start || b.mode === 0 ? b : {
      // 根元は体に埋まっていることが多く、ぶつけると弾かれて震える
      ...b, collisionMask: roots.has(b.bone) ? 0 : b.collisionMask, angularDamping: Math.min(0.99, 0.9 + drag * 0.09),
      size: radius > 0 && b.shape === 2 ? [Math.max(radius, 0.05), Math.max(b.size[1] + 2 * (b.size[0] - Math.max(radius, 0.05)), 0.05), 0] : b.size,
    })) };
  }
  return made;
}
