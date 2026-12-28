import * as THREE from "three";
import { faceRanges } from "@pmxforge/core";
import type { PmxModel, PmxVertices } from "@pmxforge/core";
import {
  MaterialSlot, casterFragment, casterVertex, edgeFragment, edgeVertex, flatFragment, floorFragment, floorVertex, markVertex, meshFragment, meshVertex, normalVertex, pickFragment, pickVertex, shadingCode, wireFragment, wireVertex,
} from "./shaders.ts";
import { maxLights } from "./lights.ts";
import type { LightValues } from "./lights.ts";
import { ShadowMap } from "./shadows.ts";
import type { Caster, Reach } from "./shadows.ts";
import { createPattern } from "./surface-pattern.ts";
import type { SurfacePattern } from "./surface-pattern.ts";
import { SurfaceSlot, emissionOf, fillSurface, isAdditive, surfaceFlow, surfaceLook, surfaceRoughness } from "./surface.ts";
import type { Theme } from "./theme.ts";
import { TextureStore, createSharedToons } from "./textures.ts";
import type { EvaluatedMaterialView, RuntimeView, Shading, ShadingModel, TextureSource } from "./types.ts";

interface MaterialSet {
  /** main・edge・pick・wire が共有する値。書き換えるだけで表示に反映される */
  readonly values: Float32Array;
  /** 材質タイプの質感の値。main だけが使う */
  readonly look: Float32Array;
  readonly main: THREE.RawShaderMaterial;
  readonly edge: THREE.RawShaderMaterial;
  readonly pick: THREE.RawShaderMaterial;
  readonly wire: THREE.RawShaderMaterial;
  /** 影の画像に描く */
  readonly caster: THREE.RawShaderMaterial;
}

const boneTextureWidth = 1024;
const turn = new THREE.Quaternion(), turning = new THREE.Matrix4(), four = [0, 0, 0, 0];
const highlightHold = 0.6;
const highlightFade = 0.35;

/** モデル本体の表示。1つの頂点バッファを、材質ごとの範囲に分けて描く。 */
export class ModelView {
  readonly root = new THREE.Group();
  readonly pickRoot = new THREE.Group();
  private runtime: RuntimeView | null = null;
  private model: PmxModel | null = null;

  private geometry = new THREE.BufferGeometry();
  private sets: MaterialSet[] = [];
  private readonly main: THREE.Mesh;
  private readonly edge: THREE.Mesh;
  /** 加算の材質。奥行きを書かないので、ほかの材質と輪郭線をすべて描いてから重ねる */
  private readonly glow: THREE.Mesh;
  private readonly pick: THREE.Mesh;
  private readonly wire: THREE.Mesh;
  private readonly normals: THREE.LineSegments;
  /** 指した範囲の頂点。頂点の配列は geometry と共有し、番号だけを別に持つ */
  private readonly marks = new THREE.Group();
  private readonly markPoints: THREE.Points;
  /** 3つの頂点がすべて塗られた面 */
  private readonly markFaces: THREE.Mesh;
  private marksDirty = false;
  private marked: readonly number[] = [];
  private readonly hidden = new Set<number>();
  private shading: Shading = "material";
  private wireOverlay = false;
  private revivr = false;

  private positionsVersion = -1;
  private uvsVersion = -1;
  private materialsVersion = -1;
  private materialValues: readonly EvaluatedMaterialView[] | null = null;
  private morphRanges: { position: Ranges; uv: Ranges } | null = null;
  private texturesDirty = false;

  private selected: ReadonlySet<number> = new Set();
  private highlightStart = -Infinity;

  private readonly textures: TextureStore;
  private readonly sharedToons = createSharedToons();
  private readonly white: THREE.DataTexture;
  /** 材質タイプの模様。使うものだけを作る */
  private readonly patterns = new Map<SurfacePattern, THREE.DataTexture>();
  private readonly boneTexture: { value: THREE.DataTexture };
  private readonly shared;
  private readonly shadowScene = new THREE.Scene();
  private readonly casters: THREE.Mesh;
  private readonly shadowView = { value: new THREE.Matrix4() };
  /** 面に落ちる影。RevivR の式では、床にも使う */
  private readonly shadows = new ShadowMap(4096);
  /** MMD の地面影。落とす材質が、セルフ影とは違う */
  private readonly ground = new ShadowMap(2048);
  private readonly floor: THREE.Mesh;
  private readonly shadowLift = { value: 0 };
  /** RevivR の式の光。輪郭線にも使う */
  private readonly lights = { lightCount: { value: 0 }, lightPlace: { value: new Float32Array(maxLights * 4) }, lightTint: { value: new Float32Array(maxLights * 4) }, skyTint: { value: new THREE.Vector3(1, 1, 1) } };
  private readonly wireColor = { value: new THREE.Vector4() };
  private readonly hiddenMaterial = new THREE.RawShaderMaterial({ visible: false });
  private readonly normalMaterial: THREE.RawShaderMaterial;
  private readonly markMaterial: THREE.RawShaderMaterial;
  private readonly markFill: THREE.RawShaderMaterial;

