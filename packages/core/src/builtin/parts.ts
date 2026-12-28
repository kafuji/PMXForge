/** 材質と部品の道具。材質を選んで使い、頂点や面は選ばせない。計算は core/src/parts.ts と transplant.ts。 */
import { applyCommands } from "../commands.ts";
import { Topology } from "../geometry/topology.ts";
import { MorphType, origin } from "../model.ts";
import type { PmxModel, Vec3 } from "../model.ts";
import { mirrorPart, movePart, splitMaterials } from "../parts.ts";
import type { Tool } from "../plugin.ts";
import { faceRanges } from "../references.ts";
import { drop, finish, keepFaces, listNames, removePart, usedVertices } from "../transplant.ts";
import { weightsOf } from "../weights.ts";
import { anchorOf, facesOf } from "./take-parts.ts";

/** 面のある材質だけにする */
function filled(model: PmxModel, selection: readonly number[]): number[] {
  const ranges = faceRanges(model), list = selection.filter((m) => ranges[m][1] - ranges[m][0] >= 3).sort((a, b) => a - b);
  if (list.length === 0) throw new Error("選んだ材質には、面がありません");
  return list;
}
const named = (model: PmxModel, list: readonly number[]) => listNames(list.map((m) => model.materials[m].name));

export const duplicateParts: Tool = {
  id: "duplicate-parts", label: "材質を複製", target: "materials",
  help: "選んだ材質を、面ごと複製する。同じ場所にもう1枚できるので、質感を重ねたり、裏地や厚みを付けたりできる。ウェイトとモーフは元と同じに動く",
  params: {
    push: { kind: "number", label: "外へふくらませる", default: 0, step: 0.01, once: true, help: "面の向きに押し出す距離（1 = 約8cm）。重ねた面のちらつきを防ぐなら0.01くらい。マイナスで内側" },
    flip: { kind: "boolean", label: "裏返す", default: false, once: true, help: "面と法線を内向きにする。裏地を作るときに使う" },
  },
  run({ model, selection, params, apply, note, select }) {
    const list = filled(model, selection);
    apply({ op: "editMesh", where: { materials: { indices: list } }, edit: "duplicateFaces", push: params.push, flip: params.flip });
    // 写しは、それぞれの材質のすぐ後ろに入る
    const made = list.map((m, i) => m + i + 1);
    note(`${named(model, made)}を加えた`);
    if (params.push === 0 && !params.flip) note("元と同じ位置に重なっている。後ろの材質が上に描かれる");
    select("materials", made);
  },
};

type Piece = { name: string; faces: number[] };
export const splitMaterial: Tool = {
  id: "split-material", label: "材質を分ける", target: "materials",
  help: "選んだ材質を、つながった部品ごと、左右、付いているボーンごとの材質に分ける。設定は同じものを引き継ぎ、見た目は変わらない",
  params: {
    by: { kind: "choice", label: "分け方", default: "islands", options: [{ value: "islands", label: "つながった部品ごと" }, { value: "sides", label: "左右" }, { value: "bones", label: "付いているボーンごと" }] },
    max: { kind: "number", label: "分ける数の上限", default: 10, min: 2, max: 100, integer: true, help: "1つの材質から作る数。面の多い順に分け、入りきらない小さいものは、最後の1つにまとめる" },
  },
  run({ model, selection, params, note, select }) {
    const m = model as PmxModel, { by, max } = params, topology = new Topology(m), ranges = faceRanges(m), { positions } = m.vertices, plan = new Map<number, Piece[]>(), whole: number[] = [];
    const keyOf = (f: number): string | number => {
      const corners = m.indices.subarray(f * 3, f * 3 + 3);
      if (by === "islands") return topology.mesh.island[corners[0]];
      // モデルの左は X+
      if (by === "sides") return corners.reduce((sum, v) => sum + positions[v * 3], 0) >= 0 ? "左" : "右";
      const power = new Map<number, number>();
      for (const v of corners) for (const [b, w] of weightsOf(m.vertices, v)) power.set(b, (power.get(b) ?? 0) + w);
      return [...power].reduce((best, x) => (x[1] > best[1] ? x : best), [-1, 0])[0];
    };
    for (const i of filled(m, selection)) {
      const groups = new Map<string | number, number[]>(), { name } = m.materials[i];
      for (let f = ranges[i][0] / 3; f < Math.floor(ranges[i][1] / 3); f++) { const key = keyOf(f), list = groups.get(key); if (list) list.push(f); else groups.set(key, [f]); }
      if (groups.size < 2) { whole.push(i); continue; }
      const order = [...groups].sort((a, b) => (by === "sides" ? a[0] === "左" ? -1 : 1 : b[1].length - a[1].length));
      const label = (key: string | number, n: number) => (by === "islands" ? (n === 0 ? name : `${name}_${n + 1}`) : `${name}_${by === "sides" ? key : m.bones[key as number]?.name ?? "その他"}`);
      const pieces = order.slice(0, order.length > max ? max - 1 : max).map(([key, faces], n): Piece => ({ name: label(key, n), faces }));
      if (order.length > max) {
        // 面の順は変えない。半透明の重なり方が変わるため
        pieces.push({ name: `${name}_残り`, faces: order.slice(max - 1).flatMap(([, faces]) => faces).sort((a, b) => a - b) });
        note(`「${name}」は${order.length}個に分かれている。小さい${order.length - max + 1}個は、1つにまとめる`, "warning");
      }
      plan.set(i, pieces);
      note(`「${name}」を${pieces.length}個に分ける`);
    }
    if (plan.size === 0) throw new Error(`選んだ材質は、${{ islands: "1つにつながっている", sides: "片側にだけある", bones: "1本のボーンだけに付いている" }[by as "islands"]}ので、分けられません`);
    if (whole.length > 0) note(`分かれている所がないので、そのまま: ${named(m, whole)}`);
    const done = splitMaterials(m, plan);
    Object.assign(model, done.model);
    select("materials", [...[...plan.keys()].map((i) => done.map[i]), ...done.added].sort((a, b) => a - b));
  },
};

