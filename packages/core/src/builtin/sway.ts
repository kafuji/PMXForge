import { CommandError } from "../commands.ts";
import type { Command } from "../commands.ts";
import type { PmxBone, PmxJoint, PmxModel, PmxRigidBody, Vec3 } from "../model.ts";
import type { Tool } from "../plugin.ts";
import { clamp, cross, dot, lerp, length, sub, unit } from "./skeleton.ts";

const degrees = (v: Vec3): Vec3 => [v[0] * Math.PI / 180, v[1] * Math.PI / 180, v[2] * Math.PI / 180];
const minus = ([x, y, z]: Vec3): Vec3 => [0 - x, 0 - y, 0 - z];
const same = (v: number): Vec3 => [v, v, v];
/** 揺れものの可動範囲とばね。ねじれる向き（Y）は半分にする */
const swing = (angle: number, spring: number): Partial<PmxJoint> => ({ angularMin: degrees([-angle, -angle / 2, -angle]), angularMax: degrees([angle, angle / 2, angle]), angularSpring: same(spring) });
const defaultSwing = swing(10, 20);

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
  if (pairs.length === 0) throw new CommandError("選んだ剛体は、すでにジョイントでつながっています");
  return [{ op: "insert", target: "joints", items: pairs.map(([bodyA, bodyB]): Partial<PmxJoint> => {
    const a = rigidBodies[bodyA], b = rigidBodies[bodyB];
    return { ...defaultSwing, name: b.name, nameEn: b.nameEn, bodyA, bodyB, rotation: b.rotation, position: bones[b.bone]?.position ?? lerp(a.position, b.position, 0.5) };
  }) }];
}

/** ボーンの先の位置 */
export function tailOf(model: PmxModel, index: number): Vec3 {
  const bone = model.bones[index], add = (d: Vec3): Vec3 => [bone.position[0] + d[0], bone.position[1] + d[1], bone.position[2] + d[2]];
  if (bone.tailBone !== null && bone.tailBone >= 0) return model.bones[bone.tailBone].position;
  if (bone.tailOffset && length(bone.tailOffset) > 1e-4) return add(bone.tailOffset);
  const child = model.bones.find((b) => b.parent === index);
  if (child) return child.position;
  // 末端は、親からの向きと長さをそのまま延ばす。
  const parent: PmxBone | undefined = model.bones[bone.parent];
  return add(parent ? sub(bone.position, parent.position) : [0, -1, 0]);
}

/** 親の向きを示すためだけの末端ボーン（「〜先」など）。長さがないので剛体を置かない。 */
function isTip(model: PmxModel, index: number): boolean {
  const { parent, tailBone, tailOffset } = model.bones[index];
  return model.bones[parent]?.tailBone === index && (tailBone ?? -1) < 0 && length(tailOffset ?? [0, 0, 0]) < 1e-4
    && !model.bones.some((b) => b.parent === index);
}

export interface SwayOptions {
  /** カプセルか、面に沿う平たい箱 */
  readonly shape: "capsule" | "box";
  /** 隣の列との、横のつなぎ */
  readonly cross: "none" | "open" | "ring";
  /** 横のつなぎの伸び縮み。列の間隔に対する割合（％） */
  readonly slack: number;
  readonly reverse: boolean;
  /** 根元と先の、可動範囲（度）、ばね、質量。間は少しずつ変わる */
  readonly angle: readonly [number, number];
  readonly spring: readonly [number, number];
  readonly mass: readonly [number, number];
  /** 0〜15 */
  readonly group: number;
  /** 親をたどっても剛体がなければ、親のボーンに追従する小さな剛体を置いてつなぐ */
  readonly anchor: boolean;
}
export const swayDefaults: SwayOptions = { shape: "capsule", cross: "none", slack: 10, reverse: false, angle: [10, 10], spring: [20, 20], mass: [1, 1], group: 3, anchor: false };

