import * as THREE from "three";
import { verticesOfMaterials, weightsOf } from "@pmxforge/core";
import type { Collection, PmxModel, Vec3 } from "@pmxforge/core";
import { Backdrop } from "./backdrop.ts";
import { OrbitCamera, clipRange, isViewName } from "./camera.ts";
import type { ViewCamera } from "./camera.ts";
import { Extent } from "./extent.ts";
import { Gizmo } from "./gizmo.ts";
import type { GizmoPart } from "./gizmo.ts";
import { LightHandles } from "./light-handles.ts";
import { lightAngles, lightValues, shadowCasters, lightVector, onSphere, standardLighting, turned } from "./lights.ts";
import type { Light, Lighting } from "./lights.ts";
import { MarkBadges, drawBadge, nearSegment } from "./marks.ts";
import { ModelView } from "./model-view.ts";
import { BodyOverlay, BoneOverlay, JointOverlay, boneHead, bodyMatrix, jointMatrix } from "./overlays.ts";
import type { Marked, PickRay } from "./overlays.ts";
import { attachPointer } from "./pointer.ts";
import type { BoxArea, PointerControl } from "./pointer.ts";
import { sceneTheme } from "./theme.ts";
import type { Rgb, ThemeName } from "./theme.ts";
import type { Projector } from "./transform.ts";
import type {
  BrushStroke, ClipRange, DepthInfo, GizmoChange, GizmoMode, GizmoSpace, GizmoTarget, Look, Mark, MarkItems, Overlay, PickResult, PickTarget, Region, RuntimeView, ScreenshotOptions, Shading, ShadingModel, TextureSource, TransformKind,
  ViewAxes, ViewName, ViewState,
} from "./types.ts";

// MMDと同じく、色はsRGBの値のまま計算して出力する
THREE.ColorManagement.enabled = false;

const nothing: Marked = { selected: new Set(), mirrored: new Set() };
/** 選んでいるもの。also は、一緒に選んでいるほかの種類 */
export interface Chosen { readonly target: Collection; readonly indices: readonly number[]; readonly also?: Partial<MarkItems> }
const none: ReadonlySet<number> = new Set();
type Placed = { readonly id: number; readonly x: number; readonly y: number };
/** 塗っている途中の1筆。視点は途中で変わらないので、見えている頂点の画面での位置を、始めに1度だけ調べる */
interface Stroke {
  readonly erase: boolean;
  readonly surface: readonly Placed[];
  readonly materials: readonly number[];
  readonly items: Readonly<Record<keyof MarkItems, readonly Placed[]>>;
  readonly marks: readonly Placed[];
  readonly first: readonly number[];
  readonly vertices: Set<number>;
  readonly inside: Readonly<Record<keyof MarkItems, Set<number>>>;
  readonly passed: Set<number>;
  /** 始めた所にあるボーンなど。動かさずに離したら、これを指す */
  readonly item: Mark | null;
  moved: boolean;
  x: number;
  y: number;
}
/** 灯りをつかんで動かす途中の知らせ */
export type LightChange = { readonly phase: "start" | "end"; readonly index: number } | { readonly phase: "move"; readonly index: number; readonly yaw: number; readonly pitch: number };
const nothingHidden = { materials: none, bones: none, rigidBodies: none, joints: none };

