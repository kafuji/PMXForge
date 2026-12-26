/**
 * AIのスクリプトが書き換えたモデルを受け取る口。
 * スクリプトは囲いの中で写しを自由に書き換える。ここで形を確かめ、変わった所だけを差し替えたモデルにする。
 */
import { applyChanges, createItem, fail, integer, orderChanges, updateItem } from "./commands.ts";
import type { Change, Command } from "./commands.ts";
import { sameValue } from "./diff.ts";
import { origin, WeightType } from "./model.ts";
import type { PmxHeader, PmxMaterial, PmxModel, PmxVertices } from "./model.ts";
import { collectionLabels, collections, getCollection, infoFields, itemFields, itemName } from "./schema.ts";
import type { Collection, CollectionItem } from "./schema.ts";
import { validateModel } from "./validate.ts";
import type { Issue } from "./validate.ts";

type Loose = Record<string, unknown>;
type Numbers = Float32Array | Int32Array | Uint8Array | Uint32Array;

/** スクリプトの後の材質が名乗る、元の番号。{ ...x } の写しも同じ番号を名乗る。-1 はコマンドで足したもの、null は目印のないもの */
export type Claim = number | null;

const isObject = (v: unknown): v is Loose => typeof v === "object" && v !== null && !Array.isArray(v) && !ArrayBuffer.isView(v);

function only(given: Loose, keys: readonly string[], where: string): void {
  const extra = Object.keys(given).filter((k) => !keys.includes(k));
  if (extra.length > 0) fail(`${where}に、使えない項目「${extra[0]}」があります（使える項目: ${keys.join(", ")}）`);
}

/**
 * スクリプトの結果を、before を基にしたモデルにする。変わっていない要素は before と同じ参照のまま残す。
 * 何も変わっていなければ before をそのまま返す。形が不正か、モデルを新しく壊していれば CommandError。
 * from は、draft の材質ごとに、before のどれを名乗るか。写しでは目印が消えるので、囲いの中で調べたものを受け取る。
 */
export function sealModel(before: PmxModel, draft: unknown, from: readonly Claim[] = []): PmxModel {
  if (!isObject(draft)) return fail("model がオブジェクトではありません");
  only(draft, Object.keys(before), "model ");
  for (const c of collections) if (!Array.isArray(draft[c])) fail(`model.${c} は配列にしてください`);
  const header = sealHeader(before.header, draft.header);
  // 番号の範囲は、書き換えた後の個数で確かめる
  const lists = Object.fromEntries(collections.map((c) => [c, draft[c]]));
  const vertices = sealVertices(before, header, draft.vertices, (draft.bones as unknown[]).length);
  const scope = { ...before, ...lists, header, vertices } as PmxModel;
  const after = {
    ...before, header, vertices,
    info: sealInfo(before, draft.info),
    indices: numbers(before.indices, draft.indices, Uint32Array, "indices"),
    ...Object.fromEntries(collections.map((c) => [c, sealList(before, scope, c, draft[c] as unknown[], from)])),
    tail: numbers(before.tail, draft.tail, Uint8Array, "tail"),
  } as PmxModel;
  if ((Object.keys(before) as (keyof PmxModel)[]).every((k) => after[k] === before[k])) return before;

  if (before.tail.length > 0 && after.tail === before.tail
    && (after.vertices.count !== before.vertices.count || after.materials.length !== before.materials.length || after.rigidBodies.length !== before.rigidBodies.length)) {
    fail("ソフトボディを含むPMX 2.1では、頂点・材質・剛体の数を変えられません");
  }
  const broken = newProblems(before, after).filter((x) => x.severity === "error");
  if (broken.length > 0) {
    fail(`モデルが壊れるため、変更しませんでした:\n${broken.slice(0, 10).map((x) => `- ${x.target === "geometry" ? "" : `${x.target} ${x.index}: `}${x.message}`).join("\n")}${broken.length > 10 ? `\nほか${broken.length - 10}件` : ""}`);
  }
  return after;
}

/** 編集で新しく増えた問題。番号がずれただけのものは数えない。 */
export function newProblems(before: PmxModel, after: PmxModel): Issue[] {
  const known = new Map<string, number>(), key = (x: Issue) => `${x.severity} ${x.target} ${x.message}`;
  for (const x of validateModel(before)) known.set(key(x), (known.get(key(x)) ?? 0) + 1);
  return validateModel(after).filter((x) => {
    const left = known.get(key(x)) ?? 0;
    known.set(key(x), left - 1);
    return left <= 0;
  });
}

