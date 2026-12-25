import { BoneFlag } from "../model.ts";
import type { PmxDisplayFrame, PmxModel } from "../model.ts";
import type { Tool } from "../plugin.ts";
import { knownBones, standardName } from "./skeleton.ts";

type Item = PmxDisplayFrame["items"][number];
/** 目、口、眉、その他の順。0（非表示）は最後 */
const panels = [2, 3, 1, 4, 0];
const rank = (panel: number) => { const i = panels.indexOf(panel); return i < 0 ? panels.length : i; };
/** 枠を新しく作るときの、並べる順と英名 */
const frameNames: Readonly<Record<string, string>> = { センター: "Center", ＩＫ: "IK", "体(上)": "Upper Body", 腕: "Arms", 指: "Fingers", "体(下)": "Lower Body", 足: "Legs", その他: "Others" };
/** 「スカート左前2」と「スカート右1」を、同じ仲間と見なすための名前 */
const stem = (name: string) => name.normalize("NFKC").replace(/[左右前後]|(?<![A-Za-z])[LR](?![A-Za-z])/g, "").replace(/[\d_.\-\s]+$/g, "").replace(/先$/, "").replace(/[\d_.\-\s]+$/g, "");

/** 表示枠の漏れと重なりを直し、表情を並べ替える */
export const tidyFrames: Tool = {
  id: "tidy-frames", label: "表示枠を整える",
  help: "どの表示枠にも入っていないボーンとモーフを入れ、重なりを除き、表情を目・口・眉・その他の順に並べる",
  params: {
    bones: { kind: "boolean", label: "ボーンの漏れを入れる", default: true, help: "名前の近いボーンと同じ枠に入れる。なければ、体の場所ごとの枠を作る" },
    morphs: { kind: "boolean", label: "モーフの漏れを入れる", default: true },
    sort: { kind: "boolean", label: "表情を目・口・眉・その他の順に並べる", default: true, help: "同じ種類の中の順は変えない" },
    list: { kind: "boolean", label: "モーフの一覧も同じ順に並べる", default: false, help: "モーフの番号が変わる" },
  },
  run({ model, params, apply, note }) {
    const m: PmxModel = model;
    const setItems = (frame: number, items: readonly Item[]) => apply({ op: "update", target: "displayFrames", where: { indices: [frame] }, changes: [{ path: "items", value: items }] });
    let changed = false;
    const say = (text: string) => { changed = true; note(text); };

    [["Root", "Root"], ["表情", "Exp"]].forEach(([name, nameEn], i) => {
      if (m.displayFrames[i]?.name === name && m.displayFrames[i].special) return;
      const at = m.displayFrames.findIndex((f) => f.name === name);
      if (at < 0) apply({ op: "insert", target: "displayFrames", at: Math.min(i, m.displayFrames.length), items: [{ name, nameEn, special: true, items: [] }] });
      else {
        if (at !== i) apply({ op: "move", target: "displayFrames", where: { indices: [at] }, to: i });
        apply({ op: "update", target: "displayFrames", where: { indices: [i] }, changes: [{ path: "special", value: true }] });
      }
      say(`${i + 1}番目に、初めからあるはずの「${name}」を置く`);
    });

    if (params.list) {
      const order = m.morphs.map((x, i) => [rank(x.panel), i]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, i]) => i);
      if (order.some((from, to) => from !== to)) {
        const now = [...order.keys()];
        order.forEach((from, to) => { const at = now.indexOf(from); if (at !== to) { apply({ op: "move", target: "morphs", where: { indices: [at] }, to }); now.splice(to, 0, ...now.splice(at, 1)); } });
        say("モーフの一覧を、目・口・眉・その他の順に並べる");
      }
    }

    const listed = { bone: new Map<number, number>(), morph: new Map<number, number>() };
    let twice = 0;
    m.displayFrames.forEach((frame, f) => {
      const items = frame.items.filter(({ kind, index }) => { if (listed[kind].has(index)) { twice++; return false; } listed[kind].set(index, f); return true; });
      if (items.length < frame.items.length) setItems(f, items);
    });
    if (twice > 0) say(`2回以上入っていたもの${twice}個を除く`);

    if (params.bones) {
      const operated = BoneFlag.Visible | BoneFlag.Operable, frameOf = new Map<string, number>();
      for (const [i, f] of listed.bone) if (m.bones[i] && !m.displayFrames[f].special) { const key = stem(m.bones[i].name); if (key !== "" && !frameOf.has(key)) frameOf.set(key, f); }
      const added = new Map<string, number[]>(), put = (name: string, i: number) => added.set(name, [...(added.get(name) ?? []), i]);
      m.bones.forEach((b, i) => {
        if ((b.flags & operated) !== operated || listed.bone.has(i)) return;
        const known = standardName(b.name), near = known === null ? frameOf.get(stem(b.name)) : undefined;
        if (known === "全ての親" || known === "操作中心") put("Root", i);
        else if (near !== undefined) put(m.displayFrames[near].name, i);
        else put(known !== null ? knownBones.get(known)!.frame : b.ik ? "ＩＫ" : "その他", i);
      });
      const order = Object.keys(frameNames);
      for (const [name, bones] of [...added].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))) {
        let f = m.displayFrames.findIndex((x) => x.name === name);
        if (f < 0) { apply({ op: "insert", target: "displayFrames", items: [{ name, nameEn: frameNames[name] ?? "", items: [] }] }); f = m.displayFrames.length - 1; }
        setItems(f, [...m.displayFrames[f].items, ...bones.map((index) => ({ kind: "bone" as const, index }))]);
        say(`「${name}」に、ボーン${bones.length}個を入れる: ${bones.slice(0, 8).map((i) => m.bones[i].name).join("、")}${bones.length > 8 ? " など" : ""}`);
      }
    }

    const face = 1, before = m.displayFrames[face].items;
    let items: Item[] = [...before];
    if (params.morphs) {
      // グループモーフの部品で、非表示のものは、わざと入れていない
      const lost = m.morphs.flatMap((x, i) => (x.panel !== 0 && !listed.morph.has(i) ? [i] : []));
      items.push(...lost.map((index) => ({ kind: "morph" as const, index })));
      if (lost.length > 0) say(`「表情」に、モーフ${lost.length}個を入れる: ${lost.slice(0, 8).map((i) => m.morphs[i].name).join("、")}${lost.length > 8 ? " など" : ""}`);
    }
    if (params.sort) {
      const panelOf = (x: Item) => (x.kind === "morph" ? rank(m.morphs[x.index]?.panel ?? 4) : -1);
      const sorted = [...items].sort((a, b) => panelOf(a) - panelOf(b));
      if (sorted.some((x, i) => x !== items[i])) { items = sorted; say("表情を、目・口・眉・その他の順に並べる"); }
    }
    if (items.length !== before.length || items.some((x, i) => x !== before[i])) setItems(face, items);
    if (!changed) note("表示枠に、直すところはありません");
  },
};