  constructor(anisotropy: number, invalidate: () => void) {
    this.textures = new TextureStore(anisotropy, () => { this.texturesDirty = true; invalidate(); });
    this.white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    this.white.needsUpdate = true;
    this.boneTexture = { value: createBoneTexture(0) };
    this.shared = {
      bones: this.boneTexture,
      lightDirection: { value: new THREE.Vector3() },
      lightColor: { value: new THREE.Vector3() },
      accent: { value: new THREE.Vector3() },
      highlightGain: { value: 0 },
      resolution: { value: new THREE.Vector2(1, 1) },
      ghost: { value: new THREE.Vector3() },
      shading: { value: shadingCode.material },
      ...this.lights, ...this.shadows.uniforms, shadowLift: this.shadowLift,
    };
    this.normalMaterial = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: normalVertex, fragmentShader: flatFragment, transparent: true, depthWrite: false,
      side: THREE.DoubleSide, uniforms: { bones: this.boneTexture, resolution: this.shared.resolution, color: { value: new THREE.Vector4() } },
    });
    const markMaterial = () => new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: markVertex, fragmentShader: flatFragment, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { bones: this.boneTexture, resolution: this.shared.resolution, color: { value: new THREE.Vector4() } },
    });

    this.main = new THREE.Mesh(this.geometry, []);
    this.edge = new THREE.Mesh(this.geometry, []);
    this.glow = new THREE.Mesh(this.geometry, []);
    this.wire = new THREE.Mesh(this.geometry, []);
    this.pick = new THREE.Mesh(this.geometry, []);
    this.normals = new THREE.LineSegments(new THREE.BufferGeometry(), this.normalMaterial);
    this.markMaterial = markMaterial();
    this.markFill = markMaterial();
    this.markPoints = new THREE.Points(new THREE.BufferGeometry(), this.markMaterial);
    this.markFaces = new THREE.Mesh(new THREE.BufferGeometry(), this.markFill);
    this.marks.add(this.markFaces, this.markPoints);
    [this.main, this.edge, this.glow, this.wire, this.normals, this.markFaces, this.markPoints].forEach((object, i) => { object.renderOrder = i; });
    for (const object of [this.main, this.edge, this.glow, this.wire, this.normals, this.markFaces, this.markPoints, this.pick]) object.frustumCulled = false;
    this.wire.visible = this.normals.visible = this.marks.visible = false;
    // PMXは左手系なので、ここだけでZを反転する
    this.root.scale.z = this.pickRoot.scale.z = -1;
    this.casters = new THREE.Mesh(this.geometry, []);
    this.casters.frustumCulled = false;
    this.shadowScene.add(this.casters);
    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: floorVertex, fragmentShader: floorFragment, transparent: true, depthTest: false, depthWrite: false,
      uniforms: { ...this.lights, ...this.shadows.uniforms, shadowLift: { value: 0 }, receivesShadow: { value: true }, extent: { value: 1 } },
    }));
    this.floor.frustumCulled = this.floor.visible = false;
    this.floor.renderOrder = -4;
    this.root.add(this.floor, this.main, this.edge, this.glow, this.wire, this.normals, this.marks);
    this.pickRoot.add(this.pick);
    this.root.visible = this.pickRoot.visible = false;
  }

  setTheme(theme: Theme): void {
    this.shared.accent.value.set(...theme.selected);
    this.shared.ghost.value.set(...theme.ghost);
    this.wireColor.value.set(...theme.wire, theme.wireAlpha);
    this.normalMaterial.uniforms.color.value.set(...theme.normal, 0.7);
    this.markMaterial.uniforms.color.value.set(...theme.mark, 0.9);
    this.markFill.uniforms.color.value.set(...theme.mark, 0.32);
  }

  setTarget(width: number, height: number): void {
    this.shared.resolution.value.set(width, height);
  }

  setRuntime(runtime: RuntimeView | null, source: TextureSource | null): Promise<void> {
    this.runtime = runtime;
    this.textures.setSource(source);
    this.selected = new Set();
    this.hidden.clear();
    this.replaceGeometry(runtime?.model ?? null);
    this.root.visible = this.pickRoot.visible = runtime !== null;
    return this.textures.idle();
  }

  contextLost(): void {
    this.textures.forget();
    this.texturesDirty = true;
  }

  reloadTextures(paths?: readonly string[]): Promise<void> {
    this.textures.reload(paths);
    return this.textures.idle();
  }

  modelChanged(before: PmxModel, after: PmxModel): void {
    if (!this.runtime) return;
    const previous = this.model;
    // 渡された before と手元の状態がずれていたら、安全側に倒して作り直す
    if (!previous || previous !== before && previous !== after || before.vertices !== after.vertices) {
      this.replaceGeometry(after);
      return;
    }
    this.model = after;
    if (before.indices !== after.indices) {
      const old = this.geometry.index!;
      if (old.count === after.indices.length) {
        old.array = after.indices;
        old.needsUpdate = true;
      } else {
        const index = new THREE.BufferAttribute(after.indices, 1);
        index.version = old.version + 1; // ワイヤーフレーム用の番号を作り直させる
        this.geometry.setIndex(index);
      }
      this.marksDirty = true;
    }
    if (before.materials !== after.materials) {
      const countsChanged = before.materials.length !== after.materials.length
        || before.materials.some((m, i) => m.indexCount !== after.materials[i].indexCount);
      if (countsChanged) this.updateGroups();
      this.syncMaterialCount();
    }
    // 色などを動かすたびに測り直さない
    const sameFaces = before.indices === after.indices && before.materials.length === after.materials.length
      && before.materials.every((m, i) => m.indexCount === after.materials[i].indexCount && m.surface === after.materials[i].surface
        && m.surfaceStrength === after.materials[i].surfaceStrength && m.blend === after.materials[i].blend);
    if (!sameFaces) this.measureFaces();
    if (before.materials !== after.materials || before.textures !== after.textures) this.updateTextures();
    if (before.morphs !== after.morphs) {
      this.morphRanges = null;
      this.positionsVersion = this.uvsVersion = -1;
    }
    this.materialsVersion = -1;
  }

  setSelection(indices: readonly number[] | null, now: number): void {
    const next = new Set(indices ?? []);
    if (next.size === this.selected.size && [...next].every((i) => this.selected.has(i))) return;
    this.selected = next;
    this.sets.forEach((set, i) => { set.values[MaterialSlot.Highlight] = next.has(i) ? 1 : 0; });
    this.highlightStart = next.size ? now : -Infinity;
  }

  setHidden(indices: ReadonlySet<number>): void {
    this.hidden.clear();
    for (const i of indices) this.hidden.add(i);
    this.applyVisibility();
  }

  setOverlay(name: "wireframe" | "normals", visible: boolean): void {
    if (name === "wireframe") {
      this.wireOverlay = visible;
      this.applyVisibility();
    } else {
      this.normals.visible = visible;
      if (visible) this.buildNormals();
      else { this.normals.geometry.dispose(); this.normals.geometry = new THREE.BufferGeometry(); }
    }
  }

  setShading(shading: Shading): void {
    this.shading = shading;
    this.shared.shading.value = shadingCode[shading];
    this.applyVisibility();
  }

  setLights(values: LightValues): void {
    const { shared, lights } = this;
    shared.lightDirection.value.set(...values.mmdDirection);
    shared.lightColor.value.set(...values.mmdColor);
    lights.lightCount.value = values.count;
    lights.lightPlace.value = values.place;
    lights.lightTint.value = values.tint;
    lights.skyTint.value.set(...values.sky);
  }

  /** 影の画像を作り直す。描く直前に、光と式を決めてから呼ぶ。casters は灯りの順で、空なら影なし。size はモデルの大きさ */
  renderShadows(renderer: THREE.WebGLRenderer, casters: readonly Caster[], reach: Reach, size: number): void {
    const materials = this.model?.materials ?? [], { revivr } = this, shown = this.shading === "material" && this.root.visible && casters.length > 0;
    this.floor.visible = false;
    this.shadowLift.value = size * 0.003;
    if (!shown) { this.shadows.clear(); this.ground.clear(); return; }
    const render = (map: ShadowMap, flag: number) => {
      this.casters.material = this.sets.map(({ caster }, i) => (this.isDrawn(i) && (materials[i].flags & flag) !== 0 && !(revivr && isAdditive(materials[i])) ? caster : this.hiddenMaterial));
      map.render(renderer, this.shadowScene, this.shadowView, casters, reach);
    };
    render(this.shadows, 0x04);
    if (revivr) this.ground.clear(); else render(this.ground, 0x02);
    const from = revivr ? this.shadows : this.ground, { uniforms } = this.floor.material as THREE.RawShaderMaterial;
    Object.assign(uniforms, from.uniforms);
    uniforms.extent.value = size * 20;
    this.floor.visible = casters.some((c) => c.at[1] > 0);
  }

  setShadingModel(model: ShadingModel): void {
    const revivr = model === "revivr";
    if (revivr === this.revivr) return;
    this.revivr = revivr;
    for (const material of this.formulas) this.variant(material);
    this.applyVisibility();
  }

  /** 式ごとに別のシェーダーになる材質 */
  get formulas(): THREE.RawShaderMaterial[] {
    return [this.floor.material as THREE.RawShaderMaterial, ...this.sets.flatMap(({ main, edge }) => [main, edge])];
  }
  private variant(material: THREE.RawShaderMaterial): void {
    material.defines = this.revivr ? { REVIVR: "" } : {};
    material.needsUpdate = true;
  }
  /** 画面での見え方に関わらず、本来の材質で描く */
  withMaterials(model: ShadingModel | undefined, draw: () => void, shading: Shading = "material"): void {
    const before = this.shading, shown = this.revivr ? "revivr" : "mmd";
    this.setShading(shading);
    this.setShadingModel(model ?? shown);
    try { draw(); } finally { this.setShading(before); this.setShadingModel(shown); }
  }

  /** 画面写真のあいだだけ選択の強調を消す */
  withoutHighlight(draw: () => void): void {
    const gain = this.shared.highlightGain.value;
    this.shared.highlightGain.value = 0;
    draw();
    this.shared.highlightGain.value = gain;
  }

  /** 辺、塗った頂点、写す材質を一時的に変えて描く */
  aside({ wireframe, paint, only }: { readonly wireframe?: boolean; readonly paint?: readonly number[]; readonly only?: ReadonlySet<number> }, draw: () => void): void {
    const { wireOverlay, marked } = this, hidden = new Set(this.hidden);
    if (wireframe) this.wireOverlay = true;
    if (only) this.setHidden(new Set(this.model?.materials.flatMap((_, i) => (only.has(i) ? [] : [i])))); else this.applyVisibility();
    if (paint) { this.marked = paint; this.buildMarks(); }
    try { draw(); } finally {
      this.wireOverlay = wireOverlay;
      this.setHidden(hidden);
      if (paint) { this.marked = marked; this.buildMarks(); }
    }
  }

  setMarked(vertices: readonly number[]): void {
    this.marked = vertices;
    this.marksDirty = true;
  }
  private buildMarks(): void {
    this.marksDirty = false;
    const count = this.model?.vertices.count ?? 0, points = this.marked.filter((v) => v < count);
    this.marks.visible = points.length > 0;
    const chosen = new Uint8Array(count), faces: number[] = [], indices = points.length > 0 ? this.model!.indices : [];
    for (const v of points) chosen[v] = 1;
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const a = indices[i], b = indices[i + 1], c = indices[i + 2];
      if (chosen[a] && chosen[b] && chosen[c]) faces.push(a, b, c);
    }
    for (const [object, index] of [[this.markPoints, points], [this.markFaces, faces]] as const) {
      // 頂点の配列は本体と共有しているので、外してから捨てる
      for (const name of Object.keys(object.geometry.attributes)) object.geometry.deleteAttribute(name);
      object.geometry.dispose();
      object.geometry = new THREE.BufferGeometry();
      object.visible = index.length > 0;
      if (index.length === 0) continue;
      for (const [name, attribute] of Object.entries(this.geometry.attributes)) object.geometry.setAttribute(name, attribute);
      object.geometry.setIndex(index);
    }
  }
  /** 印を出さずに描く */
  withoutMarks(draw: () => void): void {
    const before = this.marks.visible;
    this.marks.visible = false;
    try { draw(); } finally { this.marks.visible = before; }
  }

  /** 線の補助表示の有無を一時的に変えて描く */
  withLines(visible: boolean, draw: () => void): void {
    const before = [this.wire.visible, this.normals.visible];
    if (!visible) this.wire.visible = this.normals.visible = false;
    draw();
    [this.wire.visible, this.normals.visible] = before;
  }

  /** 描画の直前に呼ぶ。runtime の変化を取り込む。強調の途中なら true */
  sync(now: number): boolean {
    const runtime = this.runtime;
    if (!runtime || !this.model) return false;
    if (runtime.materialsVersion !== this.materialsVersion || runtime.materials !== this.materialValues) {
      this.materialsVersion = runtime.materialsVersion;
      this.materialValues = runtime.materials;
      this.updateMaterialValues();
    }
    if (this.texturesDirty) {
      this.texturesDirty = false;
      this.bindTextures();
    }
    if (this.marksDirty) this.buildMarks();
    this.syncArrays(runtime);
    this.syncBones(runtime);
    const elapsed = now - this.highlightStart;
    const gain = Math.min(1, Math.max(0, 1 - (elapsed - highlightHold) / highlightFade));
    this.shared.highlightGain.value = gain;
    return gain > 0;
  }

  /** 今の姿勢での頂点の位置（PMX座標）。壊れた頂点なら null。SDEFも、ふつうのウェイトで計算する */
  skinned(v: number, out: THREE.Vector3): THREE.Vector3 | null {
    const { boneIndices, boneWeights } = this.model!.vertices, { skinMatrices, morphedPositions } = this.runtime!;
    const boneCount = skinMatrices.length / 16;
    const px = morphedPositions[v * 3], py = morphedPositions[v * 3 + 1], pz = morphedPositions[v * 3 + 2];
    let x = 0, y = 0, z = 0, total = 0;
    for (let b = v * 4; b < v * 4 + 4; b++) {
      const w = boneWeights[b];
      if (!w) continue;
      total += w;
      const bone = boneIndices[b];
      if (bone < 0 || bone >= boneCount) { x += px * w; y += py * w; z += pz * w; continue; }
      const m = bone * 16;
      x += w * (skinMatrices[m] * px + skinMatrices[m + 4] * py + skinMatrices[m + 8] * pz + skinMatrices[m + 12]);
      y += w * (skinMatrices[m + 1] * px + skinMatrices[m + 5] * py + skinMatrices[m + 9] * pz + skinMatrices[m + 13]);
      z += w * (skinMatrices[m + 2] * px + skinMatrices[m + 6] * py + skinMatrices[m + 10] * pz + skinMatrices[m + 14]);
    }
    return total && Number.isFinite(x + y + z) ? out.set(x, y, z) : null;
  }

  /** PMX座標での範囲。indices を渡せばその材質だけ、なければ見えている材質すべて。bones を渡せば、いちばん強いウェイトがそのボーンの頂点だけ */
  bounds(indices: readonly number[] | null, box: THREE.Box3, bones: ReadonlySet<number> | null = null): THREE.Box3 {
    box.makeEmpty();
    const { runtime, model } = this;
    if (!runtime || !model) return box;
    const wanted = indices ? new Set(indices) : null;
    const { count, boneIndices, boneWeights } = model.vertices;
    const point = new THREE.Vector3();
    const belongs = (v: number) => { let best = v * 4; for (let k = best + 1; k < v * 4 + 4; k++) if (boneWeights[k] > boneWeights[best]) best = k; return bones!.has(boneIndices[best]); };
    faceRanges(model).forEach(([start, end], i) => {
      if (wanted ? !wanted.has(i) : !this.isDrawn(i)) return;
      for (let k = start; k < end; k++) {
        const v = model.indices[k];
        if (v >= count || (bones && !belongs(v))) continue;
        if (this.skinned(v, point)) box.expandByPoint(point);
      }
    });
    if (box.isEmpty() && !wanted && !bones && model.materials.length && this.hidden.size) {
      return this.bounds(model.materials.map((_, i) => i), box);
    }
    return box;
  }

  /** 頂点が収まる範囲（今の姿勢） */
  boundsOfVertices(vertices: Iterable<number>, box: THREE.Box3): THREE.Box3 {
    const point = new THREE.Vector3(), count = this.model?.vertices.count ?? 0;
    box.makeEmpty();
    for (const v of vertices) if (v < count && this.skinned(v, point)) box.expandByPoint(point);
    return box;
  }

  dispose(): void {
    this.textures.clear();
    this.geometry.dispose();
    this.normals.geometry.dispose();
    this.marked = [];
    this.buildMarks();
    for (const set of this.sets) disposeSet(set);
    this.shadows.clear();
    this.ground.clear();
    this.floor.geometry.dispose();
    (this.floor.material as THREE.Material).dispose();
    for (const item of [...this.sharedToons, this.white, ...this.patterns.values(), this.boneTexture.value, this.normalMaterial, this.markMaterial, this.markFill]) item.dispose();
  }

  private isDrawn(index: number): boolean {
    return !this.hidden.has(index) && (this.sets[index]?.values[MaterialSlot.Diffuse + 3] ?? 0) > 0;
  }

  private replaceGeometry(model: PmxModel | null): void {
    this.model = model;
    this.geometry.dispose();
    this.geometry = new THREE.BufferGeometry();
    for (const mesh of [this.main, this.edge, this.glow, this.pick, this.wire, this.casters]) mesh.geometry = this.geometry;
    this.morphRanges = null;
    this.positionsVersion = this.uvsVersion = this.materialsVersion = -1;
    if (model && this.runtime) {
      for (const [name, attribute] of createAttributes(model.vertices, this.runtime, false)) this.geometry.setAttribute(name, attribute);
      this.geometry.setIndex(new THREE.BufferAttribute(model.indices, 1));
      this.updateGroups();
    }
    this.syncMaterialCount();
    this.measureFaces();
    this.updateTextures();
    if (model && this.runtime) this.updateMaterialValues();
    if (this.normals.visible) this.buildNormals();
    this.marksDirty = true;
  }

  private updateGroups(): void {
    this.geometry.clearGroups();
    faceRanges(this.model!).forEach(([start, end], i) => this.geometry.addGroup(start, end - start, i));
  }

  private measureFaces(): void {
    if (!this.model) return;
    const { model } = this;
    faceRanges(model).forEach(([start, end], i) => {
      const { main, wire, look } = this.sets[i], { surfaceStrength } = model.materials[i], type = surfaceLook(model.materials[i]);
      wire.uniforms.edgeLength.value = edgeLength(model, start, end);
      fillSurface(look, type, surfaceStrength, model, start, end);
      main.uniforms.surfacePattern.value = type?.pattern ? this.pattern(type.pattern) : this.white;
    });
    const flow = surfaceFlow(model);
    for (const [name, array, size] of [["tangent", flow?.tangents, 4], ["flow", flow?.flow, 1]] as const) {
      const old = this.geometry.getAttribute(name) as THREE.BufferAttribute | undefined;
      if (!array) this.geometry.deleteAttribute(name);
      else if (old) { old.array = array; old.needsUpdate = true; } else this.geometry.setAttribute(name, new THREE.BufferAttribute(array, size));
    }
  }

  private pattern(name: SurfacePattern): THREE.DataTexture {
    let texture = this.patterns.get(name);
    if (!texture) this.patterns.set(name, texture = createPattern(name));
    return texture;
  }

  private syncMaterialCount(): void {
    const count = this.model?.materials.length ?? 0;
    while (this.sets.length > count) disposeSet(this.sets.pop()!);
    while (this.sets.length < count) {
      const set = this.createSet(this.sets.length);
      if (this.revivr) for (const material of [set.main, set.edge]) this.variant(material);
      this.sets.push(set);
    }
    this.edge.material = this.sets.map((set) => set.edge);
    this.pick.material = this.sets.map((set) => set.pick);
    this.sets.forEach((set, i) => { set.values[MaterialSlot.Highlight] = this.selected.has(i) ? 1 : 0; });
  }

  private createSet(index: number): MaterialSet {
    const values = new Float32Array(MaterialSlot.Length), look = new Float32Array(SurfaceSlot.Length);
    const m = { value: values };
    const map = { value: this.white as THREE.Texture };
    const receivesShadow = { value: false };
    const common = { glslVersion: THREE.GLSL3, transparent: true, depthWrite: true } as const;
    return {
      values,
      look,
      main: new THREE.RawShaderMaterial({
        ...common, vertexShader: meshVertex, fragmentShader: meshFragment,
        blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcColorFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor, // 加算の材質だけが使う
        uniforms: { ...this.shared, m, look: { value: look }, emission: { value: new THREE.Vector3() }, receivesShadow, additive: { value: false }, surfacePattern: { value: this.white }, map, sphereMap: { value: this.white }, toonMap: { value: this.white } },
      }),
      edge: new THREE.RawShaderMaterial({
        ...common, vertexShader: edgeVertex, fragmentShader: edgeFragment, side: THREE.BackSide,
        uniforms: { bones: this.boneTexture, m, map, ...this.lights, ...this.shadows.uniforms, shadowLift: this.shadowLift, receivesShadow },
      }),
      pick: new THREE.RawShaderMaterial({
        ...common, transparent: false, vertexShader: pickVertex, fragmentShader: pickFragment,
        uniforms: { bones: this.boneTexture, m, map, id: { value: index + 1 } },
      }),
      caster: new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: casterVertex, fragmentShader: casterFragment, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 4,
        uniforms: { bones: this.boneTexture, m, map, shadowView: this.shadowView },
      }),
      wire: new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: wireVertex, fragmentShader: wireFragment, wireframe: true, transparent: true, depthWrite: false,
        side: THREE.DoubleSide, uniforms: { ...this.shared, m, color: this.wireColor, edgeLength: { value: 0 } },
      }),
    };
  }

  private updateMaterialValues(): void {
    const { model, runtime } = this;
    if (!model || !runtime) return;
    model.materials.forEach((material, i) => {
      const v = this.sets[i].values;
      const e = runtime.materials[i];
      const source = e ?? material;
      v.set(source.diffuse, MaterialSlot.Diffuse);
      v.set(source.specular, MaterialSlot.Specular);
      v[MaterialSlot.Specular + 3] = source.specularPower;
      v.set(source.ambient, MaterialSlot.Ambient);
      v[MaterialSlot.EdgeSize] = source.edgeSize;
      v.set(source.edgeColor, MaterialSlot.EdgeColor);
      v.set(e?.textureTint ?? ones, MaterialSlot.TextureTint);
      v.set(e?.textureAdd ?? zeros, MaterialSlot.TextureAdd);
      v.set(e?.sphereTint ?? ones, MaterialSlot.SphereTint);
      v.set(e?.sphereAdd ?? zeros, MaterialSlot.SphereAdd);
      v.set(e?.toonTint ?? ones, MaterialSlot.ToonTint);
      v.set(e?.toonAdd ?? zeros, MaterialSlot.ToonAdd);
      // PMXの材質モーフでは変わらない（RevivR と同じ）
      this.sets[i].main.uniforms.emission.value.fromArray(emissionOf(material));
      for (let k = 0; k < MaterialSlot.HasTexture; k++) if (!Number.isFinite(v[k])) v[k] = 0;
    });
    this.applyVisibility();
  }

  private applyVisibility(): void {
    const materials = this.model?.materials ?? [];
    const wires: THREE.Material[] = [], { shading } = this, hinted = shading === "material" && this.revivr;
    const solids: THREE.Material[] = [], lights: THREE.Material[] = [];
    this.wire.visible = this.wireOverlay || shading === "wireframe";
    this.sets.forEach((set, i) => {
      const drawn = this.isDrawn(i) && materials[i].indexCount > 0;
      const side = materials[i].flags & 1 ? THREE.DoubleSide : THREE.FrontSide;
      set.pick.visible = drawn;
      set.main.visible = drawn && shading !== "wireframe";
      // MMDの式では、MMDと同じく、不透明度0でも輪郭は描く（輪郭だけを線として見せる材質がある）。RevivRの式では、輪郭も透ける
      const additive = hinted && isAdditive(materials[i]);
      set.main.uniforms.additive.value = additive;
      set.main.uniforms.receivesShadow.value = (materials[i].flags & 0x08) !== 0;
      // 画面はsRGBなので、そのまま足すと明るくなりすぎる。「1 - (1 - 足す光)(1 - 背後)」なら、リニアで足した明るさに近い
      set.main.blending = additive ? THREE.CustomBlending : THREE.NormalBlending;
      (additive ? lights : solids)[i] = set.main;
      (additive ? solids : lights)[i] = this.hiddenMaterial;
      set.edge.visible = !additive && shading === "material" && !this.hidden.has(i) && materials[i].indexCount > 0 && (materials[i].flags & 0x10) !== 0
        && set.values[MaterialSlot.EdgeSize] > 0 && set.values[MaterialSlot.EdgeColor + 3] > 0;
      set.pick.side = side;
      // 裏向きの面や、手前の面に隠れた中身も見せる
      set.main.side = shading === "facing" || shading === "xray" ? THREE.DoubleSide : side;
      set.main.depthWrite = shading !== "xray" && !additive;
      wires.push(drawn ? set.wire : this.hiddenMaterial);
    });
    this.wire.material = wires;
    this.main.material = solids;
    this.glow.material = lights;
  }

  private updateTextures(): void {
    const wanted: { path: string; clamp: boolean }[] = [];
    const textures = this.model?.textures ?? [];
    for (const m of this.model?.materials ?? []) {
      if (textures[m.texture]) wanted.push({ path: textures[m.texture], clamp: false });
      if (m.sphereMode && textures[m.sphereTexture]) wanted.push({ path: textures[m.sphereTexture], clamp: false });
      if (!m.sharedToon && textures[m.toon]) wanted.push({ path: textures[m.toon], clamp: true });
    }
    this.textures.use(wanted);
    this.bindTextures();
  }

  private bindTextures(): void {
    const { model } = this;
    if (!model) return;
    const get = (index: number, clamp: boolean) => model.textures[index] ? this.textures.get(model.textures[index], clamp) : null;
    model.materials.forEach((m, i) => {
      const { main, values, look } = this.sets[i];
      const map = get(m.texture, false);
      const sphere = m.sphereMode ? get(m.sphereTexture, false) : null;
      const toon = m.sharedToon ? this.sharedToons[m.toon] ?? null : get(m.toon, true);
      main.uniforms.map.value = map ?? this.white;
      main.uniforms.sphereMap.value = sphere ?? this.white;
      main.uniforms.toonMap.value = toon ?? this.white;
      values[MaterialSlot.HasTexture] = map ? 1 : 0;
      values[MaterialSlot.SphereMode] = sphere ? m.sphereMode : 0;
      values[MaterialSlot.HasToon] = toon ? 1 : 0;
      const type = surfaceLook(m);
      if (type) look[SurfaceSlot.Roughness] = surfaceRoughness(type, m.sphereMode === 2 && sphere ? this.textures.contrast(model.textures[m.sphereTexture]) : null);
    });
  }

  private syncArrays(runtime: RuntimeView): void {
    const targets = this.normals.visible ? [this.geometry, this.normals.geometry] : [this.geometry];
    if (runtime.positionsVersion !== this.positionsVersion) {
      const full = this.positionsVersion < 0;
      this.positionsVersion = runtime.positionsVersion;
      for (const g of targets) upload(g.getAttribute("position"), runtime.morphedPositions, full ? null : this.ranges().position);
    }
    if (runtime.uvsVersion !== this.uvsVersion) {
      const full = this.uvsVersion < 0;
      this.uvsVersion = runtime.uvsVersion;
      upload(this.geometry.getAttribute("uv"), runtime.morphedUvs, full ? null : this.ranges().uv);
    }
  }

  private ranges(): { position: Ranges; uv: Ranges } {
    return this.morphRanges ??= {
      position: morphedRanges(this.model!, 1, 3),
      uv: morphedRanges(this.model!, 3, 2),
    };
  }

  private syncBones(runtime: RuntimeView): void {
    const count = runtime.skinMatrices.length / 16;
    let texture = this.boneTexture.value;
    if (texture.image.width * texture.image.height < (count + 1) * 4) {
      texture.dispose();
      texture = this.boneTexture.value = createBoneTexture(count);
    }
    const data = texture.image.data as Float32Array;
    data.set(runtime.skinMatrices, 16);
    // 行列の使わない4つの成分に、大きさを除いた回転を入れる（shaders.ts の boneMatrix）
    for (let i = 1; i <= count; i++) turn.setFromRotationMatrix(turning.fromArray(runtime.boneWorldMatrices, i * 16 - 16)).toArray(four).forEach((v, k) => { data[i * 16 + k * 4 + 3] = v; });
    texture.needsUpdate = true;
  }

  private buildNormals(): void {
    this.normals.geometry.dispose();
    const geometry = new THREE.InstancedBufferGeometry();
    this.normals.geometry = geometry;
    if (!this.model || !this.runtime) return;
    for (const [name, attribute] of createAttributes(this.model.vertices, this.runtime, true)) geometry.setAttribute(name, attribute);
    geometry.setAttribute("end", new THREE.BufferAttribute(new Float32Array([0, 1]), 1));
    geometry.instanceCount = this.model.vertices.count;
    // three.js は position の個数を描画数とみなすので、明示する
    geometry.setDrawRange(0, 2);
  }
}

