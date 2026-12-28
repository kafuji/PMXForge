/** 今のポーズと、混ぜた表情から、モーフを1つ作る。強さ1で、作ったときと同じ形になる。 */
import { MorphType } from "@pmxforge/core";
import type { Command, PmxBoneOffset, PmxMaterialOffset, PmxModel, PmxMorph, PmxMorphWeight, Vec3, Vec4 } from "@pmxforge/core";
import { posedPositions } from "./bake.ts";
import { quatMul } from "./math.ts";
import { Morphs } from "./morphs.ts";
import { applyPose, isRest, restBone, setIk } from "./pose.ts";
import type { Pose } from "./pose.ts";
import { ModelRuntime } from "./runtime.ts";

export interface MorphSource {
  readonly pose: Pose;
  readonly morphs: readonly (readonly [index: number, weight: number])[];
  /** 種類を分けずに、見えている形を頂点モーフにする。ボーンの大きさも入るが、途中の強さでは頂点がまっすぐ動く */
  readonly asVertex?: boolean;
}
export interface MorphLook { readonly name: string; readonly nameEn?: string; readonly panel: number }
export interface MadeMorph {
  /** 末尾に足すモーフ。最後の1つが頼まれたもので、その前はグループが使う部品 */
  readonly morphs: readonly PmxMorph[];
  /** 入れられなかったもの */
  readonly lost: readonly string[];
}
type Offsets = Extract<PmxMorph, { type: 1 | 3 | 4 | 5 | 6 | 7 }>;
type Leaf = readonly [morph: PmxMorph, weight: number, index: number];

export function makeMorph(model: PmxModel, { pose, morphs, asVertex }: MorphSource, { name, nameEn = "", panel }: MorphLook): MadeMorph {
  const look = { name, nameEn, panel }, lost: string[] = [];
  if (model.morphs.some((m) => m.name === name)) throw new Error(`モーフ「${name}」は、もうあります。別の名前にしてください`);
  const weights = new Float32Array(model.morphs.length);
  for (const [i, w] of morphs) weights[i] = w;
  const spread = new Morphs(model);
  spread.evaluate(weights);
  const leaves = model.morphs.flatMap((m, i): Leaf[] => (spread.leafWeights[i] !== 0 && m.type !== MorphType.Group ? [[m, spread.leafWeights[i], i]] : []));
  const usable = leaves.filter(([m]) => m.type < MorphType.Flip && (!asVertex || m.type === MorphType.Vertex || m.type === MorphType.Bone)), left = leaves.filter((x) => !usable.includes(x));
  if (left.length > 0) lost.push(`モーフ${left.map(([m]) => `「${m.name}」`).join("")}（${asVertex ? "頂点を動かさないため" : "フリップとインパルスは入れられないため"}）`);

  if (asVertex) {
    const offsets = shapeOffsets(model, pose, usable);
    if (offsets.indices.length === 0) throw new Error("今の姿では、頂点が動いていません");
    return { morphs: [{ ...look, type: MorphType.Vertex, offsets }], lost };
  }
  const posed = boneOffsets(model, pose, usable), sized = [...pose.bones.values()].some(({ scale }) => scale.some((v) => v !== 1));
  if (sized) lost.push("ボーンの大きさ（入れるには、頂点モーフにする）");
  const kinds = new Set(usable.map(([m]) => m.type));
  if (posed.length > 0) kinds.add(MorphType.Bone);
  if (kinds.size === 0) throw new Error(sized ? "ボーンモーフには、大きさが入りません。頂点モーフにしてください" : "ポーズか表情を付けてから、作ってください");
  if (kinds.size === 1) return { morphs: [{ ...look, ...merged(model, [...kinds][0], usable, posed) }], lost };
  // PMXのモーフは1つの種類しか持てない。元のモーフを同じ強さで動かすグループにし、ポーズの分だけを部品として足す
  const parts: PmxMorphWeight[] = usable.filter(([m]) => isRest(pose) || m.type !== MorphType.Bone).map(([, weight, morph]) => ({ morph, weight }));
  if (isRest(pose) || posed.length === 0) return { morphs: [{ ...look, type: MorphType.Group, offsets: parts }], lost };
  const part: PmxMorph = { name: freeName(model, `${name}のポーズ`), nameEn: "", panel: 0, type: MorphType.Bone, offsets: posed };
  return { morphs: [part, { ...look, type: MorphType.Group, offsets: [...parts, { morph: model.morphs.length, weight: 1 }] }], lost };
}

/** 作ったモーフを末尾に足し、表示枠の「表情」にも入れる */
export function makeMorphCommands(model: PmxModel, { morphs }: MadeMorph): Command[] {
  const index = model.morphs.length + morphs.length - 1, frame = model.displayFrames.findIndex((f) => f.special && f.name === "表情");
  return [
    { op: "insert", target: "morphs", items: morphs },
    ...(frame >= 0 && morphs.at(-1)!.panel !== 0 ? [{ op: "update", target: "displayFrames", where: { indices: [frame] }, changes: [{ path: "items", value: [...model.displayFrames[frame].items, { kind: "morph", index }] }] } as const] : []),
  ];
}

