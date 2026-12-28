/** 確かめるためのポーズを付ける操作。PMXは変えない。計算は runtime/src/pose.ts、履歴は editor.ts にある。 */
import { BoneFlag, followItems, sidePairs } from "@pmxforge/core";
import type { PmxModel } from "@pmxforge/core";
import type { GizmoChange } from "@pmxforge/render";
import { bakePose, makeMorph, makeMorphCommands, matchPose, blockingIks, clearBones, flipPose, holdBones, ikGroup, isRest, keepScales, mirrorBone, poseFromVpd, readPose, readVpd, restBone, restPose, setIk, vpdFromPose, withBones, writeVpd } from "@pmxforge/runtime";
import type { BonePose, MatchPart, MorphLook, Pose, PosePart } from "@pmxforge/runtime";
import { addMorph, applyPosed, cancelPose, changePose, describeSelection, download, dragPose, endPose, getState, mirroredItems, needModel, resetMorphs, setDialog, setMorphWeight, stage, toast, undo } from "./editor.ts";
import { desktop, serverAvailable, writeFile } from "./server.ts";

/** 追加や並べ替えで番号がずれても、同じボーンのポーズのままにする */
export function followPose(before: PmxModel, after: PmxModel, pose: Pose): Pose {
  if (before.bones === after.bones || isRest(pose)) return pose;
  const follow = (i: number) => followItems(before, after, "bones", [i]);
  return { bones: new Map([...pose.bones].flatMap(([i, b]) => follow(i).map((to) => [to, b] as const))), ikOff: new Set([...pose.ikOff].flatMap(follow)) };
}
/** AIに渡す説明 */
export function poseText(model: PmxModel, pose: Pose): string {
  const names = (list: Iterable<number>) => { const all = [...list].map((i) => model.bones[i].name); return all.slice(0, 20).join("、") + (all.length > 20 ? ` ほか${all.length - 20}個` : ""); };
  return `利用者が確かめるために付けたポーズ（PMXの値は初期姿勢のまま）。動かしたボーン: ${names(pose.bones.keys()) || "なし"}${pose.ikOff.size > 0 ? `。切っているIK: ${names(pose.ikOff)}` : ""}`;
}

export const chosenBones = (): readonly number[] => { const { selection } = getState(); return selection?.target === "bones" ? selection.indices : []; };
/** ミラー編集がオンなら、反対側を同じ形にする */
function mirrored(model: PmxModel, pose: Pose): Pose {
  const followers = new Set(mirroredItems());
  if (followers.size === 0) return pose;
  const pairs = sidePairs(model, "bones");
  return withBones(pose, chosenBones().filter((i) => !followers.has(i) && pairs[i] >= 0).map((i) => [pairs[i], mirrorBone(pose.bones.get(i) ?? restBone)]));
}
const labelFor = (what: string) => `${describeSelection({ target: "bones", indices: chosenBones() })}の${what}`;

let held: ReturnType<typeof holdBones> | null = null;
export function onPoseGizmo({ phase, chosen, pose: by }: GizmoChange): void {
  const model = getState().model!;
  if (phase === "start") { endPose(); held = stage.study((runtime) => holdBones(runtime, getState().pose, chosen.bones ?? [])); return; }
  if (phase === "cancel") cancelPose();
  else if (held) dragPose(mirrored(model, by!.rotation ? held.turn(by!.rotation) : by!.scale ? held.scale(by!.scale) : held.move(by!.translation!)), labelFor(by!.scale ? "大きさ" : "ポーズ"));
  if (phase === "end") endPose();
  if (phase !== "move") held = null;
}
/** 数値で決める。選んでいるすべてのボーンを、同じ値にする */
export function setChosen(change: Partial<BonePose>, live: boolean): void {
  const { model, pose } = getState();
  dragPose(mirrored(model!, withBones(pose, chosenBones().map((i) => [i, { ...pose.bones.get(i) ?? restBone, ...change }]))), labelFor("ポーズ"));
  if (!live) endPose();
}
export function clearChosen(part: PosePart): void {
  const { model, pose } = getState();
  changePose(mirrored(model!, clearBones(pose, chosenBones(), part)), labelFor({ rotation: "回転を戻す", translation: "移動を戻す", scale: "大きさを戻す" }[part]));
}
export const resetPose = (): void => changePose(restPose, "すべてのポーズを戻す");
export const flip = (): void => changePose(flipPose(needModel(), getState().pose), "ポーズの左右を入れ替え");
/** モーションの、今のコマの姿勢 */
export const takeMotionPose = (): void => { changePose(keepScales(getState().pose, stage.study(readPose)), "モーションの姿勢をポーズにする"); toast("今のコマの姿勢を、ポーズにしました"); };

