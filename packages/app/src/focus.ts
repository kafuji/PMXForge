/** 利用者が画面のどこに注目しているかを、AIに渡す言葉と番号に直す。画面にもモデルの状態にも触れない。 */
import { collectionLabels, faceRanges, followItems, itemName, verticesOfMaterials } from "@pmxforge/core";
import type { PmxModel, Vec3 } from "@pmxforge/core";
import type { Look, Mark } from "@pmxforge/render";

export const maxMarks = 20;
/** 文の中で印を指す文字。①から⑳ */
export const markSign = (number: number): string => String.fromCodePoint(0x245f + number);
export interface NumberedMark { readonly number: number; readonly mark: Mark }
export const nextNumber = (marks: readonly NumberedMark[]): number => Math.max(0, ...marks.map((m) => m.number)) + 1;

/** 編集で番号がずれても、同じ所を指したままにする。指していたものがなくなった印と、頂点の数が変わって追えない印は外す。 */
export function followMarks(before: PmxModel, after: PmxModel, marks: readonly NumberedMark[]): readonly NumberedMark[] {
  if (marks.length === 0) return marks;
  return marks.flatMap(({ number, mark }): NumberedMark[] => {
    if (mark.kind === "item") {
      const [index] = followItems(before, after, mark.target, [mark.index]);
      return index === undefined ? [] : [{ number, mark: { ...mark, index } }];
    }
    if (before.vertices.count !== after.vertices.count) return [];
    const follow = (target: keyof typeof mark.items) => followItems(before, after, target, mark.items[target]);
    return [{ number, mark: { ...mark, materials: followItems(before, after, "materials", mark.materials), items: { bones: follow("bones"), rigidBodies: follow("rigidBodies"), joints: follow("joints") } } }];
  });
}

// ---- 視点 ----

const around = ["正面", "左前", "左", "左後ろ", "後ろ", "右後ろ", "右", "右前"];
/** どちらから見ているか。左右はモデル自身の左右 */
export function lookWords({ yaw, pitch }: Pick<Look, "yaw" | "pitch">): string {
  const up = pitch * 180 / Math.PI;
  if (Math.abs(up) > 70) return `モデルの真${up > 0 ? "上" : "下"}から`;
  const turn = ((Math.round(yaw / (Math.PI / 4)) % 8) + 8) % 8, height = Math.abs(up) < 12 ? "" : `・${Math.abs(up) < 35 ? "やや" : ""}${up > 0 ? "上" : "下"}`;
  return `モデルの${around[turn]}${height}から`;
}
/** 画面の右が、モデルのどちら側か。「右側」と言われたときに、どちらの右かを考える手がかり */
export function screenRight({ yaw }: Pick<Look, "yaw">): string {
  const side = ((Math.round(yaw / (Math.PI / 2)) % 4) + 4) % 4;
  return ["モデルの左（+X）", "モデルの後ろ（+Z）", "モデルの右（-X）", "モデルの前（-Z）"][side];
}

// ---- 指した所 ----

const round = (v: number) => Math.round(v * 1000) / 1000;
const vec = (v: readonly number[]) => v.map(round) as unknown as Vec3;

function boundsOf({ vertices: { positions } }: PmxModel, vertices: readonly number[]): { min: Vec3; max: Vec3 } {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const v of vertices) for (let k = 0; k < 3; k++) { const x = positions[v * 3 + k]; min[k] = Math.min(min[k], x); max[k] = Math.max(max[k], x); }
  return { min: min as unknown as Vec3, max: max as unknown as Vec3 };
}
const middle = ({ min, max }: { min: Vec3; max: Vec3 }) => [0, 1, 2].map((k) => (min[k] + max[k]) / 2) as unknown as Vec3;

/** 材質の中での位置。「前・下」など。真ん中なら空 */
function placeIn(all: { min: Vec3; max: Vec3 }, at: Vec3): string {
  const center = middle(all), [x, y, z] = [0, 1, 2].map((k) => (at[k] - center[k]) / Math.max((all.max[k] - all.min[k]) / 2, 1e-4));
  const flat = Math.abs(z) >= Math.abs(x) ? (z < -0.4 ? "前" : z > 0.4 ? "後ろ" : "") : x > 0.4 ? "左" : x < -0.4 ? "右" : "";
  return [flat, y > 0.4 ? "上" : y < -0.4 ? "下" : ""].filter(Boolean).join("・");
}

const most = (counts: ReadonlyMap<number, number>, limit: number) => [...counts].filter(([i]) => i >= 0).sort((a, b) => b[1] - a[1]).slice(0, limit);

