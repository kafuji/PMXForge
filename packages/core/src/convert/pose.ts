/** 初期姿勢を、MMDのモーションが前提とするもの（腕は斜め下、足は真下）に近づける。 */
import type { Vec3, Vec4 } from "../model.ts";
import { length, sub, unit } from "../builtin/skeleton.ts";
import type { Source, SourceBone } from "./source.ts";
import { noTurn, turn, turnBetween } from "./vector.ts";

const degree = Math.PI / 180;
/** 腕がこれより水平に近ければ T ポーズとみなし、target まで下げる。もう下がっているものには触れない */
const flat = 25 * degree, target = 35 * degree;
/** 足がこれより左右に開いていれば、まっすぐにする */
const spread = 8 * degree;

/** 親が先に来る順。循環しているものは、途中で切る */
export function parentFirst(bones: readonly SourceBone[]): number[] {
  const order: number[] = [], done = new Set<number>();
  const visit = (start: number) => {
    const chain: number[] = [];
    for (let i = start; bones[i] && !done.has(i); i = bones[i].parent) { done.add(i); chain.push(i); }
    order.push(...chain.reverse());
  };
  bones.forEach((_, i) => visit(i));
  return order;
}

export function toMmdPose(source: Source): Source {
  const { bones, mesh, notes } = source, find = (role: string) => bones.findIndex((b) => b.role === role);
  const own = new Map<number, Vec4>(), said: string[] = [];
  const direction = (from: string, to: string): Vec3 | null => { const a = find(from), b = find(to); return a < 0 || b < 0 ? null : unit(sub(bones[b].position, bones[a].position)); };
  let arms = 0, legs = 0;
  for (const s of ["左", "右"]) {
    const arm = direction(`${s}腕`, `${s}ひじ`);
    if (arm && Math.asin(-arm[1]) < flat) {
      const across = Math.hypot(arm[0], arm[2]) || 1, k = Math.cos(target) / across;
      own.set(find(`${s}腕`), turnBetween(arm, [arm[0] * k, -Math.sin(target), arm[2] * k]));
      arms = Math.asin(-arm[1]) / degree;
      said.push(s);
    }
    for (const [from, to] of [["足", "ひざ"], ["ひざ", "足首"]]) {
      const leg = direction(s + from, s + to);
      if (!leg || Math.abs(Math.atan2(leg[0], -leg[1])) < spread) continue;
      own.set(find(s + from), turnBetween(leg, unit([0, leg[1], leg[2]]) ?? leg));
      if (find(`${s}ひざ`) >= 0 && !own.has(find(`${s}ひざ`))) own.set(find(`${s}ひざ`), noTurn);
      own.set(find(`${s}足首`), noTurn);
      legs++;
    }
  }
  if (own.size === 0) return source;

  const turns = new Map<number, Vec4>(), places = new Map<number, Vec3>(), moved = new Set<number>();
  for (const i of parentFirst(bones)) {
    const { parent, position } = bones[i], q = turns.get(parent), at = places.get(parent);
    const d = q && at ? turn(q, sub(position, bones[parent].position)) : null;
    places.set(i, d && at ? [at[0] + d[0], at[1] + d[1], at[2] + d[2]] : position);
    // 腕の服など、親は肩でも腕と一緒に回るもの
    const { follow } = bones[i], along = follow && !follow.twist && follow.ratio > 0.5 ? own.get(follow.bone) : undefined, fresh = own.get(i) ?? along;
    turns.set(i, fresh ?? q ?? noTurn);
    if (fresh || moved.has(parent)) moved.add(i);
  }
  const positions = mesh.positions.slice(), normals = mesh.normals.slice(), weightsAt = mesh.weights;
  const blended = (vertex: number, make: (bone: number, weight: number) => Vec3, keep: number): Vec3 => {
    const sum: [number, number, number] = [0, 0, 0];
    for (const [bone, w] of weightsAt[vertex]) { const v = make(bone, w); for (let k = 0; k < 3; k++) sum[k] += v[k] * w / keep; }
    return sum;
  };
  const place = (bone: number, p: Vec3): Vec3 => { const d = turn(turns.get(bone)!, sub(p, bones[bone].position)), at = places.get(bone)!; return [at[0] + d[0], at[1] + d[1], at[2] + d[2]]; };
  const affected = (i: number) => weightsAt[i].some(([bone]) => moved.has(bone));
  const total = (i: number) => weightsAt[i].reduce((n, [, w]) => n + w, 0);
  for (let i = 0; i < weightsAt.length; i++) {
    if (!affected(i)) continue;
    const at = i * 3, p: Vec3 = [positions[at], positions[at + 1], positions[at + 2]], n: Vec3 = [normals[at], normals[at + 1], normals[at + 2]], all = total(i);
    positions.set(blended(i, (bone) => place(bone, p), all), at);
    normals.set(unit(blended(i, (bone) => turn(turns.get(bone)!, n), all)) ?? n, at);
  }
  // 足をまっすぐにすると伸びるので、前と同じ高さに立たせる
  const lowest = (p: Float32Array) => { let y = Infinity; for (let i = 1; i < p.length; i += 3) y = Math.min(y, p[i]); return y; };
  const lift = legs > 0 ? lowest(mesh.positions) - lowest(positions) : 0;
  if (lift !== 0) for (let i = 1; i < positions.length; i += 3) positions[i] += lift;
  const up = ([x, y, z]: Vec3): Vec3 => [x, y + lift, z];

  return {
    ...source,
    bones: bones.map((b, i) => ({ ...b, position: up(places.get(i)!) })),
    mesh: { ...mesh, positions, normals },
    morphs: source.morphs.map((m) => {
      if (m.shape.kind !== "vertex") return m;
      const { indices } = m.shape, values = m.shape.values.slice();
      indices.forEach((vertex, k) => { if (affected(vertex)) values.set(blended(vertex, (bone) => turn(turns.get(bone)!, [values[k * 3], values[k * 3 + 1], values[k * 3 + 2]]), total(vertex)), k * 3); });
      return { ...m, shape: { ...m.shape, values } };
    }),
    colliders: source.colliders.map((c) => ({ ...c, from: up(place(c.bone, c.from)), to: up(place(c.bone, c.to)) })),
    notes: [
      ...notes,
      ...(said.length > 0 ? [{ level: "info" as const, text: `腕を、水平に近い姿勢（${Math.round(arms)}度）から、MMDの標準に近い${target / degree}度まで下げました` }] : []),
      ...(legs > 0 ? [{ level: "info" as const, text: "左右に開いていた足を、まっすぐにしました" }] : []),
    ],
  };
}

export const distance = (a: Vec3, b: Vec3): number => length(sub(a, b));
