/** お手本の揺れものの設定を、名前や節の数が違う揺れものへ写す。髪の束やスカートのまとまりどうしを対応させ、根元から先までの同じ所の値を使う。 */
import { readPath } from "../commands.ts";
import type { Change, Command } from "../commands.ts";
import type { PmxJoint, PmxModel, PmxRigidBody, Vec3 } from "../model.ts";
import { pairNotes } from "../pairs.ts";
import type { PairRow } from "../pairs.ts";
import type { Tool } from "../plugin.ts";
import { inRange, itemFields } from "../schema.ts";
import { groupWith, placer, swayGroups } from "../sway-groups.ts";
import type { Link, Strand, SwayGroup } from "../sway-groups.ts";
import { bodyGroups, jointGroups } from "./copy.ts";
import { sub } from "./skeleton.ts";

/** 大きさはモデルごとに違うので、写さない */
const swayBodies = bodyGroups.filter((g) => g.value !== "shape");
const degree = Math.PI / 180;
const distance = (a: Vec3, b: Vec3) => Math.hypot(...sub(a, b));
/** 端数を付けずに、2つの値の間を取る。数でない値は、近いほうを使う */
function between(a: unknown, b: unknown, t: number, angle: boolean): unknown {
  if (t === 0) return a;
  if (Array.isArray(a) && Array.isArray(b)) return a.map((v, k) => between(v, b[k], t, angle));
  if (typeof a !== "number" || typeof b !== "number") return t < 0.5 ? a : b;
  if (a === b) return a;
  const value = a + (b - a) * t;
  return angle ? Number((value / degree).toFixed(3)) * degree : Number(value.toPrecision(5));
}
/** 途中の値に意味がない項目 */
const stepped = new Set(["mode", "group", "collisionMask"]);

interface Spot<T> { readonly item: T; /** 根元が0、先が1 */ readonly t: number; readonly at: Vec3 }
/** t の前後の段から、いちばん近い場所のものを1つずつ選ぶ */
function around<T>(spots: readonly Spot<T>[], t: number, at: Vec3): readonly [T, T, number] {
  const near = (level: number) => spots.filter((s) => s.t === level).reduce((a, b) => (distance(b.at, at) < distance(a.at, at) ? b : a)).item;
  const levels = [...new Set(spots.map((s) => s.t))].sort((a, b) => a - b), exact = levels.find((x) => Math.abs(x - t) < 1e-6);
  if (exact !== undefined || t <= levels[0] || t >= levels.at(-1)!) { const only = near(exact ?? (t <= levels[0] ? levels[0] : levels.at(-1)!)); return [only, only, 0]; }
  const upper = levels.findIndex((x) => x > t), [a, b] = [levels[upper - 1], levels[upper]];
  return [near(a), near(b), (t - a) / (b - a)];
}

/** ジョイントから見て、先の剛体がある軸。軸の付け方がモデルで違うと、X・Y・Z の範囲やばねの意味が変わる */
function tipAxis(model: PmxModel, joint: PmxJoint, link: Link): number {
  const [dx, dy, dz] = sub(model.rigidBodies[link.tip].position, joint.position), [x, y, z] = joint.rotation;
  const [cx, sx, cy, sy, cz, sz] = [x, y, z].flatMap((a) => [Math.cos(a), Math.sin(a)]);
  const ax = cy * dx - sy * dz, az = sy * dx + cy * dz, by = cx * dy + sx * az, bz = cx * az - sx * dy;
  const local = [cz * ax + sz * by, cz * by - sz * ax, bz].map(Math.abs), most = Math.max(...local);
  return most < 1e-4 ? -1 : local.indexOf(most);
}
const uneven = (j: PmxJoint) => [j.angularMin, j.angularMax, j.angularSpring, j.linearMin, j.linearMax, j.linearSpring].some(([x, y, z]) => x !== y || y !== z);

const levelOf = (s: Strand, level: number) => (s.depth === 0 ? 0 : level / s.depth);
const bodySpots = (model: PmxModel, s: Strand, place: (p: Vec3) => Vec3): Spot<PmxRigidBody>[] => s.bodies.map((b) => ({ item: model.rigidBodies[b], t: levelOf(s, s.levels.get(b)!), at: place(model.rigidBodies[b].position) }));
const allBodies = (g: SwayGroup) => g.strands.flatMap((s) => s.bodies);