export const ikBones = ({ bones }: PmxModel): number[] => bones.flatMap((b, i) => (b.ik && bones[b.ik.target] ? [i] : []));
export function switchIk(iks: readonly number[], on: boolean): void {
  const model = needModel(), all = [...new Set(iks.flatMap((i) => ikGroup(model, i)))].filter((i) => bonesOf(model, i));
  changePose(stage.study((runtime) => setIk(runtime, getState().pose, all, on)), `IK${all.length === 1 ? `「${model.bones[all[0]].name}」` : ""}を${on ? "入れる" : "切る"}`);
}
const bonesOf = ({ bones }: PmxModel, ik: number) => bones[bones[ik].ik!.target] !== undefined;

/** 選んだボーンを回しても見た目が変わらないとき、その理由 */
export function obstacles(model: PmxModel, pose: Pose, indices: readonly number[], physics: boolean): { iks: number[]; physics: number[] } {
  const driven = physics ? new Set(model.rigidBodies.filter((b) => b.mode !== 0).map((b) => b.bone)) : new Set<number>();
  return { iks: [...new Set(indices.flatMap((i) => (model.bones[i].flags & BoneFlag.Ik ? [] : blockingIks(model, pose, i))))], physics: indices.filter((i) => driven.has(i)) };
}

/** 今見えている形を、モデルの初期の形にする */
export function bake(): void {
  const { pose, morphWeights } = getState(), model = needModel(), next = bakePose(model, pose), label = "今の形をモデルに反映";
  if (next === model) { toast("ポーズで形が変わっていないため、モデルはそのままです"); return; }
  applyPosed(next, label);
  const faces = Object.values(morphWeights).some((w) => w !== 0);
  toast(`今の形をモデルに反映しました${faces ? "\n表情は反映していません" : ""}`, "info", { label: "元に戻す", run: undo });
}

/** 腕の角度などを、お手本モデルに合わせる。reflect なら、そのままモデルの初期の形にする */
export function matchReference(parts: readonly MatchPart[], reflect: boolean): void {
  const model = needModel(), { reference, pose } = getState();
  if (!reference) throw new Error("先に「ビュー」→「お手本モデルを開く…」で、お手本を開いてください");
  const next = matchPose(model, reference.model, parts, pose), { turned, resized, missing } = next;
  const lost = missing.length > 0 ? `\n合わせられなかったボーン（どちらかのモデルにないもの）: ${missing.slice(0, 8).join("、")}${missing.length > 8 ? ` ほか${missing.length - 8}個` : ""}` : "";
  if (turned.length + resized.length === 0) { toast(`もうお手本とそろっています${lost}`); return; }
  const label = "お手本に形を合わせる";
  if (reflect) {
    applyPosed(bakePose(model, next.pose), label);
    toast(`お手本に合わせて、モデルに反映しました${lost}`, "info", { label: "元に戻す", run: undo });
    return;
  }
  changePose(next.pose, label);
  toast(`お手本に合わせたポーズを付けました${lost}`, "info", { label: "モデルに反映", run: bake });
}

