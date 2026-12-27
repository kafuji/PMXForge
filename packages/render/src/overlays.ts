import * as THREE from "three";
import { BoneFlag } from "@pmxforge/core";
import type { PmxModel, Vec3 } from "@pmxforge/core";
import { poseMatrix } from "./gizmo-math.ts";
import { boneFragment, boneVertex, solidFragment, solidVertex } from "./shaders.ts";
import { boneKinds, groupColors } from "./theme.ts";
import type { BoneKind, Theme } from "./theme.ts";
import type { PickResult, RuntimeView } from "./types.ts";

/** ギズモで動かしている最中の見た目。確定するまで runtime の値の代わりに使う */
export interface Preview { matrix: THREE.Matrix4; size?: Vec3 }
export type Previews = ReadonlyMap<number, Preview> | null;

/** 目立たせる要素。mirrored は、ミラー編集で一緒に変わるもの */
export interface Marked { readonly selected: ReadonlySet<number>; readonly mirrored: ReadonlySet<number> }
/** 0: 普通、1: 一緒に変わる、2: 選択中 */
const rank = ({ selected, mirrored }: Marked, index: number) => (selected.has(index) ? 2 : mirrored.has(index) ? 1 : 0);
/** 隠していないものの番号。目立たせるものほど後に置く */
const visibleByRank = (marked: Marked, hidden: ReadonlySet<number>, count: number) => {
  const all = Array.from({ length: count }, (_, i) => i).filter((i) => !hidden.has(i));
  return marked.selected.size ? all.sort((a, b) => rank(marked, a) - rank(marked, b)) : all;
};

export interface PickRay {
  /** PMX座標 */
  readonly origin: THREE.Vector3;
  readonly direction: THREE.Vector3;
  /** PMX座標の点を、カーソルを原点とする画面上のCSSピクセルに直す。後ろ側なら null */
  readonly toScreen: (point: THREE.Vector3) => THREE.Vector2 | null;
}

const scratch = new THREE.Matrix4();
const scratch2 = new THREE.Matrix4();

/** three.js の InstancedBufferGeometry に、共通の1本の配列から属性を割り当てる */
class InstanceTable {
  readonly stride: number;
  readonly data: Float32Array;
  private readonly buffer: THREE.InstancedInterleavedBuffer;
  private readonly layout: readonly (readonly [string, number])[];

  constructor(count: number, layout: readonly (readonly [string, number])[]) {
    this.layout = layout;
    this.stride = layout.reduce((sum, [, size]) => sum + size, 0);
    this.data = new Float32Array(Math.max(1, count) * this.stride);
    this.buffer = new THREE.InstancedInterleavedBuffer(this.data, this.stride).setUsage(THREE.DynamicDrawUsage);
  }
  attach(source: THREE.BufferGeometry, count: number): THREE.InstancedBufferGeometry {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.index = source.index;
    for (const [name, attribute] of Object.entries(source.attributes)) geometry.setAttribute(name, attribute);
    let offset = 0;
    for (const [name, size] of this.layout) {
      geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(this.buffer, size, offset));
      offset += size;
    }
    geometry.instanceCount = count;
    return geometry;
  }
  changed(): void { this.buffer.needsUpdate = true; }
}

const solidLayout = [["row0", 4], ["row1", 4], ["row2", 4], ["row3", 4], ["size", 4], ["color", 4]] as const;

interface SolidStyle { alpha: [number, number]; shade: number; bias: number; fixedPixels?: number; whiten?: number; pass: "depth" | "fill" | "front" | "behind" }

function solidMaterial(resolution: { value: THREE.Vector2 }, style: SolidStyle): THREE.RawShaderMaterial {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: solidVertex, fragmentShader: solidFragment, transparent: true,
    colorWrite: style.pass !== "depth", depthWrite: style.pass === "depth",
    depthFunc: style.pass === "behind" ? THREE.GreaterDepth : THREE.LessEqualDepth,
    uniforms: {
      resolution, alpha: { value: new THREE.Vector2(...style.alpha) }, shade: { value: style.shade }, bias: { value: style.bias },
      fixedPixels: { value: style.fixedPixels ?? 0 }, whiten: { value: style.whiten ?? 0 },
    },
  });
}

