/** 編集画面の状態と操作。画面とAIは、どちらもここを通してモデルを変える。 */
import {
  blankEffects, EffectsError, effectsPath, MetaError, needsEffects, PmxFormatError, rawToEffects, readEffects, writeEffects, appName, applyCommands, canConvert, convertModel, convertedName, collectionLabels, collections, diffModels, followItems, blankMeta, getCollection, isEdit, isMirrorTarget, itemName, leadsPair, markMaterials, metaPath, mirrorEdit, needsMeta, noteMaterials, PmxDocument, queryItems, readMeta, readPath, readPmx, recallMaterials,
  bridgeCommand, builtinPlugin, itemFields, newProblems, pluginInfo, replaceWith, select, severities, sidePairs, summarizeDiff, validateModel, writeMeta, writePmx, faceRanges, inspectMesh, resolveMarks, selectMesh,
} from "@pmxforge/core";
import type { Author, Collection, Command, DiffEntry, HistoryEntry, Issue, MeshSelector, PluginInfo, PmxModel, QueryOptions, Severity, ToolSelection } from "@pmxforge/core";
import { lightPresets, maxLights, newLight, readLighting, standardLighting } from "@pmxforge/render";
import type { ClipRange, GizmoChange, Light, LightChange, LightPreset, Lighting, GizmoMode, GizmoSpace, BrushStroke, Overlay, PickResult, PickTarget, Shading, ShadingModel, TransformKind, ViewName, ViewState } from "@pmxforge/render";
import { rgb } from "@pmxforge/render";
import { canPose, canShake, isRest, posableBone, restPose, physicsPresets, physicsSettings, shakeKinds, shakes } from "@pmxforge/runtime";
import type { PhysicsReport, PhysicsSettings, Pose, ShakeKind } from "@pmxforge/runtime";
import { useSyncExternalStore } from "react";
import {
  ApiError, answerAssistant, api, ask, choose, clashingImages, connect, convertedSource, copyTextures, desktop, droppedSource, fileSource, getStatus, listDir, readEffectsFile, readFile, readMetaFile, recovery, runAssistant, serverAvailable, writeFile, writeImages,
} from "./server.ts";
import { BridgeReceiver } from "./bridge.ts";
import type { BridgeStatus } from "./bridge.ts";
import { readKeymap } from "./keymap.ts";
import type { Keymap } from "./keymap.ts";
import type { AgentInfo, Converted, MetaFile, ModelSource, ServerInfo, Skill, SkillDraft, UpdateState } from "./server.ts";
import { allText, oneOf, store, stored } from "./settings.ts";
import { besideOf, effectPathFrom, fileName, folderOf, requestToFix } from "./text.ts";
import { describeMark, focusText, followMarks, lookWords, markSign, maxMarks, paint, screenRight } from "./focus.ts";
import type { Focus, NumberedMark } from "./focus.ts";
import { remoteTool, toolList } from "./plugins.ts";
import { drawUvMap } from "./uvmap.ts";
import { remoteBake, remoteMorph, shootRequest, testPoses, tile } from "./shots.ts";
import { followPose, loadPose, onPoseGizmo, poseText } from "./pose.ts";
import { forgetHeld, heldWritten, withHeld, writeHeld } from "./borrowed.ts";
import { openDroppedReference, openReference, referenceContext, remoteCompare, shootWithReference, watchReference } from "./reference.ts";
import { runScript } from "./script.ts";
import { Stage } from "./stage.ts";
import { boxed, chosenOf, isMovable, leadBy, makeSelection, movables, partsOf, sameSelection, toggled } from "./selection.ts";
import type { EditTarget, Movable, Parts, Selection } from "./selection.ts";
import { areasIn, defaultLayout, editorOf, isEditTarget, isEditorShown, readLayout, shownAreas, showTab, toggleEditor } from "./layout.ts";
import type { Editor, Part } from "./layout.ts";

export type { EditTarget, Selection };
export type InfoPage = "textures" | "info" | "check" | "history";
/** 一覧に出す編集の対象か、情報のパネルに出すページ */
export type Tab = EditTarget | InfoPage;

/** 3D画面から隠せるもの */
export const hideTargets: readonly PickTarget[] = ["materials", "bones", "rigidBodies", "joints"];
export const canHide = (target: EditTarget): target is PickTarget => (hideTargets as readonly EditTarget[]).includes(target);
export type Hidden = Readonly<Record<PickTarget, ReadonlySet<number>>>;
const mapHidden = (each: (target: PickTarget) => ReadonlySet<number>): Hidden =>
  ({ materials: each("materials"), bones: each("bones"), rigidBodies: each("rigidBodies"), joints: each("joints") });
const nothingHidden = mapHidden(() => new Set());

/** 「元に戻す」が効く範囲。edits: モデルの編集だけ、hide: 隠す・表示も、select: 選択も */
export type UndoScope = "edits" | "hide" | "select";
/** 履歴に入れる画面の状態。変わったものだけを持つ */
interface Seen { readonly hidden?: Hidden; readonly selection?: Selection | null; readonly pose?: Pose }

export type PieName = "view" | "target" | "display" | "action" | "tool" | "physics" | "shading";
/** key は開いたキー。押したまま方向を選んで離すと、その項目を実行する */
export interface OpenPie { readonly name: PieName; readonly x: number; readonly y: number; readonly key: string | null }

export interface Proposal {
  readonly id: string;
  readonly label: string;
  readonly reason: string;
  readonly commands: readonly Command[];
  /** 受け取ったときにミラー編集がオンだったか */
  readonly mirror: boolean;
  readonly diff: readonly string[];
  /** 変更を作ったスクリプト */
  readonly code: string | null;
  /** 今のモデルに当てられなくなったときの理由 */
  readonly broken: string | null;
}
export type ChatMessage =
  | { readonly id: number; readonly from: "user" | "ai"; readonly text: string; readonly context?: string; readonly images?: readonly string[] }
  | { readonly id: number; readonly from: "event"; readonly text: string };

export interface Shot { readonly id: number; readonly url: string; readonly blob: Blob }
const nothingWithout = { selection: false, view: false };

/** 道具の入ったプラグイン。file は、標準の道具なら null */
export interface PluginEntry {
  readonly file: string | null;
  readonly code: string;
  /** 読めなければ null。そのときは error に理由がある */
  readonly info: PluginInfo | null;
  readonly error: string | null;
  readonly on: boolean;
}
/** AIへの手順書。標準のものは、いつもオン */
export interface SkillEntry extends Skill { readonly on: boolean }
/** 開いている道具。どちらも id */
export interface OpenTool { readonly plugin: string; readonly tool: string }
/** 道具の結果の試し。適用するまでは、3Dビューに見せるだけ */
export interface Trial { readonly model: PmxModel; readonly select: ToolSelection | null }

/** お手本モデル。見るのと、値を写すもとにするだけで、変えない */
export interface Reference { readonly model: PmxModel; readonly source: ModelSource }

export interface EditorState {
  readonly model: PmxModel | null;
  readonly source: ModelSource | null;
  readonly dirty: boolean;
  readonly revision: number;
  /** 履歴が動くたびに増える。モデルを変えない操作でも増える */
  readonly steps: number;
  readonly undoScope: UndoScope;
  /** 編集する対象 */
  readonly tab: EditTarget;
  readonly selection: Selection | null;
  /** 情報のパネルで選んだテクスチャ。編集する対象の選択とは別 */
  readonly textures: readonly number[];
  /** テクスチャのファイルの更新を監視し、すぐに反映する */
  readonly watching: boolean;
  /** 検証で、これより軽い問題は出さない */
  readonly checkLevel: Severity;
  /** テクスチャを読み直すたびに増える */
  readonly textureRevision: number;
  /** 画面から隠しているもの。編集画面だけの状態で、モデルの値（ボーンの「表示」など）とは別 */
  readonly hidden: Hidden;
  readonly overlays: Readonly<Record<Overlay, boolean>>;
  /** 3Dビューで押したり囲んだりして選べる種類。表示とは別に決める。空なら、押したものは何でも、囲んだときは今の一覧の種類 */
  readonly pickable: readonly PickTarget[];
  readonly shading: Shading;
  readonly shadingModel: ShadingModel;
  /** 3Dビューの光。PMXには保存せず、開くたびに標準に戻す */
  readonly lighting: Lighting;
  /** 影を描くか。MMD の表示では、地面影とセルフ影の両方 */
  readonly shadows: boolean;
  /** 当てている光の名前。手で変えたら null */
  readonly lightName: string | null;
  /** 名前を付けて保存した光 */
  readonly savedLights: readonly LightPreset[];
  readonly lightOpen: boolean;
  /** 調整する灯り。0 から */
  readonly lightIndex: number;
  readonly lightSpin: boolean;
  readonly sheet: Sheet | null;
  readonly gizmo: GizmoMode;
  readonly gizmoSpace: GizmoSpace;
  /** ミラー編集。名前で左右の組になるものへ、同じ編集を反転して加える */
  readonly mirror: boolean;
  readonly view: ViewState;
  /** 変形中の値 */
  readonly transform: string | null;
  readonly pie: OpenPie | null;
  readonly searchOpen: boolean;
  /** パネルの配置 */
  readonly layout: Part;
  /** 画面いっぱいに広げているパネル */
  readonly maximized: string | null;
  /** 折りたたんだパネルの名前 */
  readonly closedPanels: readonly string[];
  readonly physics: boolean;
  readonly physicsSettings: PhysicsSettings;
  /** 「揺らす」と物理テストで使う動き */
  readonly shakeKind: ShakeKind;
  readonly preferences: PreferencesTab | null;
  /** 利用者が変えたキー割り当て */
  readonly keymap: Keymap;
  /** UI全体の大きさ（%） */
  readonly uiScale: number;
  /** 文字の大きさ。標準は12 */
  readonly textSize: number;
  readonly playing: boolean;
  /** モーションを姿勢に当てているか。外しているあいだはレストポーズ */
  readonly motionOn: boolean;
  readonly motion: { readonly name: string; readonly duration: number } | null;
  readonly morphWeights: Readonly<Record<string, number>>;
  /** 確かめるために付けているポーズ。PMXは変えない */
  readonly pose: Pose;
  /** ポーズを付けているあいだ。3Dビューでボーンをつかむと、初期位置ではなくポーズが変わる */
  readonly posing: boolean;
  readonly plugins: readonly PluginEntry[];
  readonly skills: readonly SkillEntry[];
  /** 中身を見せているスキルの名前 */
  readonly shownSkill: string | null;
  /** AIが書いた、保存する前のスキル。open は、中身を見せて直せるようにしているあいだ */
  readonly skillDraft: (SkillDraft & { readonly open: boolean }) | null;
  readonly tool: OpenTool | null;
  readonly trial: Trial | null;
  readonly proposal: Proposal | null;
  readonly previewing: boolean;
  readonly autoApply: boolean;
  readonly chat: readonly ChatMessage[];
  /** AIへの依頼の書きかけ */
  readonly draft: string;
  /** 今の会話で、最後に終わった依頼。edited は、それでモデルが変わったか。null なら、続けられる会話がない */
  readonly finished: { readonly edited: boolean } | null;
  /** 3Dビューで、AIに伝える所を指しているあいだ */
  readonly pointing: boolean;
  /** 次の依頼に添える、指した所 */
  readonly marks: readonly NumberedMark[];
  /** 次の依頼に添える、画面の画像 */
  readonly shots: readonly Shot[];
  /** 次の依頼に添えないもの */
  readonly without: { readonly selection: boolean; readonly view: boolean };
  /** どちらから見ているか */
  readonly looking: string;
  readonly aiBusy: string | null;
  /** MCPでつないだAIが、依頼を受け取りに来たことがあるか */
  readonly outsideAi: boolean;
  readonly connection: "connected" | "offline" | "replaced" | "none";
  readonly serverInfo: ServerInfo | null;
  /** 頼む相手に選んだエージェント。選んだことがなければ空で、agentOf が決める */
  readonly agent: string;
  /** AIが、編集画面の外に触れる許可を求めている */
  readonly permission: { readonly id: string; readonly title: string; readonly detail: string } | null;
  readonly report: PhysicsReport | null;
  readonly missing: readonly string[];
  readonly dialog: "open" | "saveAs" | "openMotion" | "openPose" | "openReference" | null;
  readonly reference: Reference | null;
  /** お手本との差の窓を開いているか */
  readonly referenceOpen: boolean;
  readonly morphOpen: boolean;
  readonly loading: string | null;
  readonly toast: { readonly id: number; readonly text: string; readonly kind: "info" | "error"; readonly action?: ToastAction } | null;
  /** 自動更新の今の状態。デスクトップアプリだけ */
  readonly update: UpdateState | null;
  /** 「このアプリについて」を開いているか */
  readonly about: boolean;
  /** 項目を選んでコピーする画面。all: 初めから、選んだものではなくすべてを対象にする */
  readonly csvDialog: { readonly all: boolean } | null;
  /** つながっているBlender。null なら、つながっていない */
  readonly blender: BridgeStatus | null;
  readonly blenderOpen: boolean;
  readonly theme: "dark" | "light";
  /** 3Dビューの背景の色（#rrggbb）。空なら明るさの設定に合わせる */
  readonly background: string;
  /** 3Dビューで描く奥行きの範囲。null なら自動 */
  readonly clip: ClipRange | null;
}

/** 何通りかの姿を撮って並べた画像。押すと、それを3Dビューに当てる */
export interface Sheet {
  readonly kind: "lights" | "poses" | "faces";
  readonly title: string;
  readonly note: string;
  /** 撮り直すボタンの名前 */
  readonly again: string;
  readonly shots: readonly { readonly name: string; readonly url: string; readonly choose: () => void }[];
  readonly image: Blob;
  readonly chosen: string | null;
  readonly retake: () => Promise<void>;
}
/** 知らせに付けるボタン */
export interface ToastAction { readonly label: string; readonly run: () => void }
export type PreferencesTab = "display" | "view" | "edit" | "physics" | "keys" | "plugins" | "skills";
export const uiScales: readonly number[] = [70, 80, 90, 100, 110, 120, 130, 140, 150, 175, 200];
export const textSizes: readonly number[] = [10, 11, 12, 13, 14, 15, 16];
export const rowHeightFor = (textSize: number) => Math.round(20 * textSize / 12);
const pickFrom = (list: readonly number[], value: number, fallback: number) => (list.includes(value) ? value : fallback);

const layout = readLayout(stored<unknown>("layout", null)) ?? defaultLayout;

/** 一覧に出している対象 */
function listedIn(layout: Part): EditTarget[] {
  return shownAreas(layout).flatMap(({ tab }) => (tab !== null && isEditTarget(tab) ? [tab] : []));
}

