/** 操作の一覧。ショートカット、パイメニュー、F3の検索、ボタンは、どれもここの操作を呼ぶ。 */
import { applyCommands, builtinPlugin, collectionLabels, getCollection, isMirrorTarget, itemName, jointsBetween, mirrorName, mirrorToOpposite, repository } from "@pmxforge/core";
import type { Collection, Command as Edit } from "@pmxforge/core";
import type { GizmoMode, Overlay, PickTarget, Shading, ShadingModel, TransformKind, ViewName } from "@pmxforge/render";
import { isRest, shakeKinds, shakes } from "@pmxforge/runtime";
import {
  attempt, beginTransform, canHide, clearMotion, edit, getHistory, getState, hideTargets, insert, openDropped, openPie, redo, reloadTextures, save, selectAll, setAbout, setBlenderOpen, setCsvDialog, setDialog, setGizmo,
  setHidden, setMirror, setShakeKind, setMotionOn, setPhysics, setPlaying, setPosing, setDisplay, setPreferences, setSearchOpen, setSelection, setShading, setShadingModel, setTab, setTheme, setView, setWatching, shake, stage, stepScale, swapShading, testPhysics, toast, toastDone, toggleOverlay, undo,
  compareLights, isStandardLight, resetLight, setLightOpen, setLightSpin, setShadows, resetPhysics, setReference, setReferenceOpen, setMorphOpen,
  isPageShown, maximize, resetLayout, showEditor, showPage, togglePanel, attachShot, openTool, setPointing, describeSelection, togglePickable,
} from "./editor.ts";
import type { EditTarget, InfoPage, OpenTool, PieName, PluginEntry } from "./editor.ts";
import { copyParts, importCsv, paste } from "./csv.ts";
import { facesOf, openSheet } from "./shots.ts";
import { bake, chosenBones, clearChosen, flip, matchReference, openPose, resetPose, savePose, takeMotionPose } from "./pose.ts";
import type { Keymap } from "./keymap.ts";
import { isEditorShown } from "./layout.ts";
import type { Editor } from "./layout.ts";
import { assignments } from "./keymap.ts";
import { showKey } from "./keys.ts";
import { usableTools } from "./plugins.ts";
import { openDroppedReference } from "./reference.ts";
import { chooseFolder, desktop, serverAvailable } from "./server.ts";
import { chosenOf, movables, partsOf } from "./selection.ts";
import { bodiesOfJoints, connectedBodies, duplicateRig, jointsOfBodies, relatedRig } from "./tools.ts";
import type { IconName } from "./ui/icons.tsx";

export interface Command {
  readonly id: string;
  readonly label: string;
  readonly icon?: IconName;
  /** 初めの割り当て。"ctrl+shift+z" "numpad1" のように書く。今の割り当ては keysOf で見る */
  readonly keys?: readonly string[];
  readonly run: (at: { x: number; y: number; code: string | null }) => void;
  readonly enabled?: () => boolean;
  readonly checked?: () => boolean;
  /** 押し続けたときに繰り返すか */
  readonly repeat?: boolean;
  /** 検索に出さない */
  readonly hidden?: boolean;
}

const canScale = () => desktop !== null;
const has = () => getState().model !== null;
const chosen = (...targets: Collection[]) => () => {
  const s = getState().selection;
  return s !== null && s.indices.length > 0 && (targets.length === 0 || targets.includes(s.target));
};
const chosenInList = chosen("materials", "bones", "rigidBodies", "joints", "morphs", "displayFrames");
const chosenToHide = chosen("materials", "bones", "rigidBodies", "joints");
/** ポーズを付けているあいだにボーンを選んでいるか。モデルのボーンを、うっかり消さないようにする */
const posesChosen = () => getState().posing && chosenBones().length > 0;
const posed = () => !isRest(getState().pose);
const picked = () => { const { model, selection } = getState(); return { model: model!, target: selection!.target, indices: selection!.indices, selection: selection! }; };
/** 種類ごとに選んだもの。混ぜて選んでいなければ、1つだけ入る */
const rig = () => { const s = getState().selection; return { bones: chosenOf(s, "bones"), rigidBodies: chosenOf(s, "rigidBodies"), joints: chosenOf(s, "joints") }; };

/** 隠したものを表示する対象。隠せないもの（モーフなど）を見ているときは、すべて */
const toReveal = (): readonly PickTarget[] => {
  const { hidden, selection, tab: now } = getState(), target = selection?.target ?? now;
  return (canHide(target) ? [target] : hideTargets).filter((t) => hidden[t].size > 0);
};
/** 何も選んでいなければ、出したものを選ぶ。隠してすぐ戻したときに、選択も元に戻る */
function showAllHidden(): void {
  const { hidden, selection, tab: now } = getState(), targets = toReveal();
  for (const target of targets) setHidden(target, []);
  if (targets[0] === (selection?.target ?? now) && !selection?.indices.length) setSelection(targets[0], hidden[targets[0]]);
}