export class Viewport {
  onPick: ((hit: PickResult | null, event: PointerEvent) => void) | null = null;
  onGizmo: ((change: GizmoChange) => void) | null = null;
  /** 範囲選択の枠を離したとき。中身は pickBox で調べる */
  onBox: ((area: BoxArea, event: PointerEvent) => void) | null = null;
  /** 押して選べる種類。空なら、出ているものすべて。ポーズを付けているあいだは使わない */
  pickable: readonly PickTarget[] = [];
  /** 右クリック */
  onMenu: ((event: PointerEvent) => void) | null = null;
  /** 変形中の値の表示。終わると null */
  onTransform: ((text: string | null) => void) | null = null;
  onViewState: ((state: ViewState) => void) | null = null;
  /** 視点の向きが変わるたびに、X・Y・Z軸が画面でどちらを向くかを渡す */
  onAxes: ((axes: ViewAxes) => void) | null = null;
  /** 視点が動くたびに呼ぶ */
  onLook: ((look: Look) => void) | null = null;
  /** 円形ブラシで1筆塗り終えたとき。入れている間は、左ボタンで選ばずに塗り、ホイールで太さを変える */
  onBrush: ((stroke: BrushStroke) => void) | null = null;
  /** 灯りをつかんで動かしたとき。start で前の動き（光を回す）を止め、move の角度を設定に反映する */
  onLight: ((change: LightChange) => void) | null = null;
  onFrame: ((deltaSeconds: number) => boolean) | null = null;
  readonly canvas: HTMLCanvasElement;

  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  /** モデルの上に重ねる補助表示。深度を消してから描く */
  private readonly overlayScene = new THREE.Scene();
  private readonly overlayRoot = new THREE.Group();
  private readonly pickScene = new THREE.Scene();
  private readonly pickTarget = new THREE.WebGLRenderTarget(1, 1, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  private readonly orbit = new OrbitCamera();
  private readonly backdrop = new Backdrop();
  private readonly model: ModelView;
  private readonly bones: BoneOverlay;
  private readonly bodies: BodyOverlay;
  private readonly joints: JointOverlay;
  private readonly gizmo: Gizmo;
  private readonly pointer: PointerControl;
  private readonly boxFrame = document.createElement("div");
  /** 円形ブラシの半径（CSSピクセル） */
  brushRadius = 40;
  private readonly brushRing = document.createElement("div");
  private brushAt: { x: number; y: number } | null = null;
  private stroke: Stroke | null = null;
  private readonly badges: MarkBadges;
  private readonly lightHandles = new LightHandles();
  /** 選んでいる灯り。null なら、つかむ玉を出さない */
  private lightShown: number | null = null;
  private lightDrag: { readonly index: number; readonly front: boolean; x: number; y: number } | null = null;
  private shadingModel: ShadingModel = "mmd";
  private lighting = standardLighting;
  private shadows = true;
  /** 光を回した角度（度）。回していなければ null */
  private spin: number | null = null;
  private marks: readonly { readonly number: number; readonly mark: Mark }[] = [];
  private readonly overlayResolution = { value: new THREE.Vector2(1, 1) };

  private runtime: RuntimeView | null = null;
  private selection: Chosen | null = null;
  private marked: Readonly<Record<GizmoTarget, Marked>> = { bones: nothing, rigidBodies: nothing, joints: nothing };
  private hidden: Readonly<Record<PickTarget, ReadonlySet<number>>> = nothingHidden;
  private theme = sceneTheme("dark", null);
  private request = 0;
  private lastFrame = 0;
  private lost = false;
  private disposed = false;
  private framed = false;
  /** 視点をそろえる、もう1つの画面 */
  private beside: Viewport | null = null;
  private viewKey = "";
  /** 式ごとの、シェーダーの用意。できたものは true */
  private readonly prepared = new Map<ShadingModel, boolean>();
  private readonly extent = new Extent();
  private clip: ClipRange | null = null;
  private readonly depthBits: number;
  private width = 0;
  private height = 0;
  private axesKey = "";
  private readonly cleanups: (() => void)[] = [];

  constructor(container: HTMLElement, options: { preserveDrawingBuffer?: boolean } = {}) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({
      antialias: true, alpha: false, powerPreference: "high-performance", preserveDrawingBuffer: options.preserveDrawingBuffer ?? false,
    });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.autoClear = false;
    this.renderer.localClippingEnabled = true;
    this.canvas = this.renderer.domElement;
    const gl = this.renderer.getContext();
    this.depthBits = gl.getParameter(gl.DEPTH_BITS) as number;
    this.canvas.style.cssText = "display:block;width:100%;height:100%;touch-action:none;outline:none";
    this.boxFrame.style.cssText = "position:absolute;display:none;pointer-events:none;border:1px dashed #ffb27a;background:#ff7a2f1f";
    this.brushRing.style.cssText = "position:absolute;left:0;top:0;display:none;pointer-events:none;border-radius:50%;border:1.5px dashed #fff;filter:drop-shadow(0 0 1px #000) drop-shadow(0 0 1px #000)";
    this.badges = new MarkBadges();
    container.append(this.canvas, this.badges.root, this.lightHandles.root, this.boxFrame, this.brushRing);

    const invalidate = () => this.invalidate();
    this.model = new ModelView(Math.min(8, this.renderer.capabilities.getMaxAnisotropy()), invalidate);
    this.bones = new BoneOverlay(this.overlayResolution);
    this.bodies = new BodyOverlay(this.overlayResolution);
    this.joints = new JointOverlay(this.overlayResolution);
    this.gizmo = new Gizmo(this.projector(), invalidate);
    this.gizmo.onChange = (change) => { this.onGizmo?.(change); this.invalidate(); };
    this.gizmo.onStatus = (text) => this.onTransform?.(text);
    this.orbit.onViewState = (state) => { this.onViewState?.(state); this.invalidate(); };

    this.scene.add(this.backdrop.sky, this.backdrop.grid, this.model.root);
    this.overlayRoot.scale.z = -1;
    this.overlayRoot.add(this.bodies.root, this.joints.root, this.bones.root, this.gizmo.guides, this.gizmo.root);
    this.overlayRoot.updateMatrixWorld();
    this.overlayScene.add(this.overlayRoot);
    this.pickScene.add(this.model.pickRoot);
    this.bones.root.visible = this.bodies.root.visible = this.joints.root.visible = false;
    this.setTheme("dark");

    this.pointer = attachPointer(this.canvas, this.orbit, this.gizmo, {
      changed: invalidate,
      brushing: () => this.onBrush !== null && this.runtime !== null,
      brush: (phase, x, y, erase) => this.brush(phase, x, y, erase),
      brushSize: (factor) => { this.brushRadius = Math.min(400, Math.max(4, this.brushRadius * factor)); invalidate(); },
      hover: (at) => { this.brushAt = at; if (this.onBrush) invalidate(); },
      click: (event) => {
        if (this.onPick) this.onPick(this.pickToSelect(event.clientX, event.clientY, this.pickable), event); },
      menu: (event) => this.onMenu?.(event),
      box: (area, done, event) => {
        const { style } = this.boxFrame;
        // 何も選べない画面（お手本）では、枠も出さない
        style.display = area && !done && this.onBox ? "block" : "none";
        if (area && !done) for (const [name, value] of Object.entries({ left: area.x, top: area.y, width: area.width, height: area.height })) style.setProperty(name, `${value}px`);
        if (area && done && event) this.onBox?.(area, event);
      },
    });
    this.cleanups.push(() => this.pointer.dispose());
    const observer = new ResizeObserver(() => this.resize());
    observer.observe(container);
    this.cleanups.push(() => observer.disconnect());
    const onLost = (event: Event) => { event.preventDefault(); this.lost = true; this.model.contextLost(); };
    const onRestored = () => { this.lost = false; this.model.reloadTextures(); this.invalidate(); };
    this.canvas.addEventListener("webglcontextlost", onLost);
    this.canvas.addEventListener("webglcontextrestored", onRestored);
    this.cleanups.push(() => {
      this.canvas.removeEventListener("webglcontextlost", onLost);
      this.canvas.removeEventListener("webglcontextrestored", onRestored);
    });
    this.lightHandles.onStart = (index) => this.grabLight(index);
    this.lightHandles.onMove = (dx, dy) => this.dragLight(dx, dy);
    this.lightHandles.onEnd = () => {
      const { lightDrag } = this;
      this.lightDrag = null;
      if (lightDrag) this.onLight?.({ phase: "end", index: lightDrag.index });
    };
    this.applyLighting();
    this.resize();
  }

  /**
   * 式を切り替えるときのシェーダーを裏で用意し、できていれば true。できると描き直す。それまでは、前の絵のまま操作できる。
   * 起動して最初に使う式は、待たずに描くときに用意する。裏で用意するより早く見えるため。
   */
  private prepare(model: ShadingModel): boolean {
    const done = this.prepared.get(model);
    if (done === undefined) {
      this.prepared.set(model, this.prepared.size === 0);
      if (this.prepared.size === 1) return true;
      const scene = new THREE.Scene(), geometry = new THREE.BufferGeometry();
      for (const material of this.model.formulas) scene.add(new THREE.Mesh(geometry, material));
      void this.renderer.compileAsync(scene, this.orbit.camera).then(() => {
        this.prepared.set(model, true);
        if (!this.disposed) this.invalidate();
      });
    }
    return done === true;
  }

  /** モデルはすぐに表示される。戻り値はテクスチャがすべて届いたときに解決する。 */
  setModel(runtime: RuntimeView | null, textures: TextureSource | null): Promise<void> {
    this.runtime = runtime;
    this.hidden = nothingHidden;
    this.setSelection(null);
    this.setMarks([]);
    const loaded = this.model.setRuntime(runtime, textures);
    this.measure(runtime?.model ?? null);
    this.framed = false;
    this.invalidate();
    return loaded;
  }

