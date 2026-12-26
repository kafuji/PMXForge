import * as THREE from "three";
import type { ClipRange, ViewName, ViewState } from "./types.ts";

export type ViewCamera = THREE.PerspectiveCamera | THREE.OrthographicCamera;

interface Orbit { target: THREE.Vector3; yaw: number; pitch: number; distance: number }

const maxPitch = Math.PI / 2 - 0.001;
/** three.js の座標系での向き。yaw = 0 がモデルの正面。left・right はモデルから見た左右 */
const angles: Record<ViewName, readonly [yaw: number, pitch: number]> = {
  front: [0, 0], back: [Math.PI, 0], left: [Math.PI / 2, 0], right: [-Math.PI / 2, 0], top: [0, maxPitch], bottom: [0, -maxPitch],
  "three-quarter": [0.6, 0.18],
};

export const isViewName = (name: string): name is ViewName => name in angles;

/** 注視点のまわりを回るカメラ。操作は目標値を変え、update が滑らかに追いつかせる。 */
export class OrbitCamera {
  onViewState: ((state: ViewState) => void) | null = null;
  private readonly perspective = new THREE.PerspectiveCamera(30, 1, 0.1, 1000);
  private readonly parallel = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
  /** 利用者が選んだ投影 */
  private chosen = false;
  /** 正面や真横にそろえているあいだだけ平行投影にする。回すと元に戻る（Blenderの自動透視投影） */
  private aligned = false;
  private view: ViewName | null = null;
  private readonly now: Orbit = { target: new THREE.Vector3(0, 10, 0), yaw: 0, pitch: 0, distance: 45 };
  private readonly goal: Orbit = { target: new THREE.Vector3(0, 10, 0), yaw: 0, pitch: 0, distance: 45 };
  private rate = 30;
  /** モデルの大きさ（中心から隅まで）。寄れる限界と離れられる限界を決める */
  size = 12;

  constructor() { this.place(this.camera, this.now); }

  get camera(): ViewCamera { return this.orthographic ? this.parallel : this.perspective; }
  get orthographic(): boolean { return this.chosen || this.aligned; }
  /** 注視点までの距離 */
  get distance(): number { return this.now.distance; }
  /** 注視点と向き（three.js の座標系） */
  get orbitNow(): Readonly<Orbit> { return this.now; }
  get state(): ViewState { return { view: this.view, orthographic: this.orthographic }; }

  setOrthographic(on: boolean): void {
    this.chosen = on;
    this.aligned = false;
    this.changed();
  }

  /** 向きを角度（ラジアン）で回す */
  turn(yaw: number, pitch: number): void {
    this.goal.yaw += yaw;
    this.goal.pitch = THREE.MathUtils.clamp(this.goal.pitch + pitch, -maxPitch, maxPitch);
    this.start(true);
    this.leaveView();
  }

  private leaveView(): void {
    if (this.view === null && !this.aligned) return;
    this.view = null;
    this.aligned = false;
    this.changed();
  }
  private changed(): void {
    this.place(this.camera, this.now);
    this.onViewState?.(this.state);
  }

  orbit(dx: number, dy: number, height: number): void {
    this.rate = 40;
    this.goal.yaw -= dx / height * 2 * Math.PI * 0.8;
    this.goal.pitch = THREE.MathUtils.clamp(this.goal.pitch + dy / height * 2 * Math.PI * 0.8, -maxPitch, maxPitch);
    this.leaveView();
  }

  pan(dx: number, dy: number, height: number): void {
    this.rate = 40;
    const scale = this.worldPerPixel(this.goal.distance, height);
    const { right, up } = axes(this.goal);
    this.goal.target.addScaledVector(right, -dx * scale).addScaledVector(up, dy * scale);
  }

  /** カーソルの下の点を動かさずに寄る。x, y は画面中央からのCSSピクセル（右・上が正） */
  zoom(factor: number, x: number, y: number, height: number): void {
    this.rate = 22;
    const distance = THREE.MathUtils.clamp(this.goal.distance * factor, closest(this.size), Math.max(5000, this.size * 20));
    const shift = this.worldPerPixel(this.goal.distance, height) - this.worldPerPixel(distance, height);
    const { right, up } = axes(this.goal);
    this.goal.target.addScaledVector(right, x * shift).addScaledVector(up, y * shift);
    this.goal.distance = distance;
  }

  setView(view: ViewName, animate: boolean): void {
    const [yaw, pitch] = angles[view];
    this.goal.yaw = yaw + Math.round((this.goal.yaw - yaw) / (2 * Math.PI)) * 2 * Math.PI;
    this.goal.pitch = pitch;
    this.start(animate);
    this.view = view === "three-quarter" ? null : view;
    this.aligned = this.view !== null;
    this.changed();
  }

  /** 範囲（three.js の座標系）が画面に収まるようにする */
  frame(box: THREE.Box3, animate: boolean): void {
    if (box.isEmpty()) return;
    fit(box, this.goal, this.perspective.fov, this.perspective.aspect, this.orthographic, closest(this.size));
    this.start(animate);
  }

  /** 利用者が決めた視点。動いている途中では変わらない */
  get key(): string { const { target, yaw, pitch, distance } = this.goal; return `${target.toArray()} ${yaw} ${pitch} ${distance} ${this.chosen} ${this.aligned} ${this.view}`; }
  /** ほかのカメラと同じ視点にする。大きさと縦横の比は変えない */
  match(from: OrbitCamera): void {
    copy(from.now, this.now);
    copy(from.goal, this.goal);
    this.rate = from.rate;
    this.chosen = from.chosen;
    this.aligned = from.aligned;
    this.view = from.view;
    this.changed();
  }

