/**
 * 編集コマンド。人間の操作もAIの操作もすべてこの形で表す。
 * JSONで書ける値だけで構成し、元のモデルは変更せずに新しいモデルを返す。
 */
import { calculate } from "./format.ts";
import { BoneFlag, origin } from "./model.ts";
import type { PmxBone, PmxMaterial, PmxModel, PmxMorph, Vec3 } from "./model.ts";
import { editMesh } from "./geometry/edit.ts";
import type { MeshCommand } from "./geometry/edit.ts";
import { compactVertices, faceRanges, remapReferences, reorderMaterials } from "./references.ts";
import { replaceParts } from "./script.ts";
import { sjisSize } from "./sjis.ts";
import { collections, getCollection, infoFields, itemDefaults, itemFields, itemName, readOnlyPaths } from "./schema.ts";
import type { Collection, Field } from "./schema.ts";

export interface Condition {
  readonly path: string;
  readonly cmp: "==" | "!=" | "<" | "<=" | ">" | ">=";
  readonly value: number | string | boolean;
}

/** 書いた条件をすべて満たす要素が対象になる。空の {} は誤操作を防ぐため受け付けず、全件は all: true と書く。 */
export interface Selector {
  readonly all?: true;
  readonly indices?: readonly number[];
  readonly names?: readonly string[];
  /** 名前に対する正規表現 */
  readonly match?: string;
  readonly conditions?: readonly Condition[];
}

export interface Change {
  /** 例: "diffuse", "diffuse.3", "flags.doubleSided", "linearSpring.2" */
  readonly path: string;
  /** set: 置き換え（省略時）, add: 加算, mul: 乗算 */
  readonly action?: "set" | "add" | "mul";
  readonly value: unknown;
}

export type Command =
  | { readonly op: "update"; readonly target: Exclude<Collection, "textures">; readonly where: Selector; readonly changes: readonly Change[] }
  | { readonly op: "updateInfo"; readonly changes: readonly Change[] }
  | { readonly op: "renameTexture"; readonly index: number; readonly path: string }
  | { readonly op: "insert"; readonly target: Collection; readonly at?: number; readonly items: readonly unknown[] }
  | { readonly op: "remove"; readonly target: Collection; readonly where: Selector }
  | { readonly op: "move"; readonly target: Collection; readonly where: Selector; readonly to: number }
  | { readonly op: "mergeMaterials"; readonly where: Selector }
  | {
      /** 頂点ごとの輪郭の倍率。頂点のほかの値と面は editMesh で変える */
      readonly op: "updateEdgeScale";
      /** 対象の頂点番号。省略時は materials で選んだ材質が使う頂点、どちらも省略なら全頂点 */
      readonly indices?: readonly number[];
      readonly materials?: Selector;
      readonly action?: "set" | "add" | "mul";
      readonly value: number;
    }
  | { readonly op: "cleanup"; readonly remove: readonly ("vertices" | "textures")[] }
  /** 頂点、面、法線、UV、ウェイト（geometry/edit.ts） */
  | MeshCommand
  /** スクリプトの結果。JSONでは書けず、script.ts の replaceWith だけが作る */
  | { readonly op: "replace"; readonly from: PmxModel; readonly to: PmxModel };

export class CommandError extends Error {
  override name = "CommandError";
}
export const fail = (message: string): never => { throw new CommandError(message); };

export function applyCommands(model: PmxModel, commands: readonly Command[]): PmxModel {
  if (!Array.isArray(commands)) fail("コマンドは配列で渡してください");
  return commands.reduce((m, command, i) => {
    try {
      return applyCommand(m, command);
    } catch (e) {
      if (e instanceof CommandError && commands.length > 1) throw new CommandError(`${i + 1}番目のコマンド: ${e.message}`);
      throw e;
    }
  }, model);
}