const ones = [1, 1, 1, 1];
const zeros = [0, 0, 0, 0];

function disposeSet(set: MaterialSet): void {
  set.main.dispose();
  set.edge.dispose();
  set.pick.dispose();
  set.wire.dispose();
  set.caster.dispose();
}

/** 先頭の1本は単位行列。番号 -1 のボーンが使う */
function createBoneTexture(count: number): THREE.DataTexture {
  const height = Math.max(1, Math.ceil((count + 1) * 4 / boneTextureWidth));
  const data = new Float32Array(boneTextureWidth * height * 4);
  data[0] = data[5] = data[10] = data[15] = 1;
  return new THREE.DataTexture(data, boneTextureWidth, height, THREE.RGBAFormat, THREE.FloatType);
}

function createAttributes(vertices: PmxVertices, runtime: RuntimeView, instanced: boolean): [string, THREE.BufferAttribute][] {
  const create = (array: THREE.TypedArray, size: number) =>
    instanced ? new THREE.InstancedBufferAttribute(array, size) : new THREE.BufferAttribute(array, size);
  const { count } = vertices;
  const boneCount = runtime.skinMatrices.length / 16;
  const skinIndex = boneCount < 65535 ? new Uint16Array(count * 4) : new Uint32Array(count * 4);
  for (let i = 0; i < skinIndex.length; i++) {
    const bone = vertices.boneIndices[i];
    skinIndex[i] = bone >= 0 && bone < boneCount ? bone + 1 : 0;
  }
  const extra = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    extra[i * 2] = vertices.edgeScales[i];
    extra[i * 2 + 1] = vertices.weightTypes[i];
  }
  const position = create(runtime.morphedPositions, 3);
  position.setUsage(THREE.DynamicDrawUsage);
  const indexAttribute = create(skinIndex, 4);
  indexAttribute.gpuType = THREE.IntType;
  const list: [string, THREE.BufferAttribute][] = [
    ["position", position], ["normal", create(vertices.normals, 3)], ["skinIndex", indexAttribute],
    ["skinWeight", create(vertices.boneWeights, 4)], ["extra", create(extra, 2)],
  ];
  if (!instanced) {
    list.push(["uv", create(runtime.morphedUvs, 2)]);
    const uvSize = vertices.count ? vertices.additionalUvs.length / vertices.count : 0;
    if (uvSize >= 4) {
      const uv1 = new Float32Array(count * 4);
      for (let i = 0; i < count; i++) for (let c = 0; c < 4; c++) uv1[i * 4 + c] = vertices.additionalUvs[i * uvSize + c];
      list.push(["uv1", create(uv1, 4)]);
    }
  }
  if (vertices.sdef) {
    const source = vertices.sdef;
    ["sdefC", "sdefR0", "sdefR1"].forEach((name, part) => {
      const array = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) for (let c = 0; c < 3; c++) array[i * 3 + c] = source[i * 9 + part * 3 + c];
      list.push([name, create(array, 3)]);
    });
  }
  return list;
}

