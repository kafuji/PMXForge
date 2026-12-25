import type { PmxModel, PmxVertexOffsets } from "../model.ts";
import type { Tool } from "../plugin.ts";
import { clamp } from "./skeleton.ts";

const styles = { kanji: ["左", "右"], bar: ["_L", "_R"], dot: [".L", ".R"] } as const;

/** 頂点モーフとUVモーフを、左右の2つに分ける */
export const splitMorphs: Tool = {
  id: "split-morphs", label: "モーフを左右に分ける",
  help: "まばたきなどを、左だけ、右だけのモーフに分ける。左右を同時に動かすと、元のモーフと同じ形になる",
  target: "morphs",
  params: {
    blend: { kind: "number", label: "中央のなじませ幅", default: 0.2, min: 0, step: 0.05, help: "体の中央（X=0）の両側で、少しずつ切り替える幅。0なら、まっすぐ分ける" },
    style: { kind: "choice", label: "名前の付け方", default: "kanji", options: [{ value: "kanji", label: "左・右" }, { value: "bar", label: "_L・_R" }, { value: "dot", label: ".L・.R" }] },
    keep: { kind: "boolean", label: "元のモーフを残す", default: true },
  },
  run({ model, selection, params, apply, note, select }) {
    const m: PmxModel = model, suffix = styles[params.style as keyof typeof styles], half: number = params.blend / 2, made: string[] = [];
    /** 左（X+）に渡す割合 */
    const left = (vertex: number) => { const x = m.vertices.positions[vertex * 3]; return half > 0 ? clamp((x + half) / (half * 2)) : x > 0 ? 1 : x < 0 ? 0 : 0.5; };
    const originals = selection.map((i) => m.morphs[i].name);
    // 後ろから足していけば、手前の番号は変わらない
    const done: number[] = [];
    for (const i of [...selection].sort((a, b) => b - a)) {
      const morph = m.morphs[i];
      if (morph.type === 0 || morph.type === 2 || morph.type >= 8) { note(`「${morph.name}」は、頂点モーフでもUVモーフでもないため分けられません`, "warning"); continue; }
      const names = suffix.map((x) => morph.name + x);
      if (names.some((x) => m.morphs.some((y) => y.name === x))) { note(`「${names.join("」か「")}」がすでにあるため、「${morph.name}」は分けませんでした`, "warning"); continue; }
      const { indices, values } = morph.offsets as PmxVertexOffsets, width = morph.type === 1 ? 3 : 4;
      const parts = names.map((name, side) => {
        const index: number[] = [], value: number[] = [];
        indices.forEach((vertex, k) => {
          const w = side === 0 ? left(vertex) : 1 - left(vertex);
          if (w === 0) return;
          index.push(vertex);
          for (let j = 0; j < width; j++) value.push(values[k * width + j] * w);
        });
        return { name, nameEn: morph.nameEn && `${morph.nameEn}${["_L", "_R"][side]}`, panel: morph.panel, type: morph.type, offsets: { indices: index, values: value } };
      });
      if (parts.some((x) => x.offsets.indices.length === 0)) { note(`「${morph.name}」は、片側の頂点しか動かさないため分けませんでした`, "warning"); continue; }
      apply({ op: "insert", target: "morphs", at: i + 1, items: parts });
      m.displayFrames.forEach((frame, f) => {
        if (!frame.items.some((x) => x.kind === "morph" && x.index === i)) return;
        const items = frame.items.flatMap((x) => (x.kind === "morph" && x.index === i ? [x, { kind: "morph", index: i + 1 }, { kind: "morph", index: i + 2 }] : [x]));
        apply({ op: "update", target: "displayFrames", where: { indices: [f] }, changes: [{ path: "items", value: items }] });
      });
      made.push(...names);
      done.push(i);
      note(`「${morph.name}」を「${names.join("」と「")}」に分ける`);
    }
    if (!params.keep && done.length > 0) {
      const gone = new Set(done.map((i) => originals[selection.indexOf(i)]));
      const used = [...gone].filter((name) => { const k = m.morphs.findIndex((x) => x.name === name); return m.morphs.some((x) => (x.type === 0 || x.type === 9) && x.offsets.some((o) => o.morph === k)); });
      if (used.length > 0) note(`「${used.join("」「")}」は、グループモーフが使っているため残します`, "warning");
      const names = [...gone].filter((x) => !used.includes(x));
      if (names.length > 0) apply({ op: "remove", target: "morphs", where: { names } });
    }
    if (made.length > 0) select("morphs", m.morphs.flatMap((x, i) => (made.includes(x.name) ? [i] : [])));
  },
};