/** AIに渡す説明。範囲の頂点は数だけを書き、番号はスクリプトの marks で渡す。 */
export interface MarkInfo { readonly label: string; readonly detail: Readonly<Record<string, unknown>> }
export function describeMark(model: PmxModel, mark: Mark): MarkInfo {
  if (mark.kind === "item") {
    const { target, index } = mark, item = model[target][index], name = itemName(target, item);
    return { label: `${collectionLabels[target]}「${name}」`, detail: { target, index, name, position: vec(item.position) } };
  }
  const { positions, boneIndices, boneWeights } = model.vertices, { vertices, anchor } = mark, chosen = new Set(vertices), ranges = faceRanges(model);
  const materials = mark.materials.map((index) => {
    const inside = new Set<number>();
    for (let k = ranges[index][0]; k < ranges[index][1]; k++) if (chosen.has(model.indices[k])) inside.add(model.indices[k]);
    return { index, name: model.materials[index].name, vertices: inside.size };
  }).sort((a, b) => b.vertices - a.vertices);
  const weights = new Map<number, number>();
  for (const v of vertices) for (let k = v * 4; k < v * 4 + 4; k++) if (boneWeights[k] > 0) weights.set(boneIndices[k], (weights.get(boneIndices[k]) ?? 0) + boneWeights[k] / vertices.length);
  const bones = most(weights, 6).filter(([i]) => model.bones[i]).map(([index, weight]) => ({ index, name: model.bones[index].name, weight: round(weight) }));

  const bounds = vertices.length > 0 ? boundsOf(model, vertices) : null;
  const at = mark.kind === "point" && anchor ? [0, 1, 2].map((k) => positions[anchor.vertex * 3 + k] + anchor.offset[k]) as unknown as Vec3 : bounds && middle(bounds);
  const named = (target: "bones" | "rigidBodies" | "joints", indices: readonly number[]) => indices.slice(0, 50).map((index) => ({ index, name: model[target][index].name }));
  const inside = Object.fromEntries((["bones", "rigidBodies", "joints"] as const).filter((t) => mark.items[t].length > 0).map((t) => [t, named(t, mark.items[t])]));
  // 外側までの近さで選ぶ。形は、すっぽり入る球で代用する
  const gap = ({ position, shape, size }: PmxModel["rigidBodies"][number]) =>
    Math.max(0, Math.hypot(...position.map((p, k) => p - at![k])) - (shape === 0 ? size[0] : shape === 1 ? Math.hypot(...size) : size[0] + size[1] / 2));
  const bodies = at ? model.rigidBodies.map((b, index) => ({ index, distance: gap(b) })).filter((b) => Number.isFinite(b.distance)).sort((a, b) => a.distance - b.distance).slice(0, 4).map(({ index }) => index) : [];

  const [first] = materials, others = materials.length - 1;
  const place = first && at ? placeIn(boundsOf(model, verticesOfMaterials(model, [first.index])), at) : "";
  const label = first ? `${first.name}${place && `（${place}）`}${others > 0 ? ` ほか${others}` : ""}`
    : (["bones", "rigidBodies", "joints"] as const).filter((t) => mark.items[t].length > 0).map((t) => `${collectionLabels[t]}${mark.items[t].length}個`).join("・");
  return { label, detail: {
    kind: mark.kind, materials, ...(place ? { place: `材質「${first.name}」の中で${place}（左右はモデル自身の左右）` } : {}),
    ...(at ? { position: vec(at) } : {}),
    ...(mark.kind === "point" ? { nearestVertex: vertices[0] } : bounds ? { visibleVertices: vertices.length, bounds: { min: vec(bounds.min), max: vec(bounds.max) } } : {}),
    ...(bones.length > 0 ? { weightedTo: bones } : {}), ...(bodies.length > 0 ? { nearRigidBodies: named("rigidBodies", bodies) } : {}),
    ...(Object.keys(inside).length > 0 ? { insideFrame: inside } : {}),
  } };
}

// ---- 依頼に添える文 ----

export interface Focus {
  /** 利用者が外したら undefined */
  readonly selection?: unknown;
  readonly view?: unknown;
  readonly marks: readonly ({ readonly number: string; readonly label: string } & MarkInfo["detail"])[];
  readonly images: number;
}
export function focusText({ selection, view, marks, images }: Focus): string {
  return [
    selection === undefined ? "" : selection ? `画面で選択中: ${JSON.stringify(selection)}` : "画面では何も選択していません。",
    view ? `利用者が見ている画面: ${JSON.stringify(view)}\nこれは「ここ」「右側」などの言葉の手がかりです。依頼がほかの所の話なら、気にしないでください。` : "",
    marks.length > 0 ? `利用者が3Dビューで指した所（依頼の文の ${marks.map((m) => m.number).join("")} はこれを指す。番号はこの依頼だけのもの。位置は初期姿勢でのPMX座標。範囲の頂点の番号は run_script の marks で読める）:\n${marks.map((m) => JSON.stringify(m)).join("\n")}` : "",
    images > 0 ? `利用者が画面の画像を${images}枚添えています。作業の前に view_attachments で見てください。${marks.length > 0 ? "画像の中の番号の札は、指した所と同じ番号です。" : ""}` : "",
  ].filter(Boolean).join("\n\n");
}
