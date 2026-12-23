/** 画面の配置。画面を隙間なく区切り、区切り（エリア）にパネルを1つずつ置く。 */
import type { EditTarget, InfoPage, Tab } from "./editor.ts";

/** パネルの種類。3Dビュー・項目・AIは画面に1つずつ。一覧と情報は、タブを変えていくつでも並べられる */
export type Editor = "view" | "inspector" | "ai" | "list" | "info";
export type Side = "left" | "right" | "top" | "bottom";
type Direction = "row" | "column";

export interface Area {
  /** "view" "inspector" "ai" か、一覧の "list-1"、情報の "info-1" など */
  readonly id: string;
  /** 選ばれているタブ。タブのないパネルでは null */
  readonly tab: Tab | null;
  /** 並んでいる方向の長さ（px）。画面の大きさに合わせて伸び縮みする */
  readonly size: number;
  readonly hidden?: boolean;
}
export interface Split { readonly direction: Direction; readonly size: number; readonly parts: readonly Part[] }
export type Part = Area | Split;

export interface Rect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export interface Border extends Rect {
  readonly direction: Direction;
  /** 境目を持つ区切りの場所と、両側の番号 */
  readonly path: readonly number[];
  readonly before: number;
  readonly after: number;
}

export const gap = 3;
const least = 27;

/** 編集する対象。一覧で選び、プロパティで編集する。タブは、この順に並ぶ */
export const editTargets: readonly EditTarget[] = ["materials", "bones", "rigidBodies", "joints", "morphs", "displayFrames"];
/** モデルについて見るもの。開いても、編集する対象や選択は変わらない */
export const infoPages: readonly InfoPage[] = ["info", "textures", "check", "history"];
export const isEditTarget = (x: string): x is EditTarget => (editTargets as readonly string[]).includes(x);
export const isInfoPage = (x: string): x is InfoPage => (infoPages as readonly string[]).includes(x);
const paneOf = (tab: Tab) => (isInfoPage(tab) ? "info" : "list");

export const editorOf = (id: string): Editor => (id === "view" || id === "inspector" || id === "ai" ? id : id.startsWith("info-") ? "info" : "list");
const isSplit = (part: Part): part is Split => "parts" in part;
export const areasIn = (part: Part): Area[] => (isSplit(part) ? part.parts.flatMap(areasIn) : [part]);
export const shownAreas = (part: Part): Area[] => areasIn(part).filter((a) => !a.hidden);
const isShown = (part: Part): boolean => shownAreas(part).length > 0;
export const findArea = (part: Part, id: string): Area | undefined => areasIn(part).find((a) => a.id === id);

const edit = (part: Part, change: (area: Area) => Area): Part =>
  (isSplit(part) ? { ...part, parts: part.parts.map((p) => edit(p, change)) } : change(part));
const editArea = (part: Part, id: string, change: Partial<Area>): Part => edit(part, (a) => (a.id === id ? { ...a, ...change } : a));

// ---- 大きさ ----

/** 並んだ部分のそれぞれの長さ。3Dビューを含む部分が、残りをすべて使う */
function lengthsOf({ parts }: Split, total: number): number[] {
  const shown = parts.map(isShown), room = Math.max(0, total - gap * (shown.filter(Boolean).length - 1));
  const main = parts.findIndex((p, i) => shown[i] && shownAreas(p).some((a) => a.id === "view"));
  const fixed = parts.reduce((sum, p, i) => sum + (shown[i] && i !== main ? p.size : 0), 0);
  const scale = main < 0 ? room / fixed : Math.min(1, Math.max(0, room - Math.min(240, room / 2)) / Math.max(1, fixed));
  return parts.map((p, i) => (!shown[i] ? 0 : i === main ? room - fixed * scale : p.size * scale));
}

const lengthIn = (direction: Direction, rect: Rect) => (direction === "row" ? rect.width : rect.height);