/** 列ごとの、根元からのボーン。枝分かれは、先に見つかった子を続きとし、残りは別の列にする */
function columnsOf(model: PmxModel, bones: readonly number[]): number[][] {
  const chosen = new Set(bones), children = new Map<number, number[]>(), columns: number[][] = [];
  for (const b of bones) { const p = model.bones[b].parent; children.set(p, [...(children.get(p) ?? []), b]); }
  const follow = (start: number) => {
    const column: number[] = [], seen = new Set<number>();
    for (let b: number | undefined = start; b !== undefined && !seen.has(b); b = children.get(b)?.[0]) { column.push(b); seen.add(b); }
    columns.push(column);
    for (const b of column) for (const other of children.get(b)?.slice(1) ?? []) follow(other);
  };
  for (const b of bones) if (!chosen.has(model.bones[b].parent)) follow(b);
  return columns;
}
const middle = (points: readonly Vec3[]): Vec3 => points.reduce<Vec3>((s, p) => [s[0] + p[0] / points.length, s[1] + p[1] / points.length, s[2] + p[2] / points.length], [0, 0, 0]);

/** 列を隣どうしの順に並べる。輪なら中心のまわりに、輪でなければ端から近い順にたどる */
function inRow(columns: readonly number[][], at: (bone: number) => Vec3, ring: boolean): number[][] {
  const center = middle(columns.map((c) => at(c[0])));
  if (ring) { const angle = (c: number[]) => { const p = sub(at(c[0]), center); return Math.atan2(p[0], p[2]); }; return [...columns].sort((a, b) => angle(a) - angle(b)); }
  const rest = [...columns], row: number[][] = [];
  const take = (score: (c: number[]) => number) => { const best = rest.reduce((a, b) => (score(b) < score(a) ? b : a)); rest.splice(rest.indexOf(best), 1); row.push(best); };
  if (rest.length > 0) take((c) => -length(sub(at(c[0]), center)));
  while (rest.length > 0) { const last = at(row[row.length - 1][0]); take((c) => length(sub(at(c[0]), last))); }
  return row;
}

/** Y軸を along へ、Z軸をなるべく out へ向ける回転（PMXの Y→X→Z の順の角度） */
function facing(along: Vec3, out: Vec3): Vec3 | null {
  const y = unit(along), z = y && unit(sub(out, [y[0] * dot(out, y), y[1] * dot(out, y), y[2] * dot(out, y)]));
  if (!y || !z) return null;
  const x = cross(y, z);
  return [Math.asin(clamp(-z[1], -1, 1)), Math.atan2(z[0], z[2]), Math.atan2(x[1], y[1])];
}