function applyCommand(model: PmxModel, c: Command): PmxModel {
  switch (c.op) {
    case "update": {
      const items = getCollection(model, checkTarget(c.target));
      if ((c.target as string) === "textures") fail("テクスチャの変更には renameTexture を使ってください");
      const selected = select(model, c.target, c.where);
      if (selected.length === 0) fail(`${c.target} に条件に合う要素がありません`);
      const next = items.slice() as unknown[];
      for (const i of selected) next[i] = updateItem(model, c.target, items[i], c.changes);
      return { ...model, [c.target]: next };
    }
    case "updateInfo":
      return { ...model, info: applyChanges(model, model.info, infoFields, [], c.changes) };
    case "renameTexture": {
      if (!(c.index in model.textures)) fail(`テクスチャ ${c.index} はありません`);
      if (typeof c.path !== "string" || c.path === "") fail("テクスチャのパスを指定してください");
      return { ...model, textures: model.textures.map((t, i) => (i === c.index ? c.path : t)) };
    }
    case "insert": return insertItems(model, checkTarget(c.target), c.at, c.items);
    case "remove": {
      const removed = new Set(select(model, checkTarget(c.target), c.where));
      if (removed.size === 0) fail(`${c.target} に条件に合う要素がありません`);
      const n = getCollection(model, c.target).length;
      return rearrange(model, c.target, range(n).filter((i) => !removed.has(i)));
    }
    case "move": {
      const n = getCollection(model, checkTarget(c.target)).length;
      const moving = select(model, c.target, c.where);
      if (moving.length === 0) fail(`${c.target} に条件に合う要素がありません`);
      if (!Number.isInteger(c.to) || c.to < 0 || c.to > n - moving.length) fail(`移動先 ${c.to} が範囲外です（0〜${n - moving.length}）`);
      const set = new Set(moving);
      const order = range(n).filter((i) => !set.has(i));
      order.splice(c.to, 0, ...moving);
      return rearrange(model, c.target, order);
    }
    case "mergeMaterials": return mergeMaterials(model, select(model, "materials", c.where));
    case "updateEdgeScale": return updateEdgeScale(model, c);
    case "editMesh": return editMesh(model, c);
    case "replace": return replaceParts(model, c);
    case "cleanup": {
      let m = model;
      if (c.remove.includes("vertices")) m = compactVertices(m);
      if (c.remove.includes("textures")) {
        const used = new Set(m.materials.flatMap((x) => [x.texture, x.sphereTexture, x.sharedToon ? -1 : x.toon]));
        m = rearrange(m, "textures", range(m.textures.length).filter((i) => used.has(i)));
      }
      return m;
    }
    default:
      return fail(`不明なコマンドです: ${JSON.stringify((c as { op?: unknown })?.op)}`);
  }
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

function checkTarget<C extends Collection>(target: C): C {
  if (!collections.includes(target)) fail(`不明な対象です: ${JSON.stringify(target)}`);
  return target;
}

// ---- 選択 ----

export function select(model: PmxModel, target: Collection, where: Selector): number[] {
  if (!where || typeof where !== "object") fail("対象の条件 where を指定してください");
  const { all, indices, names, match, conditions } = where;
  if (!all && !indices && !names && match === undefined && !conditions) fail("対象の条件が空です。全件なら { all: true } と書いてください");
  const items = getCollection(model, target);
  for (const i of indices ?? []) if (!Number.isInteger(i) || i < 0 || i >= items.length) fail(`${target} の ${i} 番はありません`);
  for (const n of names ?? []) if (!items.some((x) => itemName(target, x) === n)) fail(`${target} に「${n}」はありません`);
  let regex: RegExp | null = null;
  if (match !== undefined) {
    try { regex = new RegExp(match, "u"); } catch { fail(`正規表現が不正です: ${match}`); }
  }
  const indexSet = indices && new Set(indices), nameSet = names && new Set(names);
  return range(items.length).filter((i) => {
    const name = itemName(target, items[i]);
    return (!indexSet || indexSet.has(i)) && (!nameSet || nameSet.has(name)) && (!regex || regex.test(name))
      && (conditions ?? []).every((q) => matches(target, items[i], q));
  });
}

function matches(target: Collection, item: unknown, q: Condition): boolean {
  if (target === "textures") return fail("テクスチャには conditions を使えません");
  const actual = readPath(item, itemFields[target], q.path) as number;
  const value = (typeof q.value === "number" ? Math.fround(q.value) : q.value) as number;
  switch (q.cmp) {
    case "==": return actual === value;
    case "!=": return actual !== value;
    case "<": return actual < value;
    case "<=": return actual <= value;
    case ">": return actual > value;
    case ">=": return actual >= value;
    default: return fail(`不明な比較です: ${JSON.stringify(q.cmp)}`);
  }
}

// ---- 値の読み書き ----

export type Fields = Readonly<Record<string, Field>>;

function resolveField(fields: Fields, path: string): { key: string; field: Field; sub: string | null } {
  if (typeof path !== "string") return fail("path は文字列で指定してください");
  const [key, sub, ...rest] = path.split(".");
  if (!Object.hasOwn(fields, key)) return fail(`項目「${key}」はありません（使える項目: ${Object.keys(fields).join(", ")}）`);
  const field = fields[key];
  if (sub === undefined) return { key, field, sub: null };
  if (rest.length > 0) return fail(`「${path}」は深すぎます。「${key}」を丸ごと指定してください`);
  if (field.kind === "flags") {
    if (!Object.hasOwn(field.bits, sub)) return fail(`「${key}」に「${sub}」はありません（${Object.keys(field.bits).join(", ")}）`);
  } else if (field.kind === "vec" || field.kind === "color") {
    if (!/^\d$/.test(sub) || Number(sub) >= field.size) return fail(`「${path}」の番号は 0〜${field.size - 1} です`);
  } else {
    return fail(`「${key}」の中は指定できません。丸ごと指定してください`);
  }
  return { key, field, sub };
}

export function readPath(item: unknown, fields: Fields, path: string): unknown {
  const { key, field, sub } = resolveField(fields, path);
  const value = (item as Record<string, unknown>)[key];
  if (sub === null) return value;
  if (field.kind === "flags") return ((value as number) & field.bits[sub][0]) !== 0;
  return (value as readonly number[])[Number(sub)];
}

/** 入れ子になった項目の、中の呼び名。ここにないものは、材質の項目の呼び名を使う */
const partLabels: Readonly<Record<string, string>> = {
  parent: "親", ratio: "付与率", target: "ターゲット", loopCount: "ループ回数", limitAngle: "単位角", links: "リンク", limit: "角度制限", min: "下限", max: "上限",
  bone: "ボーン", morph: "モーフ", material: "材質", rigidBody: "剛体", weight: "影響度", translation: "移動", rotation: "回転", operation: "計算", kind: "種類", index: "番号",
  textureTint: "テクスチャ", sphereTint: "スフィア", toonTint: "トゥーン", velocity: "速度", torque: "トルク", indices: "頂点番号", values: "値",
};
/** 項目を、画面での呼び名とパスで書く。例: 「質量（mass）」「IK リンク 1番目 ボーン（ik.links.0.bone）」 */
function describe(fields: Fields, path: string): string {
  const [key, ...rest] = path.split("."), field = fields[key];
  const axis = field.kind === "color" ? "RGBA" : field.kind === "vec" ? "XYZW" : null;
  const names = rest.map((x) => {
    if (/^\d+$/.test(x)) return axis ? axis[Number(x)] : `${Number(x) + 1}番目`;
    return (field.kind === "flags" && field.bits[x]?.[1]) || partLabels[x] || itemFields.materials[x]?.label || x;
  });
  return `${[field.label, ...names].join(" ")}（${path}）`;
}
/** 失敗の説明に出てくる項目のパスに、画面での呼び名を添える */
function withLabels<T>(fields: Fields, run: () => T): T {
  try { return run(); } catch (e) {
    if (e instanceof CommandError) e.message = e.message.replace(/「([a-z][\w.]*)」/i, (all, path: string) => (Object.hasOwn(fields, path.split(".")[0]) ? `「${describe(fields, path)}」` : all));
    throw e;
  }
}

function outOfRange(value: number, path: string, min: number, max: number): never {
  const limit = max === Infinity ? `${min}以上` : min === -Infinity ? `${max}以下` : `${min}〜${max}`;
  return fail(`「${path}」は${limit}の範囲で指定してください: ${value}`);
}

function number(value: unknown, path: string, min = -Infinity, max = Infinity): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fail(`「${path}」には数値を指定してください: ${JSON.stringify(value)}`);
  // ファイル上は単精度なので、画面・差分・保存後の再読込で値が揃うように最初から丸める。
  const v = Math.fround(value);
  if (!Number.isFinite(v)) return fail(`「${path}」の値が大きすぎます: ${value}`);
  return v < min || v > max ? outOfRange(value, path, min, max) : v;
}

