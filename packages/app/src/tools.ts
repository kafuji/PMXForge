/** まとめて変える操作の計算。編集コマンドや新しい値を作るだけで、モデルには触らない。 */
import { itemDefaults } from "@pmxforge/core";
import type { Collection, Command, PmxBone, PmxJoint, PmxMaterialOffset, PmxModel, PmxRigidBody, Vec3 } from "@pmxforge/core";

/** ジョイントでつながった剛体を、物理演算の剛体だけをたどって集める。 */
export function connectedBodies(model: PmxModel, start: readonly number[]): number[] {
  const seen = new Set(start), queue = [...start];
  const next = new Map<number, number[]>();
  for (const { bodyA: a, bodyB: b } of model.joints) {
    next.set(a, [...(next.get(a) ?? []), b]);
    next.set(b, [...(next.get(b) ?? []), a]);
  }
  while (queue.length > 0) {
    for (const n of next.get(queue.shift()!) ?? []) {
      if (n < 0 || n >= model.rigidBodies.length || seen.has(n) || model.rigidBodies[n].mode === 0) continue;
      seen.add(n);
      queue.push(n);
    }
  }
  return [...seen];
}
export function jointsOfBodies(model: PmxModel, bodies: readonly number[]): number[] {
  const set = new Set(bodies);
  return model.joints.flatMap((j, i) => (set.has(j.bodyA) || set.has(j.bodyB) ? [i] : []));
}
export const bodiesOfJoints = (model: PmxModel, joints: readonly number[]) =>
  [...new Set(joints.flatMap((i) => [model.joints[i].bodyA, model.joints[i].bodyB]))].filter((i) => i >= 0 && i < model.rigidBodies.length);