let state: EditorState = {
  layout, maximized: null, closedPanels: stored<string[]>("closed-panels", [], allText),
  model: null, source: null, dirty: false, revision: 0, steps: 0, undoScope: stored<UndoScope>("undo-scope", "edits", oneOf<UndoScope>("edits", "hide", "select")), tab: listedIn(layout)[0] ?? "materials", selection: null, textures: [], watching: stored("watch-textures", true), checkLevel: stored<Severity>("check-level", "warning", oneOf(...severities)), textureRevision: 0, hidden: nothingHidden,
  overlays: { bones: false, rigidBodies: false, joints: false, grid: true, wireframe: false, normals: false },
  pickable: [], shading: "material", shadingModel: stored<ShadingModel>("shading-model", "mmd", oneOf<ShadingModel>("mmd", "revivr")),
  shadows: stored<boolean>("shadows", true, (x) => typeof x === "boolean"), lighting: standardLighting, lightName: lightPresets[0].name, savedLights: readSavedLights(), lightOpen: false, lightIndex: 0, lightSpin: false, sheet: null,
  gizmo: stored<GizmoMode>("gizmo", "all", oneOf<GizmoMode>("none", "translate", "rotate", "scale", "all")), gizmoSpace: stored<GizmoSpace>("gizmo-space", "world", oneOf<GizmoSpace>("local", "world")), mirror: stored("mirror", false), view: { view: null, orthographic: false }, transform: null,
  pie: null, searchOpen: false, physics: false, physicsSettings: physicsSettings(stored("physics-settings", physicsPresets.mmd)), shakeKind: stored<ShakeKind>("shake-kind", "body", oneOf(...shakeKinds)), preferences: null, playing: false, motionOn: true, motion: null, morphWeights: {}, pose: restPose, posing: false,
  plugins: [{ file: null, code: "", info: pluginInfo(builtinPlugin), error: null, on: true }], skills: [], shownSkill: null, skillDraft: null, tool: null, trial: null,
  proposal: null, previewing: true, autoApply: stored("auto-apply", false), agent: stored("ai-agent", ""), permission: null, chat: [], draft: "", finished: null, pointing: false, marks: [], shots: [], without: nothingWithout, looking: lookWords({ yaw: 0, pitch: 0 }), aiBusy: null, outsideAi: false,
  connection: "none", serverInfo: null, report: null, missing: [], dialog: null, reference: null, referenceOpen: false, morphOpen: false, csvDialog: null, blender: null, blenderOpen: false, loading: null, toast: null, update: null, about: false,
  clip: null, background: stored("view-background", "", (v) => v === "" || /^#[0-9a-f]{6}$/.test(v)), theme: stored<"dark" | "light">("theme", "dark", oneOf<"dark" | "light">("dark", "light")), keymap: readKeymap(stored<unknown>("keymap", {})), uiScale: pickFrom(uiScales, stored("ui-scale", 100), 100), textSize: pickFrom(textSizes, stored("text-size", 12), 12),
};
const listeners = new Set<() => void>();
export const getState = () => state;
function set(next: Partial<EditorState>): void {
  if (next.dirty !== undefined && next.dirty !== state.dirty) desktop?.setDirty(next.dirty);
  state = { ...state, ...next };
  for (const l of listeners) l();
}
export function useEditor<T>(selector: (s: EditorState) => T): T {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => selector(state));
}

let doc: PmxDocument<Seen> | null = null;
export const getHistory = () => ({ past: doc?.history ?? [], future: doc?.future ?? [] });
export let stage: Stage;
/** お手本モデルを見せる、もう1つの画面 */
let besideStage: Stage | null = null;
/** 見え方の設定をそろえる画面 */
const viewports = () => (besideStage ? [stage.viewport, besideStage.viewport] : [stage.viewport]);
function dress(v: Stage["viewport"]): void {
  v.setTheme(state.theme, backgroundRgb());
  v.setShading(state.shading);
  v.setShadingModel(state.shadingModel);
  v.setLighting(state.lighting);
  v.setLightSpin(state.lightSpin);
  v.setShadows(state.shadows);
  for (const [name, on] of Object.entries(state.overlays)) v.setOverlay(name as Overlay, on);
}

let serial = 0;
export function toast(text: string, kind: "info" | "error" = "info", action?: ToastAction): void {
  const id = ++serial;
  set({ toast: { id, text, kind, action } });
  // 読む量と、押すボタンがあるかに合わせて長く出す
  setTimeout(() => { if (state.toast?.id === id) closeToast(); }, (kind === "error" ? 7000 : 3000) + (action ? 4000 : 0) + (text.split("\n").length - 1) * 2000);
}
export const closeToast = () => set({ toast: null });
/** 今した編集の結果を知らせ、すぐ戻せるようにする。次の編集をすると消える。 */
export const toastDone = (text: string): void => toast(text, "info", { label: "元に戻す", run: undo });
const report = (e: unknown) => toast(e instanceof Error ? e.message : String(e), "error");
/** 失敗を利用者に知らせて終える。 */
export function attempt(run: () => void | Promise<void>): void {
  try { void Promise.resolve(run()).catch(report); } catch (e) { report(e); }
}

// ---- 起動 ----

let stageStarted: () => void;
/** 3Dビューができると解決する */
const stageReady = new Promise<void>((done) => { stageStarted = done; });
export function startStage(container: HTMLElement): () => void {
  stage = new Stage(container);
  stage.setPhysicsSettings(state.physicsSettings);
  const v = stage.viewport;
  dress(v);
  watchGestures();
  v.onPick = onPick;
  v.onGizmo = onGizmo;
  v.onBox = onBox;
  v.brushRadius = stored("brush-radius", 40);
  v.onMenu = (event) => {
    if (state.pointing) { setPointing(false); return; }
    if (!state.model) return;
    // 選んでいないものの上なら、それを選んでからメニューを出す。何もない所では、今の選択のまま
    const hit = pickedNow(v.pickToSelect(event.clientX, event.clientY, state.pickable)), s = state.selection;
    if (hit) selectParts(chosenOf(s, hit.target).includes(hit.index) ? leadBy(s, hit.target)! : makeSelection(hit.target, { [hit.target]: [hit.index] }));
    openPie("action", event.clientX, event.clientY, null);
  };
  v.onTransform = (transform) => set({ transform });
  v.onViewState = (view) => set({ view });
  v.onLook = (look) => { const looking = lookWords(look); if (looking !== state.looking) set({ looking }); };
  v.setGizmo(state.gizmo, state.gizmoSpace);
  v.onLight = onLight;
  stageStarted();
  return () => v.dispose();
}
/** お手本モデルの画面を始める。つかむことも選ぶこともできず、視点だけが動く */
export function startBeside(container: HTMLElement, { model, source }: Reference): () => void {
  const beside = besideStage = new Stage(container);
  dress(beside.viewport);
  beside.setPhysicsSettings(state.physicsSettings);
  attempt(async () => {
    const loading = beside.load(model, source);
    stage.viewport.pairWith(beside.viewport);
    stage.viewport.frameAll();
    if (state.physics) await beside.setPhysics(true);
    await loading;
    if (besideStage === beside && source.missing.size > 0) toast(`お手本モデルのテクスチャ${source.missing.size}個が見つからないか、読めません`, "error");
  });
  return () => { if (besideStage === beside) besideStage = null; beside.dispose(); };
}
/** 閉じるときは null */
export function setReference(reference: Reference | null): void {
  set({ reference, dialog: null, ...(reference ? {} : { referenceOpen: false }) });
  watchReference(reference);
}
/** 開いているお手本の、モデルだけを新しくする。視点は変えない */
export async function updateReference(reference: Reference): Promise<void> {
  const beside = besideStage;
  set({ reference });
  if (!beside) return;
  const loading = beside.load(reference.model, reference.source);
  stage.viewport.pairWith(beside.viewport);
  await loading;
}
export const reloadReferenceTextures = async (paths: readonly string[]): Promise<void> => besideStage?.viewport.reloadTextures(paths);
export const setReferenceOpen = (referenceOpen: boolean): void => set({ referenceOpen });
export const setMorphOpen = (morphOpen: boolean): void => set({ morphOpen });

export function startConnection(initial: string | null): void {
  if (!serverAvailable) return;
  // AIからの依頼は、3Dビューができてから受ける
  void stageReady.then(() => connect(handleRemote, (connection) => set({ connection })));
  const ahead = initial && /\.pmx$/i.test(initial) ? readFile(initial) : undefined;
  // 失敗は、openPath が受け取って知らせる
  ahead?.catch(() => {});
  attempt(async () => {
    const restored = await offerRecovery().catch((e) => { report(e); return null; });
    if (initial && initial !== restored) await openPath(initial, ahead);
    desktop?.onOpen((path) => attempt(() => openPath(path)));
  });
  if (!desktop) return;
  desktop.setTheme(state.theme);
  desktop.onBeforeClose(commitInput);
  desktop.onSaveAndClose(() => attempt(async () => { await save(); if (!state.dirty) desktop!.close(); }));
  desktop.updates.onChange(onUpdate);
}
/** このPCに入っているエージェントを探す。 */
export const findAi = async (): Promise<void> => set({ serverInfo: await getStatus() });

/** 書きかけの欄を確定する。選択やモデルが変わる前に呼び、入力が別の要素に入るのを防ぐ。 */
export function commitInput(): void {
  const el = document.activeElement;
  if (el instanceof HTMLElement && el.closest(".inspector, .field, .texture-detail")) el.blur();
}

// ---- 開く・保存 ----

/** 今のモデルを閉じてよいか。保存していない編集があれば、どうするかを尋ねる。 */
async function mayDiscard(): Promise<boolean> {
  commitInput();
  if (!state.dirty) return true;
  const answer = await choose("今のモデルに、保存していない編集があります。", ["保存して開く", "保存せずに開く", "キャンセル"]);
  if (answer === 0) await save();
  return answer === 1 || (answer === 0 && !state.dirty);
}

/** 落とされたPMXの開き方を尋ねる。開いているモデルがなければ、尋ねない。null: やめる */
async function askHowToOpen(name: string): Promise<"model" | "reference" | null> {
  commitInput();
  if (!state.model) return "model";
  const opens = state.dirty ? ["保存して開く", "保存せずに開く"] : ["開く"], unsaved = state.dirty ? "\n今のモデルに、保存していない編集があります。" : "";
  const answer = await choose(`「${name}」を開きます。${unsaved}`, [...opens, "お手本として開く", "キャンセル"]);
  if (answer === opens.length) return "reference";
  if (answer > opens.length) return null;
  if (state.dirty && answer === 0) { await save(); if (state.dirty) return null; }
  return "model";
}

export const recentFiles = () => stored<string[]>("recent", [], allText);
const forget = (path: string) => store("recent", recentFiles().filter((p) => p !== path));
const remember = (path: string) => store("recent", [path, ...recentFiles().filter((p) => p !== path)].slice(0, 12));

/** ahead: 先に読み始めておいた中身。agreed: 今のモデルを閉じてよいと、もう答えてもらった */
export async function openPath(path: string, ahead?: ReturnType<typeof readFile>, agreed = false): Promise<void> {
  if (/\.pmd$/i.test(path)) throw new Error("PMDには対応していません。PMX Editor などでPMXに変換してください");
  if (/\.vmd$/i.test(path)) { loadMotion((await readFile(path)).bytes, fileName(path)); return; }
  if (/\.vpd$/i.test(path)) { loadPose((await readFile(path)).bytes, fileName(path)); return; }
  const opened = await loadModel(fileName(path), async () => {
    const { bytes, mtime } = await (ahead ?? readFile(path)).catch((e) => {
      if (!(e instanceof ApiError) || e.code !== "not-found" || !recentFiles().includes(path)) throw e;
      forget(path);
      throw new Error(`${e.message}\n「最近使ったモデル」から外しました`);
    });
    if (canConvert(path)) return convert(fileName(path), bytes, fileName(folderOf(path)), (await listDir(folderOf(path))).entries.map((e) => e.name), fileSource(path, mtime));
    return { bytes, source: fileSource(path, mtime) };
  }, agreed);
  if (opened) remember(path);
}

/** ほかの形式を、まだ保存していないPMXにする。 */
async function convert(name: string, bytes: Uint8Array, folder: string, siblings: readonly string[], original: ModelSource): Promise<Opened> {
  const { model, files, notes } = await convertModel(name, bytes, siblings, folder).catch((e) => { throw notOpened(name, e); });
  return { bytes: writePmx(model), source: convertedSource(`${convertedName(name, folder)}.pmx`, original, files), notes: notes.map((n) => `${n.level === "warning" ? "注意: " : ""}${n.text}`) };
}
/** 変換できるファイルのうち、開くもの。同じモデルの文字版（.mesh.ascii）は、ほかになければ使う */
const convertible = (names: readonly string[]): string[] => { const all = names.filter(canConvert), main = all.filter((n) => !/\.ascii$/i.test(n)); return main.length > 0 ? main : all; };

/** デスクトップアプリに落とされたファイルかフォルダー。場所が分かるので、そのまま上書き保存できる。 */
export async function openDroppedPath(path: string): Promise<void> {
  const open = async (file: string) => {
    if (!/\.pmx$/i.test(file)) { await openPath(file); return; }
    const how = await askHowToOpen(fileName(file));
    if (how === "reference") await openReference(file); else if (how) await openPath(file, undefined, true);
  };
  if (/\.(pmx|pmd|vmd|vpd)$/i.test(path) || canConvert(path)) { await open(path); return; }
  const inside = await listDir(path).catch((e) => { throw e instanceof ApiError && e.code === "bad-path" ? new Error("PMX、VRM、XPS、VMD、VPDのファイルか、モデルのフォルダーを落としてください") : e; });
  const files = inside.entries.filter((e) => e.kind === "file").map((e) => e.path), pmx = files.filter((p) => /\.pmx$/i.test(p)), models = pmx.length > 0 ? pmx : convertible(files);
  if (models.length === 1) { await open(models[0]); return; }
  const chosen = await desktop!.chooseFile("model", path);
  if (chosen) await open(chosen);
}

export async function openDropped(files: ReadonlyMap<string, File>): Promise<void> {
  const names = [...files.keys()];
  const vmd = names.find((n) => /\.vmd$/i.test(n)), vpd = names.find((n) => /\.vpd$/i.test(n)), pmx = names.filter((n) => /\.pmx$/i.test(n)).sort((a, b) => a.length - b.length);
  const [other] = convertible(names);
  if (pmx.length === 0 && other !== undefined) {
    const folder = other.slice(0, other.lastIndexOf("/") + 1);
    await loadModel(fileName(other), async () => convert(fileName(other), new Uint8Array(await files.get(other)!.arrayBuffer()), fileName(folder.slice(0, -1)),
      names.filter((n) => n.startsWith(folder) && !n.slice(folder.length).includes("/")).map(fileName), droppedSource(other, files)));
    return;
  }
  if (pmx.length === 0) {
    if (vmd) { loadMotion(new Uint8Array(await files.get(vmd)!.arrayBuffer()), fileName(vmd)); return; }
    if (vpd) { loadPose(new Uint8Array(await files.get(vpd)!.arrayBuffer()), fileName(vpd)); return; }
    throw new Error(names.some((n) => /\.pmd$/i.test(n)) ? "PMDには対応していません。PMX Editor などでPMXに変換してください" : "PMX、VRM、XPS、VMD、VPDのファイルが見つかりません");
  }
  if (pmx.length > 1) toast(`PMXが${pmx.length}個ありました。「${pmx[0]}」を開きます`);
  const how = await askHowToOpen(fileName(pmx[0]));
  if (how === "reference") await openDroppedReference(files);
  if (how !== "model") return;
  await loadModel(pmx[0], async () => ({
    bytes: new Uint8Array(await files.get(pmx[0])!.arrayBuffer()), source: droppedSource(pmx[0], files),
  }), true);
}

