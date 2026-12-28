import * as THREE from "three";
import { numberText } from "@pmxforge/core";
import type { Vec3 } from "@pmxforge/core";
import type { TransformKind } from "./types.ts";

/** 画面とPMXの空間の対応。座標はキャンバス左上からのCSSピクセル、点と向きはPMX座標 */
export interface Projector {
  ray(x: number, y: number): { origin: THREE.Vector3; direction: THREE.Vector3 };
  /** 後ろ側なら null */
  project(point: THREE.Vector3): THREE.Vector2 | null;
  /** 画面の右・上・手前の向き */
  readonly right: THREE.Vector3;
  readonly up: THREE.Vector3;
  readonly back: THREE.Vector3;
}

export type AxisIndex = 0 | 1 | 2;
/** plane なら、その軸を除いた2軸だけに動かす */
export interface Constraint { readonly axis: AxisIndex; readonly plane: boolean }
export interface TransformResult {
  /** 動かす前から後への変換 */
  readonly delta: THREE.Matrix4;
  readonly factor: Vec3;
  readonly text: string;
}
interface Options {
  readonly kind: TransformKind;
  readonly pivot: THREE.Vector3;
  /** 基準にする3軸 */
  readonly axes: readonly [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  readonly constraint: Constraint | null;
  readonly start: THREE.Vector2;
  /** 取っ手をつかんで動かすとき true。つかんだ点がカーソルに付いてくる */
  readonly handle: boolean;
}

const labels: Record<TransformKind, string> = { translate: "移動", rotate: "回転", scale: "大きさ" };
const letters = ["X", "Y", "Z"];
const degrees = 180 / Math.PI;
/** カーソルで決めた量は読みやすい桁までにし、打った量はそのまま見せる */
const show = (v: number, digits: number, typed: number | null) => (typed === null || v === 0 ? String(Number(v.toFixed(digits)) + 0) : numberText(v));

/** 1回の変形。カーソルの位置か入力された数値から、移動・回転・拡縮の量を求める。 */
export class Transform {
  readonly options: Options;
  private readonly view: Projector;
  private lastAngle = 0;

  constructor(options: Options, view: Projector) {
    this.options = options;
    this.view = view;
  }

  /** typed は入力中の数値。回転は度 */
  at(cursor: THREE.Vector2, snap: boolean, fine: boolean, typed: number | null): TransformResult {
    const { kind, pivot, constraint } = this.options;
    const name = constraint ? ` ${constraint.plane ? letters.filter((_, i) => i !== constraint.axis).join("") : letters[constraint.axis]}` : "";
    const about = (m: THREE.Matrix4) => new THREE.Matrix4().makeTranslation(pivot).multiply(m).multiply(new THREE.Matrix4().makeTranslation(pivot.clone().negate()));
    if (kind === "translate") {
      const amount = this.move(cursor, snap ? (fine ? 0.01 : 0.1) : 0, typed);
      const v = new THREE.Vector3();
      this.options.axes.forEach((axis, i) => v.addScaledVector(axis, amount[i]));
      const shown = amount.flatMap((a, i) => (this.allows(i) ? [`${letters[i]} ${show(a, 4, typed)}`] : []));
      return { delta: new THREE.Matrix4().makeTranslation(v), factor: [1, 1, 1], text: `${labels.translate} ${shown.join("  ")}` };
    }
    if (kind === "rotate") {
      const axis = this.rotationAxis();
      let angle = typed === null ? this.turn(cursor, axis) : typed / degrees;
      if (snap && typed === null) { const step = (fine ? 1 : 5) / degrees; angle = Math.round(angle / step) * step; }
      return { delta: about(new THREE.Matrix4().makeRotationAxis(axis, angle)), factor: [1, 1, 1], text: `${labels.rotate}${name} ${show(typed ?? angle * degrees, 2, typed)}°` };
    }
    let factor = typed ?? this.ratio(cursor);
    if (snap && typed === null) { const step = fine ? 0.01 : 0.1; factor = Math.round(factor / step) * step; }
    // 大きさ0は元に戻せないので避ける
    if (Math.abs(factor) < 1e-3) factor = 1e-3;
    const factors = [0, 1, 2].map((i) => (this.allows(i) ? factor : 1)) as unknown as Vec3;
    const basis = new THREE.Matrix4().makeBasis(...this.options.axes);
    const scale = basis.clone().multiply(new THREE.Matrix4().makeScale(...factors)).multiply(basis.clone().invert());
    return { delta: about(scale), factor: factors, text: `${labels.scale}${name} ×${show(factor, 4, typed)}` };
  }

  private allows(axis: number): boolean {
    const { constraint } = this.options;
    return !constraint || (constraint.axis === axis) !== constraint.plane;
  }

