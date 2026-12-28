import { BoneFlag, WeightType } from "../model.ts";
import type { PmxBone, PmxModel, Vec3 } from "../model.ts";
import type { Tool, ToolContext } from "../plugin.ts";
import { splitWeight } from "../weights.ts";
import { along, boneMap, clamp, knownBones, length, lerp, sides, sub, unit } from "./skeleton.ts";

const { Rotatable, Movable, Visible, Operable } = BoneFlag;
const turn = Rotatable | Visible | Operable, move = turn | Movable;

const options = [
  ["root", "全ての親"], ["groove", "グルーブ"], ["waist", "腰"], ["upper2", "上半身2 ＊"], ["shoulder", "肩キャンセル（肩P・肩C）"], ["armTwist", "腕捩 ＊"], ["wristTwist", "手捩 ＊"],
  ["thumb0", "親指０ ＊"], ["legD", "足D・足先EX ＊"], ["legIk", "足IK親"], ["grip", "手持ちダミー"], ["view", "操作中心"],
] as const;
type Kind = (typeof options)[number][0];

/** 足りない準標準ボーンと、選んだボーンの調整用の親を加える */
export const addBones: Tool = {
  id: "add-bones", label: "準標準ボーンを追加",
  help: "足りないボーンだけを加える。＊の付いたものは、頂点のウェイトも自動で付け替える。頂点の位置と面は変えない",
  target: "bones", min: 0,
  params: {
    bones: {
      kind: "choices", label: "準標準ボーン", options: options.map(([value, label]) => ({ value, label })),
      default: ["root", "groove", "upper2", "shoulder", "armTwist", "wristTwist", "legD", "legIk"],
    },
    adjust: { kind: "boolean", label: "選んだボーンに調整用の親を付ける", default: false, help: "「〜調整」を同じ場所に加え、選んだボーンの親にする。モーションに上書きされずに、姿勢を直せる" },
  },
  run(context) {
    const { model, params, selection, note, select } = context, m: PmxModel = model;
    const chosen = new Set<string>(params.bones);
    if (chosen.size === 0 && !params.adjust) { note("加えるボーンを選んでください", "warning"); return; }
    // 途中で番号がずれるので、選ばれたボーンは中身で覚える
    const adjusted = params.adjust ? selection.map((i) => m.bones[i].name) : [];
    const sdef = m.vertices.weightTypes.reduce((n, t) => n + Number(t === WeightType.SDEF), 0);
    const rig = new Rig(context);
    for (const [kind] of options) if (chosen.has(kind)) makers[kind](rig);
    if (params.adjust) {
      if (adjusted.length === 0) note("調整用の親を付けるボーンが選ばれていません", "warning");
      for (const name of adjusted) rig.adjust(name);
    }
    const lost = sdef - m.vertices.weightTypes.reduce((n, t) => n + Number(t === WeightType.SDEF), 0);
    if (lost > 0) note(`付け替えでボーンが増えた頂点${lost}個は、SDEF から BDEF に変わります`, "warning");
    const made = m.bones.flatMap((b, i) => (rig.made.has(b.name) ? [i] : []));
    if (made.length > 0) select("bones", made);
    else note("加えるボーンはありません");
  },
};

interface New extends Partial<PmxBone> { readonly name: string; readonly nameEn: string; readonly at: number }

/** 名前でボーンを扱う。加えるたびに番号がずれるので、番号は使う直前に引く */
class Rig {
  readonly m: PmxModel;
  readonly made = new Set<string>();
  private readonly context: ToolContext;
  constructor(context: ToolContext) { this.context = context; this.m = context.model; }

  find(name: string): number { return boneMap(this.m).get(name) ?? this.m.bones.findIndex((b) => b.name === name); }
  bone(name: string): PmxBone { return this.m.bones[this.find(name)]; }
  at(name: string): Vec3 { return this.bone(name).position; }
  note(text: string, warning = false): void { this.context.note(text, warning ? "warning" : "info"); }

