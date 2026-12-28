/**
 * PMX Editor の CSV。一覧のコピーと貼り付けにも、CSVファイルにも同じ文字列を使う。
 *
 * 行の先頭が種類の名前で、「;」で始まる行は見出し。角度は度で、参照は名前で書かれる。
 * 引用符もない空欄は「変えない」の印で、空の文字を表す "" とは違う。名前まで空欄の行は、選んでいる要素に当てる。
 * 種類の名前には、新しい版の「PmxBone」（UTF-8）と古い版の「Bone」（Shift_JIS）がある。
 * どちらも読み、新しい版の形で書く。列の順序は、PMX Editor が書いた実物で確かめたもの。
 */
import type { Change, Command } from "./commands.ts";
import { tidyDegrees, tidyFloat } from "./format.ts";
import { BoneFlag } from "./model.ts";
import type { PmxBone, PmxDisplayFrame, PmxJoint, PmxMaterial, PmxModel, PmxMorph, PmxRigidBody, Vec3, Vec4 } from "./model.ts";
import { collectionLabels, getCollection, itemDefaults, itemFields, itemName } from "./schema.ts";
import type { Collection } from "./schema.ts";

export type CsvTarget = Exclude<Collection, "textures">;
/** 参照される側から順に並べる */
const targets: readonly CsvTarget[] = ["materials", "bones", "rigidBodies", "joints", "morphs", "displayFrames"];

// ---- 列の見出し ----

const xyz = (name: string, unit = "") => ["x", "y", "z"].map((a) => `${name}_${a}${unit}`).join();
const rgba = (name: string, alpha = "") => `${name}_R,${name}_G,${name}_B${alpha && `,${name}_${alpha}`}`;
const [deg, on] = ["[deg]", "(0/1)"];
const headings: Record<string, string> = {
  Material: `材質名,材質名(英),${rgba("拡散色", "A(非透過度)")},${rgba("反射色")},反射強度,${rgba("環境色")},両面描画${on},地面影${on},セルフ影マップ${on},セルフ影${on},頂点色${on},描画(0:Tri/1:Point/2:Line),`
    + `エッジ${on},エッジサイズ,${rgba("エッジ色", "A")},テクスチャパス,スフィアテクスチャパス,スフィアモード(0:無効/1:乗算/2:加算/3:サブテクスチャ),Toonテクスチャパス,メモ`,
  Bone: `ボーン名,ボーン名(英),変形階層,物理後${on},${xyz("位置")},回転${on},移動${on},IK${on},表示${on},操作${on},親ボーン名,表示先(0:オフセット/1:ボーン),表示先ボーン名,${xyz("表示先オフセット")},`
    + `ローカル付与${on},回転付与${on},移動付与${on},付与率,付与親名,軸制限${on},${xyz("制限軸")},ローカル軸${on},${xyz("ローカルX軸")},${xyz("ローカルZ軸")},外部親${on},外部親Key,IKTarget名,IKLoop,IK単位角${deg}`,
  IKLink: `親ボーン名,Linkボーン名,角度制限${on},XL${deg},XH${deg},YL${deg},YH${deg},ZL${deg},ZH${deg}`,
  Body: `剛体名,剛体名(英),関連ボーン名,剛体タイプ(0:Bone/1:物理演算/2:物理演算+ボーン追従),グループ(0~15),非衝突グループ文字列(ex:1 2 3 4),形状(0:球/1:箱/2:カプセル),`
    + `${xyz("サイズ")},${xyz("位置")},${xyz("回転", deg)},質量,移動減衰,回転減衰,反発力,摩擦力`,
  Joint: `Joint名,Joint名(英),剛体名A,剛体名B,Jointタイプ(0:ﾊﾞﾈ付6DOF/1:6DOF/2:P2P/3:ConeTwist/4:Slider/5:Hinge/),${xyz("位置")},${xyz("回転", deg)},`
    + `${xyz("移動下限")},${xyz("移動上限")},${xyz("回転下限", deg)},${xyz("回転上限", deg)},${xyz("バネ定数-移動")},${xyz("バネ定数-回転")}`,
  Morph: "モーフ名,モーフ名(英),パネル(0:無効/1:眉(左下)/2:目(左上)/3:口(右上)/4:その他(右下)),モーフ種類(0:グループモーフ/1:頂点モーフ/2:ボーンモーフ/3:UV(Tex)モーフ/4:追加UV1モーフ/5:追加UV2モーフ/6:追加UV3モーフ/7:追加UV4モーフ/8:材質モーフ/9:フリップモーフ/10:インパルスモーフ)",
  GroupMorph: "親モーフ名,オフセットIndex,モーフ名,影響度",
  VertexMorph: `親モーフ名,オフセットIndex,頂点Index,${xyz("位置オフセット")}`,
  BoneMorph: `親モーフ名,オフセットIndex,ボーン名,${xyz("移動量")},${xyz("回転量", deg)}`,
  UVMorph: `親モーフ名,オフセットIndex,頂点Index,${xyz("UVオフセット")},UVオフセット_w`,
  MaterialMorph: `親モーフ名,オフセットIndex,材質名,演算タイプ(0:乗算/1:加算),${rgba("拡散色", "A(非透過度)")},${rgba("反射色")},反射強度,${rgba("環境色")},エッジサイズ,${["エッジ色", "Tex", "スフィア", "Toon"].map((n) => rgba(n, "A")).join()}`,
  ImpulseMorph: `親モーフ名,オフセットIndex,剛体名,ローカル${on},${xyz("速度")},${xyz("トルク")}`,
  Node: "表示枠名,表示枠名(英)",
  NodeItem: "親表示枠名,対象(0:ボーン/1:モーフ),ボーン名／モーフ名",
};
/** 列ごとの項目。schema.ts の項目名で書き、「*3」は 0〜2 の3列を表す */
const columnList: Record<CsvTarget, string> = {
  materials: "name nameEn diffuse*4 specular*3 specularPower ambient*3 flags.doubleSided flags.groundShadow flags.castSelfShadow flags.receiveSelfShadow flags.vertexColor flags.draw flags.edge edgeSize edgeColor*4 texture sphereTexture sphereMode toon memo",
  bones: "name nameEn layer flags.afterPhysics position*3 flags.rotatable flags.movable ik.on flags.visible flags.operable parent tail.on tail.bone tail.offset*3 inherit.local inherit.rotation inherit.translation inherit.ratio inherit.parent "
    + "fixedAxis.on fixedAxis*3 localAxis.on localAxis.x*3 localAxis.z*3 externalParentKey.on externalParentKey ik.target ik.loopCount ik.limitAngle",
  rigidBodies: "name nameEn bone mode group collisionMask shape size*3 position*3 rotation*3 mass linearDamping angularDamping restitution friction",
  joints: "name nameEn bodyA bodyB type position*3 rotation*3 linearMin*3 linearMax*3 angularMin*3 angularMax*3 linearSpring*3 angularSpring*3",
  morphs: "name nameEn panel type",
  displayFrames: "name nameEn",
};
const columnsOf = (target: CsvTarget): string[] => columnList[target].split(" ").flatMap((c) => { const [path, n] = c.split("*"); return n ? Array.from({ length: Number(n) }, (_, i) => `${path}.${i}`) : [path]; });
const covers = (field: string, column: string) => column === field || column.startsWith(`${field}.`);

