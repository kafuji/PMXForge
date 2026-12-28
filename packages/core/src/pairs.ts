/** 対応表。名前の違うモデルどうしで、どれがどれにあたるかを決める。画面、道具、AIが同じ答えを使う。 */
import { fail } from "./commands.ts";
import { standardName } from "./builtin/skeleton.ts";
import type { PmxModel } from "./model.ts";
import { closeEnough, closeness, meaningOf, tightName } from "./names.ts";
import { collectionLabels, getCollection, itemName } from "./schema.ts";
import type { Collection } from "./schema.ts";
import { groupKey, groupLabel, groupWith, swayGroups } from "./sway-groups.ts";
import type { SwayGroup } from "./sway-groups.ts";

/** 人かAIが決めた1組。番号は、index がモデル、from がお手本。from が -1 なら、対応なし */
export interface Pair { readonly index: number; readonly from: number }
export interface PairRow extends Pair {
  readonly name: string;
  readonly fromName: string | null;
  /** same: 同じ名前、guess: 名前や付いている所からの推定、chosen: 指定、none: 見つからない */
  readonly how: "same" | "guess" | "chosen" | "none";
}
export interface PairTable { readonly target: Collection; readonly by?: "sway" }

interface Named { readonly name: string; readonly nameEn?: string }
/** 名前の同じものが並ぶときは、同じ順番のものどうしを組にする */
function finder<T>(items: readonly T[], keyOf: (x: T) => string | null) {
  const found = new Map<string, number[]>();
  items.forEach((x, i) => { const key = keyOf(x); if (key) { const list = found.get(key); if (list) list.push(i); else found.set(key, [i]); } });
  return (key: string | null, nth: number): number => { const list = key ? found.get(key) : undefined; return list ? list[Math.min(nth, list.length - 1)] : -1; };
}
function counted<T>(items: readonly T[], keyOf: (x: T) => string | null): number[] {
  const counts = new Map<string | null, number>();
  return items.map((x) => { const key = keyOf(x), n = counts.get(key) ?? 0; counts.set(key, n + 1); return n; });
}

function matchItems(target: Collection, model: PmxModel, reference: PmxModel): (index: number) => readonly [number, "same" | "guess" | "none"] {
  const named = (m: PmxModel): readonly Named[] => (getCollection(m, target) as readonly (Named | string)[]).map((x) => (typeof x === "string" ? { name: x } : x));
  const here = named(model), there = named(reference);
  const boneOf = (m: PmxModel, x: Named) => { const name = target === "rigidBodies" ? m.bones[(x as unknown as { bone: number }).bone]?.name : target === "bones" ? x.name : undefined; return name === undefined ? null : standardName(name); };
  // 英名は、まとめて写しただけの同じ名前が並ぶことがあるので、両方に1つずつのときだけ使う
  const nameEn = (x: Named) => tightName(x.nameEn ?? ""), once = [here, there].map((list) => { const seen = counted(list, nameEn), twice = new Set(list.flatMap((x, i) => (seen[i] > 0 ? [nameEn(x)] : []))); return (key: string) => !twice.has(key); });
  const english = (_: PmxModel, x: Named) => { const key = nameEn(x); return key.length > 1 && once.every((f) => f(key)) ? key : null; };
  const keys: readonly (readonly ["same" | "guess", (m: PmxModel, x: Named) => string | null])[] = [
    ["same", (_, x) => x.name], ["same", (_, x) => tightName(x.name)], ["guess", boneOf], ["guess", english],
  ];
  const tries = keys.map(([how, key]) => ({ how, key: (x: Named) => key(model, x), find: finder(there, (x) => key(reference, x)), nth: counted(here, (x) => key(model, x)) }));
  const meanings = target === "materials" ? there.map((x) => meaningOf(x.name)) : [];
  return (index) => {
    const item = here[index];
    for (const { how, key, find, nth } of tries) { const from = find(key(item), nth[index]); if (from >= 0) return [from, how]; }
    if (meanings.length > 0) {
      const own = meaningOf(item.name), scores = meanings.map((m) => closeness(own, m)), best = Math.max(...scores);
      if (best >= closeEnough) return [scores.indexOf(best), "guess"];
    }
    return [-1, "none"];
  };
}

function matchGroup(group: SwayGroup, groups: readonly SwayGroup[]): readonly [SwayGroup | null, "same" | "guess" | "none"] {
  const same = groups.filter((g) => g.stem === group.stem && g.stem !== ""), exact = same.find((g) => g.region === group.region);
  if (exact) return [exact, "same"];
  const scores = groups.map((g) => { const near = closeness(group.meaning, g.meaning); return near < closeEnough ? 0 : near + (g.region === group.region ? 0.3 : 0); }), best = Math.max(0, ...scores);
  if (best > 0) return [groups[scores.indexOf(best)], "guess"];
  // 付いている所だけでは決めない。髪と耳、胸とネクタイのような、違うものを組にしてしまう
  return same.length > 0 ? [same[0], "guess"] : [null, "none"];
}

