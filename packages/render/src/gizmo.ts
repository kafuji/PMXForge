import * as THREE from "three";
import { BoneFlag, boneAxes } from "@pmxforge/core";
import type { Vec3, Vec4 } from "@pmxforge/core";
import { applyWorldDelta, poseMatrix, scaleSize } from "./gizmo-math.ts";
import type { RestItem } from "./gizmo-math.ts";
import { boneHead, bodyMatrix, jointMatrix } from "./overlays.ts";
import type { Preview } from "./overlays.ts";
import { Transform } from "./transform.ts";
import type { AxisIndex, Constraint, Projector } from "./transform.ts";
import type { GizmoChange, GizmoItem, GizmoMode, GizmoSpace, GizmoTarget, RuntimeView, TransformKind } from "./types.ts";

interface Held extends RestItem { readonly target: GizmoTarget; readonly index: number; readonly size: Vec3 | null; readonly shape: number; /** 表示中の大きさの、size に対する比 */ readonly shown?: Vec3 }
/** 選んでいる、1種類のもの */
export interface GizmoPart { readonly target: GizmoTarget; readonly indices: readonly number[] }
type Axes = readonly [THREE.Vector3, THREE.Vector3, THREE.Vector3];

interface Handle {
  readonly kind: TransformKind;
  readonly constraint: Constraint | null;
  readonly parts: readonly THREE.Mesh[];
  readonly material: THREE.MeshBasicMaterial;
  readonly color: number;
  readonly opacity: number;
  /** つかむ優先度。小さいほど先 */
  readonly priority: number;
  /** 取っ手までの画面上の距離。届かなければ null */
  readonly reach: (x: number, y: number) => number | null;
  /** 今の向きと種類で出せるか */
  readonly usable: () => boolean;
}

const axisColors = [0xf0566a, 0x7bc74d, 0x4c8dff], light = 0xf2f5f8, hot = 0xffd34d;
/** 回転の輪の半径（CSSピクセル）。ほかの取っ手はこれに対する比で置く */
const ringPixels = 78;
const viewRing = 1.17;
const layouts = {
  all: { arrow: [1.04, 1.32], box: [0.1, 0.64] }, translate: { arrow: [0.14, 1.05], box: null },
  rotate: { arrow: null, box: null }, scale: { arrow: null, box: [0.14, 1.02] }, none: { arrow: null, box: null },
} as const;
const plane = 0.36, planeHalf = 0.075;
const other = (axis: number): [number, number] => [(axis + 1) % 3, (axis + 2) % 3];

/**
 * 選択中のものを動かす取っ手と、キー操作（G・R・S）の変形。
 * 計算も表示もPMX座標で行う。Z反転したグループの下に置くこと。
 */
export class Gizmo {
  readonly root = new THREE.Group();
  /** 軸を固定したときの案内線 */
  readonly guides = new THREE.Group();
  onChange: ((change: GizmoChange) => void) | null = null;
  /** 変形中の値。終わると null */
  onStatus: ((text: string | null) => void) | null = null;
  previews: Readonly<Record<GizmoTarget, Map<number, Preview>>> | null = null;
  /** 選択に入っていても、反対側に従って動くもの */
  followers: Partial<Record<GizmoTarget, ReadonlySet<number>>> = {};
  /** ボーンの初期位置ではなく、ポーズを動かすか */
  posing = false;

  private readonly view: Projector;
  private readonly invalidate: () => void;
  private mode: GizmoMode = "none";
  private space: GizmoSpace = "world";
  /** 動かすもの。初めの種類の1つ目が、ローカル軸の向きを決める */
  private selection: readonly GizmoPart[] = [];
  private runtime: RuntimeView | null = null;

  private readonly moveGroup = new THREE.Group();
  private readonly scaleGroup = new THREE.Group();
  private readonly viewGroup = new THREE.Group();
  private readonly clip = new THREE.Plane();
  private readonly layoutParts: { mesh: THREE.Mesh; place: (mode: GizmoMode) => void }[] = [];
  private readonly handles: Handle[] = [];
  private readonly corner: THREE.Mesh;
  private hovered: Handle | null = null;
  private moveAxes: Axes = basis(new THREE.Quaternion());
  private scaleAxes: Axes = basis(new THREE.Quaternion());
  private unit = 1;
  private count = 0;

