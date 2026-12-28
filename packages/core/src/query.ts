/**
 * AI・CLI・画面が共通で使う読み取り口。結果はそのままJSONにできる値だけで返す。
 */
import { meshHelp } from "./geometry/help.ts";
import { CommandError, readPath, select } from "./commands.ts";
import type { Selector } from "./commands.ts";
import type { DiffEntry, ValueChange } from "./diff.ts";
import { tidyFloat } from "./format.ts";
import type { PmxModel, PmxMorph } from "./model.ts";
import { collectionLabels, collections, getCollection, infoFields, itemFields, itemName, readOnlyPaths } from "./schema.ts";
import type { Collection, Field } from "./schema.ts";

export type QueryTarget = Collection | "info" | "summary";

export interface QueryOptions {
  readonly target: QueryTarget;
  /** 省略時は全件 */
  readonly where?: Selector;
  /** 例: ["name", "flags.edge", "mass"]。"*" は全項目（モーフの内容などは個数だけ） */
  readonly fields?: readonly string[];
  readonly offset?: number;
  /** 既定 50 */
  readonly limit?: number;
}

export interface QueryItem { readonly index: number; readonly [field: string]: unknown }
export interface QueryResult {
  readonly total: number;
  readonly matched: number;
  readonly offset: number;
  readonly items: QueryItem[];
}

type FieldMap = Readonly<Record<string, Field>>;

export const defaultQueryFields: Readonly<Record<Collection, readonly string[]>> = {
  textures: ["path", "usedBy"],
  materials: ["name", "diffuse", "flags", "edgeSize", "texture", "surface", "surfaceStrength", "blend", "emission", "effect", "indexCount"],
  bones: ["name", "parent", "position", "layer", "flags"],
  morphs: ["name", "panel", "type", "offsets"],
  displayFrames: ["name", "special", "items"],
  rigidBodies: ["name", "bone", "mode", "shape", "size", "mass", "linearDamping", "angularDamping", "group", "collisionMask"],
  joints: ["name", "bodyA", "bodyB", "linearMin", "linearMax", "angularMin", "angularMax", "linearSpring", "angularSpring"],
};

export const morphTypeLabels = [
  "グループ", "頂点", "ボーン", "UV", "追加UV1", "追加UV2", "追加UV3", "追加UV4", "材質", "フリップ", "インパルス",
] as const;

export function queryItems(model: PmxModel, options: QueryOptions): QueryResult {
  const { target, where, fields } = options;
  const offset = count(options.offset, 0, "offset"), limit = count(options.limit, 50, "limit");
  if (target === "summary") return { total: 1, matched: 1, offset: 0, items: [{ index: 0, ...summary(model) }] };
  if (target === "info") {
    const keys = fields && !fields.includes("*") ? fields : Object.keys(infoFields);
    const item = Object.fromEntries(keys.map((k) => [k, jsonSafe(readPath(model.info, infoFields, k))]));
    return { total: 1, matched: 1, offset: 0, items: [{ index: 0, ...item }] };
  }
  if (!collections.includes(target)) {
    throw new CommandError(`不明な対象です: ${JSON.stringify(target)}（使える対象: ${[...collections, "info", "summary"].join(", ")}）`);
  }
  if (fields !== undefined && !Array.isArray(fields)) throw new CommandError("fields は文字列の配列で指定してください");
  const items = getCollection(model, target);
  const matched = where === undefined ? items.map((_, i) => i) : select(model, target, where);
  return {
    total: items.length, matched: matched.length, offset,
    items: matched.slice(offset, offset + limit).map((i) => describeItem(model, target, i, fields)),
  };
}

function count(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 0) throw new CommandError(`${name} には0以上の整数を指定してください`);
  return value;
}

function summary(m: PmxModel): Record<string, unknown> {
  return {
    name: m.info.name, nameEn: m.info.nameEn, version: m.header.version,
    counts: {
      vertices: m.vertices.count, faces: Math.floor(m.indices.length / 3),
      ...Object.fromEntries(collections.map((c) => [c, getCollection(m, c).length])),
    },
    ikBones: m.bones.filter((b) => b.ik).length,
    physicsBodies: m.rigidBodies.filter((b) => b.mode !== 0).length,
  };
}