/** 選んだボーンに沿って剛体を置き、親の剛体とジョイントでつなぐ。 */
export function physicsForBones(model: PmxModel, selected: readonly number[], options: SwayOptions = swayDefaults): Command[] {
  const { shape, reverse, slack, group } = options, chosen = new Set(selected);
  const bones = selected.filter((b) => !(chosen.has(model.bones[b].parent) && isTip(model, b)));
  if (bones.length === 0) throw new CommandError("剛体を置けるボーンがありません");
  const bodies: Partial<PmxRigidBody>[] = [], joints: Partial<PmxJoint>[] = [], bodyOf = new Map<number, number>();
  model.rigidBodies.forEach((b, i) => { if (!bodyOf.has(b.bone)) bodyOf.set(b.bone, i); });
  if (bones.some((b) => bodyOf.has(b))) throw new CommandError("すでに剛体のあるボーンが含まれています");
  bones.forEach((b, i) => bodyOf.set(b, model.rigidBodies.length + i));

  const at = (b: number) => model.bones[b].position, found = columnsOf(model, bones), ring = options.cross === "ring";
  if (options.cross !== "none" && found.length < (ring ? 3 : 2)) throw new CommandError(`横のつなぎには、${ring ? 3 : 2}列以上のボーンを選んでください`);
  const row = options.cross === "none" ? found : inRow(found, at, ring);
  /** 根元が0、先が1 */
  const depth = new Map<number, number>();
  for (const column of row) column.forEach((b, k) => depth.set(b, column.length > 1 ? k / (column.length - 1) : 0));
  const between = ([root, tip]: readonly [number, number], b: number) => root + (tip - root) * depth.get(b)!;
  const middleOf = (b: number) => lerp(at(b), tailOf(model, b), 0.5);
  const neighbors = new Map<number, number[]>(), crossing: (readonly [number, number])[] = [];
  if (options.cross !== "none") row.forEach((column, i) => {
    const next = row[i + 1] ?? (ring ? row[0] : undefined);
    if (next) for (let k = 0; k < Math.min(column.length, next.length); k++) {
      const [a, b] = [column[k], next[k]];
      crossing.push([a, b]);
      neighbors.set(a, [...(neighbors.get(a) ?? []), b]);
      neighbors.set(b, [...(neighbors.get(b) ?? []), a]);
    }
  });
  const levels: Vec3[] = [];
  if (row.length >= 3) for (let k = 0; row.some((c) => k < c.length); k++) levels.push(middle(row.flatMap((c) => (k < c.length ? [middleOf(c[k])] : []))));
  const level = new Map(row.flatMap((c) => c.map((b, k) => [b, k] as const)));
  /** 箱の面を向ける、外向き。列が並ぶ向きに垂直な向きを使い、分からなければ中心から外へ */
  const outward = (b: number): Vec3 => {
    const near = neighbors.get(b) ?? [], center = levels[level.get(b)!], out: Vec3 = center ? sub(middleOf(b), center) : [0, 0, 1];
    const side = near.length === 2 ? sub(middleOf(near[1]), middleOf(near[0])) : near.length === 1 ? sub(middleOf(near[0]), middleOf(b)) : null;
    const normal = side && cross(side, sub(tailOf(model, b), at(b)));
    if (!normal || !unit(normal)) return out;
    return dot(normal, out) < 0 ? minus(normal) : normal;
  };

  const anchors: Partial<PmxRigidBody>[] = [];
  for (const b of bones) {
    const bone = model.bones[b], head = bone.position, tail = tailOf(model, b), d = sub(tail, head);
    const size = Math.max(length(d), 0.1), radius = Math.min(Math.max(size * 0.2, 0.1), 0.5);
    // カプセルのY軸をボーンの向きに合わせる（Y→X→Zの順の回転、Zは0）。
    const plain: Vec3 = [Math.acos(Math.max(-1, Math.min(1, d[1] / size))), Math.atan2(d[0], d[2]), 0];
    const near = neighbors.get(b) ?? [], gap = near.length > 0 ? near.reduce((s, x) => s + length(sub(middleOf(x), middleOf(b))), 0) / near.length : radius * 2;
    const rotation = shape === "box" ? facing(d, outward(b)) ?? plain : plain;
    bodies.push({
      name: bone.name, nameEn: bone.nameEn, bone: b, mode: 1,
      ...(shape === "box" ? { shape: 1, size: [gap * 0.45, size * 0.45, Math.max(radius * 0.4, 0.05)] } : { shape: 2, size: [radius, Math.max(size - radius * 2, 0.05), 0] }),
      position: lerp(head, tail, 0.5), rotation,
      group, collisionMask: 0xffff & ~(1 << group), mass: between(options.mass, b), linearDamping: 0.9, angularDamping: 0.99, friction: 0.5, restitution: 0,
    });
    let parent = bone.parent;
    for (let guard = 0; parent >= 0 && !bodyOf.has(parent) && guard < model.bones.length; guard++) parent = model.bones[parent].parent;
    if (parent < 0 && options.anchor && bone.parent >= 0) {
      const { name, nameEn, position } = model.bones[parent = bone.parent];
      bodyOf.set(parent, model.rigidBodies.length + bones.length + anchors.length);
      anchors.push({ name, nameEn, bone: parent, mode: 0, shape: 0, size: [radius, 0, 0], position, group, collisionMask: 0 });
    }
    if (bodyOf.has(parent)) {
      joints.push({ ...swing(between(options.angle, b), between(options.spring, b)), name: bone.name, nameEn: bone.nameEn, bodyA: bodyOf.get(parent)!, bodyB: bodyOf.get(b)!, position: head, rotation });
    }
  }
  // 裏ジョイントは、物理で動く剛体どうしのつなぎにだけ付ける。追従する剛体とのつなぎに付けても効かない
  const moving = (body: number) => (model.rigidBodies[body] ?? [...bodies, ...anchors][body - model.rigidBodies.length]).mode !== 0;
  const backs = !reverse ? [] : joints.filter((j) => moving(j.bodyA!)).map((j): Partial<PmxJoint> => ({
    ...j, name: `裏_${j.name}`, bodyA: j.bodyB, bodyB: j.bodyA, angularMin: minus(j.angularMax!), angularMax: minus(j.angularMin!),
  }));
  const across = crossing.map(([a, b]): Partial<PmxJoint> => {
    const room = length(sub(middleOf(a), middleOf(b))) * slack / 100, { name, nameEn } = model.bones[a];
    return {
      ...swing((between(options.angle, a) + between(options.angle, b)) / 2, 0), name: `横_${name}`, nameEn, bodyA: bodyOf.get(a)!, bodyB: bodyOf.get(b)!,
      position: lerp(middleOf(a), middleOf(b), 0.5), rotation: bodies[bodyOf.get(a)! - model.rigidBodies.length].rotation, linearMin: same(0 - room), linearMax: same(room),
    };
  });
  const all = [...joints, ...backs, ...across];
  return [{ op: "insert", target: "rigidBodies", items: [...bodies, ...anchors] }, ...(all.length > 0 ? [{ op: "insert", target: "joints", items: all } as const] : [])];
}

