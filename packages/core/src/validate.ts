import { BoneFlag } from "./model.ts";
import type { PmxModel } from "./model.ts";
import type { Collection } from "./schema.ts";
import { collections, getCollection, itemFields, itemName } from "./schema.ts";
import { sjisSize } from "./sjis.ts";

/** 問題の重さ。軽い順。お知らせは、正しく動くが知っておくとよいこと */
export const severities = ["info", "warning", "error"] as const;
export type Severity = (typeof severities)[number];
export const severityLabels: Readonly<Record<Severity, string>> = { info: "お知らせ", warning: "警告", error: "エラー" };
/** 重い順に並べる比較 */
export const bySeverity = (a: { readonly severity: Severity }, b: { readonly severity: Severity }): number => severities.indexOf(b.severity) - severities.indexOf(a.severity);
export const isAtLeast = (severity: Severity, level: Severity): boolean => severities.indexOf(severity) >= severities.indexOf(level);
export const countOf = (found: readonly { readonly severity: Severity }[], severity: Severity): number => found.filter((x) => x.severity === severity).length;

export interface Issue {
  readonly severity: Severity;
  readonly target: Collection | "geometry";
  readonly index: number;
  readonly message: string;
}

export function validateModel(m: PmxModel): Issue[] {
  const issues: Issue[] = [];
  const add = (severity: Issue["severity"], target: Issue["target"], index: number, message: string) =>
    issues.push({ severity, target, index, message });
  const bad = (i: number, n: number, min = -1) => i < min || i >= n;

  if (m.indices.length % 3 !== 0) add("error", "geometry", -1, "面の頂点番号の数が3の倍数ではありません");
  if (m.indices.some((i) => i >= m.vertices.count)) add("error", "geometry", -1, "存在しない頂点を使う面があります");
  if (m.vertices.boneIndices.some((i) => bad(i, m.bones.length))) add("error", "geometry", -1, "存在しないボーンのウェイトがあります");
  if (m.vertices.positions.some((x) => !Number.isFinite(x))) add("error", "geometry", -1, "位置が数値でない頂点があります");
  const covered = m.materials.reduce((n, x) => n + x.indexCount, 0);
  if (covered !== m.indices.length) add("error", "geometry", -1, `材質の面数の合計が合いません（材質 ${covered / 3}、全体 ${m.indices.length / 3}）`);

  for (const target of collections) {
    if (target === "textures") continue;
    const seen = new Map<string, number>();
    getCollection(m, target).forEach((item, i) => {
      for (const [key, field] of Object.entries(itemFields[target])) {
        const value = (item as unknown as Record<string, unknown>)[key];
        if (field.kind === "ref" && bad(value as number, getCollection(m, field.to).length)) {
          add("error", target, i, `${field.label}が存在しない番号 ${value} を指しています`);
        }
        const numbers = typeof value === "number" ? [value] : Array.isArray(value) && typeof value[0] === "number" ? value : [];
        if (numbers.some((x) => !Number.isFinite(x))) add("error", target, i, `${field.label}が数値ではありません`);
      }
      if (target === "bones" || target === "morphs") {
        const name = itemName(target, item), first = seen.get(name);
        if (first !== undefined) add("warning", target, i, `${first} 番と同じ名前です。モーションでは片方しか動きません`);
        else seen.set(name, i);
      }
    });
  }

  m.materials.forEach((x, i) => {
    if (x.indexCount === 0) add("info", "materials", i, "面がありません");
    if (x.indexCount < 0 || x.indexCount % 3 !== 0) add("error", "materials", i, `面の頂点数 ${x.indexCount} が3の倍数ではないため、後ろの材質の面もずれます`);
    if (x.sharedToon ? bad(x.toon, 10, 0) : bad(x.toon, m.textures.length)) add("error", "materials", i, `トゥーンの番号 ${x.toon} が不正です`);
  });
  const used = new Set(m.materials.flatMap((x) => [x.texture, x.sphereTexture, ...(x.sharedToon ? [] : [x.toon])]));
  m.textures.forEach((_, i) => { if (!used.has(i)) add("info", "textures", i, "どの材質も使っていません"); });
  m.bones.forEach((b, i) => {
    if (b.ik) {
      const links = b.ik.links.map((l) => l.bone), name = (bone: number) => `「${m.bones[bone]?.name ?? bone}」`;
      if (bad(b.ik.target, m.bones.length, 0)) add("error", "bones", i, "IKターゲットがありません");
      if (links.some((bone) => bad(bone, m.bones.length, 0))) add("error", "bones", i, "IKリンクに存在しないボーンがあります");
      const seen = new Set<number>(), twice = links.find((bone) => seen.has(bone) || !seen.add(bone)), own = links.find((bone) => bone === i || bone === b.ik!.target);
      const reversed = b.ik.links.find(({ limit }) => limit?.min.some((v, k) => v > limit.max[k]));
      if (twice !== undefined) add("warning", "bones", i, `IKリンクに${name(twice)}が2回あるため、正しく曲がりません`);
      if (own !== undefined) add("warning", "bones", i, `IKリンクに、IKボーンかIKターゲットの${name(own)}自身が入っているため、正しく曲がりません`);
      if (reversed) add("warning", "bones", i, `IKリンク${name(reversed.bone)}の角度制限は、下限が上限より大きいため、正しく曲がらないことがあります`);
      if (links.length > 0 && b.ik.loopCount <= 0) add("warning", "bones", i, "ループ回数が0のため、IKが働きません");
    }
    if (b.inherit && bad(b.inherit.parent, m.bones.length)) add("error", "bones", i, "付与親が存在しません");
  });
  for (const i of looping(m.bones.map((b) => [b.parent]))) add("error", "bones", i, "親をたどると循環しています");
  for (const i of looping(m.morphs.map((x) => (x.type === 0 ? x.offsets.map((o) => o.morph) : [])))) add("error", "morphs", i, "グループモーフが循環しています");
  checkFrames(m, add);
  checkMotionNames(m, add);
  m.rigidBodies.forEach((x, i) => {
    if (x.mode !== 0 && x.mass <= 0) add("warning", "rigidBodies", i, "物理演算の剛体なのに質量が0です");
    if (x.mode === 0 && x.bone < 0) add("info", "rigidBodies", i, "関連ボーンがないため、その場から動きません");
  });
  m.joints.forEach((x, i) => {
    if (x.bodyA < 0 || x.bodyB < 0) add("warning", "joints", i, "つなぐ剛体が指定されていないため、働きません");
    else if (x.bodyA === x.bodyB) add("info", "joints", i, "同じ剛体同士をつないでいるため、働きません");
  });
  return issues;
}