/** 画面の大きさに合わせて、エリアと境目の位置を決める。 */
export function arrange(layout: Part, whole: Rect): { places: Map<string, Rect>; borders: Border[] } {
  const places = new Map<string, Rect>(), borders: Border[] = [];
  const visit = (part: Part, rect: Rect, path: readonly number[]): void => {
    if (!isSplit(part)) { places.set(part.id, rect); return; }
    const { direction } = part, row = direction === "row";
    let at = row ? rect.x : rect.y, before = -1;
    lengthsOf(part, lengthIn(direction, rect)).forEach((length, i) => {
      if (!isShown(part.parts[i])) return;
      if (before >= 0) {
        borders.push({ direction, path, before, after: i, ...(row ? { x: at, y: rect.y, width: gap, height: rect.height } : { x: rect.x, y: at, width: rect.width, height: gap }) });
        at += gap;
      }
      visit(part.parts[i], row ? { x: at, y: rect.y, width: length, height: rect.height } : { x: rect.x, y: at, width: rect.width, height: length }, [...path, i]);
      at += length;
      before = i;
    });
  };
  if (isShown(layout)) visit(layout, whole, []);
  return { places, borders };
}

/** 今の画面での長さを、そのまま配置に書き込む。形を変える前に行う */
export function settle(part: Part, whole: Rect): Part {
  if (!isSplit(part)) return part;
  const row = part.direction === "row", lengths = lengthsOf(part, lengthIn(part.direction, whole));
  return { ...part, parts: part.parts.map((p, i) => {
    if (!isShown(p)) return p;
    return { ...settle(p, row ? { ...whole, width: lengths[i] } : { ...whole, height: lengths[i] }), size: lengths[i] };
  }) };
}

/** 境目を動かす。layout は settle したもの。 */
export function moveBorder(layout: Part, { path, before, after }: Border, delta: number): Part {
  const visit = (part: Part, depth: number): Part => {
    const { parts, ...rest } = part as Split;
    if (depth < path.length) return { ...rest, parts: parts.map((p, i) => (i === path[depth] ? visit(p, depth + 1) : p)) };
    const a = parts[before].size, b = parts[after].size, low = Math.min(least, a, b);
    const d = Math.max(low - a, Math.min(b - low, delta));
    return { ...rest, parts: parts.map((p, i) => (i === before ? { ...p, size: a + d } : i === after ? { ...p, size: b - d } : p)) };
  };
  return visit(layout, 0);
}

// ---- 形を変える ----

/** 1つだけの区切りと、同じ向きに重なった区切りをほどく */
function tidy(split: Split): Part {
  const parts = split.parts.flatMap((p) => (isSplit(p) && p.direction === split.direction ? p.parts : [p]));
  return parts.length === 1 ? { ...parts[0], size: split.size } : { ...split, parts };
}

/** エリアを取り除く。最後の1つは残す。 */
export function removeArea(layout: Part, id: string): Part {
  if (!isSplit(layout)) return layout;
  const parts = layout.parts.filter((p) => isSplit(p) || p.id !== id).map((p) => removeArea(p, id));
  return tidy({ ...layout, parts });
}

/** target の横に area を割り込ませる。length は target の今の長さ */
function insert(layout: Part, target: string, side: Side, area: Area, length: number): Part {
  if (isSplit(layout)) return tidy({ ...layout, parts: layout.parts.map((p) => insert(p, target, side, area, length)) });
  if (layout.id !== target) return layout;
  const rest = { ...layout, size: Math.max(least, length - area.size) };
  return { direction: side === "left" || side === "right" ? "row" : "column", size: layout.size, parts: side === "left" || side === "top" ? [area, rest] : [rest, area] };
}

const directionOf = (side: Side): Direction => (side === "left" || side === "right" ? "row" : "column");

/** エリアを、別のエリアの横へ移す。layout は settle したもの。 */
export function dockArea(layout: Part, id: string, target: string, side: Side, places: ReadonlyMap<string, Rect>): Part {
  const area = findArea(layout, id), direction = directionOf(side), to = lengthIn(direction, places.get(target)!);
  if (!area || id === target) return layout;
  return insert(removeArea(layout, id), target, side, { ...area, size: Math.min(lengthIn(direction, places.get(id)!), to / 2) }, to);
}

