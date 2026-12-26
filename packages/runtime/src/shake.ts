/** 揺れものを確かめるための、部位ごとの体の動かし方。画面の「揺らす」と物理テストが同じものを使う。 */
import { boneMap, isUnder } from "@pmxforge/core";
import type { PmxModel } from "@pmxforge/core";
import { eulerYxzToQuat, finite, quatMul, quatNormalize, rotateAdd } from "./math.ts";
import type { ModelRuntime } from "./runtime.ts";

export const shakeKinds = ["body", "long-hair", "short-hair", "bust", "skirt", "twirl"] as const;
export type ShakeKind = (typeof shakeKinds)[number];

type Part = "root" | "center" | "chest" | "head" | "hips" | "leftLeg" | "rightLeg" | "leftKnee" | "rightKnee"
  | "leftFoot" | "rightFoot" | "leftArm" | "rightArm" | "leftElbow" | "rightElbow";
/** 動かすボーンと、受け持つ割合。首と頭のように分け合うものは、片方しかなければ、そちらがすべて受け持つ */
const partBones: Readonly<Record<Exclude<Part, "root">, readonly (readonly [string, number])[]>> = {
  center: [["センター", 1]], chest: [["上半身", 0.5], ["上半身2", 0.5]], head: [["首", 0.4], ["頭", 0.6]], hips: [["下半身", 1]],
  leftLeg: [["左足", 1]], rightLeg: [["右足", 1]], leftKnee: [["左ひざ", 1]], rightKnee: [["右ひざ", 1]],
  // 足先は、IKの行き先を動かす。ひざは自然に曲がる
  leftFoot: [["左足ＩＫ", 1]], rightFoot: [["右足ＩＫ", 1]], leftArm: [["左腕", 1]], rightArm: [["右腕", 1]], leftElbow: [["左ひじ", 1]], rightElbow: [["右ひじ", 1]],
};

