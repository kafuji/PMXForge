/**
 * モデルの隣に置くメタ情報ファイル（<モデル>.pmx.rvr.json）。書式は RevivR の Docs/model_meta_file.md。
 *
 * 編集するのは材質タイプ（materials[].surface）だけ。ほかの項目は、意味を知らなくてもそのまま残す。
 * ただし、材質を指す名前と番号は、改名や並べ替えで別の材質を指さないように付け替える。
 */
import { origin } from "./model.ts";
import type { PmxMaterial, PmxModel } from "./model.ts";
import { followItems } from "./references.ts";

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose => typeof v === "object" && v !== null && !Array.isArray(v);

export const metaPath = (modelPath: string): string => `${modelPath}.rvr.json`;

export class MetaError extends Error {
  override name = "MetaError";
}

function parse(text: string): Loose {
  let root: unknown;
  try { root = JSON.parse(text.replace(/^\uFEFF/, "")); } catch (e) { throw new MetaError(`JSONとして読めません（${(e as Error).message}）`); }
  if (!isObject(root)) throw new MetaError("JSONの最上位がオブジェクトではありません");
  if (root.materials !== undefined && !Array.isArray(root.materials)) throw new MetaError("materials が配列ではありません");
  return root;
}

/** 指している材質の番号。番号が名前より優先で、同じ名前がいくつもあれば最初のもの（RevivR と同じ）。なければ -1 */
function resolve(model: PmxModel, { name, index }: Loose): number {
  if (hasIndex({ index })) return (index as number) < model.materials.length ? index as number : -1;
  return typeof name === "string" && name !== "" ? model.materials.findIndex((x) => x.name === name) : -1;
}
const hasIndex = ({ index }: Loose) => Number.isInteger(index) && (index as number) >= 0;

/** 材質ごとの材質タイプ。同じ材質にいくつも書かれていれば、最後のもの */
function surfacesIn(root: Loose, model: PmxModel): string[] {
  const out = model.materials.map(() => "");
  for (const entry of (root.materials as unknown[] | undefined) ?? []) {
    if (!isObject(entry) || typeof entry.surface !== "string") continue;
    const at = resolve(model, entry);
    if (at >= 0) out[at] = entry.surface;
  }
  return out;
}

/** メタ情報の材質タイプを、モデルに載せる。読めなければ MetaError。 */
export function readMeta(model: PmxModel, text: string): PmxModel {
  const surfaces = surfacesIn(parse(text), model);
  if (surfaces.every((x, i) => x === model.materials[i].surface)) return model;
  return { ...model, materials: model.materials.map((x, i) => (x.surface === surfaces[i] ? x : { ...x, surface: surfaces[i] })) };
}

/** どの材質にも目印を付ける。モデルを開いたときと、写しを作ったときに通す。 */
export const markMaterials = (model: PmxModel): PmxModel =>
  (model.materials.every((x) => x[origin]) ? model : { ...model, materials: model.materials.map((x) => (x[origin] ? x : { ...x, [origin]: {} })) });

/** before の材質が、編集した after の何番になったか。なくなったものは -1 */
export function followMaterials(before: PmxModel, after: PmxModel): number[] {
  const mark = (x: PmxMaterial) => x[origin] ?? x, places = new Map<object, number>();
  after.materials.forEach((x, i) => { if (!places.has(mark(x))) places.set(mark(x), i); });
  return before.materials.map((x) => places.get(mark(x)) ?? -1);
}

/** 編集の控えに添える、PMXに入らないもの。saved はファイルにあるモデル */
export const noteMaterials = (saved: PmxModel, model: PmxModel): string =>
  JSON.stringify({ surfaces: model.materials.map((x) => x.surface), from: followMaterials(model, saved), names: saved.materials.map((x) => x.name) });
/** 控えたPMXに、材質タイプと、saved のどの材質かを戻す。note がないか合わなければ、番号と名前で探す。 */
export function recallMaterials(saved: PmxModel, model: PmxModel, note: string | null): PmxModel {
  const { surfaces, from, names } = (note === null ? {} : parse(note)) as { surfaces?: string[]; from?: number[]; names?: string[] };
  const kept = surfaces?.length === model.materials.length && from?.length === model.materials.length
    && names?.length === saved.materials.length && names.every((x, i) => x === saved.materials[i].name);
  const to = kept ? [] : saved.materials.map((_, i) => followItems(saved, model, "materials", [i])[0] ?? -1);
  return markMaterials({ ...model, materials: model.materials.map((x, i) => {
    const old = saved.materials[kept ? from[i] : to.indexOf(i)] as PmxMaterial | undefined;
    return { ...x, surface: kept ? surfaces[i] : old?.surface ?? "", [origin]: old?.[origin] };
  }) });
}

/** 何も指定していないメタ情報。モデルと合わなくなったファイルを置き換える */
export const blankMeta = `${JSON.stringify({ format: "revivr-model-meta", version: 2, materials: [] }, null, 2)}\n`;

/**
 * モデルに合わせて書き直したメタ情報。書くことがなければ、渡された text をそのまま返す。
 * text はファイルの中身（なければ null）、base はそれと対になるモデル、model はそこから編集したもの。
 * 材質タイプは、base から変えたものだけを書く。text に、ほかのアプリが書き足したものを消さないため。
 * 消した材質の情報は除く。名前で残すと、後で同じ名前にした別の材質に当たる。
 */