function describeItem(m: PmxModel, target: Collection, index: number, fields: readonly string[] | undefined): QueryItem {
  const out: Record<string, unknown> & { index: number } = { index };
  if (target === "textures") {
    for (const f of fields && !fields.includes("*") ? fields : defaultQueryFields.textures) {
      if (f === "path" || f === "name") out[f] = m.textures[index];
      else if (f === "usedBy") {
        out.usedBy = m.materials.flatMap((x, i) =>
          x.texture === index || x.sphereTexture === index || (!x.sharedToon && x.toon === index) ? [i] : []);
      } else throw new CommandError(`項目「${f}」はありません（使える項目: path, usedBy）`);
    }
    return out;
  }
  const schema: FieldMap = itemFields[target];
  const item = getCollection(m, target)[index] as unknown as Record<string, unknown>;
  const all = fields?.includes("*") ?? false;
  const paths = !fields ? defaultQueryFields[target] : all ? [...new Set([...Object.keys(schema), ...fields.filter((f) => f !== "*")])] : fields;
  for (const path of paths) {
    const value = readPath(item, schema, path);
    const field = schema[path];
    if (path === "offsets") out.offsets = describeOffsets(m, item as unknown as PmxMorph, fields?.includes("offsets") ?? false);
    else if (path === "items") out.items = describeFrameItems(m, value as never, fields?.includes("items") ?? false);
    else if (path === "ik") out.ik = describeIk(m, value as never);
    else if (path === "inherit") out.inherit = value && { ...jsonSafe(value) as object, parentName: nameOf(m, "bones", (value as { parent: number }).parent) };
    else out[path] = jsonSafe(value);
    if (field?.kind === "ref") out[`${path}Name`] = nameOf(m, field.to, value as number);
    else if (field?.kind === "flags") out.flagNames = flagNames(field.bits, value as number);
    else if (path === "tailBone" && value !== null) out.tailBoneName = nameOf(m, "bones", value as number);
    else if (path === "type" && target === "morphs") out.typeName = morphTypeLabels[value as number] ?? null;
    else if (path === "toon" && !item.sharedToon) out.toonName = nameOf(m, "textures", value as number);
  }
  return out;
}

function nameOf(m: PmxModel, target: Collection, index: number): string | null {
  const list = getCollection(m, target);
  return index >= 0 && index < list.length ? itemName(target, list[index]) : null;
}

function flagNames(bits: Readonly<Record<string, readonly [number, string]>>, value: number): string[] {
  return Object.entries(bits).filter(([, [bit]]) => (value & bit) !== 0).map(([key]) => key);
}

function describeOffsets(m: PmxModel, morph: PmxMorph, full: boolean): unknown {
  const { offsets } = morph;
  if ("indices" in offsets) return full ? jsonSafe(offsets) : { count: offsets.indices.length };
  if (!full) return { count: offsets.length };
  const refs = { morph: "morphs", bone: "bones", material: "materials", rigidBody: "rigidBodies" } as const;
  return (offsets as readonly object[]).map((o) => {
    const out = jsonSafe(o) as Record<string, unknown>;
    for (const [key, to] of Object.entries(refs)) if (key in o) out[`${key}Name`] = nameOf(m, to, (o as Record<string, number>)[key]);
    return out;
  });
}

function describeFrameItems(m: PmxModel, items: readonly { kind: "bone" | "morph"; index: number }[], full: boolean): unknown {
  if (!full) return { count: items.length };
  return items.map((x) => ({ ...x, name: nameOf(m, x.kind === "bone" ? "bones" : "morphs", x.index) }));
}

function describeIk(m: PmxModel, ik: { target: number; links: readonly { bone: number }[] } | null): unknown {
  if (!ik) return null;
  return {
    ...jsonSafe(ik) as object, targetName: nameOf(m, "bones", ik.target),
    links: ik.links.map((l) => ({ ...jsonSafe(l) as object, boneName: nameOf(m, "bones", l.bone) })),
  };
}

/** 型付き配列を普通の配列に、単精度の値を短い表記に、NaNと無限大を文字列にする。 */
export function jsonSafe(value: unknown): unknown {
  if (typeof value === "number") return Number.isFinite(value) ? tidyFloat(value) : String(value);
  if (typeof value !== "object" || value === null) return value;
  if (ArrayBuffer.isView(value)) return Array.from(value as unknown as ArrayLike<number>, jsonSafe);
  if (Array.isArray(value)) return value.map(jsonSafe);
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, jsonSafe(v)]));
}