export const copySway: Tool = {
  id: "copy-sway", label: "お手本から揺れものの設定を写す", target: "rigidBodies", min: 0, reference: true,
  help: "髪の束、スカート、胸などの揺れ方を、お手本モデルから写す。名前や節の数が違っても、根元から先までの同じ所の値を使う。剛体を選ばなければ、すべての揺れものが対象。名前、つながり、位置、向き、大きさは写さない",
  params: {
    pairs: { kind: "pairs", target: "rigidBodies", by: "sway", label: "対応表", help: "このモデルの揺れもののそれぞれに、お手本のどの揺れものから写すか" },
    fields: { kind: "choices", label: "写す項目", options: [...swayBodies, ...jointGroups].map(({ value, label }) => ({ value, label })), default: [...swayBodies, ...jointGroups].filter((g) => g.on).map((g) => g.value) },
  },
  run({ model, reference, selection, params, apply, note, select }) {
    const now = model as PmxModel, from = reference!, rows = params.pairs as readonly PairRow[], here = swayGroups(now), there = swayGroups(from), wanted = new Set(selection);
    const paths = (groups: readonly { value: string; paths: readonly string[] }[]) => groups.filter((g) => params.fields.includes(g.value)).flatMap((g) => g.paths);
    const bodyPaths = paths(swayBodies), jointPaths = paths(jointGroups), commands: Command[] = [], touched: number[] = [];
    if (here.length === 0) { note("ジョイントや物理演算で揺れる剛体が、このモデルにありません", "warning"); return; }
    if (bodyPaths.length + jointPaths.length === 0) { note("写す項目が選ばれていません", "warning"); return; }
    let left = 0, turned = 0, linked = 0;
    for (const row of rows) {
      if (row.from < 0) continue;
      const group = groupWith(here, row.index)!, source = groupWith(there, row.from)!;
      const placeHere = placer(allBodies(group).map((b) => now.rigidBodies[b].position)), placeThere = placer(allBodies(source).map((b) => from.rigidBodies[b].position));
      const strands = group.strands.filter((s) => wanted.size === 0 || s.bodies.some((b) => wanted.has(b)));
      let bodies = 0, joints = 0, resized = false;
      for (const strand of strands) {
        const root = placeHere(now.rigidBodies[strand.root].position);
        const like = source.strands.reduce((a, b) => (distance(placeThere(from.rigidBodies[b.root].position), root) < distance(placeThere(from.rigidBodies[a.root].position), root) ? b : a));
        if (like.depth !== strand.depth) resized = true;
        const spots = bodySpots(from, like, placeThere);
        for (const { item: b, t, at } of strand.bodies.map((b) => ({ item: b, t: levelOf(strand, strand.levels.get(b)!), at: placeHere(now.rigidBodies[b].position) }))) {
          const [low, high, k] = around(spots, t, at);
          const changes = bodyPaths.map((path): Change => ({ path, value: inRange("rigidBodies", path, between(readPath(low, itemFields.rigidBodies, path), readPath(high, itemFields.rigidBodies, path), stepped.has(path) ? Math.round(k) : k, false)) }));
          if (changes.length > 0) commands.push({ op: "update", target: "rigidBodies", where: { indices: [b] }, changes });
          touched.push(b);
          bodies++;
        }
        if (jointPaths.length === 0) continue;
        for (const link of strand.links) {
          const joint = now.joints[link.joint], same = like.links.filter((x) => x.kind === link.kind);
          if (same.length === 0) { left++; continue; }
          const [low, high, k] = around(same.map((x): Spot<Link> => ({ item: x, t: levelOf(like, x.level), at: placeThere(from.joints[x.joint].position) })), levelOf(strand, link.level), placeHere(joint.position));
          const [a, b] = [from.joints[low.joint], from.joints[high.joint]], mine = tipAxis(now, joint, link), theirs = tipAxis(from, a, low);
          if (mine >= 0 && theirs >= 0 && mine !== theirs && uneven(a)) turned++;
          commands.push({ op: "update", target: "joints", where: { indices: [link.joint] }, changes: jointPaths.map((path): Change => ({ path, value: between(readPath(a, itemFields.joints, path), readPath(b, itemFields.joints, path), k, path.startsWith("angularM")) })) });
          joints++;
          linked++;
        }
      }
      note(`「${row.name}」←「${row.fromName}」${row.how === "guess" ? "（推定）" : ""}: 剛体${bodies}個、ジョイント${joints}個${resized ? "。節の数が違うので、根元から先までの間の値を補う" : ""}`);
    }
    if (commands.length > 0) { apply(commands); select("rigidBodies", touched); }
    const { alone } = pairNotes(rows);
    if (alone) note(alone, "warning");
    if (left > 0) note(`お手本に、横のつなぎか裏ジョイントがないので、ジョイント${left}個は変えない`, "warning");
    if (turned > 0) note(`ジョイント${linked}個のうち${turned}個は、軸の向きがお手本と違う。X・Y・Z の範囲やばねが、別の向きに効くことがある。「揺らす」で確かめる`, turned * 4 >= linked ? "warning" : "info");
  },
};
