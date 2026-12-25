/** 標準ボーンと準標準ボーンの知識。名前、つながり、入れる表示枠。 */
import type { PmxModel, Vec3 } from "../model.ts";

interface Known { readonly parents: readonly string[]; readonly frame: string; readonly standard: boolean }
const table = new Map<string, Known>();
/** parents は、親として正しいもの。手前ほど、あれば優先する */
const add = (name: string, parents: string, frame: string, standard = true) => table.set(name, { parents: parents === "" ? [] : parents.split(" "), frame, standard });

add("操作中心", "", "センター", false);
add("全ての親", "", "センター", false);
add("センター", "全ての親", "センター");
add("グルーブ", "センター", "センター", false);
add("腰", "グルーブ センター", "体(上)", false);
add("上半身", "腰 グルーブ センター", "体(上)");
add("上半身2", "上半身", "体(上)", false);
add("首", "上半身2 上半身", "体(上)");
add("頭", "首", "体(上)");
add("両目", "頭", "体(上)");
add("下半身", "腰 グルーブ センター", "体(下)");
export const sides = ["左", "右"] as const;
for (const s of sides) {
  add(`${s}目`, "頭", "体(上)");
  add(`${s}肩P`, "上半身2 上半身", "腕", false);
  add(`${s}肩`, `${s}肩P 上半身2 上半身`, "腕");
  add(`${s}肩C`, `${s}肩`, "腕", false);
  add(`${s}腕`, `${s}肩C ${s}肩`, "腕");
  add(`${s}腕捩`, `${s}腕`, "腕", false);
  add(`${s}ひじ`, `${s}腕捩 ${s}腕`, "腕");
  add(`${s}手捩`, `${s}ひじ`, "腕", false);
  add(`${s}手首`, `${s}手捩 ${s}ひじ`, "腕");
  add(`${s}ダミー`, `${s}手首`, "腕", false);
  add(`${s}親指０`, `${s}手首`, "指", false);
  add(`${s}親指１`, `${s}親指０ ${s}手首`, "指");
  add(`${s}親指２`, `${s}親指１`, "指");
  for (const finger of ["人指", "中指", "薬指", "小指"]) {
    add(`${s}${finger}１`, `${s}手首`, "指");
    add(`${s}${finger}２`, `${s}${finger}１`, "指");
    add(`${s}${finger}３`, `${s}${finger}２`, "指");
  }
  add(`腰キャンセル${s}`, "下半身", "足", false);
  add(`${s}足`, `腰キャンセル${s} 下半身`, "足");
  add(`${s}ひざ`, `${s}足`, "足");
  add(`${s}足首`, `${s}ひざ`, "足");
  add(`${s}足IK親`, "全ての親", "足", false);
  add(`${s}足ＩＫ`, `${s}足IK親 全ての親 センター グルーブ`, "足");
  add(`${s}つま先ＩＫ`, `${s}足ＩＫ`, "足");
  add(`${s}足D`, `腰キャンセル${s} 下半身`, "足", false);
  add(`${s}ひざD`, `${s}足D`, "足", false);
  add(`${s}足首D`, `${s}ひざD`, "足", false);
  add(`${s}足先EX`, `${s}足首D`, "足", false);
}
export const knownBones: ReadonlyMap<string, Known> = table;

const aliases: readonly (readonly [RegExp, string])[] = [[/膝/g, "ひざ"], [/[肘肱]/g, "ひじ"], [/人差し?指|人さし指/g, "人指"], [/全ての親|全親|すべての親/g, "全ての親"], [/捩れ|捻り|捩り|捻/g, "捩"], [/爪先/g, "つま先"]];
/** 書き方の違いを除いた名前。全角と半角、かなと漢字、左右の付け方をそろえる */
function plain(name: string): string {
  let text = name.normalize("NFKC").replace(/\s/g, "");
  const side = /^(.+?)[._-]?([LR])$/i.exec(text);
  if (side && /[ぁ-んァ-ヶ一-龠]/.test(side[1]) && !/^[左右]/.test(side[1])) text = (side[2].toUpperCase() === "L" ? "左" : "右") + side[1];
  for (const [from, to] of aliases) text = text.replace(from, to);
  return text.toUpperCase();
}
const byPlain = new Map([...table.keys()].map((name) => [plain(name), name]));
/** 書き方がずれていても分かる、標準・準標準ボーンの正しい名前。どれでもなければ null */
export const standardName = (name: string): string | null => (table.has(name) ? name : byPlain.get(plain(name)) ?? null);

/** 正しい名前から番号を引く表。同じものが複数あれば、名前が正確なもの、先にあるものの順 */
export function boneMap({ bones }: PmxModel): Map<string, number> {
  const found = new Map<string, number>();
  bones.forEach(({ name }, i) => { if (table.has(name) && !found.has(name)) found.set(name, i); });
  bones.forEach(({ name }, i) => { const known = standardName(name); if (known !== null && !found.has(known)) found.set(known, i); });
  return found;
}

/** bone が、top 自身か、その子孫なら true */
export function isUnder({ bones }: PmxModel, bone: number, top: number): boolean {
  for (let i = bone, guard = 0; i >= 0 && i < bones.length && guard <= bones.length; i = bones[i].parent, guard++) if (i === top) return true;
  return false;
}

export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a: Vec3): number => Math.hypot(...a);
/** 長さ1の向き。長さがなければ null */
export const unit = (a: Vec3): Vec3 | null => { const n = length(a); return n > 1e-6 ? [a[0] / n, a[1] / n, a[2] / n] : null; };
export const clamp = (v: number, min = 0, max = 1): number => Math.min(max, Math.max(min, v));
/** a から b への線の上で、p がどこにあるか。a が0、b が1 */
export function along(p: Vec3, a: Vec3, b: Vec3): number { const d = sub(b, a); return dot(sub(p, a), d) / Math.max(dot(d, d), 1e-12); }