/** コピーする項目を選ぶときのまとまり。分け方は PMX Editor に合わせる */
export const csvGroups: Record<CsvTarget, readonly (readonly [label: string, fields: readonly string[]])[]> = {
  materials: [["英名", ["nameEn"]], ["拡散色", ["diffuse.0", "diffuse.1", "diffuse.2"]], ["非透過度", ["diffuse.3"]], ["反射色", ["specular", "specularPower"]], ["環境色", ["ambient"]],
    ["描画", ["flags.doubleSided", "flags.groundShadow", "flags.castSelfShadow", "flags.receiveSelfShadow", "flags.vertexColor", "flags.draw"]], ["輪郭線", ["flags.edge"]], ["輪郭の太さ", ["edgeSize"]], ["輪郭色", ["edgeColor"]],
    ["テクスチャ", ["texture"]], ["スフィア", ["sphereTexture", "sphereMode"]], ["トゥーン", ["toon"]], ["メモ", ["memo"]]],
  bones: [["英名", ["nameEn"]], ["変形順序", ["layer", "flags.afterPhysics"]], ["位置", ["position"]], ["基本属性", ["flags.rotatable", "flags.movable", "flags.visible", "flags.operable"]], ["親", ["parent"]], ["表示先", ["tail"]],
    ["付与", ["inherit"]], ["軸制限", ["fixedAxis"]], ["ローカル軸", ["localAxis"]], ["外部親", ["externalParentKey"]], ["IK", ["ik"]]],
  rigidBodies: [["英名", ["nameEn"]], ["関連ボーン", ["bone"]], ["動き方", ["mode"]], ["グループ", ["group"]], ["衝突するグループ", ["collisionMask"]], ["形状とサイズ", ["shape", "size"]], ["位置", ["position"]], ["回転", ["rotation"]],
    ["質量・減衰・反発・摩擦", ["mass", "linearDamping", "angularDamping", "restitution", "friction"]]],
  joints: [["英名", ["nameEn"]], ["つなぐ剛体", ["bodyA", "bodyB"]], ["種類", ["type"]], ["位置", ["position"]], ["回転", ["rotation"]], ["移動範囲", ["linearMin", "linearMax"]], ["回転範囲", ["angularMin", "angularMax"]],
    ["移動ばね", ["linearSpring"]], ["回転ばね", ["angularSpring"]]],
  morphs: [["英名", ["nameEn"]], ["パネル", ["panel"]], ["内容", ["offsets"]]],
  displayFrames: [["英名", ["nameEn"]], ["内容", ["items"]]],
};
/** 中身の行も書くか決めるための、中身の項目名 */
const partField: Partial<Record<CsvTarget, string>> = { bones: "ik", morphs: "offsets", displayFrames: "items" };

const kinds: Readonly<Record<string, CsvTarget>> = { Material: "materials", Bone: "bones", Body: "rigidBodies", Joint: "joints", Morph: "morphs", Node: "displayFrames" };
const heading = (kind: string) => `;Pmx${kind},${headings[kind]}`;
/** 親の行に続く、中身の行 */
const partOf = (kind: string): CsvTarget | null =>
  (kind === "IKLink" ? "bones" : kind === "NodeItem" ? "displayFrames" : kind !== "Morph" && kind.endsWith("Morph") && kind in headings ? "morphs" : null);
/** モーフの種類の番号と、中身の行の名前。ここにない番号は UV */
const partTypes: Readonly<Record<string, string>> = { 0: "GroupMorph", 1: "VertexMorph", 2: "BoneMorph", 3: "UVMorph", 8: "MaterialMorph", 9: "GroupMorph", 10: "ImpulseMorph" };
const offsetKind = (type: number) => partTypes[type] ?? "UVMorph";

// ---- 値 ----