const removing: readonly EditTarget[] = movables;
export function removeSelected(): void {
  const { model, target, indices, selection } = picked();
  if (target === "displayFrames" && indices.some((i) => model.displayFrames[i].special)) throw new Error("「Root」と「表情」の枠は、MMDがモデルを読むのに必要なため、削除できません");
  const what = selection.also ? describeSelection(selection) : `${collectionLabels[target]}${indices.length}個`;
  // 剛体を消すと、つながるジョイントも消えて番号がずれるので、ジョイントから先に消す
  edit(partsOf(selection).toSorted(([a], [b]) => removing.indexOf(b) - removing.indexOf(a)).map(([target, indices]) => ({ op: "remove", target, where: { indices } })), `${what}を削除`);
  setSelection(target, []);
  toastDone(`${what}を削除しました`);
}
/** 選んだものと関係のある要素へ、選択を移す */
function jump(target: EditTarget, indices: readonly number[]): void {
  if (indices.length === 0) throw new Error(`関係する${collectionLabels[target]}はありません`);
  setSelection(target, indices);
}
function connect(): void {
  const { model, indices } = picked(), start = model.joints.length, commands = jointsBetween(model, indices), made = (commands[0] as Extract<Edit, { op: "insert" }>).items.length;
  edit(commands, `剛体${indices.length}個をジョイントでつなぐ`);
  setSelection("joints", Array.from({ length: made }, (_, i) => start + i));
  toastDone(`ジョイント${made}個でつなぎました`);
}
export function duplicateSelected(): void {
  const { model, target, indices, selection } = picked();
  if (selection.also) {
    const chosen = rig(), added = (t: "bones" | "rigidBodies" | "joints") => chosen[t].map((_, i) => model[t].length + i);
    edit(duplicateRig(model, chosen), `${describeSelection(selection)}を複製`);
    setSelection(target, added(target as "bones"), { bones: added("bones"), rigidBodies: added("rigidBodies"), joints: added("joints") });
    return;
  }
  // 面ごと複製するので、ふくらませるかなどを窓で選ぶ
  if (target === "materials") { openTool({ plugin: builtinPlugin.id, tool: "duplicate-parts" }); return; }
  const copies = indices.map((i) => ({ ...(getCollection(model, target)[i] as object), name: `${itemName(target, getCollection(model, target)[i])}+` }));
  insert(target, copies, indices.at(-1)! + 1, `${collectionLabels[target]}を複製`);
}
const turn = (yaw: number, pitch: number) => () => stage.viewport.turnView(yaw * Math.PI / 12, pitch * Math.PI / 12);
const view = (id: string, label: string, name: ViewName, keys: string[]): Command =>
  ({ id: `view.${id}`, label: `視点: ${label}`, icon: "eye", keys, enabled: has, run: () => setView(name), checked: () => getState().view.view === name });
const opposite: Partial<Record<ViewName, ViewName>> = { front: "back", back: "front", left: "right", right: "left", top: "bottom", bottom: "top" };
const panel = (id: Exclude<Editor, "view">, label: string, icon: IconName, keys?: readonly string[]): Command =>
  ({ id: `panel.${id}`, label: `${label}パネルを表示`, icon, keys, run: () => togglePanel(id), checked: () => isEditorShown(getState().layout, id) });
/** 移動・回転・拡大縮小。キーで始めるのは、カーソルが3Dビューの上にあるときだけ */
const transform = (kind: TransformKind, label: string, icon: IconName, key: string): Command => ({ id: `transform.${kind}`, label, icon, keys: [key], enabled: has, run: ({ x, y, code }) => {
  if (code === null || areaAt(x, y) === "view") beginTransform(kind);
  else toast(`${label}は、カーソルを3Dビューの上に置いてから ${showKey(keysOf(`transform.${kind}`)[0])} を押すと始まります`);
} });
/** 画面上の位置にあるパネル */
const areaAt = (x: number, y: number) => document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-area]")?.dataset.area ?? null;
/** キー操作だけでパネルを移る。一覧では行へ、ほかでは最初に使う所へ入る */
function focusPanel(step: 1 | -1): void {
  const panels = [...document.querySelectorAll<HTMLElement>("[data-area]")].filter((el) => el.checkVisibility({ visibilityProperty: true }));
  const now = panels.findIndex((el) => el.contains(document.activeElement)), next = panels.at((now < 0 && step < 0 ? step : now + step) % panels.length)!;
  [".virtual", ".inspector :is(input, button)", "[role=tab][aria-selected=true]", "textarea", "button"].map((q) => next.querySelector<HTMLElement>(q)).find((el) => el !== null)?.focus();
}
const tab = (id: EditTarget, label: string, key: string): Command =>
  ({ id: `tab.${id}`, label: `一覧: ${label}`, icon: id, keys: [key], run: ({ x, y }) => setTab(id, areaAt(x, y)), checked: () => getState().tab === id });
const page = (id: InfoPage, label: string, key: string): Command =>
  ({ id: `tab.${id}`, label: `情報: ${label}`, icon: id, keys: [key], run: ({ x, y }) => showPage(id, areaAt(x, y)), checked: () => isPageShown(id) });
const overlay = (id: Overlay, label: string, icon: IconName, keys?: string[]): Command =>
  ({ id: `show.${id}`, label: `表示: ${label}`, icon, keys, enabled: has, run: () => toggleOverlay(id), checked: () => getState().overlays[id] });
const pickable = (id: PickTarget, label: string): Command =>
  ({ id: `pick.${id}`, label: `3Dビューで選べるもの: ${label}`, icon: id, enabled: has, run: () => togglePickable(id), checked: () => getState().pickable.includes(id) });
const shading = (id: Shading, label: string, icon: IconName): Command =>
  ({ id: `shading.${id}`, label: `シェーディング: ${label}`, icon, enabled: has, run: () => setShading(id), checked: () => getState().shading === id });
const shadingModel = (id: ShadingModel, label: string): Command =>
  ({ id: `shading.${id}`, label: `シェーディング: ${label}`, icon: "materials", enabled: has, run: () => setShadingModel(id), checked: () => getState().shading === "material" && getState().shadingModel === id });