  /** これから作れるか。すでにあるか、元になるボーンがなければ、理由を伝える */
  ready(name: string, ...needs: string[]): boolean {
    if (this.find(name) >= 0) { this.note(`「${name}」はすでにあります`); return false; }
    const missing = needs.filter((x) => this.find(x) < 0);
    if (missing.length > 0) this.note(`「${name}」は、「${missing.join("」「")}」がないため作れません`, true);
    return missing.length === 0;
  }
  /** near は、表示枠で隣に並べるボーン。null なら表示枠に入れない */
  add({ at, ...bone }: New, near: string | null): void {
    this.context.apply({ op: "insert", target: "bones", at, items: [bone] });
    this.made.add(bone.name);
    if (near !== null) this.list(bone.name, near);
  }
  update(name: string, changes: Readonly<Record<string, unknown>>): void {
    this.context.apply({ op: "update", target: "bones", where: { indices: [this.find(name)] }, changes: Object.entries(changes).map(([path, value]) => ({ path, value })) });
  }
  adopt(parent: string, children: readonly number[]): void {
    if (children.length > 0) this.context.apply({ op: "update", target: "bones", where: { indices: children }, changes: [{ path: "parent", value: this.find(parent) }] });
  }
  childrenOf(name: string): number[] { const p = this.find(name); return this.m.bones.flatMap((b, i) => (b.parent === p ? [i] : [])); }
  /** from の表示先が、間に入ったボーンを通るようにする */
  chainTail(from: string, through: string): void {
    const { tailBone } = this.bone(from);
    if (tailBone === null || tailBone < 0) return;
    this.update(through, { tailBone });
    this.update(from, { tailBone: this.find(through) });
  }
  private list(name: string, near: string): void {
    const item = { kind: "bone" as const, index: this.find(name) }, ref = this.find(near);
    const { displayFrames: frames } = this.m;
    let frame = frames.findIndex((f) => !f.special && f.items.some((x) => x.kind === "bone" && x.index === ref));
    if (frame < 0) frame = frames.findIndex((f) => f.name === knownBones.get(name)?.frame);
    if (frame < 0) {
      this.context.apply({ op: "insert", target: "displayFrames", items: [{ name: knownBones.get(name)?.frame ?? "その他", nameEn: "", items: [item] }] });
      return;
    }
    const items = frames[frame].items.slice(), k = items.findIndex((x) => x.kind === "bone" && x.index === ref);
    items.splice(k < 0 ? items.length : k + 1, 0, item);
    this.setItems(frame, items);
  }
  setItems(frame: number, items: readonly unknown[]): void {
    this.context.apply({ op: "update", target: "displayFrames", where: { indices: [frame] }, changes: [{ path: "items", value: items }] });
  }
  /** 最初の枠（Root）の先頭に入れる。センターがそこにいれば、自分の枠へ移す */
  listAsRoot(name: string): void {
    const root = this.m.displayFrames[0];
    if (!root?.special) { this.list(name, "センター"); return; }
    const center = this.find("センター"), isCenter = (x: { kind: string; index: number }) => x.kind === "bone" && x.index === center;
    const had = root.items.some(isCenter);
    this.setItems(0, [{ kind: "bone", index: this.find(name) }, ...root.items.filter((x) => !isCenter(x))]);
    if (had) this.list("センター", "グルーブ");
  }
  /** from に付いた重みを分け直す。share は、頂点の位置から、ボーンの名前と割合を返す */
  split(from: string, share: (p: Vec3) => readonly (readonly [name: string, ratio: number])[]): number {
    const index = new Map<string, number>(), of = (name: string) => { let i = index.get(name); if (i === undefined) index.set(name, i = this.find(name)); return i; };
    return splitWeight(this.m.vertices, of(from), (x, y, z) => share([x, y, z]).map(([name, r]) => [of(name), r] as const));
  }
  /** 剛体の関連ボーンを移す */
  moveBodies(from: string, to: string, when: (p: Vec3) => boolean = () => true): void {
    const bone = this.find(from), indices = this.m.rigidBodies.flatMap((b, i) => (b.bone === bone && when(b.position) ? [i] : []));
    if (indices.length > 0) this.context.apply({ op: "update", target: "rigidBodies", where: { indices }, changes: [{ path: "bone", value: this.find(to) }] });
  }
  /** 選ばれたボーンの、調整用の親 */
  adjust(target: string): void {
    const i = this.m.bones.findIndex((b) => b.name === target), name = `${target}調整`;
    if (this.m.bones.some((b) => b.name === name)) { this.note(`「${name}」はすでにあります`); return; }
    const { position, parent, layer, nameEn, flags, tailBone, tailOffset } = this.m.bones[i];
    this.context.apply({ op: "insert", target: "bones", at: i, items: [{ name, nameEn: nameEn && `${nameEn}_adjust`, position, parent, layer, flags: turn | (flags & Movable), ...(tailBone !== null && tailBone >= 0 ? { tailBone } : { tailOffset: tailOffset ?? [0, 0, 0] }) }] });
    this.made.add(name);
    this.context.apply({ op: "update", target: "bones", where: { indices: [i + 1] }, changes: [{ path: "parent", value: i }] });
    const frame = this.m.displayFrames.findIndex((f) => f.items.some((x) => x.kind === "bone" && x.index === i + 1));
    if (frame >= 0) this.setItems(frame, this.m.displayFrames[frame].items.flatMap((x) => (x.kind === "bone" && x.index === i + 1 ? [{ kind: "bone", index: i }, x] : [x])));
    this.note(`「${name}」を「${target}」の親に加える`);
  }
}