// ---- 項目の説明 ----

/** AI向けの説明文。target を省略するとコマンドの書き方と項目名の一覧、指定するとその項目の詳細を返す。 */
export function describeSchema(target?: Collection | "info" | "commands" | "script" | "mesh"): string {
  if (target === undefined) {
    const names = collections.filter((c) => c !== "textures")
      .map((c) => `- ${c}（${collectionLabels[c]}）: ${Object.keys(itemFields[c as Exclude<Collection, "textures">]).join(", ")}`);
    return [
      commandHelp, "", "# 対象と項目（詳細は対象名を指定して取得）", ...names,
      "- textures（テクスチャ）: パスの文字列。変更は renameTexture", `- info（モデル情報）: ${Object.keys(infoFields).join(", ")}`,
    ].join("\n");
  }
  if (target === "commands") return commandHelp;
  if (target === "script") return scriptHelp;
  if (target === "mesh") return meshHelp;
  if (target === "textures") {
    return "# textures（テクスチャ）\nPMXから見た相対パスの文字列。変更は { op: \"renameTexture\", index, path }、追加は { op: \"insert\", target: \"textures\", items: [\"tex\\\\a.png\"] }。使われていないものは { op: \"cleanup\", remove: [\"textures\"] } で消せる";
  }
  if (target !== "info" && !collections.includes(target)) {
    throw new CommandError(`不明な対象です: ${JSON.stringify(target)}（使える対象: ${[...collections, "info", "commands", "script", "mesh"].join(", ")}）`);
  }
  const fields: FieldMap = target === "info" ? infoFields : itemFields[target];
  const readOnly = target === "info" ? [] : readOnlyPaths[target] ?? [];
  return [
    `# ${target}（${target === "info" ? "モデル情報" : collectionLabels[target]}）`,
    ...Object.entries(fields).map(([key, f]) =>
      `- ${key}: ${f.label}。${describeField(key, f)}${f.help ? `。${f.help}` : ""}${readOnly.includes(key) ? "【変更不可】" : ""}`),
  ].join("\n");
}

function rangeText(f: { readonly min?: number; readonly max?: number }): string {
  return f.min === undefined && f.max === undefined ? "" : ` ${f.min ?? ""}〜${f.max ?? ""}`;
}

function describeField(key: string, f: Field): string {
  switch (f.kind) {
    case "text": return "文字列";
    case "bool": return "true / false";
    case "int": return `整数${Math.abs(f.max) >= 0x7fffffff && f.min < -1 ? "" : rangeText({ min: f.min, max: f.max >= 0x7fffffff ? undefined : f.max })}`;
    case "float": return `数値${rangeText(f)}`;
    case "vec": return `数値${f.size}個の配列${rangeText(f)}${f.angle ? "（ラジアン）" : ""}。${key}.0〜${key}.${f.size - 1} で成分だけ指定できる`;
    case "color": return `${f.size === 3 ? "[R, G, B]" : "[R, G, B, 不透明度]"} 0〜1。${key}.0〜${key}.${f.size - 1} で成分だけ指定できる`;
    case "enum": return f.options.map(([v, l]) => `${v}=${l}`).join(", ");
    case "choice": return `""=指定なし, ${f.choices.map((x) => `"${x.value}"=${x.label}`).join(", ")}`;
    case "flags": return `ビットの組。${key}.名前 に true/false: ${Object.entries(f.bits).map(([k, [, l]]) => `${k}=${l}`).join(", ")}`;
    case "ref": return `${collectionLabels[f.to]}の番号（-1 はなし）`;
    case "struct": return `${f.shape}${f.nullable ? "、または null" : ""}`;
  }
}