/** 今のシェーディングの操作の番号 */
export const shadingNow = ({ shading, shadingModel }: { shading: Shading; shadingModel: ShadingModel }) => `shading.${shading === "material" ? shadingModel : shading}`;
const tool = (id: GizmoMode, label: string, icon: IconName): Command =>
  ({ id: `tool.${id}`, label: `ツール: ${label}`, icon, run: () => setGizmo(id), checked: () => getState().gizmo === id });
const pie = (name: PieName, label: string, keys: string[]): Command =>
  ({ id: `pie.${name}`, label: `パイメニュー: ${label}`, keys, enabled: has, run: ({ x, y, code }) => openPie(name, x, y, code) });

export const commands: readonly Command[] = [
  { id: "file.open", label: "開く", icon: "open", keys: ["ctrl+o"], run: () => openModel() },
  { id: "file.save", label: "保存", icon: "save", keys: ["ctrl+s"], enabled: () => getState().source !== null, run: () => attempt(async () => { await save(); }) },
  { id: "file.saveAs", label: "名前を付けて保存", icon: "copy", keys: ["ctrl+shift+s"], enabled: () => getState().source !== null && serverAvailable, run: () => setDialog("saveAs") },
  { id: "edit.undo", label: "元に戻す", icon: "undo", keys: ["ctrl+z"], repeat: true, enabled: () => getHistory().past.length > 0, run: undo },
  { id: "edit.redo", label: "やり直す", icon: "redo", keys: ["ctrl+shift+z", "ctrl+y"], repeat: true, enabled: () => getHistory().future.length > 0, run: redo },
  { id: "edit.copy", label: "コピー", icon: "copy", keys: ["ctrl+c"], enabled: chosenInList, run: () => { const { selection } = picked(); attempt(() => copyParts(selection)); } },
  { id: "edit.copyFields", label: "項目を選んでコピー…", icon: "copy", keys: ["ctrl+shift+c"], enabled: has, run: () => setCsvDialog({ all: false }) },
  { id: "edit.paste", label: "貼り付け（同じ名前は上書き、なければ追加）", icon: "paste", keys: ["ctrl+v"], enabled: has, run: () => attempt(() => paste("merge")) },
  { id: "edit.pasteNew", label: "貼り付け（すべて新しく追加）", icon: "paste", keys: ["ctrl+shift+v"], enabled: has, run: () => attempt(() => paste("add")) },
  { id: "file.importCsv", label: "CSVを読み込む…", icon: "file", enabled: has, run: () => attempt(importCsv) },
  { id: "file.exportCsv", label: "CSVに書き出す…", icon: "file", enabled: has, run: () => setCsvDialog({ all: true }) },
  { id: "search", label: "操作を検索", icon: "search", keys: ["f3"], run: () => setSearchOpen(true), hidden: true },

  transform("translate", "移動", "move", "g"), transform("rotate", "回転", "rotate", "r"), transform("scale", "拡大縮小", "scale", "s"),
  { id: "edit.duplicate", label: "複製して動かす", icon: "copy", keys: ["shift+d"], enabled: () => !posesChosen() && chosenInList(), run: () => {
    duplicateSelected();
    const { target } = picked();
    // 選択を画面に反映してから、つかむ
    if (target === "bones" || target === "rigidBodies" || target === "joints") requestAnimationFrame(() => beginTransform("translate"));
  } },
  { id: "edit.delete", label: "削除", icon: "trash", keys: ["x", "delete"], enabled: () => !posesChosen() && chosen()(), run: removeSelected },
  { id: "edit.mirror", label: "反対側へ写す", icon: "mirror", keys: ["ctrl+m"], enabled: chosen("bones", "rigidBodies", "joints"), run: () => {
    const { model, target, indices, selection } = picked();
    if (!isMirrorTarget(target)) return;
    // ボーン、剛体、ジョイントの順に写し、あとのものが、先に作った反対側につながるようにする
    let now = model;
    const made = movables.flatMap((t) => {
      const list = selection.also ? chosenOf(selection, t).filter((i) => mirrorName(model[t][i].name) !== null) : t === target ? indices : [];
      const commands = list.length > 0 ? mirrorToOpposite(now, t, list) : [];
      now = applyCommands(now, commands);
      return commands;
    });
    if (made.length === 0) throw new Error("名前に左右（左/右、.L/.R など）が付いた要素を選んでください");
    edit(made, `${partsOf(selection).map(([t]) => collectionLabels[t]).join("・")}を反対側へ写す`);
  } },
  { id: "edit.addPhysics", label: "揺れものにする（剛体とジョイントを作る）…", icon: "chain", enabled: chosen("bones"), run: () => openTool({ plugin: builtinPlugin.id, tool: "add-sway" }) },
  { id: "edit.connect", label: "ジョイントでつなぐ", icon: "joints", enabled: () => chosen("rigidBodies")() && getState().selection!.indices.length > 1, run: connect },
  { id: "edit.merge", label: "選んだ材質を1つに結合", icon: "merge", keys: ["ctrl+j"], enabled: () => chosen("materials")() && getState().selection!.indices.length > 1, run: () => {
    const { model, indices } = picked(), first = model.materials[indices[0]], painted = indices.some((i) => model.materials[i].texture !== first.texture);
    edit([{ op: "mergeMaterials", where: { indices } }], `材質${indices.length}個を結合`);
    setSelection("materials", [indices[0]]);
    if (painted) toast(`材質${indices.length}個を1つに結合しました。\nテクスチャの違う材質が混ざっていたので、すべて「${first.name}」の画像で表示されます`);
    else toastDone(`材質${indices.length}個を1つに結合しました`);
  } },
  { id: "edit.rename", label: "名前を変える", keys: ["f2"], enabled: chosenInList, run: () => {
    showEditor("inspector");
    // 1つなら名前の欄、複数ならまとめて変える画面を開くボタン
    requestAnimationFrame(() => { const box = document.querySelector<HTMLElement>('.inspector [aria-label="名前"]'); box?.focus(); if (box instanceof HTMLInputElement) box.select(); else box?.click(); });
  } },

  { id: "select.toggle", label: "すべて選択、もう一度で解除", keys: ["a"], enabled: has, run: () => selectAll("toggle") },
  { id: "select.all", label: "すべて選択", keys: ["ctrl+a"], enabled: has, run: () => selectAll("all") },
  { id: "select.none", label: "選択を外す", keys: ["alt+a"], enabled: has, run: () => selectAll("none") },
  { id: "select.invert", label: "選択を反転", keys: ["ctrl+i"], enabled: has, run: () => selectAll("invert") },
  { id: "select.box", label: "範囲選択", icon: "frame", keys: ["b"], enabled: has, run: () => stage.viewport.startBoxSelect() },
  { id: "select.linked", label: "つながりを選択", icon: "chain", keys: ["l", "ctrl+l"], enabled: chosen("rigidBodies"), run: () => {
    const { model, indices } = picked();
    setSelection("rigidBodies", connectedBodies(model, indices));
  } },
  { id: "select.joints", label: "つながるジョイントへ", icon: "joints", enabled: chosen("rigidBodies"), run: () => { const { model, indices } = picked(); jump("joints", jointsOfBodies(model, indices)); } },
  { id: "select.bodies", label: "関係する剛体へ", icon: "rigidBodies", enabled: chosen("joints", "bones"), run: () => {
    const { model, target, indices } = picked();
    jump("rigidBodies", target === "joints" ? bodiesOfJoints(model, indices) : model.rigidBodies.flatMap((b, i) => (indices.includes(b.bone) ? [i] : [])));
  } },
  { id: "select.bones", label: "関連ボーンへ", icon: "bones", enabled: chosen("rigidBodies"), run: () => {
    const { model, indices } = picked();
    jump("bones", indices.map((i) => model.rigidBodies[i].bone).filter((i) => i >= 0));
  } },

  { id: "select.related", label: "関係するボーン・剛体・ジョイントもまとめて選ぶ", icon: "transform", keys: ["shift+l"], enabled: () => !getState().posing && chosen("bones", "rigidBodies", "joints")(), run: () => {
    const { model, target } = picked(), all = relatedRig(model, rig());
    setSelection(target, all[target as "bones"], all);
  } },
  pickable("materials", "材質"), pickable("bones", "ボーン"), pickable("rigidBodies", "剛体"), pickable("joints", "ジョイント"),

  { id: "hide.selected", label: "選んだものを隠す", icon: "eyeOff", keys: ["h"], enabled: chosenToHide, run: () => {
    const { target, selection } = picked();
    for (const [t, indices] of partsOf(selection)) if (canHide(t)) setHidden(t, [...getState().hidden[t], ...indices]);
    setSelection(target, []);
  } },
  { id: "hide.others", label: "選んだものだけを表示", icon: "eye", keys: ["shift+h", "numpad/"], enabled: chosenToHide, run: () => {
    const { model, selection } = picked();
    for (const [t, indices] of partsOf(selection)) if (canHide(t)) { const keep = new Set(indices); setHidden(t, [...model[t].keys()].filter((i) => !keep.has(i))); }
  } },
  { id: "hide.none", label: "隠したものをすべて表示", icon: "eye", keys: ["alt+h"], enabled: () => toReveal().length > 0, run: showAllHidden },

  // 左右はBlenderと同じく、正面から見た画面の左右。モデル自身の左右とは逆になる
  view("front", "フロント（前）", "front", ["numpad1"]), view("back", "バック（後）", "back", ["ctrl+numpad1"]),
  view("right", "ライト（右）", "left", ["numpad3"]), view("left", "レフト（左）", "right", ["ctrl+numpad3"]),
  view("top", "トップ（上）", "top", ["numpad7"]), view("bottom", "ボトム（下）", "bottom", ["ctrl+numpad7"]),
  { id: "view.opposite", label: "視点: 反対側", icon: "eye", keys: ["numpad9"], enabled: has, run: () => {
    const now = getState().view.view;
    if (now) setView(opposite[now]!); else stage.viewport.turnView(Math.PI, 0);
  } },
  { id: "view.orbitLeft", label: "視点: 左へ回す", keys: ["numpad4"], repeat: true, enabled: has, run: turn(-1, 0), hidden: true },
  { id: "view.orbitRight", label: "視点: 右へ回す", keys: ["numpad6"], repeat: true, enabled: has, run: turn(1, 0), hidden: true },
  { id: "view.orbitUp", label: "視点: 上へ回す", keys: ["numpad8"], repeat: true, enabled: has, run: turn(0, 1), hidden: true },
  { id: "view.orbitDown", label: "視点: 下へ回す", keys: ["numpad2"], repeat: true, enabled: has, run: turn(0, -1), hidden: true },
  { id: "view.zoomIn", label: "視点: 寄る", keys: ["numpad+", "ctrl+numpad+"], repeat: true, enabled: has, run: () => stage.viewport.zoomView(1 / 1.2), hidden: true },
  { id: "view.zoomOut", label: "視点: 離れる", keys: ["numpad-", "ctrl+numpad-"], repeat: true, enabled: has, run: () => stage.viewport.zoomView(1.2), hidden: true },
  { id: "view.projection", label: "平行投影と透視投影を切り替え", icon: "grid", keys: ["numpad5"], enabled: has, checked: () => getState().view.orthographic,
    run: () => stage.viewport.setOrthographic(!getState().view.orthographic) },
  { id: "view.selected", label: "選択部分を表示", icon: "search", keys: ["numpad."], enabled: has, run: () => stage.viewport.frameSelection() },
  { id: "view.all", label: "全体を表示", icon: "frame", keys: ["home"], enabled: has, run: () => stage.viewport.frameAll() },

  overlay("bones", "ボーン", "bones"), overlay("rigidBodies", "剛体", "rigidBodies"), overlay("joints", "ジョイント", "joints"),
  overlay("wireframe", "ワイヤー", "wireframe", ["shift+z"]), overlay("normals", "法線", "gradient"), overlay("grid", "床の格子", "grid"),
  shadingModel("mmd", "材質（MMD）"), shadingModel("revivr", "材質（RevivR）"), shading("texture", "テクスチャだけ", "textures"), shading("solid", "ソリッド", "solid"), shading("normals", "法線カラー", "normals"),
  shading("zebra", "映り込みの縞", "zebra"), shading("facing", "面の表裏", "facing"), shading("xray", "透過", "xray"), shading("wireframe", "透過ワイヤー", "wireframe"),
  { id: "shading.swap", label: "材質と、直前のシェーディングを行き来", icon: "solid", keys: ["alt+z"], enabled: has, run: swapShading },
  { id: "show.shadows", label: "影", icon: "shadow", enabled: has, checked: () => getState().shadows, run: () => setShadows(!getState().shadows) },
  { id: "light.open", label: "光の調整…", icon: "sun", enabled: has, checked: () => getState().lightOpen, run: () => setLightOpen(!getState().lightOpen) },
  { id: "light.spin", label: "光を回す・止める", icon: "rotate", enabled: has, checked: () => getState().lightSpin, run: () => setLightSpin(!getState().lightSpin) },
  { id: "light.compare", label: "すべての光を並べて比べる…", icon: "camera", enabled: has, run: () => attempt(compareLights) },
  { id: "light.reset", label: "光を標準に戻す", icon: "reset", enabled: () => !isStandardLight(getState()), run: resetLight },
  { id: "reference.open", label: "お手本モデルを開く…", icon: "open", enabled: has, run: chooseReference },
  { id: "reference.compare", label: "お手本モデルと比べる…", icon: "properties", enabled: () => has() && getState().reference !== null, checked: () => getState().referenceOpen, run: () => setReferenceOpen(!getState().referenceOpen) },
  { id: "reference.close", label: "お手本モデルを閉じる", icon: "close", enabled: () => getState().reference !== null, run: () => setReference(null) },
  tool("none", "選択だけ", "cursor"), tool("translate", "移動", "move"), tool("rotate", "回転", "rotate"), tool("scale", "拡大縮小", "scale"), tool("all", "移動・回転・拡大縮小", "transform"),
  { id: "tool.space", label: "ギズモの向き: グローバルとローカルを切り替え", icon: "axes", keys: [","], enabled: has, checked: () => getState().gizmoSpace === "local",
    run: () => setGizmo(getState().gizmo, getState().gizmoSpace === "local" ? "world" : "local") },
  { id: "tool.mirror", label: "ミラー編集（左右を同時に変える）", icon: "mirror", enabled: has, checked: () => getState().mirror, run: () => setMirror(!getState().mirror) },

  { id: "physics.toggle", label: "物理を動かす・止める", icon: "play", enabled: has, checked: () => getState().physics, run: () => setPhysics(!getState().physics) },
  { id: "physics.play", label: "再生・停止（モーションがなければ物理）", keys: [" "], enabled: has, run: () => {
    const { motion, playing, physics } = getState();
    if (motion) setPlaying(!playing); else setPhysics(!physics);
  } },
  { id: "physics.shake", label: "体を揺らして確かめる", icon: "shake", keys: ["shift+ "], enabled: has, run: shake },
  ...shakeKinds.map((kind): Command => ({
    id: `shake.${kind}`, label: `揺らす: ${shakes[kind].label}`, icon: "shake", enabled: has, checked: () => getState().shakeKind === kind, run: () => { setShakeKind(kind); shake(); },
  })),
  { id: "physics.reset", label: "物理を初期位置に戻す", icon: "reset", enabled: () => getState().physics, run: resetPhysics },
  { id: "physics.test", label: "物理テストをする", icon: "check", enabled: has, run: () => { showPage("check"); setTimeout(() => attempt(testPhysics), 30); } },
  { id: "physics.settings", label: "物理の計算のしかた", icon: "properties", run: () => setPreferences("physics") },
  { id: "motion.toggle", label: "モーションを当てる・外す", icon: "music", keys: ["m"], enabled: () => getState().motion !== null, checked: () => getState().motion !== null && getState().motionOn, run: () => setMotionOn(!getState().motionOn) },
  { id: "motion.open", label: "モーション（VMD）を開く", icon: "music", enabled: has, run: () => setDialog("openMotion") },
  { id: "motion.clear", label: "モーションを閉じる", icon: "close", enabled: () => getState().motion !== null, run: clearMotion },

  { id: "pose.toggle", label: "ポーズを付ける・終える", icon: "pose", keys: ["shift+p", "ctrl+tab"], enabled: has, checked: () => getState().posing, run: () => setPosing(!getState().posing) },
  { id: "pose.clearRotation", label: "ポーズ: 選んだボーンの回転を戻す", icon: "rotate", keys: ["alt+r"], enabled: posesChosen, run: () => clearChosen("rotation") },
  { id: "pose.clearTranslation", label: "ポーズ: 選んだボーンの移動を戻す", icon: "move", keys: ["alt+g"], enabled: posesChosen, run: () => clearChosen("translation") },
  { id: "pose.clearScale", label: "ポーズ: 選んだボーンの大きさを戻す", icon: "scale", keys: ["alt+s"], enabled: posesChosen, run: () => clearChosen("scale") },
  { id: "pose.bake", label: "ポーズ: 今の形をモデルに反映", icon: "check", enabled: posed, run: () => attempt(bake) },
  { id: "morph.make", label: "ポーズと表情からモーフを作る…", icon: "morphs", enabled: has, checked: () => getState().morphOpen, run: () => setMorphOpen(!getState().morphOpen) },
  { id: "pose.match", label: "ポーズ: 腕の角度をお手本に合わせる", icon: "pose", enabled: () => has() && getState().reference !== null, run: () => attempt(() => matchReference(["arms"], false)) },
  { id: "pose.reset", label: "ポーズ: すべて戻す", icon: "reset", enabled: posed, run: resetPose },
  { id: "pose.flip", label: "ポーズ: 左右を入れ替える", icon: "mirror", enabled: posed, run: flip },
  { id: "pose.sheet", label: "ポーズ: 定番のポーズを並べて見る…", icon: "camera", enabled: has, run: () => attempt(() => openSheet("poses")) },
  { id: "morph.sheet", label: "表情を並べて見る…", icon: "camera", enabled: () => { const { model } = getState(); return model !== null && facesOf(model) > 0; }, run: () => attempt(() => openSheet("faces")) },
  { id: "pose.fromMotion", label: "ポーズ: モーションの今のコマを使う", icon: "music", enabled: () => getState().motion !== null && getState().motionOn, run: () => attempt(takeMotionPose) },
  { id: "pose.open", label: "ポーズ（VPD）を開く…", icon: "open", enabled: has, run: () => attempt(openPose) },
  { id: "pose.save", label: "ポーズ（VPD）を保存…", icon: "save", enabled: posed, run: () => attempt(savePose) },

  tab("materials", "材質", "1"), tab("bones", "ボーン", "2"), tab("rigidBodies", "剛体", "3"), tab("joints", "ジョイント", "4"), tab("morphs", "モーフ", "5"), tab("displayFrames", "表示枠", "6"),
  page("info", "モデル情報", "7"), page("textures", "テクスチャ", "8"), page("check", "検証", "9"), page("history", "履歴", "0"),
  panel("list", "一覧", "displayFrames", ["t"]), panel("inspector", "プロパティ", "properties", ["n"]), panel("info", "情報", "info", ["i"]), panel("ai", "AI", "spark"),
  { id: "panel.next", label: "次のパネルへキー操作を移す", keys: ["f6"], run: () => focusPanel(1) }, { id: "panel.previous", label: "前のパネルへキー操作を移す", keys: ["shift+f6"], run: () => focusPanel(-1) },
  { id: "area.maximize", label: "カーソルのあるパネルを最大化・元に戻す", icon: "maximize", keys: ["ctrl+ "], run: ({ x, y }) => maximize(areaAt(x, y) ?? "view") },
  { id: "panel.reset", label: "レイアウトを初期配置に戻す", icon: "reset", run: resetLayout },
  { id: "ai.ask", label: "選択についてAIに頼む", icon: "spark", keys: ["ctrl+enter"], enabled: has, run: () => {
    showEditor("ai");
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".compose textarea")?.focus());
  } },
  { id: "ai.point", label: "AIに伝える所を指す", icon: "pin", keys: ["c"], enabled: has, checked: () => getState().pointing, run: () => setPointing(!getState().pointing) },
  { id: "ai.shot", label: "AIへの依頼に、今の画面の画像を添える", icon: "camera", enabled: has, run: () => { showEditor("ai"); return attempt(attachShot); } },
  { id: "texture.reload", label: "テクスチャを読み直す", icon: "reset", enabled: has, run: () => attempt(reloadTextures) },
  { id: "texture.watch", label: "テクスチャの更新を監視", icon: "eye", enabled: () => getState().source?.watch != null, checked: () => getState().watching, run: () => setWatching(!getState().watching) },
  { id: "view.clip", label: "描く範囲（クリップ）…", icon: "view", enabled: has, run: () => setPreferences("view") },
  { id: "view.background", label: "背景の色…", icon: "view", run: () => setPreferences("view") },
  { id: "app.blender", label: "Blenderとつなぐ…", icon: "properties", run: () => setBlenderOpen(true) },
  { id: "app.preferences", label: "環境設定", icon: "properties", keys: ["ctrl+,"], checked: () => getState().preferences !== null, run: () => setPreferences(getState().preferences ? null : "last") },
  { id: "app.skills", label: "AIのスキルを管理…", icon: "spark", run: () => setPreferences("skills") },
  { id: "app.plugins", label: "プラグインを管理…", icon: "properties", run: () => setPreferences("plugins") },
  { id: "app.keymap", label: "キー割り当て", icon: "keyboard", run: () => setPreferences("keys") },
  { id: "app.scaleUp", label: "UIを大きくする", icon: "plus", enabled: canScale, run: () => stepScale(1) },
  { id: "app.scaleDown", label: "UIを小さくする", icon: "minus", enabled: canScale, run: () => stepScale(-1) },
  { id: "app.scaleReset", label: "UIスケールを100%に戻す", icon: "reset", enabled: canScale, run: () => setDisplay({ uiScale: 100 }) },
  { id: "app.theme", label: "明るい表示と暗い表示を切り替え", icon: "sun", run: () => setTheme(getState().theme === "dark" ? "light" : "dark") },
  ...(desktop ? [
    // インストーラーで入れたときは、すでにある
    { id: "app.shortcut", label: "デスクトップにショートカットを作る", icon: "plus", enabled: () => getState().update?.zip === true, run: () => attempt(() => desktop!.createShortcut()) },
    { id: "app.update", label: "更新を確認", icon: "reset", run: () => { setAbout(true); desktop!.updates.check(); } },
  ] satisfies Command[] : []),
  { id: "app.readme", label: "使い方", icon: "info", run: () => { window.open(`${repository}#readme`, "_blank", "noopener"); } },
  { id: "app.report", label: "問題を報告", icon: "check", run: () => { window.open(`${repository}/issues/new`, "_blank", "noopener"); } },
  { id: "app.about", label: "このアプリについて", icon: "info", run: () => setAbout(true) },

  pie("view", "視点", ["`", "~", "@"]), pie("target", "編集する対象", ["tab"]), pie("display", "表示", ["z"]), pie("shading", "シェーディング", ["v"]), pie("action", "選択への操作", ["q"]), pie("tool", "ツール", ["w"]), pie("physics", "物理とモーション", ["p"]),
];

