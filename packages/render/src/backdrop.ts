import * as THREE from "three";
import { backdropFragment, backdropVertex, gridFragment, gridVertex } from "./shaders.ts";
import type { Theme } from "./theme.ts";

/** 目盛り1つを単位とした、床の格子の広さ */
const extent = 150;

export class Backdrop {
  readonly sky: THREE.Mesh;
  readonly grid: THREE.Mesh;

  constructor() {
    this.sky = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: backdropVertex, fragmentShader: backdropFragment, depthTest: false, depthWrite: false,
      uniforms: { top: { value: new THREE.Vector3() }, bottom: { value: new THREE.Vector3() } },
    }));
    this.grid = new THREE.Mesh(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: gridVertex, fragmentShader: gridFragment, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { color: { value: new THREE.Vector4() }, extent: { value: extent }, unit: { value: 1 } },
    }));
    this.sky.frustumCulled = this.grid.frustumCulled = false;
    this.sky.renderOrder = -10;
    this.grid.renderOrder = -5;
  }

  /** 目盛りを、モデルの大きさ（中心から隅まで）に合わせる。人の大きさでは1と5 */
  setSize(size: number): void {
    const { uniforms } = this.grid.material as THREE.RawShaderMaterial, unit = 10 ** Math.round(Math.log10(size / 12));
    uniforms.unit.value = unit;
    uniforms.extent.value = extent * unit;
  }

  setTheme(theme: Theme): void {
    const sky = (this.sky.material as THREE.RawShaderMaterial).uniforms;
    sky.top.value.set(...theme.top);
    sky.bottom.value.set(...theme.bottom);
    (this.grid.material as THREE.RawShaderMaterial).uniforms.color.value.set(...theme.grid, theme.gridAlpha);
  }

  dispose(): void {
    for (const mesh of [this.sky, this.grid]) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
  }
}