const degrees = 180 / Math.PI;
/** ボーンモーフの回転。PMX Editor は Y・X・Z の順のオイラー角で書く */
export function quaternionToAngles([x, y, z, w]: Vec4): Vec3 {
  const s = 2 / (x * x + y * y + z * z + w * w || 1), sin = s * (x * w - y * z), a = s * (x * z + y * w), b = 1 - s * (x * x + y * y), cos = Math.hypot(a, b);
  // 真上と真下では Y と Z の区別がなくなるので、Y だけで表す
  if (cos < 1e-6) return [Math.sign(sin) * Math.PI / 2, Math.atan2(s * (y * w - x * z), 1 - s * (y * y + z * z)), 0];
  return [Math.atan2(sin, cos), Math.atan2(a, b), Math.atan2(s * (x * y + z * w), 1 - s * (x * x + z * z))];
}
export function anglesToQuaternion([x, y, z]: Vec3): Vec4 {
  const [cx, sx, cy, sy, cz, sz] = [x, y, z].flatMap((a) => [Math.cos(a / 2), Math.sin(a / 2)]);
  return [cy * sx * cz + sy * cx * sz, sy * cx * cz - cy * sx * sz, cy * cx * sz - sy * sx * cz, cy * cx * cz + sy * sx * sz];
}

/** 四元数を、見せるための角度にする。単精度の四元数の誤差で 30° が 29.999998° にならないよう、同じ向きになる最も短い度を選ぶ */
export function quaternionToTidyAngles(q: Vec4): Vec3 {
  const angles = quaternionToAngles(q), length = Math.hypot(...q) || 1;
  for (let digits = 0; digits <= 6; digits++) {
    const short = angles.map((v) => Number((v * degrees).toFixed(digits)) / degrees) as unknown as Vec3, back = anglesToQuaternion(short);
    const sign = back.reduce((sum, v, i) => sum + v * q[i], 0) < 0 ? -1 : 1;
    if (back.every((v, i) => Math.abs(v * sign - q[i] / length) < 1.2e-7)) return short;
  }
  return angles;
}

/** 値を1列ずつ足していく。 */
class Line {
  readonly cells: string[];
  constructor(kind: string) { this.cells = [`Pmx${kind}`]; }
  text(...values: string[]): this { for (const v of values) this.cells.push(`"${v.replaceAll('"', '""')}"`); return this; }
  /** 改行のある文章。1行に収めるため、改行を \r\n という文字に置き換える */
  lines(v: string): this { return this.text(v.replace(/\r?\n/g, "\\r\\n")); }
  num(...values: number[]): this { for (const v of values) this.cells.push(String(Number.isFinite(v) ? tidyFloat(v) + 0 : 0)); return this; }
  /** 四元数から求めた角度。単精度の四元数では7桁より細かい値に意味がない */
  turn(q: Vec4): this { for (const v of quaternionToAngles(q)) this.cells.push(String(Math.abs(v) < 1e-7 ? 0 : Number((v * degrees).toPrecision(7)))); return this; }
  angle(...values: number[]): this { for (const v of values) this.cells.push(String(tidyDegrees(v))); return this; }
  flag(...values: boolean[]): this { for (const v of values) this.cells.push(v ? "1" : "0"); return this; }
  /** 選ばなかった列を空欄にする */
  only(keep: readonly boolean[]): this { keep.forEach((on, i) => { if (!on) this.cells[i + 1] = ""; }); return this; }
  toString(): string { return this.cells.join(); }
}

type Cell = string | null;
/** 値を1列ずつ読む。空欄か、足りない列は、渡された今の値をそのまま返す。 */
class Cells {
  private at = 1;
  private readonly row: readonly Cell[];
  private readonly problems: Problems;
  constructor(row: readonly Cell[], problems: Problems) { this.row = row; this.problems = problems; }
  skip(n = 1): this { this.at += n; return this; }
  text(now: string): string;
  text(): string | null;
  text(now: string | null = null): string | null { return this.row[this.at++] ?? now; }
  num(now = 0): number {
    const text = this.text()?.trim() ?? "", v = Number(text);
    if (text === "") return now;
    if (Number.isFinite(v)) return v;
    this.problems.add(`数値として読めない値（「${text}」など）は無視しました`);
    return now;
  }
  int(now = 0): number { return Math.round(this.num(now)); }
  flag(now = false): boolean { return this.num(Number(now)) !== 0; }
  list<T extends readonly number[]>(now: T): T { return now.map((v) => this.num(v)) as unknown as T; }
  /** 度で書かれた角度。空欄なら、今のラジアンの値を変えない */
  angle(now = 0): number { const v = this.num(NaN); return Number.isNaN(v) ? now : v / degrees; }
  angles(now: Vec3): Vec3 { return [this.angle(now[0]), this.angle(now[1]), this.angle(now[2])]; }
}
type Problems = Set<string>;

// ---- 書き出し ----

const sharedToon = (n: number) => `toon${String(n + 1).padStart(2, "0")}.bmp`;

/** 書く項目。省略するとすべて書く */
export interface CsvFields {
  /** 名前を書くか。書かなければ、貼り付けたときに選んでいる要素へ値だけが入る */
  readonly name: boolean;
  /** 書く項目の名前。csvGroups のものか、schema.ts の項目名 */
  readonly fields: readonly string[];
}

