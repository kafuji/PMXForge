/** お手本モデルの値を、選んだものへ写す道具。モデルごとに違う位置、向き、つながりは写さない。 */
import { readPath } from "../commands.ts";
import type { Change } from "../commands.ts";
import { pairNotes } from "../pairs.ts";
import type { PairRow } from "../pairs.ts";
import type { PmxJoint, PmxMaterial, PmxModel, PmxRigidBody } from "../model.ts";
import type { Tool } from "../plugin.ts";
import { collectionLabels, inRange, itemFields } from "../schema.ts";

export interface Kinds { materials: PmxMaterial; rigidBodies: PmxRigidBody; joints: PmxJoint }
export interface Group<T> {
  readonly value: string;
  readonly label: string;
  /** 初めから写す */
  readonly on: boolean;
  readonly paths: readonly string[];
  /** お手本の値が写せるものか。写せなければ、why を伝える */
  readonly when?: (from: T) => boolean;
  readonly why?: string;
}

function copier<C extends keyof Kinds>(id: string, target: C, never: string, groups: readonly Group<Kinds[C]>[]): Tool {
  const label = collectionLabels[target];
  return {
    id, label: `お手本から${label}の値を写す`, target, reference: true,
    help: `お手本モデルの${label}の値を、選んだ${label}に写す。${never}は写さない`,
    params: {
      from: { kind: "item", from: "reference", target, label: `お手本の${label}`, help: `1つ選ぶと、選んだ${label}のすべてにその値を写す。選ばなければ、下の対応表のとおりに写す` },
      pairs: { kind: "pairs", target, unless: "from", label: "対応表", help: `選んだ${label}のそれぞれに、お手本のどの${label}から写すか。直さなければ、同じ名前か、似た役割のものから写す` },
      fields: { kind: "choices", label: "写す項目", options: groups.map(({ value, label }) => ({ value, label })), default: groups.filter((g) => g.on).map((g) => g.value) },
    },
    run({ model, reference, selection, params, apply, note }) {
      const items = (model as PmxModel)[target] as readonly Kinds[C][], source = reference![target] as readonly Kinds[C][], rows = params.pairs as readonly PairRow[];
      if (params.from >= source.length) throw new Error(`お手本に${label} ${params.from} はありません`);
      const chosen = groups.filter((g) => params.fields.includes(g.value)), refused = new Map<string, string[]>();
      let copied = 0;
      const commands = selection.flatMap((i, k) => {
        const to = items[i], from = source[params.from >= 0 ? params.from : rows[k].from];
        if (!from) return [];
        copied++;
        const changes = chosen.flatMap((g): Change[] => {
          if (g.when?.(from) !== false) return g.paths.map((path) => ({ path, value: inRange(target, path, readPath(from, itemFields[target], path)) }));
          refused.set(g.why!, [...refused.get(g.why!) ?? [], to.name]);
          return [];
        });
        return changes.length > 0 ? [{ op: "update" as const, target, where: { indices: [i] }, changes }] : [];
      });
      if (commands.length > 0) apply(commands);
      const names = (list: readonly string[]) => `${list.slice(0, 5).map((n) => `「${n}」`).join("")}${list.length > 5 ? `ほか${list.length - 5}個` : ""}`;
      if (chosen.length === 0) note("写す項目が選ばれていません", "warning");
      else if (copied > 0) note(params.from >= 0 ? `お手本の「${source[params.from].name}」の値を、${copied}個に写す` : `${label}${copied}個に、対応表のとおりに写す`);
      if (params.from < 0) { const { guessed, alone } = pairNotes(rows); if (guessed) note(guessed); if (alone) note(alone, "warning"); }
      for (const [why, list] of refused) note(`${why}: ${names(list)}`, "warning");
    },
  };
}

/** 揺れものの道具でも使う項目 */
export const bodyGroups: readonly Group<PmxRigidBody>[] = [
  { value: "physics", label: "質量・減衰・反発・摩擦", on: true, paths: ["mass", "linearDamping", "angularDamping", "restitution", "friction"] },
  { value: "mode", label: "動き方", on: false, paths: ["mode"] },
  { value: "shape", label: "形状とサイズ", on: false, paths: ["shape", "size"] },
  { value: "collision", label: "グループと、衝突する相手", on: false, paths: ["group", "collisionMask"] },
];
export const jointGroups: readonly Group<PmxJoint>[] = [
  { value: "angularLimit", label: "回転の範囲", on: true, paths: ["angularMin", "angularMax"] },
  { value: "angularSpring", label: "回転ばね", on: true, paths: ["angularSpring"] },
  { value: "linearLimit", label: "移動の範囲", on: true, paths: ["linearMin", "linearMax"] },
  { value: "linearSpring", label: "移動ばね", on: true, paths: ["linearSpring"] },
];

export const copyTools: readonly Tool[] = [
  copier("copy-materials", "materials", "名前、テクスチャ、スフィア", [
    { value: "color", label: "色（拡散・反射・環境）", on: true, paths: ["diffuse.0", "diffuse.1", "diffuse.2", "specular", "specularPower", "ambient"] },
    { value: "alpha", label: "不透明度", on: false, paths: ["diffuse.3"] },
    { value: "edge", label: "輪郭の色と太さ", on: true, paths: ["edgeColor", "edgeSize"] },
    { value: "flags", label: "描画（両面・影・輪郭線）", on: true, paths: ["flags"] },
    { value: "toon", label: "共有トゥーン", on: true, paths: ["sharedToon", "toon"], when: (from) => from.sharedToon, why: "お手本のトゥーンは画像なので、写さない" },
    { value: "surface", label: "材質タイプ（RevivR）", on: true, paths: ["surface", "surfaceStrength"] },
    { value: "light", label: "発光・合成（RevivR）", on: false, paths: ["blend", "emission", "emissionColor", "emissionIntensity"] },
  ]),
  copier("copy-bodies", "rigidBodies", "名前、関連ボーン、位置、向き", bodyGroups),
  copier("copy-joints", "joints", "名前、つなぐ剛体、位置、向き", jointGroups),
];