  /** もう1つの画面と、いつも同じ視点にする。どちらを動かしても、もう片方が付いてくる */
  pairWith(other: Viewport | null): void {
    if (this.beside) this.beside.beside = null;
    this.beside = other;
    if (!other) return;
    other.beside = this;
    other.follow(this);
  }
  private follow(from: Viewport): void {
    this.orbit.match(from.orbit);
    this.viewKey = this.orbit.key;
    this.framed = from.framed;
    this.invalidate();
  }

  modelChanged(before: PmxModel, after: PmxModel): void {
    this.model.modelChanged(before, after);
    this.measure(after);
    this.invalidate();
  }

  /** 読み終わるまでは、前のテクスチャを表示しておく。戻り値は、すべて読み終わると解決する。 */
  reloadTextures(paths?: readonly string[]): Promise<void> {
    const loaded = this.model.reloadTextures(paths);
    this.invalidate();
    return loaded;
  }

  setOverlay(name: Overlay, visible: boolean): void {
    if (name === "wireframe" || name === "normals") this.model.setOverlay(name, visible);
    else if (name === "grid") this.backdrop.grid.visible = visible;
    else ({ bones: this.bones, rigidBodies: this.bodies, joints: this.joints })[name].root.visible = visible;
    this.invalidate();
  }

  setShading(shading: Shading): void {
    this.model.setShading(shading);
    this.invalidate();
  }

  setShadingModel(model: ShadingModel): void {
    this.model.setShadingModel(model);
    this.shadingModel = model;
    this.invalidate();
  }

  /** 影を描くか。MMD の式では地面影とセルフ影、RevivR の式ではモデルと床に落ちる影 */
  setShadows(on: boolean): void {
    this.shadows = on;
    this.invalidate();
  }
  private renderShadows(on = this.shadows, lighting = this.lightingNow, model = this.shadingModel): void {
    const { runtime } = this;
    this.model.renderShadows(this.renderer, on && runtime ? shadowCasters(lighting, model, this.extent.center, this.extent.size) : [],
      (a, b, c) => this.extent.range(runtime!.skinMatrices, a, b, c, 0), this.extent.size);
  }

  setLighting(lighting: Lighting): void {
    this.lighting = lighting;
    this.applyLighting();
    this.invalidate();
  }
  /** すべての灯りを、モデルのまわりに回し続ける。止めると元の向きに戻るので、止めた所に残すなら、先に lightingNow を読む */
  setLightSpin(on: boolean): void {
    this.spin = on ? this.spin ?? 0 : null;
    this.applyLighting();
    this.invalidate();
  }
  /** 回した分も含めた、今の光 */
  get lightingNow(): Lighting { return turned(this.lighting, this.spin ?? 0); }
  /** 灯りをつかむ玉を出す。selected は選んでいる灯りで、null なら玉を消す */
  setLightHandles(selected: number | null): void {
    this.lightShown = selected;
    this.invalidate();
  }
  private applyLighting(lighting = this.lightingNow): void { this.model.setLights(lightValues(lighting, this.extent.center, this.extent.size)); }

  private grabLight(index: number): void {
    this.onLight?.({ phase: "start", index });
    const light = this.lighting.lights[index];
    if (!light) return;
    const direction = new THREE.Vector3(...lightVector(light)), { right, up, back } = this.projector();
    this.lightDrag = { index, x: direction.dot(right), y: direction.dot(up), front: direction.dot(back) >= 0 };
  }
  private dragLight(dx: number, dy: number): void {
    const drag = this.lightDrag, light = drag && this.lighting.lights[drag.index];
    if (!light) return;
    const { right, up, back } = this.projector(), { radius } = this.lightOrbit(light);
    drag.x += dx / radius;
    drag.y -= dy / radius;
    const [x, y, z] = onSphere(drag.x, drag.y, drag.front), direction = right.multiplyScalar(x).addScaledVector(up, y).addScaledVector(back, z);
    this.onLight?.({ phase: "move", index: drag.index, ...lightAngles(direction.toArray(), light.yaw) });
  }
  /** 灯りの玉が回る円。寄っていても、いつでもつかめるように、画面に収まる大きさと位置にする */
  private lightOrbit({ kind, distance }: Light): { x: number; y: number; radius: number } {
    const { project, right } = this.projector(), center = new THREE.Vector3(...this.extent.center), at = project(center);
    const edge = project(center.addScaledVector(right, (kind === "sun" ? 1 : distance) * this.extent.size)), limit = Math.min(this.width, this.height) * 0.38;
    const radius = at && edge ? Math.max(40, Math.min(limit, at.distanceTo(edge))) : limit, margin = radius + 20;
    const inside = (v: number, size: number) => Math.min(Math.max(size / 2, size - margin), Math.max(Math.min(size / 2, margin), v));
    return { x: inside(at?.x ?? this.width / 2, this.width), y: inside(at?.y ?? this.height / 2, this.height), radius };
  }
  private placeLights(): void {
    const selected = this.lightShown;
    if (selected === null || !this.runtime) { this.lightHandles.place([]); return; }
    const { right, up, back } = this.projector();
    this.lightHandles.place(this.lightingNow.lights.flatMap((light, index) => {
      if (!light.on) return [];
      const direction = new THREE.Vector3(...lightVector(light)), { x, y, radius } = this.lightOrbit(light), color = `rgb(${light.color.map((c) => Math.round(c * 255)).join(" ")})`;
      return [{ index, x: x + direction.dot(right) * radius, y: y - direction.dot(up) * radius, color, behind: direction.dot(back) < 0, selected: index === selected, idle: this.shadingModel === "mmd" && index > 0 }];
    }));
  }

  /** mirrored は、ミラー編集で一緒に変わる要素。選択にも入っていれば、ギズモでは動かさず従わせる */
  setSelection(selection: Chosen | null, mirrored: Partial<MarkItems> = {}): void {
    this.selection = selection;
    const mark = (target: GizmoTarget): Marked => ({ selected: new Set(selection?.target === target ? selection.indices : selection?.also?.[target]), mirrored: new Set(mirrored[target]) });
    this.marked = { bones: mark("bones"), rigidBodies: mark("rigidBodies"), joints: mark("joints") };
    this.gizmo.followers = { bones: this.marked.bones.mirrored, rigidBodies: this.marked.rigidBodies.mirrored, joints: this.marked.joints.mirrored };
    this.model.setSelection(selection?.target === "materials" ? selection.indices : null, performance.now() / 1000);
    this.updateGizmo();
    this.invalidate();
  }

