/** ほかの形式（VRM、XPS）のモデルを、すぐに編集を始められるPMXにする。 */
import { PmxFormatError } from "../binary.ts";
import { builtinPlugin } from "../builtin/index.ts";
import { applyCommands } from "../commands.ts";
import type { PmxModel } from "../model.ts";
import { cloneModel, runTool } from "../plugin.ts";
import { replaceWith } from "../script.ts";
import { toMmdPose } from "./pose.ts";
import { toModel } from "./rig.ts";
import type { Source } from "./source.ts";
import { readVrm } from "./vrm.ts";
import { readXps } from "./xps.ts";

export interface Converted {
  readonly model: PmxModel;
  /** PMXの隣に書くテクスチャ */
  readonly files: Source["files"];
  /** 何をしたかと、確かめてほしいこと */
  readonly notes: Source["notes"];
}

const isVrm = (name: string) => /\.vrm$/i.test(name);
/** 変換して開けるファイルか */
export const canConvert = (name: string): boolean => isVrm(name) || /\.(xps|mesh|mesh\.ascii)$/i.test(name);

/** 変換したモデルの名前。XPSのファイル名はどれも同じ（generic_item など）なので、フォルダーの名前を使う */
export function convertedName(name: string, folder = ""): string {
  const stem = name.replace(/\.(vrm|xps|mesh|mesh\.ascii)$/i, "");
  return folder !== "" && /^(generic_item|xps|model)$/i.test(stem) ? folder : stem;
}

/** siblings は、モデルと同じフォルダーにあるファイルの名前（XPSのテクスチャを探す）、folder はそのフォルダーの名前 */
export async function convertModel(name: string, bytes: Uint8Array, siblings: readonly string[] = [], folder = ""): Promise<Converted> {
  if (!canConvert(name)) throw new PmxFormatError("変換できるのは .vrm、.xps、.mesh、.mesh.ascii です");
  let source: Source;
  try { source = isVrm(name) ? await readVrm(convertedName(name, folder), bytes) : readXps(convertedName(name, folder), bytes, siblings, /\.ascii$/i.test(name)); } catch (e) {
    // 壊れたファイルでは、範囲の外を読む
    throw e instanceof RangeError || e instanceof TypeError || e instanceof SyntaxError ? new PmxFormatError(`ファイルが壊れているか、知らない書き方です（${e.message}）`) : e;
  }
  const posed = toMmdPose(source), notes = [...posed.notes];
  let model = toModel(posed);
  if (!model.bones.some((b) => b.name === "センター")) notes.push({ level: "warning", text: "体のボーンを見分けられないため、MMDの標準ボーンにはしていません" });
  else for (const id of ["add-bones", "tidy-frames"]) {
    const tool = builtinPlugin.tools.find((t) => t.id === id)!, { draft, materials } = await runTool(tool, cloneModel(model), [], {}), command = replaceWith(model, draft, materials);
    if (command) model = applyCommands(model, [command]);
  }
  // MMDでは、腕と手首のひねりは専用のボーンが持つ。ひねりに付いて回るものは、そちらに合わせる
  const twisting = new Set(posed.bones.filter((b) => b.follow?.twist).map((b) => b.name)), indexOf = new Map(model.bones.map((b, i) => [b.name, i]));
  model = { ...model, bones: model.bones.map((b) => {
    const twist = b.inherit && twisting.has(b.nameEn) ? indexOf.get(model.bones[b.inherit.parent].name.replace(/^(.)腕$/, "$1腕捩").replace(/^(.)手首$/, "$1手捩")) : undefined;
    return twist === undefined ? b : { ...b, inherit: { ...b.inherit!, parent: twist } };
  }) };
  return { model, files: posed.files, notes };
}
