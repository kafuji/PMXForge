/** 画面なしの物理テスト。runtime は大きいので、使うときだけ読み込む。 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
// ビルド時に先頭へ足す createRequire と名前がぶつからないよう、まとめて取り込む。
import * as nodeModule from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { severityLabels } from "@pmxforge/core";
import type { PmxModel } from "@pmxforge/core";
import type { PhysicsReport, PhysicsSettings, PoseReport, ShakeKind, StandardPoseId } from "@pmxforge/runtime";
import { UserError, toUserError } from "./errors.ts";

/** runtime を読み込まずに使えるよう、名前だけをここにも置く */
export const shakeHelp: Readonly<Record<ShakeKind, string>> = {
  body: "全身を左右と上下に", "long-hair": "長い髪向け。頭を大きくゆっくり振る", "short-hair": "短い髪向け。頭を小さく小刻みに振る",
  bust: "胸向け。ジャンプと、胸のひねり・横振り", skirt: "スカート向け。腰振り、もも上げ、足踏み", twirl: "マント、しっぽ、広がるスカート向け。1回転して急に止まる",
};
export const shakeNames = Object.keys(shakeHelp) as [ShakeKind, ...ShakeKind[]];
/** 定番のポーズ。shakeHelp と同じ理由で、名前だけを置く */
export const poseHelp: Readonly<Record<StandardPoseId, string>> = {
  "arms-up": "腕を上げる", "arms-side": "腕を横に広げる", "arms-forward": "腕を前に出す", "arms-down": "腕を下ろす", elbows: "ひじを曲げる", wrists: "手首をひねる", grip: "手を握る", twist: "体をひねる", bend: "前にかがむ",
  arch: "後ろにそらす", lean: "横に倒す", look: "振り向く", "leg-up": "片足を上げる", stride: "大きく踏み出す", "legs-apart": "足を開く", crouch: "しゃがむ",
};
export const poseNames = Object.keys(poseHelp) as [StandardPoseId, ...StandardPoseId[]];

const wasmName = "ammo.wasm.wasm";

/** dist ではこのプログラムの隣、ソースからは node_modules の中にある。 */
async function readWasm(): Promise<ArrayBuffer> {
  const here = dirname(fileURLToPath(import.meta.url));
  let path = join(here, wasmName);
  if (!existsSync(path)) {
    try { path = nodeModule.createRequire(import.meta.url).resolve(`ammojs-typed/${wasmName}`); } catch {
      throw new UserError(1, "wasm", `物理エンジンのファイルがありません: ${path}`);
    }
  }
  return new Uint8Array(await readFile(path)).buffer;
}

export async function testPhysics(model: PmxModel, options: { seconds?: number; motion?: string; shake?: ShakeKind; preset?: PhysicsSettings["style"] }): Promise<PhysicsReport> {
  const { motion: motionPath, preset = "mmd", ...rest } = options;
  const wasmBinary = await readWasm();
  const runtime = await import("@pmxforge/runtime");
  const motion = motionPath === undefined ? undefined
    : runtime.readVmd(await readFile(motionPath).catch((e) => { throw toUserError(e, motionPath); }));
  const engine = await runtime.loadPhysicsEngine({ wasmBinary });
  return runtime.runPhysicsTest(engine, model, { ...rest, motion, physics: runtime.physicsPresets[preset] });
}

/** 剛体とジョイントは、問題になりやすい上位だけにする。 */
export function compactReport(report: PhysicsReport, limit = 10) {
  const joints = report.joints.filter((j) => j.maxLinearExcess > 0.01 || j.maxAngularExcess > 0.01 || j.limitRatio > 0.1)
    .sort((a, b) => b.maxLinearExcess + b.maxAngularExcess - a.maxLinearExcess - a.maxAngularExcess);
  return {
    ...report,
    bodyCount: report.bodies.length, jointCount: report.joints.length,
    bodies: [...report.bodies].sort((a, b) => b.residualSpeed - a.residualSpeed || b.maxDisplacement - a.maxDisplacement).slice(0, limit),
    joints: joints.slice(0, limit), problems: report.problems.slice(0, 30), problemCount: report.problems.length,
  };
}

/** 種類ごとに悪い順のまま、限りまで。番号が長くなりすぎるものは切る */
export function compactPoses(report: PoseReport, limit: number) {
  const { findings, cases, ...rest } = report, longest = 6000, counts: Partial<Record<string, number>> = {}, kinds = [...new Set(findings.map((x) => x.kind))];
  for (const { kind } of findings) counts[kind] = (counts[kind] ?? 0) + 1;
  // どれか1種類が多くても、ほかの種類が隠れないようにする
  const rank = new Map(kinds.flatMap((kind) => findings.filter((x) => x.kind === kind).map((x, i) => [x, i] as const)));
  const shown = new Set([...findings].sort((a, b) => rank.get(a)! - rank.get(b)!).slice(0, limit));
  return {
    ...rest, tested: cases.length, counts,
    findings: findings.filter((x) => shown.has(x)).map((x) => (x.vertices.length > longest ? { ...x, vertices: `${x.vertices.slice(0, x.vertices.lastIndexOf(",", longest))}`, cut: "番号が多いので途中まで。直してから測り直すと、残りが出る" } : x)),
  };
}

const degrees = (radians: number) => `${(radians * 180 / Math.PI).toFixed(1)}°`;

export function formatReport(report: PhysicsReport): string {
  const r = compactReport(report);
  const { style, stepsPerSecond, iterations, gravity } = r.physics;
  return [
    `計算: ${style === "revivr" ? "RevivRに近い" : "MMDに近い"}読み方、1秒に${stepsPerSecond}回、反復${iterations}回、重力${gravity}`,
    `${r.stable ? "破綻なし" : "破綻（発散か、飛び散り）"}。${r.seconds}秒計算、${r.restStart}秒から静止`,
    r.settleSeconds === null ? "揺れは収まりませんでした" : `静止から ${r.settleSeconds}秒で収まりました`,
    `最後の速さ ${r.residualSpeed}`,
    ...(r.bodies.length > 0 ? ["", `よく動く剛体（${r.bodyCount}個中）`] : []),
    ...r.bodies.map((b) => `  ${b.index} ${b.name}: ずれ ${b.maxDisplacement} / ${degrees(b.maxAngle)}、最後の速さ ${b.residualSpeed}`),
    ...(r.joints.length > 0 ? ["", "可動範囲を外れた・端に当たり続けたジョイント"] : []),
    ...r.joints.map((j) => `  ${j.index} ${j.name}: 移動 +${j.maxLinearExcess}、回転 +${degrees(j.maxAngularExcess)}、端にいた割合 ${Math.round(j.limitRatio * 100)}%`),
    ...(r.contacts.length > 0 ? ["", "めり込み"] : []),
    ...r.contacts.map((c) => `  ${c.nameA} と ${c.nameB}: 深さ ${c.maxDepth}（${c.time}秒）、${Math.round(c.ratio * 100)}%`),
    ...(r.problems.length > 0 ? ["", `問題（${r.problemCount}件）`] : []),
    ...r.problems.map((p) => `  ${severityLabels[p.severity]} ${p.target} ${p.index} ${p.name}: ${p.message}`),
  ].join("\n");
}