/** 面の範囲にある辺の、平均の長さ。多いときは間引いて測る */
export function edgeLength({ vertices, indices }: Pick<PmxModel, "vertices" | "indices">, start: number, end: number): number {
  const { positions, count } = vertices, step = Math.max(1, Math.floor((end - start) / 3 / 1000)) * 3;
  let total = 0, edges = 0;
  for (let i = start; i + 2 < end; i += step) {
    for (let k = 0; k < 3; k++) {
      const a = indices[i + k], b = indices[i + (k + 1) % 3];
      if (a >= count || b >= count) continue;
      const length = Math.hypot(positions[a * 3] - positions[b * 3], positions[a * 3 + 1] - positions[b * 3 + 1], positions[a * 3 + 2] - positions[b * 3 + 2]);
      if (Number.isFinite(length)) { total += length; edges++; }
    }
  }
  return edges ? total / edges : 0;
}

type Ranges = readonly { start: number; count: number }[];

/** モーフで動きうる頂点の範囲。口や目だけのモーフで全頂点を送らずに済む。 */
function morphedRanges(model: PmxModel, type: number, size: number): Ranges {
  const touched = new Uint8Array(model.vertices.count);
  for (const morph of model.morphs) {
    if (morph.type !== type) continue;
    for (const i of (morph.offsets as { indices: Int32Array }).indices) if (i >= 0 && i < touched.length) touched[i] = 1;
  }
  const ranges: { start: number; count: number }[] = [];
  const gap = 512;
  for (let i = 0; i < touched.length; i++) {
    if (!touched[i]) continue;
    const last = ranges.at(-1);
    if (last && i - (last.start + last.count) < gap) last.count = i + 1 - last.start;
    else ranges.push({ start: i, count: 1 });
  }
  return ranges.map((r) => ({ start: r.start * size, count: r.count * size }));
}

function upload(attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined, array: Float32Array, ranges: Ranges | null): void {
  if (!(attribute instanceof THREE.BufferAttribute)) return;
  const partial = ranges !== null && attribute.array === array;
  attribute.array = array;
  // まだ送っていない全体更新を、部分更新で上書きしない
  if (partial) for (const { start, count } of ranges) attribute.addUpdateRange(start, count);
  else attribute.clearUpdateRanges();
  if (!partial || ranges.length) attribute.needsUpdate = true;
}