/** 選んだ要素を、PMX Editor の CSV にする。 */
export function writeCsv(model: PmxModel, target: CsvTarget, indices: Iterable<number> = getCollection(model, target).keys(), only: CsvFields | null = null): string {
  const nameOf = (to: Collection, i: number | null) => (i !== null && i in model[to] ? itemName(to, model[to][i] as never) : "");
  const kind = Object.keys(kinds).find((k) => kinds[k] === target)!;
  const wanted = (column: string) => only === null || (column === "name" ? only.name : (target === "morphs" && column === "type") || only.fields.some((f) => covers(f, column)));
  const keep = columnsOf(target).map(wanted), withParts = wanted(partField[target] ?? "");
  const out = [heading(kind)];
  const add = (line: Line) => out.push(String(line.only(keep)));
  const parts = (part: string, lines: readonly Line[]) => { if (withParts && lines.length > 0) out.push(heading(part), ...lines.map((l) => String(only?.name === false ? l.only([false]) : l))); };
  for (const i of indices) {
    switch (target) {
      case "materials": {
        const x = model.materials[i], bit = (mask: number) => (x.flags & mask) !== 0;
        add(new Line(kind).text(x.name, x.nameEn).num(...x.diffuse, ...x.specular, x.specularPower, ...x.ambient)
          .flag(bit(1), bit(2), bit(4), bit(8), bit(0x20)).num(bit(0x80) ? 2 : bit(0x40) ? 1 : 0).flag(bit(0x10)).num(x.edgeSize, ...x.edgeColor)
          .text(nameOf("textures", x.texture), nameOf("textures", x.sphereTexture)).num(x.sphereMode)
          .text(x.sharedToon ? sharedToon(x.toon) : nameOf("textures", x.toon)).lines(x.memo));
        break;
      }
      case "bones": {
        const x = model.bones[i], bit = (mask: number) => (x.flags & mask) !== 0;
        add(new Line(kind).text(x.name, x.nameEn).num(x.layer).flag(bit(BoneFlag.AfterPhysics)).num(...x.position)
          .flag(bit(BoneFlag.Rotatable), bit(BoneFlag.Movable), x.ik !== null, bit(BoneFlag.Visible), bit(BoneFlag.Operable)).text(nameOf("bones", x.parent))
          .flag(x.tailBone !== null).text(nameOf("bones", x.tailBone)).num(...x.tailOffset ?? [0, 0, 0])
          .flag(bit(BoneFlag.LocalInherit), bit(BoneFlag.InheritRotation), bit(BoneFlag.InheritTranslation)).num(x.inherit?.ratio ?? 1).text(nameOf("bones", x.inherit?.parent ?? null))
          .flag(x.fixedAxis !== null).num(...x.fixedAxis ?? [0, 0, 0]).flag(x.localAxis !== null).num(...x.localAxis?.x ?? [1, 0, 0], ...x.localAxis?.z ?? [0, 0, 1])
          .flag(x.externalParentKey !== null).num(x.externalParentKey ?? 0).text(nameOf("bones", x.ik?.target ?? null)).num(x.ik?.loopCount ?? 0).angle(x.ik?.limitAngle ?? 1));
        parts("IKLink", (x.ik?.links ?? []).map((l) => new Line("IKLink").text(x.name, nameOf("bones", l.bone)).flag(l.limit !== null)
          .angle(...[0, 1, 2].flatMap((k) => (l.limit ? [l.limit.min[k], l.limit.max[k]] : [0, 0])))));
        break;
      }
      case "rigidBodies": {
        const x = model.rigidBodies[i];
        add(new Line(kind).text(x.name, x.nameEn, nameOf("bones", x.bone)).num(x.mode, x.group)
          .text(Array.from({ length: 16 }, (_, g) => g + 1).filter((g) => (x.collisionMask & (1 << (g - 1))) === 0).join(" ")).num(x.shape, ...x.size, ...x.position).angle(...x.rotation)
          .num(x.mass, x.linearDamping, x.angularDamping, x.restitution, x.friction));
        break;
      }
      case "joints": {
        const x = model.joints[i];
        add(new Line(kind).text(x.name, x.nameEn, nameOf("rigidBodies", x.bodyA), nameOf("rigidBodies", x.bodyB)).num(x.type, ...x.position).angle(...x.rotation)
          .num(...x.linearMin, ...x.linearMax).angle(...x.angularMin, ...x.angularMax).num(...x.linearSpring, ...x.angularSpring));
        break;
      }
      case "morphs": {
        const x = model.morphs[i], part = offsetKind(x.type);
        add(new Line(kind).text(x.name, x.nameEn).num(x.panel, x.type));
        const row = (k: number) => new Line(part).text(x.name).num(k);
        switch (x.type) {
          case 0: case 9: parts(part, x.offsets.map((o, k) => row(k).text(nameOf("morphs", o.morph)).num(o.weight))); break;
          case 2: parts(part, x.offsets.map((o, k) => row(k).text(nameOf("bones", o.bone)).num(...o.translation).turn(o.rotation))); break;
          case 8: parts(part, x.offsets.map((o, k) => row(k).text(nameOf("materials", o.material)).num(o.operation, ...o.diffuse, ...o.specular, o.specularPower, ...o.ambient,
            o.edgeSize, ...o.edgeColor, ...o.textureTint, ...o.sphereTint, ...o.toonTint))); break;
          case 10: parts(part, x.offsets.map((o, k) => row(k).text(nameOf("rigidBodies", o.rigidBody)).flag(o.local).num(...o.velocity, ...o.torque))); break;
          default: {
            const { indices: vertices, values } = x.offsets, width = x.type === 1 ? 3 : 4;
            parts(part, Array.from(vertices, (v, k) => row(k).num(v, ...values.subarray(k * width, (k + 1) * width))));
          }
        }
        break;
      }
      case "displayFrames": {
        const x = model.displayFrames[i];
        add(new Line(kind).text(x.name, x.nameEn));
        parts("NodeItem", x.items.map((o) => new Line("NodeItem").text(x.name).num(o.kind === "bone" ? 0 : 1).text(nameOf(o.kind === "bone" ? "bones" : "morphs", o.index))));
        break;
      }
    }
  }
  return `${out.join("\r\n")}\r\n`;
}

// ---- 読み込み ----

/** CSVファイルの文字コードを見分ける。新しい版と多くのアプリは UTF-8、古い版と日本語の Excel は Shift_JIS で書く。 */
export function decodeCsv(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return new TextDecoder("shift_jis").decode(bytes); }
}

/**
 * 引用符の中の「,」「改行」「""」に従って、行と列に分ける。引用符もない空欄は null にする。
 * 手で書いたものや、表計算ソフトからコピーしたもの（区切りがタブ）も受け入れる。
 */