export function integer(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value)) return fail(`「${path}」には整数を指定してください: ${JSON.stringify(value)}`);
  return value < min || value > max ? outOfRange(value, path, min, max) : value;
}

function numbers(value: unknown, size: number, path: string, min?: number, max?: number): number[] {
  if (!Array.isArray(value) || value.length !== size) return fail(`「${path}」には ${size} 個の数値の配列を指定してください`);
  return value.map((v, i) => number(v, `${path}.${i}`, min, max));
}

function reference(model: PmxModel, to: Collection, value: unknown, path: string): number {
  return integer(value, path, -1, getCollection(model, to).length - 1);
}

function combine(action: Change["action"], current: number, value: unknown, path: string, angle = false): number {
  const v = number(value, path);
  switch (action ?? "set") {
    case "set": return v;
    case "add":
    case "mul": return calculate(action!, current, v, angle);
    default: return fail(`不明な action です: ${JSON.stringify(action)}`);
  }
}

function changeValue(model: PmxModel, item: unknown, fields: Fields, change: Change): [string, unknown] {
  const { key, field, sub } = resolveField(fields, change.path);
  const current = (item as Record<string, unknown>)[key];
  const { action, path } = change;
  const setOnly = () => { if (action !== undefined && action !== "set") fail(`「${path}」には set だけが使えます`); };

  switch (field.kind) {
    case "float":
      return [key, number(combine(action, current as number, change.value, path), path, field.min, field.max)];
    case "vec":
    case "color": {
      const cur = current as readonly number[];
      const min = field.kind === "vec" ? field.min : undefined, max = field.kind === "vec" ? field.max : undefined, turned = field.kind === "vec" && field.angle === true;
      if (sub !== null) {
        const i = Number(sub);
        return [key, cur.map((x, k) => (k === i ? number(combine(action, x, change.value, path, turned), path, min, max) : x))];
      }
      const operand = typeof change.value === "number" ? cur.map(() => change.value) : change.value;
      if (!Array.isArray(operand) || operand.length !== field.size) return fail(`「${path}」には ${field.size} 個の数値の配列を指定してください`);
      return [key, cur.map((x, k) => number(combine(action, x, operand[k], path, turned), path, min, max))];
    }
    case "int":
      return [key, integer(combine(action, current as number, change.value, path), path, field.min, field.max)];
    case "text":
      setOnly();
      if (typeof change.value !== "string") return fail(`「${path}」には文字列を指定してください`);
      if (field.sjis && [...change.value].some((x) => x < " " || sjisSize(x) === 0)) return fail(`「${path}」に、MMEffect が読めない文字（Shift_JIS にない文字）は使えません: ${change.value}`);
      return [key, change.value];
    case "bool":
      setOnly();
      if (typeof change.value !== "boolean") return fail(`「${path}」には true か false を指定してください`);
      return [key, change.value];
    case "enum":
      setOnly();
      if (!field.options.some(([v]) => v === change.value)) {
        return fail(`「${path}」は ${field.options.map(([v, l]) => `${v}(${l})`).join(", ")} のどれかです`);
      }
      return [key, change.value];
    case "choice":
      setOnly();
      if (change.value !== "" && change.value !== current && !field.choices.some((x) => x.value === change.value)) {
        return fail(`「${path}」は ""（指定なし）か、${field.choices.map((x) => x.value).join(", ")} のどれかです`);
      }
      return [key, change.value];
    case "flags": {
      setOnly();
      if (sub === null) return [key, integer(change.value, path, 0, field.max)];
      if (typeof change.value !== "boolean") return fail(`「${path}」には true か false を指定してください`);
      const bit = field.bits[sub][0];
      return [key, change.value ? (current as number) | bit : (current as number) & ~bit];
    }
    case "ref":
      setOnly();
      return [key, reference(model, field.to, change.value, path)];
    case "struct":
      setOnly();
      return [key, checkStruct(model, key, field.nullable, change.value, item)];
  }
}