/** 並び順に、最初の値から最後の値まで少しずつ変える。 */
export function gradientCommands(target: Exclude<Collection, "textures">, indices: readonly number[], path: string, from: number, to: number): Command[] {
  return indices.map((index, k) => ({
    op: "update", target, where: { indices: [index] },
    changes: [{ path, value: from + (to - from) * (indices.length > 1 ? k / (indices.length - 1) : 0) }],
  }));
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** 揺れものの、控えめな可動範囲とばね */
const swing: Partial<PmxJoint> = { angularMin: [-10, -5, -10].map((d) => d * Math.PI / 180) as unknown as Vec3, angularMax: [10, 5, 10].map((d) => d * Math.PI / 180) as unknown as Vec3, angularSpring: [20, 20, 20] };

/** 選んだ剛体どうしをつなぐ。関連ボーンの親子をたどれるものは親子で、どれもたどれなければ並び順に。すでにつながっている組は除く。 */
export function jointsBetween(model: PmxModel, bodies: readonly number[]): Command[] {
  const { bones, rigidBodies, joints } = model, byBone = new Map(bodies.map((i) => [rigidBodies[i].bone, i]));
  const parentOf = (i: number): number | undefined => {
    let bone = bones[rigidBodies[i].bone]?.parent ?? -1;
    for (let guard = 0; bone >= 0 && !byBone.has(bone) && guard < bones.length; guard++) bone = bones[bone].parent;
    return bone < 0 ? undefined : byBone.get(bone);
  };
  const family = bodies.flatMap((b) => { const a = parentOf(b); return a === undefined || a === b ? [] : [[a, b]]; });
  const pairs = (family.length > 0 ? family : bodies.slice(1).map((b, k) => [bodies[k], b])).filter(([a, b]) => !joints.some((j) => (j.bodyA === a && j.bodyB === b) || (j.bodyA === b && j.bodyB === a)));
  if (pairs.length === 0) throw new Error("選んだ剛体は、すでにジョイントでつながっています");
  return [{ op: "insert", target: "joints", items: pairs.map(([bodyA, bodyB]): Partial<PmxJoint> => {
    const a = rigidBodies[bodyA], b = rigidBodies[bodyB];
    return { ...swing, name: b.name, nameEn: b.nameEn, bodyA, bodyB, rotation: b.rotation, position: bones[b.bone]?.position ?? [0, 1, 2].map((k) => (a.position[k] + b.position[k]) / 2) as unknown as Vec3 };
  }) }];
}

/** 新しく加える要素。選んでいるもの（near）があれば、その隣に置いてつなぐ。 */
export function newItem(model: PmxModel, target: Exclude<Collection, "textures" | "materials" | "morphs">, near: number | undefined): object {
  const base = itemDefaults[target], taken = new Set(model[target].map((x) => x.name));
  let name = base.name;
  for (let n = 2; taken.has(name); n++) name = `${base.name}${n}`;
  if (near !== undefined && target === "bones") return { ...base, name, parent: near, position: tailOf(model, near) };
  if (near !== undefined && target === "rigidBodies") {
    const { bone, shape, size, rotation, position: [x, y, z] } = model.rigidBodies[near];
    return { ...base, name, bone, shape, size, rotation, position: [x + size[0] * 2, y, z] };
  }
  if (near !== undefined && target === "joints") return { ...base, name, bodyA: model.joints[near].bodyB, position: model.joints[near].position };
  return { ...base, name };
}

export interface Renaming { readonly name: string; readonly find: string; readonly replace: string; readonly before: string; readonly after: string }
/** まとめて付ける名前。name が空なら今の名前をもとにする。書いた「#」は番号になり、続けて書いた数だけ桁をそろえる（## なら 01, 02…）。 */
export function renamed(names: readonly string[], { name, find, replace, before, after }: Renaming): string[] {
  return names.map((now, i) => {
    const number = (text: string) => text.replace(/#+/g, (m) => String(i + 1).padStart(m.length, "0"));
    return number(before) + (name !== "" ? number(name) : find === "" ? now : now.replaceAll(find, number(replace))) + number(after);
  });
}

function tailOf(model: PmxModel, index: number): Vec3 {
  const bone = model.bones[index];
  if (bone.tailBone !== null && bone.tailBone >= 0) return model.bones[bone.tailBone].position;
  if (bone.tailOffset && Math.hypot(...bone.tailOffset) > 1e-4) return [0, 1, 2].map((k) => bone.position[k] + bone.tailOffset![k]) as unknown as Vec3;
  const child = model.bones.find((b) => b.parent === index);
  if (child) return child.position;
  // 末端は、親からの向きと長さをそのまま延ばす。
  const parent: PmxBone | undefined = model.bones[bone.parent];
  const d = parent ? sub(bone.position, parent.position) : [0, -1, 0] as Vec3;
  return [0, 1, 2].map((k) => bone.position[k] + d[k]) as unknown as Vec3;
}

/** 親の向きを示すためだけの末端ボーン（「〜先」など）。長さがないので剛体を置かない。 */
function isTip(model: PmxModel, index: number): boolean {
  const { parent, tailBone, tailOffset } = model.bones[index];
  return model.bones[parent]?.tailBone === index && (tailBone ?? -1) < 0 && Math.hypot(...(tailOffset ?? [0, 0, 0])) < 1e-4
    && !model.bones.some((b) => b.parent === index);
}

/** 選んだボーンに沿ってカプセルの剛体を置き、親の剛体とジョイントでつなぐ。 */
export function physicsForBones(model: PmxModel, selected: readonly number[]): Command[] {
  const chosen = new Set(selected);
  const bones = selected.filter((b) => !(chosen.has(model.bones[b].parent) && isTip(model, b)));
  const bodies: Partial<PmxRigidBody>[] = [], joints: Partial<PmxJoint>[] = [];
  const bodyOf = new Map<number, number>();
  model.rigidBodies.forEach((b, i) => { if (!bodyOf.has(b.bone)) bodyOf.set(b.bone, i); });
  if (bones.some((b) => bodyOf.has(b))) throw new Error("すでに剛体のあるボーンが含まれています");
  bones.forEach((b, i) => bodyOf.set(b, model.rigidBodies.length + i));
  for (const b of bones) {
    const bone = model.bones[b], head = bone.position, tail = tailOf(model, b), d = sub(tail, head);
    const length = Math.max(Math.hypot(...d), 0.1), radius = Math.min(Math.max(length * 0.2, 0.1), 0.5);
    // カプセルのY軸をボーンの向きに合わせる（Y→X→Zの順の回転、Zは0）。
    const rotation: Vec3 = [Math.acos(Math.max(-1, Math.min(1, d[1] / length))), Math.atan2(d[0], d[2]), 0];
    bodies.push({
      name: bone.name, nameEn: bone.nameEn, bone: b, mode: 1, shape: 2, size: [radius, Math.max(length - radius * 2, 0.05), 0],
      position: [0, 1, 2].map((k) => (head[k] + tail[k]) / 2) as unknown as Vec3, rotation,
      group: 3, collisionMask: 0xffff & ~(1 << 3), mass: 1, linearDamping: 0.9, angularDamping: 0.99, friction: 0.5, restitution: 0,
    });
    let parent = bone.parent;
    for (let guard = 0; parent >= 0 && !bodyOf.has(parent) && guard < model.bones.length; guard++) parent = model.bones[parent].parent;
    if (bodyOf.has(parent)) {
      joints.push({ ...swing, name: bone.name, nameEn: bone.nameEn, bodyA: bodyOf.get(parent)!, bodyB: bodyOf.get(b)!, position: head, rotation });
    }
  }
  return [{ op: "insert", target: "rigidBodies", items: bodies }, ...(joints.length > 0 ? [{ op: "insert", target: "joints", items: joints } as const] : [])];
}

/** 材質モーフで、計算しても値が変わらない数。乗算（0）では1、加算（1）では0 */
const neutral = (operation: number) => (operation === 0 ? 1 : 0);
export const neutralOffset = (operation: number): Omit<PmxMaterialOffset, "material"> => {
  const v = neutral(operation);
  return {
    operation, diffuse: [v, v, v, v], specular: [v, v, v], specularPower: v, ambient: [v, v, v], edgeColor: [v, v, v, v], edgeSize: v,
    textureTint: [v, v, v, v], sphereTint: [v, v, v, v], toonTint: [v, v, v, v],
  };
};
/** 材質モーフの計算のしかたを変える。何も変えない値は、変えた後も何も変えない値にし、ほかの数字はそのまま残す */
export const withOperation = (o: PmxMaterialOffset, operation: number): PmxMaterialOffset => {
  const swap = (v: number) => (v === neutral(o.operation) ? neutral(operation) : v);
  const parts = Object.entries(o).map(([key, v]) => [key, key === "material" ? v : Array.isArray(v) ? v.map(swap) : swap(v)]);
  return { ...Object.fromEntries(parts), operation } as PmxMaterialOffset;
};
