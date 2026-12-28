/**
 * 左右の対応。名前から反対側の要素を見つけ、X=0の面で値を反転する。
 * 対称な要素を片側だけ編集したとき、もう片側へ同じ編集を加えるためのコマンドを作る。
 */
import { applyCommands, CommandError, readPath, select } from "./commands.ts";
import type { Change, Command } from "./commands.ts";
import { sameValue } from "./diff.ts";
import type { PmxBone, PmxModel, Vec3 } from "./model.ts";
import { itemFields } from "./schema.ts";
import type { Collection } from "./schema.ts";

export const mirrorTargets = ["bones", "rigidBodies", "joints"] as const;
export type MirrorTarget = (typeof mirrorTargets)[number];
export const isMirrorTarget = (target: string): target is MirrorTarget => (mirrorTargets as readonly string[]).includes(target);

// ---- 名前 ----

const swapped: Record<string, string> = {
  左: "右", 右: "左", L: "R", R: "L", l: "r", r: "l", Ｌ: "Ｒ", Ｒ: "Ｌ", ｌ: "ｒ", ｒ: "ｌ",
  left: "right", right: "left", Left: "Right", Right: "Left", LEFT: "RIGHT", RIGHT: "LEFT",
};
/** 英字に続いていない L・R。hair.L、hair_L.001、L_hair、J_Bip_L_Hand、髪L1 など */
const letter = /(?<![A-Za-zＡ-Ｚａ-ｚ])[LRlrＬＲｌｒ](?![A-Za-zＡ-Ｚａ-ｚ])/g;
/** 名前の先頭か末尾（番号の前）、または単語の始まりの left・right。bright などの一部は除く */
const word = /^(?:left|right)|(?<![BbFfWw]|[Aa]l|[Uu]p)right(?=[_.\- ]?\d*$)|(?<![Cc])left(?=[_.\- ]?\d*$)|(?<![A-Za-z])(?:left|right)(?![a-z])|(?<![A-Z])(?:Left|Right)(?![a-z])|(?<![A-Za-z])(?:LEFT|RIGHT)(?![A-Za-z])/g;

/** 反対側の名前の候補。ありそうな順に並べる。左右の区別がない名前なら空 */
export function mirrorNames(name: string): string[] {
  const out: string[] = [];
  const add = (next: string) => { if (next !== name && !out.includes(next)) out.push(next); };
  // 「左右」は両方をまとめて指すので、そのまま残す。
  const sides = [...name.matchAll(/左右|右左|左|右/g)].filter((m) => m[0].length === 1);
  const swapAt = (matches: readonly RegExpMatchArray[]) => matches.reduceRight((s, m) => s.slice(0, m.index!) + swapped[m[0]] + s.slice(m.index! + m[0].length), name);
  if (sides.length > 0) { add(swapAt(sides)); add(swapAt(sides.slice(0, 1))); }
  const letters = [...name.matchAll(letter)];
  // Blenderと同じく、末尾（.001 などの番号は除く）を先頭より優先する。
  for (const m of [...letters].reverse()) add(swapAt([m]));
  for (const m of [...name.matchAll(word)].reverse()) add(swapAt([m]));
  return out;
}
export const mirrorName = (name: string): string | null => mirrorNames(name)[0] ?? null;

// ---- 組 ----

interface Placed { readonly name: string; readonly position: Vec3 }
const known = new WeakMap<readonly Placed[], Int32Array>();

/** 要素ごとの、反対側の番号。相手がいなければ -1。同じ名前が複数あれば、反転した位置に近いものと組にする。 */
export function sidePairs(model: PmxModel, target: MirrorTarget): Int32Array {
  const items: readonly Placed[] = model[target];
  const done = known.get(items);
  if (done) return done;
  const byName = new Map<string, number[]>();
  items.forEach((x, i) => { const list = byName.get(x.name); if (list) list.push(i); else byName.set(x.name, [i]); });
  const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] + b[0], a[1] - b[1], a[2] - b[2]);
  const best = Int32Array.from(items, (x) => {
    const list = mirrorNames(x.name).map((n) => byName.get(n)).find((l) => l !== undefined);
    return list ? list.reduce((a, b) => (distance(x.position, items[b].position) < distance(x.position, items[a].position) ? b : a)) : -1;
  });
  const pairs = best.map((other, i) => (other >= 0 && best[other] === i ? other : -1));
  known.set(items, pairs);
  return pairs;
}