function checkStruct(model: PmxModel, key: string, nullable: boolean, value: unknown, item: unknown): unknown {
  if (value === null) return nullable ? null : fail(`「${key}」は null にできません`);
  const v = value as Record<string, any>;
  const vec3 = (x: unknown, path: string) => numbers(x, 3, path) as unknown as Vec3;
  const boneRef = (x: unknown, path: string) => reference(model, "bones", x, path);
  const list = <T>(x: unknown, path: string, read: (v: any, path: string) => T): T[] => {
    if (!Array.isArray(x)) return fail(`「${path}」には配列を指定してください`);
    return x.map((e, i) => {
      if (!e || typeof e !== "object") return fail(`「${path}.${i}」の形が不正です`);
      return read(e, `${path}.${i}`);
    });
  };
  switch (key) {
    case "tailBone": return boneRef(value, key);
    case "tailOffset":
    case "fixedAxis": return vec3(value, key);
    case "externalParentKey": return integer(value, key, -0x80000000, 0x7fffffff);
  }
  if (typeof value !== "object") return fail(`「${key}」の形が不正です`);
  switch (key) {
    case "inherit": return { parent: boneRef(v.parent, "inherit.parent"), ratio: number(v.ratio, "inherit.ratio") };
    case "localAxis": return { x: vec3(v.x, "localAxis.x"), z: vec3(v.z, "localAxis.z") };
    case "ik": return {
      target: boneRef(v.target, "ik.target"),
      loopCount: integer(v.loopCount, "ik.loopCount", 0, 0x7fffffff),
      limitAngle: number(v.limitAngle, "ik.limitAngle"),
      links: list(v.links, "ik.links", (e, p) => ({
        bone: boneRef(e.bone, `${p}.bone`),
        limit: e.limit ? { min: vec3(e.limit.min, `${p}.limit.min`), max: vec3(e.limit.max, `${p}.limit.max`) } : null,
      })),
    };
    case "items": return list(value, "items", (e, p) => {
      if (e.kind !== "bone" && e.kind !== "morph") fail(`「${p}.kind」は bone か morph です`);
      const to = e.kind === "bone" ? "bones" : "morphs";
      return { kind: e.kind, index: integer(e.index, `${p}.index`, 0, getCollection(model, to).length - 1) };
    });
    case "offsets": return checkOffsets(model, (item as PmxMorph).type, v, list);
    default: return fail(`「${key}」は変更できません`);
  }
}