function split(text: string): Cell[][] {
  const rows: Cell[][] = [], comma = /^\s*;?"?\w+"?\t/.test(text) ? "\t" : ",";
  let row: Cell[] = [];
  for (let at = 0; at < text.length;) {
    let cell: Cell = null;
    while (text[at] === " ") at++;
    if (text[at] === '"') {
      cell = "";
      for (at++; at < text.length; at++) {
        if (text[at] !== '"') cell += text[at];
        else if (text[at + 1] === '"') { cell += '"'; at++; } else { at++; break; }
      }
    }
    const end = comma === "," ? /[,\r\n]/g : /[\t\r\n]/g;
    end.lastIndex = at;
    const stop = end.exec(text)?.index ?? text.length;
    const rest = text.slice(at, stop).trimEnd();
    if (rest !== "") cell = (cell ?? "") + rest;
    row.push(cell);
    at = stop + 1;
    if (text[stop] === comma) { if (at === text.length) row.push(null); continue; }
    if (text[stop] === "\r" && text[at] === "\n") at++;
    rows.push(row);
    row = [];
  }
  if (row.length > 0) rows.push(row);
  return rows;
}

/** name が null の行は、選んでいる要素に当てる */
interface Item {
  readonly name: string | null;
  readonly row: readonly Cell[];
  readonly parts: { readonly row: readonly Cell[]; readonly indexed: boolean }[];
  /** 中身の行だけが書かれていた。今ある中身に加える */
  readonly partsOnly?: boolean;
}
export interface CsvContent {
  readonly items: Readonly<Record<CsvTarget, readonly Item[]>>;
  /** 読み込まない行の種類と数 */
  readonly skipped: ReadonlyMap<string, number>;
}
const noItems = (): Record<CsvTarget, Item[]> => ({ materials: [], bones: [], rigidBodies: [], joints: [], morphs: [], displayFrames: [] });
/** このエディタが編集しないもの。形（頂点と面）は扱わない */
const unsupported: Record<string, string> = { Vertex: "頂点", Face: "面", ModelInfo: "モデル情報", Header: "ヘッダー", SoftBody: "ソフトボディ" };

const kindNames = new Map([...Object.keys(headings), ...Object.keys(unsupported)].map((k) => [k.toLowerCase(), k]));

/** PMX Editor の CSV でなければ null。 */
export function parseCsv(text: string): CsvContent | null {
  const items = noItems();
  const skipped = new Map<string, number>();
  let found = false;
  for (const row of split(text.replace(/^\uFEFF/, ""))) {
    const [, modern, word] = /^(pmx)?(\w*)$/i.exec(row[0] ?? "") ?? [], kind = kindNames.get(word?.toLowerCase() ?? ""), name = row[1] ?? null;
    if (!kind) continue;
    found = true;
    if (kind in unsupported) { skipped.set(unsupported[kind], (skipped.get(unsupported[kind]) ?? 0) + 1); continue; }
    if (kind in kinds) { items[kinds[kind]].push({ name, row, parts: [] }); continue; }
    const owner = partOf(kind)!;
    let parent = items[owner].findLast((x) => x.name === name);
    if (!parent) {
      const type = Object.entries(partTypes).find(([, k]) => k === kind)?.[0] ?? null;
      items[owner].push(parent = { name, row: [null, name, null, null, type], parts: [], partsOnly: true });
    }
    parent.parts.push({ row, indexed: modern !== undefined });
  }
  return found ? { items, skipped } : null;
}

/** 1つ目の要素から選んだ項目だけを取り出し、選んでいる要素に当てる値にする。その項目の値がなければ null。 */
export function pickCsv(content: CsvContent, target: CsvTarget, fields: readonly string[]): CsvContent | null {
  const [item] = content.items[target], keep = columnsOf(target).map((c) => fields.some((f) => covers(f, c)));
  const row = item?.row.map((cell, i) => (i > 0 && keep[i - 1] ? cell : null)), parts = fields.includes(partField[target] ?? "") ? item?.parts ?? [] : [];
  if (!row || (parts.length === 0 && row.every((cell) => cell === null))) return null;
  return { items: { ...noItems(), [target]: [{ name: null, row, parts }] }, skipped: new Map() };
}

export interface CsvPlan {
  readonly commands: readonly Command[];
  /** 加わる要素の番号 */
  readonly added: Readonly<Partial<Record<CsvTarget, readonly number[]>>>;
  /** 値が変わる要素の番号 */
  readonly updated: Readonly<Partial<Record<CsvTarget, readonly number[]>>>;
  /** 書き換える相手になった要素の番号。値がすでに同じものも含む */
  readonly matched: Readonly<Partial<Record<CsvTarget, readonly number[]>>>;
  /** 利用者に知らせること */
  readonly notes: readonly string[];
}

/**
 * CSV の内容をモデルに入れるコマンドを作る。
 * merge は PMX Editor と同じ入れ方。同じ名前の要素があれば値を書き換え、なければ末尾に加える。名前が空欄の行は、選んでいる要素（chosen）に当てる。
 * add は、同じ名前があっても、すべて新しく加える。
 */