const scriptHelp = `# run_script の model（写し。すべて書き換えられる）
- header: { version: 2 | 2.1, encoding: 0 UTF-16 | 1 UTF-8, additionalUvCount: 0〜4 }。indexSizes と extraGlobals は変えられない
- info: { name, nameEn, comment, commentEn, effect, effectShow }
- vertices: 頂点ごとの値を、項目別に1本の型付き配列で持つ。i 番目の頂点は:
  - positions [i*3 〜 +2]、normals [i*3 〜 +2]、uvs [i*2 〜 +1]、additionalUvs [i*4*additionalUvCount 〜]、edgeScales [i]
  - weightTypes [i]: 0 BDEF1, 1 BDEF2, 2 BDEF4, 3 SDEF, 4 QDEF（2.1）
  - boneIndices [i*4 〜 +3]（使わない枠は -1）、boneWeights [i*4 〜 +3]。BDEF1 は重み 1、BDEF2 と SDEF の2個目は 1 - 1個目 に自動でそろう
  - sdef: SDEFの頂点がなければ null。あれば [i*9 〜 +8] = C, R0, R1
  - count: 頂点の数。増減するときは、すべての配列を同じ数の新しい配列に替える（普通の配列でもよい）。頂点を消したら、indices と頂点・UVモーフの番号も直す
- indices: 面の頂点番号。3個で1面。材質の順に並び、materials[k].indexCount 個ずつを使う。範囲は pmx.faceRanges(model)[k] = [始まり, 終わり]。indexCount の合計は indices の長さに合わせる
- textures: パスの文字列の配列
- materials, bones, morphs, displayFrames, rigidBodies, joints: 要素の配列。項目は get_schema の各対象。flags は数値（ビットは pmx.itemFields.materials.flags.bits など）
- morphs の頂点・UVの offsets: { indices: Int32Array, values: Float32Array（頂点は1件3個、UVは4個） }
- tail: 2.1 のソフトボディなどの、解釈していないデータ
# 注意
- 要素を直接消したり並べ替えたりすると、ほかからの番号は付け替わらない。apply([{ op: "remove" | "move" | ... }]) なら付け替わる
- 使われなくなった頂点は apply([{ op: "cleanup", remove: ["vertices"] }]) で消せる
- 頂点の移動、法線やUVの直し、溶接、細分化、面の切り離しは、自分で計算を書かずに apply([{ op: "editMesh", ... }]) を使う（書き方は get_schema の target: "mesh"）。同じ書き方で、pmx.selectMesh(model, where) は { vertices, faces } の番号を、pmx.inspectMesh(model, { where, checks }) は検査の結果を返す
- positions を直接書き換えたら、法線も直す。左手系で、面の表は頂点番号の順に時計回り
# 例: 名前に「裾」が入る材質の頂点を、外側へ 5% 広げる
const ids = model.materials.flatMap((m, k) => m.name.includes("裾") ? [k] : []);
for (const v of pmx.verticesOfMaterials(model, ids)) { model.vertices.positions[v*3] *= 1.05; model.vertices.positions[v*3+2] *= 1.05; }
return ids.length;`;

const commandHelp = `# 編集コマンド（JSONの配列で渡し、上から順に全部適用される。1つでも誤りがあれば何も変わらない）
- { op: "update", target, where, changes: [{ path, action?, value }] } 値の変更。action は set（省略時）/ add / mul
- { op: "updateInfo", changes } モデル名・コメント
- { op: "renameTexture", index, path } テクスチャのパス変更
- { op: "insert", target, at?, items: [{ 項目: 値 }] } 追加。省いた項目は初期値。番号は追加前のもので書く。一緒に追加する要素同士は「元の個数 + 何番目か」で指せる
- { op: "remove", target, where } 削除。他からの参照番号は自動で付け替わる
- { op: "move", target, where, to } 並べ替え
- { op: "mergeMaterials", where } 材質の結合（先頭の設定が残る）
- { op: "updateEdgeScale", materials?: where | indices?: [番号], action?, value } 頂点ごとの輪郭の倍率。対象を省くと全頂点。
- { op: "editMesh", where, edit, ... } 頂点、面、法線、UV、ウェイト。where の書き方もほかと違う。get_schema の target: "mesh"（pmxforge schema mesh）で調べる
- { op: "cleanup", remove: ["vertices", "textures"] } 未使用の頂点・テクスチャを消す
# where（書いた条件をすべて満たすもの）
{ all: true } / { indices: [0, 3] } / { names: ["髪"] } / { match: "^髪" }（名前の正規表現）/ { conditions: [{ path: "mass", cmp: ">", value: 1 }] }（cmp: == != < <= > >=）
# 例
[{ "op": "update", "target": "materials", "where": { "match": "髪" }, "changes": [{ "path": "edgeSize", "action": "mul", "value": 0.5 }, { "path": "flags.doubleSided", "value": true }] }]
[{ "op": "update", "target": "joints", "where": { "match": "スカート" }, "changes": [{ "path": "angularSpring", "value": [50, 0, 50] }, { "path": "angularMax.0", "value": 0.35 }] }]
# 単位
長さはPMXの単位（1 = 約8cm）、左手系・Y上・モデルは -Z 向き。角度はすべてラジアン。番号は0始まり`;