  private move(cursor: THREE.Vector2, step: number, typed: number | null): Vec3 {
    const { axes, pivot, constraint, start } = this.options;
    if (typed !== null) {
      // 軸を決めずに数値を入れたときは、BlenderにならってX軸に動かす
      return [0, 1, 2].map((i) => ((constraint ? this.allows(i) : i === 0) ? typed : 0)) as unknown as Vec3;
    }
    const between = (at: (p: THREE.Vector2) => THREE.Vector3 | null) => {
      const a = at(start), b = at(cursor);
      return a && b ? b.sub(a) : new THREE.Vector3();
    };
    let v: THREE.Vector3;
    if (constraint && !constraint.plane) {
      const axis = axes[constraint.axis];
      v = between((p) => this.alongAxis(p, axis, pivot));
    } else {
      const normal = constraint ? axes[constraint.axis] : this.view.back;
      const usable = Math.abs(normal.dot(this.view.back)) > 0.08;
      v = between((p) => this.onPlane(p, usable ? normal : this.view.back, pivot));
    }
    return axes.map((axis, i) => {
      const amount = this.allows(i) ? v.dot(axis) : 0;
      return step ? Math.round(amount / step) * step : amount;
    }) as unknown as Vec3;
  }

  private alongAxis(p: THREE.Vector2, axis: THREE.Vector3, pivot: THREE.Vector3): THREE.Vector3 | null {
    const { origin, direction } = this.view.ray(p.x, p.y);
    const w = origin.sub(pivot), along = axis.dot(direction), rest = 1 - along * along;
    if (rest < 1e-3) return null;
    return axis.clone().multiplyScalar((w.dot(axis) - w.dot(direction) * along) / rest);
  }

  private onPlane(p: THREE.Vector2, normal: THREE.Vector3, pivot: THREE.Vector3): THREE.Vector3 | null {
    const { origin, direction } = this.view.ray(p.x, p.y), slope = direction.dot(normal);
    if (Math.abs(slope) < 1e-4) return null;
    const w = origin.sub(pivot);
    return w.addScaledVector(direction, -w.dot(normal) / slope);
  }

  private rotationAxis(): THREE.Vector3 {
    const { constraint, axes } = this.options;
    // PMXは左手系なので、画面で反時計回りが正になるよう奥向きを軸にする
    return constraint ? axes[constraint.axis] : this.view.back.clone().negate();
  }

  private turn(cursor: THREE.Vector2, axis: THREE.Vector3): number {
    const { pivot, start, handle, constraint } = this.options, facing = axis.dot(this.view.back);
    let angle: number | null = null;
    if (handle && constraint && Math.abs(facing) <= 0.3) {
      // 輪を横から見ているときは、つかんだ点の動く向きへの距離で回す
      const grabbed = this.onPlane(start, this.view.back, pivot);
      if (grabbed) {
        const radius = grabbed.addScaledVector(axis, -grabbed.dot(axis));
        // 横から見た輪では、手前側の点をつかんだとみなす
        const reach = this.handleRadius ?? radius.length();
        const front = this.view.back.clone().addScaledVector(axis, -facing).normalize();
        const depth = Math.sqrt(Math.max(0, reach * reach - radius.lengthSq()));
        radius.addScaledVector(front.addScaledVector(radius, -front.dot(radius) / Math.max(radius.lengthSq(), 1e-9)).normalize(), depth);
        const tangent = axis.clone().cross(radius);
        const a = this.view.project(pivot.clone().add(radius)), b = this.view.project(pivot.clone().add(radius).addScaledVector(tangent, 0.01));
        if (a && b) {
          const perRadian = b.sub(a).multiplyScalar(100), size = perRadian.lengthSq();
          if (size > 1) return cursor.clone().sub(start).dot(perRadian) / size;
        }
      }
    }
    if (handle && constraint && Math.abs(facing) > 0.3) {
      const a = this.onPlane(start, axis, pivot), b = this.onPlane(cursor, axis, pivot);
      if (a && b) angle = Math.atan2(axis.dot(a.clone().cross(b)), a.dot(b));
    }
    if (angle === null) {
      const center = this.view.project(pivot);
      if (!center) return 0;
      const a = start.clone().sub(center), b = cursor.clone().sub(center);
      // 画面のYは下向きなので、反時計回りを正にするため符号を返す
      angle = -Math.atan2(a.x * b.y - a.y * b.x, a.dot(b)) * (facing > 0 ? -1 : 1);
    }
    // 半回転を超えても続けて回せるように、前回に近い値を選ぶ
    this.lastAngle = angle + Math.round((this.lastAngle - angle) / (2 * Math.PI)) * 2 * Math.PI;
    return this.lastAngle;
  }
  /** 取っ手の輪の半径（PMX単位） */
  handleRadius: number | null = null;

  private ratio(cursor: THREE.Vector2): number {
    const { pivot, axes, constraint, start, handle } = this.options;
    if (handle && constraint && !constraint.plane) {
      const axis = axes[constraint.axis], a = this.alongAxis(start, axis, pivot), b = this.alongAxis(cursor, axis, pivot);
      const from = a?.dot(axis) ?? 0;
      return b && Math.abs(from) > 1e-6 ? Math.max(1e-3, b.dot(axis) / from) : 1;
    }
    const center = this.view.project(pivot);
    if (!center) return 1;
    return cursor.distanceTo(center) / Math.max(8, start.distanceTo(center));
  }
}
