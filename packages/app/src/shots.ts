/** 画面の姿勢を変えずに、別のポーズと表情で撮る。何通りかを1枚に並べた一覧も作る。AIの screenshot と、利用者の一覧の窓が同じものを使う。 */
import { anglesToQuaternion, applyCommands, bridgeCommand, diffModels, isUnder, summarizeDiff } from "@pmxforge/core";
import type { PmxModel, Vec3 } from "@pmxforge/core";
import type { Region, ScreenshotOptions } from "@pmxforge/render";
import { bakePose, freeIks, keepScales, makeMorph, makeMorphCommands, matchPose, morphCases, poseCases, restPose, runPoseTest, standardPose, standardPoseIds, standardPoses, withBones } from "@pmxforge/runtime";
import type { BonePose, MatchPart, Pose, PoseReport, StandardPoseId } from "@pmxforge/runtime";
import { changePose, displayedModel, getState, needModel, propose, resetMorphs, setMorphWeight, showSheet, stage } from "./editor.ts";
import { shownMorphs } from "./pose.ts";

/** pose がなければ画面の姿勢、morphs がなければ画面の表情のまま撮る */
export interface Shot { readonly name: string; readonly pose?: Pose; readonly morphs?: readonly (readonly [index: number, weight: number])[] }
/** AIが書く1枚分。角度は度で、ポーズの窓に出る数値と同じ */
export interface ShotRequest {
  readonly label?: string;
  readonly preset?: StandardPoseId | "rest";
  readonly bones?: readonly { readonly name: string; readonly rotate?: Vec3; readonly move?: Vec3; readonly scale?: Vec3; readonly alone?: boolean }[];
  readonly morphs?: readonly { readonly name: string; readonly weight?: number }[];
}
type ShotOptions = Omit<ScreenshotOptions, "width" | "height"> & {
  readonly width: number; readonly height: number;
  /** 大きく写すボーン */
  readonly focus?: readonly string[];
  /** 大きく写す頂点。focus があれば、そちらを優先する */
  readonly vertices?: readonly number[];
  /** 撮る前に、揺れものを落ち着かせる秒数。0なら揺らさない */
  readonly settle?: number;
};

/** 表情の一覧に並べるもの。操作に出ない内部用のモーフは除く */
const faces = (model: PmxModel): Shot[] => model.morphs.flatMap(({ name, panel }, i) => (panel === 0 ? [] : [{ name, morphs: [[i, 1]] as const }]));
export const facesOf = (model: PmxModel): number => faces(model).length;
const poses = (model: PmxModel): Shot[] => standardPoseIds.flatMap((id) => { const pose = standardPose(model, id); return pose ? [{ name: standardPoses[id].label, pose }] : []; });
/** 1枚に並べる数の上限。これより多いと、小さくて見分けられない */
const most = 36;

const indexOf = (list: readonly { readonly name: string }[], name: string, what: string): number => {
  const i = list.findIndex((x) => x.name === name);
  if (i < 0) throw new Error(`${what}「${name}」はありません。query_items で名前を確かめてください`);
  return i;
};
function read(model: PmxModel, { label, preset, bones, morphs }: ShotRequest, k: number): Shot {
  let pose = preset === undefined || preset === "rest" ? restPose : standardPose(model, preset);
  if (!pose) throw new Error(`標準ボーンが足りないため、ポーズ ${preset} は使えません。必要なもの: ${standardPoses[preset as StandardPoseId].needs.join("、")}`);
  if (bones?.length) {
    const changes = bones.map(({ name, rotate, move, scale, alone }): [number, Partial<BonePose>] => {
      const i = indexOf(model.bones, name, "ボーン");
      return [i, { ...pose!.bones.get(i), ...(rotate ? { rotation: anglesToQuaternion(rotate.map((v) => v * Math.PI / 180) as unknown as Vec3) } : {}), ...(move ? { translation: move } : {}), ...(scale ? { scale } : {}), ...(alone === undefined ? {} : { alone }) }];
    });
    pose = freeIks(model, withBones(pose, changes), changes.flatMap(([i], n) => (bones[n].rotate ? [i] : [])));
  }
  const name = label ?? ([preset && preset !== "rest" ? standardPoses[preset].label : "", ...(morphs ?? []).map((m) => m.name)].filter(Boolean).join("＋") || `${k + 1}`);
  return { name, ...(preset !== undefined || bones ? { pose } : {}), ...(morphs ? { morphs: morphs.map((m) => [indexOf(model.morphs, m.name, "モーフ"), m.weight ?? 1] as const) } : {}) };
}

/** AIのポーズの点検。何も書かなければ、定番のポーズと、形を変えるすべての表情を試す */
export async function testPoses(only: "poses" | "faces" | undefined, shots: readonly ShotRequest[] | undefined): Promise<PoseReport> {
  const model = displayedModel() ?? needModel();
  const cases = shots?.length ? shots.map((x, k) => read(model, x, k)) : [...(only === "faces" ? [] : poseCases(model)), ...(only === "poses" ? [] : morphCases(model))];
  if (cases.length === 0) throw new Error("試せる姿がありません。標準のボーンか、形を変えるモーフが要ります。shots で、曲げるボーンを指定することもできます");
  return runPoseTest(model, cases, () => new Promise((done) => { setTimeout(done); }));
}