  /** 画面に出さず、クリックでも範囲でも選べないようにする。モデルの値には関わらない */
  setHidden(target: PickTarget, indices: ReadonlySet<number>): void {
    this.hidden = { ...this.hidden, [target]: indices };
    if (target === "materials") this.model.setHidden(indices);
    else if (this.chosenParts.some((part) => part.target === target)) this.updateGizmo();
    this.invalidate();
  }

  /** 隠しているものは、選択に入っていても画面上では動かさない */
  private updateGizmo(): void {
    this.gizmo.setSelection(this.chosenParts.map(({ target, indices }) => ({ target, indices: indices.filter((i) => !this.hidden[target].has(i)) })).filter((part) => part.indices.length > 0));
  }
  /** 選んでいるボーン・剛体・ジョイント。一覧に出している種類が先頭 */
  private get chosenParts(): GizmoPart[] {
    const { selection } = this;
    if (!selection || !isGizmoTarget(selection.target)) return [];
    const { target, indices, also = {} } = selection;
    return [{ target, indices }, ...gizmoTargets.flatMap((t) => (t !== target && also[t] ? [{ target: t, indices: also[t] }] : []))];
  }

  setGizmo(mode: GizmoMode, space: GizmoSpace): void {
    this.gizmo.setMode(mode, space);
    this.invalidate();
  }

  /** つかんで動かすのを、ボーンの初期位置からポーズに切り替える */
  setPosing(on: boolean): void {
    if (on === this.gizmo.posing) return;
    this.gizmo.commit();
    this.gizmo.posing = on;
    this.invalidate();
  }
  /** 変形の途中か */
  get transforming(): boolean { return this.gizmo.active !== null; }
  /** キー操作の変形（G・R・S）を始める。できなければ理由を返す */
  beginTransform(kind: TransformKind): string | null {
    const parts = this.chosenParts.filter((part) => part.indices.length > 0);
    if (parts.length > 0 && parts.every(({ target, indices }) => indices.every((i) => this.hidden[target].has(i)))) return "選んだものを隠しているため、画面上では動かせません";
    return this.gizmo.begin(kind);
  }
  /** 変形か範囲選択の途中に押されたキー。使ったら true */
  key(event: KeyboardEvent): boolean {
    if (event.key === "Escape" && !this.gizmo.active && this.pointer.cancel()) return true;
    if (event.key === "Escape" && this.gizmo.active === "handle") return this.pointer.cancel();
    return this.gizmo.key(event);
  }
  startBoxSelect(): void { this.pointer.boxNext(); }

  /** 指した所の印を出す */
  setMarks(marks: readonly { readonly number: number; readonly mark: Mark }[]): void {
    this.marks = marks;
    this.showMarked();
    this.invalidate();
  }
  /** 印を出す所（PMX座標、今の姿勢） */
  private markPoint(mark: Mark): THREE.Vector3 | null {
    const { runtime } = this;
    if (!runtime) return null;
    if (mark.kind !== "item" && mark.anchor) {
      const { vertex, offset } = mark.anchor;
      return vertex < runtime.model.vertices.count ? this.model.skinned(vertex, new THREE.Vector3())?.add(new THREE.Vector3(...offset)) ?? null : null;
    }
    const item = mark.kind === "item" ? mark : itemsOf(mark.items)[0];
    return item && runtime.model[item.target][item.index] ? itemPoint(runtime, item.target, item.index, new THREE.Vector3()) : null;
  }
  private placedMarks(): { number: number; x: number; y: number }[] {
    const { project } = this.projector();
    return this.marks.flatMap(({ number, mark }) => {
      const point = this.markPoint(mark), at = point && project(point);
      return at ? [{ number, x: at.x, y: at.y }] : [];
    });
  }

  /** 印の付いた頂点と、塗っている途中のものを光らせる */
  private showMarked(): void {
    const marked = new Set(this.marks.flatMap(({ mark }) => (mark.kind === "area" ? mark.vertices : []))), { stroke } = this;
    for (const v of stroke?.vertices ?? []) if (stroke!.erase) marked.delete(v); else marked.add(v);
    this.model.setMarked([...marked]);
  }
  private placeRing(): void {
    const { style } = this.brushRing, r = this.brushRadius, at = this.onBrush && this.runtime ? this.brushAt : null;
    style.display = at ? "block" : "none";
    if (!at) return;
    style.width = style.height = `${r * 2}px`;
    style.transform = `translate(${at.x - r}px,${at.y - r}px)`;
  }

