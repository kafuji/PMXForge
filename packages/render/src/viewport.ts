import * as THREE from "three";
import type { Collection, PmxModel } from "@pmxforge/core";
import { Backdrop } from "./backdrop.ts";
import { OrbitCamera, clipRange, isViewName } from "./camera.ts";
import type { ViewCamera } from "./camera.ts";
import { Extent } from "./extent.ts";
import { Gizmo } from "./gizmo.ts";
import { ModelView } from "./model-view.ts";
import { BodyOverlay, BoneOverlay, JointOverlay, boneHead, bodyMatrix, jointMatrix } from "./overlays.ts";
import type { Marked, PickRay } from "./overlays.ts";
import { attachPointer } from "./pointer.ts";
import type { BoxArea, PointerControl } from "./pointer.ts";
import { themes } from "./theme.ts";
import type { ThemeName } from "./theme.ts";
import type { Projector } from "./transform.ts";
import type {
  ClipRange, DepthInfo, GizmoChange, GizmoMode, GizmoSpace, GizmoTarget, Overlay, PickResult, PickTarget, RuntimeView, ScreenshotOptions, Shading, TextureSource, TransformKind,
  ViewAxes, ViewName, ViewState,
} from "./types.ts";

// MMDと同じく、色はsRGBの値のまま計算して出力する
THREE.ColorManagement.enabled = false;

const nothing: Marked = { selected: new Set(), mirrored: new Set() };
const none: ReadonlySet<number> = new Set();
const nothingHidden = { materials: none, bones: none, rigidBodies: none, joints: none };

