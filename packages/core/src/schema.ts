/**
 * 編集できる項目の定義。コマンドの検証、AI向けの説明、画面の入力欄がすべてここを参照する。
 */
import { BoneFlag } from "./model.ts";
import type { PmxBone, PmxDisplayFrame, PmxInfo, PmxJoint, PmxMaterial, PmxModel, PmxMorph, PmxRigidBody } from "./model.ts";
import { surfaceChoices } from "./surface.ts";
import type { Choice } from "./surface.ts";

export const collections = ["textures", "materials", "bones", "morphs", "displayFrames", "rigidBodies", "joints"] as const;
export type Collection = (typeof collections)[number];

export interface CollectionItem {
  textures: string;
  materials: PmxMaterial;
  bones: PmxBone;
  morphs: PmxMorph;
  displayFrames: PmxDisplayFrame;
  rigidBodies: PmxRigidBody;
  joints: PmxJoint;
}

export const collectionLabels: Record<Collection, string> = {
  textures: "テクスチャ", materials: "材質", bones: "ボーン", morphs: "モーフ",
  displayFrames: "表示枠", rigidBodies: "剛体", joints: "ジョイント",
};

interface FieldBase {
  readonly label: string;
  readonly group?: string;
  readonly help?: string;
}
export type Field = FieldBase & (
  /** sjis: Shift_JIS で書くファイルに入るので、それにない文字と改行を断る */
  | { readonly kind: "text"; readonly multiline?: boolean; readonly sjis?: boolean }
  | { readonly kind: "bool" }
  | { readonly kind: "int"; readonly min: number; readonly max: number }
  | { readonly kind: "float"; readonly min?: number; readonly max?: number; readonly step?: number }
  /** angle: 値はラジアン。画面では度で表示する */
  | { readonly kind: "vec"; readonly size: 2 | 3 | 4; readonly min?: number; readonly max?: number; readonly step?: number; readonly angle?: boolean }
  /** 0..1 の RGB / RGBA。範囲外の値も保持できる */
  | { readonly kind: "color"; readonly size: 3 | 4 }
  | { readonly kind: "enum"; readonly options: readonly (readonly [number, string])[] }
  /** 決まった文字列から選ぶ。空の文字は「指定なし」。知らない値も保持できる */
  | { readonly kind: "choice"; readonly choices: readonly Choice[] }
  | { readonly kind: "flags"; readonly bits: Readonly<Record<string, readonly [number, string]>>; readonly max: number }
  /** 他の一覧の番号。-1 は「なし」 */
  | { readonly kind: "ref"; readonly to: Collection }
  /** 上の種類に収まらない構造。丸ごと置き換える */
  | { readonly kind: "struct"; readonly nullable: boolean; readonly shape: string }
);

type Fields<T> = { readonly [K in keyof T & string]-?: Field };

const text = (label: string, group?: string): Field => ({ kind: "text", label, group });
const vec3 = (label: string, group: string, step = 0.01, angle = false): Field => ({ kind: "vec", size: 3, label, group, step, angle });
const ratio = (label: string, group: string): Field => ({ kind: "float", min: 0, max: 1, step: 0.01, label, group });

const showChoices: readonly Choice[] = [{ value: "true", label: "表示する", group: "" }, { value: "false", label: "表示しない", group: "" }];
const effectHelp = (what: string) => `${what}。none なら掛けない。PMXではなく、保存したときに隣の「モデル名.emd」に書き、MMEffect がモデルと一緒に読む`;

export const infoFields: Fields<PmxInfo> = {
  name: text("モデル名"),
  nameEn: text("モデル名（英）"),
  comment: { kind: "text", multiline: true, label: "コメント" },
  commentEn: { kind: "text", multiline: true, label: "コメント（英）" },
  effect: { kind: "text", sjis: true, label: "モデル全体のエフェクト", group: "MMDエフェクト", help: effectHelp("材質ごとの指定がない所に掛ける .fx のパス") },
  effectShow: { kind: "choice", choices: showChoices, label: "エフェクトの表示", group: "MMDエフェクト", help: "MMEffect の割り当ての画面にある、モデル全体のチェック" },
};

