/** ウェイトや服の具合を確かめるための、定番のポーズ。腕の下がり具合がモデルごとに違うので、角度ではなく向きで決める。 */
import { boneMap } from "@pmxforge/core";
import type { PmxModel, Vec3 } from "@pmxforge/core";
import { eulerYxzToQuat, quatMul, rotateInv } from "./math.ts";
import { blockingIks, ikGroup, restPose, withBones } from "./pose.ts";
import type { Pose } from "./pose.ts";

export const standardPoseIds = [
  "arms-up", "arms-side", "arms-forward", "arms-down", "elbows", "wrists", "grip", "twist", "bend", "arch", "lean", "look", "leg-up", "stride", "legs-apart", "crouch",
] as const;
export type StandardPoseId = (typeof standardPoseIds)[number];
interface StandardPose {
  readonly label: string;
  readonly help: string;
  /** どれか1つもなければ、このポーズは使えない */
  readonly needs: readonly string[];
  readonly make: (body: Body) => void;
}

const up: Vec3 = [0, 1, 0], down: Vec3 = [0, -1, 0], front: Vec3 = [0, 0, -1], back: Vec3 = [0, 0, 1];
/** 左右。outer はモデルの左が正 */
const both = (run: (side: "左" | "右", outer: 1 | -1) => void) => { run("左", 1); run("右", -1); };
const arms = (body: Body, to: (outer: number) => Vec3) => both((s, o) => body.aim(`${s}腕`, `${s}ひじ`, to(o)));

export const standardPoses: Readonly<Record<StandardPoseId, StandardPose>> = {
  "arms-up": { label: "腕を上げる", help: "肩とわき、袖のウェイト", needs: ["左腕", "左ひじ"], make: (b) => { both((s, o) => b.turn(`${s}肩`, 0, 0, 12 * o)); arms(b, (o) => [0.35 * o, 1, 0]); } },
  "arms-side": { label: "腕を横に広げる", help: "わきと胸の横", needs: ["左腕", "左ひじ"], make: (b) => arms(b, (o) => [o, 0, 0]) },
  "arms-forward": { label: "腕を前に出す", help: "肩の前と背中", needs: ["左腕", "左ひじ"], make: (b) => arms(b, (o) => [0.12 * o, 0, -1]) },
  "arms-down": { label: "腕を下ろす", help: "肩の上とわき。袖や髪、スカートとの重なり", needs: ["左腕", "左ひじ"], make: (b) => arms(b, (o) => [0.18 * o, -1, 0]) },
  elbows: { label: "ひじを曲げる", help: "ひじのつぶれと、手首のひねり", needs: ["左ひじ", "左手首"], make: (b) => both((s, o) => { b.fold(`${s}ひじ`, `${s}手首`, front, 110); b.turn(`${s}手首`, 0, 0, -25 * o); }) },
  wrists: { label: "手首をひねる", help: "前腕のねじれ", needs: ["左ひじ", "左手首"], make: (b) => both((s, o) => b.spin([`${s}手捩`, `${s}手首`], `${s}ひじ`, `${s}手首`, 80 * o)) },
  grip: { label: "手を握る", help: "指の関節", needs: ["左人指１", "左中指１"], make: (b) => both((s) => {
    for (const finger of ["人指", "中指", "薬指", "小指"]) {
      const [first, second, third] = ["１", "２", "３"].map((n) => `${s}${finger}${n}`);
      b.curl(first, first, second, 65);
      b.curl(second, second, third, 80);
      b.curl(third, second, third, 60);
    }
    b.curl(`${s}親指１`, `${s}親指１`, `${s}親指２`, 20);
    b.curl(`${s}親指２`, `${s}親指１`, `${s}親指２`, 35);
  }) },
  twist: { label: "体をひねる", help: "腰と腹、首のねじれ", needs: ["上半身"], make: (b) => { b.turn("上半身", 0, -25, 0); b.turn("上半身2", 0, -15, 0); b.turn("首", 0, -8, 0); b.turn("頭", 0, -17, 0); } },
  bend: { label: "前にかがむ", help: "腹のつぶれと、前髪、胸元の服", needs: ["上半身"], make: (b) => { b.turn("上半身", -35, 0, 0); b.turn("上半身2", -20, 0, 0); b.turn("首", -8, 0, 0); b.turn("頭", -10, 0, 0); } },
  arch: { label: "後ろにそらす", help: "腹の伸びと、背中、後ろ髪", needs: ["上半身"], make: (b) => { b.turn("上半身", 15, 0, 0); b.turn("上半身2", 12, 0, 0); b.turn("首", 8, 0, 0); b.turn("頭", 12, 0, 0); } },
  lean: { label: "横に倒す", help: "わき腹", needs: ["上半身"], make: (b) => { b.turn("上半身", 0, 0, 18); b.turn("上半身2", 0, 0, 12); b.turn("頭", 0, 0, 12); } },
  look: { label: "振り向く", help: "首のねじれと、髪と肩の重なり", needs: ["頭"], make: (b) => { b.turn("首", 0, -25, 0); b.turn("頭", -8, -35, -6); } },
  "leg-up": { label: "片足を上げる", help: "足の付け根、ひざ、スカートの前", needs: ["左足", "左ひざ", "左足首"], make: (b) => { b.fold("左足", "左ひざ", front, 80); b.aim("左ひざ", "左足首", [0, -1, 0.1]); } },
  stride: { label: "大きく踏み出す", help: "足の付け根の前と後ろ、スカートの裾", needs: ["左足", "左ひざ"], make: (b) => { b.fold("左足", "左ひざ", front, 40); b.fold("右足", "右ひざ", back, 30); b.fold("右ひざ", "右足首", back, 15); } },
  "legs-apart": { label: "足を開く", help: "内ももと、スカートの横", needs: ["左足", "左ひざ"], make: (b) => both((s, o) => b.fold(`${s}足`, `${s}ひざ`, [o, 0, 0], 40)) },
  crouch: { label: "しゃがむ", help: "ひざの裏と尻、スカートの後ろ", needs: ["センター", "左足", "左足首", "左足ＩＫ"], make: (b) => { b.sink("センター", 0.5); b.turn("上半身", -20, 0, 0); b.turn("頭", 12, 0, 0); } },
};