/** 最後に頼まれた読み込みの番号。読んでいる間に別のモデルを頼まれたら、前のものは捨てる */
let opening = 0;
interface Opened {
  readonly bytes: Uint8Array;
  readonly source: ModelSource;
  /** ほかの形式から変換したとき。何をしたか。まだ保存していない扱いにする */
  readonly notes?: readonly string[];
  /** 控えから復元したとき。まだ保存していない扱いにする。note: PMXに入らない編集の控え、saved: 元のファイルの中身（どちらも、なければ null） */
  readonly restored?: { readonly note: string | null; readonly saved: Uint8Array | null };
}
/** 開いたら true */
async function loadModel(name: string, read: () => Promise<Opened>, agreed = false): Promise<boolean> {
  if (!agreed && !await mayDiscard()) return false;
  const id = ++opening, before = doc?.model;
  set({ loading: name });
  try {
    const { bytes, source, restored, notes } = await read(), opened = parse(name, bytes);
    const problems: string[] = [];
    const files = await Promise.all(besides.map(async ([key, kind]) => {
      const failed = (e: unknown) => { problems.push(`${kind.name}（${kind.path(source.name)}）を読めないため、${kind.holds}は出ません。${(e as Error).message}`); return null; };
      const text = await kind.read(source).then((x) => x.text, failed);
      return { key, text, load: (model: PmxModel) => { try { return text === null ? model : kind.load(model, text); } catch (e) { failed(e); return model; } } };
    }));
    const plain = restored?.saved ? parse(name, restored.saved) : restored ? { ...opened, materials: [] } : opened, onDisk = files.reduce((m, x) => x.load(m), markMaterials(plain));
    const model = restored ? recallMaterials(onDisk, opened, restored.note) : onDisk, saved = restored && !restored.saved ? model : onDisk;
    await saving;
    await stageReady;
    // 読んでいる間に編集されていたら、もう一度尋ねる
    if (doc?.model !== before && !await mayDiscard()) return false;
    if (id !== opening) return false;
    settleProposal("rejected", "別のモデルが開かれました");
    set({ trial: null });
    dropAttachments();
    setPosing(false);
    current = null;
    posedFrom = null;
    doc = new PmxDocument(model, restored || notes ? null : model);
    beside = Object.fromEntries(files.map(({ key, text }) => [key, { base: saved, text, file: text }])) as typeof beside;
    savedModel = saved;
    doc.subscribe(onDocumentChange);
    receiver.reset();
    set({
      model, source, dirty: doc.dirty, revision: state.revision + 1, selection: null, textures: [], hidden: nothingHidden, playing: false,
      morphWeights: {}, pose: restPose, report: null, missing: [], dialog: null, loading: null,
    });
    if (!restored) syncRecovery();
    document.title = `${source.name} - ${appName}`;
    shown = model;
    forgetHeld();
    const loading = stage.load(model, withHeld(source));
    useClip(clipOf(source));
    syncWatch();
    if (state.motion) set({ motion: { ...state.motion, duration: stage.duration } });
    await loading;
    if (state.source === source) {
      if (notes) { syncMissing(source); toast(["PMXに変換して開きました。まだ保存していません", ...notes].join("\n")); } else noteMissing(source);
    }
    if (problems.length > 0) toast(problems.join("\n"), "error");
    return true;
  } finally {
    if (id === opening) set({ loading: null });
  }
}
export function parse(name: string, bytes: Uint8Array): PmxModel {
  try { return readPmx(bytes); } catch (e) { throw notOpened(name, e); }
}
const notOpened = (name: string, e: unknown) => (e instanceof PmxFormatError ? new Error(`「${name}」を開けません。${e.message}`) : e);
/** 読めなかったテクスチャを、今のモデルが使うものに限って状態に移す。 */
function syncMissing(source: ModelSource): void {
  if (state.source === source) set({ missing: state.model!.textures.filter((path) => source.missing.has(path)) });
}
function noteMissing(source: ModelSource): void {
  syncMissing(source);
  if (state.missing.length === 0) return;
  toast(`テクスチャ${state.missing.length}個が見つからないか、読めません`, "error", { label: "見る", run: () => showTextures(state.model!.textures.flatMap((path, i) => (source.missing.has(path) ? [i] : []))) });
}

/** モデルの隣に置く、PMXに入らない情報のファイル。text は中身で、ファイルがなければ null */
interface BesideKind {
  readonly name: string;
  readonly path: (modelPath: string) => string;
  /** source を開いた場所にあるものと、保存先にあるもの */
  readonly read: (source: ModelSource) => Promise<MetaFile>;
  readonly readAt: (modelPath: string) => Promise<MetaFile>;
  readonly load: (model: PmxModel, text: string) => PmxModel;
  readonly write: (text: string | null, base: PmxModel, model: PmxModel) => string | null;
  readonly needed: (model: PmxModel) => boolean;
  readonly blank: string;
  readonly bytes: (text: string) => Uint8Array<ArrayBuffer>;
  /** 読めないとき、何が出ないか。何を外せば保存できるか */
  readonly holds: string;
}
const besideKinds = {
  meta: {
    name: "メタ情報", path: metaPath, read: (source) => source.meta(), readAt: readMetaFile, load: readMeta, write: writeMeta, needed: needsMeta,
    blank: blankMeta, bytes: (text) => new TextEncoder().encode(text), holds: "材質タイプ、合成、発光の指定",
  },
  effects: {
    name: "MMDエフェクトの割り当て", path: effectsPath, read: (source) => source.effects(), readAt: readEffectsFile, load: readEffects, write: writeEffects, needed: needsEffects,
    blank: blankEffects, bytes: rawToEffects, holds: "エフェクトの割り当て",
  },
} satisfies Record<string, BesideKind>;
const besides = Object.entries(besideKinds) as [keyof typeof besideKinds, BesideKind][];

/**
 * 隣のファイルのもと。保存のたびに、開いたときの中身から今のモデルまでの変化をまとめて当てる。
 * 前の保存で除いた情報も、材質を元に戻して保存すれば戻る。
 */
interface BesideBase {
  /** 中身（なければ null）と、それと対になるモデル */
  readonly text: string | null;
  readonly base: PmxModel;
  /** 最後に読むか書くかした、ファイルの中身。違っていれば、ほかのアプリが書き換えている */
  readonly file: string | null;
}
let beside: Record<keyof typeof besideKinds, BesideBase>;
/** 最後に保存したモデル */
let savedModel: PmxModel;

/** 今のモデルに合わせた、隣のファイルの中身。file は今のファイルの中身。ほかのアプリが書き換えていれば、それをもとにし直す */
function besideFor(key: keyof typeof besideKinds, model: PmxModel, file: string | null): string | null {
  const kind: BesideKind = besideKinds[key];
  if (file !== beside[key].file) beside = { ...beside, [key]: { text: file, base: savedModel, file } };
  try { return kind.write(beside[key].text, beside[key].base, model); } catch (e) {
    if (!isBesideError(e)) throw e;
    // 読めないファイルは壊さない。書くものがなければ、そのままでよい
    if (!kind.needed(model)) return file;
    throw new Error(`${kind.name}（${kind.path(state.source!.name)}）を用意できないため、保存しませんでした。直すか、ファイルを別の場所へ移すか、${kind.holds}をすべて外してください。${e.message}`);
  }
}
const isBesideError = (e: unknown): e is Error => e instanceof MetaError || e instanceof EffectsError;

interface BesidePlan { readonly key: keyof typeof besideKinds; readonly kind: BesideKind; readonly text: string | null; readonly write: boolean; readonly mtime: string }
/** target の隣に書くもの。PMXより先に用意し、PMXだけが書き換わるのを防ぐ。 */
const planBesides = (source: ModelSource, target: string, model: PmxModel, refuse: boolean): Promise<BesidePlan[]> => Promise.all(besides.map(async ([key, kind]) => {
  const now = await kind.read(source), next = besideFor(key, model, now.text);
  const there = target === source.path ? now : await kind.readAt(target);
  if (refuse && target !== source.path && there.text !== null) throw new Error(`${fileName(kind.path(target))} がすでにあります。別の名前で保存してください`);
  // 前からあるファイルは、残すとこのモデルに当たってしまう
  const text = next ?? (there.text === null ? null : kind.blank);
  return { key, kind, text, write: text !== there.text, mtime: there.mtime };
}));

let saving: Promise<unknown> = Promise.resolve();
/**
 * 保存する。続けて頼まれても1つずつ行い、その間は別のモデルに替わらない。
 * existing は、開いているのとは別のファイルがすでにあるときの扱い。
 */
export function save(path?: string, existing: "ask" | "overwrite" | "refuse" = "ask"): Promise<string | null> {
  commitInput();
  const run = saving.then(() => saveNow(path, existing));
  saving = run.catch(() => {});
  return run;
}
export function download(name: string, content: BlobPart): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content]));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
/** 配布物に入れてある、Blenderのアドオンを書き出す（tools/build.mjs が作る） */
export async function saveAddon(): Promise<void> {
  const file = "pmxforge_bridge.zip", got = await fetch(`/${file}`);
  if (!got.ok || got.headers.get("content-type")?.includes("html")) throw new Error("アドオンが見つかりません。npm run build で作ってください");
  download(file, await got.arrayBuffer());
}
async function saveNow(path: string | undefined, existing: "ask" | "overwrite" | "refuse"): Promise<string | null> {
  await heldWritten();
  const { source } = state, now = doc;
  if (!now || !source) return null;
  const model = now.model, target = path ?? source.path, same = target === source.path;
  if (same && target !== null && !now.dirty) { toast("変更はありません"); return target; }
  if (target === null) {
    if (serverAvailable) { setDialog("saveAs"); return null; }
    const next = await Promise.all(besides.map(async ([key, kind]) => ({ kind, text: besideFor(key, model, (await kind.read(source)).text) })));
    download(source.name, writePmx(model));
    for (const { kind, text } of next) if (text !== null) download(kind.path(source.name), kind.bytes(text));
    savedModel = model;
    now.markSaved(model);
    if (source.converted?.images.size) toast("PMXだけを保存しました。画像も保存するには、アプリで開いてください", "error");
    return source.name;
  }
  const { converted } = source;
  if (converted) {
    const clashes = await clashingImages(target, converted.images);
    if (clashes.length > 0) throw new Error(`同じ名前の別の画像（${clashes[0]}${clashes.length > 1 ? ` など${clashes.length}個` : ""}）がすでにあるため、保存しませんでした。別のフォルダーに保存してください`);
  }
  const plans = await planBesides(source, target, model, existing === "refuse"), bytes = writePmx(model);
  let mtime: string;
  try {
    mtime = await writeFile(target, bytes, same ? source.mtime : existing === "overwrite" ? null : "0", !same || !source.backedUp);
  } catch (e) {
    if (!(e instanceof ApiError) || e.code !== "conflict") throw e;
    if (existing === "refuse") throw new Error(same ? e.message : "同じ名前のファイルがあります。AIが保存できるのは、開いているファイルか、新しい名前のファイルだけです");
    const question = same ? "ファイルが他のアプリで変更されています。上書きしますか？" : "同じ名前のファイルがあります。上書きしますか？";
    if (!await ask(`${question}\n元のファイルは .bak として残します。`, "上書きする")) return null;
    mtime = await writeFile(target, bytes, null, true);
  }
  if (same) Object.assign(source, { mtime, backedUp: true });
  const backedUp = new Set(same ? source.besideBackedUp : []), wrote = plans.filter((x) => x.write);
  for (const { key, kind, text, mtime } of wrote) {
    const path = kind.path(target);
    try { await writeFile(path, kind.bytes(text!), mtime, !backedUp.has(path)); } catch (e) {
      // 元に戻しても、ファイルのPMXとは違うので、必ず保存し直せるようにする
      if (same) now.markSaved(null);
      throw new Error(`PMXは保存しましたが、${kind.name}（${fileName(path)}）を保存できませんでした。${(e as Error).message}`);
    }
    backedUp.add(path);
    if (same) { beside = { ...beside, [key]: { ...beside[key], file: text } }; source.besideBackedUp?.add(path); }
  }
  beside = Object.fromEntries(plans.map(({ key, text }) => [key, { ...beside[key], file: text }])) as typeof beside;
  savedModel = model;
  let copied = "";
  if (!same) {
    // 写さなければ、テクスチャは開いたときの場所から読み続けるので、今の表示は変わらない
    if (source.base && existing !== "refuse") copied = await offerTextures(source.base, target, model.textures);
    const files = converted ? fileSource(target, mtime) : source;
    if (converted) { copied = await placeImages(converted, target, model.textures); converted.settle(files); }
    const next: ModelSource = { ...source, base: files.base, watch: files.watch, converted: undefined, path: target, name: fileName(target), mtime, backedUp: true, meta: () => readMetaFile(target), effects: () => readEffectsFile(target), besideBackedUp: backedUp };
    set({ source: next, dialog: null });
    syncWatch();
    if (state.clip) setClip(state.clip);
    document.title = `${next.name} - ${appName}`;
    remember(target);
  }
  const near = [model.info, ...model.materials].some(({ effect }) => effect !== "" && effect !== "none" && !/^([a-z]:|[\\/])/i.test(effect));
  if (!same && source.path && near && folderOf(source.path) !== folderOf(target)) copied += "。エフェクト（.fx）のファイルはコピーしていません。モデルと同じ配置でコピーしてください";
  now.markSaved(model);
  toast(`保存しました${wrote.map(({ kind }) => `。${kind.name}は ${fileName(kind.path(target))} に書きました`).join("")}${copied}`);
  return target;
}
/** 変換したモデルの画像を、保存先に置く。なければ絵が出ないので、尋ねずに置く。結果を文にして返す。 */
async function placeImages({ from, images }: Converted, target: string, textures: readonly string[]): Promise<string> {
  try {
    const written = await writeImages(target, images), near = textures.filter((t) => !images.has(t));
    if (from === null) return `。テクスチャ${written}個を書きました${near.length > 0 ? `。${near.length}個は、元のフォルダーからコピーしてください` : ""}`;
    if (near.length === 0 || folderOf(from) === folderOf(target)) return written > 0 ? `。テクスチャ${written}個を書きました` : "";
    const { copied, missing, failed } = await copyTextures(from, target, near), lost = missing.length + failed.length;
    return `。テクスチャ${written + copied}個を書きました${lost > 0 ? `。${lost}個はコピーできませんでした` : ""}`;
  } catch (e) { return `。テクスチャを書けませんでした。${(e as Error).message}`; }
}
/** 別のフォルダーに保存したとき、テクスチャも写すかを尋ねる。写したら、そこから読むようにする。結果を文にして返す。 */
async function offerTextures(base: { path: string }, target: string, textures: readonly string[]): Promise<string> {
  if (textures.length === 0 || folderOf(base.path) === folderOf(target)) return "";
  if (!await askToCopy()) return "。テクスチャは元のフォルダーのままです";
  const { copied, existing, missing, failed } = await copyTextures(base.path, target, textures), lost = missing.length + failed.length;
  base.path = target;
  return `。テクスチャ${copied}個をコピーしました${existing > 0 ? `（${existing}個はすでにありました）` : ""}${lost > 0 ? `。${lost}個はコピーできませんでした` : ""}`;
}
const askToCopy = async () => await choose("モデルを保存しました。テクスチャも、新しいフォルダーにコピーしますか？\nコピーしないと、このモデルを次に開いたとき、テクスチャが出ません。すでにあるファイルは書き換えません。", ["コピーする", "コピーしない"]) === 0;

// ---- 編集の控え ----