export function planCsv(model: PmxModel, content: CsvContent, mode: "merge" | "add", chosen: { readonly target: Collection; readonly indices: readonly number[] } | null = null): CsvPlan {
  const notes: Problems = new Set(), ambiguous = new Set<string>(), unknown = new Set<string>();
  for (const [label, n] of content.skipped) notes.add(`${label}の${n}行は読み込みません`);

  // 加えるものと書き換えるものに分ける。同じ名前が複数あれば、出てきた順に対応させる
  const fresh = {} as Record<CsvTarget, Item[]>, existing = {} as Record<CsvTarget, [number, Item][]>;
  for (const target of targets) {
    const items = content.items[target], unnamed = items.filter((x) => x.name === null);
    fresh[target] = [];
    existing[target] = [];
    if (mode === "add") { fresh[target].push(...items); continue; }
    if (unnamed.length > 0) {
      const to = chosen?.target === target ? chosen.indices : [], label = collectionLabels[target];
      if (to.length === 0) notes.add(`名前のない${label}の値は、貼り付ける${label}を選んでから貼り付けてください`);
      else if (unnamed.length > 1 && unnamed.length !== to.length) notes.add(`コピーした${label}は${unnamed.length}個、選んでいるのは${to.length}個です。上から順に${Math.min(unnamed.length, to.length)}個だけ貼り付けました`);
      // 1つだけなら、選んだものすべてに同じ値を入れる
      to.forEach((i, k) => { const item = unnamed.length === 1 ? unnamed[0] : unnamed[k]; if (item) existing[target].push([i, item]); });
    }
    const byName = new Map<string, number[]>();
    model[target].forEach((x, i) => { const list = byName.get(x.name); if (list) list.push(i); else byName.set(x.name, [i]); });
    for (const item of items) {
      if (item.name === null) continue;
      const i = byName.get(item.name)?.shift();
      if (i !== undefined) existing[target].push([i, item]);
      else if (item.partsOnly && target === "bones") notes.add(`IKのリンクを入れるボーン「${item.name}」がありません`);
      else fresh[target].push(item);
    }
  }

  // 名前から番号を引く。加えるものは末尾に並ぶ
  const lookup = new Map<CsvTarget, Map<string, { old: number; count: number; added: number }>>();
  const find = (to: CsvTarget, name: string): number => {
    if (name === "") return -1;
    if (!lookup.has(to)) {
      const map = new Map<string, { old: number; count: number; added: number }>();
      const entry = (n: string) => map.get(n) ?? map.set(n, { old: -1, count: 0, added: -1 }).get(n)!;
      model[to].forEach((x, i) => { const e = entry(x.name); if (e.count++ === 0) e.old = i; });
      fresh[to].forEach((x, i) => { if (x.name === null) return; const e = entry(x.name); if (e.added < 0) e.added = model[to].length + i; });
      lookup.set(to, map);
    }
    const e = lookup.get(to)!.get(name);
    if (!e) { unknown.add(name); return -1; }
    if (e.added >= 0 && (mode === "add" || e.old < 0)) return e.added;
    if (e.count > 1) ambiguous.add(name);
    return e.old;
  };

  // テクスチャは名前（パス）で書かれている。一覧になければ加える
  const paths = new Map(model.textures.map((path, i) => [pathKey(path), i] as const)), newPaths: string[] = [];
  const texture = (path: string): number => {
    if (path === "") return -1;
    const key = pathKey(path);
    if (!paths.has(key)) paths.set(key, model.textures.length + newPaths.push(path) - 1);
    return paths.get(key)!;
  };

  const context: Context = { cells: (row) => new Cells(row, notes), find, texture, vertexCount: model.vertices.count, notes };
  const inserts: Command[] = [], updates: Command[] = [];
  const added: Partial<Record<CsvTarget, number[]>> = {}, updated: Partial<Record<CsvTarget, number[]>> = {}, matched: Partial<Record<CsvTarget, number[]>> = {};
  for (const target of targets) {
    if (fresh[target].length > 0) {
      inserts.push({ op: "insert", target, items: fresh[target].map((item) => fit(target, readItem(target, item, null, context), itemDefaults[target as "bones"] as object ?? {}, notes)) });
      added[target] = fresh[target].map((_, i) => model[target].length + i);
    }
    for (const [i, item] of existing[target]) {
      (matched[target] ??= []).push(i);
      const before = model[target][i] as unknown as Record<string, unknown>;
      const changes: Change[] = Object.entries(fit(target, readItem(target, item, before, context), before, notes)).filter(([path]) => path !== "type" || target !== "morphs").map(([path, value]) => ({ path, value }));
      if (changes.length === 0) continue;
      updates.push({ op: "update", target, where: { indices: [i] }, changes: changes.sort((a, b) => Number(b.path === "flags") - Number(a.path === "flags")) });
      (updated[target] ??= []).push(i);
    }
  }
  if (newPaths.length > 0) inserts.unshift({ op: "insert", target: "textures", items: newPaths });
  if (unknown.size > 0) notes.add(`名前が見つからない参照を「なし」にしました: ${listNames(unknown)}`);
  if (ambiguous.size > 0) notes.add(`同じ名前が複数あるため、先頭のものにつなぎました: ${listNames(ambiguous)}`);
  return { commands: [...inserts, ...updates], added, updated, matched, notes: [...notes] };
}

const pathKey = (path: string) => path.replaceAll("\\", "/").normalize("NFC").toLowerCase();
const listNames = (names: ReadonlySet<string>) => `${[...names].slice(0, 3).map((n) => `「${n}」`).join("")}${names.size > 3 ? `など${names.size}個` : ""}`;

/** PMX Editor の CSV は7桁に丸めてあるので、丸めの分の違いは変更とみなさず、元の細かい値を残す。 */
function near(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") return a === b || Math.abs(a - b) <= Math.max(1e-7, 1e-6 * Math.max(Math.abs(a), Math.abs(b)));
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return a === b;
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>, keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => near(x[k], y[k]));
}