export class Viewport {
  onPick: ((hit: PickResult | null, event: PointerEvent) => void) | null = null;
  onGizmo: ((change: GizmoChange) => void) | null = null;
  /** 範囲選択の枠を離したとき。中身は pickBox で調べる */
  onBox: ((area: BoxArea, event: PointerEvent) => void) | null = null;
  /** 右クリック */
  onMenu: ((event: PointerEvent) => void) | null = null;
  /** 変形中の値の表示。終わると null */
  onTransform: ((text: string | null) => void) | null = null;
  onViewState: ((state: ViewState) => void) | null = null;
  /** 視点の向きが変わるたびに、X・Y・Z軸が画面でどちらを向くかを渡す */
  onAxes: ((axes: ViewAxes) => void) | null = null;
  onFrame: ((deltaSeconds: number) => boolean) | null = null;
  readonly canvas: HTMLCanvasElement;

  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  /** モデルの上に重ねる補助表示。深度を消してから描く */
  private readonly overlayScene = new THREE.Scene();
  private readonly overlayRoot = new THREE.Group();
  private readonly pickScene = new THREE.Scene();
  private readonly pickTarget = new THREE.WebGLRenderTarget(1, 1, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  private readonly orbit = new OrbitCamera();
  private readonly backdrop = new Backdrop();
  private readonly model: ModelView;
  private readonly bones: BoneOverlay;
  private readonly bodies: BodyOverlay;
  private readonly joints: JointOverlay;
  private readonly gizmo: Gizmo;
  private readonly pointer: PointerControl;
  private readonly boxFrame = document.createElement("div");
  private readonly overlayResolution = { value: new THREE.Vector2(1, 1) };

  private runtime: RuntimeView | null = null;
  private selection: { target: Collection; indices: readonly number[] } | null = null;
  private marked = nothing;
  private hidden: Readonly<Record<PickTarget, ReadonlySet<number>>> = nothingHidden;
  private theme = themes.dark;
  private request = 0;
  private lastFrame = 0;
  private lost = false;
  private disposed = false;
  private framed = false;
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
    container.append(this.canvas, this.boxFrame);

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
      click: (event) => { if (this.onPick) this.onPick(this.pick(event.clientX, event.clientY), event); },
      menu: (event) => this.onMenu?.(event),
      box: (area, done, event) => {
        const { style } = this.boxFrame;
        style.display = area && !done ? "block" : "none";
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
    this.resize();
  }

  /** モデルはすぐに表示される。戻り値はテクスチャがすべて届いたときに解決する。 */
  setModel(runtime: RuntimeView | null, textures: TextureSource | null): Promise<void> {
    this.runtime = runtime;
    this.hidden = nothingHidden;
    this.setSelection(null);
    const loaded = this.model.setRuntime(runtime, textures);
    this.measure(runtime?.model ?? null);
    this.framed = false;
    this.invalidate();
    return loaded;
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

  /** mirrored は、ミラー編集で一緒に変わる要素。選択にも入っていれば、ギズモでは動かさず従わせる */
  setSelection(selection: { target: Collection; indices: readonly number[] } | null, mirrored: readonly number[] = []): void {
    this.selection = selection;
    this.marked = { selected: new Set(selection?.indices ?? []), mirrored: new Set(mirrored) };
    this.gizmo.followers = this.marked.mirrored;
    this.model.setSelection(selection?.target === "materials" ? selection.indices : null, performance.now() / 1000);
    this.updateGizmo();
    this.invalidate();
  }

  /** 画面に出さず、クリックでも範囲でも選べないようにする。モデルの値には関わらない */
  setHidden(target: PickTarget, indices: ReadonlySet<number>): void {
    this.hidden = { ...this.hidden, [target]: indices };
    if (target === "materials") this.model.setHidden(indices);
    else if (target === this.selection?.target) this.updateGizmo();
    this.invalidate();
  }

  /** 隠しているものは、選択に入っていても画面上では動かさない */
  private updateGizmo(): void {
    const { selection } = this, target = selection?.target;
    this.gizmo.setSelection(selection && target && isGizmoTarget(target) ? { target, indices: selection.indices.filter((i) => !this.hidden[target].has(i)) } : null);
  }

  setGizmo(mode: GizmoMode, space: GizmoSpace): void {
    this.gizmo.setMode(mode, space);
    this.invalidate();
  }

  /** 変形の途中か */
  get transforming(): boolean { return this.gizmo.active !== null; }
  /** キー操作の変形（G・R・S）を始める。できなければ理由を返す */
  beginTransform(kind: TransformKind): string | null {
    const { selection } = this, target = selection?.target;
    if (selection?.indices.length && target && isGizmoTarget(target) && selection.indices.every((i) => this.hidden[target].has(i))) return "選んだものを隠しているため、画面上では動かせません";
    return this.gizmo.begin(kind);
  }
  /** 変形か範囲選択の途中に押されたキー。使ったら true */
  key(event: KeyboardEvent): boolean {
    if (event.key === "Escape" && !this.gizmo.active && this.pointer.cancel()) return true;
    if (event.key === "Escape" && this.gizmo.active === "handle") return this.pointer.cancel();
    return this.gizmo.key(event);
  }
  startBoxSelect(): void { this.pointer.boxNext(); }

  setTheme(theme: ThemeName): void {
    this.theme = themes[theme];
    this.backdrop.setTheme(this.theme);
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
    this.orbit.frame(this.modelBounds(), animate);
    this.invalidate();
  }

  invalidate(): void {
    if (this.request || this.lost || this.disposed) return;
    this.request = requestAnimationFrame((time) => this.tick(time));
  }

  /** 画面上の位置にあるものを調べる。補助表示はメッシュより優先する */
  pick(clientX: number, clientY: number): PickResult | null {
    const { runtime } = this;
    if (!runtime || this.lost || !this.width) return null;
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const ray = this.ray(x, y);
    // 小さいものほど優先する
    const small = [
      this.bones.root.visible ? this.bones.pick(runtime, ray, this.hidden.bones) : null,
      this.joints.root.visible ? this.joints.pick(runtime, ray, this.hidden.joints) : null,
    ].filter((hit) => hit !== null).sort((a, b) => a.distance - b.distance)[0];
    if (small) return { target: small.target, index: small.index };
    const body = this.bodies.root.visible ? this.bodies.pick(runtime, ray, this.hidden.rigidBodies) : null;
    return body ?? this.pickMaterial(x, y);
  }

  /** 画面上の枠に入っているもの。ボーン・剛体・ジョイントは中心で、材質は見えている部分で判定する */
  pickBox(area: BoxArea, target: PickTarget): number[] {
    const { runtime } = this;
    if (!runtime || this.lost || !this.width) return [];
    if (target === "materials") return this.pickMaterials(area);
    const { project } = this.projector(), point = new THREE.Vector3(), matrix = new THREE.Matrix4();
    return runtime.model[target].flatMap((_, i) => {
      if (this.hidden[target].has(i)) return [];
      if (target === "bones") boneHead(runtime, i, null, point);
      else point.setFromMatrixPosition(target === "rigidBodies" ? bodyMatrix(runtime, i, matrix) : jointMatrix(runtime, i, matrix));
      const p = project(point);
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
    const camera = this.orbit.snapshot(width / height, view, view ? this.modelBounds() : new THREE.Box3());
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
      this.renderer.setRenderTarget(target);
      const draw = () => this.model.withoutHighlight(() => this.model.withLines(overlays, () => this.draw(camera, overlays)));
      if (overlays) draw(); else this.model.withMaterials(draw);
      pixels = new Uint8Array(width * height * 4);
      this.renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
    } finally {
      this.renderer.setRenderTarget(null);
      target.dispose();
      [sky.visible, grid.visible] = before;
      parts.forEach((part, i) => { part.visible = shown[i]; });
      this.applySize();
    }
    const image = new ImageData(width, height);
    for (let y = 0; y < height; y++) image.data.set(pixels.subarray((height - 1 - y) * width * 4, (height - y) * width * 4), y * width * 4);
    if (transparent) unpremultiply(image.data);
    else for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext("2d")!.putImageData(image, 0, 0);
    return canvas.convertToBlob({ type: "image/png" });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.request);
    for (const cleanup of this.cleanups) cleanup();
    this.gizmo.dispose();
    for (const part of [this.model, this.bones, this.bodies, this.joints, this.backdrop, this.pickTarget]) part.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
    this.boxFrame.remove();
  }

  private tick(time: number): void {
    this.request = 0;
    if (this.lost || this.disposed) return;
    // 止まっていた後の最初のフレームでは時間を進めない
    const delta = this.lastFrame ? Math.min(0.1, Math.max(0, (time - this.lastFrame) / 1000)) : 0;
    this.lastFrame = time;
    let more = this.onFrame?.(delta) ?? false;
    if (this.disposed) return;
    if (this.width && this.height) {
      if (!this.framed && this.runtime) {
        this.framed = true;
        this.model.sync(performance.now() / 1000);
        this.orbit.frame(this.modelBounds(), false);
      }
      more = this.orbit.update(delta) || more;
      more = this.sync(performance.now() / 1000) || more;
      this.reportAxes();
      this.renderer.setRenderTarget(null);
      this.draw(this.orbit.camera, true);
    }
    if (more) this.invalidate();
    if (!this.request) this.lastFrame = 0;
  }

  private reportAxes(): void {
    const { right, up, back } = this.projector(), key = `${this.orbit.camera.quaternion.toArray()}`;
    if (key === this.axesKey) return;
    this.axesKey = key;
    this.onAxes?.([[right.x, up.x, back.x], [right.y, up.y, back.y], [right.z, up.z, back.z]]);
  }

  private sync(now: number): boolean {
    const more = this.model.sync(now);
    this.gizmo.sync(this.runtime);
    if (this.runtime) {
      for (const [target, overlay] of [["bones", this.bones], ["rigidBodies", this.bodies], ["joints", this.joints]] as const) {
        if (!overlay.root.visible) continue;
        const active = this.selection?.target === target;
        overlay.sync(this.runtime, active ? this.marked : nothing, this.hidden[target], active ? this.gizmo.previews : null, this.theme);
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
    const [index] = this.readMaterials(Math.floor(x), Math.floor(y), 1, 1, this.pickTarget);
    return index === undefined ? null : { target: "materials", index };
  }
  private pickMaterials(area: BoxArea): number[] {
    const scale = Math.min(1, 512 / Math.max(area.width, area.height, 1));
    const target = new THREE.WebGLRenderTarget(Math.max(1, Math.round(area.width * scale)), Math.max(1, Math.round(area.height * scale)),
      { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    try { return this.readMaterials(area.x, area.y, Math.max(1, area.width), Math.max(1, area.height), target); } finally { target.dispose(); }
  }
  /** 材質番号を色として描いて読む */
  private readMaterials(x: number, y: number, width: number, height: number, target: THREE.WebGLRenderTarget): number[] {
    this.model.sync(performance.now() / 1000);
    const camera = this.orbit.camera.clone();
    camera.setViewOffset(this.width, this.height, x, y, width, height);
    const pixels = new Uint8Array(target.width * target.height * 4);
    this.renderer.setRenderTarget(target);
    this.renderer.setClearColor(0, 0);
    this.renderer.clear();
    this.renderModel(this.pickScene, camera);
    this.renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, pixels);
    this.renderer.setRenderTarget(null);
    const found = new Set<number>();
    for (let i = 0; i < pixels.length; i += 4) {
      const id = pixels[i] + pixels[i + 1] * 256 + pixels[i + 2] * 65536;
      if (id) found.add(id - 1);
    }
    return [...found].sort((a, b) => a - b);
  }

  private modelBounds(): THREE.Box3 {
    return toThree(this.model.bounds(null, new THREE.Box3()));
  }

  private selectionBounds(): THREE.Box3 {
    const { runtime, selection } = this;
    const box = new THREE.Box3();
    if (!runtime) return box;
    if (!selection?.indices.length) return this.modelBounds();
    const { target, indices } = selection;
    if (target === "materials") this.model.bounds(indices, box);
    else {
      const point = new THREE.Vector3();
      const matrix = new THREE.Matrix4();
      for (const i of indices) {
        if (target === "bones" && runtime.model.bones[i]) box.expandByPoint(boneHead(runtime, i, null, point));
        if (target === "joints" && runtime.model.joints[i]) box.expandByPoint(point.setFromMatrixPosition(jointMatrix(runtime, i, matrix)));
        if (target === "rigidBodies" && runtime.model.rigidBodies[i]) {
          const { shape, size } = runtime.model.rigidBodies[i];
          const radius = shape === 0 ? size[0] : shape === 2 ? size[0] + size[1] / 2 : Math.hypot(...size);
          point.setFromMatrixPosition(bodyMatrix(runtime, i, matrix));
          box.union(new THREE.Box3().setFromCenterAndSize(point, new THREE.Vector3(1, 1, 1).multiplyScalar(radius * 2)));
        }
      }
    }
    if (box.isEmpty()) return this.modelBounds();
    // 点だけの選択で寄りすぎないよう、周りも入れる
    return toThree(box.expandByScalar(this.extent.size * (target === "materials" ? 0.01 : 0.16)));
  }
}

const flip = new THREE.Vector3(1, 1, -1);

function toThree(box: THREE.Box3): THREE.Box3 {
  if (!box.isEmpty()) [box.min.z, box.max.z] = [-box.max.z, -box.min.z];
  return box;
}

const isGizmoTarget = (target: Collection): target is GizmoTarget => target === "bones" || target === "rigidBodies" || target === "joints";

function unpremultiply(data: Uint8ClampedArray): void {
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a > 0 && a < 255) for (let c = 0; c < 3; c++) data[i + c] = data[i + c] * 255 / a;
  }
}