function sealHeader(before: PmxHeader, given: unknown): PmxHeader {
  if (sameValue(before, given)) return before;
  if (!isObject(given)) return fail("model.header の形が不正です");
  const { version, encoding, additionalUvCount } = given;
  if (version !== 2 && version !== 2.1) return fail("header.version は 2 か 2.1 です");
  if (encoding !== 0 && encoding !== 1) return fail("header.encoding は 0（UTF-16）か 1（UTF-8）です");
  // 番号のバイト幅は、書き出すときに要素の数から決まる
  const next = { ...before, version, encoding, additionalUvCount: integer(additionalUvCount, "header.additionalUvCount", 0, 4) } as const;
  return sameValue(before, next) ? before : next;
}

function sealInfo(model: PmxModel, given: unknown): PmxModel["info"] {
  if (!isObject(given)) return fail("model.info の形が不正です");
  only(given, Object.keys(infoFields), "info ");
  const changes = changed(model.info as unknown as Loose, given);
  return changes.length === 0 ? model.info : applyChanges(model, model.info, infoFields, [], changes);
}

const changed = (base: Loose, given: Loose): Change[] =>
  Object.entries(given).filter(([key, value]) => value !== undefined && !sameValue(base[key], value)).map(([path, value]) => ({ path, value }));

/** 型付き配列にそろえる。元と同じなら元の参照、元にあった数値でない値は、そのままなら通す。 */
function numbers<T extends Numbers>(before: T, given: unknown, type: { from(x: ArrayLike<number>): T }, path: string, length?: number): T {
  if (sameValue(before, given)) return before;
  if (!Array.isArray(given) && !(ArrayBuffer.isView(given) && !(given instanceof DataView))) return fail(`${path} は数値の配列にしてください`);
  const source = given as unknown as ArrayLike<number>;
  if (length !== undefined && source.length !== length) return fail(`${path} の長さは ${length} にしてください（今は ${source.length}）`);
  const out = type.from(source), whole = !(out instanceof Float32Array);
  for (let i = 0; i < out.length; i++) {
    if (Object.is(out[i], before[i])) continue;
    if (!Number.isFinite(out[i]) || (whole && source[i] !== out[i])) fail(`${path}[${i}] の値が不正です: ${source[i]}`);
  }
  return sameValue(before, out) ? before : out;
}

const vertexKeys = ["count", "positions", "normals", "uvs", "additionalUvs", "weightTypes", "boneIndices", "boneWeights", "sdef", "edgeScales"] as const;

function sealVertices({ vertices: before }: PmxModel, header: PmxHeader, given: unknown, bones: number): PmxVertices {
  if (!isObject(given)) return fail("model.vertices の形が不正です");
  only(given, vertexKeys, "vertices ");
  const count = ((given.positions as ArrayLike<number> | undefined)?.length ?? NaN) / 3;
  if (!Number.isInteger(count)) return fail("vertices.positions の長さは、頂点の数の3倍にしてください");
  if (given.count !== count && given.count !== before.count) return fail(`vertices.count（${given.count}）が positions の長さ（${count}頂点分）と合いません`);
  const floats = (key: "positions" | "normals" | "uvs" | "additionalUvs" | "boneWeights" | "edgeScales", width: number) =>
    numbers(before[key], given[key], Float32Array, `vertices.${key}`, count * width);
  const next = {
    count, positions: floats("positions", 3), normals: floats("normals", 3), uvs: floats("uvs", 2),
    additionalUvs: floats("additionalUvs", header.additionalUvCount * 4),
    weightTypes: numbers(before.weightTypes, given.weightTypes, Uint8Array, "vertices.weightTypes", count),
    boneIndices: numbers(before.boneIndices, given.boneIndices, Int32Array, "vertices.boneIndices", count * 4),
    boneWeights: floats("boneWeights", 4),
    sdef: given.sdef === null || given.sdef === undefined ? null : numbers(before.sdef ?? new Float32Array(0), given.sdef, Float32Array, "vertices.sdef", count * 9),
    edgeScales: floats("edgeScales", 1),
  };
  if (vertexKeys.every((k) => next[k] === before[k])) return before;
  return sealWeights(before, next, bones);
}