/** 1つの瞬間の動きを書き込む先 */
interface Pose {
  /** 角度（度）。x は正で、頭と胴なら反る向き、足なら前へ上がる向き。y は左右の向き、z は左右の傾き */
  turn(part: Part, x: number, y: number, z: number): void;
  /** 移動。1 は、標準的な背丈のモデルでの1単位 */
  move(part: Part, x: number, y: number, z: number): void;
  /** 立っている所を軸に、体ごと回す（度）。足先の移動も一緒に回すため、最後に呼ぶ */
  spin(degrees: number): void;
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
/**
 * 決めた時刻に決めた値を通る、滑らかな曲線。山と谷では止まり、途中の点は止まらずに通り抜ける。
 * 部位ごとに時刻をずらすと、胴が先に動いて頭や腕が後から付いてくる、生き物らしい動きになる。
 */
function curve(t: number, ...keys: readonly (readonly [time: number, value: number])[]): number {
  const last = keys.length - 1;
  if (t <= keys[0][0]) return keys[0][1];
  if (t >= keys[last][0]) return keys[last][1];
  const k = keys.findIndex(([time]) => time > t) - 1;
  const slope = (i: number) => (keys[i + 1][1] - keys[i][1]) / (keys[i + 1][0] - keys[i][0]);
  const tangent = (i: number) => { const a = i > 0 ? slope(i - 1) : 0, b = i < last ? slope(i) : 0; return a * b > 0 ? 2 * a * b / (a + b) : 0; };
  const length = keys[k + 1][0] - keys[k][0], u = (t - keys[k][0]) / length, v = 1 - u;
  return keys[k][1] * v * v * (1 + 2 * u) + keys[k + 1][1] * u * u * (1 + 2 * v) + length * u * v * (tangent(k) * v - tangent(k + 1) * u);
}
/** 両腕。lift は横へ開く角度、swing は前後に互い違いに振る角度（正は左が前）、bend はひじを前へ曲げる角度 */
function arms(pose: Pose, lift: number, swing = 0, bend = 0): void {
  pose.turn("leftArm", swing, 0, lift);
  pose.turn("rightArm", -swing, 0, -lift);
  pose.turn("leftElbow", 0, bend, 0);
  pose.turn("rightElbow", 0, -bend, 0);
}
/** 踏み切り0.3秒、宙に air 秒、着地の沈み込み。長く浮くほど高く跳ぶ */
function jump(t: number, from: number, air: number, pose: Pose): void {
  const u = Math.min(1, Math.max(0, (t - from - 0.3) / air)), up = 4 * u * (1 - u), land = from + 0.3 + air;
  pose.move("root", 0, 12.5 * air * air * up, 0);
  pose.move("center", 0, -2.4 * air * (hold(t, from, 0.3, 0.15) + hold(t, land, 0.34, 0.12)), 0);
  for (const foot of ["leftFoot", "rightFoot"] as const) pose.move(foot, 0, 0.7 * up, 1.1 * up);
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
    label: "長い髪", help: "左右へ大きく振り向き、うつむいてから髪を後ろへ払い、首をかしげる", seconds: 7, needs: ["head"],
    pose(t, pose) {
      const look = (at: number) => curve(at, [0, 0], [0.25, -8], [0.85, 55], [1.55, -58], [2.2, 40], [2.8, 0]);
      const nod = (at: number) => curve(at, [2.6, 0], [3.35, -38], [3.8, 30], [4.4, -5], [4.9, 0]);
      const tilt = (at: number) => curve(at, [4.6, 0], [5.2, 26], [5.9, -24], [6.4, 6], [6.8, 0]);
      // 胴が先に動き、頭が少し遅れて追い越す
      const body = t + 0.12;
      pose.turn("head", nod(t), look(t), tilt(t));
      pose.turn("chest", 0.35 * nod(body), 0.35 * look(body), 0.25 * tilt(body));
      pose.move("center", -0.012 * look(body) - 0.02 * tilt(body), -0.006 * Math.abs(look(body)) - 0.012 * Math.abs(nod(body)), 0);
      arms(pose, 0.12 * Math.abs(look(t - 0.1)) + 0.3 * Math.abs(nod(t - 0.1)) + 0.25 * Math.abs(tilt(t - 0.1)), 0.15 * look(t - 0.1));
    },
  },
  "short-hair": {
    label: "短い髪", help: "小さく首を横に振り、うなずき、首をかしげて弾む", seconds: 4.8, needs: ["head"],
    pose(t, pose) {
      const no = wave(t, 0, 4, 3.4), yes = wave(t, 1.35, 3, 2.8), bounce = wave(t, 2.7, 4, 2.6);
      pose.turn("head", 9 * yes - 3 * curve(t, [0, 0], [0.3, 1], [0.9, 1], [1.3, 0]), 13 * no, curve(t, [2.5, 0], [2.8, 11], [3.3, 11], [3.65, -11], [4.2, -11], [4.6, 0]) + 2 * bounce);
      pose.turn("chest", 2 * yes, -2 * no, curve(t, [2.45, 0], [2.75, -4], [3.25, -4], [3.6, 4], [4.15, 4], [4.55, 0]));
      pose.move("center", 0, -0.15 * Math.abs(yes) - 0.22 * Math.abs(bounce), 0);
      arms(pose, 5 * Math.abs(no) + 6 * Math.abs(bounce));
    },
  },
  bust: {
    label: "胸", help: "小さく、次に大きくジャンプして、胸を左右にひねり、横に振る", seconds: 6, needs: ["chest"],
    pose(t, pose) {
      jump(t, 0, 0.42, pose);
      jump(t, 1.05, 0.56, pose);
      const twist = wave(t, 2.6, 2.5, 1.6), sway = wave(t, 4.25, 2, 1.4), lean = curve(t, [0, 0], [0.2, -8], [0.5, 4], [0.9, -6], [1.25, -11], [1.6, 6], [2.1, -8], [2.5, 0]);
      pose.turn("chest", lean, 26 * twist, 11 * sway);
      // 顔は前を向いたまま、腰は逆へひねる
      pose.turn("head", -0.6 * lean, -17 * twist, -6 * sway);
      pose.turn("hips", 0, -9 * twist, -5 * sway);
      pose.move("center", -0.35 * sway, -0.15 * Math.abs(twist), 0);
      arms(pose, curve(t, [0, 0], [0.25, -6], [0.55, 24], [0.95, 2], [1.3, -8], [1.7, 48], [2.25, 6], [2.7, 16], [5.2, 14], [5.9, 0]), -10 * twist, curve(t, [2.3, 0], [2.8, 30], [5.1, 30], [5.8, 0]));
    },
  },
  skirt: {
    label: "スカート", help: "腰を横に振ってひねり、ももを片方ずつ高く上げ、大きく足踏みする", seconds: 8.6, needs: ["hips", "leftLeg", "rightLeg"],
    pose(t, pose) {
      const sway = wave(t, 0, 2, 1), twist = wave(t, 2.2, 2, 1.2), stride = wave(t, 6.8, 2, 1.15), left = hold(t, 4, 1.3, 0.4), right = hold(t, 5.4, 1.3, 0.4);
      const march = left - right + stride;
      pose.move("center", 0.9 * sway, -0.3 * Math.abs(sway) - 0.2 * Math.abs(twist), 0);
      pose.turn("hips", 0, 28 * twist, 12 * sway);
      // 上半身は腰と逆へ動かして、釣り合いを取る
      pose.turn("chest", -3 * (left + right), -14 * twist - 7 * march, -8 * sway);
      pose.turn("head", 0, 9 * twist + 5 * march, 5 * wave(t, 0.1, 2, 1));
      arms(pose, curve(t, [0, 0], [0.5, 20], [3.6, 24], [4.3, 12], [7.9, 12], [8.5, 0]), -28 * march, curve(t, [3.6, 0], [4.3, 25], [7.9, 25], [8.5, 0]));
      if (t < 3.95) return;
      pose.freeLegs();
      pose.turn("leftLeg", 85 * left + 38 * stride, 0, 0);
      pose.turn("rightLeg", 85 * right - 38 * stride, 0, 0);
      pose.turn("leftKnee", -80 * left - 25 * Math.abs(stride), 0, 0);
      pose.turn("rightKnee", -80 * right - 25 * Math.abs(stride), 0, 0);
    },
  },
  twirl: {
    label: "くるりと回る", help: "ぐっとためて片足で一気に1回転し、ぴたっと止まって決め、おじぎで締める", seconds: 3.6, needs: [],
    pose(t, pose) {
      // 0.46秒までため、0.8秒ほどで回りきる。体は急に止め、髪や服だけを後から追いつかせる
      pose.move("rightFoot", 0, curve(t, [0.46, 0], [0.6, 2], [1.08, 1.9], [1.25, 0], [1.75, 0], [1.87, 0.3], [2, 0], [2.85, 0], [3, 0.3], [3.15, 0]), curve(t, [0.46, 0], [0.6, 1.5], [1.08, 1.4], [1.25, 0], [1.75, 0], [2, 1.5], [2.85, 1.5], [3.15, 0]));
      pose.move("center", 0, curve(t, [0, 0], [0.36, -1.3], [0.46, -1.35], [0.6, 0.2], [1.12, 0.15], [1.29, -0.7], [1.48, 0], [1.7, 0], [2.02, -1.3], [2.8, -1.3], [3.3, 0]), 0);
      pose.turn("chest", curve(t, [0, 0], [0.38, -8], [0.6, 5], [1.12, 4], [1.28, -4], [1.46, 6], [1.7, 5], [2.02, -17], [2.8, -17], [3.35, 0]), curve(t, [0, 0], [0.36, -28], [0.46, -28], [0.7, 16], [1.05, 10], [1.28, -7], [1.46, 0]), 0);
      // 顔は前を見たまま残り、一気に追い越して、体より先に前へ戻る
      pose.turn("head", curve(t, [1.75, 0], [2.1, -12], [2.75, -10], [3.2, 3], [3.5, 0]), curve(t, [0, 0], [0.4, 36], [0.48, 36], [0.72, -26], [1.02, 18], [1.22, 0]), curve(t, [1.28, 0], [1.48, -5], [1.72, -5], [2.08, 10], [2.85, 10], [3.4, 0]));
      // 回る間は腕を体に引きつけ、止まる瞬間に開く
      arms(pose, curve(t, [0, 0], [0.38, 26], [0.46, 26], [0.62, -4], [1.08, -4], [1.28, 46], [1.42, 40], [1.72, 40], [2.05, 24], [2.85, 24], [3.45, 0]), curve(t, [0, 0], [0.38, -24], [0.46, -24], [0.64, 0]), curve(t, [0, 0], [0.38, 12], [0.46, 12], [0.62, 65], [1.08, 65], [1.28, 4], [1.72, 6], [2.05, 20], [2.85, 20], [3.45, 0]));
      pose.spin(curve(t, [0, 0], [0.36, -34], [0.46, -36], [0.64, 20], [1.08, 318], [1.26, 363], [1.38, 360]));
    },
  },
};

