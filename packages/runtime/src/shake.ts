/** 揺れものを確かめるための、部位ごとの体の動かし方。画面の「揺らす」と物理テストが同じものを使う。 */
import { boneMap, isUnder } from "@pmxforge/core";
import type { PmxModel } from "@pmxforge/core";
import { eulerYxzToQuat, finite, quatMul, quatNormalize } from "./math.ts";
import type { ModelRuntime } from "./runtime.ts";

export const shakeKinds = ["body", "long-hair", "short-hair", "bust", "skirt"] as const;
export type ShakeKind = (typeof shakeKinds)[number];

type Part = "root" | "center" | "chest" | "head" | "hips" | "leftLeg" | "rightLeg" | "leftKnee" | "rightKnee";
/** 動かすボーンと、受け持つ割合。首と頭のように分け合うものは、片方しかなければ、そちらがすべて受け持つ */
const partBones: Readonly<Record<Exclude<Part, "root">, readonly (readonly [string, number])[]>> = {
  center: [["センター", 1]], chest: [["上半身", 0.5], ["上半身2", 0.5]], head: [["首", 0.4], ["頭", 0.6]], hips: [["下半身", 1]],
  leftLeg: [["左足", 1]], rightLeg: [["右足", 1]], leftKnee: [["左ひざ", 1]], rightKnee: [["右ひざ", 1]],
};

/** 1つの瞬間の動きを書き込む先 */
interface Pose {
  /** 角度（度）。x は正で、頭と胴なら反る向き、足なら前へ上がる向き。y は左右の向き、z は左右の傾き */
  turn(part: Part, x: number, y: number, z: number): void;
  /** 移動。1 は、標準的な背丈のモデルでの1単位 */
  move(part: Part, x: number, y: number, z: number): void;
  /** 足のIKを切って、足とひざの角度をそのまま使う */
  freeLegs(): void;
}
interface Shake {
  readonly label: string;
  readonly help: string;
  readonly seconds: number;
  /** どれか1つもなければ、この動きは使えない */
  readonly needs: readonly Part[];
  /** 始めと終わりは、必ず元の姿勢にする */
  readonly pose: (t: number, pose: Pose) => void;
}

const smooth = (v: number) => { const t = Math.min(1, Math.max(0, v)); return t * t * (3 - 2 * t); };
/** from 秒から始まる往復。両端は滑らかにつなぐ */
function wave(t: number, from: number, cycles: number, perSecond: number): number {
  const u = t - from, length = cycles / perSecond;
  return u <= 0 || u >= length ? 0 : Math.sin(2 * Math.PI * perSecond * u) * smooth(u / 0.15) * smooth((length - u) / 0.15);
}
/** from 秒から、ease 秒かけて1になり、length 秒後に0へ戻り終える */
const hold = (t: number, from: number, length: number, ease: number) => smooth((t - from) / ease) * smooth((from + length - t) / ease);
/** 踏み切り、宙にいる0.5秒、着地の沈み込み。全体で1.1秒 */
function jump(t: number, from: number, pose: Pose): void {
  const air = Math.min(1, Math.max(0, (t - from - 0.3) / 0.5));
  pose.move("root", 0, 14 * air * (1 - air), 0);
  pose.move("center", 0, -1.2 * (hold(t, from, 0.3, 0.15) + hold(t, from + 0.8, 0.3, 0.12)), 0);
}

export const shakes: Readonly<Record<ShakeKind, Shake>> = {
  body: {
    label: "全身", help: "体全体を、左右と上下に揺らす", seconds: 2.4, needs: [],
    pose(t, pose) {
      const fade = Math.max(0, Math.min(1, (2.4 - t) / 0.4, t / 0.2));
      pose.move("root", Math.sin(t * Math.PI * 2 * 1.4) * 2.5 * fade, Math.sin(t * Math.PI * 2 * 2.1) * 0.8 * fade, 0);
    },
  },
  "long-hair": {
    label: "長い髪", help: "頭を大きくゆっくり、左右、前後、斜めに振る", seconds: 6.6, needs: ["head"],
    pose(t, pose) {
      const yaw = wave(t, 0, 2, 0.75), nod = wave(t, 2.7, 1.5, 0.75), tilt = wave(t, 4.7, 1.5, 0.8);
      pose.turn("head", -32 * nod, 55 * yaw, 28 * tilt);
      pose.turn("chest", -8 * nod, 15 * yaw, 6 * tilt);
    },
  },
  "short-hair": {
    label: "短い髪", help: "頭を小さく小刻みに、左右、前後、斜めに振る", seconds: 3.6, needs: ["head"],
    pose(t, pose) {
      pose.turn("head", 8 * wave(t, 1.2, 4, 3.5), 12 * wave(t, 0, 4, 3.5), 8 * wave(t, 2.4, 4, 3.5));
    },
  },
  bust: {
    label: "胸", help: "2回ジャンプして、胸を左右にひねり、横に振る", seconds: 5, needs: ["chest"],
    pose(t, pose) {
      jump(t, 0, pose);
      jump(t, 1.1, pose);
      pose.turn("chest", 0, 25 * wave(t, 2.3, 2, 1.6), 10 * wave(t, 3.7, 2, 1.6));
    },
  },
  skirt: {
    label: "スカート", help: "腰を横に振ってひねり、ももを片方ずつ上げ、大きく足踏みする", seconds: 8.6, needs: ["hips", "leftLeg", "rightLeg"],
    pose(t, pose) {
      const sway = wave(t, 0, 2, 1), stride = wave(t, 6.8, 2, 1.15), left = hold(t, 4, 1.3, 0.4), right = hold(t, 5.4, 1.3, 0.4);
      pose.move("center", 0.9 * sway, 0, 0);
      pose.turn("hips", 0, 28 * wave(t, 2.2, 2, 1.2), 12 * sway);
      if (t < 3.95) return;
      pose.freeLegs();
      pose.turn("leftLeg", 85 * left + 38 * stride, 0, 0);
      pose.turn("rightLeg", 85 * right - 38 * stride, 0, 0);
      pose.turn("leftKnee", -80 * left - 25 * Math.abs(stride), 0, 0);
      pose.turn("rightKnee", -80 * right - 25 * Math.abs(stride), 0, 0);
    },
  },
};