function openModel(): void {
  if (serverAvailable) setDialog("open");
  else attempt(async () => openDropped(await chooseFolder()));
}

function chooseReference(): void {
  if (serverAvailable) setDialog("openReference");
  else attempt(async () => openDroppedReference(await chooseFolder()));
}

/** 道具を開く操作の id。前からある操作は、その id のまま使う */
export const toolCommand = ({ plugin, tool }: OpenTool): string => (plugin === builtinPlugin.id && tool === "add-sway" ? "edit.addPhysics" : `run.${plugin}/${tool}`);
const standardIcons: Readonly<Record<string, IconName>> = { "move-parts": "move", "mirror-parts": "mirror", "duplicate-parts": "copy", "merge-same": "merge", "remove-parts": "trash" };
const toolIcons: Readonly<Record<string, IconName>> = { bones: "bones", morphs: "morphs", rigidBodies: "rigidBodies", joints: "joints", materials: "materials", displayFrames: "displayFrames" };

let all: { from: readonly PluginEntry[]; list: readonly Command[]; byId: ReadonlyMap<string, Command> } | null = null;
function everything(): NonNullable<typeof all> {
  const from = getState().plugins;
  if (all?.from !== from) {
    const tools = usableTools().filter((t) => !commands.some((c) => c.id === toolCommand(t)));
    const list = [...commands, ...tools.map(({ plugin, tool, info }): Command => ({
      id: toolCommand({ plugin, tool }), label: `${info.label}…`, icon: standardIcons[tool] ?? (info.target ? toolIcons[info.target] : "properties"), enabled: has, run: () => openTool({ plugin, tool }),
    }))];
    all = { from, list, byId: new Map(list.map((c) => [c.id, c])) };
  }
  return all;
}
/** 道具を開く操作まで入れた、今のすべての操作 */
export const allCommands = (): readonly Command[] => everything().list;
export const command = (id: string): Command => everything().byId.get(id) ?? (() => { throw new Error(`操作がありません: ${id}`); })();