interface Bound { readonly parts: ReadonlyMap<Part, readonly (readonly [bone: number, share: number])[]>; readonly legIk: readonly number[]; readonly scale: number; readonly axis: readonly [x: number, z: number] }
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
  const center = bones[map.get("センター") ?? map.get("下半身") ?? map.get("頭") ?? -1]?.position ?? [0, 0, 0];
  return { parts, legIk, scale: height > 0 ? height / 17 : 1, axis: [finite(center[0]), finite(center[2])] };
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
    const { parts, legIk, scale, axis } = this.#bound!, size = this.kind === "body" ? 1 : scale;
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
      spin: (degrees) => {
        // 半回転を超えたら逆向きの角度で表し、1回転でちょうど元の値に戻す
        eulerYxzToQuat(turned, 0, 0, (degrees - 360 * Math.round(degrees / 360)) * degree, 0);
        for (const [bone] of parts.get("root")!) {
          const i = bone * 4, k = bone * 3, rest = model.bones[bone].position;
          if (!this.#rotations.has(bone)) this.#rotations.set(bone, [...q.subarray(i, i + 4)]);
          if (!this.#translations.has(bone)) this.#translations.set(bone, [...p.subarray(k, k + 3)]);
          rotateAdd(p, k, turned, 0, rest[0] + p[k] - axis[0], rest[1] + p[k + 1], rest[2] + p[k + 2] - axis[1], axis[0] - rest[0], -rest[1], axis[1] - rest[2]);
          quatMul(q, i, turned, 0, q, i);
          quatNormalize(q, i);
        }
      },
      freeLegs: () => { for (const bone of legIk) { if (!this.#ik.has(bone)) this.#ik.set(bone, ikEnabled[bone]); ikEnabled[bone] = 0; } },
    });
  }
}