function checkOffsets(
  model: PmxModel, type: number, v: any,
  list: <T>(x: unknown, path: string, read: (v: any, path: string) => T) => T[],
): unknown {
  const ref = (to: Collection, x: unknown, p: string, min = 0) => integer(x, p, min, getCollection(model, to).length - 1);
  switch (type) {
    case 0: case 9:
      return list(v, "offsets", (e, p) => ({ morph: ref("morphs", e.morph, `${p}.morph`), weight: number(e.weight, `${p}.weight`) }));
    case 2:
      return list(v, "offsets", (e, p) => ({
        bone: ref("bones", e.bone, `${p}.bone`),
        translation: numbers(e.translation, 3, `${p}.translation`), rotation: numbers(e.rotation, 4, `${p}.rotation`),
      }));
    case 8:
      return list(v, "offsets", (e, p) => ({
        material: ref("materials", e.material, `${p}.material`, -1), operation: integer(e.operation, `${p}.operation`, 0, 1),
        diffuse: numbers(e.diffuse, 4, `${p}.diffuse`), specular: numbers(e.specular, 3, `${p}.specular`),
        specularPower: number(e.specularPower, `${p}.specularPower`), ambient: numbers(e.ambient, 3, `${p}.ambient`),
        edgeColor: numbers(e.edgeColor, 4, `${p}.edgeColor`), edgeSize: number(e.edgeSize, `${p}.edgeSize`),
        textureTint: numbers(e.textureTint, 4, `${p}.textureTint`), sphereTint: numbers(e.sphereTint, 4, `${p}.sphereTint`),
        toonTint: numbers(e.toonTint, 4, `${p}.toonTint`),
      }));
    case 10:
      return list(v, "offsets", (e, p) => ({
        rigidBody: ref("rigidBodies", e.rigidBody, `${p}.rigidBody`), local: e.local === true,
        velocity: numbers(e.velocity, 3, `${p}.velocity`), torque: numbers(e.torque, 3, `${p}.torque`),
      }));
    default: {
      const width = type === 1 ? 3 : 4;
      // コマンドはJSON由来の配列でも、同じモデルから取り出した型付き配列でもよい。
      const indices = Array.from((v.indices ?? []) as ArrayLike<number>), values = Array.from((v.values ?? []) as ArrayLike<number>);
      if (values.length !== indices.length * width) fail(`offsets.values は頂点1つにつき ${width} 個必要です`);
      indices.forEach((x, i) => integer(x, `offsets.indices.${i}`, 0, model.vertices.count - 1));
      return { indices: Int32Array.from(indices), values: Float32Array.from(values, (x, i) => number(x, `offsets.values.${i}`)) };
    }
  }
}

