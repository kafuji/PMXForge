/** 頭部の挿げ替え。首で切り、位置と大きさを合わせ、切り口をすき間なくつなぐ。 */
import { cutAlong, encloses, islands, ringsAt, weldIds } from "../boundary.ts";
import type { Cut, RingNode, RingPoint } from "../boundary.ts";
import type { PmxMaterial, PmxModel, Vec3 } from "../model.ts";
import type { Tool, ToolHost } from "../plugin.ts";
import { faceRanges } from "../references.ts";
import { joinSeam, matchRings, middle, radiusOf } from "../seam.ts";
import { addPart, descendants, drop, finish, moved, moveModel, removePart } from "../transplant.ts";
import type { FaceMask } from "../transplant.ts";
import { weightsOf } from "../weights.ts";
import { boneMap, lerp, standardName } from "./skeleton.ts";

/** throat は首のボーン（首Dのような、首と頭の間のものも含む）、bones は頭とその先のボーン */
interface Neck { readonly model: PmxModel; readonly head: number; readonly neck: number; readonly throat: ReadonlySet<number>; readonly bones: ReadonlySet<number> }
function readNeck(model: PmxModel, whose: string): Neck {
  const known = boneMap(model), head = known.get("頭"), neck = known.get("首");
  if (head === undefined || neck === undefined) throw new Error(`${whose}に「首」と「頭」のボーンが必要です。先に「標準ボーンの点検と修復」で名前をそろえてください`);
  const { bones: all } = model, throat = new Set([neck]), bones = new Set<number>();
  if (descendants(model, neck).has(head)) for (let p = all[head].parent; p !== neck; p = all[p].parent) throat.add(p);
  // 頭のウェイトを、頭の隣に置いた「頭D」に付けたモデルもある
  all.forEach((b, i) => { if (i === head || (b.name === "頭D" && !throat.has(i))) for (const x of descendants(model, i).add(i)) bones.add(x); });
  // 頭より上から始まる髪などは、頭の子になっていなくても頭のものとみなす
  all.forEach((b, i) => {
    if (bones.has(i) || standardName(b.name) !== null) return;
    const chain = [i];
    for (let p = b.parent; p >= 0 && p < all.length && standardName(all[p].name) === null && !chain.includes(p); p = all[p].parent) chain.push(p);
    if (all[chain.at(-1)!].position[1] > all[head].position[1] && [...known.values()].every((k) => !descendants(model, i).has(k))) for (const x of chain) bones.add(x);
  });
  return { model, head, neck, throat, bones };
}

interface Section { readonly ring: readonly RingPoint[]; readonly at: number; readonly radius: number }
/** 首の軸を囲む切り口。体や襟ではなく、首や頭のボーンに付いたものを選ぶ */
function neckRings({ model, head, neck, throat, bones }: Neck, weld: Int32Array): Section[] {
  const a = model.bones[neck].position, b = model.bones[head].position, smallest = b[1] * 0.008, found: Section[] = [];
  if (!(b[1] - a[1] > b[1] * 0.004)) return [];
  const grip = (i: number) => weightsOf(model.vertices, i).reduce((n, [bone, w]) => n + (throat.has(bone) || bones.has(bone) ? w : 0), 0);
  for (let at = 0.05; at < 1; at += 0.05) {
    const [x, y, z] = lerp(a, b, at);
    for (const ring of ringsAt(model, weld, y)) {
      const radius = radiusOf(ring);
      if (radius >= smallest && encloses(ring, x, z) && ring.reduce((n, p) => n + grip(p.a) * (1 - p.t) + grip(p.b) * p.t, 0) >= ring.length * 0.4) found.push({ ring, at, radius });
    }
  }
  return found;
}
/** 首を切る。いちばん内側の輪から試し、頭と体に分かれる所がなければ null */
function cutNeck(neck: Neck, wish: number): (Cut & Section) | null {
  const { vertices, bones } = neck.model, weld = weldIds(vertices), bottom = lerp(bones[neck.neck].position, bones[neck.head].position, 0.1)[1];
  for (let rings = neckRings(neck, weld); rings.length > 0;) {
    const thin = Math.min(...rings.map((x) => x.radius)), widest = thin * 1.35;
    // あごや肩まで入った切り口は、首ではない
    for (const section of rings.filter((x) => x.radius < widest).sort((p, q) => Math.abs(p.at - wish) - Math.abs(q.at - wish))) {
      const cut = cutAlong(neck.model, weld, section.ring), below = cut.island[cut.lower[0].vertices[0]];
      if (cut.island[cut.upper[0].vertices[0]] === below) continue;
      // のどや歯のような、首の中で終わる管は、首ではない
      if (!cut.island.some((x, i) => x === below && i < vertices.count && (vertices.positions[i * 3 + 1] <= bottom || weightsOf(vertices, i).some(([bone, w]) => w > 0.3 && !neck.throat.has(bone) && !neck.bones.has(bone))))) break;
      return { ...cut, ...section };
    }
    rings = rings.filter((x) => x.radius >= widest);
  }
  return null;
}