let slotTimer: ReturnType<typeof setTimeout> | undefined, waitingSince = 0, kept = false;
/** 控えを取った（か、これから取る）編集 */
let slotFor: { readonly model: PmxModel; readonly saved: PmxModel } | null = null;
/** 書くのと消すのが入れ替わらないように、順に行う。控えを取れなくても、編集は続けられる */
let slotWork: Promise<unknown> = Promise.resolve();
const queueSlot = (run: () => Promise<unknown>) => { slotWork = slotWork.then(run).catch(() => {}); };
/** 保存していない編集があれば、手が止まったときに控えを取る。手が止まらなくても、1分に1度は取る。なくなれば、控えを消す。 */
function syncRecovery(): void {
  // 隠す・選ぶだけなら、控えの中身は変わらない
  if (doc!.dirty && slotFor?.model === doc!.model && slotFor.saved === savedModel) return;
  clearTimeout(slotTimer);
  slotFor = null;
  if (!doc!.dirty) {
    waitingSince = 0;
    if (kept) queueSlot(recovery.clear);
    kept = false;
    return;
  }
  const path = state.source?.path;
  if (!serverAvailable || !path) return;
  slotFor = { model: doc!.model, saved: savedModel };
  waitingSince ||= Date.now();
  slotTimer = setTimeout(() => {
    waitingSince = 0;
    kept = true;
    const { model } = doc!;
    queueSlot(() => recovery.write(path, writePmx(model), noteMaterials(savedModel, model)));
  }, Math.max(0, Math.min(15_000, waitingSince + 60_000 - Date.now())));
}
/** 前回の控えが残っていれば、復元するかを尋ねる。復元したら、元のファイルの場所を返す。 */
async function offerRecovery(): Promise<string | null> {
  const found = await recovery.find();
  if (!found) return null;
  const { path, name, savedAt } = found, when = new Date(savedAt).toLocaleString("ja-JP", { dateStyle: "medium", timeStyle: "short" });
  if (await choose(`前回、保存する前に終わった編集が残っています。\n\n${name}（${when}の状態）`, ["復元する", "復元せずに消す"], 0) !== 0) { await recovery.clear(); return null; }
  const opened = await loadModel(name, async () => {
    const saved = await readFile(path).catch(() => null);
    return { bytes: await recovery.read(), source: fileSource(path, saved?.mtime ?? "0"), restored: { note: await recovery.readNote(), saved: saved?.bytes ?? null } };
  });
  if (!opened) return null;
  kept = true;
  toast("復元しました。まだ保存していません");
  return path;
}

export function loadMotion(bytes: Uint8Array, name: string): void {
  const matched = stage.loadMotion(bytes);
  leavePosing();
  set({ motion: { name, duration: stage.duration }, dialog: null });
  if (matched.bones + matched.morphs === 0) toast("このモデルで動くボーンやモーフがありません", "error");
  setPlaying(true);
}
export function clearMotion(): void {
  stage.clearMotion();
  set({ motion: null, playing: false });
}

// ---- 編集 ----

function onDocumentChange(): void {
  if (!doc) return;
  const before = state.model!, model = doc.model;
  syncRecovery();
  if (before === model) { set({ dirty: doc.dirty, steps: state.steps + 1 }); return; }
  set({
    steps: state.steps + 1, model, dirty: doc.dirty, revision: state.revision + 1, report: null, trial: null, toast: state.toast?.action ? null : state.toast,
    selection: remapSelection(before, model, state.selection), textures: followItems(before, model, "textures", state.textures), hidden: followHidden(before, model, state.hidden), pose: followPose(before, model, state.pose),
  });
  if (state.marks.length > 0) set({ marks: followMarks(before, model, state.marks) });
  if (current) current = { ...current, marks: followMarks(before, model, current.marks) };
  if (state.proposal) refreshProposal();
  syncStage();
  syncWatch();
  const { source } = state, known = new Set(before.textures);
  if (source && before.textures !== model.textures) void writeHeld(model, source).then(async (errors) => {
    if (errors.length > 0) toast(`お手本のテクスチャを、モデルのフォルダーに書けませんでした。${errors[0]}${errors.length > 1 ? `（ほか${errors.length - 1}個）` : ""}`, "error");
    await Promise.all(model.textures.filter((path) => !known.has(path)).map((path) => source.load(path)));
    syncMissing(source);
  });
}

/** 追加や並べ替えで番号がずれても、同じ要素を選んだまま、隠したままにする。 */
function remapSelection(before: PmxModel, after: PmxModel, s: Selection | null): Selection | null {
  return s && makeSelection(s.target, Object.fromEntries(partsOf(s).map(([target, indices]) => [target, followItems(before, after, target, indices)])));
}
const followHidden = (before: PmxModel, after: PmxModel, hidden: Hidden): Hidden =>
  mapHidden((target) => (before[target] === after[target] || hidden[target].size === 0 ? hidden[target] : new Set(followItems(before, after, target, hidden[target]))));

export function displayedModel(): PmxModel | null {
  if (state.proposal && state.previewing && !state.proposal.broken) return applyCommands(state.model!, proposed(state.proposal));
  return state.trial && !state.proposal ? state.trial.model : state.model;
}
/** 3Dビューに今出ているモデル */
let shown: PmxModel | null = null;
/** 3Dビューで指した番号を、編集しているモデルの番号に直す。変更案で加わったものは除く */
const fromView = (target: Collection, indices: readonly number[]): readonly number[] =>
  (shown && state.model && shown !== state.model ? followItems(shown, state.model, target, indices) : indices);
function syncStage(): void {
  const model = shown = displayedModel();
  if (!model) return;
  const bones = stage.model?.bones;
  stage.show(model);
  if (bones !== model.bones) stage.setPose(followPose(state.model!, model, state.pose), false);
  showHidden(hideTargets);
  // 道具が加えたものは、ふだん隠していても試しに見せる
  const { trial, overlays } = state, trying = trial !== null && model === trial.model;
  for (const name of ["bones", "rigidBodies", "joints"] as const) {
    stage.viewport.setOverlay(name, overlays[name] || (trying && (trial.select?.target === name || model[name].length !== state.model![name].length)));
  }
  showSelection();
  showMarks();
}
/** 提案を試しに表示している間は、番号をそのモデルに合わせる */
function showHidden(targets: readonly PickTarget[]): void {
  const model = displayedModel()!, hidden = followHidden(state.model!, model, state.hidden), chosen = new Set(chosenOf(state.selection, "bones"));
  // ポーズを付けているあいだは、MMDで操作できるボーンだけを出す
  const aids = posesBones() ? new Set([...hidden.bones, ...model.bones.flatMap((b, i) => (canPose(b) || chosen.has(i) ? [] : [i]))]) : hidden.bones;
  for (const target of targets) stage.viewport.setHidden(target, target === "bones" ? aids : hidden[target]);
}

/** 3Dビューのボーンが、ポーズを付けるためのものになっているか。ほかの対象を見ているあいだは、ふだんの編集をする */
const posesBones = () => state.posing && state.tab === "bones" && shown === state.model;

/** ミラー編集で、選択に合わせて一緒に変わる要素。両方が選ばれている組では、従う側 */
export function mirroredItems({ model, selection: s, mirror } = state, target = s?.target): number[] {
  if (!mirror || !model || !s || !target || !isMovable(target)) return [];
  const indices = chosenOf(s, target), pairs = sidePairs(model, target), chosen = new Set(indices);
  return indices.filter((i) => pairs[i] >= 0 && (!chosen.has(pairs[i]) || leadsPair(model, target, i, pairs[i]))).map((i) => pairs[i]);
}
/** 画像を落とす先の材質を、選んだときと同じように目立たせる。null で元に戻す */
export function showDropTarget(material: number | null): void {
  if (material === null || !shown || !state.model) { showSelection(); return; }
  stage.viewport.setSelection({ target: "materials", indices: followItems(state.model, shown, "materials", [material]) });
}
/** 3Dビューの、その位置に見えている材質。なければ null */
export const materialAt = (x: number, y: number): number | null => {
  const hit = stage.viewport.pickSurface(x, y);
  return hit === null ? null : fromView("materials", [hit])[0] ?? null;
};
function showSelection(): void {
  const { model, selection, trial, gizmo, gizmoSpace } = state, apart = shown !== null && model !== null && shown !== model;
  // 変更案を見せているあいだは、つかんで動かせないようにする。動かしても、案のほうは変わらないため
  stage.viewport.setGizmo(apart ? "none" : gizmo, gizmoSpace);
  stage.viewport.setPosing(posesBones());
  if (state.posing) showHidden(["bones"]);
  if (!apart) { stage.viewport.setSelection(selection, Object.fromEntries(movables.map((target) => [target, mirroredItems(state, target)]))); return; }
  const chosen = trial && shown === trial.model && trial.select && trial.select.target !== "textures" ? { target: trial.select.target, indices: trial.select.indices } : remapSelection(model, shown!, selection);
  stage.viewport.setSelection(chosen);
}
export const setPlugins = (plugins: readonly PluginEntry[]) => set({ plugins });
export const setSkills = (skills: readonly SkillEntry[]) => set({ skills });
export const showSkill = (shownSkill: string | null) => set({ shownSkill });
export const setSkillDraft = (changes: Partial<NonNullable<EditorState["skillDraft"]>> | null) => set({ skillDraft: changes && state.skillDraft && { ...state.skillDraft, ...changes } });
export function openTool(tool: OpenTool | null): void { commitInput(); set({ tool }); if (!tool) setTrial(null); }
export function setTrial(trial: Trial | null): void {
  if (trial === state.trial) return;
  set({ trial });
  if (state.model) syncStage();
}
/** 道具の結果を、1つの編集として加える。左右の両方を道具が決めているので、ミラー編集は足さない */
export function applyTool(command: Command, label: string, chosen: ToolSelection | null): void {
  edit([command], label, undefined, false);
  if (chosen && chosen.indices.length > 0) reveal(chosen.target, chosen.indices);
}
export function setMirror(mirror: boolean): void {
  store("mirror", mirror);
  set({ mirror });
  if (state.model) showSelection();
}
/** 提案を、今のモデルに当てるコマンドに直す */
const proposed = (p: Proposal): readonly Command[] => (p.mirror ? mirrorEdit(state.model!, p.commands, "keep") : p.commands);


/** モデルを変える。ミラー編集がオンなら、反対側にも加える。 */
export function edit(commands: readonly Command[], label: string, mergeKey?: string, mirror = state.mirror): void {
  apply(mirror && doc ? mirrorEdit(doc.model, commands, "follow") : commands, label, mergeKey);
}
function apply(commands: readonly Command[], label: string, mergeKey?: string, author: Author = "user"): void {
  if (!doc) throw new Error("モデルを開いてください");
  endPose();
  const before = state;
  doc.apply(commands, { label, mergeKey, author, ...together });
  if (state.undoScope === "edits") return;
  doc.note(doc.history.at(-1)!.label, { before: { hidden: before.hidden, selection: before.selection }, after: { hidden: state.hidden, selection: state.selection } }, true);
  justEdited = true;
  queueMicrotask(() => { justEdited = false; });
}
let together: { label: string; mergeKey: string } | null = null;
/** run の中で行う選択中の要素への編集を、1つの履歴にまとめる。 */
export function editTogether(label: string, mergeKey: string, run: () => void): void {
  together = { label: `${state.selection ? `${describeSelection(leading(state.selection))}: ` : ""}${label}`, mergeKey };
  try { run(); } finally { together = null; }
}
export const endEdit = () => doc?.endMerge();
export function undo(): void { const e = step("before"); if (e) toast(`元に戻しました: ${e.label}`); }
export function redo(): void { const e = step("after"); if (e) toast(`やり直しました: ${e.label}`); }
function step(side: "before" | "after"): HistoryEntry<Seen> | null {
  endPose();
  const { selection } = state, entry = (side === "before" ? doc?.undo() : doc?.redo()) ?? null, view = entry?.view;
  notedIn = null;
  if (!view) return entry;
  const to = view[side], from = view[side === "before" ? "after" : "before"];
  if (to.pose) showPose(to.pose, true);
  if (to.hidden) { set({ hidden: to.hidden }); showHidden(hideTargets); }
  // 選択を履歴に入れない設定では、その後に選び直していれば、今の選択を残す
  if (to.selection !== undefined && (state.undoScope === "select" || sameSelection(selection, from.selection ?? null))) showChosen(to.selection);
  return entry;
}

// ---- モデルを変えない操作の履歴 ----

/** 利用者が押すたびに増える。1回の操作で続けて変わったもの（一覧をなぞって選ぶ、隠して選択を外す）は、1つの履歴にまとめる */
let gesture = 0;
/** 最後に画面だけの履歴を作った操作 */
let notedIn: number | null = null;
/** 編集した直後の、同じ処理の中か。そこで変わる選択（加えたものを選ぶなど）は、編集と一緒に戻す */
let justEdited = false;
let gesturesWatched = false;
function watchGestures(): void {
  if (gesturesWatched) return;
  gesturesWatched = true;
  addEventListener("pointerdown", () => { gesture++; }, true);
  addEventListener("keydown", (e) => { if (!e.repeat) gesture++; }, true);
}
const sameItems = (a: ReadonlySet<number>, b: ReadonlySet<number>) => a === b || (a.size === b.size && [...a].every((i) => b.has(i)));

/** 隠す・選ぶの変化を、設定に応じて履歴に入れる。before は変える前の画面 */
function noteView(label: () => string, before: EditorState): void {
  const { undoScope, hidden, selection } = state;
  if (!doc || undoScope === "edits") return;
  const hid = hideTargets.some((t) => !sameItems(before.hidden[t], hidden[t])), chose = !sameSelection(before.selection, selection), join = justEdited || notedIn === gesture;
  if (!hid && !(chose && (undoScope === "select" || join))) return;
  const seen = (s: EditorState): Seen => ({ ...(hid ? { hidden: s.hidden } : {}), ...(chose ? { selection: s.selection } : {}) });
  // 知らせの「元に戻す」は直前の編集のもの。履歴が進んだら、別のものを戻さないように消す
  if (!join && state.toast?.action) closeToast();
  // まとめるときの名前は、編集か、隠す・表示のほうを残す。選んだだけなら、最後の選択にする
  const last = join ? doc.history.at(-1) : undefined;
  doc.note(last && (isEdit(last) || last.view?.after.hidden) ? last.label : label(), { before: seen(before), after: seen(state) }, join);
  if (!justEdited) notedIn = gesture;
}
export function setUndoScope(undoScope: UndoScope): void {
  if (undoScope === state.undoScope) return;
  store("undo-scope", undoScope);
  set({ undoScope });
  notedIn = null;
  doc?.forgetViews();
}

// ---- ポーズ ----

/** 続けて変えている途中の、初めのポーズと、履歴での名前 */
let posedFrom: { pose: Pose; label: string } | null = null;
function showPose(pose: Pose, jump: boolean): void {
  // モーションとは一緒に使わない。どちらが姿勢を決めているのか分からなくなるため
  if (state.motion && state.motionOn) setMotionOn(false);
  set({ pose });
  stage.setPose(followPose(state.model!, shown ?? state.model!, pose), jump);
}
/** ポーズを変える。ドラッグの途中など、続けて変えるあいだはこれを呼び、終わりに endPose で1つの履歴にする */
export function dragPose(pose: Pose, label: string, jump = false): void {
  posedFrom ??= { pose: state.pose, label };
  showPose(pose, jump);
}
/** ポーズは、設定に関わらず履歴に入れる。入れないと、戻そうとしてモデルの編集が戻ってしまう */
export function endPose(): void {
  const from = posedFrom;
  posedFrom = null;
  if (!doc || !from || from.pose === state.pose) return;
  if (state.toast?.action) closeToast();
  doc.note(from.label, { before: { pose: from.pose }, after: { pose: state.pose } });
  notedIn = null;
}
export function cancelPose(): void {
  if (posedFrom) showPose(posedFrom.pose, false);
  posedFrom = null;
}
export function changePose(pose: Pose, label: string): void {
  endPose();
  dragPose(pose, label, true);
  endPose();
}
/** ポーズの形を書き込んだモデルに替え、ポーズを初めに戻す。1回の「元に戻す」で、両方が戻る */
export function applyPosed(next: PmxModel, label: string): void {
  endPose();
  const { pose } = state;
  apply([bridgeCommand(state.model!, next)], label);
  showPose(restPose, true);
  doc!.note(label, { before: { pose }, after: { pose: restPose } }, true);
}
/** 作ったモーフを末尾に足して選ぶ。ポーズを付けている最中でも、一覧をモーフに替える */
export function addMorph(commands: readonly Command[], label: string): void {
  endPose();
  apply(commands, label);
  setSelection("morphs", [state.model!.morphs.length - 1]);
}
/** ポーズを付け始める・終える。終えても、付けたポーズは残る */
export function setPosing(posing: boolean): void {
  if (!state.model || posing === state.posing) return;
  commitInput();
  if (posing && state.motion && state.motionOn) setMotionOn(false);
  set({ posing });
  if (posing) setTab("bones");
  showSelection();
  showHidden(["bones"]);
}
/** モーションを当てたら、つかめるポーズがないので終える */
const leavePosing = () => { if (stage.motionOn && state.posing) setPosing(false); };