export class BodyOverlay {
  readonly root = new THREE.Group();
  private readonly shapes = [0, 1, 2].map((shape) => ({ shape, fill: bodyFill(shape), wire: bodyWire(shape) }));
  private readonly materials: Record<"depth" | "fill" | "front" | "behind", THREE.RawShaderMaterial>;
  private tables: { indices: number[]; table: InstanceTable; geometries: THREE.InstancedBufferGeometry[] }[] = [];
  private bodies: PmxModel["rigidBodies"] | null = null;

  constructor(resolution: { value: THREE.Vector2 }) {
    this.materials = {
      depth: solidMaterial(resolution, { pass: "depth", alpha: [1, 1], shade: 0, bias: 0 }),
      fill: solidMaterial(resolution, { pass: "fill", alpha: [0.22, 0.6], shade: 1, bias: 0 }),
      // グループの色にはオレンジや赤紫もあるので、選択中のものは輪郭を白くして見分ける
      behind: solidMaterial(resolution, { pass: "behind", alpha: [0.1, 0.75], shade: 0, bias: 0.0002, whiten: 0.75 }),
      front: solidMaterial(resolution, { pass: "front", alpha: [0.85, 1], shade: 0, bias: 0.0002, whiten: 0.75 }),
    };
  }

  private rebuild(bodies: PmxModel["rigidBodies"]): void {
    this.bodies = bodies;
    this.clear();
    for (const { shape, fill, wire } of this.shapes) {
      const indices = bodies.flatMap((body, i) => shapeOf(body.shape) === shape ? [i] : []);
      if (!indices.length) continue;
      const table = new InstanceTable(indices.length, solidLayout);
      const solid = table.attach(fill, indices.length);
      const lines = table.attach(wire, indices.length);
      const add = (object: THREE.Mesh | THREE.LineSegments, renderOrder: number) => {
        object.frustumCulled = false;
        object.renderOrder = renderOrder;
        this.root.add(object);
      };
      add(new THREE.Mesh(solid, this.materials.depth), 0);
      add(new THREE.Mesh(solid, this.materials.fill), 1);
      add(new THREE.LineSegments(lines, this.materials.behind), 2);
      add(new THREE.LineSegments(lines, this.materials.front), 3);
      this.tables.push({ indices, table, geometries: [solid, lines] });
    }
  }

  sync(runtime: RuntimeView, marked: Marked, hidden: ReadonlySet<number>, previews: Previews, theme: Theme): void {
    const bodies = runtime.shaped.rigidBodies;
    if (this.bodies !== bodies) {
      const before = this.bodies;
      if (!before || before.length !== bodies.length || before.some((b, i) => shapeOf(b.shape) !== shapeOf(bodies[i].shape))) this.rebuild(bodies);
      this.bodies = bodies;
    }
    for (const { indices, table, geometries } of this.tables) {
      const visible = indices.filter((i) => !hidden.has(i));
      for (const geometry of geometries) geometry.instanceCount = visible.length;
      visible.forEach((index, slot) => {
        const body = bodies[index];
        const preview = previews?.get(index);
        const at = slot * table.stride;
        bodyMatrix(runtime, index, scratch);
        table.data.set((preview?.matrix ?? scratch).elements, at);
        const size = preview?.size ?? body.size;
        const shape = shapeOf(body.shape);
        table.data.set(shape === 1 ? size : [size[0], size[0], size[0]], at + 16);
        table.data[at + 19] = shape === 2 ? size[1] / 2 : 0;
        const mark = rank(marked, index), on = mark > 0;
        table.data.set(mark === 2 ? theme.selected : on ? theme.mirrored : groupColors[body.group & 15], at + 20);
        table.data[at + 23] = on ? 1 : 0;
      });
      table.changed();
    }
  }