const material: Fields<PmxMaterial> = {
  name: text("名前", "基本"),
  nameEn: text("英名", "基本"),
  surface: {
    kind: "choice", choices: surfaceChoices, label: "材質タイプ", group: "質感",
    help: "何でできているかのヒント。対応するアプリ（RevivR）が、質感の表現に使う。PMXではなく、保存したときに隣の「モデル名.pmx.rvr.json」に書く",
  },
  surfaceStrength: {
    kind: "float", min: 0, max: 2, step: 0.05, label: "質感の強さ", group: "質感",
    help: "材質タイプを効かせる強さ。1が標準、2が最大。0にすると、材質タイプの指定を残したまま効かせない。材質タイプがなければ保存しない",
  },
  blend: {
    kind: "choice", choices: [{ value: "additive", label: "加算", group: "" }], label: "合成", group: "発光・合成",
    help: "加算にすると、光の筋やにじみのように、背後に光を足す。輪郭線は出ず、材質タイプの質感も効かない。保存先は材質タイプと同じ",
  },
  emission: { kind: "bool", label: "発光を指定", group: "発光・合成", help: "材質を光らせる。オフなら、発光の色と強さは保存しない。保存先は材質タイプと同じ" },
  emissionColor: { kind: "color", size: 3, label: "発光色", group: "発光・合成", help: "材質の色とテクスチャに掛けて光らせる。黒いところは光らない" },
  emissionIntensity: { kind: "float", min: 0, step: 0.1, label: "発光の強さ", group: "発光・合成", help: "発光色に掛ける。0 は光らせない指定として保存する" },
  diffuse: { kind: "color", size: 4, label: "拡散色", group: "色" },
  specular: { kind: "color", size: 3, label: "反射色", group: "色" },
  specularPower: { kind: "float", min: 0, step: 1, label: "反射強度", group: "色" },
  ambient: { kind: "color", size: 3, label: "環境色", group: "色" },
  flags: {
    kind: "flags", label: "描画", group: "描画", max: 0xff,
    bits: {
      doubleSided: [0x01, "両面描画"], groundShadow: [0x02, "地面影"], castSelfShadow: [0x04, "セルフ影マップ"],
      receiveSelfShadow: [0x08, "セルフ影"], edge: [0x10, "輪郭線"], vertexColor: [0x20, "頂点色（2.1）"],
      pointDraw: [0x40, "点描画（2.1）"], lineDraw: [0x80, "線描画（2.1）"],
    },
  },
  edgeColor: { kind: "color", size: 4, label: "輪郭色", group: "輪郭" },
  edgeSize: { kind: "float", min: 0, step: 0.05, label: "輪郭の太さ", group: "輪郭" },
  texture: { kind: "ref", to: "textures", label: "テクスチャ", group: "テクスチャ" },
  sphereTexture: { kind: "ref", to: "textures", label: "スフィア", group: "テクスチャ" },
  sphereMode: {
    kind: "enum", label: "スフィア合成", group: "テクスチャ",
    options: [[0, "無効"], [1, "乗算"], [2, "加算"], [3, "サブテクスチャ"]],
  },
  sharedToon: { kind: "bool", label: "共有トゥーンを使う", group: "テクスチャ" },
  toon: { kind: "int", min: -1, max: 0x7fffffff, label: "トゥーン", group: "テクスチャ", help: "共有トゥーンなら 0〜9、そうでなければテクスチャ番号" },
  effect: { kind: "text", sjis: true, label: "エフェクト", group: "MMDエフェクト", help: effectHelp("この材質に掛ける .fx のパス。空なら、モデル全体の指定に従う") },
  effectShow: { kind: "choice", choices: showChoices, label: "エフェクトの表示", group: "MMDエフェクト", help: "MMEffect の割り当ての画面にある、この材質のチェック" },
  memo: { kind: "text", multiline: true, label: "メモ", group: "メモ" },
  indexCount: { kind: "struct", nullable: false, shape: "読み取り専用（面の頂点番号の個数）", label: "面の頂点数" },
};