/** 選択中の要素をまとめて変更する。 */
export function editSelection(changes: Extract<Command, { op: "update" }>["changes"], label: string, mergeKey?: string): void {
  const s = state.selection;
  if (!s || s.indices.length === 0) return;
  edit([{ op: "update", target: s.target, where: { indices: s.indices }, changes }], `${describeSelection(leading(s))}: ${label}`, mergeKey);
}
/** 一覧とプロパティに出している種類だけの選択 */
export const leading = ({ target, indices }: Selection): Selection => ({ target, indices });
export function describeSelection(s: Selection): string {
  if (s.also) return partsOf(s).map(([target, { length }]) => `${collectionLabels[target]}${length}個`).join("・");
  const label = collectionLabels[s.target];
  if (s.indices.length !== 1) return `${label}${s.indices.length}個`;
  return `${label}「${itemName(s.target, getCollection(state.model!, s.target)[s.indices[0]])}」`;
}
/** 追加した要素を選んだ状態にする。 */
export function insert(target: Collection, items: readonly unknown[], at: number | undefined, label: string): void {
  const start = at ?? getCollection(state.model!, target).length;
  edit([{ op: "insert", target, at, items }], label);
  const added = items.map((_, i) => start + i);
  if (target === "textures") selectTextures(added);
  else setSelection(target, added);
}

/** 選んだ要素を、番号 to からの並びへまとめて動かす。参照している側の番号も一緒に変わる。 */
export function moveItems(target: Collection, indices: readonly number[], to: number): void {
  edit([{ op: "move", target, where: { indices: [...indices] }, to }], `${collectionLabels[target]}${indices.length}個を移動`);
  const moved = indices.map((_, i) => to + i);
  if (target === "textures") selectTextures(moved);
  else setSelection(target, moved, state.selection?.target === target ? state.selection.also : undefined);
}

/** ギズモをつかんだときのモデル */
let grabbedModel: PmxModel | null = null;
/** 動いた軸だけを取り出す。姿勢の換算で他の軸に漏れるごくわずかな値を、編集とみなして反対側に移さない。 */
function movedAxes(target: Movable, index: number, path: string, value: readonly number[]): { path: string; value: number }[] {
  const read = (m: PmxModel) => readPath(m[target][index], itemFields[target], path) as readonly number[];
  const now = read(state.model!), start = read(grabbedModel ?? state.model!), least = Math.max(1e-5, ...value.map((v, i) => Math.abs(v - start[i]) * 1e-3));
  return value.flatMap((v, i) => {
    const next = Math.abs(v - start[i]) > least ? v : start[i];
    return next === now[i] ? [] : [{ path: `${path}.${i}`, value: next }];
  });
}
function onGizmo(change: GizmoChange): void {
  if (change.pose) { onPoseGizmo(change); return; }
  if (change.phase === "start") grabbedModel = state.model;
  if (change.phase === "cancel") { doc?.cancelMerge(); return; }
  if (change.phase !== "start" && change.items.length > 0) {
    const commands = change.items.flatMap(({ target, index, ...values }): Command[] => {
      const changes = Object.entries(values).flatMap(([path, value]) => (value === undefined ? [] : movedAxes(target, index, path, value)));
      return changes.length > 0 ? [{ op: "update", target, where: { indices: [index] }, changes }] : [];
    });
    if (commands.length > 0) attempt(() => edit(commands, `${describeSelection(makeSelection(state.selection?.target ?? "bones", change.chosen))}を画面上で調整`, "gizmo"));
  }
  if (change.phase === "end") endEdit();
}

// ---- 画面の配置 ----

export function setLayout(layout: Part): void {
  store("layout", layout);
  set({ layout, maximized: null });
  // 編集する対象は、出ている一覧のどれかにする
  const listed = listedIn(layout);
  if (listed.length > 0 && !listed.includes(state.tab)) setTab(listed[0]);
}
export const resetLayout = () => setLayout(defaultLayout);
export const togglePanel = (editor: Exclude<Editor, "view">, on?: boolean) => setLayout(toggleEditor(state.layout, editor, on));
export const showEditor = (editor: Exclude<Editor, "view">) => { if (state.maximized !== editor) togglePanel(editor, true); };
/** 情報のパネルにページを出す。パネルがなければ開く。編集する対象と選択は変えない。 */
export function showPage(page: InfoPage, panel: string | null = null): void {
  const { maximized } = state, inPlace = maximized !== null && editorOf(maximized) === "info";
  setLayout(showTab(toggleEditor(state.layout, "info", true), page, null, inPlace ? maximized : panel));
  if (inPlace) set({ maximized });
}
export const isPageShown = (page: InfoPage): boolean => shownAreas(state.layout).some((a) => a.tab === page);
export const maximize = (id: string | null) => set({ maximized: state.maximized === null ? id : null });

/** パネルを開閉する。only を渡すと、その中のほかのパネルをすべて閉じる。 */
export function togglePanelBody(name: string, only: readonly string[] | null = null): void {
  const closed = new Set(state.closedPanels);
  if (only) { for (const other of only) closed.add(other); closed.delete(name); } else if (!closed.delete(name)) closed.add(name);
  store("closed-panels", [...closed]);
  set({ closedPanels: [...closed] });
}

// ---- 選択と表示 ----

/** 選択に合わせて自動で出した重ね描き。別の対象に移ったら消す */
const autoOverlays = new Set<Movable>();
function overlaysFor(targets: readonly EditTarget[]): EditorState["overlays"] {
  const overlays = { ...state.overlays };
  const show = (name: Overlay, on: boolean) => { overlays[name] = on; for (const v of viewports()) v.setOverlay(name, on); };
  for (const target of [...autoOverlays]) if (!targets.includes(target)) { show(target, false); autoOverlays.delete(target); }
  for (const target of targets) if (isMovable(target) && !overlays[target]) { show(target, true); autoOverlays.add(target); }
  return overlays;
}

const inOrder = (indices: Iterable<number>) => [...new Set(indices)].sort((a, b) => a - b);
/** also は、一緒に選ぶほかの種類。省くと、ほかの種類の選択は外れる */
export const setSelection = (target: EditTarget, indices: Iterable<number>, also: Parts = {}): void => selectParts(makeSelection(target, { ...also, [target]: indices }));
/** ポーズを付けるあいだは、ボーンだけを選ぶ。ほかのものはポーズでは動かせない */
const forPosing = (s: Selection): Selection => (state.posing && s.target === "bones" ? leading(s) : s);
const kindsOf = (s: Selection) => partsOf(s).map(([target]) => target);
export function selectParts(next: Selection): void {
  commitBefore();
  const selection = forPosing(next), { target } = selection, before = state;
  set({ selection, ...onTab(target), overlays: overlaysFor(kindsOf(selection)), without: { ...state.without, selection: false } });
  showSelection();
  noteView(() => selection.indices.length > 0 ? `${describeSelection(selection)}を選択` : "選択を外す", before);
}
/** 書きかけの欄を確かめてから選ぶ。そこで入った編集は、これからの選択とは別の履歴にする */
function commitBefore(): void {
  const last = doc?.history.at(-1);
  commitInput();
  if (doc?.history.at(-1) !== last) justEdited = false;
}
/** 履歴の選択に戻す。何も選んでいなかったときは、一覧はそのままにする */
function showChosen(selection: Selection | null): void {
  set(selection?.indices.length ? { selection, ...onTab(selection.target), overlays: overlaysFor(kindsOf(selection)), without: { ...state.without, selection: false } } : { selection: null });
  showSelection();
}
export function selectTextures(indices: Iterable<number>): void {
  commitInput();
  set({ textures: inOrder(indices) });
}
/** テクスチャを、情報のパネルで見せる */
export function showTextures(indices: Iterable<number>): void {
  selectTextures(indices);
  showPage("textures");
}
/** 要素を選ぶ。テクスチャは編集の対象ではないので、情報のパネルに出す */
export const reveal = (target: Collection, indices: Iterable<number>) => (target === "textures" ? showTextures(indices) : setSelection(target, indices));
/** 編集する対象を変える。一緒に選んでいる種類なら、選択はそのまま残す。list を渡すと、その一覧に出す。 */
export function setTab(tab: EditTarget, list: string | null = null): void {
  commitBefore();
  if (state.selection?.target !== tab) {
    const before = state, led = leadBy(state.selection, tab), selection = led && forPosing(led);
    set({ ...onTab(tab, list), selection, overlays: overlaysFor(selection ? kindsOf(selection) : [tab]) });
    showSelection();
    noteView(() => "選択を外す", before);
  } else {
    set(onTab(tab, list));
    // ポーズを付け始めたら、一緒に選んでいたものは外す
    if (state.selection.also && forPosing(state.selection) !== state.selection) selectParts(state.selection);
  }
}
/** 対象を変え、どれかの一覧に出す */
function onTab(tab: EditTarget, list: string | null = null): Pick<EditorState, "tab" | "layout"> {
  const layout = showTab(state.layout, tab, state.tab, list);
  if (layout !== state.layout) store("layout", layout);
  return { tab, layout };
}
/** 3Dビューで押したものを、編集しているモデルの番号に直す */
function pickedNow(picked: PickResult | null): PickResult | null {
  const [index] = picked ? fromView(picked.target, [picked.index]) : [];
  if (index === undefined || !picked) return null;
  // 体の上を押したときは、操作できるボーンまでたどる
  const to = posesBones() && !chosenOf(state.selection, "bones").includes(index) ? posableBone(state.model!, index) : index;
  return to < 0 ? null : { ...picked, index: to };
}
function onPick(picked: PickResult | null, event: PointerEvent): void {
  const extend = event.ctrlKey || event.metaKey || event.shiftKey, s = state.selection;
  const hit = pickedNow(picked);
  if (picked && !hit) return;
  if (!hit) {
    if (!extend && s) setSelection(s.target, []);
    return;
  }
  const mixes = isMovable(hit.target), started = s !== null && s.indices.length > 0;
  // ボーンなどを集めている途中で、外れて体の上を押しても、集めたものを失わない
  if (extend && started && !mixes && isMovable(s.target)) return;
  if (extend && started && (s.target === hit.target || (mixes && isMovable(s.target)))) selectParts(toggled(s, hit.target, hit.index));
  else setSelection(hit.target, [hit.index]);
}
type Extend = { ctrlKey: boolean; shiftKey: boolean };
function onBox(area: { x: number; y: number; width: number; height: number }, event: Extend): void {
  if (!state.model) return;
  const now = state.selection?.target ?? state.tab, { pickable, overlays } = state, inside = (target: PickTarget) => fromView(target, stage.viewport.pickBox(area, target));
  const how = event.ctrlKey ? "remove" : event.shiftKey ? "add" : "replace";
  if (pickable.length === 0 || posesBones()) {
    const target = isMovable(now) ? now : "materials";
    selectParts(boxed(state.selection, target, { [target]: inside(target) }, how));
    return;
  }
  // 出ていない種類は、選べることにしてあっても、見えないまま選ばれないようにする
  const kinds = movables.filter((t) => pickable.includes(t) && overlays[t]), found = Object.fromEntries(kinds.map((t) => [t, inside(t)]));
  const lead = kinds.find((t) => t === now) ?? kinds[0];
  // 材質も選べるときは、ボーンなどが枠に入っていなければ、材質を選ぶ
  if (pickable.includes("materials") && kinds.every((t) => found[t].length === 0)) selectParts(boxed(state.selection, "materials", { materials: inside("materials") }, how));
  else if (lead) selectParts(boxed(state.selection, lead, found, how));
}
/** 3Dビューで選べる種類に入れる・外す。入れた種類が出ていなければ、出す */
export function togglePickable(target: PickTarget): void {
  const on = !state.pickable.includes(target), pickable = on ? [...state.pickable, target] : state.pickable.filter((t) => t !== target);
  set({ pickable });
  stage.viewport.pickable = pickable;
  if (!on || !isMovable(target)) return;
  autoOverlays.delete(target);
  if (!state.overlays[target]) toggleOverlay(target);
}
/** 今の一覧の要素（種類を混ぜて選べるようにしていれば、その全部）を、すべて選ぶ・選択を外す・反転する。toggle は、すべて選んであれば外す。隠しているものは選ばない。 */
export function selectAll(how: "all" | "none" | "invert" | "toggle"): void {
  const { model, tab, selection, pickable } = state;
  if (!model) return;
  // 3Dビューで選べる種類を決めていれば、その全部
  const kinds: readonly EditTarget[] = isMovable(tab) && pickable.includes(tab) && !posesBones() ? movables.filter((t) => pickable.includes(t)) : [tab];
  const every = kinds.map((t) => ({ t, all: visibleOf(t, getCollection(model, t).keys()), chosen: new Set(chosenOf(selection, t)) }));
  const none = how === "none" || (how === "toggle" && every.every(({ all, chosen }) => all.every((i) => chosen.has(i))));
  selectParts(makeSelection(tab, none ? {} : Object.fromEntries(every.map(({ t, all, chosen }) => [t, how === "invert" ? all.filter((i) => !chosen.has(i)) : all]))));
}
export const visibleOf = (target: EditTarget, indices: Iterable<number>): number[] => {
  const hidden = canHide(target) ? state.hidden[target] : null;
  return [...indices].filter((i) => !hidden?.has(i));
};
export function setHidden(target: PickTarget, indices: Iterable<number>): void {
  if (!state.model) return;
  const before = state, was = before.hidden[target], now = new Set(indices);
  set({ hidden: { ...before.hidden, [target]: now } });
  showHidden([target]);
  noteView(() => {
    const gone = [...now].filter((i) => !was.has(i)), back = [...was].filter((i) => !now.has(i)), name = (indices: number[]) => describeSelection({ target, indices });
    return back.length === 0 ? `${name(gone)}を隠す` : gone.length === 0 ? `${name(back)}を表示` : `${collectionLabels[target]}の表示を切り替え`;
  }, before);
}
export function toggleOverlay(name: Overlay): void {
  const on = !state.overlays[name];
  autoOverlays.delete(name as Movable);
  set({ overlays: { ...state.overlays, [name]: on } });
  for (const v of viewports()) v.setOverlay(name, on);
}
/** 材質のほかに、最後に使った見え方 */
let lastShading: Shading = "solid";
export function setShading(shading: Shading): void {
  if (shading !== "material") lastShading = shading;
  set({ shading });
  for (const v of viewports()) v.setShading(shading);
}
/** 材質の表示にして、使う式を選ぶ */
export function setShadingModel(shadingModel: ShadingModel): void {
  store("shading-model", shadingModel);
  set({ shadingModel });
  for (const v of viewports()) v.setShadingModel(shadingModel);
  setShading("material");
}
// ---- 光 ----