let assigned: { from: Keymap; list: readonly Command[]; keys: Map<string, readonly string[]>; byKey: Map<string, Command> } | null = null;
function current(): NonNullable<typeof assigned> {
  const from = getState().keymap, list = allCommands();
  if (assigned?.from !== from || assigned.list !== list) {
    const keys = assignments(list, from);
    assigned = { from, list, keys, byKey: new Map(list.flatMap((c) => keys.get(c.id)!.map((k) => [k, c] as const))) };
  }
  return assigned;
}
/** 利用者の変更を入れた、今の割り当て */
export const keysOf = (id: string): readonly string[] => current().keys.get(id) ?? [];
export const commandForKey = (key: string): Command | undefined => current().byKey.get(key);

const middle = () => ({ x: innerWidth / 2, y: innerHeight / 2, code: null });
export function runCommand(c: Command, at: Parameters<Command["run"]>[0] = middle()): void {
  if (c.enabled && !c.enabled()) return;
  attempt(() => c.run(at));
}

/** ボタンの説明に付ける「名前（キー）」 */
export const withKey = (id: string, label = command(id).label) => { const [key] = keysOf(id); return key ? `${label}（${showKey(key)}）` : label; };

/** パイメニューの8方向。番号はテンキーの並びと同じ */
export type Slot = 1 | 2 | 3 | 4 | 6 | 7 | 8 | 9;
interface PieItem { readonly id: string; readonly label: string }
type Pie = { readonly title: string; readonly items: Partial<Record<Slot, PieItem>> };
const at = (id: string, label: string): PieItem => ({ id, label });