export const mergeSame: Tool = {
  id: "merge-same", label: "同じ設定の材質をまとめる", target: "materials", min: 0,
  help: "名前とメモのほかがすべて同じ材質を1つにまとめ、描画を軽くする。材質モーフの効き方が違うものは、まとめない。選んでいなければ、全部の材質を調べる",
  params: { near: { kind: "boolean", label: "並びが隣のものだけ", default: true, help: "離れた材質をまとめると、半透明の重なり方が変わることがある" } },
  run({ model, selection, params, note, select }) {
    const m = model as PmxModel, chosen = selection.length > 0 ? [...selection].sort((a, b) => a - b) : [...m.materials.keys()];
    const affected = m.materials.map((): unknown[] => []);
    m.morphs.forEach((x, k) => { if (x.type === MorphType.Material) for (const { material, ...o } of x.offsets) if (material >= 0) affected[material]?.push([k, o]); });
    const looks = (i: number) => { const { [origin]: _, name: _n, nameEn: _e, memo: _m, indexCount: _c, ...rest } = m.materials[i]; return JSON.stringify([rest, affected[i]]); };
    const groups: number[][] = [], open = new Map<string, number[]>();
    for (const i of chosen) {
      const key = looks(i), last = open.get(key);
      if (last && (!params.near || last.at(-1) === i - 1)) last.push(i); else { const group = [i]; groups.push(group); open.set(key, group); }
    }
    const many = groups.filter((g) => g.length > 1);
    if (many.length === 0) { note("まとめられる、同じ設定の材質はない"); return; }
    let next = m;
    // 後ろからまとめても、離れた組は互いに番号をずらすので、材質そのもので探す
    for (const g of many) { const items = new Set(g.map((i) => m.materials[i].name)); note(`${listNames([...items])}を、「${m.materials[g[0]].name}」にまとめる`); }
    const at = m.materials.map((_, i) => i);
    for (const g of many) {
      const indices = g.map((i) => at.indexOf(i));
      next = applyCommands(next, [{ op: "mergeMaterials", where: { indices } }]);
      for (const i of g.slice(1)) at.splice(at.indexOf(i), 1);
    }
    note(`材質は${m.materials.length}個から${next.materials.length}個になる`);
    if (many.some((g) => g.some((i, k) => k > 0 && i !== g[k - 1] + 1))) note("離れた材質もまとめた。半透明の所の重なり方を確かめる", "warning");
    Object.assign(model, next);
    select("materials", many.map((g) => at.indexOf(g[0])).sort((a, b) => a - b));
  },
};