function readSavedLights(): LightPreset[] {
  return stored<LightPreset[]>("lights", []).flatMap((x) => { const lighting = readLighting(x?.lighting); return lighting && typeof x.name === "string" && x.name ? [{ name: x.name, lighting }] : []; });
}
export const allLights = (): readonly LightPreset[] => [...lightPresets, ...state.savedLights];
export const isStandardLight = (s: Pick<EditorState, "lightName" | "lightSpin">) => s.lightName === lightPresets[0].name && !s.lightSpin;
/** 当てている光の、画面に出す名前 */
export const lightLabel = (s: Pick<EditorState, "lightName" | "lightSpin">) => `${s.lightName ?? "手で調整した光"}${s.lightSpin ? "（回転中）" : ""}`;

export function setShadows(shadows: boolean): void {
  store("shadows", shadows);
  set({ shadows });
  for (const v of viewports()) v.setShadows(shadows);
}

export function setLighting(lighting: Lighting, lightName: string | null = null): void {
  set({ lighting, lightName, lightIndex: Math.min(state.lightIndex, lighting.lights.length - 1) });
  for (const v of viewports()) v.setLighting(lighting);
}
export const setLightOpen = (lightOpen: boolean): void => set({ lightOpen });
export const setLightIndex = (lightIndex: number): void => set({ lightIndex });
/** 選んでいる灯りを変える */
export function editLight(change: Partial<Light>): void {
  // 向きを決めるあいだは回さない
  if (change.yaw !== undefined || change.pitch !== undefined) setLightSpin(false);
  setLighting({ ...state.lighting, lights: state.lighting.lights.map((l, i) => (i === state.lightIndex ? { ...l, ...change } : l)) });
}
export function addLight(): void {
  const { lights } = state.lighting;
  if (lights.length >= maxLights) return;
  setLighting({ ...state.lighting, lights: [...lights, newLight({ kind: "point", yaw: -lights.at(-1)!.yaw, pitch: 20, brightness: 0.5 })] });
  setLightIndex(lights.length);
}
export function removeLight(): void {
  if (state.lighting.lights.length > 1) setLighting({ ...state.lighting, lights: state.lighting.lights.filter((_, i) => i !== state.lightIndex) });
}
/** 光を回す。止めると、止めた所の向きが残る */
export function setLightSpin(lightSpin: boolean): void {
  if (lightSpin === state.lightSpin) return;
  const now = stage.viewport.lightingNow;
  for (const v of viewports()) v.setLightSpin(lightSpin);
  set({ lightSpin });
  if (!lightSpin) setLighting(now);
}
export function resetLight(): void {
  setLightSpin(false);
  setLighting(standardLighting, lightPresets[0].name);
}
export function saveLight(text: string): void {
  const name = text.trim();
  if (!name) throw new Error("光の名前を入力してください");
  if (lightPresets.some((x) => x.name === name)) throw new Error(`「${name}」は初めからある光の名前です。別の名前にしてください`);
  setLightSpin(false);
  const light = { name, lighting: state.lighting }, { savedLights: saved } = state;
  keepLights(saved.some((x) => x.name === name) ? saved.map((x) => (x.name === name ? light : x)) : [...saved, light]);
  set({ lightName: name });
  toast(`光「${name}」を保存しました`);
}
export function removeSavedLight(name: string): void {
  const before = state.savedLights;
  keepLights(before.filter((x) => x.name !== name));
  if (state.lightName === name) set({ lightName: null });
  toast(`光「${name}」を削除しました`, "info", { label: "元に戻す", run: () => keepLights(before) });
}
function keepLights(savedLights: readonly LightPreset[]): void {
  store("lights", savedLights);
  set({ savedLights });
}
function onLight(change: LightChange): void {
  if (change.phase === "start") { setLightSpin(false); setLightIndex(change.index); }
  if (change.phase === "move") editLight({ yaw: change.yaw, pitch: change.pitch });
}

type SheetView = { readonly width: number; readonly height: number; readonly view?: string; readonly shadingModel?: ShadingModel; readonly shadows?: boolean };
/** すべての光で描き、名前を付けて1枚に並べる。MMD では1灯しか効かないので、複数の灯りの光は除く */
async function shootLights({ width, height, view, shadingModel = state.shadingModel, shadows }: SheetView): Promise<{ shots: { light: LightPreset; blob: Blob }[]; image: Blob }> {
  const lights = allLights().filter((x) => shadingModel === "revivr" || x.lighting.lights.length === 1), scale = 440 / Math.max(width, height);
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  // 描くのは、続けて一度に済ませる。物理やモーションが動いていても、すべて同じ姿勢になる
  const blobs = await Promise.all(lights.map(({ lighting }) => stage.viewport.screenshot({ width: w, height: h, view, shadingModel, shadows, lighting })));
  return { shots: lights.map((light, i) => ({ light, blob: blobs[i] })), image: await tile(lights.map((x) => x.name), blobs, w, h) };
}
/** 今の視点のまま、すべての光での見え方を並べて見せる */
export async function compareLights(): Promise<void> {
  const { source, shadingModel } = state, { clientWidth: width, clientHeight: height } = stage.viewport.canvas;
  const { shots, image } = await shootLights({ width, height, shadingModel });
  if (state.source !== source) return;
  showSheet({
    kind: "lights", title: `光の比較（${shadingModel === "mmd" ? "MMD" : "RevivR"}）`, again: "今の視点で撮り直す", image, retake: compareLights,
    note: `画像を押すと、その光を3Dビューに当てます。${shadingModel === "mmd" ? "複数の灯りの光は、RevivR の表示でだけ比べられます。" : ""}`,
    shots: shots.map(({ light, blob }) => ({ name: light.name, blob, choose: () => setLighting(light.lighting, light.name) })),
  });
}
export function showSheet({ shots, ...sheet }: Omit<Sheet, "shots" | "chosen"> & { readonly shots: readonly (Omit<Sheet["shots"][number], "url"> & { readonly blob: Blob })[] }): void {
  closeSheet();
  set({ sheet: { ...sheet, chosen: null, shots: shots.map(({ blob, ...shot }) => ({ ...shot, url: URL.createObjectURL(blob) })) } });
}
export function chooseShot(name: string): void {
  const { sheet } = state;
  sheet?.shots.find((x) => x.name === name)?.choose();
  if (sheet && state.sheet === sheet) set({ sheet: { ...sheet, chosen: name } });
}
export function closeSheet(): void {
  for (const { url } of state.sheet?.shots ?? []) URL.revokeObjectURL(url);
  set({ sheet: null });
}
export const saveSheet = (): void => download(`${state.source?.name.replace(/\.pmx$/i, "") ?? "model"}-${state.sheet!.kind === "lights" ? "光の比較" : state.sheet!.title}.png`, state.sheet!.image);
export function attachSheet(): void {
  addShot(state.sheet!.image);
  showEditor("ai");
}

/** 材質と、最後に使った見え方を行き来する */
export const swapShading = () => setShading(state.shading === "material" ? lastShading : "material");
export function setGizmo(gizmo: GizmoMode, gizmoSpace = state.gizmoSpace): void {
  store("gizmo", gizmo);
  store("gizmo-space", gizmoSpace);
  set({ gizmo, gizmoSpace });
  showSelection();
}
/** カーソルに合わせて動かす変形を始める（G・R・S）。 */
export function beginTransform(kind: TransformKind): void {
  if (shown !== state.model) { toast(state.trial ? "道具の結果を試しに表示しています。適用するか閉じてから、動かしてください" : "変更案を承認するか却下してから、動かしてください"); return; }
  const reason = stage.viewport.beginTransform(kind);
  if (reason) toast(reason);
}
export function openPie(name: PieName, x: number, y: number, key: string | null): void { set({ pie: { name, x, y, key } }); }
export const closePie = () => set({ pie: null });
export const setSearchOpen = (searchOpen: boolean) => set({ searchOpen });
export const setView = (view: ViewName) => stage.viewport.setView(view, true);
/** 文字の大きさは CSS の単位で、UI全体の大きさはアプリの拡大率で変える */
export function applyDisplay(): void {
  const { style } = document.documentElement, { textSize, uiScale } = state;
  style.setProperty("--u", `${textSize / 12}px`);
  style.setProperty("--row", `${rowHeightFor(textSize)}px`);
  desktop?.setScale(uiScale / 100, 32 * textSize / 12);
}
export function setDisplay(next: Partial<Pick<EditorState, "uiScale" | "textSize">>): void {
  set(next);
  store("ui-scale", state.uiScale);
  store("text-size", state.textSize);
  applyDisplay();
}
export function stepScale(step: 1 | -1): void {
  const uiScale = uiScales[uiScales.indexOf(state.uiScale) + step];
  if (uiScale) { setDisplay({ uiScale }); toast(`UIスケール ${uiScale}%`); }
}
export function setTheme(theme: "dark" | "light"): void {
  store("theme", theme);
  set({ theme });
  for (const v of viewports()) v.setTheme(theme, backgroundRgb());
  desktop?.setTheme(theme);
}
const backgroundRgb = () => (state.background ? rgb(parseInt(state.background.slice(1), 16)) : null);
/** 3Dビューの背景の色（#rrggbb）。空なら標準に戻す */
export function setBackground(background: string): void {
  store("view-background", background);
  set({ background });
  for (const v of viewports()) v.setTheme(state.theme, backgroundRgb());
}
/** 描く奥行きの範囲。ちょうどよい値はモデルの大きさで変わるので、ファイルごとに覚える */
const clips = (): [path: string, range: ClipRange][] => stored<[string, ClipRange][]>("clip-ranges", [], (all) => all.every((c) => Array.isArray(c) && typeof c[0] === "string" && typeof c[1]?.near === "number"));
const clipOf = (source: ModelSource): ClipRange | null => clips().find(([path]) => path === source.path)?.[1] ?? null;
function useClip(clip: ClipRange | null): void {
  set({ clip });
  stage.viewport.setClipRange(clip);
}
export function setClip(clip: ClipRange | null): void {
  useClip(clip);
  const path = state.source?.path;
  if (path != null) store("clip-ranges", [...(clip ? [[path, clip]] : []), ...clips().filter(([p]) => p !== path)].slice(0, 100));
}
export function setPhysics(physics: boolean): void {
  set({ physics });
  attempt(() => stage.setPhysics(physics));
  attempt(() => besideStage?.setPhysics(physics));
}
export function setShakeKind(shakeKind: ShakeKind): void {
  store("shake-kind", shakeKind);
  set({ shakeKind });
}
export function shake(): void {
  if (!state.model) return;
  if (!state.physics) setPhysics(true);
  const { shakeKind } = state, able = canShake(state.model, shakeKind);
  if (!able) toast(`「${shakes[shakeKind].label}」の動きに使うボーンがないため、全身を揺らします`);
  for (const s of [stage, besideStage]) s?.shake(s.model && able && canShake(s.model, shakeKind) ? shakeKind : "body");
}
export function resetPhysics(): void {
  stage.resetPhysics();
  besideStage?.resetPhysics();
}
export function setPlaying(playing: boolean): void {
  stage.play(playing);
  set({ playing: stage.playing, motionOn: stage.motionOn });
  if (stage.playing) leavePosing();
}
export function setMotionOn(on: boolean): void {
  stage.setMotion(on);
  set({ playing: stage.playing, motionOn: stage.motionOn });
  leavePosing();
}
export function seekMotion(seconds: number): void {
  stage.seek(seconds);
  leavePosing();
  setPlaying(false);
}
export function setMorphWeight(index: number, name: string, weight: number): void {
  set({ morphWeights: { ...state.morphWeights, [name]: weight } });
  stage.setMorph(index, weight);
}
export function resetMorphs(): void {
  set({ morphWeights: {} });
  stage.resetMorphs();
}
export function setDialog(dialog: EditorState["dialog"]): void {
  if (!dialog || !desktop) { set({ dialog }); return; }
  const near = (dialog === "openReference" ? stored<string | null>("reference-path", null) : null) ?? state.source?.path ?? recentFiles()[0] ?? null;
  attempt(async () => {
    if (dialog === "saveAs") {
      // 上書きの確認は、Windowsの保存画面が済ませている
      const { name, converted } = state.source!, from = converted?.from;
      const path = await desktop!.chooseSavePath("model", from ? besideOf(from, name) : near ?? name);
      if (path) await save(path, "overwrite");
      return;
    }
    const kind = dialog === "openMotion" ? "motion" : dialog === "openPose" ? "pose" : "model";
    const path = await desktop!.chooseFile(kind, kind === "model" ? near : stored<string | null>(`${kind}-path`, near));
    if (!path) return;
    if (kind !== "model") store(`${kind}-path`, path);
    await (dialog === "openReference" ? openReference(path) : openPath(path));
  });
}
export const setBlenderOpen = (blenderOpen: boolean) => set({ blenderOpen });
export const setCsvDialog = (csvDialog: EditorState["csvDialog"]) => set({ csvDialog });
export function setAutoApply(autoApply: boolean): void { store("auto-apply", autoApply); set({ autoApply }); }
/** テクスチャを読み直す。paths を省くと、すべて。 */
export async function refreshTextures(paths?: readonly string[]): Promise<void> {
  const { source } = state;
  set({ textureRevision: state.textureRevision + 1 });
  await stage.viewport.reloadTextures(paths);
  if (source) syncMissing(source);
}
export async function reloadTextures(): Promise<void> {
  await refreshTextures();
  toast("テクスチャを読み直しました");
}

let watch: { readonly abort: AbortController; readonly source: ModelSource; readonly textures: readonly string[] } | null = null;
/** 今のモデルが使うテクスチャのファイルを、見張り直す。 */
function syncWatch(): void {
  const { watching, source, model } = state;
  if (watch && watching && watch.source === source && watch.textures === model?.textures) return;
  watch?.abort.abort();
  watch = null;
  if (!watching || !source?.watch || !model?.textures.length) return;
  const now = watch = { abort: new AbortController(), source, textures: model.textures };
  void source.watch(now.textures, (paths) => {
    void refreshTextures(paths);
    toast(`テクスチャの更新を反映しました: ${paths.length === 1 ? fileName(paths[0]) : `${paths.length}個`}`);
  }, now.abort.signal).catch(() => {}).then(() => {
    // サーバーとのつながりが切れたら、間を置いてやり直す。その間の変化も拾う
    if (watch !== now) return;
    setTimeout(() => { if (watch === now) { watch = null; syncWatch(); void refreshTextures(); } }, 3000);
  });
}
export function setWatching(watching: boolean): void {
  store("watch-textures", watching);
  set({ watching });
  syncWatch();
  if (watching && state.model) void refreshTextures();
}
let lastPreferences: PreferencesTab = "display";
export function setPreferences(tab: PreferencesTab | "last" | null): void {
  const preferences = tab === "last" ? lastPreferences : tab;
  lastPreferences = preferences ?? lastPreferences;
  set({ preferences });
}
export function setKeymap(keymap: Keymap): void { store("keymap", keymap); set({ keymap }); }
export function setPhysicsSettings(changes: Partial<PhysicsSettings>): void {
  const next = physicsSettings({ ...state.physicsSettings, ...changes });
  store("physics-settings", next);
  set({ physicsSettings: next });
  stage.setPhysicsSettings(next);
  besideStage?.setPhysicsSettings(next);
}
export async function testPhysics(): Promise<void> {
  if (!state.model) return;
  set({ report: await stage.test(state.model, { shake: state.shakeKind }) });
}
export function setCheckLevel(checkLevel: Severity): void {
  store("check-level", checkLevel);
  set({ checkLevel });
}
let checked: { model: PmxModel; issues: Issue[] } | null = null;
export function issuesOf(model: PmxModel): Issue[] {
  if (checked?.model !== model) checked = { model, issues: validateModel(model) };
  return checked.issues;
}