/** ウェイトを、ファイルから読んだときと同じ形にそろえる。使わない枠は番号 -1、重み 0。2本のときの2個目は 1 - w。 */
function sealWeights(before: PmxVertices, next: PmxVertices, bones: number): PmxVertices {
  if (next.weightTypes === before.weightTypes && next.boneIndices === before.boneIndices && next.boneWeights === before.boneWeights && next.sdef === before.sdef) return next;
  const boneIndices = next.boneIndices.slice(), boneWeights = next.boneWeights.slice();
  for (let i = 0; i < next.count; i++) {
    const type = next.weightTypes[i], at = i * 4;
    if (type > WeightType.QDEF) fail(`vertices.weightTypes[${i}] は 0〜4 です: ${type}`);
    if (type === WeightType.SDEF && !next.sdef) fail("SDEFの頂点があるので、vertices.sdef（頂点ごとに C, R0, R1 の9個）が必要です");
    const used = type === WeightType.BDEF1 ? 1 : type === WeightType.BDEF2 || type === WeightType.SDEF ? 2 : 4;
    for (let k = 0; k < 4; k++) {
      if (k >= used) { boneIndices[at + k] = -1; boneWeights[at + k] = 0; continue; }
      const bone = boneIndices[at + k];
      if ((bone < -1 || bone >= bones) && bone !== before.boneIndices[at + k]) fail(`vertices.boneIndices[${at + k}] のボーン ${bone} はありません`);
    }
    if (used === 1) boneWeights[at] = 1;
    if (used === 2) boneWeights[at + 1] = 1 - boneWeights[at];
  }
  return {
    ...next,
    boneIndices: sameValue(before.boneIndices, boneIndices) ? before.boneIndices : boneIndices,
    boneWeights: sameValue(before.boneWeights, boneWeights) ? before.boneWeights : boneWeights,
  };
}

function sealList(before: PmxModel, scope: PmxModel, target: Collection, given: readonly unknown[], from: readonly Claim[]): readonly unknown[] {
  const old = getCollection(before, target) as readonly CollectionItem[Collection][];
  const byName = new Map<string, number[]>();
  old.forEach((item, i) => { const name = itemName(target, item), list = byName.get(name); if (list) list.push(i); else byName.set(name, [i]); });
  const made = Array.from(given, (item, i) => {
    if (i < old.length && sameValue(old[i], item)) return old[i];
    if (target === "textures") return typeof item === "string" && item !== "" ? item : fail(`textures[${i}] は、パスの文字列にしてください`);
    if (!isObject(item)) return fail(`${target}[${i}] の形が不正です`);
    only(item, Object.keys(itemFields[target]), `${target}[${i}] `);
    // 並べ替えや追加で番号がずれても、元の要素と結び付ける
    const same = byName.get(String(item.name)) ?? [], kept = same.find((k) => sameValue(old[k], item));
    if (kept !== undefined) return old[kept];
    const claimed = target === "materials" ? from[i] ?? -1 : -1;
    const base = claimed in old ? claimed : same.includes(i) ? i : same[0] ?? (old.length === given.length ? i : undefined);
    try {
      return sealItem(scope, target, base === undefined ? null : old[base] as unknown as Loose, item);
    } catch (e) {
      if (e instanceof Error) e.message = `${collectionLabels[target]} ${target}[${i}]「${String(item.name)}」: ${e.message}`;
      throw e;
    }
  });
  const next = target === "materials" ? sealOrigins(before.materials, made as PmxMaterial[], from) : made;
  return next.length === old.length && next.every((x, i) => x === old[i]) ? old : next;
}

/** 材質に、元の材質の目印を付け直す。1つの目印は1つの材質だけが持ち、残りは新しい材質とする。 */
function sealOrigins(old: readonly PmxMaterial[], next: readonly PmxMaterial[], from: readonly Claim[]): readonly PmxMaterial[] {
  const at = next.map(() => -1), taken = new Set<number>();
  const take = (i: number, k: number) => { at[i] = k; taken.add(k); };
  old.forEach(({ name }, k) => {
    // 写しも同じ番号を名乗るので、名前、位置、並び順で元のものを選ぶ
    const all = next.flatMap((_, i) => (from[i] === k ? [i] : []));
    const chosen = all.find((i) => next[i].name === name) ?? (all.includes(k) ? k : all[0]);
    if (chosen !== undefined) take(chosen, k);
  });
  // 目印のないものは、スクリプトが丸ごと写したか、作ったもの
  const search = (same: (a: PmxMaterial, b: PmxMaterial, k: number, i: number) => boolean) => next.forEach((x, i) => {
    if (at[i] >= 0 || (from[i] ?? null) !== null) return;
    const k = old.findIndex((y, n) => !taken.has(n) && same(y, x, n, i));
    if (k >= 0) take(i, k);
  });
  search((a, b, k, i) => k === i && a.name === b.name);
  search((a, b) => a.name === b.name);
  if (old.length === next.length) search((_a, _b, k, i) => k === i);
  return next.map((x, i) => {
    const mark = at[i] < 0 ? {} : old[at[i]][origin];
    return x[origin] === mark ? x : { ...x, [origin]: mark };
  });
}

