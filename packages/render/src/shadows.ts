/** 影。灯りから見た奥行きの画像を作り、面と床がそれを読む。範囲は、今の姿勢のモデルにぴったり合わせる。 */
import * as THREE from "three";
import type { Vec3 } from "@pmxforge/core";
import { maxLights } from "./lights.ts";

/** 影を落とす灯り。sun の at は光のある向き、point は位置（PMXの座標系） */
export interface Caster { readonly kind: "sun" | "point"; readonly at: Vec3 }
/** 向きに沿ったモデルの範囲。頂点がなければ null */
export type Reach = (a: number, b: number, c: number) => [min: number, max: number] | null;

export interface ShadowView {
  /** PMXの座標から、奥行きの画像の -1〜1 へ */
  readonly matrix: THREE.Matrix4;
  /** 画像の幅いっぱいの長さ。点光源では、距離 1 あたり */
  readonly span: number;
}

/** 灯りから見た範囲。範囲より奥の点も、奥の面に写して影を受けられる */
export function shadowView({ kind, at }: Caster, reach: Reach): ShadowView | null {
  const eye = new THREE.Vector3(...at), box = [reach(1, 0, 0), reach(0, 1, 0), reach(0, 0, 1)];
  if (box.some((r) => r === null)) return null;
  const center = new THREE.Vector3(...box.map((r) => (r![0] + r![1]) / 2)), radius = Math.max(1e-6, Math.hypot(...box.map((r) => (r![1] - r![0]) / 2)));
  // 点光源がモデルの中心にあれば、どちらへ向けても同じ
  const away = kind === "sun" ? eye.clone().negate().normalize() : center.clone().sub(eye), distance = away.length();
  if (distance < 1e-6 * radius) away.set(0, -1, 0); else away.divideScalar(distance);
  const right = new THREE.Vector3(...(Math.abs(away.y) < 0.99 ? [0, 1, 0] : [1, 0, 0]) as Vec3).cross(away).normalize(), up = away.clone().cross(right);
  const rows = (axes: readonly (readonly [THREE.Vector3, number])[]) => axes.flatMap(([v, d]) => [v.x, v.y, v.z, d]) as [number, number, number, number, number, number, number, number, number, number, number, number];
  if (kind === "sun") {
    // 縦横を同じ縮尺にして、ぼかしの幅を揃える
    const [x, y, z] = [right, up, away].map((v) => reach(v.x, v.y, v.z)!), half = Math.max(x[1] - x[0], y[1] - y[0], radius * 1e-3) / 2 * 1.02, depth = Math.max(z[1] - z[0], radius * 1e-3) * 1.1;
    const axis = (v: THREE.Vector3, [min, max]: readonly number[], size: number): [THREE.Vector3, number] => [v.clone().divideScalar(size), -(min + max) / 2 / size];
    return { matrix: new THREE.Matrix4().set(...rows([axis(right, x, half), axis(up, y, half), axis(away, z, depth / 2)]), 0, 0, 0, 1), span: 2 * half };
  }
  // モデルを囲む球が収まる画角。モデルのすぐそばや中にある灯りでは、向いている側の広い範囲だけに落とす
  const wide = Math.min(4, distance > radius * 1.03 ? radius / Math.sqrt(distance * distance - radius * radius) : 4) * 1.02;
  const near = Math.max(distance - radius * 1.05, radius * 0.02), far = distance + radius * 1.1;
  const view = new THREE.Matrix4().set(...rows([right, up, away].map((v) => [v, -v.dot(eye)] as const)), 0, 0, 0, 1);
  const lens = new THREE.Matrix4().set(1 / wide, 0, 0, 0, 0, 1 / wide, 0, 0, 0, 0, (far + near) / (far - near), -2 * far * near / (far - near), 0, 0, 1, 0);
  return { matrix: lens.multiply(view), span: 2 * wide };
}

/** 奥行きの画像1枚。灯りが2つ以上なら、縦横2つずつに分けて使う */
export class ShadowMap {
  private target: THREE.WebGLRenderTarget | null = null;
  private readonly camera = new THREE.Camera();
  readonly uniforms = {
    shadowCount: { value: 0 }, shadowTiles: { value: 1 }, shadowMap: { value: null as THREE.Texture | null },
    shadowMatrix: { value: Array.from({ length: maxLights }, () => new THREE.Matrix4()) },
    /** 1画素の長さ。点光源では、距離 1 あたり */
    shadowTexel: { value: new Float32Array(maxLights) },
  };
  private readonly resolution: number;

  constructor(resolution: number) { this.resolution = resolution; }

  /** view はいま描いている灯りの行列を受け取る uniform。null なら影なし */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, view: { value: THREE.Matrix4 }, casters: readonly Caster[], reach: Reach): void {
    const { uniforms } = this, views = casters.map((c) => shadowView(c, reach));
    uniforms.shadowCount.value = 0;
    if (views.length === 0 || views.includes(null)) return;
    const size = Math.min(this.resolution, renderer.capabilities.maxTextureSize), tiles = views.length > 1 ? 2 : 1, side = size / tiles;
    if (!this.target) {
      const depthTexture = new THREE.DepthTexture(size, size, THREE.UnsignedIntType);
      depthTexture.compareFunction = THREE.LessEqualCompare;
      depthTexture.minFilter = depthTexture.magFilter = THREE.LinearFilter;
      this.target = new THREE.WebGLRenderTarget(size, size, { depthTexture, format: THREE.RedFormat, generateMipmaps: false });
      this.target.scissorTest = true;
    }
    const { target } = this, before = renderer.getRenderTarget();
    // 描いているあいだは、同じ画像を読ませない
    uniforms.shadowMap.value = null;
    try {
      views.forEach((v, i) => {
        view.value.copy(v!.matrix);
        for (const area of [target.viewport, target.scissor]) area.set(i % 2 * side, Math.floor(i / 2) * side, side, side);
        renderer.setRenderTarget(target);
        renderer.clear();
        renderer.render(scene, this.camera);
        uniforms.shadowMatrix.value[i].copy(v!.matrix);
        uniforms.shadowTexel.value[i] = v!.span / side;
      });
    } finally { renderer.setRenderTarget(before); }
    uniforms.shadowMap.value = target.depthTexture;
    uniforms.shadowTiles.value = tiles;
    uniforms.shadowCount.value = views.length;
  }

  /** 影を消す。次に使うまで、画像も手放す */
  clear(): void {
    this.uniforms.shadowCount.value = 0;
    this.uniforms.shadowMap.value = null;
    this.target?.depthTexture?.dispose();
    this.target?.dispose();
    this.target = null;
  }
}