export const addSway: Tool = {
  id: "add-sway", label: "揺れものにする",
  help: "選んだボーンに剛体を置き、親の剛体とジョイントでつなぐ。スカートやマントは、横のつなぎを選ぶ",
  target: "bones",
  params: {
    cross: {
      kind: "choice", label: "横のつなぎ", default: "none", help: "隣の列の、同じ段とつなぐ。輪は、ぐるりと囲むスカートに使う",
      options: [{ value: "none", label: "なし" }, { value: "open", label: "隣の列" }, { value: "ring", label: "輪に閉じる" }],
    },
    slack: { kind: "number", label: "横の伸び縮み（％）", default: swayDefaults.slack, min: 0, max: 100, step: 5, help: "列の間隔に対する、横のつなぎのゆとり" },
    shape: { kind: "choice", label: "剛体の形", default: "capsule", options: [{ value: "capsule", label: "カプセル" }, { value: "box", label: "箱" }], help: "箱は、布の面に沿って平たく置く" },
    reverse: { kind: "boolean", label: "裏ジョイント", default: false, help: "剛体を入れ替えたジョイントを重ねて、長い列が伸びるのを抑える" },
    angleRoot: { kind: "number", label: "曲がる角度（根元）", default: 10, min: 0, max: 180, step: 1 },
    angleTip: { kind: "number", label: "曲がる角度（先）", default: 10, min: 0, max: 180, step: 1 },
    springRoot: { kind: "number", label: "ばね（根元）", default: 20, min: 0, step: 1 },
    springTip: { kind: "number", label: "ばね（先）", default: 20, min: 0, step: 1 },
    massRoot: { kind: "number", label: "質量（根元）", default: 1, min: 0.001, step: 0.1 },
    massTip: { kind: "number", label: "質量（先）", default: 1, min: 0.001, step: 0.1 },
    group: { kind: "number", label: "衝突グループ", default: 4, min: 1, max: 16, integer: true, step: 1, help: "1〜16。同じグループどうしは、ぶつからない" },
    anchor: { kind: "boolean", label: "体につなぐ剛体がなければ作る", default: true, help: "親のボーンに追従し、何ともぶつからない小さな剛体を置く" },
  },
  run({ model, selection, params: p, apply, note, select }) {
    const m: PmxModel = model, bodies = m.rigidBodies.length, joints = m.joints.length;
    apply(physicsForBones(m, selection, {
      shape: p.shape, cross: p.cross, slack: p.slack, reverse: p.reverse, group: p.group - 1, anchor: p.anchor,
      angle: [p.angleRoot, p.angleTip], spring: [p.springRoot, p.springTip], mass: [p.massRoot, p.massTip],
    }));
    const added = m.joints.slice(joints), starts = (x: string) => added.filter((j) => j.name.startsWith(x)).length;
    const across = p.cross === "none" ? 0 : starts("横_"), back = p.reverse ? starts("裏_") : 0;
    note(`剛体${m.rigidBodies.length - bodies}個と、ジョイント${added.length}個（縦${added.length - across - back}${across ? `、横${across}` : ""}${back ? `、裏${back}` : ""}）を加える`);
    const fixed = m.rigidBodies.slice(bodies).filter((b) => b.mode === 0);
    if (fixed.length > 0) note(`そのうち${fixed.length}個（${fixed.map((b) => b.name).join("、")}）は、体につなぐための、ボーンに追従する剛体`);
    const loose = m.rigidBodies.length - bodies - fixed.length - (added.length - across - back);
    if (loose > 0) note(`親をたどっても剛体がないボーンが${loose}個あります。体とつながらず、落ちてしまいます。先に、体のボーンに追従する剛体を置いてください`, "warning");
    select("rigidBodies", m.rigidBodies.flatMap((_, i) => (i >= bodies ? [i] : [])));
  },
};