export function applyChanges<T extends object>(model: PmxModel, item: T, fields: Fields, readOnly: readonly string[], changes: readonly Change[]): T {
  if (!Array.isArray(changes) || changes.length === 0) fail("changes に変更内容を指定してください");
  return withLabels(fields, () => changes.reduce((next, change) => {
    const root = String(change?.path).split(".")[0];
    if (readOnly.includes(root)) fail(`「${root}」は変更できません`);
    const [key, value] = changeValue(model, next, fields, change);
    return { ...next, [key]: value };
  }, item));
}

export function updateItem(model: PmxModel, target: Exclude<Collection, "textures">, item: unknown, changes: readonly Change[]): unknown {
  const next = applyChanges(model, item as object, itemFields[target], readOnlyPaths[target] ?? [], changes);
  if (target === "bones") return syncBoneFlags(item as PmxBone, next as PmxBone);
  if (target === "materials") return withLabels(itemFields.materials, () => checkToon(model, item as PmxMaterial, next as PmxMaterial));
  return next;
}

function checkToon(model: PmxModel, before: PmxMaterial, after: PmxMaterial): PmxMaterial {
  const next = before.sharedToon !== after.sharedToon && before.toon === after.toon
    ? { ...after, toon: after.sharedToon ? 0 : -1 } : after;
  if (next.toon !== before.toon || next.sharedToon !== before.sharedToon) {
    if (next.sharedToon) integer(next.toon, "toon", 0, 9);
    else reference(model, "textures", next.toon, "toon");
  }
  return next;
}