/** 左右の両方が選ばれているときに、元にする側か。X+ の側（モデルの左）を元にする。 */
export function leadsPair(model: PmxModel, target: MirrorTarget, index: number, other: number): boolean {
  const a = model[target][index].position[0], b = model[target][other].position[0];
  return a === b ? index < other : a > b;
}

// ---- 値の反転 ----

const zero = (n: number) => (n === 0 ? 0 : n);
const flip = ([x, y, z]: Vec3): Vec3 => [zero(-x), y, z];
const flipAngles = ([x, y, z]: Vec3): Vec3 => [x, zero(-y), zero(-z)];
const limits: Record<string, { other: string; flips: (axis: number) => boolean }> = {
  linearMin: { other: "linearMax", flips: (i) => i === 0 }, linearMax: { other: "linearMin", flips: (i) => i === 0 },
  angularMin: { other: "angularMax", flips: (i) => i > 0 }, angularMax: { other: "angularMin", flips: (i) => i > 0 },
};
const references: Record<string, MirrorTarget> = { parent: "bones", bone: "bones", bodyA: "rigidBodies", bodyB: "rigidBodies" };
const structs = ["tailBone", "tailOffset", "inherit", "fixedAxis", "localAxis", "ik"] as const;

/** 番号を反対側のものに直す。左右のある名前なのに相手がいなければ null */
export type Opposite = (target: MirrorTarget, index: number) => number | null;

function mirrorStruct(b: PmxBone, key: (typeof structs)[number], opposite: Opposite): unknown {
  const ref = (i: number) => opposite("bones", i) ?? i;
  switch (key) {
    case "tailBone": return b.tailBone === null ? null : ref(b.tailBone);
    case "tailOffset": return b.tailOffset && flip(b.tailOffset);
    case "fixedAxis": return b.fixedAxis && flip(b.fixedAxis);
    case "inherit": return b.inherit && { ...b.inherit, parent: ref(b.inherit.parent) };
    case "localAxis": return b.localAxis && { x: flip(b.localAxis.x), z: flip(b.localAxis.z) };
    case "ik": return b.ik && {
      ...b.ik, target: ref(b.ik.target), links: b.ik.links.map(({ bone, limit }) => {
        if (!limit) return { bone: ref(bone), limit };
        const [a, c] = [flipAngles(limit.min), flipAngles(limit.max)];
        return { bone: ref(bone), limit: { min: [a[0], c[1], c[2]], max: [c[0], a[1], a[2]] } };
      }),
    };
  }
}

/** before から after への変化だけを current に加える。変わっていない所は current のまま残す。 */
function carry(before: unknown, after: unknown, current: unknown): unknown {
  if (sameValue(before, after)) return current;
  const isNode = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && typeof (v as unknown[])[0] !== "number";
  if (!isNode(before) || !isNode(after) || !isNode(current)) return after;
  const keys = Object.keys(after);
  if (![before, current].every((v) => Object.keys(v).length === keys.length && Array.isArray(v) === Array.isArray(after))) return after;
  const next = keys.map((k) => [k, carry(before[k], after[k], current[k])] as const);
  return Array.isArray(after) ? next.map(([, v]) => v) : Object.fromEntries(next);
}