const bone: Fields<PmxBone> = {
  name: text("名前", "基本"),
  nameEn: text("英名", "基本"),
  position: vec3("位置", "基本"),
  parent: { kind: "ref", to: "bones", label: "親", group: "基本" },
  layer: { kind: "int", min: -0x80000000, max: 0x7fffffff, label: "変形階層", group: "基本" },
  flags: {
    kind: "flags", label: "設定", group: "設定", max: 0xffff,
    bits: {
      rotatable: [BoneFlag.Rotatable, "回転"], movable: [BoneFlag.Movable, "移動"], visible: [BoneFlag.Visible, "表示"],
      operable: [BoneFlag.Operable, "操作"], afterPhysics: [BoneFlag.AfterPhysics, "物理後変形"],
      ik: [BoneFlag.Ik, "IK"], inheritRotation: [BoneFlag.InheritRotation, "回転付与"],
      inheritTranslation: [BoneFlag.InheritTranslation, "移動付与"], localInherit: [BoneFlag.LocalInherit, "ローカル付与"],
      fixedAxis: [BoneFlag.FixedAxis, "軸制限"], localAxis: [BoneFlag.LocalAxis, "ローカル軸"],
      externalParent: [BoneFlag.ExternalParent, "外部親"], tailIsBone: [BoneFlag.TailIsBone, "表示先をボーンで指定"],
    },
  },
  tailBone: { kind: "struct", nullable: true, shape: "ボーン番号（-1 は なし）", label: "表示先ボーン", group: "表示先" },
  tailOffset: { kind: "struct", nullable: true, shape: "[x, y, z]", label: "表示先オフセット", group: "表示先" },
  inherit: { kind: "struct", nullable: true, shape: "{ parent: ボーン番号, ratio: 数値 }", label: "付与", group: "付与" },
  fixedAxis: { kind: "struct", nullable: true, shape: "[x, y, z]", label: "制限軸", group: "軸" },
  localAxis: { kind: "struct", nullable: true, shape: "{ x: [x, y, z], z: [x, y, z] }", label: "ローカル軸", group: "軸" },
  externalParentKey: { kind: "struct", nullable: true, shape: "整数", label: "外部親キー", group: "軸" },
  ik: {
    kind: "struct", nullable: true, label: "IK", group: "IK",
    shape: "{ target: ボーン番号, loopCount: 整数, limitAngle: ラジアン, links: [{ bone: ボーン番号, limit: null | { min: [x,y,z], max: [x,y,z] } }] }",
  },
};

const morph: Fields<Pick<PmxMorph, "name" | "nameEn" | "panel" | "type" | "offsets">> = {
  name: text("名前", "基本"),
  nameEn: text("英名", "基本"),
  panel: { kind: "enum", label: "パネル", group: "基本", options: [[0, "非表示"], [1, "眉"], [2, "目"], [3, "口"], [4, "その他"]] },
  type: { kind: "struct", nullable: false, shape: "読み取り専用（0 グループ, 1 頂点, 2 ボーン, 3 UV, 4〜7 追加UV, 8 材質, 9 フリップ, 10 インパルス）", label: "種類" },
  offsets: {
    kind: "struct", nullable: false, label: "内容",
    shape: "種類ごとの配列。グループ: { morph, weight }。ボーン: { bone, translation, rotation(四元数xyzw) }。"
      + "材質: { material(-1は全材質), operation(0乗算,1加算), diffuse, specular, specularPower, ambient, edgeColor, edgeSize, textureTint, sphereTint, toonTint }。"
      + "頂点とUV: { indices: 整数配列, values: 数値配列（頂点は1件3個、UVは1件4個） }",
  },
};

const displayFrame: Fields<PmxDisplayFrame> = {
  name: text("名前", "基本"),
  nameEn: text("英名", "基本"),
  special: { kind: "bool", label: "特殊枠", group: "基本" },
  items: { kind: "struct", nullable: false, shape: "[{ kind: \"bone\" | \"morph\", index: 番号 }]", label: "内容", group: "基本" },
};

const rigidBody: Fields<PmxRigidBody> = {
  name: text("名前", "基本"),
  nameEn: text("英名", "基本"),
  bone: { kind: "ref", to: "bones", label: "関連ボーン", group: "基本" },
  mode: { kind: "enum", label: "動き方", group: "基本", options: [[0, "ボーン追従"], [1, "物理演算"], [2, "物理演算＋位置合わせ"]] },
  shape: { kind: "enum", label: "形状", group: "形状", options: [[0, "球"], [1, "箱"], [2, "カプセル"]] },
  size: { kind: "vec", size: 3, min: 0, step: 0.01, label: "サイズ", group: "形状", help: "球: X が半径。箱: 中心から面までの距離。カプセル: X が半径、Y が円柱部分の高さ" },
  position: vec3("位置", "形状"),
  rotation: vec3("回転", "形状", 0.01, true),
  mass: { kind: "float", min: 0, step: 0.1, label: "質量", group: "物理" },
  linearDamping: ratio("移動減衰", "物理"),
  angularDamping: ratio("回転減衰", "物理"),
  restitution: ratio("反発力", "物理"),
  friction: { kind: "float", min: 0, step: 0.05, label: "摩擦力", group: "物理" },
  group: { kind: "int", min: 0, max: 15, label: "グループ", group: "衝突", help: "0〜15（PMX Editorの表示では1〜16）" },
  collisionMask: { kind: "int", min: 0, max: 0xffff, label: "衝突するグループ", group: "衝突", help: "オンにした番号（1のビット）のグループと衝突する。PMX Editor の「非衝突グループ」とは、選ぶものが逆" },
};

