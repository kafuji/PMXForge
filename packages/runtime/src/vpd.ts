/** MMDのポーズ（VPD）。Shift_JISの文字で書かれる。表情（Morph）は MikuMikuMoving の拡張で、MMDは読み飛ばす。 */
import { encodeSjis, sjisSize } from "@pmxforge/core";
import type { PmxModel, Vec3, Vec4 } from "@pmxforge/core";
import { nameFinder } from "./player.ts";
import { restPose, withBones } from "./pose.ts";
import type { BonePose, Pose } from "./pose.ts";

export interface Vpd {
  readonly modelName: string;
  readonly bones: readonly (Pick<BonePose, "translation" | "rotation"> & { readonly name: string })[];
  readonly morphs: readonly { readonly name: string; readonly weight: number }[];
}

export function readVpd(bytes: Uint8Array): Vpd {
  let text = new TextDecoder("shift_jis").decode(bytes);
  // UTF-8で書き出す道具もある
  if (text.includes("\uFFFD")) try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { /* Shift_JISのまま読む */ }
  if (!/^\s*Vocaloid Pose Data file/i.test(text)) throw new Error("ポーズ（VPD）のファイルではありません");
  const bones: Vpd["bones"][number][] = [], morphs: Vpd["morphs"][number][] = [];
  for (const [, kind, name, body] of text.matchAll(/^[ \t]*(Bone|Morph)\d*[ \t]*\{([^\r\n]*)\r?\n([^}]*)\}/gim)) {
    const v = (body.replace(/\/\/.*/g, "").match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? []).map(Number);
    if (kind.toLowerCase() === "morph") { if (v.length > 0) morphs.push({ name: name.trim(), weight: v[0] }); }
    else if (v.length >= 7) bones.push({ name: name.trim(), translation: v.slice(0, 3) as unknown as Vec3, rotation: v.slice(3, 7) as unknown as Vec4 });
  }
  return { modelName: /file\s*([^;\r\n]*?)(?:\.osm)?\s*;/i.exec(text)?.[1] ?? "", bones, morphs };
}

export function writeVpd({ modelName, bones, morphs }: Vpd): Uint8Array {
  const list = (v: readonly number[]) => v.map((x) => x.toFixed(6)).join(",");
  // 書けない文字は ? にする
  const text = [
    "Vocaloid Pose Data file", "", `${modelName.replace(/[;\r\n]/g, "") || "model"}.osm;\t\t// 親ファイル名`, `${bones.length};\t\t\t\t// 総ポーズボーン数`, "",
    ...bones.flatMap((b, i) => [`Bone${i}{${b.name}`, `  ${list(b.translation)};\t\t\t\t// trans x,y,z`, `  ${list(b.rotation)};\t\t// Quaternion x,y,z,w`, "}", ""]),
    ...morphs.flatMap((m, i) => [`Morph${i}{${m.name}`, `  ${list([m.weight])};\t\t\t\t// weight`, "}", ""]),
  ].join("\r\n");
  return Uint8Array.from(encodeSjis([...text].map((c) => (sjisSize(c) ? c : "?")).join(""))!);
}

/** 名前で、モデルのボーンとモーフに当てる。missing は、モデルになかったものの名前 */
export function poseFromVpd(model: PmxModel, { bones, morphs }: Vpd): { pose: Pose; morphs: [number, number][]; missing: string[] } {
  const bone = nameFinder(model.bones), morph = nameFinder(model.morphs);
  return {
    pose: withBones(restPose, bones.filter((b) => bone(b.name) >= 0).map((b) => [bone(b.name), b])),
    morphs: morphs.flatMap((m): [number, number][] => (morph(m.name) >= 0 ? [[morph(m.name), m.weight]] : [])),
    missing: [...bones.filter((b) => bone(b.name) < 0), ...morphs.filter((m) => morph(m.name) < 0)].map((x) => x.name),
  };
}
/** lost は、Shift_JISで書けない文字があり、VPDに入れられない名前 */
export function vpdFromPose(model: PmxModel, pose: Pose, weights: Readonly<Record<string, number>>): { vpd: Vpd; lost: string[] } {
  const fits = ({ name }: { name: string }) => [...name].every((c) => sjisSize(c) > 0);
  const bones = [...pose.bones].sort(([a], [b]) => a - b).map(([i, { translation, rotation }]) => ({ translation, rotation, name: model.bones[i].name }));
  const morphs = model.morphs.flatMap(({ name }) => (weights[name] ? [{ name, weight: weights[name] }] : []));
  return { vpd: { modelName: model.info.name, bones: bones.filter(fits), morphs: morphs.filter(fits) }, lost: [...bones, ...morphs].filter((x) => !fits(x)).map((x) => x.name) };
}