/** 変わる項目だけを残し、PMXに入れられない値は、入れられる範囲に収める。1つのために全体を断らない。 */
function fit(target: CsvTarget, values: Record<string, unknown>, before: object, notes: Problems): Record<string, unknown> {
  const now = before as Record<string, unknown>;
  return Object.fromEntries(Object.entries(values).flatMap(([path, value]) => {
    if (value === undefined || near(now[path], value)) return [];
    const field = itemFields[target][path], min = field && "min" in field ? field.min ?? -Infinity : -Infinity, max = field && "max" in field ? field.max ?? Infinity : Infinity;
    const fitted = field?.kind === "enum" ? (field.options.some(([v]) => v === value) ? value : undefined)
      : typeof value === "number" ? Math.min(max, Math.max(min, value)) : field?.kind === "vec" ? (value as number[]).map((v) => Math.min(max, Math.max(min, v))) : value;
    if (!near(fitted, value)) notes.add(`${collectionLabels[target]}の「${field?.label ?? path}」に、使えない値があったため直しました`);
    return fitted === undefined ? [] : [[path, fitted]];
  }));
}

interface Context {
  cells: (row: readonly Cell[]) => Cells;
  find: (to: CsvTarget, name: string) => number;
  texture: (path: string) => number;
  vertexCount: number;
  notes: Problems;
}
const zero: Vec3 = [0, 0, 0], zero4: Vec4 = [0, 0, 0, 0];

/** 1つの要素の行を読む。before は、書き換える前の要素。空欄と、中身の行がない中身は、前の値か初期値になる。 */
function readItem(target: CsvTarget, { row, parts, partsOnly }: Item, before: unknown, { cells, find, texture, vertexCount, notes }: Context): Record<string, unknown> {
  const c = cells(row);
  const ref = (to: CsvTarget, now: number) => { const name = c.text(); return name === null ? now : find(to, name); };
  const path = (now: number) => { const text = c.text(); return text === null ? now : texture(text); };
  const flagsOf = (now: number) => {
    let flags = now;
    const put = (bit: number, on: boolean) => { flags = on ? flags | bit : flags & ~bit; };
    return { read: (...bits: number[]) => { for (const bit of bits) put(bit, c.flag((now & bit) !== 0)); }, put, get value() { return flags; } };
  };
  switch (target) {
    case "materials": {
      const b = (before ?? itemDefaults.materials) as PmxMaterial, name = c.text(b.name), nameEn = c.text(b.nameEn), flags = flagsOf(b.flags);
      const diffuse = c.list(b.diffuse), specular = c.list(b.specular), specularPower = c.num(b.specularPower), ambient = c.list(b.ambient);
      flags.read(1, 2, 4, 8, 0x20);
      const draw = c.int(b.flags & 0x80 ? 2 : b.flags & 0x40 ? 1 : 0);
      flags.put(0x40, draw === 1);
      flags.put(0x80, draw === 2);
      flags.read(0x10);
      const edgeSize = c.num(b.edgeSize), edgeColor = c.list(b.edgeColor), main = path(b.texture), sphereTexture = path(b.sphereTexture), sphereMode = c.int(b.sphereMode), toon = c.text(), memo = c.text();
      const shared = toon === null ? null : /^toon(0[1-9]|10)\.bmp$/i.exec(toon);
      return {
        name, nameEn, diffuse, specular, specularPower, ambient, flags: flags.value, edgeSize, edgeColor, texture: main, sphereTexture, sphereMode,
        sharedToon: toon === null ? b.sharedToon : shared !== null, toon: toon === null ? b.toon : shared ? Number(shared[1]) - 1 : texture(toon), memo: memo?.replaceAll("\\r\\n", "\r\n") ?? b.memo,
      } satisfies Partial<PmxMaterial>;
    }
    case "bones": {
      const b = (before ?? itemDefaults.bones) as PmxBone, name = c.text(b.name), nameEn = c.text(b.nameEn), flags = flagsOf(b.flags);
      const layer = c.int(b.layer);
      flags.read(BoneFlag.AfterPhysics);
      const position = c.list(b.position);
      flags.read(BoneFlag.Rotatable, BoneFlag.Movable);
      const ik = c.flag(b.ik !== null);
      flags.read(BoneFlag.Visible, BoneFlag.Operable);
      const parent = ref("bones", b.parent), toBone = c.flag(b.tailBone !== null), tail = ref("bones", b.tailBone ?? -1), offset = c.list(b.tailOffset ?? zero);
      flags.read(BoneFlag.LocalInherit, BoneFlag.InheritRotation, BoneFlag.InheritTranslation);
      const inherits = (flags.value & (BoneFlag.InheritRotation | BoneFlag.InheritTranslation)) !== 0, inherit = { ratio: c.num(b.inherit?.ratio ?? 1), parent: ref("bones", b.inherit?.parent ?? -1) };
      const fixed = c.flag(b.fixedAxis !== null), axis = c.list(b.fixedAxis ?? zero), local = c.flag(b.localAxis !== null), localAxis = { x: c.list<Vec3>(b.localAxis?.x ?? [1, 0, 0]), z: c.list<Vec3>(b.localAxis?.z ?? [0, 0, 1]) };
      const external = c.flag(b.externalParentKey !== null), key = c.int(b.externalParentKey ?? 0);
      const goal = { target: ref("bones", b.ik?.target ?? -1), loopCount: Math.max(0, c.int(b.ik?.loopCount ?? 0)), limitAngle: c.angle(b.ik?.limitAngle ?? 1) };
      const links = parts.map((part) => {
        const l = cells(part.row).skip(), bone = find("bones", l.text() ?? ""), limited = l.flag(), v = [...l.angles(zero), ...l.angles(zero)];
        return { bone, limit: limited ? { min: [v[0], v[2], v[4]] as const, max: [v[1], v[3], v[5]] as const } : null };
      });
      flags.put(BoneFlag.TailIsBone, toBone);
      flags.put(BoneFlag.Ik, ik);
      flags.put(BoneFlag.FixedAxis, fixed);
      flags.put(BoneFlag.LocalAxis, local);
      flags.put(BoneFlag.ExternalParent, external);
      return {
        name, nameEn, layer, position, parent, flags: flags.value, tailBone: toBone ? tail : null, tailOffset: toBone ? null : offset,
        inherit: inherits ? inherit : null, fixedAxis: fixed ? axis : null, localAxis: local ? localAxis : null, externalParentKey: external ? key : null,
        ik: ik ? { ...goal, links: partsOnly || links.length === 0 ? [...b.ik?.links ?? [], ...links] : links } : null,
      } satisfies Partial<PmxBone>;
    }
    case "rigidBodies": {
      const b = (before ?? itemDefaults.rigidBodies) as PmxRigidBody, name = c.text(b.name), nameEn = c.text(b.nameEn), bone = ref("bones", b.bone), mode = c.int(b.mode), group = c.int(b.group) & 15;
      const apart = c.text()?.split(/\s+/).map(Number).filter((g) => g >= 1 && g <= 16);
      return {
        name, nameEn, bone, mode, group, collisionMask: apart ? apart.reduce((mask, g) => mask & ~(1 << (g - 1)), 0xffff) : b.collisionMask, shape: c.int(b.shape), size: c.list(b.size), position: c.list(b.position), rotation: c.angles(b.rotation),
        mass: c.num(b.mass), linearDamping: c.num(b.linearDamping), angularDamping: c.num(b.angularDamping), restitution: c.num(b.restitution), friction: c.num(b.friction),
      } satisfies Partial<PmxRigidBody>;
    }
    case "joints": {
      const b = (before ?? itemDefaults.joints) as PmxJoint;
      return {
        name: c.text(b.name), nameEn: c.text(b.nameEn), bodyA: ref("rigidBodies", b.bodyA), bodyB: ref("rigidBodies", b.bodyB), type: c.int(b.type), position: c.list(b.position), rotation: c.angles(b.rotation),
        linearMin: c.list(b.linearMin), linearMax: c.list(b.linearMax), angularMin: c.angles(b.angularMin), angularMax: c.angles(b.angularMax), linearSpring: c.list(b.linearSpring), angularSpring: c.list(b.angularSpring),
      } satisfies Partial<PmxJoint>;
    }
    case "morphs": {
      const b = before as PmxMorph | null, name = c.text(b?.name ?? "新規モーフ"), nameEn = c.text(b?.nameEn ?? ""), panel = c.int(b?.panel ?? 4), written = c.int(b?.type ?? 1);
      // UVモーフの中身の行からは、どのUVのものかまでは分からない
      const type = partsOnly && b && offsetKind(b.type) === offsetKind(written) ? b.type : written;
      if (b && b.type !== type) { notes.add(`「${name}」は、モーフの種類が違うため書き換えませんでした`); return {}; }
      const offsets = parts.length > 0 || !b ? readOffsets(type, parts, { cells, find, vertexCount, notes }) : undefined;
      return { name, nameEn, panel, type, offsets: partsOnly && b ? joined(b.offsets, offsets) : offsets };
    }
    case "displayFrames": {
      const b = (before ?? itemDefaults.displayFrames) as PmxDisplayFrame, name = c.text(b.name), nameEn = c.text(b.nameEn);
      const items = parts.flatMap((part) => {
        const l = cells(part.row).skip(), kind = l.int() === 0 ? "bone" as const : "morph" as const, index = find(kind === "bone" ? "bones" : "morphs", l.text() ?? "");
        return index < 0 ? [] : [{ kind, index }];
      });
      return { name, nameEn, items: partsOnly ? [...b.items, ...items] : parts.length > 0 ? items : b.items };
    }
  }
}