/** 頭の側の面。つながったまとまりごとに、どちらのボーンに多く付いているかで決める。height より上なら、首に付いたものも頭とみなす */
function headFaces(neck: Neck, model: PmxModel, island: Int32Array, height: number, cut: Cut | null): FaceMask {
  const v = model.vertices, score = new Map<number, number>();
  for (const i of model.indices) {
    const sum = weightsOf(v, i).reduce((n, [bone, w]) => n + (neck.bones.has(bone) || (neck.throat.has(bone) && v.positions[i * 3 + 1] >= height) ? w : -w), 0);
    score.set(island[i], (score.get(island[i]) ?? 0) + sum);
  }
  if (cut) { score.set(island[cut.lower[0].vertices[0]], -1); score.set(island[cut.upper[0].vertices[0]], 1); }
  return Uint8Array.from({ length: model.indices.length / 3 }, (_, f) => Number(score.get(island[model.indices[f * 3]])! > 0));
}
function override(model: PmxModel, faces: FaceMask, materials: readonly number[], value: 0 | 1): void {
  const ranges = faceRanges(model);
  for (const m of materials) if (ranges[m]) faces.fill(value, ranges[m][0] / 3, ranges[m][1] / 3);
}

const percent = (n: number) => `${Math.round(n * 1000) / 10}%`;