  private brush(phase: "start" | "move" | "end" | "cancel", x: number, y: number, erase: boolean): void {
    if (phase === "start") { this.stroke = this.beginStroke(x, y, erase); if (!this.stroke.item) this.dab(x, y); }
    const { stroke } = this;
    if (!stroke) return;
    if (phase === "move") {
      // ボーンなどの上から塗り始めたら、始めた所も塗る
      if (!stroke.moved) { stroke.moved = true; if (stroke.item) this.dab(stroke.x, stroke.y); }
      this.dab(x, y);
    }
    // 消すときは、ボーンなどの上でも、円の中をすべて消す
    if (phase === "end" && !stroke.moved && stroke.item && stroke.erase) this.dab(x, y);
    if (phase === "end" || phase === "cancel") this.stroke = null;
    if (phase === "end") {
      const { first, vertices, materials, inside, passed, moved, item } = stroke, items = { bones: [...inside.bones], rigidBodies: [...inside.rigidBodies], joints: [...inside.joints] };
      this.onBrush?.({
        erase: stroke.erase, first, materials, passed: [...passed],
        ...(!moved && item && !stroke.erase ? { vertices: [], items: { bones: [], rigidBodies: [], joints: [] }, hit: item }
          : { vertices: [...vertices], items, hit: !moved && vertices.size === 0 ? this.surfacePoint(x, y) : null }),
      });
    }
    this.showMarked();
    this.invalidate();
  }
  private beginStroke(x: number, y: number, erase: boolean): Stroke {
    const runtime = this.runtime!, { project } = this.projector(), point = new THREE.Vector3(), rect = this.canvas.getBoundingClientRect();
    const place = (target: keyof MarkItems, overlay: { root: THREE.Object3D }): Placed[] => (!overlay.root.visible ? [] : runtime.model[target].flatMap((_, id) => {
      const at = this.hidden[target].has(id) ? null : project(itemPoint(runtime, target, id, point));
      return at ? [{ id, x: at.x, y: at.y }] : [];
    }));
    const { vertices: surface, materials } = this.visibleVertices(), hit = this.pick(x + rect.left, y + rect.top);
    return {
      erase, surface, materials, x, y, moved: false, vertices: new Set(), passed: new Set(),
      first: surface.filter((v) => nearSegment(v, { x, y }, { x, y }, this.brushRadius)).map((v) => v.id),
      items: { bones: place("bones", this.bones), rigidBodies: place("rigidBodies", this.bodies), joints: place("joints", this.joints) },
      inside: { bones: new Set(), rigidBodies: new Set(), joints: new Set() },
      marks: this.placedMarks().map(({ number, ...at }) => ({ id: number, ...at })),
      item: hit && hit.target !== "materials" ? { kind: "item", target: hit.target, index: hit.index } : null,
    };
  }
  private dab(x: number, y: number): void {
    const { stroke } = this;
    if (!stroke) return;
    this.dabInto(stroke, x, y);
    this.showMarked();
  }
  /** 前の位置からここまで、円が通った所を塗る */
  private dabInto(stroke: Stroke, x: number, y: number): void {
    const from = { x: stroke.x, y: stroke.y }, to = { x, y }, add = (list: readonly Placed[], into: Set<number>) => { for (const p of list) if (nearSegment(p, from, to, this.brushRadius)) into.add(p.id); };
    add(stroke.surface, stroke.vertices);
    add(stroke.marks, stroke.passed);
    for (const target of ["bones", "rigidBodies", "joints"] as const) add(stroke.items[target], stroke.inside[target]);
    stroke.x = x;
    stroke.y = y;
  }
  /** 円に頂点が入らないほど大きな面では、カーソルの下の1点を指す */
  private surfacePoint(x: number, y: number): Mark | null {
    const { data } = this.readSurface(Math.floor(x), Math.floor(y), 1, 1, 1, 1);
    if (!data[0]) return null;
    const materials = [data[0] - 1], anchor = this.anchorAt(x, y, data[1], materials);
    return anchor && { kind: "point", materials, vertices: [anchor.vertex], anchor, items: { bones: [], rigidBodies: [], joints: [] } };
  }
  /** 画面に見えている頂点と、その位置。ほかの面に隠れたものは除く */
  private visibleVertices(): { vertices: Placed[]; materials: number[] } {
    const { width, height } = this, scale = Math.min(1, 1024 / Math.max(width, height)), w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
    const { data } = this.readSurface(0, 0, width, height, w, h), seen = new Set<number>();
    for (let i = 0; i < data.length; i += 4) if (data[i]) seen.add(data[i] - 1);
    const materials = [...seen].sort((a, b) => a - b);
    const { project } = this.projector(), view = this.orbit.camera.matrixWorldInverse.elements, point = new THREE.Vector3(), slack = this.extent.size * 0.004;
    const vertices = verticesOfMaterials(this.runtime!.model, materials).flatMap((id): Placed[] => {
      const at = this.model.skinned(id, point) && project(point);
      if (!at) return [];
      // 読んだ画像は下の行から並ぶ
      const px = Math.floor(at.x * scale), py = h - 1 - Math.floor(at.y * scale);
      if (px < 0 || py < 0 || px >= w || py >= h) return [];
      const depth = -(view[2] * point.x + view[6] * point.y - view[10] * point.z + view[14]);
      // 傾いた面の縁は1画素で奥行きが大きく変わるので、まわりの画素のどれかに見えていればよい
      for (let y = Math.max(0, py - 1); y <= Math.min(h - 1, py + 1); y++) {
        for (let x = Math.max(0, px - 1); x <= Math.min(w - 1, px + 1); x++) if (data[(y * w + x) * 4] && depth <= data[(y * w + x) * 4 + 1] + slack) return [{ id, x: at.x, y: at.y }];
      }
      return [];
    });
    return { vertices, materials };
  }
  /** 画面の位置と奥行きから、面の上の点にいちばん近い頂点を探す */
  private anchorAt(x: number, y: number, depth: number, materials: readonly number[]): { vertex: number; offset: Vec3 } | null {
    const { origin, direction } = this.projector().ray(x, y), view = this.orbit.camera.matrixWorldInverse.elements;
    const start = -(view[2] * origin.x + view[6] * origin.y - view[10] * origin.z + view[14]), step = -(view[2] * direction.x + view[6] * direction.y - view[10] * direction.z);
    const hit = origin.addScaledVector(direction, (depth - start) / step), point = new THREE.Vector3();
    let vertex = -1, nearest = Infinity;
    for (const v of verticesOfMaterials(this.runtime!.model, materials)) {
      const d = this.model.skinned(v, point)?.distanceToSquared(hit) ?? Infinity;
      if (d < nearest) { nearest = d; vertex = v; }
    }
    return vertex < 0 ? null : { vertex, offset: hit.sub(this.model.skinned(vertex, point)!).toArray() };
  }