const joint: Fields<PmxJoint> = {
  name: text("名前", "基本"),
  nameEn: text("英名", "基本"),
  type: {
    kind: "enum", label: "種類", group: "基本",
    options: [[0, "ばね付き6DOF"], [1, "6DOF（2.1）"], [2, "P2P（2.1）"], [3, "円錐ねじり（2.1）"], [4, "スライダー（2.1）"], [5, "ヒンジ（2.1）"]],
  },
  bodyA: { kind: "ref", to: "rigidBodies", label: "剛体A", group: "基本" },
  bodyB: { kind: "ref", to: "rigidBodies", label: "剛体B", group: "基本" },
  position: vec3("位置", "配置"),
  rotation: vec3("回転", "配置", 0.01, true),
  linearMin: vec3("移動下限", "移動"),
  linearMax: vec3("移動上限", "移動"),
  linearSpring: { kind: "vec", size: 3, min: 0, step: 1, label: "移動ばね", group: "移動" },
  angularMin: vec3("回転下限", "回転", 0.01, true),
  angularMax: vec3("回転上限", "回転", 0.01, true),
  angularSpring: { kind: "vec", size: 3, min: 0, step: 1, label: "回転ばね", group: "回転" },
};

export const itemFields: Record<Exclude<Collection, "textures">, Readonly<Record<string, Field>>> = {
  materials: material, bones: bone, morphs: morph, displayFrames: displayFrame, rigidBodies: rigidBody, joints: joint,
};

export const readOnlyPaths: Readonly<Partial<Record<Collection, readonly string[]>>> = {
  materials: ["indexCount"], morphs: ["type"],
};

/** 新しい要素の初期値。 */
export const itemDefaults: { readonly [C in Exclude<Collection, "textures" | "morphs">]: CollectionItem[C] } = {
  materials: {
    name: "新規材質", nameEn: "", diffuse: [1, 1, 1, 1], specular: [0, 0, 0], specularPower: 5, ambient: [0.5, 0.5, 0.5],
    flags: 0x1e, edgeColor: [0, 0, 0, 1], edgeSize: 1, texture: -1, sphereTexture: -1, sphereMode: 0,
    sharedToon: true, toon: 0, memo: "", surface: "", surfaceStrength: 1,
    blend: "", emission: false, emissionColor: [1, 1, 1], emissionIntensity: 1, effect: "", effectShow: "", indexCount: 0,
  },
  bones: {
    name: "新規ボーン", nameEn: "", position: [0, 0, 0], parent: -1, layer: 0,
    flags: BoneFlag.Rotatable | BoneFlag.Visible | BoneFlag.Operable,
    tailBone: null, tailOffset: [0, 0, 0], inherit: null, fixedAxis: null, localAxis: null, externalParentKey: null, ik: null,
  },
  displayFrames: { name: "新規表示枠", nameEn: "", special: false, items: [] },
  rigidBodies: {
    name: "新規剛体", nameEn: "", bone: -1, group: 0, collisionMask: 0xffff, shape: 0, size: [0.5, 0.5, 0.5],
    position: [0, 0, 0], rotation: [0, 0, 0], mass: 1, linearDamping: 0.5, angularDamping: 0.5, restitution: 0, friction: 0.5, mode: 0,
  },
  joints: {
    name: "新規ジョイント", nameEn: "", type: 0, bodyA: -1, bodyB: -1, position: [0, 0, 0], rotation: [0, 0, 0],
    linearMin: [0, 0, 0], linearMax: [0, 0, 0], angularMin: [0, 0, 0], angularMax: [0, 0, 0],
    linearSpring: [0, 0, 0], angularSpring: [0, 0, 0],
  },
};

/** 項目の範囲に収める。ほかのモデルから読んだ値には、範囲の外のものがある */
export function inRange<C extends Collection>(target: C, path: string, value: unknown): unknown {
  const field = (itemFields as unknown as Record<string, Record<string, Field>>)[target][path.split(".")[0]];
  if (!field || !("min" in field || "max" in field)) return value;
  const { min = -Infinity, max = Infinity } = field as { min?: number; max?: number }, fit = (v: unknown): unknown => (Array.isArray(v) ? v.map(fit) : typeof v === "number" ? Math.min(max, Math.max(min, v)) : v);
  return fit(value);
}

export function itemName(target: Collection, item: CollectionItem[Collection]): string {
  return target === "textures" ? (item as string) : (item as { name: string }).name;
}

export function getCollection<C extends Collection>(model: PmxModel, target: C): readonly CollectionItem[C][] {
  return model[target] as unknown as readonly CollectionItem[C][];
}
