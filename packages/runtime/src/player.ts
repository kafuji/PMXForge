import type { PmxModel } from "@pmxforge/core";
import { quatNormalize } from "./math.ts";
import type { ModelRuntime } from "./runtime.ts";
import { truncateName } from "./vmd.ts";
import type { VmdBoneTrack, VmdMorphTrack, VmdMotion } from "./vmd.ts";

const FPS = 30;

interface Bound<T> { track: T; index: number; cursor: number }

/** モーションを任意の時刻で当てる。モーションにないボーンやモーフには触らない。 */
export class MotionPlayer {
  readonly motion: VmdMotion;
  readonly durationSeconds: number;
  #bones: Bound<VmdBoneTrack>[] = [];
  #morphs: Bound<VmdMorphTrack>[] = [];
  #ikStates: { frame: number; visible: boolean; ik: { bone: number; enabled: boolean }[] }[] = [];
  #boundBones: PmxModel["bones"] | null = null;
  #boundMorphs: PmxModel["morphs"] | null = null;

  constructor(motion: VmdMotion, model: PmxModel) {
    this.motion = motion;
    this.durationSeconds = motion.lastFrame / FPS;
    this.#bind(model);
  }

  /** モーション中の名前のうち、モデルにあったボーンとモーフの数 */
  get matched(): { bones: number; morphs: number } { return { bones: this.#bones.length, morphs: this.#morphs.length }; }

  #bind(model: PmxModel): void {
    if (this.#boundBones !== model.bones) {
      this.#boundBones = model.bones;
      const find = nameFinder(model.bones);
      this.#bones = bindTracks(this.motion.bones, find);
      this.#ikStates = this.motion.ikKeys.map(({ frame, visible, ik }) => ({
        frame, visible, ik: ik.map(({ name, enabled }) => ({ bone: find(name), enabled })).filter(({ bone }) => bone >= 0),
      }));
    }
    if (this.#boundMorphs !== model.morphs) {
      this.#boundMorphs = model.morphs;
      this.#morphs = bindTracks(this.motion.morphs, nameFinder(model.morphs));
    }
  }

  apply(runtime: ModelRuntime, seconds: number): void {
    this.#bind(runtime.model);
    const frame = Math.max(0, Number.isFinite(seconds) ? seconds * FPS : 0);
    const { poseTranslations, poseRotations, morphWeights, ikEnabled } = runtime;
    for (let i = 0; i < this.#bones.length; i++) sampleBone(this.#bones[i], frame, poseTranslations, poseRotations);
    for (let i = 0; i < this.#morphs.length; i++) {
      const bound = this.#morphs[i], { frames, weights } = bound.track, k = seek(bound, frames, frame);
      morphWeights[bound.index] = k + 1 < frames.length && frame > frames[k]
        ? weights[k] + (weights[k + 1] - weights[k]) * (frame - frames[k]) / (frames[k + 1] - frames[k])
        : weights[k];
    }
    if (!this.#ikStates.length) return;
    let current = 0;
    while (current + 1 < this.#ikStates.length && this.#ikStates[current + 1].frame <= frame) current++;
    const state = this.#ikStates[current];
    runtime.visible = state.visible;
    for (const { bone, enabled } of state.ik) ikEnabled[bone] = enabled ? 1 : 0;
  }
}

/** 完全一致を優先し、なければ15バイトに切った名前で探す。同名は先のものを使う */
export function nameFinder(items: readonly { name: string }[]): (name: string) => number {
  const exact = new Map<string, number>(), short = new Map<string, number>();
  items.forEach(({ name }, i) => {
    if (!exact.has(name)) exact.set(name, i);
    const key = truncateName(name);
    if (!short.has(key)) short.set(key, i);
  });
  return (name) => exact.get(name) ?? short.get(truncateName(name)) ?? -1;
}

function bindTracks<T extends { name: string; frames: Uint32Array }>(tracks: readonly T[], find: (name: string) => number): Bound<T>[] {
  return tracks.flatMap((track) => {
    const index = find(track.name);
    return index < 0 || !track.frames.length ? [] : [{ track, index, cursor: 0 }];
  });
}

/** frame 以前の最後のキー（なければ0）。連続再生では前回の位置からすぐ見つかる */
function seek(bound: { cursor: number }, frames: Uint32Array, frame: number): number {
  let k = bound.cursor;
  if (frames[k] <= frame) {
    for (let tries = 0; tries < 4; tries++) {
      if (k + 1 >= frames.length || frames[k + 1] > frame) return bound.cursor = k;
      k++;
    }
  }
  let low = 0, high = frames.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (frames[middle] <= frame) low = middle; else high = middle - 1;
  }
  return bound.cursor = low;
}

function sampleBone(bound: Bound<VmdBoneTrack>, frame: number, translations: Float32Array, rotations: Float32Array): void {
  const { frames, translations: t, rotations: r, curves } = bound.track, k = seek(bound, frames, frame);
  const t3 = bound.index * 3, r4 = bound.index * 4;
  if (k + 1 >= frames.length || frame <= frames[k]) {
    for (let c = 0; c < 3; c++) translations[t3 + c] = t[k * 3 + c];
    for (let c = 0; c < 4; c++) rotations[r4 + c] = r[k * 4 + c];
    quatNormalize(rotations, r4);
    return;
  }
  const x = (frame - frames[k]) / (frames[k + 1] - frames[k]), curve = (k + 1) * 16;
  for (let c = 0; c < 3; c++) {
    const a = t[k * 3 + c], b = t[k * 3 + 3 + c];
    translations[t3 + c] = a === b ? a : a + (b - a) * bezier(curves, curve + c * 4, x);
  }
  slerp(rotations, r4, r, k * 4, r, k * 4 + 4, bezier(curves, curve + 12, x));
}

/** 端点が (0,0) と (1,1) のベジェ曲線で、x に対する y */
export function bezier(curves: Uint8Array, i: number, x: number): number {
  const x1 = curves[i] / 127, y1 = curves[i + 1] / 127, x2 = curves[i + 2] / 127, y2 = curves[i + 3] / 127;
  if (x1 === y1 && x2 === y2) return x;
  let low = 0, high = 1, t = x;
  for (let n = 0; n < 24; n++) {
    const u = 1 - t, error = 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t - x;
    if (Math.abs(error) < 1e-6) break;
    if (error > 0) high = t; else low = t;
    const slope = 3 * u * u * x1 + 6 * u * t * (x2 - x1) + 3 * t * t * (1 - x2), next = t - error / slope;
    t = next > low && next < high ? next : (low + high) / 2;
  }
  const u = 1 - t;
  return 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t;
}

function slerp(out: Float32Array, o: number, a: Float32Array, i: number, b: Float32Array, j: number, t: number): void {
  let dot = a[i] * b[j] + a[i + 1] * b[j + 1] + a[i + 2] * b[j + 2] + a[i + 3] * b[j + 3];
  const sign = dot < 0 ? -1 : 1;
  dot *= sign;
  let ka = 1 - t, kb = t * sign;
  if (dot < 0.9999) {
    const angle = Math.acos(dot), s = Math.sin(angle);
    ka = Math.sin((1 - t) * angle) / s; kb = Math.sin(t * angle) / s * sign;
  }
  for (let k = 0; k < 4; k++) out[o + k] = a[i + k] * ka + b[j + k] * kb;
  quatNormalize(out, o);
}