export function writeMeta(text: string | null, base: PmxModel, model: PmxModel): string | null {
  if (text === null && model.materials.every((x) => x.surface === "")) return null;
  const root = text === null ? { format: "revivr-model-meta", version: 2 } as Loose : parse(text), before = JSON.stringify(root);
  const { materials } = model, to = followMaterials(base, model), names = new Map<string, number>();
  for (const { name } of materials) names.set(name, (names.get(name) ?? 0) + 1);

  /** 材質の指し方を、今のモデルに合わせる。指していた材質がなくなっていれば null */
  const point = (ref: Loose): Loose | null => {
    const from = resolve(base, ref), now = to[from];
    if (from < 0) return ref;
    if (now < 0) return null;
    const { name } = base.materials[from], next = materials[now];
    if (hasIndex(ref)) return ref.index === now && (ref.name !== name || name === next.name) ? ref : { ...ref, index: now, ...(ref.name === name ? { name: next.name } : {}) };
    if (resolve(model, ref) === now) return ref;
    if (next.name !== "" && names.get(next.name) === 1) return { ...ref, name: next.name };
    const { name: _, index: __, ...rest } = ref;
    return { index: now, ...rest };
  };

  type Entry = { readonly value: unknown; readonly at: number };
  let entries: Entry[] = ((root.materials as unknown[] | undefined) ?? []).flatMap((value): Entry[] => {
    if (!isObject(value)) return [{ value, at: -1 }];
    const next = point(value);
    return next === null ? [] : [{ value: next, at: resolve(model, next) }];
  });
  const written = surfacesIn({ materials: entries.map((x) => x.value) }, model), wanted = materials.map((x, i) => x.surface || written[i]);
  const surfaces = surfacesIn(root, base);
  base.materials.forEach((x, from) => {
    const now = to[from];
    if (now < 0) return;
    const { surface } = materials[now];
    wanted[now] = surface !== (text === null ? "" : x.surface) ? surface : surfaces[from] || written[now];
  });
  wanted.forEach((surface, i) => {
    if (surface === written[i]) return;
    const mine = entries.filter((x) => x.at === i);
    const target = mine.findLast((x) => "surface" in (x.value as Loose)) ?? mine.at(-1);
    entries = entries.flatMap((x): Entry[] => {
      if (x.at !== i) return [x];
      const { surface: _, ...rest } = x.value as Loose;
      if (surface !== "" && x === target) return [{ ...x, value: { ...x.value as Loose, surface } }];
      return onlySurface(rest) ? [] : [{ ...x, value: rest }];
    });
    if (surface !== "" && !target) {
      const { name } = materials[i];
      entries.push({ value: { ...(name !== "" && names.get(name) === 1 ? { name } : { index: i }), surface }, at: i });
    }
  });
  if (root.materials !== undefined || entries.length > 0) root.materials = entries.map((x) => x.value);

  // 拡張モーフは、材質を「material:名前」か「material:#番号」で指す
  if (Array.isArray(root.morphs)) for (const morph of root.morphs) {
    if (!isObject(morph) || !Array.isArray(morph.elements)) continue;
    morph.elements = morph.elements.flatMap((element) => {
      const spec = isObject(element) && typeof element.target === "string" ? /^material:(.+)$/su.exec(element.target)?.[1] : undefined;
      if (spec === undefined || spec === "*") return [element];
      const number = /^#(\d+)$/.exec(spec), ref = number ? { index: Number(number[1]) } : { name: spec }, next = point(ref);
      if (next === null) return [];
      if (next === ref) return [element];
      // 「*」や「#1」という名前では、別の意味になる
      const byName = !hasIndex(next) && !/^(\*|#\d+)$/.test(String(next.name));
      return [{ ...element, target: `material:${byName ? next.name : `#${resolve(model, next)}`}` }];
    });
  }
  return text !== null && JSON.stringify(root) === before ? text : format(root, text);
}

/** 材質の指し方と材質タイプのほかに、何も書かれていないか */
const onlySurface = (entry: Loose) => Object.keys(entry).every((k) => k === "name" || k === "index" || k === "surface");

/** 元の字下げ、改行、数値の配列を1行に書くかどうかを引き継ぐ。 */
function format(root: Loose, source: string | null): string {
  const indent = source === null ? "  " : /\n([ \t]+)"/.exec(source)?.[1] ?? "  ";
  let text = JSON.stringify(root, null, indent);
  if (source === null || !/\[\s*\n\s*-?\d/.test(source)) {
    // JSONの文字列の中に改行はないので、当たるのは配列だけ
    text = text.replace(/\[\n\s*(-?\d[\d.eE+-]*(?:,\n\s*-?\d[\d.eE+-]*)*)\n\s*\]/g, (_, body: string) => `[${body.replace(/\n\s*/g, " ")}]`);
  }
  if (source === null || /\n\s*$/.test(source)) text += "\n";
  if (source?.includes("\r\n")) text = text.replaceAll("\n", "\r\n");
  return source?.startsWith("\uFEFF") ? `\uFEFF${text}` : text;
}