const degrees = Math.PI / 180;
export const moveParts: Tool = {
  id: "move-parts", label: "部品を動かす", target: "materials",
  help: "選んだ材質を1つの部品として、移動、回転、拡大縮小する。その部品だけが使うボーン、剛体、ジョイントも一緒に動き、モーフの向きと大きさも合わせる",
  params: {
    x: { kind: "number", label: "移動 X（＋がモデルの左）", default: 0, step: 0.05, once: true, help: "1 = 約8cm" },
    y: { kind: "number", label: "移動 Y（＋が上）", default: 0, step: 0.05, once: true, help: "1 = 約8cm" },
    z: { kind: "number", label: "移動 Z（＋が後ろ）", default: 0, step: 0.05, once: true, help: "1 = 約8cm" },
    turnX: { kind: "number", label: "回転 X（度）", default: 0, step: 1, once: true },
    turnY: { kind: "number", label: "回転 Y（度）", default: 0, step: 1, once: true },
    turnZ: { kind: "number", label: "回転 Z（度）", default: 0, step: 1, once: true },
    scale: { kind: "number", label: "大きさの倍率", default: 1, min: 0.01, max: 100, step: 0.01, once: true },
    pivot: { kind: "choice", label: "回転と拡大の中心", default: "center", options: [{ value: "center", label: "部品の中心" }, { value: "bone", label: "支えるボーン" }, { value: "origin", label: "原点" }], help: "支えるボーンは、部品がいちばん強く付いている標準ボーン。髪なら頭" },
    rig: { kind: "boolean", label: "ボーンと剛体も動かす", default: true, help: "その部品だけが使うもの。体の標準ボーンは動かさない" },
  },
  run({ model, selection, params, note, select }) {
    const m = model as PmxModel, list = filled(m, selection), faces = facesOf(m, list), { x, y, z, turnX, turnY, turnZ, scale } = params;
    select("materials", selection);
    if ([x, y, z, turnX, turnY, turnZ].every((v) => v === 0) && scale === 1) { note("移動、回転、倍率のどれかを変えると動く"); return; }
    const anchor = params.pivot === "bone" ? anchorOf(m, m, faces) : null;
    let pivot: Vec3 = anchor?.here ?? [0, 0, 0];
    if (params.pivot === "center" || (params.pivot === "bone" && !anchor)) {
      const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity], { positions } = m.vertices;
      usedVertices(m, faces).forEach((on, v) => { if (on) for (let k = 0; k < 3; k++) { const p = positions[v * 3 + k]; if (p < low[k]) low[k] = p; if (p > high[k]) high[k] = p; } });
      pivot = low.map((p, k) => (p + high[k]) / 2) as unknown as Vec3;
    }
    if (params.pivot === "bone") note(anchor ? `「${anchor.name}」を中心にする` : "支えている標準ボーンがないので、部品の中心を使う", anchor ? "info" : "warning");
    const done = movePart(m, faces, { move: [x, y, z], rotation: [turnX * degrees, turnY * degrees, turnZ * degrees], scale, pivot }, params.rig);
    Object.assign(model, done.model);
    note(`${named(m, list)}を動かす${done.bones + done.bodies > 0 ? `。ボーン${done.bones}本、剛体${done.bodies}個も動く` : ""}`);
    if (done.shared > 0) note(`ほかの材質とつながっていた${done.shared}頂点を切り離す。境目にすき間ができないか確かめる`, "warning");
  },
};