// ---- アプリの更新 ----

const updateText: Partial<Record<UpdateState["kind"], (u: UpdateState) => string>> = {
  latest: () => "いちばん新しい版です", error: (u) => u.message!, downloading: (u) => `新しい版（${u.version}）を取り込んでいます`,
  off: (u) => (u.version ? `新しい版（${u.version}）が出ています。${u.message}` : u.message!), ready: (u) => `新しい版（${u.version}）の準備ができました。再起動すると入ります`,
};
/** 更新の状態を説明する文。知らせることがなければ空 */
export const describeUpdate = (u: UpdateState): string => updateText[u.kind]?.(u) ?? "";
function onUpdate(update: UpdateState): void {
  const before = state.update;
  set({ update });
  // 頼まれて確かめた結果だけを知らせる。ひとりでに取り込んだものは、上の帯のボタンで分かる
  if (update.manual && !state.about && update.kind !== "checking" && update.kind !== before?.kind) {
    toast(describeUpdate(update), update.kind === "error" ? "error" : "info", update.kind === "off" && update.version ? { label: "ダウンロード", run: () => desktop!.updates.install() } : undefined);
  }
}
export const setAbout = (about: boolean) => set({ about });

/** 割り当てる .fx を選ぶ。割り当てに書くパスを返す。やめたら null */
export async function chooseEffect(): Promise<string | null> {
  const path = await desktop!.chooseFile("effect", stored<string | null>("effect-path", state.source?.path ?? null));
  if (!path) return null;
  store("effect-path", path);
  return effectPathFrom(state.source?.path ?? null, path);
}

// ---- AIの提案 ----

type Decision = { status: "applied" | "rejected"; comment?: string };
const decisions = new Map<string, Decision>();
const decisionWaiters = new Map<string, Set<(d: Decision) => void>>();

function decide(id: string, decision: Decision): void {
  decisions.set(id, decision);
  for (const w of decisionWaiters.get(id) ?? []) w(decision);
  decisionWaiters.delete(id);
}
function refreshProposal(): void {
  const p = state.proposal!;
  try {
    const after = applyCommands(state.model!, proposed(p));
    set({ proposal: { ...p, broken: null, diff: summarizeDiff(diffModels(state.model!, after), 200) } });
  } catch (e) { set({ proposal: { ...p, broken: (e as Error).message } }); }
}
export function settleProposal(status: "applied" | "rejected", comment?: string): void {
  const p = state.proposal;
  if (!p) return;
  set({ proposal: null });
  if (status === "applied") {
    try { apply(proposed(p), p.label, undefined, "ai"); } catch (e) {
      set({ proposal: p });
      throw e;
    }
    edited = true;
  } else syncStage();
  addChat({ from: "event", text: `${status === "applied" ? "承認" : "却下"}: ${p.label}` });
  decide(p.id, { status, comment: comment || undefined });
}
export function setPreviewing(previewing: boolean): void { set({ previewing }); syncStage(); }

type NewMessage = ChatMessage extends infer M ? M extends ChatMessage ? Omit<M, "id"> : never : never;
function addChat(message: NewMessage): number {
  const id = ++serial;
  set({ chat: [...state.chat, { ...message, id } as ChatMessage] });
  return id;
}

// ---- AIへの依頼 ----

export const setDraft = (draft: string) => set({ draft });
/** AIのパネルを開き、入力欄へ移る。 */
export function focusAi(): void {
  showEditor("ai");
  requestAnimationFrame(() => {
    const box = document.querySelector<HTMLTextAreaElement>(".compose textarea");
    box?.focus();
    box?.setSelectionRange(box.value.length, box.value.length);
  });
}
/** 見つかった問題を直す依頼を、入力欄に書く。送るのは利用者。 */
export function draftFix(problems: readonly string[]): void {
  setDraft(requestToFix(state.draft, problems));
  focusAi();
}

// ---- 依頼に添えるもの（選択、視点、指した所、画像） ----

function setMarks(marks: readonly NumberedMark[]): void {
  set({ marks });
  showMarks();
}
/** 提案を試しに表示している間は、番号をそのモデルに合わせる */
function showMarks(): void { if (state.model) stage.viewport.setMarks(followMarks(state.model, displayedModel()!, state.marks)); }

/** 3Dビューで、円形ブラシで塗った所を印にする。始めている間は、左ボタンで選ばない。 */
export function setPointing(pointing: boolean): void {
  if (state.pointing) store("brush-radius", Math.round(stage.viewport.brushRadius));
  set({ pointing });
  stage.viewport.onBrush = pointing ? onBrush : null;
  stage.viewport.invalidate();
  if (pointing) showEditor("ai");
}
function onBrush(stroke: BrushStroke): void {
  if (displayedModel() !== state.model) { toast(state.trial ? "道具の結果を試しに表示しています。適用するか閉じてから、指してください" : "変更案を承認するか却下してから、指してください"); return; }
  const before = state.marks, marks = paint(state.model!, before, stroke);
  if (marks === before) { if (!stroke.erase && !stroke.hit) toast("モデルの上を塗ってください"); return; }
  if (marks.length > before.length && marks.at(-1)!.number > maxMarks) { toast(`印は${maxMarks}個までです`); return; }
  setMarks(marks);
  for (const { number } of before) if (!marks.some((m) => m.number === number)) eraseSign(number);
  if (marks.length > before.length) writeSign(markSign(marks.at(-1)!.number));
}
const eraseSign = (number: number) => setDraft(state.draft.replaceAll(markSign(number), ""));
/** 入力欄のカーソルの所に印の番号を書き、続けて打てるようにする。 */
function writeSign(sign: string): void {
  const find = () => document.querySelector<HTMLTextAreaElement>(".compose textarea");
  const at = find()?.selectionEnd ?? state.draft.length, end = at + sign.length;
  setDraft(state.draft.slice(0, at) + sign + state.draft.slice(at));
  requestAnimationFrame(() => { const box = find(); box?.focus(); box?.setSelectionRange(end, end); });
}
export function removeMark(number: number): void {
  eraseSign(number);
  setMarks(state.marks.filter((m) => m.number !== number));
}
export const leaveOut = (what: keyof EditorState["without"]) => set({ without: { ...state.without, [what]: true } });

const maxShots = 4;
/** 今の画面を、指した所の印ごと画像にして添える。 */
export async function attachShot(): Promise<void> {
  const { source } = state;
  checkShots();
  const { clientWidth, clientHeight } = stage.viewport.canvas, scale = Math.min(2, 1280 / Math.max(clientWidth, clientHeight));
  const blob = await stage.viewport.screenshot({ width: clientWidth * scale, height: clientHeight * scale, overlays: true, marks: true });
  if (state.source === source) addShot(blob);
}
function checkShots(): void { if (state.shots.length >= maxShots) throw new Error(`画像は${maxShots}枚までです`); }
function addShot(blob: Blob): void {
  checkShots();
  set({ shots: [...state.shots, { id: ++serial, url: URL.createObjectURL(blob), blob }] });
}
export function removeShot(id: number): void {
  const shot = state.shots.find((s) => s.id === id);
  if (shot) URL.revokeObjectURL(shot.url);
  set({ shots: state.shots.filter((s) => s.id !== id) });
}
function dropAttachments(): void {
  setPointing(false);
  setMarks([]);
  for (const { id } of state.shots) removeShot(id);
  set({ without: nothingWithout });
}

function viewContext(): unknown {
  const { model, hidden, shading, shadingModel, motion, motionOn, physics, pose, view } = state, { look } = stage.viewport;
  if (!model) return null;
  const vec = (v: readonly number[]) => v.map((x) => Math.round(x * 100) / 100), seen = stage.viewport.visibleMaterials();
  return {
    from: state.looking, screenRight: screenRight(look), camera: vec(look.position), lookAt: vec(look.target), projection: view.orthographic ? "平行投影" : "透視投影",
    visibleMaterials: seen.slice(0, 15).map(({ index, share }) => ({ index, name: model.materials[index].name, share: Math.round(share * 100) / 100 })),
    ...(seen.length > 15 ? { otherVisibleMaterials: seen.length - 15 } : {}),
    ...(hidden.materials.size > 0 ? { hiddenByUser: [...hidden.materials].slice(0, 30).map((index) => ({ index, name: model.materials[index].name })) } : {}),
    ...(shading === "material" ? { shadingModel, shadows: state.shadows, ...(isStandardLight(state) ? {} : { lighting: lightLabel(state) }) } : { shading }),
    pose: motion && motionOn ? `モーション「${motion.name}」の ${stage.time.toFixed(1)}秒` : isRest(pose) ? `初期姿勢${physics ? "（物理は動作中）" : ""}` : poseText(model, pose),
  };
}

interface Request { readonly id: string; readonly text: string; readonly selection: unknown; readonly view: unknown; readonly marks: readonly NumberedMark[]; readonly shots: readonly Blob[] }
/** AIがいま取り組んでいる依頼。スクリプトや画像の道具が、ここから読む */
let current: Request | null = null;
/** その依頼で、AIの変更がモデルに入ったか */
let edited = false;
const working = (): Request | null => (state.aiBusy !== null ? current : null);
/** AIに見せる、指した所と画像。依頼の途中ならその依頼のもの、そうでなければ画面で用意しているもの */
const attached = () => { const now = working(); return { marks: now?.marks ?? state.marks, shots: now?.shots ?? state.shots.map((s) => s.blob) }; };
const describeMarks = (marks: readonly NumberedMark[]): Focus["marks"] =>
  marks.map(({ number, mark }) => { const { label, detail } = describeMark(state.model!, mark); return { number: markSign(number), label, ...detail }; });
/** 指した所と画像を、AIに渡す形にする */
const focusOf = ({ selection, view, marks, shots }: Request): Focus => ({ selection, view, marks: describeMarks(marks), images: shots.length });
const forOutside = (r: Request) => ({ id: r.id, text: r.text, ...focusOf(r) });

const requests: Request[] = [];
let requestWaiter: ((r: Request) => void) | null = null;
let assistantSession: string | undefined, assistantAbort: AbortController | null = null;

function selectionContext(): { summary: string; selection: unknown } {
  const { selection: s, model, source } = state;
  if (!model || !s || s.indices.length === 0) return { summary: "", selection: null };
  const [first, ...also] = partsOf(s).map(([target, indices]) => ({ target, count: indices.length, items: indices.slice(0, 50).map((index) => ({ index, name: itemName(target, getCollection(model, target)[index]) })) }));
  return { summary: describeSelection(s), selection: { ...first, ...(also.length > 0 ? { also } : {}), model: source?.name } };
}

/** 頼む相手。選んでいなければ、入っているもののうち最初の1つ */
export const agentOf = (s: Pick<EditorState, "agent" | "serverInfo">): AgentInfo | null => {
  const agents = s.serverInfo?.agents ?? [];
  return agents.find((x) => x.id === s.agent) ?? agents.find((x) => x.found) ?? agents[0] ?? null;
};
export function setAgent(id: string): void {
  if (id === agentOf(state)?.id) return;
  store("ai-agent", id);
  set({ agent: id });
  assistantSession = undefined;
  set({ finished: null });
  if (state.chat.length > 0) addChat({ from: "event", text: `${agentOf(state)?.label ?? ""} に切り替えました。前のやり取りは引き継ぎません` });
}
export function answerPermission(allow: boolean): void {
  const { permission } = state;
  if (!permission) return;
  set({ permission: null, aiBusy: "考えています" });
  addChat({ from: "event", text: `${allow ? "許可" : "断りました"}: ${permission.title}` });
  attempt(async () => { await answerAssistant(permission.id, allow); });
}

/**
 * 外部のAIが待ち受けていれば渡し、いなければ選んだエージェントを動かす。
 * shown は、会話の欄に出す文。スキルの本文のように長いものを、出さずに送るときに使う。
 * alone なら、選択、視点、指した所、画像を添えず、次の依頼のために残す。
 */
export async function askAi(text: string, shown = text, alone = false): Promise<void> {
  const { summary, selection } = selectionContext(), { looking, model } = state;
  const { without, marks, shots } = alone ? { without: { selection: true, view: true }, marks: [], shots: [] } : state;
  const request: Request = {
    id: String(++serial), text, selection: without.selection ? undefined : selection, view: without.view ? undefined : viewContext(), marks, shots: shots.map((s) => s.blob),
  };
  addChat({
    from: "user", text: shown, images: shots.map((s) => s.url),
    context: [without.selection ? "" : summary, without.view ? "" : looking, ...marks.map((m) => `${markSign(m.number)} ${describeMark(model!, m.mark).label}`)].filter(Boolean).join("、"),
  });
  if (!alone) {
    // 画像のURLは、会話の欄で使い続ける
    set({ shots: [] });
    dropAttachments();
  }
  edited = false;
  if (requestWaiter) {
    set({ aiBusy: "作業中" });
    current = request;
    requestWaiter(request);
    return;
  }
  const agent = agentOf(state);
  if (!agent?.found) {
    requests.push(request);
    addChat({ from: "event", text: "接続中のAIがいません。AIが接続すると、この依頼を受け取ります" });
    return;
  }
  const abort = assistantAbort = new AbortController();
  current = request;
  set({ aiBusy: "考えています" });
  try {
    await runAssistant({
      agent: agent.id, text, sessionId: assistantSession,
      context: focusText(focusOf(request)),
    }, abort.signal, (e) => {
      if (e.type === "session") assistantSession = e.id;
      if (e.type === "text") addChat({ from: "ai", text: e.text });
      if (e.type === "tool") set({ aiBusy: toolLabels[e.name] ?? "作業中" });
      if (e.type === "ask") set({ permission: { id: e.id, title: e.title, detail: e.detail }, aiBusy: "許可を待っています" });
      if (e.type === "done") set({ finished: e.ok ? { edited } : state.finished && { edited: false } });
      if (e.type === "done" && !e.ok) addChat({ from: "event", text: `失敗しました: ${e.error}` });
    });
  } catch (e) {
    set({ finished: state.finished && { edited: false } });
    addChat({ from: "event", text: abort.signal.aborted ? "中止しました" : (e as Error).message });
  } finally {
    if (assistantAbort === abort) { assistantAbort = null; set({ aiBusy: null, permission: null }); }
  }
}
export function stopAi(): void {
  assistantAbort?.abort();
  settleProposal("rejected", "利用者が中止しました");
  set({ aiBusy: null, permission: null });
}
const toolLabels: Record<string, string> = {
  get_state: "モデルを確認しています", query_items: "値を調べています", open_reference: "お手本を開いています", compare_reference: "お手本と比べています", get_schema: "項目を確認しています", propose_edit: "変更を提案しています",
  wait_for_decision: "承認を待っています", screenshot: "見た目を確認しています", run_script: "スクリプトを動かしています", list_tools: "使える道具を調べています", run_tool: "道具を使っています", view_texture: "テクスチャを見ています", view_attachments: "添えた画像を見ています", test_physics: "物理を試しています", test_poses: "曲げた形を調べています", inspect_mesh: "形を調べています", view_uv: "UVを見ています", bake_pose: "形を変えています", make_morph: "モーフを作っています", validate_model: "検証しています", list_skills: "スキルを探しています", read_skill: "スキルを読んでいます", draft_skill: "スキルの下書きを書いています",
};