interface Bound { readonly parts: ReadonlyMap<Part, readonly (readonly [bone: number, share: number])[]>; readonly legIk: readonly number[]; readonly scale: number }
function bind(model: PmxModel): Bound {
  const map = boneMap(model), { bones } = model;
  const parts = new Map<Part, readonly (readonly [number, number])[]>([["root", bones.flatMap((b, i) => (bones[b.parent] ? [] : [[i, 1] as const]))]]);
  for (const [part, wanted] of Object.entries(partBones)) {
    const found = wanted.flatMap(([name, share]) => (map.has(name) ? [[map.get(name)!, share] as const] : [])), total = found.reduce((sum, [, share]) => sum + share, 0);
    if (total > 0) parts.set(part as Part, found.map(([bone, share]) => [bone, share / total]));
  }
  const legs = ["左足", "右足"].flatMap((name) => map.get(name) ?? []);
  const legIk = bones.flatMap((b, i) => (b.ik && legs.some((leg) => isUnder(model, b.ik!.target, leg)) ? [i] : []));
  // 妖精も巨人も同じ見た目の動きになるよう、床から頭までの高さ（標準は約17）に合わせる
  const height = finite(bones[map.get("頭") ?? -1]?.position[1] ?? 0);
  return { parts, legIk, scale: height > 0 ? height / 17 : 1 };
}
const usable = (kind: ShakeKind, { parts }: Bound) => shakes[kind].needs.length === 0 || shakes[kind].needs.some((part) => parts.has(part));
/** この動きに使うボーンがあるか */
export const canShake = (model: PmxModel, kind: ShakeKind): boolean => usable(kind, bind(model));

const turned = new Float64Array(4), degree = Math.PI / 180;

/**
 * 今の姿勢（モーションやユーザーが決めた姿勢）の上に、揺らす動きを重ねる。
 * 姿勢を書き換える前とモデルを差し替える前に lift で外し、書き換えた後に apply で重ね直す。
 */
export class Shaker {
  readonly kind: ShakeKind;
  readonly seconds: number;
  #bones: PmxModel["bones"] | null = null;
  #bound: Bound | null = null;
  readonly #translations = new Map<number, readonly number[]>();
  readonly #rotations = new Map<number, readonly number[]>();
  readonly #ik = new Map<number, number>();

  constructor(kind: ShakeKind) {
    this.kind = kind;
    this.seconds = shakes[kind].seconds;
  }

  /** 重ねた動きを外して、元の姿勢に戻す */
  lift({ poseTranslations, poseRotations, ikEnabled }: ModelRuntime): void {
    for (const [bone, base] of this.#translations) poseTranslations.set(base, bone * 3);
    for (const [bone, base] of this.#rotations) poseRotations.set(base, bone * 4);
    for (const [bone, on] of this.#ik) ikEnabled[bone] = on;
    this.#translations.clear();
    this.#rotations.clear();
    this.#ik.clear();
  }

  apply(runtime: ModelRuntime, seconds: number): void {
    const { model, poseTranslations: p, poseRotations: q, ikEnabled } = runtime;
    this.lift(runtime);
    if (this.#bones !== model.bones) { this.#bones = model.bones; this.#bound = bind(model); }
    const { parts, legIk, scale } = this.#bound!, size = this.kind === "body" ? 1 : scale;
    if (seconds >= this.seconds) return;
    shakes[this.kind].pose(seconds, {
      turn: (part, x, y, z) => {
        for (const [bone, share] of parts.get(part) ?? []) {
          const i = bone * 4, k = share * degree;
          if (!this.#rotations.has(bone)) this.#rotations.set(bone, [...q.subarray(i, i + 4)]);
          eulerYxzToQuat(turned, 0, x * k, y * k, z * k);
          quatMul(q, i, turned, 0, q, i);
          quatNormalize(q, i);
        }
      },
      move: (part, x, y, z) => {
        for (const [bone] of parts.get(part) ?? []) {
          const i = bone * 3;
          if (!this.#translations.has(bone)) this.#translations.set(bone, [...p.subarray(i, i + 3)]);
          p[i] += x * size; p[i + 1] += y * size; p[i + 2] += z * size;
        }
      },
      freeLegs: () => { for (const bone of legIk) { if (!this.#ik.has(bone)) this.#ik.set(bone, ikEnabled[bone]); ikEnabled[bone] = 0; } },
    });
  }
}