  setAspect(aspect: number): void {
    this.perspective.aspect = aspect;
    this.place(this.camera, this.now);
  }

  /** 動いているあいだ true */
  update(delta: number): boolean {
    const { now, goal } = this;
    const k = 1 - Math.exp(-this.rate * Math.max(delta, 1 / 120));
    now.target.lerp(goal.target, k);
    now.yaw += (goal.yaw - now.yaw) * k;
    now.pitch += (goal.pitch - now.pitch) * k;
    now.distance *= (goal.distance / now.distance) ** k;
    const rest = now.target.distanceTo(goal.target) / goal.distance + Math.abs(goal.yaw - now.yaw) + Math.abs(goal.pitch - now.pitch)
      + Math.abs(Math.log(goal.distance / now.distance));
    const moving = rest > 2e-4;
    if (!moving) copy(goal, now);
    this.place(this.camera, now);
    return moving;
  }

  /** 画面写真用。今のカメラか、指定した向きから範囲全体を収めたカメラを作る */
  snapshot(aspect: number, view: ViewName | null, box: THREE.Box3): ViewCamera {
    const camera = this.camera.clone();
    const orbit: Orbit = { ...this.now, target: this.now.target.clone() };
    if (view) {
      [orbit.yaw, orbit.pitch] = angles[view];
      if (!box.isEmpty()) fit(box, orbit, this.perspective.fov, aspect, this.orthographic, closest(this.size));
    }
    this.place(camera, orbit, aspect);
    return camera;
  }

  private start(animate: boolean): void {
    this.rate = 11;
    if (!animate) { copy(this.goal, this.now); this.place(this.camera, this.now); }
  }

  private worldPerPixel(distance: number, height: number): number {
    return 2 * distance * Math.tan(THREE.MathUtils.degToRad(this.perspective.fov / 2)) / height;
  }

  private place(camera: ViewCamera, orbit: Orbit, aspect = this.perspective.aspect): void {
    camera.rotation.set(-orbit.pitch, orbit.yaw, 0, "YXZ");
    // ここではボーンやギズモを切らない、広い範囲にしておく。メッシュを描くときだけ clipRange で詰める
    if (camera instanceof THREE.OrthographicCamera) {
      camera.top = this.worldPerPixel(orbit.distance, 2);
      camera.bottom = -camera.top;
      camera.right = camera.top * aspect;
      camera.left = -camera.right;
      // 平行投影では、カメラより後ろも写せる
      camera.far = orbit.distance * 2 + this.size * 10;
      camera.near = -camera.far;
    } else {
      camera.aspect = aspect;
      camera.near = orbit.distance * 0.02;
      camera.far = orbit.distance * 1000 + this.size * 100;
    }
    camera.position.copy(orbit.target).addScaledVector(axes(orbit).back, orbit.distance);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
}

function copy(from: Orbit, to: Orbit): void {
  to.target.copy(from.target);
  to.yaw = from.yaw;
  to.pitch = from.pitch;
  to.distance = from.distance;
}

function axes(orbit: Orbit) {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-orbit.pitch, orbit.yaw, 0, "YXZ"));
  return {
    right: new THREE.Vector3(1, 0, 0).applyQuaternion(q),
    up: new THREE.Vector3(0, 1, 0).applyQuaternion(q),
    back: new THREE.Vector3(0, 0, 1).applyQuaternion(q),
  };
}

/** 寄れる限界。大きなモデルでも、小さな部品までは寄れるようにする */
const closest = (size: number) => Math.min(0.4, size * 0.02);

/**
 * メッシュを描く奥行きの範囲。深度の細かさは範囲の比で決まるので、モデルのある所（カメラからの距離 depth）だけに詰める。
 * モデルの中に入ったときの手前は、注視点までの距離の2%（place で決めた near）で止める。
 */
export function clipRange(camera: ViewCamera, depth: readonly [number, number] | null, size: number, manual: ClipRange | null): ClipRange {
  const parallel = camera instanceof THREE.OrthographicCamera;
  if (manual) {
    const near = parallel ? manual.near : Math.max(1e-4, manual.near);
    return { near, far: Math.max(manual.far, near + 1e-3) };
  }
  if (!depth) return camera;
  // 輪郭線や法線の表示は、頂点より少し外に出る
  const margin = size * 0.05, near = parallel ? depth[0] - margin : Math.max(depth[0] - margin, camera.near);
  return { near, far: Math.max(depth[1] + margin, near + size * 0.01) };
}

function fit(box: THREE.Box3, orbit: Orbit, fov: number, aspect: number, parallel: boolean, least: number): void {
  box.getCenter(orbit.target);
  const { right, up, back } = axes(orbit);
  const tan = Math.tan(THREE.MathUtils.degToRad(fov / 2));
  let distance = 0;
  const corner = new THREE.Vector3();
  for (let i = 0; i < 8; i++) {
    corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(orbit.target);
    distance = Math.max(distance, (parallel ? 0 : corner.dot(back)) + Math.max(Math.abs(corner.dot(up)) / tan, Math.abs(corner.dot(right)) / (tan * aspect)));
  }
  orbit.distance = Math.max(distance * 1.08, least);
}