  get look(): Look {
    const { target, yaw, pitch } = this.orbit.orbitNow, { position } = this.orbit.camera;
    return { position: [position.x, position.y, -position.z], target: [target.x, target.y, -target.z], yaw, pitch };
  }
  /** 画面に見えている材質と、それぞれがモデルの写っている所に占める割合。多い順 */
  visibleMaterials(): { index: number; share: number }[] {
    if (!this.runtime || this.lost || !this.width || !this.height) return [];
    const scale = Math.min(1, 256 / Math.max(this.width, this.height)), counts = new Map<number, number>();
    const { data } = this.readSurface(0, 0, this.width, this.height, Math.max(1, Math.round(this.width * scale)), Math.max(1, Math.round(this.height * scale)));
    let total = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i]) { total++; counts.set(data[i] - 1, (counts.get(data[i] - 1) ?? 0) + 1); }
    return [...counts].map(([index, count]) => ({ index, share: count / total })).sort((a, b) => b.share - a.share);
  }

  /** background: 背景の色。null なら配色のまま */
  setTheme(theme: ThemeName, background: Rgb | null = null): void {
    this.theme = sceneTheme(theme, background);
    this.backdrop.setTheme(this.theme);
    this.badges.setTheme(this.theme);
    this.model.setTheme(this.theme);
    this.invalidate();
  }

  setView(view: ViewName, animate = true): void {
    this.orbit.setView(view, animate);
    this.invalidate();
  }

  get viewState(): ViewState { return this.orbit.state; }
  setOrthographic(on: boolean): void { this.orbit.setOrthographic(on); }
  /** 視点を角度（ラジアン）で回す */
  turnView(yaw: number, pitch: number): void { this.orbit.turn(yaw, pitch); this.invalidate(); }
  /** 画面上でのドラッグの量（px）で回す */
  dragView(dx: number, dy: number): void { this.orbit.orbit(dx, dy, this.height || 1); this.invalidate(); }
  zoomView(factor: number): void { this.orbit.zoom(factor, 0, 0, this.height || 1); this.invalidate(); }

  /** 選択中のもの、なければモデル全体が収まるように寄る */
  frameSelection(animate = true): void {
    this.orbit.frame(this.selectionBounds(), animate);
    this.invalidate();
  }
  frameAll(animate = true): void {
    // 並べ方が変わった直後でも、今の広さに合わせる
    this.resize();
    this.beside?.resize();
    this.orbit.frame(this.pairBounds(), animate);
    this.invalidate();
  }

  invalidate(): void {
    if (this.request || this.lost || this.disposed) return;
    this.request = requestAnimationFrame((time) => this.tick(time));
  }

  /** 画面上の位置にあるものを調べる。補助表示はメッシュより優先する。only に種類を入れると、ほかは通り抜ける */
  pick(clientX: number, clientY: number, only: readonly PickTarget[] = []): PickResult | null {
    const { runtime } = this;
    if (!runtime || this.lost || !this.width) return null;
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const ray = this.ray(x, y);
    const wanted = (target: PickTarget) => only.length === 0 || only.includes(target);
    // 小さいものほど優先する
    const small = [
      wanted("bones") && this.bones.root.visible ? this.bones.pick(runtime, ray, this.hidden.bones) : null,
      wanted("joints") && this.joints.root.visible ? this.joints.pick(runtime, ray, this.hidden.joints) : null,
    ].filter((hit) => hit !== null).sort((a, b) => a.distance - b.distance)[0];
    if (small) return { target: small.target, index: small.index };
    const body = wanted("rigidBodies") && this.bodies.root.visible ? this.bodies.pick(runtime, ray, this.hidden.rigidBodies) : null;
    return body ?? (wanted("materials") ? this.pickMaterial(x, y) : null);
  }

  /** 画面上の位置に見えている材質の番号。手前の補助表示は通り抜ける。なければ null */
  pickSurface(clientX: number, clientY: number): number | null {
    if (!this.runtime || this.lost || !this.width) return null;
    const rect = this.canvas.getBoundingClientRect();
    return this.pickMaterial(clientX - rect.left, clientY - rect.top)?.index ?? null;
  }

  /** 押したときに選ぶもの。ポーズを付けているあいだは、体の上を押しても、そこを動かすボーンを選ぶ */
  pickToSelect(clientX: number, clientY: number, only: readonly PickTarget[] = []): PickResult | null {
    const { runtime } = this;
    if (!this.gizmo.posing || !runtime || this.lost || !this.width) return this.pick(clientX, clientY, only);
    const rect = this.canvas.getBoundingClientRect(), x = clientX - rect.left, y = clientY - rect.top;
    const near = this.bones.pick(runtime, this.ray(x, y), this.hidden.bones);
    if (near) return { target: "bones", index: near.index };
    const { data } = this.readSurface(Math.floor(x), Math.floor(y), 1, 1, 1, 1), anchor = data[0] ? this.anchorAt(x, y, data[1], [data[0] - 1]) : null;
    const [heaviest] = anchor ? weightsOf(runtime.model.vertices, anchor.vertex).sort((a, b) => b[1] - a[1]) : [];
    return heaviest ? { target: "bones", index: heaviest[0] } : null;
  }

  /** 画面上の枠に入っているもの。ボーン・剛体・ジョイントは中心で、材質は見えている部分で判定する */
  pickBox(area: BoxArea, target: PickTarget): number[] {
    const { runtime } = this;
    if (!runtime || this.lost || !this.width) return [];
    if (target === "materials") return this.pickMaterials(area);
    const { project } = this.projector(), point = new THREE.Vector3();
    return runtime.model[target].flatMap((_, i) => {
      if (this.hidden[target].has(i)) return [];
      const p = project(itemPoint(runtime, target, i, point));
      return p && p.x >= area.x && p.x <= area.x + area.width && p.y >= area.y && p.y <= area.y + area.height ? [i] : [];
    });
  }

  async screenshot(options: ScreenshotOptions = {}): Promise<Blob> {
    if (this.lost || this.disposed) throw new Error("画面の描画が止まっているため、画像を作れません");
    const limit = Math.min(8192, this.renderer.capabilities.maxTextureSize);
    const clamp = (value: number | undefined, fallback: number) => Math.max(1, Math.min(limit, Math.round(value || fallback || 1024)));
    const width = clamp(options.width, this.width);
    const height = clamp(options.height, this.height);
    const view = options.view ?? null;
    if (view !== null && !isViewName(view)) throw new Error(`不明な視点: ${view}`);
    const camera = this.orbit.snapshot(width / height, view, view ? (options.frame ? toThree(new THREE.Box3(new THREE.Vector3(...options.frame.min), new THREE.Vector3(...options.frame.max))) : options.paired ? this.pairBounds() : this.modelBounds()) : new THREE.Box3());
    const transparent = options.background === "transparent";
    const overlays = options.overlays ?? false;

    const target = new THREE.WebGLRenderTarget(width, height, { samples: 4 });
    const { sky, grid } = this.backdrop;
    const before = [sky.visible, grid.visible];
    const parts = [this.gizmo.root, this.gizmo.guides], shown = parts.map((p) => p.visible);
    sky.visible = !transparent;
    grid.visible &&= overlays;
    let pixels: Uint8Array;
    try {
      this.sync(performance.now() / 1000);
      for (const part of parts) part.visible = false;
      this.setTargetSize(width, height, Math.max(1, height / 1000));
      if (options.lighting) this.applyLighting(options.lighting);
      const paint = () => {
        this.renderShadows(options.shadows, options.lighting, overlays ? undefined : options.shadingModel);
        this.renderer.setRenderTarget(target);
        this.draw(camera, overlays);
      };
      const lines = overlays || options.wireframe === true || options.shading === "wireframe";
      const plain = () => this.model.withoutHighlight(() => this.model.withLines(lines, paint));
      const draw = options.marks || options.paint ? plain : () => this.model.withoutMarks(plain);
      this.model.aside(options, () => { if (overlays) draw(); else this.model.withMaterials(options.shadingModel, draw, options.shading); });
      pixels = new Uint8Array(width * height * 4);
      this.renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
    } finally {
      this.renderer.setRenderTarget(null);
      target.dispose();
      [sky.visible, grid.visible] = before;
      parts.forEach((part, i) => { part.visible = shown[i]; });
      this.applyLighting();
      this.applySize();
    }
    const image = new ImageData(width, height);
    for (let y = 0; y < height; y++) image.data.set(pixels.subarray((height - 1 - y) * width * 4, (height - y) * width * 4), y * width * 4);
    if (transparent) unpremultiply(image.data);
    else for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d")!;
    context.putImageData(image, 0, 0);
    // 画面と同じ視点と縦横の比で撮るときだけ、位置が合う
    if (options.marks && !view) for (const { number, x, y } of this.placedMarks()) drawBadge(context, number, x * width / this.width, y * height / this.height, Math.max(1, height / 700), this.theme);
    return canvas.convertToBlob({ type: "image/png" });
  }

  dispose(): void {
    if (this.disposed) return;
    this.pairWith(null);
    this.disposed = true;
    cancelAnimationFrame(this.request);
    for (const cleanup of this.cleanups) cleanup();
    this.gizmo.dispose();
    for (const part of [this.model, this.bones, this.bodies, this.joints, this.backdrop, this.pickTarget]) part.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
    this.boxFrame.remove();
    this.badges.root.remove();
    this.lightHandles.root.remove();
    this.brushRing.remove();
  }

  private tick(time: number): void {
    this.request = 0;
    if (this.lost || this.disposed) return;
    // モデルがないあいだは、案内が3Dビューをすべて覆っているので、描かない
    if (!this.runtime || !this.prepare(this.shadingModel)) return;
    // 止まっていた後の最初のフレームでは時間を進めない
    const delta = this.lastFrame ? Math.min(0.1, Math.max(0, (time - this.lastFrame) / 1000)) : 0;
    this.lastFrame = time;
    let more = this.onFrame?.(delta) ?? false;
    if (this.disposed) return;
    if (this.spin !== null) {
      this.spin = (this.spin + delta * 30) % 360;
      this.applyLighting();
      more = true;
    }
    if (this.width && this.height) {
      if (!this.framed && this.runtime) {
        this.framed = true;
        this.model.sync(performance.now() / 1000);
        this.orbit.frame(this.pairBounds(), false);
      }
      if (this.orbit.key !== this.viewKey) { this.viewKey = this.orbit.key; this.beside?.follow(this); }
      more = this.orbit.update(delta) || more;
      more = this.sync(performance.now() / 1000) || more;
      this.reportAxes();
      this.renderShadows();
      this.renderer.setRenderTarget(null);
      this.draw(this.orbit.camera, true);
      this.badges.place(this.placedMarks());
      this.placeRing();
      this.placeLights();
    }
    if (more) this.invalidate();
    if (!this.request) this.lastFrame = 0;
  }

  private reportAxes(): void {
    const { right, up, back } = this.projector(), key = `${this.orbit.camera.quaternion.toArray()}`;
    if (key === this.axesKey) return;
    this.axesKey = key;
    this.onLook?.(this.look);
    this.onAxes?.([[right.x, up.x, back.x], [right.y, up.y, back.y], [right.z, up.z, back.z]]);
  }

  private sync(now: number): boolean {
    const more = this.model.sync(now);
    this.gizmo.sync(this.runtime);
    if (this.runtime) {
      for (const [target, overlay] of [["bones", this.bones], ["rigidBodies", this.bodies], ["joints", this.joints]] as const) {
        if (!overlay.root.visible) continue;
        overlay.sync(this.runtime, this.marked[target], this.hidden[target], this.gizmo.previews?.[target] ?? null, this.theme);
      }
    }
    this.overlayRoot.visible = this.runtime !== null;
    return more;
  }

  private draw(camera: ViewCamera, overlays: boolean): void {
    this.renderer.setClearColor(0, 0);
    this.renderer.clear();
    this.renderModel(this.scene, camera);
    if (!overlays) return;
    this.renderer.clearDepth();
    this.renderer.render(this.overlayScene, camera);
  }

  private resize(): void {
    // UIの拡大率も掛かるので、ふつうの画面では画素を落とさない
    const ratio = Math.min(4, window.devicePixelRatio || 1);
    const { clientWidth: width, clientHeight: height } = this.container;
    if (width === this.width && height === this.height && ratio === this.renderer.getPixelRatio()) return;
    this.width = width;
    this.height = height;
    if (!width || !height) return;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(width, height, false);
    this.orbit.setAspect(width / height);
    this.applySize();
    // 大きさを変えるとキャンバスが消えるので、次のフレームを待たずに描く
    cancelAnimationFrame(this.request);
    this.request = 0;
    if (this.runtime) this.tick(performance.now());
    else this.invalidate();
  }

  private applySize(): void {
    const ratio = this.renderer.getPixelRatio();
    this.setTargetSize(this.width * ratio, this.height * ratio, ratio);
  }

  /** 描く奥行きの範囲。null なら、モデルに合わせて自動で決める */
  setClipRange(range: ClipRange | null): void {
    this.clip = range;
    this.invalidate();
  }
  /** 今のカメラでの、深度の範囲と細かさ */
  get depth(): DepthInfo {
    const { camera } = this.orbit, range = this.modelRange(camera), steps = 2 ** this.depthBits, { distance } = this.orbit;
    const step = this.orbit.orthographic ? (range.far - range.near) / steps : distance * distance * (range.far - range.near) / (range.near * range.far * steps);
    return { near: range.near, far: range.far, bits: this.depthBits, step };
  }

  private modelRange(camera: ViewCamera): ClipRange {
    // 視点の座標系のz。モデルはZを反転して置いている
    const m = camera.matrixWorldInverse.elements, reach = this.runtime && this.extent.range(this.runtime.skinMatrices, -m[2], -m[6], m[10], -m[14]);
    return clipRange(camera, reach, this.extent.size, this.clip);
  }
  /** メッシュを描くあいだだけ、深度の範囲をモデルに合わせる */
  private renderModel(scene: THREE.Scene, camera: ViewCamera): void {
    const { near, far } = camera, range = this.modelRange(camera);
    const use = (n: number, f: number) => { camera.near = n; camera.far = f; camera.updateProjectionMatrix(); };
    use(range.near, range.far);
    this.renderer.render(scene, camera);
    use(near, far);
  }
  private measure(model: PmxModel | null): void {
    this.extent.update(model);
    this.orbit.size = this.extent.size;
    this.backdrop.setSize(this.extent.size);
    this.applyLighting();
  }

  private setTargetSize(width: number, height: number, ratio: number): void {
    this.model.setTarget(width, height);
    this.overlayResolution.value.set(width, height);
    this.bones.setPixelRatio(ratio);
    this.joints.setPixelRatio(ratio);
  }

  private ray(x: number, y: number): PickRay {
    const projector = this.projector(), cursor = new THREE.Vector2(x, y);
    return { ...projector.ray(x, y), toScreen: (point) => projector.project(point)?.sub(cursor) ?? null };
  }

  /** 画面の座標とPMX座標の対応。投影や大きさが変わっても、呼んだ時点の値を使う */
  private projector(): Projector {
    const clip = new THREE.Vector4(), matrix = new THREE.Matrix4();
    const column = (i: number) => new THREE.Vector3().setFromMatrixColumn(this.orbit.camera.matrixWorld, i).multiply(flip);
    return {
      ray: (x, y) => {
        const { camera } = this.orbit, at = (z: number) => new THREE.Vector3(x / this.width * 2 - 1, 1 - y / this.height * 2, z).unproject(camera);
        const origin = at(-1), direction = at(1).sub(origin).normalize();
        return { origin: origin.multiply(flip), direction: direction.multiply(flip) };
      },
      project: (point) => {
        const { camera } = this.orbit;
        matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        clip.set(point.x, point.y, -point.z, 1).applyMatrix4(matrix);
        if (!(clip.w > 0.001)) return null;
        return new THREE.Vector2((clip.x / clip.w * 0.5 + 0.5) * this.width, (0.5 - clip.y / clip.w * 0.5) * this.height);
      },
      get right() { return column(0); },
      get up() { return column(1); },
      get back() { return column(2); },
    };
  }

  private pickMaterial(x: number, y: number): PickResult | null {
    const { data } = this.readSurface(Math.floor(x), Math.floor(y), 1, 1, 1, 1);
    return data[0] ? { target: "materials", index: data[0] - 1 } : null;
  }
  private pickMaterials(area: BoxArea): number[] {
    const scale = Math.min(1, 512 / Math.max(area.width, area.height, 1));
    const { data } = this.readSurface(area.x, area.y, Math.max(1, area.width), Math.max(1, area.height), Math.max(1, Math.round(area.width * scale)), Math.max(1, Math.round(area.height * scale)));
    const found = new Set<number>();
    for (let i = 0; i < data.length; i += 4) if (data[i]) found.add(data[i] - 1);
    return [...found].sort((a, b) => a - b);
  }
  /** 画面の一部を columns×rows の点で調べる。1点ごとに4つの数で、初めが材質の番号+1（何もなければ0）、次がカメラからの奥行き。下の行から並ぶ */
  private readSurface(x: number, y: number, width: number, height: number, columns: number, rows: number): { data: Float32Array } {
    this.model.sync(performance.now() / 1000);
    const camera = this.orbit.camera.clone(), data = new Float32Array(columns * rows * 4);
    camera.setViewOffset(this.width, this.height, x, y, width, height);
    this.pickTarget.setSize(columns, rows);
    this.renderer.setRenderTarget(this.pickTarget);
    this.renderer.setClearColor(0, 0);
    this.renderer.clear();
    this.renderModel(this.pickScene, camera);
    this.renderer.readRenderTargetPixels(this.pickTarget, 0, 0, columns, rows, data);
    this.renderer.setRenderTarget(null);
    return { data };
  }

  /** 今の姿勢での、見えている面の範囲（PMX座標）。bones を渡せば、おもにそのボーンに付いた頂点だけ。なければ null */
  extentOf(bones: ReadonlySet<number> | null, vertices?: readonly number[]): Region | null {
    const box = vertices ? this.model.boundsOfVertices(vertices, new THREE.Box3()) : this.model.bounds(null, new THREE.Box3(), bones);
    return box.isEmpty() ? null : { min: box.min.toArray(), max: box.max.toArray() };
  }
  private modelBounds(): THREE.Box3 {
    return toThree(this.model.bounds(null, new THREE.Box3()));
  }

  private pairBounds(): THREE.Box3 {
    const box = this.modelBounds();
    if (this.beside) { this.beside.model.sync(performance.now() / 1000); box.union(this.beside.modelBounds()); }
    return box;
  }

  private selectionBounds(): THREE.Box3 {
    const { runtime, selection } = this;
    const box = new THREE.Box3();
    if (!runtime) return box;
    if (!selection?.indices.length) return this.modelBounds();
    if (selection.target === "materials") this.model.bounds(selection.indices, box);
    else for (const { target, indices } of this.chosenParts) {
      const point = new THREE.Vector3();
      const matrix = new THREE.Matrix4();
      for (const i of indices) {
        if (target === "bones" && runtime.model.bones[i]) box.expandByPoint(boneHead(runtime, i, null, point));
        if (target === "joints" && runtime.model.joints[i]) box.expandByPoint(point.setFromMatrixPosition(jointMatrix(runtime, i, matrix)));
        if (target === "rigidBodies" && runtime.model.rigidBodies[i]) {
          const { shape, size } = runtime.shaped.rigidBodies[i];
          const radius = shape === 0 ? size[0] : shape === 2 ? size[0] + size[1] / 2 : Math.hypot(...size);
          point.setFromMatrixPosition(bodyMatrix(runtime, i, matrix));
          box.union(new THREE.Box3().setFromCenterAndSize(point, new THREE.Vector3(1, 1, 1).multiplyScalar(radius * 2)));
        }
      }
    }
    if (box.isEmpty()) return this.modelBounds();
    // 点だけの選択で寄りすぎないよう、周りも入れる
    return toThree(box.expandByScalar(this.extent.size * (selection.target === "materials" ? 0.01 : 0.16)));
  }
}