const count = (n: number) => `（頂点${n}個のウェイトを付け替え）`;

/** 腕とひじ、ひじと手首の間に入れる、捩りのボーン。25、50、75％だけ回る補助のボーンに、ねじれを散らす */
function twist(rig: Rig, name: string, nameEn: string, from: string, to: string): void {
  if (!rig.ready(name, from, to)) return;
  const a = rig.at(from), b = rig.at(to), axis = unit(sub(b, a)), { layer } = rig.bone(from), steps = [0.25, 0.5, 0.75];
  if (!axis) { rig.note(`「${name}」は、「${from}」と「${to}」が同じ位置にあるため作れません`, true); return; }
  if (steps.some((_, k) => rig.m.bones.some((x) => x.name === `${name}${k + 1}`))) { rig.note(`「${name}」は、補助のボーンだけがすでにあるため作れません`, true); return; }
  rig.add({ name, nameEn, at: rig.find(from) + 1, parent: rig.find(from), position: lerp(a, b, 0.6), layer, flags: turn, fixedAxis: axis }, from);
  steps.forEach((ratio, k) => rig.add({
    name: `${name}${k + 1}`, nameEn: `${nameEn}${k + 1}`, at: rig.find(from) + 2 + k, parent: rig.find(from), position: lerp(a, b, ratio), layer, flags: Rotatable, inherit: { parent: rig.find(name), ratio },
  }, null));
  if (rig.bone(to).parent === rig.find(from)) rig.adopt(name, [rig.find(to)]);
  const stations = [from, ...steps.map((_, k) => `${name}${k + 1}`), name];
  const changed = rig.split(from, (p) => {
    const t = clamp(along(p, a, b)) * 4, k = Math.min(Math.floor(t), 3);
    return [[stations[k], 1 - (t - k)], [stations[k + 1], t - k]];
  });
  rig.note(`「${name}」と、補助の「${name}1」〜「${name}3」を加える${count(changed)}`);
}