// ---- 差分の文章化 ----

/** 差分を1行ずつの日本語にする。同じ変更を受けた要素は1行にまとめる。 */
export function summarizeDiff(entries: readonly DiffEntry[], limit = 30): string[] {
  const groups = new Map<string, { head: string; names: string[]; tail: string }>();
  entries.forEach((e, i) => {
    if (e.kind === "geometry") { groups.set(`#${i}`, { head: e.summary, names: [], tail: "" }); return; }
    if (e.kind === "info") { groups.set(`#${i}`, { head: "モデル情報", names: [], tail: `: ${valuesText(infoFields, e.values)}` }); return; }
    const label = collectionLabels[e.target];
    if (e.kind === "reordered") { groups.set(`#${i}`, { head: `${label}の並び順を変更`, names: [], tail: "" }); return; }
    const tail = e.kind === "changed" ? `: ${valuesText(e.target === "textures" ? {} : itemFields[e.target], e.values)}`
      : e.kind === "added" ? "を追加" : "を削除";
    const key = `${e.target}\n${tail}`;
    const group = groups.get(key);
    const name = clip(e.name, 40) || `${e.index}番`;
    if (group) group.names.push(name); else groups.set(key, { head: label, names: [name], tail });
  });
  const lines = [...groups.values()].map(({ head, names, tail }) => {
    const shown = names.slice(0, 5).map((n) => `「${n}」`).join("");
    return `${head}${shown}${names.length > 5 ? `ほか${names.length - 5}件` : ""}${tail}`;
  });
  return lines.length <= limit ? lines : [...lines.slice(0, limit), `ほか${lines.length - limit}行`];
}

function clip(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ");
  const chars = [...line];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : line;
}

function valuesText(fields: FieldMap, values: readonly ValueChange[]): string {
  return values.map(({ path, before, after }) => {
    const field = Object.hasOwn(fields, path) ? fields[path] : undefined;
    if (field?.kind === "flags") {
      return Object.values(field.bits).filter(([bit]) => (((before as number) ^ (after as number)) & bit) !== 0)
        .map(([bit, label]) => `${label} ${onOff(((before as number) & bit) !== 0)} → ${onOff(((after as number) & bit) !== 0)}`).join("、")
        || `${field.label} ${before} → ${after}`;
    }
    const label = field?.label ?? (path === "path" ? "パス" : path);
    const a = valueText(field, before), b = valueText(field, after);
    return a === b ? `${label}を変更` : `${label} ${a} → ${b}`;
  }).join("、");
}

const onOff = (v: boolean) => (v ? "オン" : "オフ");

function valueText(field: Field | undefined, value: unknown): string {
  if (value === null || value === undefined) return "なし";
  if (typeof value === "boolean") return onOff(value);
  if (field?.kind === "choice") return value === "" ? "指定なし" : field.choices.find((x) => x.value === value)?.label ?? `不明（${value}）`;
  if (typeof value === "string") return `「${clip(value, 40)}」`;
  if (typeof value === "number") {
    if (field?.kind === "enum") return field.options.find(([v]) => v === value)?.[1] ?? String(value);
    if (field?.kind === "ref") return value < 0 ? "なし" : `${value}番`;
    return String(tidyFloat(value));
  }
  const angle = field?.kind === "vec" && field.angle === true;
  if (Array.isArray(value) && value.every((x) => typeof x === "number")) {
    return `(${value.map((x) => (angle ? `${Number((x * 180 / Math.PI).toFixed(2))}°` : tidyFloat(x))).join(", ")})`;
  }
  if (Array.isArray(value)) return `${value.length}件`;
  if ("indices" in (value as object)) return `${(value as { indices: ArrayLike<number> }).indices.length ?? "?"}件`;
  if ("ratio" in (value as object)) {
    const v = value as { parent: number; ratio: number };
    return `${v.parent}番×${tidyFloat(v.ratio)}`;
  }
  return "あり";
}