/**
 * ボーンのフラグと付随データを一致させる。フラグを変えたらデータが従い、データを変えたらフラグが従う。
 */
function syncBoneFlags(before: PmxBone, after: PmxBone): PmxBone {
  const b = { ...after } as { -readonly [K in keyof PmxBone]: PmxBone[K] };
  const sync = <K extends "ik" | "inherit" | "fixedAxis" | "localAxis" | "externalParentKey">(
    key: K, mask: number, defaultBit: number, make: () => NonNullable<PmxBone[K]>,
  ) => {
    if ((before.flags & mask) !== (after.flags & mask)) {
      if ((after.flags & mask) === 0) b[key] = null as PmxBone[K];
      else b[key] ??= make() as PmxBone[K];
    }
    if (b[key] === null) b.flags &= ~mask;
    else if ((b.flags & mask) === 0) b.flags |= defaultBit;
  };
  sync("ik", BoneFlag.Ik, BoneFlag.Ik, () => ({ target: -1, loopCount: 40, limitAngle: Math.fround(2), links: [] }));
  sync("inherit", BoneFlag.InheritRotation | BoneFlag.InheritTranslation, BoneFlag.InheritRotation, () => ({ parent: -1, ratio: 1 }));
  sync("fixedAxis", BoneFlag.FixedAxis, BoneFlag.FixedAxis, () => [1, 0, 0]);
  sync("localAxis", BoneFlag.LocalAxis, BoneFlag.LocalAxis, () => ({ x: [1, 0, 0], z: [0, 0, 1] }));
  sync("externalParentKey", BoneFlag.ExternalParent, BoneFlag.ExternalParent, () => 0);

  const flagChanged = (before.flags & BoneFlag.TailIsBone) !== (after.flags & BoneFlag.TailIsBone);
  let toBone: boolean;
  if (flagChanged) toBone = (after.flags & BoneFlag.TailIsBone) !== 0;
  else if (after.tailBone !== before.tailBone) toBone = after.tailBone !== null;
  else if (after.tailOffset !== before.tailOffset) toBone = after.tailOffset === null;
  else toBone = (after.flags & BoneFlag.TailIsBone) !== 0;
  b.tailBone = toBone ? after.tailBone ?? -1 : null;
  b.tailOffset = toBone ? null : after.tailOffset ?? [0, 0, 0];
  b.flags = toBone ? b.flags | BoneFlag.TailIsBone : b.flags & ~BoneFlag.TailIsBone;
  return b;
}

// ---- 追加・並べ替え・削除 ----

function insertItems(model: PmxModel, target: Collection, at: number | undefined, items: readonly unknown[]): PmxModel {
  const list = getCollection(model, target);
  const index = at ?? list.length;
  if (!Number.isInteger(index) || index < 0 || index > list.length) fail(`挿入位置 ${at} が範囲外です（0〜${list.length}）`);
  if (!Array.isArray(items) || items.length === 0) fail("items に追加する要素を指定してください");

  // 先に末尾へ足し、参照を付け替えながら目的の位置へ動かす。追加する要素の中の番号は、追加前の番号で書く。
  // 一緒に追加する要素同士は「元の個数 + 何番目か」で互いを指せる。
  const scope = { ...model, [target]: [...list, ...items] } as PmxModel;
  const added = items.map((item) => createItem(scope, target, item));
  const appended = { ...model, [target]: [...list, ...added] } as PmxModel;
  if (index === list.length) return appended;
  const order = range(list.length);
  order.splice(index, 0, ...added.map((_, i) => list.length + i));
  return rearrange(appended, target, order);
}