  /**
   * いちばん手前の剛体を選ぶ。その中に別の剛体が入っているときは、小さいほうを選ぶ
   * （胴の剛体に埋もれた胸や腰の剛体を、外側に邪魔されずに選べる）。
   */
  pick(runtime: RuntimeView, ray: PickRay, hidden: ReadonlySet<number>): PickResult | null {
    const hits: { index: number; near: number; far: number; volume: number }[] = [];
    const inverse = new THREE.Matrix4();
    const local = new THREE.Ray();
    runtime.shaped.rigidBodies.forEach((body, index) => {
      if (hidden.has(index)) return;
      inverse.copy(bodyMatrix(runtime, index, scratch)).invert();
      local.set(ray.origin, ray.direction).applyMatrix4(inverse);
      const hit = hitShape(shapeOf(body.shape), body.size, local);
      if (hit) hits.push({ index, ...hit, volume: volumeOf(shapeOf(body.shape), body.size) });
    });
    const front = hits.reduce<typeof hits[number] | null>((a, b) => !a || b.near < a.near ? b : a, null);
    if (!front) return null;
    const best = hits.filter((h) => h.near <= front.far).reduce((a, b) => b.volume < a.volume ? b : a);
    return { target: "rigidBodies", index: best.index };
  }

  private clear(): void {
    this.root.clear();
    for (const { geometries } of this.tables) for (const g of geometries) g.dispose();
    this.tables = [];
  }

  dispose(): void {
    this.clear();
    for (const { fill, wire } of this.shapes) { fill.dispose(); wire.dispose(); }
    for (const material of Object.values(this.materials)) material.dispose();
  }
}

export class JointOverlay {
  readonly root = new THREE.Group();
  private readonly box = new THREE.BoxGeometry(1, 1, 1);
  private readonly axes = axesGeometry();
  private readonly fill: THREE.Mesh<THREE.InstancedBufferGeometry>;
  private readonly lines: THREE.LineSegments<THREE.InstancedBufferGeometry>;
  private table: InstanceTable | null = null;
  private count = -1;

  constructor(resolution: { value: THREE.Vector2 }) {
    this.fill = new THREE.Mesh(new THREE.InstancedBufferGeometry(), solidMaterial(resolution, { pass: "fill", alpha: [0.8, 1], shade: 1, bias: 0.001, fixedPixels: 8 }));
    this.lines = new THREE.LineSegments(new THREE.InstancedBufferGeometry(), solidMaterial(resolution, { pass: "front", alpha: [0.75, 1], shade: 0, bias: 0.002, fixedPixels: 14 }));
    for (const [i, object] of [this.fill, this.lines].entries()) {
      (object.material as THREE.Material).depthTest = false;
      object.frustumCulled = false;
      object.renderOrder = 4 + i;
      this.root.add(object);
    }
  }

  /** 画面の密度に合わせて大きさを決める */
  setPixelRatio(ratio: number): void {
    (this.fill.material as THREE.RawShaderMaterial).uniforms.fixedPixels.value = 8 * ratio;
    (this.lines.material as THREE.RawShaderMaterial).uniforms.fixedPixels.value = 14 * ratio;
  }

  sync(runtime: RuntimeView, marked: Marked, hidden: ReadonlySet<number>, previews: Previews, theme: Theme): void {
    const { joints } = runtime.model;
    if (this.count !== joints.length) {
      this.count = joints.length;
      this.table = new InstanceTable(joints.length, solidLayout);
      this.fill.geometry.dispose();
      this.lines.geometry.dispose();
      this.fill.geometry = this.table.attach(this.box, joints.length);
      this.lines.geometry = this.table.attach(this.axes, joints.length);
    }
    const { data, stride } = this.table!;
    // 選択中のものを最後に置いて、手前に描く
    const sorted = visibleByRank(marked, hidden, joints.length);
    this.fill.geometry.instanceCount = this.lines.geometry.instanceCount = sorted.length;
    sorted.forEach((index, slot) => {
      const at = slot * stride;
      const mark = rank(marked, index), on = mark > 0;
      data.set((previews?.get(index)?.matrix ?? jointMatrix(runtime, index, scratch)).elements, at);
      data.set([1, 1, 1, 0], at + 16);
      data.set(mark === 2 ? theme.selected : on ? theme.mirrored : theme.joint, at + 20);
      data[at + 23] = on ? 1 : 0;
    });
    this.table!.changed();
  }

  pick(runtime: RuntimeView, ray: PickRay, hidden: ReadonlySet<number>): (PickResult & { distance: number }) | null {
    return nearestPoint("joints", runtime.model.joints.length, hidden, 9, ray, (i, out) => out.setFromMatrixPosition(jointMatrix(runtime, i, scratch)));
  }

  dispose(): void {
    for (const g of [this.box, this.axes, this.fill.geometry, this.lines.geometry]) g.dispose();
    for (const object of [this.fill, this.lines]) (object.material as THREE.Material).dispose();
  }
}