/** 強さを上げているモーフ。強さは名前で覚えている */
export const shownMorphs = ({ morphs }: PmxModel, weights: Readonly<Record<string, number>>): [index: number, weight: number][] =>
  Object.entries(weights).flatMap(([name, w]): [number, number][] => { const i = w === 0 ? -1 : morphs.findIndex((m) => m.name === name); return i < 0 ? [] : [[i, w]]; });

/** 今のポーズと表情から、モーフを作る。混ぜた強さをやり直せるように、画面の姿はそのまま残す */
export function createMorph(use: { pose: boolean; faces: boolean; asVertex: boolean }, look: MorphLook): void {
  const model = needModel(), { pose, morphWeights } = getState();
  const made = makeMorph(model, { pose: use.pose ? pose : restPose, morphs: use.faces ? shownMorphs(model, morphWeights) : [], asVertex: use.asVertex }, look);
  addMorph(makeMorphCommands(model, made), `モーフ「${look.name}」を作る`);
  const alone = () => {
    const { model: now, pose: worn } = getState(), i = now?.morphs.findIndex((m) => m.name === look.name) ?? -1;
    if (i < 0) return;
    if (use.pose) changePose(use.asVertex ? restPose : keepScales(worn, restPose), "ポーズを戻して、モーフだけで見る");
    resetMorphs();
    setMorphWeight(i, look.name, 1);
  };
  toast(`モーフ「${look.name}」を作りました${made.lost.length > 0 ? `\n入れられなかったもの: ${made.lost.join("、")}` : ""}`, "info", { label: "これだけで見る", run: alone });
}

// ---- VPD ----

export function loadPose(bytes: Uint8Array, name: string): void {
  const model = needModel(), vpd = readVpd(bytes), { pose, morphs, missing } = poseFromVpd(model, vpd);
  if (missing.length === vpd.bones.length + vpd.morphs.length) throw new Error(`「${name}」の中に、このモデルのボーンがありません`);
  setDialog(null);
  changePose(keepScales(getState().pose, pose), `ポーズ「${name}」を開く`);
  for (const [i, weight] of morphs) setMorphWeight(i, model.morphs[i].name, weight);
  toast(`ポーズ「${name}」を付けました${missing.length > 0 ? `\nこのモデルにないもの: ${missing.slice(0, 8).join("、")}${missing.length > 8 ? ` ほか${missing.length - 8}個` : ""}` : ""}`);
}
export async function openPose(): Promise<void> {
  if (serverAvailable) { setDialog("openPose"); return; }
  const input = Object.assign(document.createElement("input"), { type: "file", accept: ".vpd" });
  const file = await new Promise<File | undefined>((done) => { input.onchange = () => done(input.files![0]); input.oncancel = () => done(undefined); input.click(); });
  if (file) loadPose(new Uint8Array(await file.arrayBuffer()), file.name);
}
export async function savePose(): Promise<void> {
  const model = needModel(), { source, morphWeights } = getState();
  // VPDにIKの入り切りは入らない。どこで開いても同じ形になるよう、入れたときの値で書く
  const { pose } = getState(), whole = pose.ikOff.size > 0 ? stage.study((runtime) => setIk(runtime, pose, ikBones(model).filter((i) => pose.ikOff.has(i)), true)) : pose;
  if (whole !== pose) stage.setPose(pose, true);
  const { vpd, lost } = vpdFromPose(model, whole, morphWeights), bytes = Uint8Array.from(writeVpd(vpd)), name = `${(source!.path ?? source!.name).replace(/\.pmx$/i, "")}.vpd`;
  if (desktop) {
    const path = await desktop.chooseSavePath("pose", name);
    if (!path) return;
    await writeFile(path, bytes, null, false);
  } else download(name.split(/[\\/]/).at(-1)!, bytes);
  const sized = [...pose.bones.values()].some(({ scale }) => scale.some((v) => v !== 1));
  toast(`ポーズを保存しました${sized ? "\nボーンの大きさは、VPDには入りません" : ""}${lost.length > 0 ? `\nVPDで使えない文字があり、入れられなかったもの: ${lost.join("、")}` : ""}`, lost.length > 0 ? "error" : "info");
}