/** path の項目を after と左右対称にする変更。other は反対側の今の値で、新しく作るときは null */
function mirrorChange(target: MirrorTarget, path: string, before: object | null, after: object, other: object | null, opposite: Opposite): Change[] {
  const [key, sub] = path.split("."), value = (after as Record<string, any>)[key];
  const axes = sub === undefined ? [0, 1, 2] : [Number(sub)];
  if (key === "name" || key === "nameEn") {
    const name = value === "" ? "" : mirrorName(value);
    return name === null ? [] : [{ path, value: name }];
  }
  if (key === "position") return axes.map((i) => ({ path: `position.${i}`, value: flip(value)[i] }));
  // 向きは3つの角度で1つの量なので、まとめて合わせる。
  if (key === "rotation") return [{ path: key, value: flipAngles(value) }];
  if (key in limits) {
    const { other: opposed, flips } = limits[key];
    return axes.map((i) => (flips(i) ? { path: `${opposed}.${i}`, value: zero(-value[i]) } : { path: `${key}.${i}`, value: value[i] }));
  }
  if (key in references) {
    const index = opposite(references[key], value);
    return index === null ? [] : [{ path, value: index }];
  }
  if (target === "bones" && structs.includes(key as "ik")) {
    const mirrored = (b: object) => mirrorStruct(b as PmxBone, key as "ik", opposite), next = mirrored(after);
    return [{ path: key, value: before && other ? carry(mirrored(before), next, (other as Record<string, unknown>)[key]) : next }];
  }
  return [{ path, value: readPath(after, itemFields[target], path) }];
}

/** 反対側に新しく作る要素。つなぐ相手がいないジョイントは作れないので null */
export function mirrorItem(target: MirrorTarget, item: object, opposite: Opposite): object | null {
  const changes = Object.keys(itemFields[target]).flatMap((key) => mirrorChange(target, key, null, item, null, opposite));
  const made = Object.fromEntries(changes.map(({ path, value }) => [path, value]));
  if (target === "joints" && !("bodyA" in made && "bodyB" in made)) return null;
  if (target === "bones") made.parent ??= (item as PmxBone).parent;
  return made;
}

const finder = (model: PmxModel): Opposite => (target, index) => {
  const item = model[target][index], other = sidePairs(model, target)[index];
  return !item ? index : other >= 0 ? other : mirrorName(item.name) === null ? index : null;
};
/** 要素を反対側の末尾に作るコマンド。一緒に作るもの同士は、作ったものを指す。 */
function insertMirrored(model: PmxModel, target: MirrorTarget, sources: readonly number[], opposite: Opposite): Command[] {
  // 先に作れるものだけに絞り、番号がずれないようにする。
  const made = sources.filter((i) => mirrorItem(target, model[target][i], opposite) !== null), start = model[target].length;
  const within: Opposite = (t, i) => (t === target && made.includes(i) ? start + made.indexOf(i) : opposite(t, i));
  return made.length === 0 ? [] : [{ op: "insert", target, items: made.map((i) => mirrorItem(target, model[target][i], within)) }];
}

// ---- 編集 ----

/** 選んだ要素を反対側へ写す。相手がいれば値を合わせ、いなければ作る。 */
export function mirrorToOpposite(model: PmxModel, target: MirrorTarget, indices: readonly number[]): Command[] {
  const pairs = sidePairs(model, target), chosen = new Set(indices), find = finder(model);
  const sided = indices.filter((i) => mirrorName(model[target][i].name) !== null);
  if (sided.length === 0) throw new CommandError("名前に左右（左/右、.L/.R など）が付いた要素を選んでください");
  if (sided.some((i) => chosen.has(pairs[i]))) throw new CommandError("左右の両方が選ばれています。片側だけを選んでください");
  const missing = sided.filter((i) => pairs[i] < 0);
  const opposite: Opposite = (t, i) => {
    const found = find(t, i);
    if (found === null && !(t === target && missing.includes(i))) throw new CommandError(`反対側の「${mirrorName(model[t][i].name)}」がありません`);
    return found;
  };
  const paths = Object.keys(itemFields[target]).filter((key) => key !== "name" && key !== "nameEn");
  const updates = sided.filter((i) => pairs[i] >= 0).map((i): Command => ({
    op: "update", target, where: { indices: [pairs[i]] }, changes: paths.flatMap((path) => mirrorChange(target, path, null, model[target][i], null, opposite)),
  }));
  return [...updates, ...insertMirrored(model, target, missing, opposite)];
}

/**
 * ミラー編集。commands の後ろに、反対側へ同じ編集を加えるコマンドを足して返す。
 * both は、組の両方を同時に編集したときの扱い。follow: X+ 側に合わせる、keep: 書かれたとおりにする。
 */
