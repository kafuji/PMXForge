import type { Tool } from "../plugin.ts";
import type { PmxModel } from "../model.ts";
import { boneMap, dot, isUnder, knownBones, sides, standardName, sub, unit } from "./skeleton.ts";

/** 捩りの軸は、この角度までのずれを許す */
const tolerance = Math.cos(5 * Math.PI / 180);

/** 標準ボーンとしての名前、親、捩りの軸を調べ、直す */
export const checkBones: Tool = {
  id: "check-bones", label: "標準ボーンを点検",
  help: "配布されているモーションがそのまま使えるように、標準ボーンの名前、親、捩りの軸を調べて直す",
  params: {
    fix: {
      kind: "choices", label: "直すもの", default: ["name", "parent", "axis"],
      options: [{ value: "name", label: "名前のずれ" }, { value: "parent", label: "親のつながり" }, { value: "axis", label: "捩りの軸" }],
    },
  },
  run({ model, params, apply, note, select }) {
    const m: PmxModel = model, fix: readonly string[] = params.fix, touched = new Set<number>();
    const update = (kind: string, index: number, path: string, value: unknown, text: string) => {
      if (!fix.includes(kind)) { note(`直していません: ${text}`, "warning"); return; }
      apply({ op: "update", target: "bones", where: { indices: [index] }, changes: [{ path, value }] });
      touched.add(index);
      note(text);
    };
    const map = boneMap(m), name = (i: number) => m.bones[i]?.name ?? "なし";

    for (const [right, i] of map) if (m.bones[i].name !== right) update("name", i, "name", right, `名前を「${m.bones[i].name}」から「${right}」にする`);
    m.bones.forEach((b, i) => { const right = standardName(b.name); if (right !== null && map.get(right) !== i) note(`「${b.name}」（${i}番）は「${right}」と重なっています。モーションでは片方しか動きません`, "warning"); });

    const known = new Map([...map].map(([right, i]) => [i, right]));
    for (const [right, i] of map) {
      const expected = knownBones.get(right)!.parents.filter((p) => map.has(p));
      if (expected.length === 0) continue;
      // 間に独自のボーンを挟むのは構わない。最初に出会う標準ボーンで判断する
      let at = m.bones[i].parent;
      for (let guard = 0; at >= 0 && at < m.bones.length && !known.has(at) && guard < m.bones.length; guard++) at = m.bones[at].parent;
      // 足ＩＫは、全ての親とセンターのどちらに付くモデルもある
      const free = m.bones[i].ik !== null && !expected[0].endsWith("IK親");
      if (at >= 0 && (free ? expected.includes(known.get(at) ?? "") : known.get(at) === expected[0])) continue;
      // IKの足は、どこにも属さないモデルもある
      if (m.bones[i].ik && m.bones[i].parent < 0) continue;
      const to = map.get(expected[0])!;
      if (isUnder(m, to, i)) { note(`「${right}」の親は「${expected[0]}」のはずですが、上下が逆になっているため直せません`, "warning"); continue; }
      update("parent", i, "parent", to, `「${right}」の親を「${name(m.bones[i].parent)}」から「${expected[0]}」にする`);
    }

    for (const s of sides) for (const [twist, from, to] of [["腕捩", "腕", "ひじ"], ["手捩", "ひじ", "手首"]]) {
      const [t, a, b] = [twist, from, to].map((x) => map.get(s + x));
      if (t === undefined || a === undefined || b === undefined) continue;
      const axis = unit(sub(m.bones[b].position, m.bones[a].position)), now = m.bones[t].fixedAxis && unit(m.bones[t].fixedAxis!);
      if (!axis || (now && Math.abs(dot(axis, now)) >= tolerance)) continue;
      update("axis", t, "fixedAxis", axis, `「${s}${twist}」の軸を、${from}から${to}への向きに${now ? "合わせる" : "制限する"}`);
    }

    const missing = [...knownBones].filter(([right, k]) => k.standard && !map.has(right)).map(([right]) => right);
    if (missing.length > 0) note(`ない標準ボーン（${missing.length}個）: ${missing.join("、")}`);
    if (touched.size > 0) select("bones", [...touched]);
    else note("標準ボーンに、直すところはありません");
  },
};