/** 使える標準のポーズ。ボーンが足りなければ null */
export function standardPose(model: PmxModel, id: StandardPoseId): Pose | null {
  const bones = boneMap(model), { needs, make } = standardPoses[id];
  if (!needs.every((name) => bones.has(name))) return null;
  const body = new Body(model, bones);
  make(body);
  return body.pose;
}

class Body {
  pose: Pose = restPose;
  readonly #model: PmxModel;
  readonly #bones: ReadonlyMap<string, number>;
  constructor(model: PmxModel, bones: ReadonlyMap<string, number>) { this.#model = model; this.#bones = bones; }

  /** 度。x は正で反る・足なら前へ上がる向き */
  turn(name: string, x: number, y: number, z: number): void {
    const q = [0, 0, 0, 1];
    eulerYxzToQuat(q, 0, x * Math.PI / 180, y * Math.PI / 180, z * Math.PI / 180);
    this.#add(name, q);
  }
  /** 続きのボーンの方向が、体から見て to を向くまで回す */
  aim(name: string, next: string, to: Vec3): void { this.fold(name, next, to, 180); }
  /** 続きのボーンの方向を、to へ向けて回す。to は体から見た向きで、通り過ぎない */
  fold(name: string, next: string, to: Vec3, degrees: number): void {
    const along = this.#along(name, next), bone = this.#model.bones[this.#bones.get(name) ?? -1];
    if (!along || !bone) return;
    // 親がもう回っていれば、その分を戻す
    const goal = [0, 0, 0], toward = unit(to)!;
    rotateInv(goal, 0, this.#turned(bone.parent), 0, ...toward);
    this.#roll(name, along, goal as unknown as Vec3, Math.min(degrees * Math.PI / 180, Math.acos(Math.max(-1, Math.min(1, along[0] * goal[0] + along[1] * goal[1] + along[2] * goal[2])))));
  }
  /** 指を手のひら側へ曲げる。初期姿勢の手のひらは、下を向いているものとする */
  curl(name: string, from: string, next: string, degrees: number): void {
    const along = this.#along(from, next);
    if (along) this.#roll(name, along, down, degrees * Math.PI / 180);
  }
  /** from から next への軸のまわりに回す。names は、あるものを初めから探して使う */
  spin(names: readonly string[], from: string, next: string, degrees: number): void {
    const axis = this.#along(from, next), name = names.find((n) => this.#bones.has(n)), half = degrees * Math.PI / 360;
    if (axis && name) this.#add(name, [...axis.map((v) => v * Math.sin(half)), Math.cos(half)]);
  }
  /** 足の長さに対する割合だけ、腰を落とす */
  sink(name: string, share: number): void {
    const bone = this.#bones.get(name)!, length = this.#at("左足")![1] - this.#at("左足首")![1];
    this.pose = withBones(this.pose, [[bone, { ...this.pose.bones.get(bone), translation: [0, -length * share, 0] }]]);
  }

  #roll(name: string, from: Vec3, to: Vec3, angle: number): void {
    const axis = unit([from[1] * to[2] - from[2] * to[1], from[2] * to[0] - from[0] * to[2], from[0] * to[1] - from[1] * to[0]]);
    if (axis) this.#add(name, [...axis.map((v) => v * Math.sin(angle / 2)), Math.cos(angle / 2)]);
  }
  #along(from: string, next: string): Vec3 | null {
    const a = this.#at(from), b = this.#at(next);
    return a && b && unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
  }
  #at(name: string): Vec3 | null { return this.#model.bones[this.#bones.get(name) ?? -1]?.position ?? null; }
  #turned(bone: number): number[] {
    const { bones } = this.#model;
    const q = [0, 0, 0, 1];
    for (let i = bone, n = 0; bones[i] && n <= bones.length; i = bones[i].parent, n++) { const now = this.pose.bones.get(i); if (now) quatMul(q, 0, now.rotation as unknown as number[], 0, q, 0); }
    return q;
  }
  #add(name: string, by: number[]): void {
    const bone = this.#bones.get(name);
    if (bone === undefined) return;
    const now = this.pose.bones.get(bone), q = [0, 0, 0, 1];
    quatMul(q, 0, by, 0, (now?.rotation ?? [0, 0, 0, 1]) as unknown as number[], 0);
    this.pose = freeIks(this.#model, withBones(this.pose, [[bone, { ...now, rotation: q as unknown as [number, number, number, number] }]]), [bone]);
  }
}
const unit = (v: Vec3): Vec3 | null => { const l = Math.hypot(...v); return l > 1e-6 ? [v[0] / l, v[1] / l, v[2] / l] : null; };

/** 回したボーンの向きを決めてしまうIKを切る */
export function freeIks(model: PmxModel, pose: Pose, turned: readonly number[]): Pose {
  const iks = turned.flatMap((i) => blockingIks(model, pose, i)).flatMap((i) => ikGroup(model, i));
  return iks.length > 0 ? { ...pose, ikOff: new Set([...pose.ikOff, ...iks]) } : pose;
}