export const swapHead: Tool = {
  id: "swap-head", label: "頭部を挿げ替える", reference: true,
  help: "お手本モデルの頭（顔、髪、表情、揺れもの、テクスチャ）を、このモデルの体に付ける。首で切って高さと太さを合わせ、切り口をすき間なくつなぐ。体の形は変えない",
  params: {
    size: { kind: "choice", label: "頭の大きさ", default: "auto", options: [{ value: "auto", label: "自動" }, { value: "keep", label: "お手本のまま" }, { value: "neck", label: "首の太さに合わせる" }], help: "自動は、首の太さが2割以上違うときだけ、その差が2割になるまで頭の大きさを変える" },
    ratio: { kind: "number", label: "さらに掛ける倍率", default: 1, min: 0.1, max: 10, step: 0.01 },
    up: { kind: "number", label: "頭を上げる", default: 0, min: -10, max: 10, step: 0.05, help: "首を長く、または短くする。PMXの単位" },
    front: { kind: "number", label: "頭を前へ出す", default: 0, min: -10, max: 10, step: 0.05 },
    cut: { kind: "number", label: "首を切る高さ", default: 0.5, min: 0, max: 1, step: 0.05, help: "0が首のボーン、1が頭のボーンの高さ。切れなければ、近い高さを探す" },
    blend: { kind: "number", label: "なじませる範囲", default: 1, min: 0, max: 5, step: 0.1, help: "首の半径を1とした長さ。大きいほど、太さと陰影の違いをなだらかにする" },
    skin: { kind: "boolean", label: "肌の色と質感を体にそろえる", default: true, help: "頭の肌の材質に、体の肌の色、トゥーン、スフィアなどを写し、テクスチャの色の差も補う" },
    add: { kind: "items", from: "reference", target: "materials", label: "加えて取り込む材質", help: "自動で選ばれなかった、お手本の材質" },
    skip: { kind: "items", from: "reference", target: "materials", label: "取り込まない材質" },
    keep: { kind: "items", target: "materials", label: "体に残す材質", help: "自動で消える、このモデルの材質のうち、残すもの。今の髪型を残すときなど" },
    remove: { kind: "items", target: "materials", label: "加えて消す材質" },
  },
  async run({ model, reference, params, note, select, host }) {
    const before = model as PmxModel, body = readNeck(before, "このモデル"), head = readNeck(reference!, "お手本");
    if (before.tail.length > 0) throw new Error("ソフトボディを含むPMX 2.1のモデルには使えません");
    let there = cutNeck(head, params.cut), here = cutNeck(body, params.cut);
    const joined = there !== null && here !== null;
    // 片方しか切れないときは、つながずに、首のある側をそのまま使う
    if (!joined) there = here = null;

    const heights = [body, head].map(({ model: m, neck, head: top }, i) => (joined ? [here!, there!][i].ring[0].position[1] : lerp(m.bones[neck].position, m.bones[top].position, params.cut)[1]));
    const whole = (n: Neck) => islands(n.model.indices, weldIds(n.model.vertices));
    const lacksNeck = !joined && cutNeck(body, params.cut) === null;
    const bodyModel = here?.model ?? before, headModel = there?.model ?? reference!;
    const taken = headFaces(head, headModel, there?.island ?? whole(head), joined ? heights[1] : lacksNeck ? -Infinity : Infinity, there);
    const gone = headFaces(body, bodyModel, here?.island ?? whole(body), joined ? heights[0] : lacksNeck ? -Infinity : Infinity, here);
    override(headModel, taken, params.add, 1);
    override(headModel, taken, params.skip, 0);
    override(bodyModel, gone, params.keep, 0);
    override(bodyModel, gone, params.remove, 1);
    if (!taken.includes(1)) throw new Error("お手本に、頭に付いた面が見つかりません");

    // 大きさと位置
    const thick = joined ? here!.radius / there!.radius : head.model.bones[head.head].position[1] > 0 ? before.bones[body.head].position[1] / reference!.bones[head.head].position[1] : 1;
    const fit = params.size === "keep" ? 1 : params.size === "neck" ? thick : thick > 1.25 ? thick / 1.25 : thick < 0.8 ? thick / 0.8 : 1, scale = fit * params.ratio;
    const from = joined ? middle(there!.upper) : reference!.bones[head.head].position, center = joined ? middle(here!.lower) : before.bones[body.head].position;
    const move = { scale, from, to: [center[0], center[1] + params.up, center[2] - params.front] as Vec3 };

    // 切り口の点の数をそろえる
    const placed = moveModel(headModel, move), up = there?.upper.map((n): RingNode => ({ ...n, position: moved(move, n.position) }));
    const rings = joined ? matchRings({ model: placed, ring: up! }, { model: bodyModel, ring: here!.lower }) : null;
    const part = rings?.a.model ?? placed, base = rings?.b.model ?? bodyModel;
    const follow = (mask: FaceMask, faces: Int32Array | undefined): FaceMask => (faces ? Uint8Array.from(faces, (f) => mask[f]) : mask);
    const takenNow = follow(taken, rings?.a.faces), goneNow = follow(gone, rings?.b.faces);

    const removed = removePart(base, goneNow.map((x) => 1 - x), body.head), bodyHead = removed.model.bones.findIndex((b) => b.name === before.bones[body.head].name);
    // 頭の剛体は、お手本のものに替える。残した髪がつながっているものは残す
    const rest = part.rigidBodies.some((b) => b.bone === head.head) ? withoutLoose(removed.model, bodyHead) : removed.model;
    const added = await addPart(rest, part, { faces: takenNow, own: new Set([...head.bones].filter((i) => i !== head.head)), over: new Map([[head.head, bodyHead]]), place: host.place });
    let result = added.model;
    if (rings) result = joinSeam(result, rings.a.ring.map((n) => ({ ...n, vertices: n.vertices.map((i) => i + added.offset) })), rings.b.ring, Math.max(0.001, params.blend * here!.radius));

    note(`お手本「${reference!.info.name}」の頭を付けた。材質${added.materials.length}個、ボーン${added.counts.bones}本、剛体${added.counts.bodies}個、ジョイント${added.counts.joints}個、モーフ${added.counts.morphs}個を取り込み、元の頭のボーン${removed.bones}本、剛体${removed.bodies}個、モーフ${removed.morphs}個を除いた`);
    if (joined) note(`首でつないだ。太さは、お手本が体の${percent(there!.radius * scale / here!.radius)}だったのを合わせた${scale === 1 ? "" : `。頭は${percent(scale)}の大きさ`}`);
    else note(`${lacksNeck ? "体" : "お手本"}の首に、1周つながった切り口がないので、つながずに重ねた。すき間やはみ出しがないかを見てください`, "warning");
    if (scale !== 1 && !joined) note(`頭は${percent(scale)}の大きさ`);
    for (const text of added.notes) note(text);
    if (rings && params.skin) result = await matchSkin(result, before, rings.a.ring.map((n) => n.vertices[0] + added.offset), rings.b.ring.map((n) => n.vertices[0]), added.materials, host, note);
    Object.assign(model, finish(result, before));
    select("materials", added.materials);
  },
};

/** ボーンに付いた、どこにもつながっていない剛体を除く */
function withoutLoose(model: PmxModel, bone: number): PmxModel {
  const linked = new Set(model.joints.flatMap((j) => [j.bodyA, j.bodyB]));
  return drop(model, "rigidBodies", (i) => model.rigidBodies[i].bone === bone && !linked.has(i));
}