// ---- 外部のAI（MCP・CLI）からの依頼 ----

const wait = <T,>(timeoutMs: number, signal: AbortSignal, fallback: T, start: (done: (v: T) => void) => () => void) =>
  new Promise<T>((resolve) => {
    let cancel = () => {};
    const finish = (v: T) => { clearTimeout(timer); signal.removeEventListener("abort", stop); cancel(); resolve(v); };
    const stop = () => finish(fallback);
    const timer = setTimeout(stop, timeoutMs);
    signal.addEventListener("abort", stop);
    cancel = start(finish);
  });

const receiver = new BridgeReceiver();
/** Blenderからの合図（3秒ごと）が、これだけ途絶えたら切れたとみなす */
const blenderSilentMs = 10_000;
let blenderTimer: ReturnType<typeof setTimeout> | undefined;

export const needReference = () => state.reference ?? (() => { throw new Error("お手本モデルが開かれていません。人間に、「ビュー」→「お手本モデルを開く…」で開いてもらってください"); })();
export const needModel = () => state.model ?? (() => { throw new Error("モデルが開かれていません"); })();

const needBeside = () => besideStage?.viewport ?? (() => { throw new Error("お手本モデルが画面に出ていません"); })();

async function handleRemote(method: string, p: any, signal: AbortSignal): Promise<unknown> {
  gesture++;
  switch (method) {
    case "getState": return remoteState();
    case "open":
      commitInput();
      if (state.dirty) throw new Error("保存していない編集があるため、開けません");
      await openPath(p.path);
      return remoteState();
    case "save": {
      const path = await save(p.path, "refuse"), base = state.source?.base?.path;
      return { path, ...(path && base && folderOf(base) !== folderOf(path) ? { note: "テクスチャはコピーしていません。新しいフォルダーで使うには、同じ配置でコピーが必要です" } : {}) };
    }
    case "bridge": {
      const bytes = await (await api(`bridge?id=${encodeURIComponent(p.id)}`)).arrayBuffer();
      // 変形の途中に割り込むと、取り消したときにBlenderの編集まで消える
      const before = state.transform ? null : state.model, { reply, status, model } = receiver.receive(bytes, before);
      if (model && before) apply([bridgeCommand(before, model)], "Blenderの編集を反映", "blender");
      if (JSON.stringify(status) !== JSON.stringify(state.blender)) set({ blender: status });
      clearTimeout(blenderTimer);
      if (status) blenderTimer = setTimeout(() => set({ blender: null }), blenderSilentMs);
      return state.transform ? { ...reply, state: "wait", message: "PMX Forge で変形しています。終わると反映します" } : reply;
    }
    case "query": return queryItems(p.of === "reference" ? needReference().model : needModel(), p as QueryOptions);
    case "openReference": await openReference(p.path); return remoteState();
    case "compare": return remoteCompare();
    case "validate": return validateModel(needModel());
    case "select": {
      const indices = select(needModel(), p.target, { indices: p.indices });
      reveal(p.target, indices);
      stage.viewport.frameSelection();
      return {};
    }
    case "propose": return propose({ ...p, commands: Array.isArray(p.commands) ? p.commands.map((c: Command) => (c?.op === "editMesh" ? withMarks(c) : c)) : p.commands });
    case "inspectMesh": return inspectMesh(displayedModel() ?? needModel(), withMarks(p));
    case "waitProposal": {
      const done = decisions.get(p.proposalId);
      if (done) return done;
      if (state.proposal?.id !== p.proposalId) throw new Error("その提案はありません");
      return wait<Decision | { status: "pending" }>(p.timeoutMs ?? 30000, signal, { status: "pending" }, (finish) => {
        const set = decisionWaiters.get(p.proposalId) ?? new Set();
        decisionWaiters.set(p.proposalId, set.add(finish));
        return () => { set.delete(finish); };
      });
    }
    case "undo": {
      const last = doc?.history.findLast(isEdit);
      if (last?.author !== "ai") throw new Error("直前の編集はAIのものではないため、戻せません");
      // 人間がその後に隠した・選んだものは、画面ではそのままにする
      while (doc!.history.includes(last)) doc!.undo();
      notedIn = null;
      return { undone: last.label };
    }
    case "screenshot": {
      needModel();
      if (p.lighting === "all" && p.of !== undefined && p.of !== "model") throw new Error("すべての光を並べられるのは、of が model のときだけです");
      if (p.lighting === "all" && (p.shots || p.sheet || p.focus || p.mesh || p.shading)) throw new Error("すべての光を並べるときは、shots、sheet、focus、mesh、shading を使えません");
      if (p.lighting === "all") return toBase64((await shootLights({ width: p.width, height: p.height, view: p.view, shadingModel: p.shadingModel, shadows: p.shadows })).image);
      if ((p.shots || p.sheet || p.focus || p.mesh) && p.of !== undefined && p.of !== "model") throw new Error("shots、sheet、focus、mesh が使えるのは、of が model のときだけです");
      if (p.settle && !p.shots && !p.sheet) throw new Error("settle は、shots か sheet と一緒に使ってください");
      // 取り込んだばかりの画像が、まだ出ていないことがある
      await stage.viewport.reloadTextures([]);
      const light = p.lighting === undefined ? null : allLights().find((x) => x.name === p.lighting);
      if (light === undefined) throw new Error(`「${p.lighting}」という光はありません。使える光: ${allLights().map((x) => x.name).join("、")}`);
      const options = { width: p.width, height: p.height, view: p.view, shadingModel: p.shadingModel, shadows: p.shadows, lighting: light?.lighting, shading: p.shading, wireframe: p.wireframe };
      const mesh = p.mesh ? meshShot(p) : null;
      if (p.shots || p.sheet || p.focus || mesh) {
        const { image, note } = await shootRequest(p.shots, p.sheet, { ...options, ...mesh, focus: p.focus, settle: p.settle });
        return { ...await toBase64(image), note };
      }
      if (p.of === undefined || p.of === "model") return toBase64(await stage.viewport.screenshot(options));
      needReference();
      return toBase64(p.of === "reference" ? await needBeside().screenshot(options) : await shootWithReference(stage.viewport, needBeside(), options));
    }
    case "physicsTest": needModel(); return stage.test(displayedModel()!, p.preset === "mmd" || p.preset === "revivr" ? { ...p, physics: physicsPresets[p.preset as "mmd"] } : p);
    case "bakePose": return remoteBake(p);
    case "makeMorph": return remoteMorph(p);
    case "poseTest": return testPoses(p.only, p.shots);
    case "uvMap": {
      const { source } = state, { image, about } = await drawUvMap(displayedModel() ?? needModel(), withMarks(p), (path) => source!.load(path));
      return { ...about, ...await toBase64(image) };
    }
    case "runScript": return remoteScript(p, signal);
    case "listTools": return { tools: toolList() };
    case "runTool": return remoteTool(p, signal);
    case "texture": return remoteTexture(p);
    case "attachments": return { images: await Promise.all(attached().shots.map(toBase64)) };
    case "waitForRequest": {
      set({ aiBusy: null, outsideAi: true });
      const queued = requests.shift();
      if (queued) { current = queued; set({ aiBusy: "作業中" }); return { request: forOutside(queued) }; }
      const request = await wait<Request | null>(p.timeoutMs ?? 30000, signal, null, (finish) => {
        requestWaiter = finish;
        return () => { if (requestWaiter === finish) requestWaiter = null; };
      });
      return { request: request && forOutside(request) };
    }
    case "draftSkill":
      if (state.skillDraft?.open) throw new Error("人間が前の下書きを直しているところです。終わるまで待ってください");
      set({ skillDraft: { name: p.name, title: p.title, description: p.description, body: p.body, open: false } });
      showEditor("ai");
      return {};
    case "replyRequest":
      addChat({ from: "ai", text: String(p.text) });
      if (p.done !== false) { set({ aiBusy: null, finished: { edited } }); edited = false; }
      return {};
    default: throw new Error(`使えない依頼です: ${method}`);
  }
}

async function toBase64(blob: Blob): Promise<{ mimeType: string; base64: string }> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { mimeType: blob.type, base64: btoa(binary) };
}

/** where の marks（人が指した①など）を、頂点の番号に直す */
const withMarks = <T>(given: T): T => resolveMarks(given, (number) => {
  const mark = attached().marks.find((m) => m.number === number)?.mark;
  if (!mark) throw new Error(`${markSign(number)} の印はありません。get_state の marks で確かめてください`);
  if (mark.kind === "item") throw new Error(`${markSign(number)} は、面ではなくボーンなどを指しています`);
  return mark.vertices;
});
/** screenshot の mesh。塗る頂点、写す範囲、向き。向きは、選んだ所の法線の平均に近いほう */
function meshShot(p: { mesh: MeshSelector; paint?: boolean; alone?: boolean; view?: string }): { vertices: number[]; paint?: number[]; only?: ReadonlySet<number>; view: string } {
  const model = displayedModel() ?? needModel(), { vertices, faces } = selectMesh(model, withMarks(p.mesh)), ranges = faceRanges(model), { normals } = model.vertices;
  if (vertices.length === 0) throw new Error("mesh に合う頂点がありません");
  const used = new Set(faces), [x, y, z] = [0, 1, 2].map((k) => vertices.reduce((sum, v) => sum + (normals[v * 3 + k] || 0), 0));
  // 頭や腕のように、ぐるりと囲んだ範囲には、決まった正面がない
  const view = p.view ?? (Math.hypot(x, y, z) < vertices.length * 0.5 ? "front" : Math.abs(y) > Math.max(Math.abs(x), Math.abs(z)) * 1.5 ? (y > 0 ? "top" : "bottom") : Math.abs(x) > Math.abs(z) * 1.5 ? (x > 0 ? "left" : "right") : z > 0 ? "back" : "front");
  const only = p.alone ? new Set(ranges.flatMap(([from, to], m) => { for (let f = from / 3; f < to / 3; f++) if (used.has(f)) return [m]; return []; })) : undefined;
  return { vertices, view, ...(p.paint === false ? {} : { paint: vertices }), ...(only ? { only } : {}) };
}

/** スクリプトをモデルの写しに対して動かし、変わった所があれば提案にする。 */
async function remoteScript(p: { code: string; label?: string; reason?: string; dryRun?: boolean; timeoutMs?: number }, signal: AbortSignal): Promise<unknown> {
  const model = needModel(), { source } = state;
  const marks = Object.fromEntries(attached().marks.map(({ number, mark }) => [number, { ...describeMark(model, mark).detail, vertices: mark.kind === "item" ? [] : [...mark.vertices] }]));
  const { draft, materials, result, logs } = await runScript({ code: String(p.code), model, reference: state.reference?.model ?? null, selection: remoteSelection(), marks }, (path) => source!.load(path), Math.min(p.timeoutMs ?? 60_000, 110_000), signal);
  const output = { result, ...(logs ? { logs } : {}) }, command = replaceWith(model, draft, materials);
  if (!command) return { ...output, status: "unchanged" };
  const problems = newProblems(model, command.to).filter((x) => x.severity !== "info").slice(0, 20).map((x) => `${x.target} ${x.index}: ${x.message}`);
  const checked = { ...output, ...(problems.length > 0 ? { newWarnings: problems } : {}) };
  if (p.dryRun) return { ...checked, status: "dryRun", diff: summarizeDiff(diffModels(model, command.to)) };
  if (state.source !== source) throw new Error("その間に別のモデルが開かれました");
  return { ...checked, ...propose({ commands: [command], label: p.label || "スクリプトで変更", reason: p.reason, code: p.code }) };
}

async function remoteTexture(p: { index: number; maxSize?: number }): Promise<unknown> {
  const path = needModel().textures[p.index];
  if (path === undefined) throw new Error(`テクスチャ ${p.index} はありません`);
  const image = await state.source!.load(path);
  if (!image) throw new Error(`テクスチャ「${path}」が見つからないか、読めません`);
  const { width, height } = image, scale = Math.min(1, (p.maxSize ?? 1024) / Math.max(width, height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  return { path, width, height, ...await toBase64(await canvas.convertToBlob({ type: "image/png" })) };
}

/** 利用者が依頼から外した選択は、AIに見せない */
const hidesSelection = () => { const now = working(); return now !== null && now.selection === undefined; };
/** 道具を使う対象。AIが見られるものに限る */
export const toolSelection = (): Selection | null => (hidesSelection() ? null : state.selection);
const remoteSelection = () => (hidesSelection() ? null : selectionContext().selection);
function remoteState(): unknown {
  const { model, source, dirty, revision, proposal } = state, selection = hidesSelection() ? null : state.selection, { marks, shots } = attached(), now = working();
  return {
    path: source?.path ?? null, ...(source?.converted?.from ? { convertedFrom: source.converted.from } : {}), name: model?.info.name ?? null, dirty, revision,
    counts: model && { vertices: model.vertices.count, faces: model.indices.length / 3, ...Object.fromEntries(collections.map((c) => [c, getCollection(model, c).length])) },
    selection: selection && model && {
      ...selection, names: selection.indices.slice(0, 50).map((i) => itemName(selection.target, getCollection(model, selection.target)[i])),
    },
    ...(model ? { view: now ? now.view : viewContext(), marks: describeMarks(marks), attachedImages: shots.length } : {}),
    reference: referenceContext(),
    mirrorEditing: state.mirror,
    pendingProposal: proposal && { id: proposal.id, label: proposal.label },
    history: doc?.history.filter(isEdit).slice(-10).map((h) => ({ label: h.label, author: h.author })) ?? [],
    missingTextures: state.missing,
  };
}

/** whole: 左右の両方を決めた変更なので、ミラー編集を足さない */
interface NewProposal { commands: Command[]; label: string; reason?: string; expectedRevision?: number; code?: string; whole?: boolean }
export function propose(p: NewProposal): { status: "applied" | "pending"; proposalId: string; diff: string[] } {
  const model = needModel();
  if (p.expectedRevision !== undefined && p.expectedRevision !== state.revision) throw new Error("その間にモデルが変更されました。get_state からやり直してください");
  if (state.proposal) throw new Error(`提案「${state.proposal.label}」が承認待ちです。結果を待ってください`);
  // スクリプトは左右の両方を自分で書けるので、反対側を足さない
  const mirror = state.mirror && p.code === undefined && !p.whole, commands = mirror ? mirrorEdit(model, p.commands, "keep") : p.commands;
  const diff: DiffEntry[] = diffModels(model, applyCommands(model, commands));
  if (diff.length === 0) throw new Error("この提案では何も変わりません");
  const proposal: Proposal = {
    id: crypto.randomUUID(), label: p.label, reason: p.reason ?? "", commands: p.commands, mirror, broken: null, code: p.code ?? null, diff: summarizeDiff(diff, 200),
  };
  if (state.autoApply) {
    apply(commands, p.label, undefined, "ai");
    edited = true;
    addChat({ from: "event", text: `適用: ${p.label}` });
    decide(proposal.id, { status: "applied" });
    return { status: "applied", proposalId: proposal.id, diff: summarizeDiff(diff) };
  }
  set({ proposal, previewing: true });
  showEditor("ai");
  syncStage();
  return { status: "pending", proposalId: proposal.id, diff: summarizeDiff(diff) };
}