/** 対応表の行。selection のそれぞれ（by が sway なら、それを含むまとまり。選んでいなければすべて）に、相手を決める */
export function pairRows({ target, by }: PairTable, model: PmxModel, reference: PmxModel, selection: readonly number[], given: readonly Pair[] = []): PairRow[] {
  const there = getCollection(reference, target), here = getCollection(model, target);
  for (const { index, from } of given) {
    if (!(index in here)) fail(`${collectionLabels[target]} ${index} はありません`);
    if (from >= there.length) fail(`お手本に${collectionLabels[target]} ${from} はありません`);
  }
  if (by === "sway") {
    const groups = swayGroups(model), sources = swayGroups(reference), wanted = selection.length > 0 ? new Set(selection.map((i) => groupWith(groups, i))) : null;
    return groups.filter((g) => !wanted || wanted.has(g)).map((g) => {
      const chosen = given.findLast(({ index }) => g.strands.some((s) => s.levels.has(index)));
      const [from, how] = !chosen ? matchGroup(g, sources) : [chosen.from < 0 ? null : groupWith(sources, chosen.from) ?? fail(`お手本の剛体 ${chosen.from} は、揺れものではありません`), "chosen" as const];
      return { index: groupKey(g), name: groupLabel(g), from: from ? groupKey(from) : -1, fromName: from && groupLabel(from), how };
    });
  }
  const match = matchItems(target, model, reference), chosen = new Map(given.map((p) => [p.index, p.from]));
  return selection.map((index) => {
    const [from, how] = chosen.has(index) ? [chosen.get(index)!, "chosen" as const] : match(index);
    return { index, name: itemName(target, here[index]), from, fromName: from >= 0 ? itemName(target, there[from]) : null, how };
  });
}
/** 道具の設定にある対応表を、名前付きで読む。使わない表は除く。AIとコマンドに見せ、対象にない要素を指定していれば断る */
export function pairTables(tool: { readonly params?: Readonly<Record<string, { readonly kind: string }>> }, model: PmxModel, reference: PmxModel | null, selection: readonly number[], given: Readonly<Record<string, unknown>>): { readonly key: string; readonly rows: readonly PairRow[] }[] {
  return Object.entries(tool.params ?? {}).flatMap(([key, p]) => {
    const table = p as PairTable & { readonly kind: string; readonly unless?: string }, single = given[table.unless ?? ""];
    if (p.kind !== "pairs" || !reference || (typeof single === "number" && single >= 0)) return [];
    const pairs = (given[key] ?? []) as readonly Pair[], groups = table.by === "sway" ? swayGroups(model) : null;
    for (const { index } of pairs) {
      const covered = groups ? groupWith(groups, index)?.strands.some((s) => selection.length === 0 || selection.some((i) => s.levels.has(i))) : selection.includes(index);
      if (!covered) fail(`${key} の ${collectionLabels[table.target]} ${index} は、${groups ? "対象の揺れもの" : "対象"}に入っていません`);
    }
    return [{ key, rows: pairRows(table, model, reference, selection, pairs) }];
  });
}
/** 相手に選べるもの */
export const pairChoices = ({ target, by }: PairTable, reference: PmxModel): { readonly index: number; readonly name: string }[] =>
  by === "sway" ? swayGroups(reference).map((g) => ({ index: groupKey(g), name: groupLabel(g) })) : getCollection(reference, target).map((x, index) => ({ index, name: itemName(target, x) }));

const names = (list: readonly string[], sep = "") => `${list.slice(0, 5).join(sep)}${list.length > 5 ? `ほか${list.length - 5}個` : ""}`;
/** 推定したものと、相手のいないものの説明 */
export function pairNotes(rows: readonly PairRow[]): { readonly guessed: string | null; readonly alone: string | null } {
  const guessed = rows.filter((r) => r.how === "guess"), alone = rows.filter((r) => r.how === "none");
  return {
    guessed: guessed.length === 0 ? null : `名前などから推定した対応が${guessed.length}個ある。対応表で確かめる: ${names(guessed.map((r) => `「${r.name}」←「${r.fromName}」`), "、")}`,
    alone: alone.length === 0 ? null : `お手本に同じ名前がないので、写さない: ${names(alone.map((r) => `「${r.name}」`))}。対応表で選ぶと写せる`,
  };
}