/** タブのあるパネルを2つに分け、並べて見られるようにする。新しいほうには、まだ出していないタブを出す。size は新しいほうの長さ */
export function splitArea(layout: Part, id: string, side: Side, size: number, places: ReadonlyMap<string, Rect>): Part {
  const kind = editorOf(id), tabs: readonly Tab[] = kind === "info" ? infoPages : editTargets;
  const tab = tabs.find((t) => !areasIn(layout).some((a) => a.tab === t)) ?? tabs[0];
  let n = 1;
  while (findArea(layout, `${kind}-${n}`)) n++;
  return insert(layout, id, side, { id: `${kind}-${n}`, tab, size }, lengthIn(directionOf(side), places.get(id)!));
}

/** 2つのエリアの中身を入れ替える。 */
export function swapAreas(layout: Part, a: string, b: string): Part {
  const one = findArea(layout, a)!, two = findArea(layout, b)!;
  return edit(layout, (x) => (x.id === a ? { ...x, id: two.id, tab: two.tab } : x.id === b ? { ...x, id: one.id, tab: one.tab } : x));
}

/** 一覧（情報のページなら、情報のパネル）のどれかに tab が出ているようにする。出ていなければ、prefer か、今の対象の一覧を切り替える。 */
export function showTab(layout: Part, tab: Tab, current: Tab | null, prefer: string | null = null): Part {
  const panes = shownAreas(layout).filter((a) => editorOf(a.id) === paneOf(tab)), chosen = panes.find((a) => a.id === prefer);
  if (!chosen && panes.some((a) => a.tab === tab)) return layout;
  const area = chosen ?? panes.find((a) => a.tab === current) ?? panes[0];
  return !area || area.tab === tab ? layout : editArea(layout, area.id, { tab });
}

export const isEditorShown = (layout: Part, editor: Editor): boolean => shownAreas(layout).some((a) => editorOf(a.id) === editor);
const same = (id: string, editor: Editor) => editorOf(id) === editor;
/** 種類を指定して、出すか隠す。隠しても、置いてあった場所と大きさは覚えておく。 */
export function toggleEditor(layout: Part, editor: Exclude<Editor, "view">, on = !isEditorShown(layout, editor)): Part {
  return isEditorShown(layout, editor) === on ? layout : edit(layout, (a) => (same(a.id, editor) ? { ...a, hidden: !on } : a));
}
/** 1つを閉じる。同じ種類がほかにあれば取り除き、なければ、同じ場所に出し直せるように隠しておく。3Dビューは閉じない */
export function closeArea(layout: Part, id: string): Part {
  const editor = editorOf(id);
  if (editor === "view") return layout;
  return areasIn(layout).filter((a) => same(a.id, editor)).length > 1 ? removeArea(layout, id) : toggleEditor(layout, editor, false);
}

// ---- 最初の配置 ----

const area = (id: string, size: number, tab: Tab | null = null): Area => ({ id, tab, size });
const row = (...parts: Part[]): Split => ({ direction: "row", size: 0, parts });
const column = (size: number, ...parts: Part[]): Split => ({ direction: "column", size, parts });

/** 左に一覧とプロパティ、右に情報とAI */
export const defaultLayout: Part = row(
  column(360, area("list-1", 500, "materials"), area("inspector", 500)), area("view", 0), column(335, area("info-1", 510, "info"), area("ai", 490)),
);

/** 保存してあった配置を読む。どの種類のパネルも必ず1つはあるはずなので、欠けていたり、今の版で使えない形なら null */
export function readLayout(value: unknown): Part | null {
  const good = (p: Part): boolean => typeof p.size === "number" && (isSplit(p)
    ? (p.direction === "row" || p.direction === "column") && p.parts.length > 1 && p.parts.every(good)
    : same(p.id, "list") ? isEditTarget(p.tab!) : same(p.id, "info") ? isInfoPage(p.tab!) : p.tab === null);
  try {
    const layout = value as Part, areas = areasIn(layout), kinds = new Set(areas.map((a) => editorOf(a.id)));
    return good(layout) && kinds.size === 5 && new Set(areas.map((a) => a.id)).size === areas.length && !findArea(layout, "view")!.hidden ? layout : null;
  } catch { return null; }
}