export function pieMenu(name: PieName): Pie {
  const { tab: now, selection, view: shown, physics, motion, motionOn, playing, gizmoSpace, mirror, shading: face, shadingModel: formula, shakeKind, posing } = getState();
  switch (name) {
    case "view": return { title: "ビュー", items: {
      8: at("view.top", "トップ（上）"), 2: at("view.bottom", "ボトム（下）"), 4: at("view.left", "レフト（左）"), 6: at("view.right", "ライト（右）"),
      7: at("view.front", "フロント（前）"), 9: at("view.back", "バック（後）"), 1: at("view.projection", shown.orthographic ? "透視投影にする" : "平行投影にする"), 3: at("view.selected", "選択部分を表示"),
    } };
    case "target": return { title: "編集する対象", items: {
      4: at("tab.rigidBodies", "剛体"), 6: at("tab.joints", "ジョイント"), 8: at("tab.materials", "材質"), 2: at("tab.bones", "ボーン"),
      7: at("tab.morphs", "モーフ"), 1: at("tab.displayFrames", "表示枠"),
    } };
    case "display": return { title: "表示", items: {
      4: at("show.rigidBodies", "剛体"), 6: at("show.joints", "ジョイント"), 8: at("show.wireframe", "ワイヤー"), 2: at("show.bones", "ボーン"),
      7: at("show.normals", "法線"), 9: at("show.grid", "床の格子"), 1: at("hide.none", "隠したものを表示"), 3: at("app.theme", "明暗を切り替え"),
    } };
    case "shading": return { title: "シェーディング", items: {
      // 材質の表示の間は、もう一方の式に切り替える
      8: (formula === "mmd") === (face !== "material") ? at("shading.mmd", "材質（MMD）") : at("shading.revivr", "材質（RevivR）"), 4: at("shading.wireframe", "透過ワイヤー"), 6: at("shading.solid", "ソリッド"), 2: at("shading.xray", "透過"),
      7: at("shading.normals", "法線カラー"), 9: at("shading.zebra", "映り込みの縞"), 1: at("shading.texture", "テクスチャだけ"), 3: at("shading.facing", "面の表裏"),
    } };
    case "tool": return { title: "ツール", items: {
      4: at("tool.translate", "移動"), 6: at("tool.rotate", "回転"), 2: at("tool.scale", "拡大縮小"), 8: at("tool.all", "まとめて"),
      7: at("tool.none", "選択だけ"), 9: at("select.box", "範囲選択"), 1: at("tool.mirror", mirror ? "ミラー編集をやめる" : "ミラー編集"), 3: at("tool.space", gizmoSpace === "local" ? "グローバル軸にする" : "ローカル軸にする"),
    } };
    case "physics": return { title: "物理とモーション", items: {
      8: at("physics.toggle", physics ? "物理を止める" : "物理を動かす"), 4: at("physics.shake", `揺らす（${shakes[shakeKind].label}）`), 6: at("physics.reset", "初期位置に戻す"), 2: at("physics.test", "物理テスト"),
      3: at("pose.toggle", posing ? "ポーズを終える" : "ポーズを付ける"), 7: at("motion.open", "モーションを開く"), ...(motion ? { 9: at("physics.play", playing ? "モーションを一時停止" : "モーションを再生"), 1: at("motion.toggle", motionOn ? "モーションを外す" : "モーションを当てる") } : {}),
    } };
    case "action": {
      if (posesChosen()) return { title: "ポーズ", items: {
        4: at("pose.clearRotation", "回転を戻す"), 6: at("pose.clearTranslation", "移動を戻す"), 8: at("pose.flip", "左右を入れ替える"), 2: at("pose.reset", "すべて戻す"),
        7: at("pose.open", "ポーズを開く"), 9: at("pose.save", "ポーズを保存"), 3: at("view.selected", "選択部分を表示"), 1: at("pose.toggle", "ポーズを終える"),
      } };
      const target = selection?.target ?? now, common = { 3: at("view.selected", "選択部分を表示"), 2: at("edit.delete", "削除"), 1: at("ai.ask", "AIに頼む") };
      const title = collectionLabels[target as Collection] ?? "操作";
      if (target === "materials") return { title, items: { ...common, 4: at("hide.selected", "隠す"), 6: at("hide.others", "これだけ表示"), 8: at("hide.none", "すべて表示"), 9: at("edit.merge", "1つに結合") } };
      // 選択部分の表示は、視点のパイの同じ方向にもある
      const parts = { ...common, 3: at("hide.selected", "隠す") };
      if (target === "rigidBodies") return { title, items: { ...parts, 4: at("select.linked", "つながりを選択"), 6: at("select.joints", "ジョイントへ"), 8: at("edit.mirror", "反対側へ写す"), 7: at("select.bones", "関連ボーンへ"), 9: at("edit.duplicate", "複製して動かす") } };
      if (target === "joints") return { title, items: { ...parts, 4: at("select.bodies", "剛体へ"), 6: at("hide.others", "これだけ表示"), 8: at("edit.mirror", "反対側へ写す"), 9: at("edit.duplicate", "複製して動かす") } };
      if (target === "bones") return { title, items: { ...parts, 4: at("select.bodies", "剛体へ"), 6: at("hide.others", "これだけ表示"), 8: at("edit.addPhysics", "揺れものにする"), 7: at("edit.mirror", "反対側へ写す"), 9: at("edit.duplicate", "複製して動かす") } };
      return { title, items: { ...common, 8: at("edit.rename", "名前を変える") } };
    }
  }
}