  private transform: Transform | null = null;
  private held: Held[] = [];
  private grabbed: Handle | null = null;
  private readonly cursor = new THREE.Vector2();
  /** Shiftで動きを細かくするため、実際のカーソルとは別に進める位置 */
  private readonly virtual = new THREE.Vector2();
  private modifiers = { ctrl: false, shift: false };
  private typed = "";
  private swapped = false;

  constructor(view: Projector, invalidate: () => void) {
    this.view = view;
    this.invalidate = invalidate;
    this.root.add(this.moveGroup, this.scaleGroup, this.viewGroup);
    this.root.visible = false;
    for (const axis of [0, 1, 2] as const) this.addAxis(axis);
    this.corner = this.addView();
    for (const color of axisColors) {
      const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([0, 0, -2000, 0, 0, 2000], 3));
      const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.75, depthTest: false }));
      line.frustumCulled = false;
      line.renderOrder = 18;
      this.guides.add(line);
    }
    this.guides.visible = false;
  }

  get active(): "handle" | "keys" | null { return this.transform ? (this.grabbed ? "handle" : "keys") : null; }

  setMode(mode: GizmoMode, space: GizmoSpace): void {
    this.mode = mode;
    this.space = space;
    for (const part of this.layoutParts) part.place(mode);
  }
  setSelection(selection: readonly GizmoPart[]): void {
    // 変形で編集するたびに、同じ選択がもう一度届く
    const key = (parts: readonly GizmoPart[]) => parts.map(({ target, indices }) => `${target}${indices.join()}`).join("/");
    if (key(this.selection) === key(selection)) return;
    if (this.transform) this.commit();
    this.selection = selection;
  }

  // ---- 表示 ----

  private mesh(geometry: THREE.BufferGeometry, material: THREE.Material, parent: THREE.Object3D): THREE.Mesh {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 20;
    parent.add(mesh);
    return mesh;
  }
  private material(color: number, opacity = 0.95, clipped = false): THREE.MeshBasicMaterial {
    return new THREE.MeshBasicMaterial({
      color, opacity, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, clippingPlanes: clipped ? [this.clip] : null,
    });
  }

  private addAxis(axis: AxisIndex): void {
    const color = axisColors[axis], direction = new THREE.Vector3().setComponent(axis, 1);
    const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
    const facing = (axes: () => Axes) => Math.abs(axes()[axis].dot(this.view.back));
    const at = (axes: () => Axes, distance: number) => this.project(axes()[axis].clone().multiplyScalar(distance));

    const stick = (parent: THREE.Object3D, tip: THREE.BufferGeometry, kind: "arrow" | "box", axes: () => Axes) => {
      const material = this.material(color);
      const shaft = this.mesh(new THREE.CylinderGeometry(0.011, 0.011, 1, 8), material, parent), head = this.mesh(tip, material, parent);
      shaft.quaternion.copy(turn);
      head.quaternion.copy(turn);
      let ends: readonly [number, number] | null = null;
      this.layoutParts.push({ mesh: shaft, place: (mode) => {
        ends = layouts[mode][kind];
        if (!ends) return;
        shaft.position.copy(direction).multiplyScalar((ends[0] + ends[1]) / 2);
        shaft.scale.set(1, ends[1] - ends[0], 1);
        head.position.copy(direction).multiplyScalar(ends[1] + (kind === "arrow" ? 0.09 : 0));
      } });
      this.handles.push({
        kind: kind === "arrow" ? "translate" : "scale", constraint: { axis, plane: false }, parts: [shaft, head], material, color, opacity: 0.95, priority: 0,
        usable: () => ends !== null && facing(axes) < 0.97,
        reach: (x, y) => {
          const tipAt = at(axes, ends![1] + (kind === "arrow" ? 0.09 : 0)), from = at(axes, ends![0]);
          if (!tipAt || !from) return null;
          const near = Math.hypot(tipAt.x - x, tipAt.y - y);
          if (near < 13) return near / 2;
          const side = toSegment(x, y, from, tipAt);
          return side < 6 ? side : null;
        },
      });
    };
    stick(this.moveGroup, new THREE.ConeGeometry(0.062, 0.2, 20), "arrow", () => this.moveAxes);
    stick(this.scaleGroup, new THREE.BoxGeometry(0.105, 0.105, 0.105), "box", () => this.scaleAxes);

    // 回転の輪。向こう側の半分は隠す
    const ringMaterial = this.material(color, 0.95, true);
    const ring = this.mesh(new THREE.TorusGeometry(1, 0.0125, 6, 96), ringMaterial, this.moveGroup);
    ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), direction);
    this.handles.push({
      kind: "rotate", constraint: { axis, plane: false }, parts: [ring], material: ringMaterial, color, opacity: 0.95, priority: 2,
      // 真横から見た輪は矢印と重なるので、まとめた表示では出さない
      usable: () => this.mode === "rotate" || (this.mode === "all" && Math.abs(this.moveAxes[axis].dot(this.view.back)) > 0.08),
      reach: (x, y) => {
        const [a, b] = other(axis).map((i) => this.moveAxes[i]);
        let best = Infinity, last: THREE.Vector2 | null = null;
        for (let i = 0; i <= 64; i++) {
          const t = i / 32 * Math.PI, p = a.clone().multiplyScalar(Math.cos(t)).addScaledVector(b, Math.sin(t));
          const screen = p.dot(this.view.back) > -0.05 ? this.project(p) : null;
          if (screen && last) best = Math.min(best, toSegment(x, y, last, screen));
          last = screen;
        }
        return best < 7 ? best : null;
      },
    });

    // 2軸で動かす板
    const planeMaterial = this.material(color, 0.55);
    const board = this.mesh(new THREE.PlaneGeometry(planeHalf * 2, planeHalf * 2), planeMaterial, this.moveGroup);
    const [u, v] = other(axis);
    board.quaternion.copy(ring.quaternion);
    board.position.setComponent(u, plane).setComponent(v, plane);
    this.handles.push({
      kind: "translate", constraint: { axis, plane: true }, parts: [board], material: planeMaterial, color, opacity: 0.55, priority: 1,
      usable: () => (this.mode === "translate" || this.mode === "all") && facing(() => this.moveAxes) > 0.2,
      reach: (x, y) => {
        const center = this.project(this.moveAxes[u].clone().add(this.moveAxes[v]).multiplyScalar(plane));
        const distance = center ? Math.hypot(center.x - x, center.y - y) : Infinity;
        return distance < 9 ? distance : null;
      },
    });
  }

  private addView(): THREE.Mesh {
    const round = (radius: number, thickness: number, material: THREE.Material) =>
      this.mesh(new THREE.TorusGeometry(radius, thickness, 6, 96), material, this.viewGroup);
    const distance = (x: number, y: number) => { const c = this.project(new THREE.Vector3()); return c ? Math.hypot(c.x - x, c.y - y) : Infinity; };

    const free = this.material(light, 0.9);
    const add = (handle: Omit<Handle, "color" | "opacity" | "constraint">) => this.handles.push({ ...handle, constraint: null, color: light, opacity: handle.material.opacity });
    add({
      kind: "translate", parts: [round(0.085, 0.011, free)], material: free, priority: 0,
      usable: () => this.mode === "translate" || this.mode === "all", reach: (x, y) => { const d = distance(x, y); return d < 11 ? d : null; },
    });
    const outer = this.material(light, 0.5);
    add({
      kind: "rotate", parts: [round(viewRing, 0.0085, outer)], material: outer, priority: 3,
      usable: () => this.mode === "rotate" || this.mode === "all", reach: (x, y) => { const d = Math.abs(distance(x, y) - viewRing * ringPixels); return d < 6 ? d : null; },
    });
    // 全体の大きさ。外の輪の右下に付けた角をつまむ
    const grip = this.material(light, 0.95), corner = this.mesh(new THREE.BoxGeometry(0.11, 0.11, 0.11), grip, this.viewGroup);
    corner.position.set(viewRing * Math.SQRT1_2, -viewRing * Math.SQRT1_2, 0);
    add({
      kind: "scale", parts: [corner], material: grip, priority: 0,
      usable: () => this.mode === "scale" || this.mode === "all",
      reach: (x, y) => {
        const c = this.project(new THREE.Vector3());
        const d = c ? Math.hypot(c.x + viewRing * Math.SQRT1_2 * ringPixels - x, c.y + viewRing * Math.SQRT1_2 * ringPixels - y) : Infinity;
        return d < 11 ? d / 2 : null;
      },
    });
    return corner;
  }

  /** 取っ手の中心からの位置（輪の半径を1とする）を画面の座標に直す */
  private project(offset: THREE.Vector3): THREE.Vector2 | null {
    return this.view.project(offset.multiplyScalar(this.unit).add(this.root.position));
  }

  /** 選択と姿勢に合わせて取っ手を置く。変形中は動かした分だけ付いていく */
  sync(runtime: RuntimeView | null): void {
    this.runtime = runtime;
    if (!this.transform) {
      const items = runtime ? this.collect(runtime) : [];
      this.count = items.length;
      if (items.length) this.place(items);
    }
    const visible = this.count > 0 && this.mode !== "none" && this.active !== "keys";
    this.root.visible = visible;
    if (!visible) return;
    const center = this.view.project(this.root.position), side = this.view.project(this.root.position.clone().add(this.view.up));
    if (!center || !side) { this.root.visible = false; return; }
    this.unit = ringPixels / Math.max(1e-6, center.distanceTo(side));
    this.root.scale.setScalar(this.unit);
    const { right, up, back } = this.view;
    this.viewGroup.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, back.clone().negate()));
    // クリップ面は three.js の空間で指定する
    const normal = new THREE.Vector3(back.x, back.y, -back.z), { x, y, z } = this.root.position;
    this.clip.set(normal, -normal.dot(new THREE.Vector3(x, y, -z)) + 0.05 * this.unit);
    for (const handle of this.handles) {
      const on = this.available(handle.kind) === null && handle.usable() && (!this.grabbed || this.grabbed === handle);
      const active = handle === (this.grabbed ?? this.hovered);
      handle.material.color.setHex(active ? hot : handle.color);
      handle.material.opacity = active ? 1 : handle.opacity;
      const depth = handle.constraint && !handle.constraint.plane ? this.moveAxes[handle.constraint.axis].dot(back) : 0;
      for (const part of handle.parts) { part.visible = on; part.renderOrder = 20 + depth + (active ? 4 : 0) + (handle.priority === 3 ? -2 : 0); }
    }
  }

  private place(items: readonly Held[]): void {
    const center = new THREE.Vector3(), first = new THREE.Matrix4();
    items.forEach((item, i) => {
      const display = displayOf(item);
      if (i === 0) first.copy(display);
      center.addScaledVector(new THREE.Vector3().setFromMatrixPosition(display), 1 / items.length);
    });
    const local = new THREE.Quaternion();
    first.decompose(new THREE.Vector3(), local, new THREE.Vector3());
    const world = new THREE.Quaternion();
    this.root.position.copy(center);
    this.moveGroup.quaternion.copy(this.space === "local" ? local : world);
    // 剛体とポーズのボーンの大きさは、それ自身の軸でしか決められない
    this.scaleGroup.quaternion.copy(this.space === "local" || items.length === 1 || this.posesBones ? local : world);
    this.localAxes = basis(local);
    this.moveAxes = basis(this.moveGroup.quaternion);
    this.scaleAxes = basis(this.scaleGroup.quaternion);
  }
  private localAxes: Axes = basis(new THREE.Quaternion());

  /** できない変形なら、その理由を返す */
  available(kind: TransformKind): string | null {
    const { selection } = this;
    if (this.count === 0) return "ボーン・剛体・ジョイントを選んでください";
    if (this.posesBones) {
      if (kind === "scale") return null;
      const flag = kind === "rotate" ? BoneFlag.Rotatable : BoneFlag.Movable, bones = this.runtime?.model.bones;
      return selection[0].indices.some((i) => (bones?.[i]?.flags ?? 0) & flag) ? null : `選んだボーンは${kind === "rotate" ? "回転" : "移動"}できません（ボーンの「${kind === "rotate" ? "回転" : "移動"}」がオフです）`;
    }
    if (kind === "rotate" && this.count < 2 && selection[0].target === "bones") return "ボーン1つには向きがないため、回転できません";
    if (kind === "scale" && this.count < 2 && selection[0].target !== "rigidBodies") return "大きさを変えられるのは、剛体か、複数を選んだときの間隔です";
    return null;
  }

  private get posesBones(): boolean { return this.posing && this.selection[0]?.target === "bones"; }

  // ---- 操作 ----

  /** カーソルの下の取っ手を光らせる。乗っていれば true */
  hover(x: number, y: number): boolean {
    this.cursor.set(x, y);
    if (this.transform) return true;
    const before = this.hovered;
    this.hovered = this.root.visible ? this.find(x, y) : null;
    if (before !== this.hovered) this.invalidate();
    return this.hovered !== null;
  }
  private find(x: number, y: number): Handle | null {
    let best: { handle: Handle; score: number } | null = null;
    for (const handle of this.handles) {
      if (!handle.parts[0].visible) continue;
      const distance = handle.reach(x, y);
      if (distance === null) continue;
      const score = handle.priority * 100 + distance;
      if (!best || score < best.score) best = { handle, score };
    }
    return best?.handle ?? null;
  }

  /** 取っ手をつかむ。つかめなければ false */
  grab(x: number, y: number): boolean {
    const handle = this.root.visible && !this.transform ? this.find(x, y) : null;
    if (!handle) return false;
    this.grabbed = handle;
    this.start(handle.kind, handle.constraint, handle.kind === "scale" ? this.scaleAxes : this.moveAxes, x, y);
    return true;
  }

  /** キー操作の変形を、今のカーソル位置から始める。できなければ理由を返す */
  begin(kind: TransformKind): string | null {
    if (this.transform) {
      // 途中で G・R・S を押し直したら、種類だけを切り替える
      this.typed = "";
      this.restart(kind, null, false);
      return null;
    }
    if (this.runtime) {
      const items = this.collect(this.runtime);
      this.count = items.length;
      if (items.length) this.place(items);
    }
    const reason = this.available(kind);
    if (reason) return reason;
    this.start(kind, null, this.moveAxes, this.cursor.x, this.cursor.y);
    return null;
  }

  private start(kind: TransformKind, constraint: Constraint | null, axes: Axes, x: number, y: number): void {
    if (!this.runtime) return;
    this.held = this.collect(this.runtime);
    this.pivot = this.root.position.clone();
    this.cursor.set(x, y);
    this.virtual.set(x, y);
    this.typed = "";
    this.swapped = false;
    this.transform = new Transform({ kind, constraint, axes, pivot: this.pivot, start: new THREE.Vector2(x, y), handle: this.grabbed !== null }, this.view);
    this.transform.handleRadius = this.unit;
    this.emit("start");
  }
  private pivot = new THREE.Vector3();

  private restart(kind: TransformKind, constraint: Constraint | null, swapped: boolean): void {
    const { start } = this.transform!.options;
    // ポーズの大きさは、いつもボーン自身の軸で変える
    this.swapped = swapped &&= !(kind === "scale" && this.posesBones);
    const world = basis(new THREE.Quaternion());
    // 同じ軸をもう一度押すと、全体の軸と自身の軸が入れ替わる
    const axes = swapped ? (this.space === "local" ? world : this.localAxes) : kind === "scale" && constraint ? this.scaleAxes : this.moveAxes;
    this.transform = new Transform({ kind, constraint, axes, pivot: this.pivot, start, handle: false }, this.view);
    this.emit("move");
  }

  move(x: number, y: number, modifiers: { ctrl: boolean; shift: boolean }): void {
    if (!this.transform) return;
    const slow = modifiers.shift ? 0.1 : 1;
    this.virtual.x += (x - this.cursor.x) * slow;
    this.virtual.y += (y - this.cursor.y) * slow;
    this.cursor.set(x, y);
    this.modifiers = modifiers;
    this.emit("move");
  }

  /** 変形中のキー。使ったら true */
  key(event: { key: string; shiftKey: boolean; ctrlKey: boolean }): boolean {
    if (!this.transform) return false;
    const key = event.key.toLowerCase(), { kind, constraint } = this.transform.options;
    if (key === "escape") { this.cancel(); return true; }
    if (key === "enter" || key === " ") { this.commit(); return true; }
    if (this.grabbed) return true;
    const axis = "xyz".indexOf(key);
    if (key.length === 1 && axis >= 0 && !event.ctrlKey) {
      const same = constraint?.axis === axis && constraint.plane === event.shiftKey;
      if (same && this.swapped) this.restart(kind, null, false);
      else this.restart(kind, { axis: axis as AxisIndex, plane: event.shiftKey }, same);
      return true;
    }
    if (/^[0-9.]$/.test(key)) this.typed += key;
    else if (key === "-") this.typed = this.typed.startsWith("-") ? this.typed.slice(1) : `-${this.typed}`;
    else if (key === "backspace") this.typed = this.typed.slice(0, -1);
    else return false;
    this.emit("move");
    return true;
  }

  commit(): void { this.finish("end"); }
  cancel(): void { this.finish("cancel"); }
  private finish(phase: "end" | "cancel"): void {
    if (!this.transform) return;
    this.emit(phase);
    this.transform = null;
    this.grabbed = null;
    this.previews = null;
    this.held = [];
    this.guides.visible = false;
    this.onStatus?.(null);
    this.invalidate();
  }

  private collect(runtime: RuntimeView): Held[] {
    // ポーズを変えるのはボーンだけ
    const parts = this.posesBones ? this.selection.slice(0, 1) : this.selection;
    return parts.flatMap(({ target, indices }) => indices.filter((i) => runtime.model[target][i]).map((index): Held => {
      const carry = new THREE.Matrix4();
      if (this.posesBones) {
        carry.fromArray(runtime.boneWorldMatrices, index * 16).multiply(new THREE.Matrix4().makeBasis(...boneAxes(runtime.model, index).map((v) => new THREE.Vector3(...v)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3]));
        return { target, index, carry, position: [0, 0, 0], rotation: [0, 0, 0], size: null, shape: 0 };
      }
      if (target === "bones") {
        const position = runtime.model.bones[index].position;
        carry.fromArray(runtime.skinMatrices, index * 16);
        // 行列が使えないときは表示位置とのずれだけを見る
        if (Math.abs(carry.determinant()) < 1e-9 || !carry.elements.every(Number.isFinite)) {
          carry.identity().setPosition(boneHead(runtime, index, null, new THREE.Vector3()).sub(new THREE.Vector3(...position)));
        }
        return { target, index, carry, position, rotation: [0, 0, 0], size: null, shape: 0 };
      }
      if (target === "rigidBodies") {
        const body = runtime.model.rigidBodies[index];
        bodyMatrix(runtime, index, carry).multiply(poseMatrix(body.position, body.rotation).invert());
        const shown = runtime.shaped.rigidBodies[index].size.map((v, i) => (body.size[i] ? v / body.size[i] : 1)) as unknown as Vec3;
        return { target, index, carry, position: body.position, rotation: body.rotation, size: body.size, shape: body.shape, shown };
      }
      const joint = runtime.model.joints[index];
      jointMatrix(runtime, index, carry).multiply(poseMatrix(joint.position, joint.rotation).invert());
      return { target, index, carry, position: joint.position, rotation: joint.rotation, size: null, shape: 0 };
    }));
  }

  private emit(phase: GizmoChange["phase"]): void {
    const { held, transform } = this;
    if (!held.length || !transform) return;
    const { kind, constraint, axes } = transform.options;
    const number = this.typed === "" || this.typed === "-" || this.typed === "." ? null : Number(this.typed);
    const { delta, factor, text } = transform.at(this.virtual, this.modifiers.ctrl, this.modifiers.shift, Number.isFinite(number) ? number : null);
    const previews = { bones: new Map<number, Preview>(), rigidBodies: new Map<number, Preview>(), joints: new Map<number, Preview>() }, poses = this.posesBones;
    // 種類を混ぜたときは、全体を1つの形として拡大縮小する。剛体だけなら、その場で大きさを変える
    const mixed = held.some((x) => x.target !== held[0].target);
    const items = phase === "cancel" || poses ? [] : held.filter((item) => !this.followers[item.target]?.has(item.index)).map((item): GizmoItem => {
      const { target, index } = item, shown = previews[target];
      if (kind === "scale" && item.size) {
        const size = scaleSize(item.shape, item.size, factor);
        const matrix = displayOf(item), spread = mixed ? applyWorldDelta(item, delta).position : null;
        if (spread) matrix.setPosition(new THREE.Vector3().setFromMatrixPosition(matrix).applyMatrix4(delta));
        shown.set(index, { matrix, size: size.map((v, i) => v * item.shown![i]) as unknown as Vec3 });
        return { target, index, size, ...(spread ? { position: spread } : {}) };
      }
      const { position, rotation, display } = applyWorldDelta(item, delta);
      shown.set(index, { matrix: kind === "scale" ? display.copy(displayOf(item)).setPosition(new THREE.Vector3().setFromMatrixPosition(displayOf(item)).applyMatrix4(delta)) : display });
      if (kind !== "rotate" || target === "bones") return { target, index, position };
      return held.length > 1 ? { target, index, position, rotation } : { target, index, rotation };
    });
    this.previews = poses ? null : previews;
    this.root.position.copy(this.pivot);
    if (kind === "translate" && phase !== "cancel") this.root.position.applyMatrix4(delta);
    this.guides.visible = constraint !== null && !this.grabbed;
    if (constraint) {
      this.guides.position.copy(this.pivot);
      this.guides.children.forEach((line, i) => {
        line.visible = (i === constraint.axis) !== constraint.plane;
        line.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), axes[i]);
      });
    }
    this.onStatus?.(`${text}${this.swapped ? (this.space === "local" ? "（グローバル）" : "（ローカル）") : ""}${this.typed ? `  入力: ${this.typed}` : ""}`);
    const chosen: Partial<Record<GizmoTarget, number[]>> = {};
    for (const { target, index } of held) (chosen[target] ??= []).push(index);
    this.onChange?.({ phase, chosen, items, ...(poses ? { pose: kind === "scale" ? { scale: factor } : kind === "rotate" ? { rotation: new THREE.Quaternion().setFromRotationMatrix(delta).toArray() as Vec4 } : { translation: new THREE.Vector3().setFromMatrixPosition(delta).toArray() as Vec3 } } : {}) });
    this.invalidate();
  }

  dispose(): void {
    for (const group of [this.root, this.guides]) group.traverse((o) => {
      if (!(o instanceof THREE.Mesh || o instanceof THREE.Line)) return;
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    });
  }
}

const displayOf = (item: Held) => item.carry.clone().multiply(poseMatrix(item.position, item.rotation));
function basis(q: THREE.Quaternion): Axes {
  return [new THREE.Vector3(1, 0, 0).applyQuaternion(q), new THREE.Vector3(0, 1, 0).applyQuaternion(q), new THREE.Vector3(0, 0, 1).applyQuaternion(q)];
}

function toSegment(x: number, y: number, a: THREE.Vector2, b: THREE.Vector2): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / Math.max(dx * dx + dy * dy, 1e-6)));
  return Math.hypot(a.x + dx * t - x, a.y + dy * t - y);
}