/** AIがポーズで決めた形か、お手本に合わせた形を、モデルの初期の形にする変更案 */
export function remoteBake(p: { match?: readonly MatchPart[]; preset?: ShotRequest["preset"]; bones?: ShotRequest["bones"]; label?: string; reason?: string; dryRun?: boolean }): unknown {
  const model = needModel(), { reference } = getState();
  if (p.match?.length && !reference) throw new Error("お手本モデルが開かれていません。人間に「ビュー」→「お手本モデルを開く…」で開いてもらってください");
  const given = p.preset || p.bones?.length ? read(model, { preset: p.preset, bones: p.bones }, 0).pose! : restPose;
  const matched = p.match?.length ? matchPose(model, reference!.model, p.match, given) : null, next = bakePose(model, matched?.pose ?? given);
  const tidy = (x: number) => Number(x.toFixed(2));
  const about = matched ? { turnedDegrees: Object.fromEntries(matched.turned.map((x) => [x.name, tidy(x.degrees)])), lengthRatios: Object.fromEntries(matched.resized.map((x) => [x.name, tidy(x.ratio)])), missing: matched.missing } : {};
  if (next === model) return { ...about, status: "unchanged" };
  const command = bridgeCommand(model, next);
  if (p.dryRun) return { ...about, status: "dryRun", diff: summarizeDiff(diffModels(model, applyCommands(model, [command]))) };
  return { ...about, ...propose({ commands: [command], label: p.label || (matched ? "お手本に形を合わせる" : "ポーズの形をモデルに反映"), reason: p.reason, whole: true }) };
}

/** AIが書いた姿か、書かなければ人間が見ている姿から、モーフを作る変更案 */
export function remoteMorph(p: ShotRequest & { name: string; nameEn?: string; panel?: number; asVertex?: boolean; reason?: string; dryRun?: boolean }): unknown {
  const model = needModel(), { pose, morphWeights } = getState(), given = p.preset !== undefined || p.bones || p.morphs ? read(model, { preset: p.preset, bones: p.bones, morphs: p.morphs }, 0) : null;
  const morphs = given ? given.morphs ?? [] : shownMorphs(model, morphWeights);
  const made = makeMorph(model, { pose: given ? given.pose ?? restPose : pose, morphs, asVertex: p.asVertex }, { name: p.name, nameEn: p.nameEn, panel: p.panel ?? (model.morphs[morphs[0]?.[0]]?.panel || 4) });
  const commands = makeMorphCommands(model, made), about = { made: made.morphs.map(({ name, type, panel, offsets }) => ({ name, type: morphKinds[type], panel, count: "indices" in offsets ? offsets.indices.length : offsets.length })), ...(made.lost.length > 0 ? { lost: made.lost } : {}) };
  if (p.dryRun) return { ...about, status: "dryRun" };
  return { ...about, ...propose({ commands, label: p.label || `モーフ「${p.name}」を作る`, reason: p.reason, whole: true }) };
}
const morphKinds = ["group", "vertex", "bone", "uv", "uv1", "uv2", "uv3", "uv4", "material", "flip", "impulse"];

/** 頼まれたとおりに撮る。複数なら、名前を付けて1枚に並べる */
export async function shootRequest(shots: readonly ShotRequest[] | undefined, sheet: "poses" | "faces" | undefined, options: ShotOptions): Promise<{ image: Blob; note?: string }> {
  const model = displayedModel() ?? needModel();
  const all = sheet ? sheetShots(model, sheet) : shots?.length ? shots.map((x, k) => read(model, x, k)) : [{ name: "" }];
  const list = all.slice(0, most), note = all.length > most ? `並べたのは初めの${most}個だけ。残り: ${all.slice(most).map((x) => x.name).join("、")}。shots で名前を指定すると撮れる` : undefined;
  const usual: { view?: string; focus?: readonly string[] } = sheet ? sheetView(model, sheet) : {}, whole = { ...options, view: options.view ?? usual.view, focus: options.focus ?? usual.focus };
  if (list.length === 1) return { image: (await shoot(list, whole))[0], note };
  const { width, height } = cell(whole);
  return { image: await tile(list.map((x) => x.name), await shoot(list, { ...whole, width, height }), width, height), note };
}
function sheetShots(model: PmxModel, sheet: "poses" | "faces"): Shot[] {
  const found = sheet === "poses" ? poses(model) : faces(model);
  if (found.length === 0) throw new Error(sheet === "poses" ? "標準のボーンがないため、定番のポーズを付けられません" : "表示枠に出るモーフがありません");
  return [sheet === "poses" ? { name: "初期の姿勢", pose: restPose } : { name: "モーフなし", morphs: [] }, ...found];
}
const sheetView = (model: PmxModel, sheet: "poses" | "faces") => (sheet === "poses" ? { view: "three-quarter" } : { view: "front", ...(model.bones.some((b) => b.name === "頭") ? { focus: ["頭"] } : {}) });
const cell = ({ width, height }: { width: number; height: number }) => { const scale = 440 / Math.max(width, height); return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }; };