function sealItem(scope: PmxModel, target: Exclude<Collection, "textures">, base: Loose | null, item: Loose): unknown {
  // 種類の違うモーフの中身は比べられないので、新しいものとして作る
  if (!base || (target === "morphs" && base.type !== item.type)) {
    const made = createItem(scope, target, item) as Loose;
    return target === "materials" ? { ...made, indexCount: faceCount(item.indexCount ?? 0) } : made;
  }
  const { indexCount, ...rest } = item, changes = changed(base, rest);
  const next = changes.length === 0 ? base : updateItem(scope, target, base, orderChanges(changes)) as Loose;
  return target !== "materials" || indexCount === undefined || indexCount === base.indexCount ? next : { ...next, indexCount: faceCount(indexCount) };
}
const faceCount = (value: unknown) => {
  const n = integer(value, "indexCount", 0, 0x7fffffff);
  return n % 3 === 0 ? n : fail(`「indexCount」は3の倍数にしてください: ${n}`);
};

// ---- 編集コマンドとしての扱い ----

type Replace = Extract<Command, { op: "replace" }>;
/** sealModel を通ったものだけを受け付けるための印。JSONで届いた replace は通さない */
const sealed = new WeakSet<object>();

/** スクリプトの結果を、履歴と提案に載せるコマンドにする。 */
export function replaceWith(from: PmxModel, draft: unknown, materials?: readonly Claim[]): Replace | null {
  const to = sealModel(from, draft, materials);
  if (to === from) return null;
  const command: Replace = { op: "replace", from, to };
  sealed.add(command);
  return command;
}

/** Blenderのブリッジの結果。core の Bridge だけが作るので、全体を確かめ直さない（編集のたびに届くため） */
export function bridgeCommand(from: PmxModel, to: PmxModel): Command {
  const command: Replace = { op: "replace", from, to };
  sealed.add(command);
  return command;
}

/** 続けて届いた置き換えを1つにまとめる。途中のモデルを履歴に溜めないため。まとめられなければ、そのまま並べる */
export function joinCommands(first: readonly Command[], next: readonly Command[], before: PmxModel, after: PmxModel): readonly Command[] {
  return [first, next].every((x) => x.length === 1 && x[0].op === "replace") ? [bridgeCommand(before, after)] : [...first, ...next];
}

/** 番号の意味が同じか。数と名前の並びで見る */
const sameOrder = (a: PmxModel, b: PmxModel): boolean => a.vertices.count === b.vertices.count && a.indices.length === b.indices.length
  && collections.every((c) => {
    const x = getCollection(a, c) as readonly CollectionItem[Collection][], y = getCollection(b, c) as readonly CollectionItem[Collection][];
    return x === y || (x.length === y.length && x.every((item, i) => item === y[i] || itemName(c, item) === itemName(c, y[i])));
  });

/** from から to への変化を当てる。その間に人が編集していれば、重ならない所だけの変更なら両方を残す。 */
export function replaceParts(model: PmxModel, command: Replace): PmxModel {
  if (!sealed.has(command)) return fail("replace は使えません。スクリプトで変更してください");
  const { from, to } = command;
  if (model === from) return to;
  const conflict = () => fail("スクリプトを動かした後に、同じ所か、番号のずれる編集がありました。もう一度動かしてください");
  if (!sameOrder(from, to) || !sameOrder(from, model)) return conflict();
  const merge = <T extends object>(a: T, b: T, now: T): T => {
    const next = { ...now };
    for (const k of Object.keys(b) as (keyof T)[]) if (!sameValue(a[k], b[k])) next[k] = sameValue(a[k], now[k]) ? b[k] : conflict();
    return next;
  };
  const next = { ...model } as Record<string, unknown>;
  for (const k of Object.keys(to) as (keyof PmxModel)[]) {
    if (from[k] === to[k]) continue;
    if (from[k] === model[k]) { next[k] = to[k]; continue; }
    if (k === "indices" || k === "tail" || k === "textures") return conflict();
    if (k === "header" || k === "info" || k === "vertices") { next[k] = merge<object>(from[k], to[k], model[k]); continue; }
    const [a, b, now] = [from[k], to[k], model[k]] as (readonly object[])[];
    next[k] = b.map((item, i) => (item === a[i] ? now[i] : now[i] === a[i] ? item : conflict()));
  }
  return next as unknown as PmxModel;
}