export function createItem(model: PmxModel, target: Collection, source: unknown): unknown {
  if (target === "textures") {
    if (typeof source !== "string" || source === "") fail("テクスチャはパスの文字列で指定してください");
    return source;
  }
  if (!source || typeof source !== "object") fail("追加する要素の形が不正です");
  const given = source as Record<string, unknown>;
  let base: Record<string, unknown>;
  if (target === "morphs") {
    const type = integer(given.type, "type", 0, 10);
    const empty = type === 1 || (type >= 3 && type <= 7) ? { indices: new Int32Array(0), values: new Float32Array(0) } : [];
    base = { name: "新規モーフ", nameEn: "", panel: 4, type, offsets: empty };
  } else {
    base = itemDefaults[target] as unknown as Record<string, unknown>;
  }
  const skip = readOnlyPaths[target] ?? [];
  const changes = Object.entries(given).filter(([key]) => !skip.includes(key)).map(([path, value]) => ({ path, value }));
  const made = changes.length === 0 ? base : updateItem(model, target, base, orderChanges(changes));
  return target === "materials" ? { ...made as PmxMaterial, [origin]: {} } : made;
}

/** フラグは付随データより先に適用し、データの有無を最終的な正とする。 */
export function orderChanges(changes: Change[]): Change[] {
  return changes.sort((a, b) => Number(b.path === "flags") - Number(a.path === "flags"));
}

/** order は新しい並びでの元の番号。含まれない要素は削除される。 */
function rearrange(model: PmxModel, target: Collection, order: readonly number[]): PmxModel {
  const items = getCollection(model, target);
  if (model.tail.length > 0 && (target === "materials" || target === "rigidBodies")) {
    fail("ソフトボディを含むPMX 2.1では、材質と剛体の並べ替え・削除はできません");
  }
  const map = new Int32Array(items.length).fill(-1);
  order.forEach((from, to) => { map[from] = to; });
  const arranged = target === "materials" ? reorderMaterials(model, order) : { ...model, [target]: order.map((i) => items[i]) } as PmxModel;
  return remapReferences(arranged, target, map, items);
}

function mergeMaterials(model: PmxModel, selected: readonly number[]): PmxModel {
  if (selected.length < 2) return fail("結合する材質を2つ以上選んでください");
  const [first, ...rest] = selected;
  const order: number[] = [];
  for (let i = 0; i < model.materials.length; i++) {
    if (i === first) order.push(first, ...rest);
    else if (!rest.includes(i)) order.push(i);
  }
  const moved = rearrange(model, "materials", order);
  const at = order.indexOf(first);
  const group = moved.materials.slice(at, at + selected.length);
  const merged = { ...group[0], indexCount: group.reduce((n, x) => n + x.indexCount, 0) };
  const materials = moved.materials.slice();
  materials.splice(at, selected.length, merged);
  const map = Int32Array.from(moved.materials, (_, i) => (i <= at ? i : i < at + selected.length ? -1 : i - selected.length + 1));
  return remapReferences({ ...moved, materials }, "materials", map, moved.materials);
}

// ---- 頂点 ----

export function verticesOfMaterials(model: PmxModel, materials: readonly number[]): number[] {
  const ranges = faceRanges(model), used = new Uint8Array(model.vertices.count);
  for (const i of materials) for (let k = ranges[i][0]; k < ranges[i][1]; k++) used[model.indices[k]] = 1;
  return range(model.vertices.count).filter((i) => used[i] === 1);
}

function updateEdgeScale(model: PmxModel, c: Extract<Command, { op: "updateEdgeScale" }>): PmxModel {
  const targets = c.indices ?? (c.materials ? verticesOfMaterials(model, select(model, "materials", c.materials)) : range(model.vertices.count));
  const edgeScales = model.vertices.edgeScales.slice();
  for (const i of targets) {
    integer(i, "indices", 0, model.vertices.count - 1);
    edgeScales[i] = number(combine(c.action, edgeScales[i], c.value, "edgeScale"), "edgeScale");
  }
  return { ...model, vertices: { ...model.vertices, edgeScales } };
}

