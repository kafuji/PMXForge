/** まとめて変える操作の計算。編集コマンドや新しい値を作るだけで、モデルには触らない。 */
import { itemDefaults, tailOf } from "@pmxforge/core";
import type { Collection, Command, PmxMaterialOffset, PmxModel } from "@pmxforge/core";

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