const flip = new THREE.Vector3(1, 1, -1);

const itemsOf = (items: MarkItems) =>
  (Object.keys(items) as (keyof typeof items)[]).flatMap((target) => items[target].map((index) => ({ target, index })));

/** ボーンは根元、剛体とジョイントは中心 */
function itemPoint(runtime: RuntimeView, target: "bones" | "rigidBodies" | "joints", index: number, out: THREE.Vector3): THREE.Vector3 {
  if (target === "bones") return boneHead(runtime, index, null, out);
  const matrix = new THREE.Matrix4();
  return out.setFromMatrixPosition(target === "rigidBodies" ? bodyMatrix(runtime, index, matrix) : jointMatrix(runtime, index, matrix));
}

function toThree(box: THREE.Box3): THREE.Box3 {
  if (!box.isEmpty()) [box.min.z, box.max.z] = [-box.max.z, -box.min.z];
  return box;
}

const gizmoTargets = ["bones", "rigidBodies", "joints"] as const;
const isGizmoTarget = (target: Collection): target is GizmoTarget => (gizmoTargets as readonly Collection[]).includes(target);

function unpremultiply(data: Uint8ClampedArray): void {
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a > 0 && a < 255) for (let c = 0; c < 3; c++) data[i + c] = data[i + c] * 255 / a;
  }
}