const makers: Record<Kind, (rig: Rig) => void> = {
  root(rig) {
    const name = "全ての親";
    if (!rig.ready(name)) return;
    rig.add({ name, nameEn: "root", at: 0, position: [0, 0, 0], flags: move }, null);
    const view = rig.find("操作中心");
    rig.adopt(name, rig.m.bones.flatMap((b, i) => (b.parent < 0 && i !== 0 && i !== view ? [i] : [])));
    if (rig.find("センター") >= 0) rig.update(name, { tailBone: rig.find("センター") });
    rig.listAsRoot(name);
    rig.note(`「${name}」を、すべてのボーンの親に加える`);
  },
  groove(rig) {
    const name = "グルーブ", from = "センター";
    if (!rig.ready(name, from)) return;
    // IKは体の上下に付いていかないので、センターに残す
    const position = rig.at(from), { layer } = rig.bone(from);
    rig.add({ name, nameEn: "groove", at: rig.find(from) + 1, parent: rig.find(from), position: [position[0], position[1] * 1.02, position[2]], layer, flags: move, tailOffset: [0, 1, 0] }, from);
    rig.adopt(name, rig.childrenOf(from).filter((i) => i !== rig.find(name) && !rig.m.bones[i].ik));
    rig.note(`「${name}」を「${from}」の下に加える`);
  },
  waist(rig) {
    const name = "腰", upper = "上半身", lower = "下半身";
    if (!rig.ready(name, upper, lower, "左足", "右足")) return;
    const { parent, layer, position } = rig.bone(lower), above = rig.m.bones[parent]?.name;
    if (above === undefined || rig.bone(upper).parent !== parent) { rig.note(`「${name}」は、「${upper}」と「${lower}」の親が同じでないため作れません`, true); return; }
    const y = position[1] + ((rig.at("左足")[1] + rig.at("右足")[1]) / 2 - position[1]) * 0.6;
    rig.add({ name, nameEn: "waist", at: parent + 1, parent, position: [0, y, position[2]], layer, flags: turn, tailOffset: [0, position[1] - y, 0] }, above);
    rig.adopt(name, [rig.find(upper), rig.find(lower)]);
    for (const s of sides) {
      const cancel = `腰キャンセル${s}`, leg = `${s}足`;
      if (rig.find(cancel) >= 0 || rig.bone(leg).parent !== rig.find(lower)) continue;
      rig.add({ name: cancel, nameEn: `waist_cancel_${s === "左" ? "L" : "R"}`, at: rig.find(leg), parent: rig.find(lower), position: rig.at(leg), layer: rig.bone(leg).layer, flags: Rotatable, inherit: { parent: rig.find(name), ratio: -1 } }, null);
      rig.adopt(cancel, [rig.find(leg)]);
    }
    rig.note(`「${name}」と、足に腰の回転を伝えない「腰キャンセル」を加える`);
  },
  upper2(rig) {
    const name = "上半身2", from = "上半身", to = "首";
    if (!rig.ready(name, from, to)) return;
    const a = rig.at(from), b = rig.at(to), middle = 0.4, { layer } = rig.bone(from), place = (p: Vec3) => along(p, a, b);
    rig.add({ name, nameEn: "upper body2", at: rig.find(from) + 1, parent: rig.find(from), position: lerp(a, b, middle), layer, flags: turn, tailBone: rig.find(to) }, from);
    rig.adopt(name, rig.childrenOf(from).filter((i) => i !== rig.find(name) && place(rig.m.bones[i].position) >= middle));
    if (rig.bone(from).tailBone === rig.find(to)) rig.update(from, { tailBone: rig.find(name) });
    const changed = rig.split(from, (p) => { const w = clamp((place(p) - middle) / 0.4 + 0.5); return [[from, 1 - w], [name, w]]; });
    rig.moveBodies(from, name, (p) => place(p) >= middle);
    rig.note(`「${name}」を「${from}」と「${to}」の間に加える${count(changed)}`);
  },
  shoulder(rig) {
    for (const s of sides) {
      const [p, c, shoulder, arm] = ["肩P", "肩C", "肩", "腕"].map((x) => s + x), en = s === "左" ? "L" : "R";
      if (!rig.ready(p, shoulder, arm)) continue;
      if (rig.find(c) >= 0 || rig.bone(arm).parent !== rig.find(shoulder)) { rig.note(`「${p}」は、「${arm}」の親が「${shoulder}」ではないため作れません`, true); continue; }
      const { parent, position, layer } = rig.bone(shoulder);
      rig.add({ name: p, nameEn: `shoulderP_${en}`, at: rig.find(shoulder), parent, position, layer, flags: turn }, shoulder);
      rig.adopt(p, [rig.find(shoulder)]);
      rig.add({ name: c, nameEn: `shoulderC_${en}`, at: rig.find(arm), parent: rig.find(shoulder), position: rig.at(arm), layer: rig.bone(arm).layer, flags: Rotatable, inherit: { parent: rig.find(p), ratio: -1 } }, null);
      rig.adopt(c, [rig.find(arm)]);
      rig.note(`「${p}」と「${c}」を加える`);
    }
  },
  armTwist(rig) { for (const s of sides) twist(rig, `${s}腕捩`, `arm twist_${s === "左" ? "L" : "R"}`, `${s}腕`, `${s}ひじ`); },
  wristTwist(rig) { for (const s of sides) twist(rig, `${s}手捩`, `wrist twist_${s === "左" ? "L" : "R"}`, `${s}ひじ`, `${s}手首`); },
  thumb0(rig) {
    for (const s of sides) {
      const [name, hand, thumb] = ["親指０", "手首", "親指１"].map((x) => s + x);
      if (!rig.ready(name, hand, thumb)) continue;
      const a = rig.at(hand), b = rig.at(thumb), { layer } = rig.bone(thumb), start = lerp(a, b, 0.4), size = length(sub(b, a));
      rig.add({ name, nameEn: `thumb0_${s === "左" ? "L" : "R"}`, at: rig.find(thumb), parent: rig.find(hand), position: start, layer, flags: turn, tailBone: rig.find(thumb) }, thumb);
      rig.update(name, { tailBone: rig.find(thumb) });
      if (rig.bone(thumb).parent === rig.find(hand)) rig.adopt(name, [rig.find(thumb)]);
      // 親指の付け根のまわりだけ。先へ行くほど、線に近いほど強い
      const changed = rig.split(hand, (p) => {
        const t = along(p, start, b), near = length(sub(p, lerp(start, b, clamp(t))));
        const w = clamp(t + 0.3) * clamp(1.5 - near / Math.max(size * 0.4, 1e-6));
        return [[hand, 1 - w], [name, w]];
      });
      rig.note(`「${name}」を加える${count(changed)}`);
    }
  },
  legD(rig) {
    for (const s of sides) {
      const en = s === "左" ? "L" : "R", leg = ["足", "ひざ", "足首"].map((x) => s + x), ankle = leg[2], ex = `${s}足先EX`;
      const copies = leg.map((x) => `${x}D`), there = copies.filter((x) => rig.find(x) >= 0);
      let changed = 0;
      if (there.length > 0 && there.length < 3) { rig.note(`「${there.join("」「")}」だけがあるため、${s}足のDボーンは作れません`, true); continue; }
      if (there.length === 0) {
        if (!rig.ready(copies[0], ...leg)) continue;
        // IKで決まった足の角度を写すので、IKより後の階層で動かす
        const ik = rig.find(`${s}足ＩＫ`), layer = Math.max(...leg.map((x) => rig.bone(x).layer), ik < 0 ? 0 : rig.m.bones[ik].layer) + 1;
        leg.forEach((x, k) => {
          rig.add({
            name: copies[k], nameEn: `${["leg", "knee", "ankle"][k]}D_${en}`, at: rig.m.bones.length, parent: k === 0 ? rig.bone(x).parent : rig.find(copies[k - 1]), position: rig.at(x), layer, flags: turn, inherit: { parent: rig.find(x), ratio: 1 },
          }, k === 0 ? x : copies[k - 1]);
          changed += rig.split(x, () => [[copies[k], 1]]);
          rig.moveBodies(x, copies[k]);
        });
      }
      if (rig.ready(ex, copies[2])) {
        const a = rig.at(ankle), tip = toe(rig, s), start = lerp(a, tip, 0.65), forward: Vec3 = [tip[0], a[1], tip[2]];
        rig.add({ name: ex, nameEn: `toe EX_${en}`, at: rig.m.bones.length, parent: rig.find(copies[2]), position: start, layer: rig.bone(copies[2]).layer, flags: turn, tailOffset: [0, 0, -1] }, copies[2]);
        changed += rig.split(copies[2], (p) => { const w = clamp((along(p, a, forward) - 0.65) / 0.3 + 0.5); return [[copies[2], 1 - w], [ex, w]]; });
      }
      if (changed > 0) rig.note(`${s}足のDボーンと足先EXを加える${count(changed)}`);
    }
  },
  legIk(rig) {
    for (const s of sides) {
      const name = `${s}足IK親`, ik = `${s}足ＩＫ`;
      if (!rig.ready(name, ik)) continue;
      const { parent, layer, position: [x, y, z] } = rig.bone(ik);
      rig.add({ name, nameEn: `leg IKP_${s === "左" ? "L" : "R"}`, at: rig.find(ik), parent, position: [x, 0, z], layer, flags: move, tailOffset: [0, y, 0] }, ik);
      rig.adopt(name, [rig.find(ik)]);
      rig.note(`「${name}」を「${ik}」の親に加える`);
    }
  },
  grip(rig) {
    for (const s of sides) {
      const [name, hand, finger] = ["ダミー", "手首", "中指１"].map((x) => s + x);
      if (!rig.ready(name, hand, finger)) continue;
      rig.add({ name, nameEn: `dummy_${s === "左" ? "L" : "R"}`, at: rig.m.bones.length, parent: rig.find(hand), position: lerp(rig.at(hand), rig.at(finger), 0.7), layer: rig.bone(hand).layer, flags: move, tailOffset: [0, 0, -1] }, hand);
      rig.note(`「${name}」を「${hand}」の下に加える`);
    }
  },
  view(rig) {
    const name = "操作中心";
    if (!rig.ready(name)) return;
    rig.add({ name, nameEn: "view cnt", at: 0, position: [0, 0, 0], flags: move, tailOffset: [0, 0, 0] }, null);
    rig.listAsRoot(name);
    rig.note(`「${name}」を先頭に加える`);
  },
};

/** つま先の位置。つま先ＩＫ、足首の表示先、足の長さからの見当の順に探す */
function toe(rig: Rig, side: string): Vec3 {
  const ankle = rig.bone(`${side}足首`), a = ankle.position, ik = rig.find(`${side}つま先ＩＫ`);
  if (ik >= 0) return rig.m.bones[ik].position;
  const tail = ankle.tailBone !== null && ankle.tailBone >= 0 ? sub(rig.m.bones[ankle.tailBone].position, a) : ankle.tailOffset;
  if (tail && Math.hypot(tail[0], tail[2]) > a[1] * 0.2) return [a[0] + tail[0], Math.max(0, a[1] + tail[1]), a[2] + tail[2]];
  return [a[0], 0, a[2] - Math.max(a[1], 0.1) * 1.3];
}
