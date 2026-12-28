/** お手本の部品（髪、服、飾りなど）を、材質で選んで取り込む。 */
import type { PmxModel, Vec3 } from "../model.ts";
import type { Tool } from "../plugin.ts";
import { faceRanges } from "../references.ts";
import { addPart, finish, moveModel, removePart, usedVertices } from "../transplant.ts";
import type { FaceMask } from "../transplant.ts";
import { weightsOf } from "../weights.ts";
import { boneMap, standardName } from "./skeleton.ts";

export function facesOf(model: PmxModel, materials: readonly number[]): FaceMask {
  const faces = new Uint8Array(model.indices.length / 3), ranges = faceRanges(model);
  for (const m of materials) if (ranges[m]) faces.fill(1, ranges[m][0] / 3, ranges[m][1] / 3);
  return faces;
}
/** 部品をいちばん強く支えている、両方のモデルにある標準ボーン */
export function anchorOf(model: PmxModel, part: PmxModel, faces: FaceMask): { name: string; here: Vec3; there: Vec3 } | null {
  const known = boneMap(model), used = usedVertices(part, faces), power = new Map<string, number>(), nearest = part.bones.map((_, i) => {
    for (let p = i, n = 0; p >= 0 && p < part.bones.length && n <= part.bones.length; p = part.bones[p].parent, n++) { const name = standardName(part.bones[p].name); if (name !== null && known.has(name)) return name; }
    return null;
  });
  for (let i = 0; i < used.length; i++) if (used[i]) for (const [bone, w] of weightsOf(part.vertices, i)) { const name = nearest[bone]; if (name) power.set(name, (power.get(name) ?? 0) + w); }
  const best = [...power].sort((a, b) => b[1] - a[1])[0]?.[0];
  return best === undefined ? null : { name: best, here: model.bones[known.get(best)!].position, there: part.bones[boneMap(part).get(best)!].position };
}

export const takeParts: Tool = {
  id: "take-parts", label: "お手本から部品を取り込む", reference: true,
  help: "お手本モデルの髪、服、飾りなどを、選んだ材質の単位で、ボーン、ウェイト、モーフ、剛体、ジョイント、テクスチャごと取り込む。体の標準ボーンは、このモデルのものにつなぐ",
  params: {
    materials: { kind: "items", from: "reference", target: "materials", label: "取り込む材質" },
    replace: { kind: "items", target: "materials", label: "代わりに消す材質", help: "このモデルの材質。その材質だけが使っていたボーン、剛体、モーフも消す" },
    place: { kind: "choice", label: "位置", default: "bone", options: [{ value: "bone", label: "支えるボーンに合わせる" }, { value: "keep", label: "お手本のまま" }], help: "髪なら頭のように、部品をいちばん強く支えているボーンの位置に合わせる" },
    body: { kind: "boolean", label: "体つきに合わせる", default: true, help: "お手本の腕、指、足の向きと骨の長さを、このモデルに合わせてから取り込む。太さは変えないので、「大きさの倍率」で合わせる" },
    ratio: { kind: "number", label: "大きさの倍率", default: 1, min: 0.01, max: 100, step: 0.01 },
    physics: { kind: "boolean", label: "剛体とジョイントも取り込む", default: true },
    morphs: { kind: "boolean", label: "モーフも取り込む", default: true },
  },
  async run({ model, reference, params, note, select, host }) {
    const before = model as PmxModel, part = reference!;
    if (params.materials.length === 0) throw new Error("お手本から取り込む材質を選んでください");
    for (const [list, from, whose] of [[params.materials, part, "お手本"], [params.replace, before, "このモデル"]] as const) for (const m of list) if (!(m in from.materials)) throw new Error(`${whose}に材質 ${m} はありません`);
    const faces = facesOf(part, params.materials), gone = facesOf(before, params.replace);
    const removed = params.replace.length > 0 ? removePart(before, gone.map((x) => 1 - x)) : null, base = removed?.model ?? before;
    const origin: Vec3 = [0, 0, 0], sized = params.ratio === 1 ? part : moveModel(part, { scale: params.ratio, from: origin, to: origin }), fitted = params.body ? host.match(sized, before) : sized;
    const anchor = params.place === "bone" ? anchorOf(before, fitted, faces) : null;
    const added = await addPart(base, anchor ? moveModel(fitted, { scale: 1, from: anchor.there, to: anchor.here }) : fitted, { faces, physics: params.physics, morphs: params.morphs, place: host.place });
    Object.assign(model, finish(added.model, before));
    note(`材質${added.materials.length}個、ボーン${added.counts.bones}本、剛体${added.counts.bodies}個、ジョイント${added.counts.joints}個、モーフ${added.counts.morphs}個を取り込んだ`);
    if (removed) note(`材質${params.replace.length}個と、それだけが使っていたボーン${removed.bones}本、剛体${removed.bodies}個、モーフ${removed.morphs}個を除いた`);
    if (anchor) note(`「${anchor.name}」の位置に合わせた`);
    else if (params.place === "bone") note("支えている標準ボーンが両方にないので、位置はお手本のまま", "warning");
    const tall = [before, sized].map((x) => x.bones[boneMap(x).get("頭") ?? -1]?.position[1] ?? 0), size = tall[0] / tall[1];
    if (tall.every((y) => y > 0) && (size < 0.8 || size > 1.25)) note(`体の大きさが違う。部品の大きさや太さが合わないときは、「大きさの倍率」を${Math.round(params.ratio * size * 100) / 100}くらいにする`, "warning");
    for (const text of added.notes) note(text);
    select("materials", added.materials);
  },
};