/** そのボーンが動かす部分。揺れものは除く（頭を写したいときに、長い髪まで入れない） */
function partOf(model: PmxModel, names: readonly string[]): ReadonlySet<number> {
  const tops = names.map((name) => indexOf(model.bones, name, "ボーン")), loose = [...new Set(model.rigidBodies.filter((b) => b.mode !== 0).map((b) => b.bone))].filter((i) => i >= 0 && !tops.includes(i));
  return new Set(model.bones.flatMap((_, i) => (tops.some((t) => isUnder(model, i, t) && !loose.some((l) => isUnder(model, l, t) && isUnder(model, i, l))) ? [i] : [])));
}
async function shoot(shots: readonly Shot[], { focus, vertices, settle = 0, ...options }: ShotOptions): Promise<Blob[]> {
  const model = displayedModel() ?? needModel(), { viewport } = stage, bones = focus?.length ? partOf(model, focus) : null;
  const parts = bones ? undefined : vertices, view = options.view ?? (bones || parts ? "front" : undefined);
  const seen = (shot: Shot) => ({ morphs: shot.morphs, pose: shot.pose && keepScales(getState().pose, shot.pose) });
  let frame: Region | undefined;
  // 並べて比べられるように、どの姿も入る同じ範囲を、同じ大きさで撮る
  if (view) for (const shot of shots) {
    const region = await stage.aside(seen(shot), 0, () => viewport.extentOf(bones, parts));
    if (region) frame = frame ? { min: frame.min.map((v, k) => Math.min(v, region.min[k])) as unknown as Vec3, max: frame.max.map((v, k) => Math.max(v, region.max[k])) as unknown as Vec3 } : region;
  }
  if (bones && !frame) throw new Error(`${focus!.join("、")} に付いた、見えている頂点がありません`);
  if (parts && frame) {
    // 周りの様子も分かるよう、少し広めに写す
    const { min, max } = frame, pad = Math.max(...max.map((v, k) => v - min[k]), 0.05) * 0.3;
    frame = { min: min.map((v) => v - pad) as unknown as Vec3, max: max.map((v) => v + pad) as unknown as Vec3 };
  }
  const images: Blob[] = [];
  for (const shot of shots) images.push(await (await stage.aside(seen(shot), settle, () => ({ blob: viewport.screenshot({ ...options, view, frame }) }))).blob);
  return images;
}

/** 名前を付けて、1枚に並べる */
export async function tile(names: readonly string[], blobs: readonly Blob[], w: number, h: number): Promise<Blob> {
  const caption = 30, columns = Math.ceil(Math.sqrt(blobs.length * h / w)), rows = Math.ceil(blobs.length / columns), fit = Math.min(1, 2000 / Math.max(columns * w, rows * (h + caption)));
  const canvas = new OffscreenCanvas(Math.round(columns * w * fit), Math.round(rows * (h + caption) * fit)), context = canvas.getContext("2d")!;
  context.fillStyle = "#1c1c1e";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.scale(fit, fit);
  context.font = "600 17px system-ui, sans-serif";
  context.textBaseline = "middle";
  context.fillStyle = "#fff";
  for (const [i, blob] of blobs.entries()) {
    const x = i % columns * w, y = Math.floor(i / columns) * (h + caption), bitmap = await createImageBitmap(blob);
    context.drawImage(bitmap, x, y + caption);
    bitmap.close();
    context.fillText(names[i], x + 10, y + caption / 2, w - 20);
  }
  return canvas.convertToBlob({ type: "image/png" });
}

/** 定番のポーズか、すべての表情を並べて見せる。押すと、それを3Dビューに付ける */
export async function openSheet(sheet: "poses" | "faces"): Promise<void> {
  const { source } = getState(), model = needModel(), shots = sheetShots(model, sheet), width = 360, height = sheet === "poses" ? 440 : 360;
  const blobs = await shoot(shots, { ...sheetView(model, sheet), width, height }), image = await tile(shots.map((x) => x.name), blobs, width, height);
  if (getState().source !== source) return;
  const wear = ({ name, pose, morphs }: Shot) => () => {
    if (pose) changePose(keepScales(getState().pose, pose), `ポーズ「${name}」を付ける`);
    if (!morphs) return;
    const { morphs: list } = needModel();
    resetMorphs();
    for (const [i, weight] of morphs) if (list[i]?.name === model.morphs[i].name) setMorphWeight(i, list[i].name, weight);
  };
  showSheet({
    kind: sheet, title: sheet === "poses" ? "ポーズの一覧" : "表情の一覧", note: sheet === "poses" ? "画像を押すと、そのポーズを3Dビューに付けます。" : "画像を押すと、その表情を3Dビューに出します。", again: "撮り直す",
    shots: shots.map((x, i) => ({ name: x.name, blob: blobs[i], choose: wear(x) })), image, retake: () => openSheet(sheet),
  });
}