export function freeName({ morphs }: PmxModel, base: string): string {
  const used = new Set(morphs.map((m) => m.name));
  for (let n = 1; ; n++) { const name = n === 1 ? base : `${base}${n}`; if (!used.has(name)) return name; }
}

type Body = PmxMorph extends infer M ? M extends PmxMorph ? Pick<M, "type" | "offsets"> : never : never;
function merged(model: PmxModel, type: number, leaves: readonly Leaf[], posed: readonly PmxBoneOffset[]): Body {
  if (type === MorphType.Bone) return { type, offsets: posed } as Body;
  if (type === MorphType.Material) return { type, offsets: materialOffsets(leaves) } as Body;
  const width = type === MorphType.Vertex ? 3 : 4, sums = new Map<number, number[]>();
  for (const [m, w] of leaves) {
    const { indices, values } = (m as Offsets).offsets;
    indices.forEach((v, i) => {
      if (v < 0 || v >= model.vertices.count) return;
      let sum = sums.get(v);
      if (!sum) sums.set(v, sum = new Array<number>(width).fill(0));
      for (let k = 0; k < width; k++) sum[k] += values[i * width + k] * w;
    });
  }
  return { type, offsets: packed([...sums].filter(([, x]) => x.some((v) => v !== 0)).sort(([a], [b]) => a - b)) } as Body;
}
const packed = (list: readonly (readonly [number, readonly number[]])[]) => ({ indices: Int32Array.from(list, ([v]) => v), values: Float32Array.from(list.flatMap(([, x]) => x)) });

/** ボーンごとの、ポーズとボーンモーフを合わせた動き。runtime が両方を重ねる順と同じ */
function boneOffsets(model: PmxModel, pose: Pose, leaves: readonly Leaf[]): PmxBoneOffset[] {
  // モーフでIKは切れない。切った姿と同じ形になるように、入れたときの値にする
  const { bones } = pose.ikOff.size > 0 ? setIk(new ModelRuntime(model), pose, [...pose.ikOff].filter((i) => model.bones[model.bones[i]?.ik?.target ?? -1]), true) : pose;
  const only = new Morphs(model), weights = new Float32Array(model.morphs.length);
  for (const [m, w, i] of leaves) if (m.type === MorphType.Bone) weights[i] = w;
  only.evaluate(weights);
  return model.bones.flatMap((_, bone) => {
    const now = bones.get(bone) ?? restBone, q = [...now.rotation];
    quatMul(q, 0, q, 0, only.boneRotation, bone * 4);
    const translation = now.translation.map((v, k) => v + only.boneTranslation[bone * 3 + k]) as unknown as Vec3;
    return Math.hypot(...translation) < 1e-6 && Math.hypot(q[0], q[1], q[2]) < 1e-7 ? [] : [{ bone, translation, rotation: q as unknown as Vec4 }];
  });
}

const numbers = ["specularPower", "edgeSize"] as const, vectors = ["diffuse", "specular", "ambient", "edgeColor", "textureTint", "sphereTint", "toonTint"] as const;
/** 材質と演算の組ごとに、乗算は掛け合わせ、加算は足し合わせる */
function materialOffsets(leaves: readonly Leaf[]): PmxMaterialOffset[] {
  const sums = new Map<string, PmxMaterialOffset>();
  for (const [m, w] of leaves) for (const o of (m as Extract<PmxMorph, { type: 8 }>).offsets) {
    const times = o.operation === 0, start = times ? 1 : 0, key = `${o.material}/${times}`, sum = sums.get(key);
    const mix = (a: number | undefined, b: number) => (times ? (a ?? start) * (1 + (b - 1) * w) : (a ?? start) + b * w);
    sums.set(key, {
      material: o.material, operation: o.operation,
      ...Object.fromEntries(numbers.map((k) => [k, mix(sum?.[k], o[k])])),
      ...Object.fromEntries(vectors.map((k) => [k, o[k].map((v, i) => mix(sum?.[k][i], v))])),
    } as unknown as PmxMaterialOffset);
  }
  return [...sums.values()];
}

/** 見えている形と、初めの形との差 */
function shapeOffsets(model: PmxModel, pose: Pose, leaves: readonly Leaf[]) {
  const runtime = new ModelRuntime(model), before = runtime.skinMatrices.slice(), { positions } = model.vertices;
  applyPose(runtime, pose);
  for (const [, w, i] of leaves) runtime.morphWeights[i] = w;
  runtime.evaluate(0);
  const now = posedPositions(runtime, before), list: [number, number[]][] = [];
  for (let v = 0; v < model.vertices.count; v++) {
    const by = [0, 1, 2].map((k) => now[v * 3 + k] - positions[v * 3 + k]);
    if (Math.hypot(...by) > 1e-5) list.push([v, by]);
  }
  return packed(list);
}