const boneLayout = [["head", 3], ["tail", 3], ["color", 4], ["mark", 1]] as const;

export class BoneOverlay {
  readonly root = new THREE.Group();
  private readonly shape = boneShape();
  private readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry>;
  private readonly material: THREE.RawShaderMaterial;
  private readonly pixelRatio = { value: 1 };
  private table: InstanceTable | null = null;
  private count = -1;
  private kinds: { bones: PmxModel["bones"]; bodies: PmxModel["rigidBodies"]; list: BoneKind[] } | null = null;

  constructor(resolution: { value: THREE.Vector2 }) {
    this.material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: boneVertex, fragmentShader: boneFragment, transparent: true, depthTest: false, depthWrite: false,
      side: THREE.DoubleSide, uniforms: { resolution, pixelRatio: this.pixelRatio, halo: { value: new THREE.Vector3() } },
    });
    this.mesh = new THREE.Mesh(new THREE.InstancedBufferGeometry(), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    this.root.add(this.mesh);
  }

  setPixelRatio(ratio: number): void { this.pixelRatio.value = ratio; }

  sync(runtime: RuntimeView, marked: Marked, hidden: ReadonlySet<number>, previews: Previews, theme: Theme): void {
    const { bones, rigidBodies } = runtime.model;
    if (this.count !== bones.length) {
      this.count = bones.length;
      this.table = new InstanceTable(bones.length, boneLayout);
      this.mesh.geometry.dispose();
      this.mesh.geometry = this.table.attach(this.shape, bones.length);
    }
    if (this.kinds?.bones !== bones || this.kinds.bodies !== rigidBodies) this.kinds = { bones, bodies: rigidBodies, list: boneKinds(runtime.model) };
    const { list } = this.kinds;
    this.material.uniforms.halo.value.set(...theme.halo);
    const { data, stride } = this.table!;
    const head = new THREE.Vector3();
    const tail = new THREE.Vector3();
    const sorted = visibleByRank(marked, hidden, bones.length);
    this.mesh.geometry.instanceCount = sorted.length;
    sorted.forEach((index, slot) => {
      const bone = bones[index];
      const mark = rank(marked, index), on = mark > 0;
      const at = slot * stride;
      boneHead(runtime, index, previews, head).toArray(data, at);
      boneTail(runtime, index, previews, tail).toArray(data, at + 3);
      data.set(mark === 2 ? theme.selected : on ? theme.mirrored : theme.bone[list[index]], at + 6);
      data[at + 9] = on ? 1 : bone.flags & BoneFlag.Visible ? 0.95 : 0.5;
      data[at + 10] = on ? 1 : 0;
    });
    this.table!.changed();
  }

  /** 丸に近ければ丸を、なければ胴体の線を選ぶ */
  pick(runtime: RuntimeView, ray: PickRay, hidden: ReadonlySet<number>): (PickResult & { distance: number }) | null {
    const count = runtime.model.bones.length;
    const joint = nearestPoint("bones", count, hidden, 9, ray, (i, out) => boneHead(runtime, i, null, out),
      (i) => (runtime.model.bones[i].flags & BoneFlag.Visible) === 0);
    if (joint) return joint;
    const point = new THREE.Vector3();
    let best: (PickResult & { distance: number }) | null = null;
    for (let index = 0; index < count; index++) {
      if (hidden.has(index)) continue;
      const a = ray.toScreen(boneHead(runtime, index, null, point));
      const b = ray.toScreen(boneTail(runtime, index, null, point));
      if (!a || !b) continue;
      const along = b.clone().sub(a);
      const t = Math.min(1, Math.max(0, -a.dot(along) / Math.max(along.lengthSq(), 1e-6)));
      const distance = a.addScaledVector(along, t).length();
      if (distance < 4 && distance < (best?.distance ?? Infinity)) best = { target: "bones", index, distance };
    }
    return best;
  }

  dispose(): void {
    this.shape.dispose();
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

export function bodyMatrix(runtime: RuntimeView, index: number, out: THREE.Matrix4): THREE.Matrix4 {
  if (runtime.bodyMatrices.length >= (index + 1) * 16) return out.fromArray(runtime.bodyMatrices, index * 16);
  const body = runtime.shaped.rigidBodies[index];
  return poseMatrix(body.position, body.rotation, out);
}

/** 初期姿勢から表示中の姿勢への変換。つながった剛体の動きに従う */
export function jointCarry(runtime: RuntimeView, index: number, out: THREE.Matrix4): THREE.Matrix4 {
  const { joints, rigidBodies } = runtime.shaped;
  const link = [joints[index].bodyA, joints[index].bodyB].find((b) => rigidBodies[b]);
  if (link === undefined) return out.identity();
  const body = rigidBodies[link];
  return bodyMatrix(runtime, link, out).multiply(poseMatrix(body.position, body.rotation, scratch2).invert());
}

export function jointMatrix(runtime: RuntimeView, index: number, out: THREE.Matrix4): THREE.Matrix4 {
  const joint = runtime.shaped.joints[index];
  return jointCarry(runtime, index, out).multiply(poseMatrix(joint.position, joint.rotation, scratch2));
}

export function boneHead(runtime: RuntimeView, index: number, previews: Previews, out: THREE.Vector3): THREE.Vector3 {
  const preview = previews?.get(index);
  if (preview) return out.setFromMatrixPosition(preview.matrix);
  return out.fromArray(runtime.boneWorldMatrices, index * 16 + 12);
}

function boneTail(runtime: RuntimeView, index: number, previews: Previews, out: THREE.Vector3): THREE.Vector3 {
  const bone = runtime.shaped.bones[index];
  const tail = bone.tailBone ?? -1;
  if (runtime.model.bones[tail]) return boneHead(runtime, tail, previews, out);
  const offset = bone.tailOffset ?? [0, 0, 0];
  const m = runtime.boneWorldMatrices;
  const at = index * 16;
  const [x, y, z] = offset;
  boneHead(runtime, index, previews, out);
  out.x += m[at] * x + m[at + 4] * y + m[at + 8] * z;
  out.y += m[at + 1] * x + m[at + 5] * y + m[at + 9] * z;
  out.z += m[at + 2] * x + m[at + 6] * y + m[at + 10] * z;
  return out;
}

function nearestPoint(target: PickResult["target"], count: number, hidden: ReadonlySet<number>, limit: number, ray: PickRay, at: (index: number, out: THREE.Vector3) => THREE.Vector3,
  minor: (index: number) => boolean = () => false) {
  const point = new THREE.Vector3();
  let best: (PickResult & { distance: number; depth: number }) | null = null;
  for (let index = 0; index < count; index++) {
    if (hidden.has(index)) continue;
    const screen = ray.toScreen(at(index, point));
    if (!screen) continue;
    const distance = screen.length();
    if (distance > limit) continue;
    // ほぼ同じ所に重なっていたら手前を選ぶ。非表示の補助ボーンは後回し
    const depth = point.sub(ray.origin).dot(ray.direction) + (minor(index) ? 1e6 : 0);
    if (!best || distance < best.distance - 1.5 || Math.abs(distance - best.distance) <= 1.5 && depth < best.depth) best = { target, index, distance, depth };
  }
  return best;
}

const shapeOf = (shape: number) => shape === 0 || shape === 2 ? shape : 1;

function volumeOf(shape: number, [x, y, z]: Vec3): number {
  if (shape === 1) return 8 * x * y * z;
  return 4 / 3 * Math.PI * x ** 3 + (shape === 2 ? Math.PI * x * x * y : 0);
}

/** 剛体の座標系での光線との交差。入る距離と出る距離を返す */
export function hitShape(shape: number, size: Vec3, ray: THREE.Ray): { near: number; far: number } | null {
  const { origin: o, direction: d } = ray;
  const slab = (half: Vec3) => {
    let near = -Infinity, far = Infinity;
    for (const [i, axis] of (["x", "y", "z"] as const).entries()) {
      const a = (-half[i] - o[axis]) / d[axis], b = (half[i] - o[axis]) / d[axis];
      if (Number.isNaN(a) || Number.isNaN(b)) continue;
      near = Math.max(near, Math.min(a, b));
      far = Math.min(far, Math.max(a, b));
    }
    return near <= far && far > 0 ? { near, far } : null;
  };
  if (shape === 1) return slab(size);
  const quadratic = (a: number, b: number, c: number) => {
    const root = b * b - a * c;
    if (root < 0 || a < 1e-12) return null;
    return { near: (-b - Math.sqrt(root)) / a, far: (-b + Math.sqrt(root)) / a };
  };
  const radius = size[0];
  const half = shape === 2 ? size[1] / 2 : 0;
  const ball = (cy: number) => {
    const y = o.y - cy;
    return quadratic(1, o.x * d.x + y * d.y + o.z * d.z, o.x * o.x + y * y + o.z * o.z - radius * radius);
  };
  const parts = shape === 0 ? [ball(0)] : [ball(half), ball(-half)];
  if (shape === 2) {
    const tube = quadratic(d.x * d.x + d.z * d.z, o.x * d.x + o.z * d.z, o.x * o.x + o.z * o.z - radius * radius);
    if (tube) {
      const inside = [tube.near, tube.far].filter((t) => Math.abs(o.y + d.y * t) <= half);
      if (inside.length) parts.push({ near: Math.min(...inside), far: Math.max(...inside) });
    }
  }
  const valid = parts.filter((p) => p !== null);
  if (!valid.length) return null;
  const near = Math.min(...valid.map((p) => p.near)), far = Math.max(...valid.map((p) => p.far));
  return far > 0 ? { near, far } : null;
}

function bodyFill(shape: number): THREE.BufferGeometry {
  if (shape === 1) return new THREE.BoxGeometry(2, 2, 2);
  if (shape === 0) return new THREE.SphereGeometry(1, 24, 16);
  // 半球の境目を2重にして、その間を円柱として伸ばす
  const segments = 24, rings = 6;
  const position: number[] = [], cap: number[] = [], index: number[] = [];
  for (const side of [1, -1]) for (let r = 0; r <= rings; r++) for (let s = 0; s <= segments; s++) {
    const up = (side > 0 ? 1 - r / rings : -r / rings) * Math.PI / 2;
    const turn = s / segments * 2 * Math.PI;
    position.push(Math.cos(up) * Math.cos(turn), Math.sin(up), Math.cos(up) * Math.sin(turn));
    cap.push(side);
  }
  const row = segments + 1;
  for (let r = 0; r < rings * 2 + 1; r++) for (let s = 0; s < segments; s++) {
    const a = r * row + s;
    index.push(a, a + 1, a + row, a + 1, a + row + 1, a + row);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute("cap", new THREE.Float32BufferAttribute(cap, 1));
  geometry.setIndex(index);
  return geometry;
}

function bodyWire(shape: number): THREE.BufferGeometry {
  if (shape === 1) return new THREE.EdgesGeometry(new THREE.BoxGeometry(2, 2, 2));
  const position: number[] = [], cap: number[] = [];
  const steps = 32;
  const arc = (from: number, to: number, side: number, at: (t: number) => number[]) => {
    const count = Math.round(steps * Math.abs(to - from));
    for (let i = 0; i < count; i++) for (const k of [i, i + 1]) {
      position.push(...at((from + (to - from) * k / count) * 2 * Math.PI));
      cap.push(side);
    }
  };
  const flat = (t: number) => [Math.cos(t), 0, Math.sin(t)];
  const front = (t: number) => [Math.cos(t), Math.sin(t), 0];
  const sideways = (t: number) => [0, Math.sin(t), Math.cos(t)];
  if (shape === 0) for (const at of [flat, front, sideways]) arc(0, 1, 0, at);
  else {
    for (const side of [1, -1]) {
      arc(0, 1, side, flat);
      for (const at of [front, sideways]) arc(side > 0 ? 0 : 0.5, side > 0 ? 0.5 : 1, side, at);
    }
    for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const side of [1, -1]) { position.push(x, 0, z); cap.push(side); }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute("cap", new THREE.Float32BufferAttribute(cap, 1));
  return geometry;
}

function axesGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1], 3));
  const colors = [[1, 0.35, 0.38], [0.45, 0.85, 0.35], [0.35, 0.58, 1]].flatMap((c) => [...c, ...c]);
  geometry.setAttribute("tint", new THREE.Float32BufferAttribute(colors, 3));
  return geometry;
}

function boneShape(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([
    -1, 0, 0, 1, 0, 0, 0, 1, 0,
    -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, -1, 1, 1, 1, 1, -1, 1, 1,
  ], 3));
  return geometry;
}