export function mirrorEdit(model: PmxModel, commands: readonly Command[], both: "follow" | "keep"): readonly Command[] {
  if (!commands.some((c) => "target" in c && isMirrorTarget(c.target))) return commands;
  // 要素の身元。元からあるものは元の番号、追加したものはその続きの番号で表す。
  const ids = Object.fromEntries(mirrorTargets.map((t) => [t, [...model[t].keys()]])) as Record<MirrorTarget, number[]>;
  const touched = { bones: new Map<number, Set<string>>(), rigidBodies: new Map<number, Set<string>>(), joints: new Map<number, Set<string>>() };
  const removed = { bones: new Set<number>(), rigidBodies: new Set<number>(), joints: new Set<number>() };
  let serial = Math.max(...mirrorTargets.map((t) => model[t].length)), after = model;
  try {
    for (const c of commands) {
      if ("target" in c && isMirrorTarget(c.target)) {
        const list = ids[c.target];
        if (c.op === "insert") list.splice(c.at ?? list.length, 0, ...c.items.map(() => serial++));
        else {
          const chosen = select(after, c.target, c.where), inside = new Set(chosen);
          if (c.op === "update") for (const i of chosen) {
            const paths = touched[c.target].get(list[i]) ?? new Set();
            for (const { path } of c.changes) paths.add(path);
            touched[c.target].set(list[i], paths);
          } else {
            const kept = list.filter((_, i) => !inside.has(i)), taken = chosen.map((i) => list[i]);
            if (c.op === "move") kept.splice(c.to, 0, ...taken);
            else {
              for (const id of taken) removed[c.target].add(id);
              // 剛体を失ったジョイントは一緒に消える。
              if (c.target === "rigidBodies") ids.joints = ids.joints.filter((_, i) => !inside.has(after.joints[i].bodyA) && !inside.has(after.joints[i].bodyB));
            }
            ids[c.target] = kept;
          }
        }
      }
      after = applyCommands(after, [c]);
    }
  } catch { return commands; } // 誤りは、呼んだ側が commands を当てるときに報告する

  const places = Object.fromEntries(mirrorTargets.map((t) => [t, new Map(ids[t].map((id, i) => [id, i]))])) as Record<MirrorTarget, Map<number, number>>;
  const isOriginal = (t: MirrorTarget, id: number) => id < model[t].length;
  const partner = (t: MirrorTarget, id: number) => (isOriginal(t, id) ? sidePairs(model, t)[id] : -1);
  let now = after;
  // 名前を変えた直後でも、元の組で相手を探す。
  const opposite: Opposite = (t, index) => {
    const id = ids[t][index], other = id === undefined ? -1 : partner(t, id);
    return places[t].get(other) ?? finder(now)(t, index);
  };

  const updates: Command[] = [];
  for (const t of mirrorTargets) for (const [id, paths] of touched[t]) {
    const other = partner(t, id), from = places[t].get(id), to = places[t].get(other);
    if (from === undefined || to === undefined) continue;
    const others = touched[t].get(other);
    if (others && (both === "keep" || !leadsPair(model, t, id, other))) continue;
    const changes = [...new Set([...paths, ...(others ?? [])])]
      .flatMap((path) => mirrorChange(t, path, model[t][id], after[t][from], after[t][to], opposite));
    if (changes.length > 0) updates.push({ op: "update", target: t, where: { indices: [to] }, changes });
  }
  const inserts: Command[] = [];
  for (const t of mirrorTargets) {
    const sources = ids[t].flatMap((id, i) => (!isOriginal(t, id) && mirrorName(now[t][i].name) !== null && sidePairs(now, t)[i] < 0 ? [i] : []));
    const added = insertMirrored(now, t, sources, opposite);
    now = applyCommands(now, added);
    inserts.push(...added);
  }
  const removes = (["joints", "rigidBodies", "bones"] as const).flatMap((t): Command[] => {
    const indices = [...removed[t]].flatMap((id) => places[t].get(partner(t, id)) ?? []);
    return indices.length > 0 ? [{ op: "remove", target: t, where: { indices } }] : [];
  });
  const extra = [...updates, ...inserts, ...removes];
  return extra.length > 0 ? [...commands, ...extra] : commands;
}