type Rgb = [number, number, number];
/** 頭の肌を、体の肌の材質に合わせる。首のテクスチャの色の差は、材質の色で補う */
async function matchSkin(model: PmxModel, before: PmxModel, head: readonly number[], body: readonly number[], added: readonly number[], host: ToolHost, note: (text: string, level?: "warning") => void): Promise<PmxModel> {
  const owner = new Map<number, number>(), ranges = faceRanges(model), wanted = new Set([...head, ...body]);
  ranges.forEach(([start, end], m) => { for (let i = start; i < end; i++) if (wanted.has(model.indices[i]) && !owner.has(model.indices[i])) owner.set(model.indices[i], m); });
  const v = model.vertices;
  /** テクスチャの色の平均。テクスチャがなければ白、読めなければ null */
  const average = async (material: number, vertices: readonly number[]): Promise<Rgb | null> => {
    const path = model.textures[model.materials[material].texture];
    if (path === undefined || vertices.length === 0) return [1, 1, 1];
    const got = await host.colors(before.textures.includes(path) && !added.includes(material) ? "model" : "reference", path, vertices.flatMap((i) => [v.uvs[i * 2], v.uvs[i * 2 + 1]]));
    if (!got) return null;
    const sum: Rgb = [0, 0, 0];
    got.forEach((x, i) => { sum[i % 3] += x / vertices.length; });
    return sum;
  };
  const group = (list: readonly number[]) => { const found = new Map<number, number[]>(); for (const i of list) { const m = owner.get(i); if (m !== undefined) found.set(m, [...found.get(m) ?? [], i]); } return [...found].sort((a, b) => b[1].length - a[1].length); };
  const [hereMain] = group(body), theirs = group(head);
  if (!hereMain || theirs.length === 0) return model;
  const [bodyMaterial, bodyVertices] = hereMain, skin = model.materials[bodyMaterial], goal = await average(bodyMaterial, bodyVertices), now = await average(theirs[0][0], theirs[0][1]);
  if (!goal || !now) { note("肌のテクスチャの色を読めないので、肌の色と質感はそろえない", "warning"); return model; }
  const lit = (x: PmxMaterial): Rgb => [0, 1, 2].map((k) => Math.min(1, x.ambient[k] + x.diffuse[k] * (154 / 255))) as Rgb;
  const look = (x: PmxMaterial, texture: Rgb): Rgb => lit(x).map((c, k) => c * texture[k]) as Rgb;
  const face = look(model.materials[theirs[0][0]], now), chosen = new Set(theirs.map(([m]) => m));
  // 首と別の材質になっている耳や顔も、色が近ければ肌とみなす
  for (const m of added) {
    if (chosen.has(m)) continue;
    const [start, end] = ranges[m], step = Math.max(1, Math.floor((end - start) / 200)), some = Array.from({ length: Math.ceil((end - start) / step) }, (_, n) => model.indices[start + n * step]);
    const color = await average(m, some);
    if (color && model.materials[m].diffuse[3] > 0.99 && Math.max(...look(model.materials[m], color).map((c, k) => Math.abs(c - face[k]))) < 0.06) chosen.add(m);
  }
  const gain = goal.map((c, k) => c / Math.max(0.01, now[k])) as Rgb, target = lit(skin), short = Math.max(...gain.map((g, k) => g * target[k])) - 1;
  const tint = (value: Vec3): Vec3 => value.map((c, k) => {
    // 光を当てた色は1で止まるので、止まった後の色が目当ての色になるように縮める
    const sum = skin.ambient[k] + skin.diffuse[k] * (154 / 255);
    return sum > 0 ? c * Math.min(1, gain[k] * target[k]) / sum : c;
  }) as unknown as Vec3;
  const [r, g, b] = tint([skin.diffuse[0], skin.diffuse[1], skin.diffuse[2]]), ambient = tint(skin.ambient);
  const names: string[] = [], materials = model.materials.map((x, m) => {
    if (!chosen.has(m)) return x;
    names.push(x.name);
    // セルフ影を受けるかが違うと、つなぎ目で陰の色が変わる
    const flags = theirs.some(([k]) => k === m) ? (x.flags & ~0x08) | (skin.flags & 0x08) : x.flags;
    return {
      ...x, flags, diffuse: [r, g, b, x.diffuse[3]] as const, ambient, specular: skin.specular, specularPower: skin.specularPower, sharedToon: skin.sharedToon, toon: skin.toon,
      sphereTexture: skin.sphereTexture, sphereMode: skin.sphereMode, edgeColor: skin.edgeColor, edgeSize: skin.edgeSize, surface: skin.surface, surfaceStrength: skin.surfaceStrength,
    };
  });
  note(`体の「${skin.name}」に、${names.map((n) => `「${n}」`).join("")}の色と質感をそろえた`);
  if (short > 0.03) note("頭のテクスチャが体より暗く、材質の色だけでは明るさをそろえきれない。テクスチャを明るくすると、なじみます", "warning");
  return { ...model, materials };
}