/** モーフの中身をつなげる。頂点とUVのものは、番号と値の2つの並びでできている */
function joined(a: unknown, b: unknown): unknown {
  if (Array.isArray(a)) return [...a, ...b as unknown[]];
  const [x, y] = [a, b] as { indices: Int32Array; values: Float32Array }[];
  return { indices: Int32Array.of(...x.indices, ...y.indices), values: Float32Array.of(...x.values, ...y.values) };
}

function readOffsets(type: number, parts: Item["parts"], { cells, find, vertexCount, notes }: Omit<Context, "texture">): unknown {
  const rows = parts.map(({ row, indexed }) => cells(row).skip(indexed ? 2 : 1));
  /** 相手が見つからない行は、参照先がないと意味を持たないので除く */
  const known = <T,>(to: CsvTarget, read: (index: number, c: Cells) => T): T[] => rows.flatMap((c) => { const i = find(to, c.text() ?? ""); return i < 0 ? [] : [read(i, c)]; });
  switch (type) {
    case 0: case 9: return known("morphs", (morph, c) => ({ morph, weight: c.num() }));
    case 2: return known("bones", (bone, c) => ({ bone, translation: c.list(zero), rotation: anglesToQuaternion(c.angles(zero)) }));
    case 8: return rows.flatMap((c) => {
      const name = c.text() ?? "", material = find("materials", name);
      // 材質名が空なら、すべての材質に効く
      if (material < 0 && name !== "") return [];
      return [{
        material, operation: c.int(), diffuse: c.list(zero4), specular: c.list(zero), specularPower: c.num(), ambient: c.list(zero),
        edgeSize: c.num(), edgeColor: c.list(zero4), textureTint: c.list(zero4), sphereTint: c.list(zero4), toonTint: c.list(zero4),
      }];
    });
    case 10: return known("rigidBodies", (rigidBody, c) => ({ rigidBody, local: c.flag(), velocity: c.list(zero), torque: c.list(zero) }));
    default: {
      const indices: number[] = [], values: number[] = [];
      for (const c of rows) {
        const v = c.int(), offset = type === 1 ? c.list(zero) : c.list(zero4);
        if (v < 0 || v >= vertexCount) { notes.add("このモデルにない頂点の行は除きました"); continue; }
        indices.push(v);
        values.push(...offset);
      }
      return { indices: Int32Array.from(indices), values: Float32Array.from(values) };
    }
  }
}