export const mirrorParts: Tool = {
  id: "mirror-parts", label: "部品を反対側へコピー", target: "materials",
  help: "選んだ材質を左右反転した写しを、反対側に加える。左手のボーンに付いたものは、右手のボーンに付く。部品だけが使うボーンに反対側がなければ、剛体とジョイントごと作る",
  params: {
    replace: { kind: "items", target: "materials", label: "代わりに消す材質", help: "反対側に今あるもの。その材質だけが使っていたボーン、剛体、モーフも消す" },
    physics: { kind: "boolean", label: "剛体とジョイントも作る", default: true },
  },
  run({ model, selection, params, note, select }) {
    const m = model as PmxModel, list = filled(m, selection), faces = facesOf(m, list), replace: number[] = params.replace;
    for (const i of replace) if (!(i in m.materials)) throw new Error(`材質 ${i} はありません`); else if (list.includes(i)) throw new Error(`「${m.materials[i].name}」は、写す元に選ばれています`);
    let left = 0, right = 0;
    usedVertices(m, faces).forEach((on, v) => { if (on) { const x = m.vertices.positions[v * 3]; if (x > 0.02) left++; else if (x < -0.02) right++; } });
    if (Math.min(left, right) > (left + right) * 0.1) note("選んだ材質は左右にまたがっているので、写しが元と重なる。先に「材質を分ける」で左右に分ける", "warning");
    const done = mirrorPart(m, faces, params.physics, replace), added = done.added.map((i) => done.model.materials[i]);
    let next = done.model;
    note(`${listNames(added.map((x) => x.name))}を、${left >= right ? "右" : "左"}側に加える`);
    if (done.bones.length > 0) note(`ボーン${done.bones.length}本（${listNames(done.bones)}）、剛体${done.bodies}個、ジョイント${done.joints}個を作る`);
    if (done.alone.length > 0) note(`反対側のボーンがないので、元と同じボーンに付ける: ${listNames(done.alone)}`, "warning");
    if (replace.length > 0) {
      const removed = removePart(next, facesOf(next, replace.map((i) => done.map[i])).map((x) => 1 - x));
      next = removed.model;
      note(`${named(m, replace)}と、それだけが使っていたボーン${removed.bones}本、剛体${removed.bodies}個、モーフ${removed.morphs}個を消す`);
    }
    const made = new Set(added.map((x) => x[origin])), at = next.materials.flatMap((x, i) => (made.has(x[origin]) ? [i] : []));
    Object.assign(model, replace.length > 0 ? finish(next, m) : next);
    select("materials", at);
  },
};

/** before にあって after にない名前 */
function lost(before: readonly { readonly name: string }[], after: readonly { readonly name: string }[]): string[] {
  const left = new Map<string, number>();
  for (const { name } of after) left.set(name, (left.get(name) ?? 0) + 1);
  return before.flatMap(({ name }) => { const n = left.get(name) ?? 0; left.set(name, n - 1); return n > 0 ? [] : [name]; });
}
export const removeParts: Tool = {
  id: "remove-parts", label: "部品を削除して掃除", target: "materials",
  help: "選んだ材質と、その材質だけが使っていたボーン、剛体、ジョイント、モーフ、テクスチャの登録、頂点を消す。体の標準ボーンと、ほかの材質も使うものは残る。画像のファイルは消さない",
  params: { rig: { kind: "boolean", label: "ボーンなども消す", default: true, help: "その材質だけが使っていたボーン、剛体、ジョイント、モーフ。しないと、面と頂点とテクスチャの登録だけを消す" } },
  run({ model, selection, params, note, select }) {
    const m = model as PmxModel, gone = new Set(selection);
    if (gone.size === m.materials.length) throw new Error("すべての材質は消せません");
    if (m.tail.length > 0) throw new Error("ソフトボディを含むPMX 2.1のモデルでは、部品を消せません");
    // 面のない材質は、面からたどれないので、先に除く
    const ranges = faceRanges(m), empty = new Set([...gone].filter((i) => ranges[i][1] - ranges[i][0] < 3)), base = drop(m, "materials", (i) => empty.has(i));
    const left = [...m.materials.keys()].filter((i) => !empty.has(i)), keep = facesOf(base, left.flatMap((i, at) => (gone.has(i) ? [at] : []))).map((x) => 1 - x);
    const next = finish(params.rig ? removePart(base, keep).model : keepFaces(base, keep), m);
    note(`材質${m.materials.length - next.materials.length}個、頂点${m.vertices.count - next.vertices.count}個を消す`);
    for (const [label, key, unit] of [["ボーン", "bones", "本"], ["剛体", "rigidBodies", "個"], ["ジョイント", "joints", "個"], ["モーフ", "morphs", "個"], ["表示枠", "displayFrames", "個"]] as const) {
      const names = lost(m[key], next[key]);
      if (names.length > 0) note(`${label}${names.length}${unit}を消す: ${listNames(names)}`);
    }
    const textures = m.textures.filter((t) => !next.textures.includes(t));
    if (textures.length > 0) note(`テクスチャの登録${textures.length}個を消す: ${listNames(textures)}`);
    Object.assign(model, next);
    select("materials", []);
  },
};

export const partTools: readonly Tool[] = [moveParts, mirrorParts, duplicateParts, splitMaterial, mergeSame, removeParts];