/** next をたどると循環するもの。行き止まりに着くものから順に除いて、残ったもの。 */
function looping(next: readonly (readonly number[])[]): number[] {
  const back = next.map((): number[] => []), left = next.map(() => 0);
  next.forEach((to, i) => { for (const j of to) if (back[j]) { back[j].push(i); left[i]++; } });
  const done = [...left.keys()].filter((i) => left[i] === 0);
  for (const i of done) for (const j of back[i]) if (--left[j] === 0) done.push(j);
  return [...left.keys()].filter((i) => left[i] > 0);
}

type Add = (severity: Severity, target: Issue["target"], index: number, message: string) => void;
/** 人が動かすボーン。モーションに残るのも、表示枠に要るのもこれだけ */
const operated = (flags: number): boolean => (flags & BoneFlag.Operable) !== 0 && (flags & BoneFlag.Visible) !== 0;

const several = (names: readonly string[]): string => `「${names[0]}」${names.length > 1 ? `など${names.length}個` : ""}`;

function checkFrames(m: PmxModel, add: Add): void {
  ["Root", "表情"].forEach((name, i) => {
    const frame = m.displayFrames[i];
    if (!frame) add("warning", "geometry", -1, `表示枠に、初めからある「${name}」がありません。MMDで正しく表示されないことがあります`);
    else if (frame.name !== name || !frame.special) add("warning", "displayFrames", i, `${i + 1}番目の表示枠が、特殊枠の「${name}」ではありません。MMDで正しく表示されないことがあります`);
  });
  const listed = { bone: new Set<number>(), morph: new Set<number>() };
  m.displayFrames.forEach((frame, i) => {
    const again: string[] = [];
    for (const { kind, index } of frame.items) {
      const item = (kind === "bone" ? m.bones : m.morphs)[index];
      if (!item) add("error", "displayFrames", i, `存在しない${kind === "bone" ? "ボーン" : "モーフ"} ${index} が入っています`);
      else if (listed[kind].has(index)) again.push(item.name);
      listed[kind].add(index);
    }
    if (again.length > 0) add("warning", "displayFrames", i, `${several(again)}が、表示枠に2回以上入っています`);
  });
  // わざと入れない、グループモーフの部品は数えない。多いモデルでは数十個になるので、1つにまとめる
  const parts = new Set(m.morphs.flatMap((x) => (x.type === 0 ? x.offsets.map((o) => o.morph) : [])));
  const absent = (target: "bones" | "morphs", found: readonly number[]) => {
    if (found.length > 0) add("info", target, found[0], `${several(found.map((i) => m[target][i].name))}が、どの表示枠にも入っていないため、MMDの操作の一覧に出ません`);
  };
  absent("bones", [...m.bones.keys()].filter((i) => operated(m.bones[i].flags) && !listed.bone.has(i)));
  absent("morphs", [...m.morphs.keys()].filter((i) => m.morphs[i].panel !== 0 && !listed.morph.has(i) && !parts.has(i)));
}

/** モーション（VMD）は、ボーンとモーフを15バイトまでの Shift_JIS の名前で指す。 */
function checkMotionNames(m: PmxModel, add: Add): void {
  const check = (target: "bones" | "morphs", i: number, name: string) => {
    const sizes = [...name].map(sjisSize), unknown = sizes.indexOf(0);
    if (unknown >= 0) add("warning", target, i, `名前の「${[...name][unknown]}」がモーションの文字コード（Shift_JIS）にないため、モーションで動きません`);
    else if (sizes.reduce((n, x) => n + x, 0) > 15) add("info", target, i, "名前が15バイト（全角7文字）より長いため、モーションには途中までしか残らず、動かないことがあります");
  };
  m.bones.forEach((b, i) => { if (operated(b.flags)) check("bones", i, b.name); });
  m.morphs.forEach((x, i) => check("morphs", i, x.name));
}
